'use strict';

/**
 * Placeholders that show the shape of the pipeline, not recommendations.
 * Real gates depend on genre, market and network.
 */
module.exports = {
  uploads: {
    build: { ext: ['.apk', '.aab'], maxMb: 300 },
    footage: { ext: ['.mp4', '.mov'], maxMb: 1500 },
    logo: { ext: ['.png'], maxMb: 5 },
  },
  aiBudgetUsd: 15,            // per prototype, across all generations and retries
  jobs: { maxAttempts: 3, leaseMs: 10 * 60e3 },
  test: {
    dailyBudget: 60,
    spendCapUsd: 400,         // hard stop, set on the campaign itself
    days: 5,
    d1WaitDays: 2,            // a day's D1 is only counted once it has matured
  },
  verdict: {
    targetCpi: 1.2,
    minD1: 0.35,
    minInstalls: 100,         // under this: inconclusive, never pass or fail
    failCpiFactor: 1.6,       // clearly worse than target -> fail
    failD1Factor: 0.6,
  },
};
