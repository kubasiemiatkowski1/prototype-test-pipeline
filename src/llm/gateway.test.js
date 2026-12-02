'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGateway, BudgetExceeded } = require('./gateway');
const { MemoryBudgetStore } = require('./budget-store');

const NOW = new Date('2026-01-15T10:00:00Z');
const params = { model: 'model-small', max_tokens: 1000, messages: [{ role: 'user', content: 'hi' }] };
const okSend = async () => ({ text: 'ok', usage: { input_tokens: 10, output_tokens: 100 } });

function setup(overrides = {}) {
  const store = new MemoryBudgetStore();
  const logs = [];
  const alerts = [];
  const gw = createGateway({
    send: okSend,
    store,
    caps: { dailyUsd: 1, monthlyUsd: 10, perSource: { 'cheap-tool': { dailyUsd: 0.003 } } },
    logUsage: (e) => logs.push(e),
    alert: (a) => alerts.push(a),
    now: () => NOW,
    ...overrides,
  });
  return { gw, store, logs, alerts };
}

test('settles the reservation to the real cost and logs it', async () => {
  const { gw, store, logs } = setup();
  await gw.message(params, { source: 'brief-writer' });
  const expected = (10 * 1 + 100 * 5) / 1e6;
  assert.ok(Math.abs(store.used('day:2026-01-15') - expected) < 1e-12);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].success, true);
  assert.equal(logs[0].source, 'brief-writer');
});

test('blocks a call that would cross a per-source cap', async () => {
  const { gw, alerts } = setup();
  await assert.rejects(gw.message(params, { source: 'cheap-tool' }), BudgetExceeded);
  assert.equal(alerts[0].level, 'block');
  assert.equal(alerts[0].window, 'source-day');
});

test('a failed call releases its reservation', async () => {
  const { gw, store, logs } = setup({ send: async () => { throw new Error('provider down'); } });
  await assert.rejects(gw.message(params, { source: 'brief-writer' }), /provider down/);
  assert.equal(store.used('day:2026-01-15'), 0);
  assert.equal(logs[0].success, false);
});

test('warns once when a window passes the warning threshold', async () => {
  const { gw, alerts } = setup({ caps: { dailyUsd: 0.006 } });
  await gw.message(params, { source: 'a' });
  await gw.message(params, { source: 'a' }).catch(() => {});
  const warns = alerts.filter((a) => a.level === 'warn');
  assert.equal(warns.length, 1);
  assert.equal(warns[0].window, 'day');
});

test('requires a source and max_tokens', async () => {
  const { gw } = setup();
  await assert.rejects(gw.message(params, {}), /source is required/);
  await assert.rejects(gw.message({ model: 'model-small' }, { source: 'x' }), /max_tokens/);
});
