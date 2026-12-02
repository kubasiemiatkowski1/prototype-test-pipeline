'use strict';

/**
 * One generator per job type. Text goes through the LLM and is validated; the
 * media generators are stubs here (production renders store images, cuts
 * gameplay video and builds endcards). Every generator is idempotent: an
 * output already in storage is not rendered or paid for again, so a retried
 * job only does the missing part.
 */

const TEXT_LIMITS = { title: 30, short: 80, long: 4000 };

/** Shared by generated and hand-edited text, so an edit can't break the store listing either. */
function validateText(t, { banned = [] } = {}) {
  const errors = [];
  if (!t || typeof t !== 'object') return ['not an object'];
  for (const [k, max] of Object.entries(TEXT_LIMITS)) {
    if (typeof t[k] !== 'string' || !t[k].trim()) errors.push(`${k} missing`);
    else if (t[k].length > max) errors.push(`${k} over ${max} characters`);
  }
  if (!Array.isArray(t.adCopy) || t.adCopy.length < 3) errors.push('need at least 3 ad copy lines');
  const all = JSON.stringify(t).toLowerCase();
  for (const word of banned) if (word && all.includes(word.toLowerCase())) errors.push(`mentions "${word}"`);
  return errors;
}

function createGenerators({ llm, storage }) {
  async function text(meta) {
    const answer = await llm.message(
      {
        model: 'model-small',
        max_tokens: 1500,
        system: 'Write store listing text and ad copy for a mobile game prototype. Use only the facts given. Never name other games or studios. Answer as JSON: {title, short, long, adCopy: [..]}.',
        messages: [{ role: 'user', content: JSON.stringify({ name: meta.name, pitch: meta.pitch, coreLoop: meta.coreLoop, genre: meta.genre }) }],
      },
      { source: `proto-text:${meta.id}` },
    );
    let parsed;
    try {
      parsed = JSON.parse(answer.text);
    } catch {
      throw new Error('text: answer was not JSON');
    }
    // The reference game is context for the model, never something it may name.
    const errors = validateText(parsed, { banned: meta.referenceNames || [] });
    if (errors.length) throw new Error(`text: ${errors.join('; ')}`);
    const out = `protos/${meta.id}/assets/text.json`;
    await storage.put(out, { kind: 'text', body: parsed });
    return { costUsd: answer.costUsd ?? 0.05, outputs: [out] };
  }

  function media(type, files) {
    return async (meta, { force = false } = {}) => {
      const outputs = [];
      let costUsd = 0;
      for (const f of files) {
        const p = `protos/${meta.id}/assets/${type}/${f}`;
        if (force || !(await storage.exists(p))) {
          await storage.put(p, { kind: type });
          costUsd += 0.25;
        }
        outputs.push(p);
      }
      return { costUsd, outputs };
    };
  }

  return {
    text,
    images: media('images', ['icon.png', 'feature.png', 'shot-1.png', 'shot-2.png', 'shot-3.png']),
    video: media('video', ['angle-a-9x16.mp4', 'angle-a-1x1.mp4', 'angle-b-9x16.mp4', 'angle-b-1x1.mp4']),
    endcard: media('endcard', ['endcard-9x16.png', 'endcard-1x1.png']),
    ugc: media('ugc', ['ugc-9x16.mp4']),
  };
}

module.exports = { createGenerators, validateText };
