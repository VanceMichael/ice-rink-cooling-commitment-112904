import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { loadLedger, ValidationError } from '../src/ledger.mjs';

async function rawRecords() {
  return JSON.parse(await readFile(new URL('../records.json', import.meta.url), 'utf8'));
}

test('合同未约定 shortened_by_consent 时，接受缩短的来件被拒绝', async () => {
  const records = await rawRecords();
  // CN3 明确 shortened_by_consent=false，给它挂一个 accept_shortened 必须失败。
  records.events.push({
    id: 'E-BAD-1', rink: 'RC', contract: 'CN3', action: 'accept_shortened',
    at: '2026-11-29T23:50:00+08:00', offer: 'E9',
  });
  assert.throws(() => loadLedger(records), ValidationError);
});

test('合同约定中断后不可续做时，改场续做被拒绝', async () => {
  const records = await rawRecords();
  // CN1 continues_after_interruption=false，即使补一个提议也不能接受续做。
  records.events.push(
    {
      id: 'E-OFFER-CN1', rink: 'RA', contract: 'CN1', action: 'change_offer',
      at: '2026-11-29T23:31:00+08:00',
      offer_start: '2026-11-29T23:50:00+08:00', offer_end: '2026-11-30T00:20:00+08:00',
    },
    {
      id: 'E-ACC-CN1', rink: 'RA', contract: 'CN1', action: 'accept_shortened',
      at: '2026-11-29T23:35:00+08:00', offer: 'E-OFFER-CN1',
    },
  );
  assert.throws(() => loadLedger(records), ValidationError);
});

test('改场提议的冰面必须在合同可接受范围内', async () => {
  const records = await rawRecords();
  records.events.push({
    id: 'E-BAD-RINK', rink: 'RB', contract: 'CN2', action: 'change_offer',
    at: '2026-11-29T23:40:00+08:00',
    offer_start: '2026-11-29T23:55:00+08:00', offer_end: '2026-11-30T00:20:00+08:00',
  });
  assert.throws(() => loadLedger(records), ValidationError);
});

test('现有样本的 CN2 改场确认在合同允许范围内，整体台账可正常解析', async () => {
  const records = await rawRecords();
  assert.doesNotThrow(() => loadLedger(records));
});
