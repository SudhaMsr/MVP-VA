import { windowId } from './limits.js';

// Check every cap first, then add. Used inside one Durable Object, which runs one request at a time, so the
// check-then-add cannot interleave with another request. Nothing is added when any cap would be passed.
export class CounterStore {
  constructor(storage) { this.storage = storage; this.lastGc = 0; }

  async consume(entries, now = Date.now()) {
    const current = [];
    for (const e of entries) {
      const have = Number(await this.storage.get(e.key)) || 0;
      if (have + e.amount > e.limit) return { ok: false, scope: e.scope, op: e.op, limit: e.limit, used: have };
      current.push(have);
    }
    for (let i = 0; i < entries.length; i++) await this.storage.put(entries[i].key, current[i] + entries[i].amount);
    if (now - this.lastGc > 3600_000) { this.lastGc = now; await this.gc(now); }
    return { ok: true };
  }

  // Drop counters from windows that have ended.
  async gc(now = Date.now()) {
    const all = await this.storage.list({ limit: 5000 });
    for (const key of all.keys()) {
      const [scope, win] = key.split('|');
      try { if (windowId(scope, now) !== win) await this.storage.delete(key); } catch (_) { /* leave unknown keys */ }
    }
  }

  // Global counters for the current day and month, for the admin usage view.
  async snapshot(now = Date.now()) {
    const out = {};
    const all = await this.storage.list({ limit: 5000 });
    for (const [key, v] of all.entries()) {
      const [scope, win, op, who] = key.split('|');
      if (who !== '*') continue;
      try { if (windowId(scope, now) === win) (out[op] ||= {})[scope] = v; } catch (_) { /* ignore */ }
    }
    return out;
  }
}

// Durable Object class (SQLite-backed, the only kind the Workers Free plan allows).
export class Counters {
  constructor(state) { this.store = new CounterStore(state.storage); }
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/consume' && request.method === 'POST') {
      const { entries } = await request.json();
      return Response.json(await this.store.consume(entries));
    }
    if (url.pathname === '/snapshot') return Response.json(await this.store.snapshot());
    return new Response('not found', { status: 404 });
  }
}
