'use strict';

/**
 * Launch a small paid test on an ad network, safely:
 *   - a global kill switch, read at launch time
 *   - prerequisites checked first; a missing one blocks with a clear reason
 *     instead of half-launching
 *   - the spend cap and end date are set on the campaign itself, so the network
 *     stops spending even if this system goes down
 *   - each step's result is saved before the next step starts; a retry skips
 *     finished steps, so it never creates a second campaign or ad
 *   - everything is created paused unless the switch is live
 */

const cfgDefault = require('./config');

class LaunchBlocked extends Error {}

const STEPS = ['campaign', 'adset', 'creatives', 'ads'];

function createLauncher({ db, adnet, getSwitches, cfg = cfgDefault, now = () => new Date() }) {
  async function prerequisites(id) {
    const meta = await db.get(`protos/${id}/meta`);
    const missing = [];
    if (!meta.storeUrl) missing.push('store listing is not live yet');
    if (!meta.packageId) missing.push('package id');
    const videos = (await db.get(`protos/${id}/jobs/video`))?.outputs || [];
    if (!videos.length) missing.push('approved videos');
    return { meta, videos, missing };
  }

  async function launch(id) {
    const switches = await getSwitches();
    if (!switches.enabled) throw new LaunchBlocked('launches are switched off');
    const { meta, videos, missing } = await prerequisites(id);
    if (missing.length) throw new LaunchBlocked(`missing: ${missing.join(', ')}`);

    const statePath = `protos/${id}/launch`;
    const done = (await db.get(statePath)) || {};
    const save = async (step, value) => {
      done[step] = value;
      await db.set(statePath, done);
    };
    const status = switches.live ? 'active' : 'paused';
    const start = now();
    const end = new Date(start.getTime() + cfg.test.days * 86400e3);

    if (!done.campaign) {
      const c = await adnet.createCampaign({ name: `${id} market test`, spendCapUsd: cfg.test.spendCapUsd, status });
      await save('campaign', c.id);
    }
    if (!done.adset) {
      const s = await adnet.createAdSet({ campaignId: done.campaign, dailyBudget: cfg.test.dailyBudget, endTime: end.toISOString(), appUrl: meta.storeUrl, status });
      await save('adset', s.id);
    }
    if (!done.creatives) {
      const ids = [];
      for (const v of videos) ids.push((await adnet.uploadCreative({ file: v })).id);
      await save('creatives', ids);
    }
    if (!done.ads) {
      const ids = [];
      for (const cr of done.creatives) ids.push((await adnet.createAd({ adsetId: done.adset, creativeId: cr, status })).id);
      await save('ads', ids);
    }
    await save('launchedAt', done.launchedAt || start.toISOString());
    await save('endsAt', done.endsAt || end.toISOString());
    return { ...done, status };
  }

  return { launch };
}

module.exports = { createLauncher, LaunchBlocked, STEPS };
