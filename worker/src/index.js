// Vision Assist Google proxy (Cloudflare Workers Free). NOT DEPLOYED. See worker/WORKER_DESIGN.md.
// Secrets (set with `wrangler secret put`, never in files): GOOGLE_API_KEY, TOKEN_SECRET, ADMIN_TOKEN, IP_SALT.
// Variables: ALLOWED_ORIGINS (comma list), optional LIMITS (JSON), DISABLED_OPS (comma list), KILL ("1").
import { resolveLimits, planEntries } from './limits.js';
import { signToken, verifyToken, safeEqual, hashIp } from './auth.js';
import { ROUTES, MAX_BODY, HttpError } from './validate.js';

export { Counters } from './counters.js';

const UPSTREAM_TIMEOUT_MS = { vision: 10_000, default: 8_000 };

function cors(request, env) {
  const origin = request.headers.get('Origin');
  const allowed = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  return { origin, ok: !!origin && allowed.includes(origin) };
}

function reply(status, body, extra = {}, allowOrigin = null) {
  const headers = {
    'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra,
  };
  if (allowOrigin) { headers['Access-Control-Allow-Origin'] = allowOrigin; headers.Vary = 'Origin'; }
  return new Response(JSON.stringify(body), { status, headers });
}
const fail = (status, code, message, extra = {}, allowOrigin = null) => reply(status, { error: { code, message } }, extra, allowOrigin);

function secondsToNextUtcDay(now) {
  const d = new Date(now);
  return Math.max(1, Math.ceil((Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) - now) / 1000));
}

async function consume(env, entries) {
  const stub = env.COUNTERS.get(env.COUNTERS.idFromName('global'));
  const res = await stub.fetch('https://counters/consume', { method: 'POST', body: JSON.stringify({ entries }) });
  if (!res.ok) throw new Error('counters ' + res.status);
  return res.json();
}

async function readJson(request, max) {
  const declared = Number(request.headers.get('Content-Length'));
  if (Number.isFinite(declared) && declared > max) throw new HttpError(413, 'payload_too_large', 'request too large');
  const text = await request.text();
  if (text.length > max) throw new HttpError(413, 'payload_too_large', 'request too large');
  try { return JSON.parse(text); } catch (_) { throw new HttpError(400, 'bad_request', 'invalid JSON'); }
}

async function turnstileOk(env, token, ip) {
  if (!env.TURNSTILE_SECRET) return true; // optional, off unless a secret is set
  if (typeof token !== 'string' || token.length > 2048) return false;
  const form = new FormData();
  form.set('secret', env.TURNSTILE_SECRET); form.set('response', token); if (ip) form.set('remoteip', ip);
  try {
    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: form });
    return !!(await r.json()).success;
  } catch (_) { return false; }
}

function limitedResponse(r, now, origin) {
  const wait = r.scope.endsWith('Min') ? 60 : r.scope.endsWith('Hour') ? 3600 : secondsToNextUtcDay(now);
  const code = r.scope.startsWith('ip') ? 'rate_limited' : 'cap_reached';
  return fail(429, code, 'limit reached for ' + r.op, { 'Retry-After': String(wait) }, origin);
}

export async function handle(request, env, now = Date.now()) {
  const url = new URL(request.url);
  const path = url.pathname;
  const c = cors(request, env);
  const allowOrigin = c.ok ? c.origin : null;

  if (request.method === 'OPTIONS') {
    if (!c.ok) return new Response(null, { status: 403 });
    return new Response(null, { status: 204, headers: {
      'Access-Control-Allow-Origin': c.origin, 'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Access-Control-Max-Age': '600', Vary: 'Origin',
    } });
  }

  if (path === '/v1/health' && request.method === 'GET') return reply(200, { ok: true }, {}, allowOrigin);

  // Admin usage view: bearer token, no CORS headers, so a web page cannot read it. Use curl.
  if (path === '/v1/usage' && request.method === 'GET') {
    const given = (request.headers.get('Authorization') || '').replace(/^Bearer /, '');
    if (!env.ADMIN_TOKEN || !safeEqual(given, env.ADMIN_TOKEN)) return fail(401, 'unauthorized', 'not allowed');
    const stub = env.COUNTERS.get(env.COUNTERS.idFromName('global'));
    const snap = await (await stub.fetch('https://counters/snapshot')).json();
    return reply(200, { utc: new Date(now).toISOString(), used: snap, limits: resolveLimits(env) });
  }

  const isSession = path === '/v1/session';
  const route = ROUTES[path];
  if ((!route && !isSession) || request.method !== 'POST') return fail(404, 'not_found', 'not found', {}, allowOrigin);

  // Origin check: stops casual use from other websites and tidies CORS. It is not authentication (see WORKER_DESIGN.md).
  if (!c.ok) return fail(403, 'forbidden_origin', 'origin not allowed');

  if (!env.GOOGLE_API_KEY || !env.TOKEN_SECRET || !env.IP_SALT || !env.COUNTERS) return fail(503, 'misconfigured', 'service not configured', {}, allowOrigin);
  if (env.KILL === '1') return fail(503, 'op_disabled', 'service switched off', {}, allowOrigin);

  try {
    const ip = request.headers.get('CF-Connecting-IP') || '';
    const ipHash = await hashIp(env.IP_SALT, ip);
    const limits = resolveLimits(env);

    if (isSession) {
      const body = await readJson(request, MAX_BODY.session);
      if (!(await turnstileOk(env, body && body['cf-turnstile-response'], ip))) return fail(403, 'challenge_failed', 'challenge failed', {}, allowOrigin);
      let r;
      try { r = await consume(env, planEntries('session', 1, ipHash, limits, now)); } catch (_) { return fail(503, 'limits_unavailable', 'try again later', {}, allowOrigin); }
      if (!r.ok) return limitedResponse(r, now, allowOrigin);
      return reply(200, await signToken(env.TOKEN_SECRET, now), {}, allowOrigin);
    }

    const bearer = (request.headers.get('Authorization') || '').replace(/^Bearer /, '');
    if (!(await verifyToken(env.TOKEN_SECRET, bearer, now))) return fail(401, 'unauthorized', 'session expired', {}, allowOrigin);

    const job = route(await readJson(request, MAX_BODY[path.startsWith('/v1/places') ? 'places' : path.slice(4)] || 2_000));
    const disabled = (env.DISABLED_OPS || '').split(',').map((s) => s.trim());
    if (disabled.includes(job.op)) return fail(503, 'op_disabled', job.op + ' is switched off', {}, allowOrigin);

    let r;
    try { r = await consume(env, planEntries(job.op, job.cost, ipHash, limits, now)); } catch (_) { return fail(503, 'limits_unavailable', 'try again later', {}, allowOrigin); } // fail closed
    if (!r.ok) return limitedResponse(r, now, allowOrigin);

    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), UPSTREAM_TIMEOUT_MS[job.op] || UPSTREAM_TIMEOUT_MS.default);
    let up;
    try {
      const headers = { 'Content-Type': 'application/json', 'X-Goog-Api-Key': env.GOOGLE_API_KEY };
      if (job.mask) headers['X-Goog-FieldMask'] = job.mask;
      up = await fetch(job.url, { method: 'POST', headers, body: JSON.stringify(job.body), signal: ctl.signal });
    } catch (e) {
      console.log(JSON.stringify({ evt: 'upstream', op: job.op, err: e && e.name === 'AbortError' ? 'timeout' : 'network' }));
      return fail(504, 'upstream_timeout', 'Google did not answer', {}, allowOrigin);
    } finally { clearTimeout(timer); }

    console.log(JSON.stringify({ evt: 'req', op: job.op, cost: job.cost, upstream: up.status }));
    if (!up.ok) {
      // Google's error text is never passed on. 401/403 means the server-side key is wrong: a setup problem for the owner.
      const code = up.status === 429 ? 'upstream_quota' : up.status === 401 || up.status === 403 ? 'upstream_auth' : 'upstream_error';
      return fail(up.status === 429 ? 503 : 502, code, 'Google could not answer', {}, allowOrigin);
    }
    return reply(200, job.pick(await up.json()), {}, allowOrigin);
  } catch (e) {
    if (e instanceof HttpError) return fail(e.status, e.code, e.message, {}, allowOrigin);
    console.log(JSON.stringify({ evt: 'error', msg: String(e && e.message).slice(0, 100) }));
    return fail(500, 'internal', 'internal error', {}, allowOrigin);
  }
}

export default { fetch: (request, env) => handle(request, env) };
