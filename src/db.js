'use strict';

/**
 * In-memory stand-ins for the realtime database and file storage, with the
 * same calls the production code uses: get / set / transaction / push / list.
 * transaction(fn) gets the current value and stores what fn returns; if fn
 * throws, nothing changes. In production it retries on contention.
 */

class MemoryDb {
  constructor() {
    this.data = new Map();
  }
  async get(path) {
    const v = this.data.get(path);
    return v === undefined ? null : structuredClone(v);
  }
  async set(path, value) {
    this.data.set(path, structuredClone(value));
  }
  async transaction(path, fn) {
    const next = fn(await this.get(path));
    if (next === undefined) return null; // abort
    await this.set(path, next);
    return next;
  }
  async push(path, value) {
    const list = (await this.get(path)) || [];
    list.push(value);
    await this.set(path, list);
  }
  async list(prefix) {
    return [...this.data.entries()].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, structuredClone(v)]);
  }
}

class MemoryStorage {
  constructor() {
    this.files = new Map();
  }
  async exists(path) {
    return this.files.has(path);
  }
  async put(path, meta = {}) {
    this.files.set(path, { size: 1, ...meta });
  }
  async list(prefix) {
    return [...this.files.keys()].filter((k) => k.startsWith(prefix)).map((path) => ({ path, ...this.files.get(path) }));
  }
}

module.exports = { MemoryDb, MemoryStorage };
