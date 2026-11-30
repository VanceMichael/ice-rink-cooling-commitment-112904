// 计量归集：
// - 有效总表扣除有证据的修复量和已证实的支路量后，恰好一处营业支路缺表时可暂挂余量；
//   缺表处超过一个列为未结（unresolved），并说明缺的证据。
// - 修复实际冷量单列，绝不计入租户营业用量。
// - replaces 指向同一窗口同一表的旧读数；账单订正带 received，旧账按结账时点可见的读数还原。
import { round2, EPSILON } from './time.mjs';

function effectiveReadings(ledger, windowId, asOfMs = null) {
  const rows = [...ledger.meters.values()].filter((m) => m.capacity === windowId);
  const visible = rows.filter((m) => asOfMs === null || m.receivedMs === null || m.receivedMs <= asOfMs);
  const replaced = new Set(visible.map((m) => m.replaces).filter(Boolean));
  return visible.filter((m) => !replaced.has(m.id));
}

function branchesOfWindow(ledger, win) {
  return Object.keys(win.branches).sort();
}

// 单个供量窗口的归集结果。usage 提供现场开场事实：只有窗口内实际有营业开场的支路
// 才需要营业表；仅承担修复的支路不列入“缺营业表”，修复冷量也不会被错算成租户营业量。
export function allocateWindow(ledger, windowId, asOfMs = null, usage = null) {
  const win = ledger.capacity.byId.get(windowId);
  const readings = effectiveReadings(ledger, windowId, asOfMs);
  const main = readings.find((m) => m.meter === 'main' && m.verified && typeof m.quantity === 'number') ?? null;

  const branchRows = readings.filter((m) => m.meter !== 'main');
  const repairByBranch = {};
  const repairEvidence = [];
  const businessByBranch = {};
  const missingBusinessBranches = [];

  // 现场营业支路：该窗口内存在已闭合 open/stopped 区间（半开区间相交）的支路。
  // 尚未回报停场的开口区间不计入归集，避免把未证实的营业当成缺表依据。
  const activeBusinessBranches = new Set();
  if (usage) {
    for (const interval of usage.business) {
      if (interval.endMs === null) continue;
      if (Math.max(interval.startMs, win.startMs) < Math.min(interval.endMs, win.endMs)) {
        activeBusinessBranches.add(ledger.rinks.get(interval.rink).branch);
      }
    }
  }
  const businessBranches = (usage && activeBusinessBranches.size > 0)
    ? [...activeBusinessBranches].sort()
    : branchesOfWindow(ledger, win);

  for (const branch of branchesOfWindow(ledger, win)) {
    const repair = branchRows.find((m) => m.meter === branch && m.purpose === 'repair' && m.verified && typeof m.quantity === 'number');
    if (repair) {
      repairByBranch[branch] = repair.quantity;
      repairEvidence.push(repair.id);
    }
    if (!businessBranches.includes(branch)) continue;
    const biz = branchRows.find((m) => m.meter === branch && m.purpose === 'business');
    if (biz && biz.verified && typeof biz.quantity === 'number') {
      businessByBranch[branch] = { units: biz.quantity, status: 'verified', evidence: biz.id, contract: biz.contract ?? null };
    } else {
      // 未核实、缺数或根本没有来件，都算缺表。
      const evidence = biz ? biz.id : null;
      missingBusinessBranches.push({ branch, evidence, reason: biz ? '支路读数未核实或数量缺失' : '缺少该支路营业表读数' });
    }
  }

  const repairTotal = round2(Object.values(repairByBranch).reduce((a, b) => a + b, 0));
  const verifiedBusinessTotal = round2(Object.values(businessByBranch).reduce((a, b) => a + b.units, 0));
  const branchTotal = round2(repairTotal + verifiedBusinessTotal);

  const result = {
    window: windowId,
    asOf: asOfMs,
    mainMeter: main ? { id: main.id, units: main.quantity } : null,
    repair: { total: repairTotal, byBranch: repairByBranch, evidence: repairEvidence },
    business: { ...Object.fromEntries(Object.entries(businessByBranch).map(([k, v]) => [k, v])) },
    missingBusinessBranches,
    provisional: [],
    unresolved: [],
    status: 'allocated',
    notes: [],
  };

  if (!main) {
    result.status = 'no_main_meter';
    result.notes.push('无已核实有效总表，支路归集仅按支路来件列示');
    return result;
  }

  const residual = round2(main.quantity - branchTotal);
  result.residualAfterKnown = residual;
  if (residual < -EPSILON) {
    result.status = 'unresolved';
    result.unresolved.push({ reason: '支路量之和超过有效总表', main: main.quantity, branchTotal });
    return result;
  }

  if (missingBusinessBranches.length === 0) {
    if (residual > EPSILON) {
      // 全支路都有表但仍有余量：没有可归属的支路，只能挂未结。
      result.status = 'unresolved';
      result.unresolved.push({ reason: '总表余量无法归属：各支路营业表均已齐，仍缺可解释余量的证据', residual });
    }
    return result;
  }

  if (missingBusinessBranches.length === 1) {
    const [{ branch, evidence, reason }] = missingBusinessBranches;
    result.business[branch] = {
      units: residual,
      status: 'provisional',
      evidence,
      contract: branchRows.find((m) => m.meter === branch && m.purpose === 'business')?.contract ?? null,
      note: `暂估：${reason}；按总表 ${main.quantity} 扣除已证据量 ${branchTotal} 后余量挂账`,
    };
    result.provisional.push({ branch, units: residual, evidence });
    result.status = 'provisional';
    result.notes.push(`支路 ${branch} 缺表，余量 ${residual} 份暂挂，待支路读数核实后订正`);
    return result;
  }

  result.status = 'unresolved';
  result.unresolved.push(
    ...missingBusinessBranches.map((m) => ({ reason: `营业支路 ${m.branch} 缺表，且缺表处超过一个，无法在归集协议下暂估`, ...m })),
  );
  return result;
}

export function allocateAll(ledger, asOfMs = null, usage = null) {
  return ledger.capacity.effective.map((win) => allocateWindow(ledger, win.id, asOfMs, usage));
}

// 某合同在某窗口的营业用量：已证实的支路读数直接归属，暂估量按合同引用保留暂估标记。
export function businessUsageForContract(ledger, allocation, contractId) {
  const out = [];
  for (const [branch, item] of Object.entries(allocation.business)) {
    if (item.contract === contractId) {
      out.push({ branch, ...item });
    }
  }
  return out;
}
