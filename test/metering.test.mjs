import assert from 'node:assert/strict';
import test from 'node:test';
import { newService } from './helpers.mjs';
import { allocateWindow } from '../src/metering.mjs';

test('有效总表扣除有证据的修复与已证实支路量后，恰好一处营业支路缺表可暂估', async () => {
  const svc = await newService();
  const cap2 = svc.staffMetering('cap2');
  assert.equal(cap2.status, 'provisional');
  assert.equal(cap2.mainMeter.id, 'RE5');
  assert.equal(cap2.repair.total, 4);
  assert.equal(cap2.business.A.units, 10);
  assert.equal(cap2.business.A.status, 'verified');
  // RE5=26，减修复 4、减 A 支路 10，余量 12 挂在唯一缺表的 C 支路。
  assert.equal(cap2.business.C.units, 12);
  assert.equal(cap2.business.C.status, 'provisional');
  assert.equal(cap2.business.C.evidence, 'RE4');
  assert.deepEqual(cap2.provisional.map((p) => p.branch), ['C']);
});

test('修复实际冷量不计入租户营业用量', async () => {
  const svc = await newService();
  const cap2 = svc.staffMetering('cap2');
  assert.ok(!('B' in cap2.business), 'B 支路只有修复，不产生营业用量');
  assert.deepEqual(cap2.repair.byBranch, { B: 4 });
});

test('缺表处超过一个列为未结，并说明缺的证据', async () => {
  const svc = await newService();
  const cloned = structuredClone(svc.records);
  // 去掉 RE4，使 C 既无核实读数也无来件；再人为让 A 也失去营业表，制造两处缺表。
  cloned.meters = cloned.meters.filter((m) => !['RE2', 'RE4'].includes(m.id));
  svc.replaceRecords(cloned);
  const cap2 = svc.staffMetering('cap2');
  assert.equal(cap2.status, 'unresolved');
  assert.ok(cap2.unresolved.length >= 2);
  assert.ok(cap2.unresolved.every((u) => u.reason.includes('缺')));
});

test('无总表的窗口不强行归集，状态为 no_main_meter 且保留支路修复证据', async () => {
  const svc = await newService();
  const cap3 = svc.staffMetering('cap3');
  assert.equal(cap3.status, 'no_main_meter');
  assert.equal(cap3.repair.byBranch.B, 16);
});

test('账期截止视角：结账时只见到 RE1（暂估 10），RE5 订正后暂估变 12', async () => {
  const svc = await newService();
  const close = Date.parse('2026-12-01T10:00:00+08:00');
  const atClose = allocateWindow(svc.ledger, 'cap2', close, svc.usage);
  assert.equal(atClose.mainMeter.id, 'RE1');
  assert.equal(atClose.business.C.units, 10);
  const now = allocateWindow(svc.ledger, 'cap2', null, svc.usage);
  assert.equal(now.mainMeter.id, 'RE5');
  assert.equal(now.business.C.units, 12);
});
