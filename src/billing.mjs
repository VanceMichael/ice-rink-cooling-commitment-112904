// 计费：金额单位为分，rate 是每分钟费率，stopped 是每分钟停场补贴。
// 四类费用分列，互不冲销证据：
//   original_business   原方案实际可兑现并已营业的分钟
//   change_business     运营方实际确认改场（accept_shortened）后的营业分钟
//   stopped_credit      不可追罚的临时停场补贴（分钟 × stopped）
//   no_cooling_credit   面已预约却没有可用冷量的赔付（分钟 × stopped）
// 联用合同只有各冰面同时开场的分钟算足约；单片仍开的分钟保留为事实但不计费。
import { contractPerformance, acceptedChanges, contractRinkIntervals } from './usage.mjs';
import { overlapMinutes, round2 } from './time.mjs';

function originalPerformedMinutes(usage, contract) {
  const { jointMinutes, singleRinkMinutes, perRink } = contractPerformance(usage, contract);
  return { jointMinutes, singleRinkMinutes, perRink };
}

// 已确认改场窗口内、且该冰面实际开场的分钟（只有运营方接受的窗口才计入履约）。
function changePerformedMinutes(ledger, usage, contract) {
  const changes = acceptedChanges(ledger, contract.id);
  const out = [];
  let total = 0;
  for (const change of changes) {
    const intervals = contractRinkIntervals(usage, contract.id, change.rink)
      .map(([s, e]) => [Math.max(s, change.startMs), Math.min(e, change.endMs)])
      .filter(([s, e]) => e > s);
    const mins = intervals.reduce((acc, [s, e]) => acc + (e - s) / 60000, 0);
    total += mins;
    out.push({ ...change, minutes: mins, intervals });
  }
  return { changes: out, total };
}

// 缺口分钟是否落入“没有可用冷量”的窗口：
// 合同所需任一支路在该窗口扣除修复必留与优先承诺后余量为 0（总供给或支路上限顶满）。
// 这只陈述计量与供量事实，不判断现场安全；临时停场与否由现场停场回报和改场确认区分。
function missingMinutesWithoutCooling(ledger, board, contract, missingStartMs) {
  const neededBranches = new Set(contract.needs.map((id) => ledger.rinks.get(id).branch));
  for (const win of ledger.capacity.effective) {
    const inside = missingStartMs >= win.startMs && missingStartMs < win.endMs;
    if (!inside) continue;
    const reserve = board.reservations.get(win.id);
    const committedByBranch = {};
    for (const entry of board.committed) {
      if (entry.status !== 'committed_feasible') continue;
      for (const row of entry.plan.rows.filter((r) => r.window === win.id)) {
        for (const [branch, units] of Object.entries(row.byBranch)) {
          committedByBranch[branch] = (committedByBranch[branch] ?? 0) + units;
        }
      }
    }
    for (const branch of neededBranches) {
      const headroom = win.branches[branch]
        - (reserve.byBranch[branch] ?? 0)
        - (committedByBranch[branch] ?? 0);
      if (headroom <= 1e-9) {
        return { window: win.id, branch, headroom: round2(headroom) };
      }
    }
  }
  return null;
}

export function billContract(ledger, usage, board, contractId) {
  const contract = ledger.contracts.get(contractId);
  const rate = contract.rate;
  const stoppedRate = contract.stopped;
  const lines = [];
  const evidence = new Set();

  const performed = originalPerformedMinutes(usage, contract);
  const originalMins = round2(performed.jointMinutes);
  if (originalMins > 0) {
    lines.push({
      kind: 'original_business',
      minutes: originalMins,
      cents: rate * originalMins,
      detail: { singleRinkMinutesKept: performed.singleRinkMinutes },
    });
  }
  for (const interval of usage.business.filter((b) => b.contract === contractId)) {
    interval.evidence.forEach((id) => evidence.add(id));
  }

  const change = changePerformedMinutes(ledger, usage, contract);
  if (change.total > 0) {
    lines.push({
      kind: 'change_business',
      minutes: round2(change.total),
      cents: rate * round2(change.total),
      detail: {
        windows: change.changes.map((c) => ({
          acceptance: c.acceptance,
          offer: c.offer,
          rink: c.rink,
          minutes: round2(c.minutes),
        })),
      },
    });
    change.changes.forEach((c) => evidence.add(c.acceptance));
  }

  // 原方案未兑现分钟按 net_minutes 与原方案联用履约分钟比较；
  // 改场是障碍恢复后的续做，属于新增履约窗口，不冲减原方案的停场/缺冷量责任。
  const missing = round2(contract.net_minutes - originalMins);
  if (missing > 0) {
    // 缺口起点：取原方案最后一段实际营业的结束时刻；没有则取约定开始。
    const originalEnds = [...performed.perRink.values()].flat().map(([, e]) => e);
    const missingStartMs = originalEnds.length ? Math.max(...originalEnds) : contract.requestedStartMs;
    const noCooling = change.total > 0
      ? null
      : missingMinutesWithoutCooling(ledger, board, contract, missingStartMs);
    // 已确认改场续做的缺口按临时停场补贴；无改场且所需支路已无冷量，按无可用冷量赔付。
    const kind = noCooling ? 'no_cooling_credit' : 'stopped_credit';
    lines.push({
      kind,
      minutes: missing,
      cents: stoppedRate * missing,
      detail: {
        rule: kind === 'stopped_credit'
          ? '不可追罚的临时停场：障碍恢复后已确认续做，或原承诺仍可行'
          : '面已预约却没有可用冷量：修复留量与支路上限下该窗口已无余量，且无已确认改场',
        window: noCooling?.window ?? null,
        exhaustedBranch: noCooling?.branch ?? null,
      },
    });
  }

  const earned = lines.filter((l) => l.kind.endsWith('business')).reduce((a, l) => a + l.cents, 0);
  const credits = lines.filter((l) => l.kind.endsWith('credit')).reduce((a, l) => a + l.cents, 0);
  return {
    contract: contractId,
    tenant: contract.tenant,
    approved: contract.approvedMs !== null,
    netMinutes: contract.net_minutes,
    performedMinutes: round2(originalMins + change.total),
    originalPerformedMinutes: originalMins,
    changePerformedMinutes: round2(change.total),
    singleRinkMinutesKept: performed.singleRinkMinutes,
    ratePerMinute: rate,
    stoppedRatePerMinute: stoppedRate,
    lines,
    evidence: [...evidence],
    totals: {
      businessCents: earned,
      creditCents: credits,
      netReceivableCents: earned - credits,
    },
  };
}

export function billAll(ledger, usage, board) {
  return [...ledger.contracts.values()]
    .filter((c) => c.approvedMs !== null)
    .map((c) => billContract(ledger, usage, board, c.id));
}

// 已关账对账：旧账保存会计当时记录的金额，不重开；
// 用结账时点之后收到的计量更正出差额，订正只改冷量归集，金额差额单列。
export function reconcileStatements(ledger, usage, board, allocationsAtClose, allocationsNow) {
  return [...ledger.statements.values()].map((stmt) => {
    const atClose = allocationsAtClose.find((a) => a.window === ledger.meters.get(stmt.recorded_meter).capacity);
    const now = allocationsNow.find((a) => a.window === atClose.window);
    const branches = new Set([
      ...Object.keys(atClose.business),
      ...Object.keys(now.business),
    ]);
    const meterDeltas = [];
    for (const branch of branches) {
      const before = atClose.business[branch];
      const after = now.business[branch];
      if (round2((before?.units ?? 0) - (after?.units ?? 0)) !== 0) {
        meterDeltas.push({
          branch,
          statusBefore: before?.status ?? 'absent',
          unitsBefore: before?.units ?? null,
          statusAfter: after?.status ?? 'absent',
          unitsAfter: after?.units ?? null,
          deltaUnits: round2((after?.units ?? 0) - (before?.units ?? 0)),
          evidenceAfter: after?.evidence ?? null,
        });
      }
    }
    const current = billContract(ledger, usage, board, stmt.contract);
    return {
      statement: stmt.id,
      contract: stmt.contract,
      closedAt: stmt.closed,
      kept: {
        businessCents: stmt.business_cents,
        stoppedCreditCents: stmt.stopped_credit_cents,
        recordedMeter: stmt.recorded_meter,
      },
      currentView: {
        businessCents: current.totals.businessCents,
        creditCents: current.totals.creditCents,
      },
      centsDifference: {
        business: current.totals.businessCents - stmt.business_cents,
        credit: current.totals.creditCents - stmt.stopped_credit_cents,
      },
      meterDeltas,
      correctionEvidence: [...ledger.meters.values()]
        .filter((m) => m.replaces === stmt.recorded_meter)
        .map((m) => ({ id: m.id, received: m.received, quantity: m.quantity })),
      note: '旧账金额保留，差额依计量更正与现场见证另列；分钟口径未变则金额差额为 0',
    };
  });
}

// 窗口与合同计划窗口的重合分钟（供用例层解释证据时复用）。
export function plannedOverlap(contract, win) {
  return overlapMinutes(contract.requestedStartMs, contract.plannedEndMs, win.startMs, win.endMs);
}
