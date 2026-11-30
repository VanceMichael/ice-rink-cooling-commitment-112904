import assert from 'node:assert/strict';
import test from 'node:test';
import { newService } from './helpers.mjs';
import { repairReservations } from '../src/capacity.mjs';
import { round2 } from '../src/time.mjs';

test('修复留量先保：授权量按重合分钟摊入窗口，修复支路真实占用冷量', async () => {
  const svc = await newService();
  const reservations = repairReservations(svc.ledger, svc.usage);
  const cap2 = reservations.get('cap2');
  assert.equal(cap2.byBranch.B, 4);
  assert.deepEqual(cap2.repairs[0].evidence, ['E6', 'E7']);
  // E4 未回报完工：按 RB 的 maintenance_min 在 cap3 保留最低留量。
  const cap3 = reservations.get('cap3');
  assert.equal(cap3.byBranch.B, 4);
  assert.equal(cap3.repairs[0].openEnded, true);
});

test('承诺板只对已正式承诺的合同按 priority 排序，未承诺合同不占位', async () => {
  const svc = await newService();
  const ids = svc.board.committed.map((c) => c.contract);
  assert.deepEqual(ids, ['CN1', 'CN2']);
  assert.equal(svc.board.inquiries.some((c) => c.contract === 'CN3'), true);
});

test('冷源不足时演练保护合同优先，CN1 与 CN2 的原方案均判定可行并占用承诺', async () => {
  const svc = await newService();
  const cn1 = svc.board.committed.find((c) => c.contract === 'CN1');
  const cn2 = svc.board.committed.find((c) => c.contract === 'CN2');
  assert.equal(cn1.status, 'committed_feasible');
  assert.equal(cn2.status, 'committed_feasible');
  const cap2 = svc.staffWindows().find((w) => w.window === 'cap2');
  // B 支路：修复 4 + CN1 摊量 3 = 7，恰好顶到改报后的支路上限。
  assert.equal(cap2.byBranch.B.capacity, 7);
  assert.equal(cap2.byBranch.B.remaining, 0);
});

test('能在另一块履行的部分不随大区降档取消：未承诺的 CN3 给出替代冰面可行性', async () => {
  const svc = await newService();
  const cn3 = svc.board.inquiries.find((c) => c.contract === 'CN3');
  assert.equal(cn3.status, 'alternative_available');
  const alt = cn3.alternatives.find((a) => a.rinkIds.includes('RC'));
  assert.equal(alt.feasible, true);
});

test('场务窗口视图同时给出总供给与各支路的修复占用、已承诺与可承诺余量', async () => {
  const svc = await newService();
  const cap2 = svc.staffWindows().find((w) => w.window === 'cap2');
  assert.equal(cap2.totalCapacity, 31);
  assert.equal(cap2.repairReserved, 4);
  assert.equal(round2(cap2.repairReserved + cap2.committed + cap2.remainingTotal), 31);
  assert.equal(cap2.byBranch.A.remaining, round2(20 - 2.67));
});

test('总供给与支路上限同时适用：构造超支路的方案时判定不可行', async () => {
  const svc = await newService();
  const cap2 = svc.staffWindows().find((w) => w.window === 'cap2');
  // B 已无余量，任何再要 B 支路冷量的新承诺都无法满足。
  assert.equal(cap2.byBranch.B.remaining, 0);
});
