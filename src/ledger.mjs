// 台账层：只读地把原始来件（records.json 的分组结构）解析成带索引的领域对象。
// 晚到、被替换、未核实的来件都保留，解析结果同时给出“当前有效视图”和原始证据链。
import { t, MINUTE } from './time.mjs';

export class ValidationError extends Error {
  constructor(message, details = []) {
    super(message);
    this.name = 'ValidationError';
    this.details = details;
  }
}

function index(rows) {
  const map = new Map();
  for (const row of rows) {
    if (!row || typeof row.id !== 'string' || !row.id) {
      throw new ValidationError('每条来件都必须有字符串 id');
    }
    if (map.has(row.id)) throw new ValidationError(`来件编号重复：${row.id}`);
    map.set(row.id, row);
  }
  return map;
}

// 解析冰面：branch 是其挂接的制冷支路，adjacent 是可联用的相邻冰面。
function buildRinks(rows) {
  const rinks = new Map();
  for (const row of rows) {
    rinks.set(row.id, {
      ...row,
      adjacent: [...(row.adjacent ?? [])],
      maintenanceMin: row.maintenance_min,
    });
  }
  return rinks;
}

// 解析供量窗口，并按 replaces 链确定同一时间窗的当前有效报量。
// 冷源班组可以先报计划，再临时改报；被替换的计划报文保留为证据。
function buildCapacity(rows) {
  const windows = rows.map((row) => ({
    ...row,
    startMs: t(row.start),
    endMs: t(row.end),
    reportedMs: row.reported ? t(row.reported) : null,
    replacedById: null,
  }));
  if (windows.some((w) => w.endMs <= w.startMs)) {
    throw new ValidationError('供量窗口的 end 必须晚于 start');
  }
  const byId = index(windows);
  const byWindowKey = new Map();
  for (const win of windows) {
    if (win.replaces) {
      const prev = byId.get(win.replaces);
      if (!prev) throw new ValidationError(`供量 ${win.id} 的 replaces 无来源：${win.replaces}`);
      if (prev.start !== win.start || prev.end !== win.end) {
        throw new ValidationError(`供量改报 ${win.id} 必须与原报量同窗口`);
      }
      if (win.reportedMs == null || !prev.reported || win.reportedMs <= t(prev.reported)) {
        throw new ValidationError(`供量改报 ${win.id} 的 reported 必须晚于原报量`);
      }
    }
    const key = `${win.start}|${win.end}`;
    if (!byWindowKey.has(key)) byWindowKey.set(key, []);
    byWindowKey.get(key).push(win);
  }
  const effective = [];
  for (const group of byWindowKey.values()) {
    const replaced = new Set(group.map((w) => w.replaces).filter(Boolean));
    const heads = group.filter((w) => !replaced.has(w.id));
    if (heads.length !== 1) {
      throw new ValidationError('同一供量窗口在替换链后必须恰好剩一条有效报量');
    }
    const head = heads[0];
    effective.push(head);
    for (const win of group) if (win.id !== head.id) win.replacedById = head.id;
  }
  effective.sort((a, b) => a.startMs - b.startMs);
  return { byId, windows, effective };
}

function buildContracts(rows, rinks) {
  const contracts = new Map();
  for (const row of rows) {
    for (const rinkId of row.needs) {
      if (!rinks.has(rinkId)) throw new ValidationError(`合同 ${row.id} 引用未知冰面：${rinkId}`);
    }
    for (const rinkId of row.alternative ?? []) {
      if (!rinks.has(rinkId)) throw new ValidationError(`合同 ${row.id} 的替代冰面未知：${rinkId}`);
    }
    contracts.set(row.id, {
      ...row,
      alternative: [...(row.alternative ?? [])],
      approvedMs: row.approved_at ? t(row.approved_at) : null,
      requestedStartMs: t(row.requested_start),
      plannedEndMs: t(row.requested_start) + row.net_minutes * MINUTE,
    });
  }
  return contracts;
}

function buildEvents(rows, refs) {
  const events = index(rows);
  const knownActions = new Set([
    'open', 'stopped', 'repair_started', 'repair_finished', 'change_offer', 'accept_shortened',
  ]);
  for (const row of rows) {
    if (!knownActions.has(row.action)) throw new ValidationError(`事件 ${row.id} 动作未知：${row.action}`);
    if (!refs.rinks.has(row.rink)) throw new ValidationError(`事件 ${row.id} 引用未知冰面：${row.rink}`);
    if (row.contract && !refs.contracts.has(row.contract)) {
      throw new ValidationError(`事件 ${row.id} 引用未知合同：${row.contract}`);
    }
    if (row.window && !refs.capacity.byId.has(row.window)) {
      throw new ValidationError(`事件 ${row.id} 引用未知供量窗口：${row.window}`);
    }
    if (row.offer && !events.has(row.offer)) {
      throw new ValidationError(`事件 ${row.id} 引用未知提议：${row.offer}`);
    }
    if (row.action === 'change_offer') {
      if (!row.contract) throw new ValidationError(`改场提议 ${row.id} 必须引用合同`);
      const contract = refs.contracts.get(row.contract);
      const allowed = new Set([...contract.needs, ...contract.alternative]);
      if (!allowed.has(row.rink)) {
        throw new ValidationError(`改场提议 ${row.id} 的冰面 ${row.rink} 不在合同 ${row.contract} 可接受范围内`);
      }
      if (Date.parse(row.offer_start) >= Date.parse(row.offer_end)) {
        throw new ValidationError(`改场提议 ${row.id} 必须是连续的非空时间窗`);
      }
    }
    if (row.action === 'accept_shortened') {
      const contract = refs.contracts.get(row.contract);
      if (!contract.shortened_by_consent) {
        throw new ValidationError(`合同 ${row.contract} 未约定 shortened_by_consent，缩短改场须运营方有权确认，事件 ${row.id} 无效`);
      }
      if (!contract.continues_after_interruption) {
        throw new ValidationError(`合同 ${row.contract} 约定中断后不可续做，不能接受改场续做，事件 ${row.id} 无效`);
      }
      const offer = events.get(row.offer);
      if (offer.action !== 'change_offer') {
        throw new ValidationError(`事件 ${row.id} 接受的不是改场提议：${row.offer}`);
      }
      if (t(row.at) < t(offer.at)) {
        throw new ValidationError(`事件 ${row.id} 的确认时间不能早于提议 ${row.offer}`);
      }
    }
    row.atMs = t(row.at);
    row.reportedMs = row.reported ? t(row.reported) : null;
  }
  return events;
}

function buildMeters(rows, refs) {
  const meters = index(rows);
  for (const row of rows) {
    if (!refs.capacity.byId.has(row.capacity)) {
      throw new ValidationError(`计量 ${row.id} 引用未知供量窗口：${row.capacity}`);
    }
    if (row.replaces && !meters.has(row.replaces)) {
      throw new ValidationError(`计量 ${row.id} 的 replaces 无来源：${row.replaces}`);
    }
    if (row.contract && !refs.contracts.has(row.contract)) {
      throw new ValidationError(`计量 ${row.id} 引用未知合同：${row.contract}`);
    }
    if (!['main', 'branch'].includes(row.meter) && !refs.rinks.values().some((r) => r.branch === row.meter)) {
      throw new ValidationError(`计量 ${row.id} 的表号未知：${row.meter}`);
    }
    if (!['all', 'business', 'repair'].includes(row.purpose)) {
      throw new ValidationError(`计量 ${row.id} 的用途未知：${row.purpose}`);
    }
    row.receivedMs = row.received ? t(row.received) : null;
  }
  return meters;
}

function buildStatements(rows, refs) {
  const statements = index(rows);
  for (const row of rows) {
    if (!refs.contracts.has(row.contract)) throw new ValidationError(`账单 ${row.id} 引用未知合同：${row.contract}`);
    if (!refs.meters.has(row.recorded_meter)) throw new ValidationError(`账单 ${row.id} 引用未知计量：${row.recorded_meter}`);
    row.closedMs = t(row.closed);
  }
  return statements;
}

export function loadLedger(records) {
  const refs = { rinks: buildRinks(records.rinks ?? []) };
  refs.capacity = buildCapacity(records.capacity ?? []);
  refs.contracts = buildContracts(records.contracts ?? [], refs.rinks);
  refs.events = buildEvents(records.events ?? [], refs);
  refs.meters = buildMeters(records.meters ?? [], refs);
  refs.statements = buildStatements(records.statements ?? [], refs);
  return refs;
}

// 供新来件进入内存台账时使用：两侧都深拷贝，外部再改入参不影响已解析台账。
export function appendRecords(current, incoming) {
  const merged = structuredClone(current);
  for (const kind of Object.keys(incoming)) {
    if (!Object.hasOwn(merged, kind)) throw new ValidationError(`资料类别不存在：${kind}`);
    merged[kind].push(...structuredClone(incoming[kind]));
  }
  return merged;
}
