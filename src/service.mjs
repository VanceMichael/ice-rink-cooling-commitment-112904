// 用例装配层：把领域计算组合成对外查询，保持纯函数，便于测试与替换传输方式。
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { loadLedger, appendRecords, ValidationError } from './ledger.mjs';
import { reconstructUsage } from './usage.mjs';
import {
  buildCommitmentBoard, windowAvailability, effectiveWindows,
} from './capacity.mjs';
import { allocateAll, allocateWindow } from './metering.mjs';
import { billAll, billContract, reconcileStatements } from './billing.mjs';

export class RinkService {
  constructor(records) {
    this.replaceRecords(records);
  }

  replaceRecords(records) {
    this.records = records;
    this.ledger = loadLedger(records);
    this.usage = reconstructUsage(this.ledger);
    this.board = buildCommitmentBoard(this.ledger, this.usage);
  }

  ingest(incoming) {
    const merged = appendRecords(this.records, incoming);
    // 先全量解析校验，通过后才替换内存状态，避免半条坏数据污染台账。
    const nextLedger = loadLedger(merged);
    void nextLedger;
    this.replaceRecords(merged);
    return { ingested: Object.fromEntries(Object.entries(incoming).map(([k, v]) => [k, v.length])) };
  }

  // 场务：按供量窗口看还可承诺多少、必留修复占用。
  staffWindows() {
    return windowAvailability(this.ledger, this.usage, this.board);
  }

  // 场务：单个窗口的计量归集与缺表解释。
  staffMetering(windowId) {
    if (windowId) return allocateWindow(this.ledger, windowId, null, this.usage);
    return allocateAll(this.ledger, null, this.usage);
  }

  // 运营人：自己可继续办哪项活动、哪些实际营业/停场要承担费用。
  tenantView(tenant) {
    const contracts = [...this.ledger.contracts.values()].filter((c) => c.tenant === tenant);
    return contracts.map((contract) => {
      const commitment = this.board.committed.find((c) => c.contract === contract.id)
        ?? this.board.inquiries.find((c) => c.contract === contract.id)
        ?? null;
      const billing = contract.approvedMs !== null
        ? billContract(this.ledger, this.usage, this.board, contract.id)
        : null;
      return {
        contract: contract.id,
        needs: contract.needs,
        alternative: contract.alternative,
        approved: contract.approvedMs !== null,
        shortenedByConsent: contract.shortened_by_consent ?? false,
        continuesAfterInterruption: contract.continues_after_interruption ?? false,
        canContinue: this.#canContinue(commitment),
        commitment: commitment && {
          status: commitment.status,
          alternatives: commitment.alternatives.map((a) => ({
            rinkIds: a.rinkIds,
            feasible: a.feasible,
          })),
        },
        billing,
      };
    });
  }

  #canContinue(commitment) {
    if (!commitment) return false;
    if (commitment.status === 'committed_feasible' || commitment.status === 'can_commit') return true;
    return commitment.alternatives.some((a) => a.feasible);
  }

  bills() {
    return billAll(this.ledger, this.usage, this.board);
  }

  bill(contractId) {
    if (!this.ledger.contracts.has(contractId)) throw new ValidationError(`合同不存在：${contractId}`);
    return billContract(this.ledger, this.usage, this.board, contractId);
  }

  // 已关账：保留原结算，按结账时点与当前计量视图出差额。
  reconciliations() {
    const atClose = [...this.ledger.statements.values()].map((stmt) => {
      const windowId = this.ledger.meters.get(stmt.recorded_meter).capacity;
      return allocateWindow(this.ledger, windowId, stmt.closedMs, this.usage);
    });
    const nowWindowIds = atClose.map((a) => a.window);
    const now = nowWindowIds.map((id) => allocateWindow(this.ledger, id, null, this.usage));
    return reconcileStatements(this.ledger, this.usage, this.board, atClose, now);
  }

  capacityTrail() {
    // 报量改报证据链：计划报量、有效报量、reported 与 replaces。
    return this.ledger.capacity.windows
      .slice()
      .sort((a, b) => a.startMs - b.startMs || (a.reportedMs ?? 0) - (b.reportedMs ?? 0))
      .map((w) => ({
        id: w.id,
        start: w.start,
        end: w.end,
        total: w.total,
        branches: w.branches,
        reported: w.reported ?? null,
        replaces: w.replaces ?? null,
        effectiveNow: this.ledger.capacity.effective.some((e) => e.id === w.id),
        replacedBy: w.replacedById,
      }));
  }

  effectiveWindowIds() {
    return effectiveWindows(this.ledger).map((w) => w.id);
  }
}

export async function createServiceFromFile(file) {
  const path = file instanceof URL ? fileURLToPath(file) : file;
  const records = JSON.parse(await readFile(path, 'utf8'));
  return new RinkService(records);
}

export { ValidationError };
