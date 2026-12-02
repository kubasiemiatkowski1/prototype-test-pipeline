#!/usr/bin/env node
'use strict';

/**
 * CI guard: only the LLM gateway may talk to the provider. Fails the build if
 * any other file imports a provider SDK or calls the provider's API host.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const ALLOWED = new Set([path.join('src', 'llm', 'provider.js')]);
const SKIP_DIRS = new Set(['node_modules', '.git']);
const PATTERNS = [
  /require\(\s*['"]@?[\w-]*(anthropic|openai)[\w/-]*['"]\s*\)/i,
  /from\s+['"]@?[\w-]*(anthropic|openai)[\w/-]*['"]/i,
  /api\.(anthropic|openai)\.com/i,
];

function* walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else if (/\.(c|m)?[jt]s$/.test(entry.name)) yield full;
  }
}

function scan(root = ROOT) {
  const self = path.relative(root, __filename);
  const hits = [];
  for (const file of walk(root)) {
    const rel = path.relative(root, file);
    if (ALLOWED.has(rel) || rel === self) continue;
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, i) => {
      if (PATTERNS.some((p) => p.test(line))) hits.push(`${rel}:${i + 1}: ${line.trim()}`);
    });
  }
  return hits;
}

if (require.main === module) {
  const hits = scan();
  if (hits.length) {
    console.error('Direct LLM provider access outside src/llm:');
    for (const h of hits) console.error(`  ${h}`);
    process.exit(1);
  }
  console.log('OK: all LLM calls go through the gateway.');
}

module.exports = { scan };
