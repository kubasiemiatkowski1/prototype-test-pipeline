'use strict';

/**
 * People approve each asset type before anything goes public. Reject sends
 * the asset back for regeneration, which also costs budget, so a regenerate
 * that would go over the prototype's AI budget is refused up front. When every
 * type is approved, the prototype moves on.
 */

const cfgDefault = require('./config');
const { PLAN } = require('./jobs');
const { transition } = require('./model');

function createApprovals({ db, cfg = cfgDefault, now = () => new Date() }) {
  async function decide(id, type, { by, approve, note = null }) {
    const state = await db.get(`protos/${id}/state`);
    if (state.status !== 'review') return { ok: false, reason: `prototype is ${state.status}, not in review` };
    const job = await db.get(`protos/${id}/jobs/${type}`);
    if (!job) return { ok: false, reason: `unknown asset ${type}` };

    if (!approve) {
      const spent = (await db.get(`protos/${id}/spentUsd`)) || 0;
      if (spent + PLAN[type].estUsd > cfg.aiBudgetUsd) return { ok: false, reason: 'regenerating would go over the AI budget' };
      await db.set(`protos/${id}/jobs/${type}`, { ...job, status: 'pending', attempts: 0, note });
      await db.set(`protos/${id}/approvals/${type}`, { approved: false, by, at: now().toISOString(), note });
      await transition(db, id, 'generating', { by, reason: `${type} rejected`, now: now() });
      return { ok: true, regenerating: type };
    }

    await db.set(`protos/${id}/approvals/${type}`, { approved: true, by, at: now().toISOString() });
    const approvals = await Promise.all(Object.keys(PLAN).map((t) => db.get(`protos/${id}/approvals/${t}`)));
    if (approvals.every((a) => a && a.approved)) {
      await transition(db, id, 'approved', { by, now: now() });
      return { ok: true, allApproved: true };
    }
    return { ok: true, allApproved: false };
  }
  return { decide };
}

module.exports = { createApprovals };
