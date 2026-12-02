'use strict';

/**
 * A fake ad network with the calls a test launch needs. Production adapters
 * wrap a real network API behind the same methods. failOn lets tests break a
 * step to prove the launch resumes without duplicating anything.
 */

function createFakeAdNetwork({ failOn = null } = {}) {
  const objects = [];
  let n = 0;
  const make = async (kind, fields) => {
    if (failOn && failOn.kind === kind && failOn.times > 0) {
      failOn.times -= 1;
      throw new Error(`${kind}: network error`);
    }
    const obj = { id: `${kind}-${++n}`, kind, ...fields };
    objects.push(obj);
    return obj;
  };
  return {
    objects,
    createCampaign: (f) => make('campaign', f),
    createAdSet: (f) => make('adset', f),
    uploadCreative: (f) => make('creative', f),
    createAd: (f) => make('ad', f),
    pause: async (id) => {
      const o = objects.find((x) => x.id === id);
      if (o) o.status = 'paused';
    },
  };
}

module.exports = { createFakeAdNetwork };
