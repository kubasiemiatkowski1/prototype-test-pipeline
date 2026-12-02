'use strict';

/**
 * Event-driven stages: each status change fires the stage for the new status.
 * Stages are small and resumable; anything that waits on people (review) or
 * on the outside world (store review, test data) just stops, and a schedule or
 * a person moves it on.
 */

const { transition } = require('./model');
const { LaunchBlocked } = require('./launch');

function createPipeline({ db, queue, generators, launcher, store, notify = async () => {}, now = () => new Date() }) {
  const t = (id, to, reason) => transition(db, id, to, { reason, now: now() });

  const stages = {
    async intake(id) {
      await t(id, 'context');
    },
    async context(id) {
      // Production: scrape the reference store page and have the model write a short brief.
      await queue.plan(id);
      await t(id, 'generating');
    },
    async generating(id) {
      const meta = await db.get(`protos/${id}/meta`);
      for (;;) {
        const { job, blocked } = await queue.claim(id, 'worker-1');
        if (blocked) {
          await t(id, 'blocked', `${blocked}: AI budget used up`);
          await notify({ id, text: `${id} blocked: AI budget used up` });
          return;
        }
        if (!job) break;
        try {
          // A job reopened by a reviewer's reject must render fresh, not reuse the rejected file.
          await queue.complete(id, job.type, await generators[job.type](meta, { force: Boolean(job.note) }));
        } catch (e) {
          const j = await queue.fail(id, job.type, e.message);
          if (j.status === 'failed') {
            await t(id, 'failed', `${job.type}: ${e.message}`);
            await notify({ id, text: `${id} failed at ${job.type}: ${e.message}` });
            return;
          }
        }
      }
      if ((await queue.summary(id)).done) {
        await t(id, 'review');
        await notify({ id, text: `${id} is ready for review` });
      }
    },
    async approved(id) {
      await t(id, 'publishing');
    },
    async publishing(id) {
      const { url } = await store.publish(id); // idempotent in production: a lease, never redone once committed
      const meta = await db.get(`protos/${id}/meta`);
      await db.set(`protos/${id}/meta`, { ...meta, storeUrl: url });
      await t(id, 'live');
    },
    async live(id) {
      try {
        await launcher.launch(id);
        await t(id, 'measuring');
        await notify({ id, text: `${id} test launched` });
      } catch (e) {
        if (!(e instanceof LaunchBlocked)) throw e;
        await t(id, 'blocked', e.message);
        await notify({ id, text: `${id} launch blocked: ${e.message}` });
      }
    },
  };

  /** Run stages until the prototype reaches a status that waits on people or time. */
  async function advance(id) {
    for (let guard = 0; guard < 20; guard++) {
      const { status } = await db.get(`protos/${id}/state`);
      const stage = stages[status];
      if (!stage) return status;
      await stage(id);
      if ((await db.get(`protos/${id}/state`)).status === status) return status;
    }
    throw new Error('advance: too many steps');
  }

  /**
   * Daily, while measuring: score the test so far. A clear result or a stopped
   * test ends it: pause the ads (a safety net on top of the cap and end date),
   * save the verdict, tell people.
   */
  async function conclude(id, { rows, today, spent, adnet, evaluate }) {
    const launch = await db.get(`protos/${id}/launch`);
    const result = evaluate({ rows, launchedOn: launch.launchedAt.slice(0, 10), today, spent });
    await db.set(`protos/${id}/latest`, { today, ...result });
    if (result.verdict === 'measuring') return result;
    for (const ad of launch.ads) await adnet.pause(ad);
    await db.set(`protos/${id}/verdict`, { today, ...result });
    await t(id, 'done', `${result.verdict}: ${result.reason}`);
    await notify({ id, text: `${id}: ${result.verdict.toUpperCase()} (${result.reason})` });
    return result;
  }

  return { advance, conclude, stages };
}

module.exports = { createPipeline };
