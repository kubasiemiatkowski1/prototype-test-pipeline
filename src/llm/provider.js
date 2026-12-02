'use strict';

/**
 * The only file allowed to talk to the LLM provider (see scripts/check-llm-imports.js).
 * Returns a send(params) for createGateway. The key comes from the environment
 * (a secret manager binding in production), never from code.
 */
function createHttpSend({ url, apiKeyEnv = 'LLM_API_KEY', fetchImpl = fetch }) {
  return async function send(params) {
    const apiKey = process.env[apiKeyEnv];
    if (!apiKey) throw new Error(`${apiKeyEnv} is not set`);
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(params),
    });
    if (!res.ok) throw new Error(`provider ${res.status}: ${await res.text()}`);
    return res.json();
  };
}

module.exports = { createHttpSend };
