'use strict';

/**
 * Price table in USD per million tokens. Model names are placeholders:
 * swap in the provider's real ids and prices.
 */
const PRICES = {
  'model-small': { input: 1, output: 5 },
  'model-large': { input: 5, output: 25 },
};

const CHARS_PER_TOKEN = 4;

function priceFor(model) {
  const price = PRICES[model];
  if (!price) throw new Error(`pricing: unknown model "${model}"`);
  return price;
}

function textLength(params) {
  const parts = [params.system || ''];
  for (const m of params.messages || []) {
    parts.push(typeof m.content === 'string' ? m.content : JSON.stringify(m.content));
  }
  return parts.join('').length;
}

/**
 * Worst-case cost before the call: a rough input token count plus the full
 * max_tokens of output. This is what gets reserved against the budget.
 */
function estimateCost(params) {
  const price = priceFor(params.model);
  const inputTokens = Math.ceil(textLength(params) / CHARS_PER_TOKEN);
  return (inputTokens * price.input + params.max_tokens * price.output) / 1e6;
}

/** Exact cost after the call, from the usage the provider returns. */
function costOf(model, usage = {}) {
  const price = priceFor(model);
  return ((usage.input_tokens || 0) * price.input + (usage.output_tokens || 0) * price.output) / 1e6;
}

module.exports = { PRICES, estimateCost, costOf };
