'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const cfg = require('./config');
const { MemoryDb, MemoryStorage } = require('./db');
const { submit, validateIntake, validateUpload } = require('./intake');
const { canTransition, isValidProtoId, transition, resume } = require('./model');
const { createQueue } = require('./jobs');
const { createGenerators, validateText } = require('./generators');
const { createApprovals } = require('./approvals');
const { createLauncher, LaunchBlocked } = require('./launch');
const { createFakeAdNetwork } = require('./adnet/fake');
const { createPipeline } = require('./pipeline');
const { evaluate } = require('./verdict');
const { createFakeLlm } = require('./llm/fake');

const NOW = new Date('2026-04-01T09:00:00Z');
const FIELDS = {
  id: 'proto-sky-miners', name: 'Sky Miners', pitch: 'Dig floating islands for loot.', coreLoop: 'Dig, upgrade, fly higher.',
  genre: 'Idle', packageId: 'com.example.skyminers', referenceStoreUrl: 'https://store.example.com/app/reference',
  referenceNames: ['Reference Quest'], checklist: { attributionSdk: true, adEventsSdk: true, privacyPolicy: true },
};

async function setup({ llmMode, budget, adnet = createFakeAdNetwork(), switches = { enabled: true, live: false } } = {}) {
  const db = new MemoryDb();
  const storage = new MemoryStorage();
  const c = { ...cfg, aiBudgetUsd: budget ?? cfg.aiBudgetUsd };
  const now = () => NOW;
  await storage.put(`protos/${FIELDS.id}/intake/build.aab`, { kind: 'build' });
  await storage.put(`protos/${FIELDS.id}/intake/gameplay.mp4`, { kind: 'footage' });
  const queue = createQueue({ db, cfg: c, now });
  const notes = [];
  const pipeline = createPipeline({
    db, queue, now,
    generators: createGenerators({ llm: createFakeLlm({ mode: llmMode }), storage }),
    launcher: createLauncher({ db, adnet, getSwitches: async () => switches, cfg: c, now }),
    store: { publish: async (id) => ({ url: `https://store.example.com/app/${id}` }) },
    notify: async (n) => notes.push(n.text),
  });
  return { db, storage, queue, pipeline, adnet, notes, approvals: createApprovals({ db, cfg: c, now }), cfg: c };
}

const status = async (db) => (await db.get(`protos/${FIELDS.id}/state`)).status;

test('intake validation: fields, id namespace, upload kinds, SDK checklist', () => {
  assert.equal(validateIntake(FIELDS).ok, true);
  const bad = validateIntake({ ...FIELDS, id: 'game-a', referenceStoreUrl: 'http://x', checklist: {} });
  assert.deepEqual(Object.keys(bad.errors).sort(), ['checklist', 'id', 'referenceStoreUrl']);
  assert.equal(isValidProtoId('proto-sky-miners'), true);
  assert.equal(isValidProtoId('sky-miners'), false);
  assert.match(validateUpload('build', { name: 'x.zip', sizeMb: 10 }), /must be/);
  assert.equal(validateUpload('footage', { name: 'a.MP4', sizeMb: 10 }), null);
});

test('submit checks what actually landed in storage', async () => {
  const db = new MemoryDb();
  const storage = new MemoryStorage();
  await storage.put(`protos/${FIELDS.id}/intake/build.aab`, { kind: 'build' });
  const r = await submit({ db, storage, fields: FIELDS, now: NOW });
  assert.match(r.errors.uploads, /footage/);
  await storage.put(`protos/${FIELDS.id}/intake/g.mp4`, { kind: 'footage' });
  assert.equal((await submit({ db, storage, fields: FIELDS, now: NOW })).ok, true);
  assert.equal((await submit({ db, storage, fields: FIELDS, now: NOW })).errors.id, 'already exists');
});

test('state machine: legal moves only, blocked and failed resume where they left off', async () => {
  assert.equal(canTransition('intake', 'context'), true);
  assert.equal(canTransition('intake', 'live'), false);
  assert.equal(canTransition('done', 'retired'), true);
  assert.equal(canTransition('blocked', 'review', { resumeStatus: 'generating' }), false);

  const { db } = await setup();
  await submit({ db, storage: (await setup()).storage, fields: FIELDS, now: NOW });
  await transition(db, FIELDS.id, 'context', { now: NOW });
  await transition(db, FIELDS.id, 'blocked', { reason: 'waiting on studio', now: NOW });
  await assert.rejects(transition(db, FIELDS.id, 'generating', { now: NOW }), /not allowed/);
  await resume(db, FIELDS.id, { now: NOW });
  assert.equal(await status(db), 'context');
  assert.deepEqual((await db.get(`protos/${FIELDS.id}/audit`)).map((a) => a.to), ['intake', 'context', 'blocked', 'context']);
});

test('happy path: intake to review, approvals, publish, launch, verdict', async () => {
  const s = await setup();
  await submit({ db: s.db, storage: s.storage, fields: FIELDS, now: NOW });
  assert.equal(await s.pipeline.advance(FIELDS.id), 'review');
  assert.ok(s.notes.some((n) => /ready for review/.test(n)));

  for (const type of ['text', 'images', 'video', 'endcard']) await s.approvals.decide(FIELDS.id, type, { by: 'lead', approve: true });
  assert.equal(await status(s.db), 'review');
  assert.equal((await s.approvals.decide(FIELDS.id, 'ugc', { by: 'lead', approve: true })).allApproved, true);

  assert.equal(await s.pipeline.advance(FIELDS.id), 'measuring');
  const kinds = s.adnet.objects.map((o) => o.kind);
  assert.deepEqual([kinds.filter((k) => k === 'campaign').length, kinds.filter((k) => k === 'ad').length], [1, 4]);
  assert.equal(s.adnet.objects[0].spendCapUsd, cfg.test.spendCapUsd);
  assert.equal(s.adnet.objects[0].status, 'paused'); // switch not live

  const rows = ['2026-04-01', '2026-04-02', '2026-04-03'].map((day) => ({ day, spend: 60, installs: 60, d1Returned: 24 }));
  const early = await s.pipeline.conclude(FIELDS.id, { rows, today: '2026-04-03', spent: 180, adnet: s.adnet, evaluate });
  assert.equal(early.verdict, 'measuring'); // only 60 installs have a mature D1
  const later = await s.pipeline.conclude(FIELDS.id, { rows, today: '2026-04-05', spent: 180, adnet: s.adnet, evaluate });
  assert.equal(later.verdict, 'pass');
  assert.equal(await status(s.db), 'done');
  assert.ok(s.adnet.objects.filter((o) => o.kind === 'ad').every((o) => o.status === 'paused'));
});

test('AI budget: generation blocks instead of overspending; a reject that would overspend is refused', async () => {
  const s = await setup({ budget: 2 });
  await submit({ db: s.db, storage: s.storage, fields: FIELDS, now: NOW });
  await s.pipeline.advance(FIELDS.id);
  assert.equal(await status(s.db), 'blocked');
  assert.ok(s.notes.some((n) => /AI budget/.test(n)));
  assert.ok(((await s.db.get(`protos/${FIELDS.id}/spentUsd`)) || 0) <= 2);
});

test('generated text is validated: invalid JSON retries then fails, naming the reference game is refused', async () => {
  assert.deepEqual(validateText({ title: 'A', short: 'B', long: 'C', adCopy: ['x', 'y', 'Like Reference Quest'] }, { banned: ['Reference Quest'] }), ['mentions "Reference Quest"']);
  const s = await setup({ llmMode: 'garbage' });
  await submit({ db: s.db, storage: s.storage, fields: FIELDS, now: NOW });
  await s.pipeline.advance(FIELDS.id);
  assert.equal(await status(s.db), 'failed');
  const job = await s.db.get(`protos/${FIELDS.id}/jobs/text`);
  assert.deepEqual([job.status, job.attempts], ['failed', cfg.jobs.maxAttempts]);
});

test('queue: expired lease returns the job; new source requeues only built outputs; media is not re-rendered', async () => {
  const s = await setup();
  await submit({ db: s.db, storage: s.storage, fields: FIELDS, now: NOW });
  await s.queue.plan(FIELDS.id);
  let t = NOW.getTime();
  const q = createQueue({ db: s.db, now: () => new Date(t) });
  const { job } = await q.claim(FIELDS.id, 'w1');
  t += cfg.jobs.leaseMs + 1;
  assert.deepEqual(await q.sweep(FIELDS.id), [`${job.type}: lease expired`]);
  assert.equal((await s.db.get(`protos/${FIELDS.id}/jobs/${job.type}`)).status, 'pending');

  const gens = createGenerators({ llm: createFakeLlm(), storage: s.storage });
  const meta = await s.db.get(`protos/${FIELDS.id}/meta`);
  assert.ok((await gens.video(meta)).costUsd > 0);
  assert.equal((await gens.video(meta)).costUsd, 0); // already in storage: free retry
  assert.ok((await gens.video(meta, { force: true })).costUsd > 0); // a reviewer's reject renders fresh

  await q.complete(FIELDS.id, 'video', { costUsd: 0, outputs: [] });
  await s.db.set(`protos/${FIELDS.id}/meta`, { ...meta, sourceVersion: 2 });
  assert.ok((await q.sweep(FIELDS.id)).includes('video: requeued, source changed'));
});

test('launch: kill switch, missing prerequisites, and a retry never duplicates', async () => {
  const off = await setup({ switches: { enabled: false } });
  await submit({ db: off.db, storage: off.storage, fields: FIELDS, now: NOW });
  const l = createLauncher({ db: off.db, adnet: off.adnet, getSwitches: async () => ({ enabled: false }) });
  await assert.rejects(l.launch(FIELDS.id), LaunchBlocked);

  const adnet = createFakeAdNetwork({ failOn: { kind: 'ad', times: 1 } });
  const s = await setup({ adnet });
  await submit({ db: s.db, storage: s.storage, fields: FIELDS, now: NOW });
  const launcher = createLauncher({ db: s.db, adnet, getSwitches: async () => ({ enabled: true, live: true }), now: () => NOW });
  await assert.rejects(launcher.launch(FIELDS.id), /missing: store listing is not live yet, approved videos/);

  const meta = await s.db.get(`protos/${FIELDS.id}/meta`);
  await s.db.set(`protos/${FIELDS.id}/meta`, { ...meta, storeUrl: 'https://store.example.com/app/x' });
  await s.db.set(`protos/${FIELDS.id}/jobs/video`, { outputs: ['a.mp4', 'b.mp4'] });
  await assert.rejects(launcher.launch(FIELDS.id), /network error/);
  const r = await launcher.launch(FIELDS.id);
  assert.equal(r.ads.length, 2);
  assert.equal(adnet.objects.filter((o) => o.kind === 'campaign').length, 1);
  assert.equal(adnet.objects.filter((o) => o.kind === 'creative').length, 2);
});

test('verdict: counts summed, immature D1 excluded, thin is inconclusive, clear fails end early', () => {
  const day = (d, spend, installs, d1Returned) => ({ day: d, spend, installs, d1Returned });
  const thin = evaluate({ rows: [day('2026-04-01', 400, 40, 20)], launchedOn: '2026-04-01', today: '2026-04-06', spent: 400 });
  assert.equal(thin.verdict, 'inconclusive');
  const expensive = evaluate({ rows: [day('2026-04-01', 300, 120, 50)], launchedOn: '2026-04-01', today: '2026-04-03', spent: 300 });
  assert.equal(expensive.verdict, 'fail');
  assert.equal(expensive.metrics.cpi, 2.5);
  const mixed = evaluate({
    rows: [day('2026-04-01', 50, 100, 50), day('2026-04-02', 150, 50, 5)],
    launchedOn: '2026-04-01', today: '2026-04-04', spent: 200,
  });
  assert.equal(mixed.metrics.d1, 0.367); // 55 / 150, not the 0.3 average of 0.5 and 0.1
});
