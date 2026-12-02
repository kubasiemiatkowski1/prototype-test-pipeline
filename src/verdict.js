'use strict';

/**
 * Pass, fail or inconclusive on cost per install and day-1 retention.
 *
 *   - daily rows are summed as counts; rates are computed once at the end,
 *     never averaged across days
 *   - a day's D1 only counts once that day is old enough to have one
 *   - too few installs is always inconclusive: never pass or fail on noise
 *   - the test stops at its spend cap or end date; until then a clear result
 *     can still end it early, an unclear one keeps measuring
 */

const cfgDefault = require('./config');
const { addDays, diffDays } = require('./dates');

function evaluate({ rows, launchedOn, today, spent, cfg = cfgDefault }) {
  const v = cfg.verdict;
  const t = { spend: 0, installs: 0, d1Cohort: 0, d1Returned: 0 };
  for (const r of rows) {
    t.spend += r.spend;
    t.installs += r.installs;
    if (diffDays(today, r.day) >= cfg.test.d1WaitDays) {
      t.d1Cohort += r.installs;
      t.d1Returned += r.d1Returned;
    }
  }
  const cpi = t.installs ? t.spend / t.installs : null;
  const d1 = t.d1Cohort ? t.d1Returned / t.d1Cohort : null;
  const ended = spent >= cfg.test.spendCapUsd || today >= addDays(launchedOn, cfg.test.days);
  const metrics = { spend: round(t.spend), installs: t.installs, cpi: round(cpi), d1: round(d1), d1Cohort: t.d1Cohort };

  if (t.installs < v.minInstalls || t.d1Cohort < v.minInstalls) {
    const why = t.installs < v.minInstalls ? `${t.installs} installs` : `only ${t.d1Cohort} installs with a mature D1`;
    return { verdict: ended ? 'inconclusive' : 'measuring', reason: `thin sample (${why})`, metrics, ended };
  }
  const pass = cpi <= v.targetCpi && d1 >= v.minD1;
  const fail = cpi >= v.targetCpi * v.failCpiFactor || d1 <= v.minD1 * v.failD1Factor;
  if (pass) return { verdict: 'pass', reason: `CPI ${round(cpi)} and D1 ${pct(d1)} both meet the bar`, metrics, ended };
  if (fail) return { verdict: 'fail', reason: `${cpi >= v.targetCpi * v.failCpiFactor ? `CPI ${round(cpi)} far over target` : `D1 ${pct(d1)} far under target`}`, metrics, ended };
  return { verdict: ended ? 'inconclusive' : 'measuring', reason: 'between pass and fail', metrics, ended };
}

const round = (n) => (n == null ? null : Math.round(n * 1000) / 1000);
const pct = (x) => `${Math.round(x * 100)}%`;

module.exports = { evaluate };
