'use strict';

/**
 * Asset generation as a small job queue, one job per asset type.
 *
 *   - jobs can wait on other jobs (images need the text, endcards need images)
 *   - a worker claims a job with a lease; if it crashes, the sweeper puts the
 *     job back after the lease runs out
 *   - a job gets a few attempts, then fails and blocks the prototype
 *   - every job checks the prototype's AI budget before it runs; over budget
 *     means blocked, never a surprise bill
 *   - a job remembers which source version it was built from; new footage or
 *     a new pitch requeues only the jobs built from the old version
 */

const cfgDefault = require('./config');

const PLAN = {
  text: { needs: [], estUsd: 0.2 },
  images: { needs: ['text'], estUsd: 1.5 },
  video: { needs: [], estUsd: 2.0 },
  endcard: { needs: ['images'], estUsd: 0.3 },
  ugc: { needs: ['text'], estUsd: 1.2 },
};

function createQueue({ db, cfg = cfgDefault, now = () => new Date() }) {
  const jobPath = (id, type) => `protos/${id}/jobs/${type}`;

  async function plan(id) {
    const meta = await db.get(`protos/${id}/meta`);
    for (const [type, spec] of Object.entries(PLAN)) {
      await db.set(jobPath(id, type), { type, needs: spec.needs, estUsd: spec.estUsd, status: 'pending', attempts: 0, lease: null, sourceVersion: meta.sourceVersion });
    }
  }

  async function jobs(id) {
    return Object.fromEntries((await db.list(`protos/${id}/jobs/`)).map(([, j]) => [j.type, j]));
  }

  async function spent(id) {
    return (await db.get(`protos/${id}/spentUsd`)) || 0;
  }

  /** Claim the next ready job: pending, dependencies done, within budget. */
  async function claim(id, worker) {
    const all = await jobs(id);
    for (const job of Object.values(all)) {
      if (job.status !== 'pending' || !job.needs.every((n) => all[n]?.status === 'done')) continue;
      if ((await spent(id)) + job.estUsd > cfg.aiBudgetUsd) {
        await db.set(jobPath(id, job.type), { ...job, status: 'blocked', reason: 'AI budget for this prototype is used up' });
        return { blocked: job.type };
      }
      const claimed = await db.transaction(jobPath(id, job.type), (j) => {
        if (j.status !== 'pending') return undefined; // someone else got it
        return { ...j, status: 'running', attempts: j.attempts + 1, lease: { worker, until: now().getTime() + cfg.jobs.leaseMs } };
      });
      if (claimed) return { job: claimed };
    }
    return {};
  }

  async function complete(id, type, { costUsd, outputs }) {
    await db.transaction(`protos/${id}/spentUsd`, (s) => (s || 0) + costUsd);
    const meta = await db.get(`protos/${id}/meta`);
    await db.transaction(jobPath(id, type), (j) => ({ ...j, status: 'done', lease: null, outputs, builtFrom: meta.sourceVersion }));
  }

  async function fail(id, type, error) {
    return db.transaction(jobPath(id, type), (j) => ({
      ...j,
      status: j.attempts >= cfg.jobs.maxAttempts ? 'failed' : 'pending',
      lease: null,
      lastError: error,
    }));
  }

  /** Runs on a schedule: expired leases go back to pending (or fail), stale outputs are requeued. */
  async function sweep(id) {
    const t = now().getTime();
    const meta = await db.get(`protos/${id}/meta`);
    const changed = [];
    for (const job of Object.values(await jobs(id))) {
      if (job.status === 'running' && job.lease.until < t) {
        await fail(id, job.type, 'lease expired');
        changed.push(`${job.type}: lease expired`);
      } else if (job.status === 'done' && job.builtFrom !== meta.sourceVersion) {
        await db.set(jobPath(id, job.type), { ...job, status: 'pending', attempts: 0, reason: 'source changed' });
        changed.push(`${job.type}: requeued, source changed`);
      }
    }
    return changed;
  }

  async function summary(id) {
    const all = Object.values(await jobs(id));
    return {
      done: all.every((j) => j.status === 'done'),
      failed: all.filter((j) => j.status === 'failed').map((j) => j.type),
      blocked: all.filter((j) => j.status === 'blocked').map((j) => j.type),
    };
  }

  return { plan, claim, complete, fail, sweep, summary, jobs };
}

module.exports = { createQueue, PLAN };
