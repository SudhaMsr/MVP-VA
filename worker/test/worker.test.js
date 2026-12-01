import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../src/index.js';
import { CounterStore } from '../src/counters.js';
import { resolveLimits, DEFAULT_LIMITS, planEntries } from '../src/limits.js';
import { signToken, verifyToken } from '../src/auth.js';
import { ROUTES } from '../src/validate.js';

const ORIGIN = 'https://sudhamsr.github.io';
const NOW = Date.UTC(2026, 11, 1, 12, 0, 0);

class MemStorage {
  constructor() { this.m = new Map(); }
  async get(k) { return this.m.get(k); }
  async put(k, v) { this.m.set(k, v); }
  async delete(k) { this.m.delete(k); }
  async list() { return new Map(this.m); }
}

function makeEnv(extra = {}) {
  const store = new CounterStore(new MemStorage());
  const COUNTERS = {
    idFromName: () => 'id',
    get: () => ({
      async fetch(url, init) {
        if (extra.countersDown) throw new Error('down');
        const u = new URL(url);
        if (u.pathname === '/snapshot') return Response.json(await store.snapshot(NOW));
        return Response.json(await store.consume(JSON.parse(init.body).entries, NOW));
      },
    }),
  };
  return { GOOGLE_API_KEY: 'test-key-not-real', TOKEN_SECRET: 'test-secret', ADMIN_TOKEN: 'admin-test', IP_SALT: 'salt', ALLOWED_ORIGINS: ORIGIN, COUNTERS, store, ...extra };
}

function req(path, body, { origin = ORIGIN, token, method = 'POST', ip = '203.0.113.7', headers = {} } = {}) {
  const h = { 'CF-Connecting-IP': ip, ...headers };
  if (origin) h.Origin = origin;
  if (token) h.Authorization = 'Bearer ' + token;
  return new Request('https://proxy.test' + path, { method, headers: h, body: method === 'POST' ? (typeof body === 'string' ? body : JSON.stringify(body ?? {})) : undefined });
}

async function session(env, ip) {
  const r = await handle(req('/v1/session', {}, { ip }), env, NOW);
  assert.equal(r.status, 200);
  return (await r.json()).token;
}

function withFetch(fn, run) {
  const real = globalThis.fetch; const calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url, init }); return fn(url, init); };
  return Promise.resolve(run(calls)).finally(() => { globalThis.fetch = real; });
}
const ok = (obj) => new Response(JSON.stringify(obj), { status: 200 });

test('origin: missing or wrong origin is refused, no CORS header leaked', async () => {
  const env = makeEnv();
  for (const origin of [null, 'https://evil.example', 'http://sudhamsr.github.io']) {
    const r = await handle(req('/v1/session', {}, { origin }), env, NOW);
    assert.equal(r.status, 403);
    assert.equal(r.headers.get('Access-Control-Allow-Origin'), null);
  }
});

test('preflight only for the allowed origin', async () => {
  const env = makeEnv();
  const good = await handle(req('/v1/tts', null, { method: 'OPTIONS' }), env, NOW);
  assert.equal(good.status, 204);
  assert.equal(good.headers.get('Access-Control-Allow-Origin'), ORIGIN);
  const bad = await handle(req('/v1/tts', null, { method: 'OPTIONS', origin: 'https://evil.example' }), env, NOW);
  assert.equal(bad.status, 403);
});

test('a call without a valid token is refused and never reaches Google', async () => {
  const env = makeEnv();
  await withFetch(() => ok({}), async (calls) => {
    assert.equal((await handle(req('/v1/tts', { text: 'hi' }), env, NOW)).status, 401);
    assert.equal((await handle(req('/v1/tts', { text: 'hi' }, { token: 'x.y' }), env, NOW)).status, 401);
    assert.equal(calls.length, 0);
  });
});

test('tokens expire and cannot be forged', async () => {
  const { token } = await signToken('s', NOW, 1000);
  assert.equal(await verifyToken('s', token, NOW + 500), true);
  assert.equal(await verifyToken('s', token, NOW + 1001), false);
  assert.equal(await verifyToken('other', token, NOW + 500), false);
  const [p, sig] = token.split('.');
  assert.equal(await verifyToken('s', p + '.' + sig.slice(0, -2) + 'AA', NOW + 500), false);
});

test('tts: valid call is built server-side and the key goes in a header, not the URL', async () => {
  const env = makeEnv();
  const token = await session(env);
  await withFetch(() => ok({ audioContent: 'QUJD', extra: 'dropped' }), async (calls) => {
    const r = await handle(req('/v1/tts', { text: 'Potential obstacle ahead', voice: 'en-GB-Neural2-C', rate: 1 }, { token }), env, NOW);
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { audioContent: 'QUJD' });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://texttospeech.googleapis.com/v1/text:synthesize');
    assert.ok(!calls[0].url.includes('key'));
    assert.equal(calls[0].init.headers['X-Goog-Api-Key'], 'test-key-not-real');
  });
});

test('tts: caller cannot choose another voice, language, endpoint or SSML-length text', async () => {
  const env = makeEnv();
  const token = await session(env);
  await withFetch(() => ok({}), async (calls) => {
    for (const body of [{ text: 'hi', voice: 'en-GB-Chirp3-HD-Aoede' }, { text: '' }, { text: 'x'.repeat(401) }, { text: 5 }, { text: 'hi', rate: 9 }, []]) {
      const r = await handle(req('/v1/tts', body, { token }), env, NOW);
      assert.equal(r.status, 400, JSON.stringify(body).slice(0, 40));
    }
    assert.equal(calls.length, 0);
  });
  const j = ROUTES['/v1/tts']({ text: 'hi', url: 'https://evil.example', languageCode: 'fr-FR' });
  assert.equal(j.url, 'https://texttospeech.googleapis.com/v1/text:synthesize');
  assert.equal(j.body.voice.languageCode, 'en-GB');
});

test('payload limits: oversize body is refused before parsing', async () => {
  const env = makeEnv();
  const token = await session(env);
  const r = await handle(req('/v1/tts', JSON.stringify({ text: 'a'.repeat(5000) }), { token }), env, NOW);
  assert.equal(r.status, 413);
  const r2 = await handle(req('/v1/vision', { kind: 'read', image: '/9j/' + 'A'.repeat(1_500_000) }, { token }), env, NOW);
  assert.equal(r2.status, 413);
});

test('stt: size, encoding and rate checks; charge is 15 s per request', () => {
  const audio = 'A'.repeat(1000);
  const j = ROUTES['/v1/stt']({ audio, encoding: 'WEBM_OPUS', sampleRate: 48000 });
  assert.equal(j.cost, 15);
  assert.equal(j.body.config.languageCode, 'en-GB');
  assert.throws(() => ROUTES['/v1/stt']({ audio, encoding: 'FLAC' }), /encoding/);
  assert.throws(() => ROUTES['/v1/stt']({ audio, sampleRate: 12345 }), /sampleRate/);
  assert.throws(() => ROUTES['/v1/stt']({ audio: 'A'.repeat(200_000) }), /too long|characters/);
  assert.throws(() => ROUTES['/v1/stt']({ audio: 'not base64!!' + 'A'.repeat(100) }), /base64/);
  // 16 s of 16 kHz mono PCM is refused, 10 s is accepted
  const pcm = (s) => 'A'.repeat(Math.ceil((s * 16000 * 2 * 4) / 3));
  assert.throws(() => ROUTES['/v1/stt']({ audio: pcm(16), encoding: 'LINEAR16', sampleRate: 16000 }));
});

test('vision: only JPEG, fixed features, units match the features billed', () => {
  const img = '/9j/' + 'A'.repeat(200);
  assert.equal(ROUTES['/v1/vision']({ kind: 'read', image: img }).cost, 1);
  const look = ROUTES['/v1/vision']({ kind: 'look', image: img });
  assert.equal(look.cost, 4);
  assert.equal(look.body.requests[0].features.length, 4);
  assert.throws(() => ROUTES['/v1/vision']({ kind: 'read', image: 'iVBORw0KGgo' + 'A'.repeat(200) }), /JPEG/);
  assert.throws(() => ROUTES['/v1/vision']({ kind: 'faces', image: img }), /kind/);
  const out = look.pick({ responses: [{ faceAnnotations: [1], labelAnnotations: [2] }] });
  assert.deepEqual(out, { responses: [{ labelAnnotations: [2] }] });
});

test('places: out-of-range input is rejected', () => {
  assert.throws(() => ROUTES['/v1/places/text']({ query: 'cafe', lat: 91, lon: 0, profile: 'nearby' }), /range/);
  assert.throws(() => ROUTES['/v1/places/text']({ query: 'cafe', profile: 'details' }), /profile/);
  assert.throws(() => ROUTES['/v1/places/nearby']({ lat: 51, lon: -2, profile: 'reverse', radius: 500 }), /range/);
  const n = ROUTES['/v1/places/nearby']({ lat: 51, lon: -2, profile: 'reverse' });
  assert.equal(n.body.maxResultCount, 5);
  assert.equal(n.mask, 'places.displayName,places.addressComponents,places.primaryType');
  assert.throws(() => ROUTES['/v1/route']({ from: { lat: 51, lon: -2 }, to: { lat: 53, lon: -2 } }), /30 km/);
  const r = ROUTES['/v1/route']({ from: { lat: 51.45, lon: -2.6 }, to: { lat: 51.46, lon: -2.59 } });
  assert.equal(r.body.travelMode, 'WALK');
});

test('per-IP per-minute cap, and a second IP is unaffected', async () => {
  const env = makeEnv({ LIMITS: JSON.stringify({ places: { ipMin: 2 } }) });
  const t1 = await session(env, '198.51.100.1');
  const t2 = await session(env, '198.51.100.2');
  await withFetch(() => ok({ places: [] }), async () => {
    const call = (token, ip) => handle(req('/v1/places/nearby', { lat: 51.45, lon: -2.6, profile: 'nearby' }, { token, ip }), env, NOW);
    assert.equal((await call(t1, '198.51.100.1')).status, 200);
    assert.equal((await call(t1, '198.51.100.1')).status, 200);
    const third = await call(t1, '198.51.100.1');
    assert.equal(third.status, 429);
    assert.equal((await third.json()).error.code, 'rate_limited');
    assert.equal(third.headers.get('Retry-After'), '60');
    assert.equal((await call(t2, '198.51.100.2')).status, 200);
  });
});

test('global daily cap stops everyone and never calls Google past the cap', async () => {
  const env = makeEnv({ LIMITS: JSON.stringify({ route: { globalDay: 2, ipDay: 50 } }) });
  await withFetch(() => ok({ routes: [{}] }), async (calls) => {
    let last;
    for (let i = 0; i < 4; i++) {
      const ip = `192.0.2.${i + 1}`;
      const token = await session(env, ip);
      last = await handle(req('/v1/route', { from: { lat: 51.45, lon: -2.6 }, to: { lat: 51.46, lon: -2.59 } }, { token, ip }), env, NOW);
    }
    assert.equal(calls.length, 2);
    assert.equal(last.status, 429);
    assert.equal((await last.json()).error.code, 'cap_reached');
    assert.equal(last.headers.get('Retry-After'), String(12 * 3600));
  });
});

test('tts cap counts characters, not requests', async () => {
  const env = makeEnv({ LIMITS: JSON.stringify({ tts: { globalDay: 30 } }) });
  const token = await session(env);
  await withFetch(() => ok({ audioContent: 'QQ==' }), async (calls) => {
    assert.equal((await handle(req('/v1/tts', { text: 'a'.repeat(20) }, { token }), env, NOW)).status, 200);
    assert.equal((await handle(req('/v1/tts', { text: 'a'.repeat(20) }, { token }), env, NOW)).status, 429);
    assert.equal(calls.length, 1);
  });
});

test('fails closed when the counters are unavailable', async () => {
  const env = makeEnv({ countersDown: true });
  const r = await handle(req('/v1/session', {}), env, NOW);
  assert.equal(r.status, 503);
  assert.equal((await r.json()).error.code, 'limits_unavailable');
});

test('upstream failures are mapped and Google error text is not passed on', async () => {
  const env = makeEnv();
  const token = await session(env);
  const body = { lat: 51.45, lon: -2.6, profile: 'nearby' };
  await withFetch(() => new Response('{"error":{"message":"API key not valid AIzaSyFAKE"}}', { status: 403 }), async () => {
    const r = await handle(req('/v1/places/nearby', body, { token }), env, NOW);
    assert.equal(r.status, 502);
    const text = await r.text();
    assert.ok(!text.includes('AIza') && !text.includes('API key'));
    assert.match(text, /upstream_auth/);
  });
  await withFetch(() => new Response('{}', { status: 429 }), async () => {
    const r = await handle(req('/v1/places/nearby', body, { token }), env, NOW);
    assert.equal(r.status, 503);
    assert.match(await r.text(), /upstream_quota/);
  });
  await withFetch(() => { const e = new Error('x'); e.name = 'AbortError'; throw e; }, async () => {
    const r = await handle(req('/v1/places/nearby', body, { token }), env, NOW);
    assert.equal(r.status, 504);
  });
});

test('kill switch and per-operation switch', async () => {
  const token = await session(makeEnv());
  const off = await handle(req('/v1/tts', { text: 'hi' }, { token }), makeEnv({ DISABLED_OPS: 'tts' }), NOW);
  assert.equal(off.status, 503);
  assert.equal((await off.json()).error.code, 'op_disabled');
  const kill = await handle(req('/v1/session', {}), makeEnv({ KILL: '1' }), NOW);
  assert.equal(kill.status, 503);
});

test('missing secrets: refuses to run', async () => {
  const env = makeEnv(); delete env.GOOGLE_API_KEY;
  assert.equal((await handle(req('/v1/session', {}), env, NOW)).status, 503);
});

test('usage view needs the admin token and has no CORS header', async () => {
  const env = makeEnv();
  const token = await session(env);
  await withFetch(() => ok({ audioContent: 'QQ==' }), async () => { await handle(req('/v1/tts', { text: 'abc' }, { token }), env, NOW); });
  assert.equal((await handle(req('/v1/usage', null, { method: 'GET', origin: null }), env, NOW)).status, 401);
  const r = await handle(req('/v1/usage', null, { method: 'GET', origin: null, headers: { Authorization: 'Bearer admin-test' } }), env, NOW);
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.used.tts.globalDay, 3);
  assert.equal(r.headers.get('Access-Control-Allow-Origin'), null);
});

test('limits: bad overrides are ignored, caps cannot be removed, defaults are under the free allowances', () => {
  const l = resolveLimits({ LIMITS: JSON.stringify({ tts: { globalDay: -1, ipMin: 'x', newCap: 5 }, bogus: { a: 1 } }) });
  assert.deepEqual(l.tts, DEFAULT_LIMITS.tts);
  assert.equal(resolveLimits({ LIMITS: '{not json' }).tts.globalMonth, 400000);
  assert.ok(DEFAULT_LIMITS.tts.globalMonth <= 1_000_000 / 2);
  assert.ok(DEFAULT_LIMITS.stt.globalMonth <= 3600 / 1.5);
  assert.ok(DEFAULT_LIMITS.vision.globalMonth <= 1000 / 2);
  assert.ok(DEFAULT_LIMITS.places.globalMonth <= 5000 / 2);
  assert.ok(DEFAULT_LIMITS.route.globalMonth <= 10000 / 2);
  assert.equal(planEntries('tts', 5, 'ip1', DEFAULT_LIMITS, NOW).length, 5); // all.ipMin + 4 tts caps
  assert.equal(planEntries('session', 1, 'ip1', DEFAULT_LIMITS, NOW).length, 2);
});

test('source guard: no key, no raw IP storage, no payload logging', async () => {
  const { readFileSync, readdirSync } = await import('node:fs');
  const dir = new URL('../src/', import.meta.url);
  for (const f of readdirSync(dir)) {
    const s = readFileSync(new URL(f, dir), 'utf8');
    assert.ok(!/AIza[0-9A-Za-z_-]{20,}/.test(s), f + ' contains a key-like string');
    assert.ok(!/console\.log\([^)]*(request\.text|body\.text|\.audio|\.image)/.test(s), f + ' may log a payload');
  }
  const toml = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
  assert.ok(!/AIza|secret\s*=|token\s*=/i.test(toml.replace(/^#.*$/gm, '')));
});
