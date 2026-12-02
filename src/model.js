'use strict';

/**
 * Prototype lifecycle as an explicit state machine.
 *
 *   intake -> context -> generating -> review -> approved -> publishing
 *          -> live -> measuring -> done
 *
 * Any active state can go to "blocked" (waiting on a person or a missing
 * prerequisite) or "failed" (a stage gave up). Both remember where they came
 * from and resume there. "retired" is terminal and reachable from anywhere.
 *
 * Every transition runs in a transaction on the prototype's small state node
 * and is appended to an audit log.
 */

const FLOW = ['intake', 'context', 'generating', 'review', 'approved', 'publishing', 'live', 'measuring', 'done'];
const SIDE = ['blocked', 'failed'];

const TRANSITIONS = {
  intake: ['context'],
  context: ['generating'],
  generating: ['review'],
  review: ['approved', 'generating'], // a rejected asset sends it back
  approved: ['publishing'],
  publishing: ['live'],
  live: ['measuring'],
  measuring: ['done', 'measuring'],   // an inconclusive test may extend
  done: [],
  retired: [],
};

const ID_RE = /^proto-[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Prototype ids live in their own namespace, so one can never collide with a live game. */
function isValidProtoId(id) {
  return typeof id === 'string' && id.length <= 40 && ID_RE.test(id);
}

function canTransition(from, to, record = {}) {
  if (to === 'retired') return from !== 'retired';
  if (from === 'done' || from === 'retired') return false;
  if (SIDE.includes(to)) return !SIDE.includes(from);
  if (SIDE.includes(from)) return to === record.resumeStatus;
  return (TRANSITIONS[from] || []).includes(to);
}

function nextState(from) {
  const i = FLOW.indexOf(from);
  return i >= 0 && i < FLOW.length - 1 ? FLOW[i + 1] : null;
}

class TransitionError extends Error {}

async function transition(db, id, to, { by = 'system', reason = null, now = new Date() } = {}) {
  const at = now.toISOString();
  const result = await db.transaction(`protos/${id}/state`, (state) => {
    if (!state) throw new TransitionError(`unknown prototype ${id}`);
    if (!canTransition(state.status, to, state)) throw new TransitionError(`${state.status} -> ${to} not allowed`);
    const next = { status: to, since: at, resumeStatus: null, reason };
    if (SIDE.includes(to)) next.resumeStatus = state.status;
    return next;
  });
  await db.push(`protos/${id}/audit`, { at, by, to, reason });
  return result;
}

async function resume(db, id, opts) {
  const state = await db.get(`protos/${id}/state`);
  if (!SIDE.includes(state.status)) throw new TransitionError(`${id} is not blocked or failed`);
  return transition(db, id, state.resumeStatus, opts);
}

module.exports = { FLOW, TRANSITIONS, isValidProtoId, canTransition, nextState, transition, resume, TransitionError };
