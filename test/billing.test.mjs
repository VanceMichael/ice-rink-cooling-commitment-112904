import assert from 'node:assert/strict';
import test from 'node:test';
import { newService } from './helpers.mjs';

test('联用合同按同时开场分钟计原方案营业费，单片分钟保留但不收费', async () => {
  const svc = await newService();
  const bill = svc.bill('CN1');
  const original = bill.lines.find((l) => l.kind === 'original_business');
  assert.equal(original.minutes, 74);
  assert.equal(original.cents, 74 * 920);
  assert.deepEqual(bill.singleRinkMinutesKept, { RA: 1, RB: 0 });
});

test('面已预约却没有可用冷量：CN1 在 cap2 的 B 支路无余量且无确认改场，按 stopped 单价赔付', async () => {
  const svc = await newService();
  const bill = svc.bill('CN1');
  const credit = bill.lines.find((l) => l.kind === 'no_cooling_credit');
  assert.equal(credit.minutes, 16);
  assert.equal(credit.cents, 16 * 350);
  assert.equal(credit.detail.window, 'cap2');
  assert.equal(credit.detail.exhaustedBranch, 'B');
  assert.equal(bill.totals.netReceivableCents, 74 * 920 - 16 * 350);
});

test('改场只有运营方实际确认的窗口计履约，临时停场按不可追罚补贴', async () => {
  const svc = await newService();
  const bill = svc.bill('CN2');
  const original = bill.lines.find((l) => l.kind === 'original_business');
  const change = bill.lines.find((l) => l.kind === 'change_business');
  const stopped = bill.lines.find((l) => l.kind === 'stopped_credit');
  assert.equal(original.minutes, 30);
  assert.equal(change.minutes, 30);
  assert.equal(change.detail.windows[0].acceptance, 'E10');
  // 原方案 55 分钟只兑现 30，25 分钟临时停场；改场 30 分钟是续做，不冲减停场责任。
  assert.equal(stopped.minutes, 25);
  assert.equal(stopped.cents, 25 * 175);
  assert.equal(bill.totals.businessCents, 60 * 480);
});

test('未正式承诺的合同不出账单，运营人视图只给可继续办的活动', async () => {
  const svc = await newService();
  assert.equal(svc.bills().some((b) => b.contract === 'CN3'), false);
  const view = svc.tenantView('market')[0];
  assert.equal(view.approved, false);
  assert.equal(view.billing, null);
  assert.equal(view.canContinue, true);
  assert.equal(view.commitment.status, 'alternative_available');
});

test('四类费用分列且每条带证据编号，金额单位为分', async () => {
  const svc = await newService();
  const kinds = new Set(svc.bills().flatMap((b) => b.lines.map((l) => l.kind)));
  for (const kind of ['original_business', 'change_business', 'stopped_credit', 'no_cooling_credit']) {
    assert.ok(kinds.has(kind), kind);
  }
  for (const bill of svc.bills()) {
    assert.ok(Array.isArray(bill.evidence) && bill.evidence.length > 0);
    for (const line of bill.lines) assert.equal(Number.isInteger(line.cents), true);
  }
});

test('已关账保留原结算，订正只出差额：AC1 金额差额为 0，C 支路冷量 +2 份', async () => {
  const svc = await newService();
  const [rec] = svc.reconciliations();
  assert.equal(rec.kept.businessCents, 28800);
  assert.equal(rec.kept.stoppedCreditCents, 4375);
  assert.deepEqual(rec.centsDifference, { business: 0, credit: 0 });
  const deltaC = rec.meterDeltas.find((d) => d.branch === 'C');
  assert.equal(deltaC.deltaUnits, 2);
  assert.equal(deltaC.unitsBefore, 10);
  assert.equal(deltaC.unitsAfter, 12);
  assert.equal(rec.correctionEvidence[0].id, 'RE5');
});
