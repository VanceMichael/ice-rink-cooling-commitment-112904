// 供量与承诺：
// - 同一时间窗以 replaces 链的最新报量为准（计划报量保留为证据）。
// - 修复留量先保：repair_started 的 authorized_units（缺省用冰面 maintenance_min）按
//   修复区间与各供量窗口的重合分钟摊到窗口，修复中的支路真实占掉这部分冷量。
// - 合同 quantity 是约定全程的冷量份数，按合同窗口与供量窗口的重合分钟摊分到窗口。
// - 总供给与支路上限同时适用；承诺板只对已 approved_at 的合同做正式承诺排序（priority 小者优先）。
import { overlapMinutes, prorate, round2, EPSILON } from './time.mjs';

export function effectiveWindows(ledger) {
  return [...ledger.capacity.effective].sort((a, b) => a.startMs - b.startMs);
}

function branchOf(ledger, rinkId) {
  const rink = ledger.rinks.get(rinkId);
  if (!rink) throw new Error(`未知冰面：${rinkId}`);
  return rink.branch;
}

function quantityFor(quantities, ledger, rinkId) {
  if (quantities[rinkId] !== undefined) return quantities[rinkId];
  return quantities[branchOf(ledger, rinkId)];
}

// 修复必留占用：每次修复授权量在其跨越的供量窗口间按分钟摊分。
// 尚未回报完工的修复无法确定全程授权量，按冰面 maintenance_min 在其落入的窗口保留最低冷量，
// 并标记 open_ended；实际耗量以后续支路计量为准（见 metering.mjs）。
export function repairReservations(ledger, usage) {
  const windows = effectiveWindows(ledger);
  const byWindow = new Map(windows.map((w) => [w.id, { window: w.id, total: 0, byBranch: {}, repairs: [] }]));
  for (const repair of usage.repairs) {
    const branch = branchOf(ledger, repair.rink);
    if (repair.endMs === null) {
      for (const win of windows) {
        if (repair.startMs >= win.endMs) continue;
        const reserve = ledger.rinks.get(repair.rink).maintenanceMin;
        const bucket = byWindow.get(win.id);
        bucket.total += reserve;
        bucket.byBranch[branch] = (bucket.byBranch[branch] ?? 0) + reserve;
        bucket.repairs.push({
          rink: repair.rink,
          branch,
          units: reserve,
          minutes: null,
          authorizedUnits: repair.authorizedUnits,
          openEnded: true,
          evidence: repair.evidence,
        });
      }
      continue;
    }
    const shares = prorate(repair.authorizedUnits, repair.startMs, repair.endMs, windows);
    for (const share of shares) {
      const bucket = byWindow.get(share.window);
      bucket.total += share.units;
      bucket.byBranch[branch] = (bucket.byBranch[branch] ?? 0) + share.units;
      bucket.repairs.push({
        rink: repair.rink,
        branch,
        units: share.units,
        minutes: share.minutes,
        authorizedUnits: repair.authorizedUnits,
        openEnded: false,
        evidence: repair.evidence,
      });
    }
  }
  for (const bucket of byWindow.values()) {
    bucket.total = round2(bucket.total);
    for (const [k, v] of Object.entries(bucket.byBranch)) bucket.byBranch[k] = round2(v);
  }
  return byWindow;
}

// 合同在某供量窗口内的摊分冷量（按给定方案的冰面与份数）。
export function contractWindowDemand(ledger, contract, window, rinkIds, quantities) {
  const minutes = overlapMinutes(
    contract.requestedStartMs, contract.plannedEndMs,
    window.startMs, window.endMs,
  );
  if (minutes <= 0) return null;
  const span = (contract.plannedEndMs - contract.requestedStartMs) / 60000;
  const byBranch = {};
  for (const rinkId of rinkIds) {
    const qty = quantityFor(quantities, ledger, rinkId);
    if (qty === undefined) continue;
    const branch = branchOf(ledger, rinkId);
    byBranch[branch] = (byBranch[branch] ?? 0) + qty * minutes / span;
  }
  return {
    window: window.id,
    minutes,
    total: round2(Object.values(byBranch).reduce((a, b) => a + b, 0)),
    byBranch: Object.fromEntries(Object.entries(byBranch).map(([k, v]) => [k, round2(v)])),
  };
}

function planDemand(ledger, contract, rinkIds, quantities) {
  const rows = [];
  for (const win of effectiveWindows(ledger)) {
    const demand = contractWindowDemand(ledger, contract, win, rinkIds, quantities);
    if (demand) rows.push(demand);
  }
  return rows;
}

// 在已扣修复留量、并计入先前已接受方案的前提下，判断该方案是否可行。
function feasibleAgainst(ledger, reservations, rows, acceptedRows) {
  for (const row of rows) {
    const win = ledger.capacity.byId.get(row.window);
    const reserve = reservations.get(row.window);
    for (const [branch, units] of Object.entries(row.byBranch)) {
      const branchCap = win.branches[branch];
      if (branchCap === undefined) return false;
      const branchUsed = (reserve.byBranch[branch] ?? 0)
        + acceptedRows
          .filter((e) => e.window === row.window)
          .reduce((acc, e) => acc + (e.byBranch[branch] ?? 0), 0);
      if (branchUsed + units > branchCap + EPSILON) return false;
    }
    const totalUsed = reserve.total + acceptedRows
      .filter((e) => e.window === row.window)
      .reduce((acc, e) => acc + e.total, 0);
    if (totalUsed + row.total > win.total + EPSILON) return false;
  }
  return true;
}

// 替代方案：单冰面合同可整体改到 alternative 中可接受的冰面，份数取 alternative_quantity。
// 联用合同只有在数据显式给出整套替代冰面时才构造，避免擅自拆赛道。
function alternativePlans(ledger, contract) {
  const plans = [];
  const altQty = contract.alternative_quantity ?? {};
  if (contract.needs.length !== 1) return plans;
  for (const altRinkId of contract.alternative) {
    const qty = quantityFor(altQty, ledger, altRinkId);
    if (qty === undefined) continue;
    plans.push({ kind: 'alternative', rinkIds: [altRinkId], quantities: { [altRinkId]: qty } });
  }
  return plans;
}

// 承诺板：先扣修复必留，再按 priority 排已正式承诺（approved_at 非空）的合同；
// 未承诺合同只评估“若现在申请还能不能接”，不占用正式承诺。
export function buildCommitmentBoard(ledger, usage) {
  const reservations = repairReservations(ledger, usage);
  const acceptedRows = [];

  const committed = [];
  const ordered = [...ledger.contracts.values()]
    .filter((c) => c.approvedMs !== null)
    .sort((a, b) => a.priority - b.priority || a.approvedMs - b.approvedMs || a.id.localeCompare(b.id));

  for (const contract of ordered) {
    const originalRows = planDemand(ledger, contract, contract.needs, contract.quantity);
    const originalOk = feasibleAgainst(ledger, reservations, originalRows, acceptedRows);
    const entry = {
      contract: contract.id,
      tenant: contract.tenant,
      priority: contract.priority,
      status: originalOk ? 'committed_feasible' : 'committed_infeasible',
      plan: { kind: 'original', rinkIds: contract.needs, rows: originalRows },
      alternatives: [],
    };
    if (!originalOk) {
      // 大区降档时，能在另一块履行的部分不得随原方案一同取消：逐方案验证替代冰面。
      for (const plan of alternativePlans(ledger, contract)) {
        const rows = planDemand(ledger, contract, plan.rinkIds, plan.quantities);
        entry.alternatives.push({ ...plan, rows, feasible: feasibleAgainst(ledger, reservations, rows, acceptedRows) });
      }
      if (entry.alternatives.some((a) => a.feasible)) entry.status = 'committed_alternative_only';
    } else {
      acceptedRows.push(...originalRows);
    }
    committed.push(entry);
  }

  const inquiries = [...ledger.contracts.values()]
    .filter((c) => c.approvedMs === null)
    .map((contract) => {
      const originalRows = planDemand(ledger, contract, needs(contract), contract.quantity);
      const originalOk = feasibleAgainst(ledger, reservations, originalRows, acceptedRows);
      const alternatives = alternativePlans(ledger, contract).map((plan) => {
        const rows = planDemand(ledger, contract, plan.rinkIds, plan.quantities);
        return { ...plan, rows, feasible: feasibleAgainst(ledger, reservations, rows, acceptedRows) };
      });
      return {
        contract: contract.id,
        tenant: contract.tenant,
        status: originalOk ? 'can_commit' : (alternatives.some((a) => a.feasible) ? 'alternative_available' : 'cannot_commit'),
        plan: { kind: 'original', rinkIds: contract.needs, rows: originalRows },
        alternatives,
      };
    });

  return { reservations, committed, inquiries };
}

function needs(contract) {
  return contract.needs;
}

// 场务视角：每个供量窗口目前还可承诺多少、必留修复占用多少。
export function windowAvailability(ledger, usage, board) {
  return effectiveWindows(ledger).map((win) => {
    const reserve = board.reservations.get(win.id);
    const committedByBranch = {};
    let committedTotal = 0;
    for (const entry of board.committed) {
      if (entry.status !== 'committed_feasible') continue;
      for (const row of entry.plan.rows.filter((r) => r.window === win.id)) {
        committedTotal += row.total;
        for (const [branch, units] of Object.entries(row.byBranch)) {
          committedByBranch[branch] = (committedByBranch[branch] ?? 0) + units;
        }
      }
    }
    const byBranch = {};
    for (const [branch, cap] of Object.entries(win.branches)) {
      const used = (reserve.byBranch[branch] ?? 0) + (committedByBranch[branch] ?? 0);
      byBranch[branch] = {
        capacity: cap,
        repairReserved: round2(reserve.byBranch[branch] ?? 0),
        committed: round2(committedByBranch[branch] ?? 0),
        remaining: round2(cap - used),
      };
    }
    return {
      window: win.id,
      start: win.start,
      end: win.end,
      supersededBy: win.replacedById,
      totalCapacity: win.total,
      repairReserved: reserve.total,
      committed: round2(committedTotal),
      remainingTotal: round2(win.total - reserve.total - committedTotal),
      byBranch,
      repairEvidence: reserve.repairs.map((r) => ({ rink: r.rink, units: round2(r.units), evidence: r.evidence })),
    };
  });
}
