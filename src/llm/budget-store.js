'use strict';

/**
 * In-memory budget ledger. It tracks spend in four windows:
 *   day, month               (all callers together)
 *   source-day, source-month (one caller, e.g. one tool or one cron job)
 *
 * reserve() checks every window and books the worst-case cost in one step, so two
 * concurrent calls cannot both squeeze under a cap. In production the same logic
 * runs inside a database transaction; the interface stays the same.
 */

function windowKeys(now, source) {
  const iso = now.toISOString();
  const day = iso.slice(0, 10);
  const month = iso.slice(0, 7);
  return {
    day: `day:${day}`,
    month: `month:${month}`,
    'source-day': `source:${source}:day:${day}`,
    'source-month': `source:${source}:month:${month}`,
  };
}

function capFor(caps, window, source) {
  if (window === 'day') return caps.dailyUsd;
  if (window === 'month') return caps.monthlyUsd;
  const perSource = (caps.perSource || {})[source] || {};
  return window === 'source-day' ? perSource.dailyUsd : perSource.monthlyUsd;
}

class MemoryBudgetStore {
  constructor() {
    this.spent = new Map();
    this.reservations = new Map();
    this.nextId = 1;
  }

  used(key) {
    return this.spent.get(key) || 0;
  }

  add(keys, amount) {
    for (const key of Object.values(keys)) this.spent.set(key, this.used(key) + amount);
  }

  /**
   * Returns { ok: true, id, usage } or { ok: false, window, capUsd, usedUsd }.
   * usage lists each capped window after the booking, for warnings.
   */
  async reserve({ amount, source, caps, now }) {
    const keys = windowKeys(now, source);
    const usage = [];
    for (const [window, key] of Object.entries(keys)) {
      const capUsd = capFor(caps, window, source);
      if (capUsd == null) continue;
      const usedUsd = this.used(key);
      if (usedUsd + amount > capUsd) return { ok: false, window, capUsd, usedUsd };
      usage.push({ window, capUsd, usedUsd: usedUsd + amount });
    }
    this.add(keys, amount);
    const id = String(this.nextId++);
    this.reservations.set(id, { keys, amount });
    return { ok: true, id, usage };
  }

  /** Replace the reserved worst case with the real cost (0 when the call failed). */
  async settle(id, actualUsd) {
    const r = this.reservations.get(id);
    if (!r) throw new Error(`budget-store: unknown reservation ${id}`);
    this.add(r.keys, actualUsd - r.amount);
    this.reservations.delete(id);
  }
}

module.exports = { MemoryBudgetStore, windowKeys };
