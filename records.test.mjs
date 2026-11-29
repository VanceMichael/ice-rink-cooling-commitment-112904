import assert from 'node:assert/strict';
import test from 'node:test';
import { loadRecords } from './inspect.mjs';

const all = await loadRecords();

test('来件各自有可复查的原始记录编号', () => {
  for (const [kind, rows] of Object.entries(all)) {
    assert.ok(Array.isArray(rows) && rows.length > 0, kind);
    assert.equal(new Set(rows.map(row => row.id)).size, rows.length, kind);
    for (const row of rows) assert.ok(typeof row.id === 'string' && row.id, kind);
  }
});

const references = [["events", "rink", "rinks"], ["events", "contract", "contracts"], ["meters", "capacity", "capacity"], ["meters", "replaces", "meters"], ["events", "offer", "events"], ["events", "window", "capacity"], ["statements", "contract", "contracts"], ["statements", "recorded_meter", "meters"]];
for (const [source, field, target] of references) {
  test(`${source}.${field} 的标识在 ${target} 中有来源`, () => {
    const ids = new Set(all[target].map(row => row.id));
    const linked = all[source].map(row => row[field]).filter(id => id !== null && id !== undefined);
    assert.ok(linked.length > 0);
    for (const id of linked) assert.ok(ids.has(id), `${source}.${field}：${id}`);
  });
}

test('合成来件含可以交叉核对的原始事实', () => {
  const original = all.statements[0];
  const corrected = all.meters.find(item => item.replaces === original.recorded_meter);
  assert.ok(Date.parse(corrected.received) > Date.parse(original.closed));
  const accepted = all.events.find(item => item.action === 'accept_shortened');
  const offer = all.events.find(item => item.id === accepted.offer);
  assert.ok(Date.parse(offer.offer_start) < Date.parse(offer.offer_end));
  assert.notEqual(offer.offer_start.slice(0, 10), offer.offer_end.slice(0, 10));
});
