import assert from 'node:assert/strict';
import test from 'node:test';
import { newService } from './helpers.mjs';
import { contractPerformance, acceptedChanges } from '../src/usage.mjs';

test('联用合同只有两片同时开场的分钟算足约，单片仍开分钟保留不计费', async () => {
  const svc = await newService();
  const cn1 = svc.ledger.contracts.get('CN1');
  const perf = contractPerformance(svc.usage, cn1);
  assert.equal(perf.jointMinutes, 74);
  // RA 比 RB 多开 1 分钟（23:29 RB 停，23:30 RA 停），只作事实保留。
  assert.deepEqual(perf.singleRinkMinutes, { RA: 1, RB: 0 });
});

test('晚到的停场回报按事件实际 at 认定中途停场，另一块正常营业不受影响', async () => {
  const svc = await newService();
  const e8 = svc.ledger.events.get('E8');
  assert.ok(e8.reportedMs > e8.atMs, 'E8 是晚到回报');
  const rc = svc.usage.business.find((i) => i.rink === 'RC');
  assert.equal((rc.endMs - rc.startMs) / 60000, 30);
  // 同一时刻 RA 的 CN2 改场营业独立成立。
  const ra = svc.usage.business.find((i) => i.rink === 'RA' && i.contract === 'CN2');
  assert.equal((ra.endMs - ra.startMs) / 60000, 30);
});

test('只有 accept_shortened 实际确认的改场窗口计入履约，change_offer 本身不算', async () => {
  const svc = await newService();
  const cn2 = svc.ledger.contracts.get('CN2');
  const changes = acceptedChanges(svc.ledger, 'CN2');
  assert.equal(changes.length, 1);
  assert.equal(changes[0].acceptance, 'E10');
  const bill = svc.bill('CN2');
  const changeLine = bill.lines.find((l) => l.kind === 'change_business');
  assert.equal(changeLine.minutes, 30);
  void cn2;
});

test('修复区间还原授权留量，未完工修复标记 openEnded 且不擅自封口', async () => {
  const svc = await newService();
  const closed = svc.usage.repairs.find((r) => r.rink === 'RB' && r.endMs !== null);
  assert.equal(closed.authorizedUnits, 4);
  const openEnded = svc.usage.repairs.find((r) => r.openEnded);
  assert.equal(openEnded.rink, 'RB');
  assert.equal(openEnded.authorizedUnits, 16);
});

test('同冰面不同合同的营业区间不串单', async () => {
  const svc = await newService();
  const rc = svc.usage.business.filter((i) => i.rink === 'RC');
  assert.equal(rc.length, 1);
  assert.equal(rc[0].contract, 'CN2');
});
