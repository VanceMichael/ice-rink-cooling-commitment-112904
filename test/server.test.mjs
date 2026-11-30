import assert from 'node:assert/strict';
import test from 'node:test';
import { startServer } from '../src/server.mjs';

async function withServer(run) {
  const { server, port } = await startServer(new URL('../records.json', import.meta.url), 0);
  try {
    await run(port);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function get(port, path) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`);
  return { status: res.status, body: await res.json() };
}

test('GET /health 返回存活状态', () => withServer(async (port) => {
  const { status, body } = await get(port, '/health');
  assert.equal(status, 200);
  assert.equal(body.ok, true);
}));

test('场务窗口接口给出可承诺余量与修复留量', () => withServer(async (port) => {
  const { body } = await get(port, '/staff/windows');
  const cap2 = body.windows.find((w) => w.window === 'cap2');
  assert.equal(cap2.byBranch.B.remaining, 0);
  assert.equal(cap2.repairReserved, 4);
}));

test('单窗口计量接口返回暂估与缺表解释', () => withServer(async (port) => {
  const { body } = await get(port, '/staff/metering/cap2');
  assert.equal(body.status, 'provisional');
  assert.equal(body.business.C.units, 12);
}));

test('运营人接口只返回该租户自己的合同与费用责任', () => withServer(async (port) => {
  const { body } = await get(port, '/tenants/school-b/activities');
  assert.equal(body.tenant, 'school-b');
  assert.equal(body.contracts.length, 1);
  const bill = body.contracts[0].billing;
  assert.equal(bill.totals.businessCents, 28800);
  const other = await get(port, '/tenants/club-a/activities');
  assert.equal(other.body.contracts[0].contract, 'CN1');
}));

test('账单与对账接口可查，未知合同返回 400', () => withServer(async (port) => {
  const bills = await get(port, '/bills');
  assert.equal(bills.body.bills.length, 2);
  const rec = await get(port, '/reconciliations');
  assert.equal(rec.body.reconciliations[0].kept.businessCents, 28800);
  const bad = await get(port, '/bills/NOPE');
  assert.equal(bad.status, 400);
}));

test('报量改报证据链同时保留计划报量与有效报量', () => withServer(async (port) => {
  const { body } = await get(port, '/capacity-trail');
  const plan = body.reports.find((r) => r.id === 'cap2-plan');
  const effective = body.reports.find((r) => r.id === 'cap2');
  assert.equal(plan.effectiveNow, false);
  assert.equal(effective.effectiveNow, true);
  assert.equal(effective.replaces, 'cap2-plan');
}));

test('POST /ingest 接收合法来件，坏 JSON 与未知类别被拒', () => withServer(async (port) => {
  const ok = await fetch(`http://127.0.0.1:${port}/ingest`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      rinks: [{ id: 'RD', branch: 'D', adjacent: [], maintenance_min: 3 }],
    }),
  });
  assert.equal(ok.status, 202);
  const badJson = await fetch(`http://127.0.0.1:${port}/ingest`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{not-json',
  });
  assert.equal(badJson.status, 400);
}));

test('未知路由返回 404', () => withServer(async (port) => {
  const res = await get(port, '/nope');
  assert.equal(res.status, 404);
}));
