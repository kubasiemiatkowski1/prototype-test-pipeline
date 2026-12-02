'use strict';

/** Stand-in model for the demo and tests. mode lets tests make it misbehave. */
function createFakeLlm({ mode = 'good' } = {}) {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    async message(params) {
      calls += 1;
      const facts = JSON.parse(params.messages[0].content);
      if (mode === 'garbage') return { text: 'Here you go!', costUsd: 0.05 };
      const body = {
        title: facts.name,
        short: `${facts.genre}: ${facts.pitch}`.slice(0, 80),
        long: `${facts.pitch}\n\n${facts.coreLoop}`,
        adCopy: ['Can you beat level 10?', 'One more run.', 'Build, fight, repeat.'],
      };
      if (mode === 'names-reference') body.adCopy.push('Better than Reference Quest!');
      return { text: JSON.stringify(body), costUsd: 0.05 };
    },
  };
}

module.exports = { createFakeLlm };
