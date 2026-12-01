// Caps for the Google proxy. Units depend on the operation: tts = characters, stt = billed audio seconds,
// vision = Vision feature units, places/route = requests. These sit well below Google's free allowances
// (see GOOGLE_QUOTAS.md) because Google's own quotas cannot be lowered for this project.
// Windows are UTC. ip* limits are per hashed client address, global* limits are for everyone together.
export const DEFAULT_LIMITS = Object.freeze({
  all:     { ipMin: 20 },
  session: { ipHour: 10, globalDay: 300 },
  tts:     { ipMin: 600, ipDay: 5000, globalDay: 15000, globalMonth: 400000 },
  stt:     { ipMin: 30, ipDay: 150, globalDay: 300, globalMonth: 2400 },
  vision:  { ipMin: 8, ipDay: 20, globalDay: 40, globalMonth: 500 },
  places:  { ipMin: 6, ipDay: 40, globalDay: 80, globalMonth: 2000 },
  route:   { ipMin: 6, ipDay: 40, globalDay: 100, globalMonth: 4000 },
});

// LIMITS (a JSON variable) may override numbers. A value that is not a non-negative integer is ignored, so a typo
// cannot remove a cap. A cap can never be removed, only changed.
export function resolveLimits(env) {
  const out = {};
  for (const [op, caps] of Object.entries(DEFAULT_LIMITS)) out[op] = { ...caps };
  let extra = null;
  try { extra = env && env.LIMITS ? JSON.parse(env.LIMITS) : null; } catch (_) { extra = null; }
  if (extra && typeof extra === 'object') {
    for (const [op, caps] of Object.entries(extra)) {
      if (!out[op] || !caps || typeof caps !== 'object') continue;
      for (const [name, v] of Object.entries(caps)) {
        if (name in out[op] && Number.isInteger(v) && v >= 0) out[op][name] = v;
      }
    }
  }
  return out;
}

export function windowId(name, now) {
  const iso = new Date(now).toISOString(); // 2026-12-01T15:32:10.123Z
  if (name.endsWith('Min')) return iso.slice(0, 16);
  if (name.endsWith('Hour')) return iso.slice(0, 13);
  if (name.endsWith('Day')) return iso.slice(0, 10);
  if (name.endsWith('Month')) return iso.slice(0, 7);
  throw new Error('unknown window ' + name);
}

// One entry per cap that applies to this call.
export function planEntries(op, amount, ipHash, limits, now) {
  const entries = [];
  const add = (opName, amt) => {
    const caps = limits[opName] || {};
    for (const [scope, limit] of Object.entries(caps)) {
      const perIp = scope.startsWith('ip');
      entries.push({ key: `${scope}|${windowId(scope, now)}|${opName}|${perIp ? ipHash : '*'}`, scope, op: opName, limit, amount: amt });
    }
  };
  if (op !== 'session') add('all', 1);
  add(op, amount);
  return entries;
}
