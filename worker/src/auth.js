// Short-lived signed session tokens and small helpers. Nothing here is strong authentication: see WORKER_DESIGN.md.
const enc = new TextEncoder();
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

async function hmacKey(secret) {
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

export async function signToken(secret, now = Date.now(), ttlMs = 15 * 60_000) {
  const nonce = b64u(crypto.getRandomValues(new Uint8Array(9)));
  const payload = b64u(enc.encode(JSON.stringify({ v: 1, exp: now + ttlMs, n: nonce })));
  const sig = b64u(await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(payload)));
  return { token: `${payload}.${sig}`, expiresAt: now + ttlMs };
}

export async function verifyToken(secret, token, now = Date.now()) {
  if (typeof token !== 'string' || token.length > 400) return false;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return false;
  try {
    const ok = await crypto.subtle.verify('HMAC', await hmacKey(secret), fromB64u(sig), enc.encode(payload));
    if (!ok) return false;
    const p = JSON.parse(new TextDecoder().decode(fromB64u(payload)));
    return p && p.v === 1 && Number.isFinite(p.exp) && p.exp > now;
  } catch (_) { return false; }
}

// Same-length comparison that does not stop at the first difference.
export function safeEqual(a, b) {
  const x = enc.encode(String(a)); const y = enc.encode(String(b));
  if (x.length !== y.length) return false;
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i];
  return d === 0;
}

// Raw addresses are never stored: counters use a salted hash.
export async function hashIp(salt, ip) {
  const d = await crypto.subtle.digest('SHA-256', enc.encode(`${salt}|${ip || 'unknown'}`));
  return [...new Uint8Array(d)].slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('');
}
