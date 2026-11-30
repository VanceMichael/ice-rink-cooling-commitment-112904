import assert from 'node:assert/strict';
import test from 'node:test';
import { loadLedger, ValidationError, appendRecords } from '../src/ledger.mjs';
import { newService } from './helpers.mjs';
import { readFile } from 'node:fs/promises';

async function rawRecords() {
  return JSON.parse(await readFile(new URL('../records.json', import.meta.url), 'utf8'));
}

test('供量改报：replaces 链解析为唯一有效报量，计划报量保留为证据', async () => {
  const svc = await newService();
  const trail = svc.capacityTrail().filter((w) => w.start === '2026-11-29T23:30:00+08:00');
  assert.equal(trail.length, 2);
  const plan = trail.find((w) => w.id === 'cap2-plan');
  const effective = trail.find((w) => w.id === 'cap2');
  assert.equal(plan.effectiveNow, false);
  assert.equal(plan.replacedBy, 'cap2');
  assert.equal(effective.effectiveNow, true);
  assert.equal(effective.total, 31);
});

test('改报必须同窗口且 reported 晚于原报量，否则拒绝整批来件', async () => {
  const records = await rawRecords();
  records.capacity.push({
    id: 'cap-bad',
    start: '2026-11-29T23:30:00+08:00',
    end: '2026-11-30T00:30:00+08:00',
    total: 9,
    branches: { A: 1, B: 1, C: 1 },
    reported: '2026-11-28T09:00:00+08:00',
    replaces: 'cap2-plan',
  });
  assert.throws(() => loadLedger(records), ValidationError);
});

test('新进来件先整体校验再落账，坏数据不污染当前台账', async () => {
  const svc = await newService();
  const before = svc.effectiveWindowIds();
  assert.throws(() => svc.ingest({
    capacity: [{
      id: 'cap1', start: '2026-12-01T00:00:00+08:00', end: '2026-12-01T01:00:00+08:00',
      total: 10, branches: { A: 10 },
    }],
  }), ValidationError);
  assert.deepEqual(svc.effectiveWindowIds(), before);
});

test('appendRecords 深拷贝原始来件，外部再改不影响台账', async () => {
  const records = await rawRecords();
  const incoming = { rinks: [{ id: 'RD', branch: 'D', adjacent: [], maintenance_min: 3 }] };
  const merged = appendRecords(records, incoming);
  incoming.rinks[0].id = 'MUTATED';
  assert.equal(merged.rinks.some((r) => r.id === 'MUTATED'), false);
  assert.equal(merged.rinks.some((r) => r.id === 'RD'), true);
});
