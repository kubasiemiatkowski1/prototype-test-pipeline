#!/usr/bin/env node
'use strict';

/** One prototype from intake to verdict, on fakes, with the audit trail at the end. */

const { MemoryDb, MemoryStorage } = require('../src/db');
const { submit } = require('../src/intake');
const { createQueue } = require('../src/jobs');
const { createGenerators } = require('../src/generators');
const { createApprovals } = require('../src/approvals');
const { createLauncher } = require('../src/launch');
const { createFakeAdNetwork } = require('../src/adnet/fake');
const { createPipeline } = require('../src/pipeline');
const { evaluate } = require('../src/verdict');
const { createFakeLlm } = require('../src/llm/fake');
const { addDays } = require('../src/dates');

const ID = 'proto-sky-miners';

async function main() {
  const db = new MemoryDb();
  const storage = new MemoryStorage();
  const adnet = createFakeAdNetwork();
  const now = () => new Date('2026-04-01T09:00:00Z');
  const log = (text) => console.log(`  [slack] ${text}`);
  const queue = createQueue({ db, now });
  const pipeline = createPipeline({
    db, queue, now, notify: async (n) => log(n.text),
    generators: createGenerators({ llm: createFakeLlm(), storage }),
    launcher: createLauncher({ db, adnet, getSwitches: async () => ({ enabled: true, live: true }), now }),
    store: { publish: async (id) => ({ url: `https://store.example.com/app/${id}` }) },
  });

  console.log('1. Studio uploads a build and footage, then submits');
  await storage.put(`protos/${ID}/intake/build.aab`, { kind: 'build' });
  await storage.put(`protos/${ID}/intake/gameplay.mp4`, { kind: 'footage' });
  console.log(await submit({
    db, storage, now: now(),
    fields: {
      id: ID, name: 'Sky Miners', pitch: 'Dig floating islands for loot.', coreLoop: 'Dig, upgrade, fly higher.', genre: 'Idle',
      packageId: 'com.example.skyminers', referenceStoreUrl: 'https://store.example.com/app/reference', referenceNames: ['Reference Quest'],
      checklist: { attributionSdk: true, adEventsSdk: true, privacyPolicy: true },
    },
  }));

  console.log('\n2. Context, then one job per asset type');
  console.log(`  status: ${await pipeline.advance(ID)}, AI spend so far $${(await db.get(`protos/${ID}/spentUsd`)).toFixed(2)}`);

  console.log('\n3. A person reviews: rejects the endcard once, approves the rest');
  const approvals = createApprovals({ db, now });
  console.log(' ', await approvals.decide(ID, 'endcard', { by: 'lead', approve: false, note: 'logo too small' }));
  console.log(`  status: ${await pipeline.advance(ID)}`);
  for (const t of ['text', 'images', 'video', 'endcard', 'ugc']) await approvals.decide(ID, t, { by: 'lead', approve: true });

  console.log('\n4. Store listing goes live, test launches with its cap set on the network');
  console.log(`  status: ${await pipeline.advance(ID)}`);
  const campaign = adnet.objects.find((o) => o.kind === 'campaign');
  console.log(`  campaign ${campaign.id}: cap $${campaign.spendCapUsd}, ${adnet.objects.filter((o) => o.kind === 'ad').length} ads`);

  console.log('\n5. Daily check until a verdict');
  const rows = [];
  for (let i = 0; i < 6; i++) {
    const today = addDays('2026-04-01', i);
    if (i < 5) rows.push({ day: today, spend: 60, installs: 55 + i * 3, d1Returned: Math.round((55 + i * 3) * 0.41) });
    const spent = rows.reduce((s, r) => s + r.spend, 0);
    const r = await pipeline.conclude(ID, { rows, today, spent, adnet, evaluate });
    console.log(`  ${today}: ${r.verdict} (${r.reason})`);
    if (r.verdict !== 'measuring') break;
  }

  console.log('\nAudit trail');
  for (const a of await db.get(`protos/${ID}/audit`)) console.log(`  ${a.to}${a.reason ? ` (${a.reason})` : ''}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
