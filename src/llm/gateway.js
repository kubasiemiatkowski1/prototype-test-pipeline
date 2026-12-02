'use strict';

const { estimateCost, costOf } = require('./pricing');

/**
 * One way in to the LLM provider for the whole codebase.
 *
 * Every call:
 *   1. names its source (the tool or job making it)
 *   2. reserves its worst-case cost against daily, monthly and per-source caps
 *   3. runs, then settles the reservation to the real cost
 *   4. is logged with tokens, cost, latency and outcome
 *
 * A CI check (scripts/check-llm-imports.js) fails the build if any other file
 * imports the provider SDK, so nothing can go around the caps.
 */

class BudgetExceeded extends Error {
  constructor(block, source) {
    super(`LLM budget reached (${block.window} cap $${block.capUsd}, used $${block.usedUsd.toFixed(2)})`);
    this.name = 'BudgetExceeded';
    this.code = 'resource-exhausted';
    this.window = block.window;
    this.source = source;
  }
}

function validate(params, ctx) {
  if (!ctx || !ctx.source) throw new Error('llm-gateway: ctx.source is required');
  if (!params.model) throw new Error('llm-gateway: params.model is required');
  if (!params.max_tokens) throw new Error('llm-gateway: params.max_tokens is required (the reservation uses it)');
}

function createGateway({
  send,
  store,
  caps,
  warnAt = 0.8,
  logUsage = () => {},
  alert = () => {},
  now = () => new Date(),
}) {
  const warned = new Set();

  function warnIfHigh(usage, source, at) {
    for (const u of usage) {
      const pct = u.usedUsd / u.capUsd;
      const key = `${u.window}:${u.window.startsWith('source') ? source : ''}:${at.toISOString().slice(0, 10)}`;
      if (pct >= warnAt && !warned.has(key)) {
        warned.add(key);
        alert({ level: 'warn', window: u.window, source, pct: Math.round(pct * 100) });
      }
    }
  }

  async function message(params, ctx) {
    validate(params, ctx);
    const startedAt = now();
    const reservation = await store.reserve({
      amount: estimateCost(params),
      source: ctx.source,
      caps,
      now: startedAt,
    });
    if (!reservation.ok) {
      alert({ level: 'block', window: reservation.window, source: ctx.source });
      throw new BudgetExceeded(reservation, ctx.source);
    }
    warnIfHigh(reservation.usage, ctx.source, startedAt);

    const base = { source: ctx.source, model: params.model, user: ctx.user || null };
    try {
      const result = await send(params);
      const cost = costOf(params.model, result.usage);
      await store.settle(reservation.id, cost);
      logUsage({ ...base, success: true, cost, usage: result.usage, ms: now() - startedAt });
      return result;
    } catch (error) {
      await store.settle(reservation.id, 0);
      logUsage({ ...base, success: false, cost: 0, error: error.message, ms: now() - startedAt });
      throw error;
    }
  }

  return { message };
}

module.exports = { createGateway, BudgetExceeded };
