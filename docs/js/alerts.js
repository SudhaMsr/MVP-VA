// Turns tracked objects into at most one short spoken alert per call.
// Priority 0 = urgent (interrupts), 1-2 = hazards, 3-4 = information (only when nothing else is in view).
import { CONFIG } from './config.js';
import { FreeSpace } from './freespace.js';

export const VEHICLES = new Set(['car', 'truck', 'bus', 'motorcycle', 'tricycle']);
export const STATIC_OBSTACLES = {
  pole: 'Pole', ashcan: 'Bin', warning_column: 'Warning post', reflective_cone: 'Cone',
  roadblock: 'Barrier', tree: 'Tree', guard_rail: 'Barrier', bench: 'Bench', chair: 'Chair',
  plant_pot: 'Plant pot', electrical_box: 'Electrical box', bicycle_rack: 'Bicycle rack',
  cat: 'Cat', horse: 'Horse', sheep: 'Sheep', cow: 'Cow', suitcase: 'Suitcase', skateboard: 'Skateboard',
  parking_meter: 'Parking meter', couch: 'Sofa', dining_table: 'Table',
  bed: 'Bed', elephant: 'Elephant', bear: 'Bear', suitcase: 'Suitcase', refrigerator: 'Fridge', train: 'Train',
};
const STATIC_PRIORITY = { roadblock: 1, tree: 3, plant_pot: 3, bench: 3, horse: 1, cow: 1, elephant: 1, bear: 1, couch: 3, dining_table: 3 }; // default 2
const LABEL = {
  car: 'Car', truck: 'Truck', bus: 'Bus', motorcycle: 'Motorbike', tricycle: 'Tricycle', bicycle: 'Bicycle',
  person: 'Person', dog: 'Dog',
};

export function directionOf(cx, frameW) {
  const f = cx / frameW;
  if (f < 1 / 3) return 'left';
  if (f > 2 / 3) return 'right';
  return 'ahead';
}

// Is any part of this box's footing inside the walking corridor? The corridor is a trapezoid, narrow at the horizon and
// wide at the bottom of the picture. Objects whose base is above the horizon line (topY) are too far to matter.
export function inCorridor(box, frameW, frameH, cor = CONFIG.corridor) {
  const y = Math.min(1, box.y2 / frameH);
  if (y < cor.topY) return false;
  const half = cor.topHalf + (cor.bottomHalf - cor.topHalf) * ((y - cor.topY) / (1 - cor.topY));
  return box.x2 / frameW >= 0.5 - half && box.x1 / frameW <= 0.5 + half;
}

// No spoken alert from the camera picture names a distance, a number of steps, or a proximity word such as "close" (1 Dec 2026,
// product owner's decision): the box-size and floor estimates are not validated (see ARCHITECTURE.md, section 5). Alerts give the side
// and, where the walking corridor supports it, the walking path. The estimates stay in the alert objects (d, sp) for the decision
// rules and for the developer log, where they are labelled unvalidated.

export const LEVELS = ['quiet', 'normal', 'detailed'];

// Things a cane or guide dog finds anyway (poles, bins, benches, ...) are only spoken in 'detailed'.
// quiet: urgent and fall hazards (stairs, red lights, barriers), plus people, dogs and vehicles very close ahead.
// normal: everything except those static things.   detailed: everything.
export function levelAllows(a, level, quietNearMetres = 2) {
  if (level === 'detailed' || a.priority <= 1) return true;
  if (a.kind === 'hazard') return true; // graduated hazard-lane classes: already limited to things near and in the path
  if (level === 'normal') return a.kind !== 'static';
  return a.kind === 'moving' && a.dir === 'ahead' && a.d != null && a.d < quietNearMetres; // quiet
}

export class AlertEngine {
  constructor(cfg = CONFIG, level = 'detailed') {
    this.cfg = cfg;
    this.level = level;
    this.last = new Map(); // key -> { t: time last spoken, d: distance then, n: repeats since it last got closer }
    this.spokenAt = []; // times of recent non-urgent alerts, for the budget
    this.free = new FreeSpace(cfg);
  }

  setLevel(level) { if (LEVELS.includes(level)) this.level = level; return this.level; }

  candidates(tracks, frameW, frameH) {
    const c = this.cfg;
    const out = [];
    for (const tr of tracks) {
      const start = out.length;
      const dir = directionOf((tr.box.x1 + tr.box.x2) / 2, frameW);
      const name = tr.name;
      const d = tr.dist; // number or null
      const sp = tr.speed; // number or null
      const hFrac = (tr.box.y2 - tr.box.y1) / frameH;
      const bottom = tr.box.y2 / frameH; // low in the picture = close to the camera, for things on the ground

      // Seen often enough to be real (field test 31 Oct: one blurred frame of a wall, filling the picture, was spoken as
      // "Dog, ahead, very close"). People and dogs need 3 frames; anything filling most of the picture needs 5.
      const big = ((tr.box.x2 - tr.box.x1) * (tr.box.y2 - tr.box.y1)) / (frameW * frameH) > 0.6;
      const need = big ? (c.minHitsBig ?? 5) : (name === 'person' || name === 'dog') ? (c.minHitsPeople ?? 3) : 1;
      if (!VEHICLES.has(name) && (tr.hits ?? need) < need) continue;
      if (VEHICLES.has(name) || name === 'bicycle') {
        if (d == null) continue;
        const maxD = name === 'bicycle' ? 8 : c.vehicleAlertMetres;
        // Only moving vehicles are worth a warning. A parked one beside the pavement is always close, and warning about it
        // every few seconds was the main complaint from the first walk.
        const limit = d < (c.closeVehicleMetres ?? 0) ? c.approachSpeedMps : ((c.speedingMps && c.speedingMps[name]) ?? c.approachSpeedMps);
        // speedN (from the tracker) = speed samples in a row; a car seen in only 4 frames once scored 14.6 m/s (field test 31 Oct).
        const enough = tr.speedN == null ? tr.hits >= c.approachMinHits : tr.speedN >= (c.approachMinSamples ?? 5);
        const approaching = sp != null && sp > limit && enough;
        const inPathNow = inCorridor(tr.box, frameW, frameH, c.corridor);
        // Is it moving across the picture? The camera itself turns as the walker walks, which shifts everything the same way,
        // so subtract what the other tracked things are doing.
        let passing = false;
        if (!approaching && inPathNow && tr.lat != null && tr.hits >= (c.passMinHits ?? 4) && d < (c.passMaxMetres ?? 15)) {
          const others = tracks.filter((o) => o !== tr && o.lat != null && o.hits >= 3).map((o) => o.lat).sort((a, b) => a - b);
          const ego = others.length >= 2 ? others[Math.floor(others.length / 2)] : 0;
          passing = Math.abs(tr.lat - ego) > (c.passLateralPerSec ?? 0.25);
        }
        if (approaching && d < maxD) {
          out.push({ key: `${name}:${dir}:u`, text: `Caution. ${LABEL[name]} approaching, ${dir}.`, priority: 0 });
        } else if (passing) {
          out.push({ key: `${name}:pass`, text: dir === 'ahead' ? `${LABEL[name]} passing ahead.` : `${LABEL[name]} passing, ${dir}.`, priority: 1 });
        } else if ((c.parkedAheadMetres ?? 0) > 0 && inPathNow && d < c.parkedAheadMetres && tr.hits >= (c.parkedMinHits ?? 6)) {
          // Parked in the walker's path (often across a pavement: RNIB's top barrier, 82%). Say it early enough to plan,
          // say that it is parked, and say it once: no reminders, no repeat as the walker gets closer.
          out.push({ key: `${name}:parked`, text: `Parked ${LABEL[name].toLowerCase()} ${dir === 'ahead' ? 'ahead' : `on your ${dir}`}.`, priority: 1, once: true, parked: true });
        }
      } else if (name === 'person') {
        if (d != null && d < c.personNearMetres) {
          out.push({ key: `person:${dir}`, text: `Person, ${dir}.`, priority: 2 });
        }
      } else if (name === 'dog') {
        if (d != null && d < c.dogNearMetres) {
          out.push({ key: `dog:${dir}`, text: `Dog, ${dir}.`, priority: 2 });
        }
      } else if (name === 'stairs') {
        // A fall hazard: announce as soon as it is in the lower half of the picture.
        if (bottom > 0.5) {
          out.push({ key: `stairs:${dir}`, text: `Stairs, ${dir}.`, priority: 1 });
        }
      } else if (name === 'manhole') {
        if (bottom > 0.7) out.push({ key: `manhole:${dir}`, text: `Manhole, ${dir}.`, priority: 2 });
      } else if (STATIC_OBSTACLES[name]) {
        if (hFrac > c.staticNearFraction || bottom > 0.9) {
          const pr = STATIC_PRIORITY[name] ?? 2;
          out.push({ key: `${name}:${dir}`, text: `${STATIC_OBSTACLES[name]}, ${dir}.`, priority: pr });
        }
      } else if (name === 'red_light') {
        out.push({ key: `red:${dir}`, text: `Red light, ${dir}.`, priority: 1 });
      } else if (name === 'green_light') {
        // Never spoken (Package A): a "green light" from a model that cannot reliably read signals could send a walker into
        // traffic. Asked directly, the app says it cannot read the signal (safetext.js CROSSING_TEXT).
      } else if (name === 'crosswalk') {
        out.push({ key: `crosswalk:${dir}`, text: `Crossing, ${dir}.`, priority: 3 });
      } else if (name === 'blind_road') {
        out.push({ key: `tactile:${dir}`, text: `Tactile paving, ${dir}.`, priority: 4 });
      } else if (name === 'fire_hydrant' && hFrac > c.staticNearFraction) {
        out.push({ key: `hydrant:${dir}`, text: `Hydrant, ${dir}.`, priority: 4 });
      }
      // 'sign', 'building' and 'road' are ignored on purpose: we cannot read it yet, so announcing it is just noise.
      const kind = STATIC_OBSTACLES[name] || name === 'manhole' || name === 'fire_hydrant' || name === 'blind_road' ? 'static'
        : VEHICLES.has(name) || name === 'bicycle' || name === 'person' || name === 'dog' ? 'moving' : 'info';
      const inPath = inCorridor(tr.box, frameW, frameH, c.corridor);
      for (let i = start; i < out.length; i++) {
        out[i].d = d; out[i].dir = dir; out[i].kind = kind; out[i].inPath = inPath;
        out[i].name = name; out[i].sp = sp; out[i].score = tr.score ?? null; // for "why did you say that?"
        out[i].trackId = tr.id; // to log the floor-based distance next to the box-based one (Package F)
        // Someone or something moving, straight ahead and very close: never held back by the talk budget.
        out[i].closeAhead = kind === 'moving' && dir === 'ahead' && d != null && d < (c.closeAheadMetres ?? 1.5);
      }
    }
    // Only things in the walker's path (the corridor) are worth speaking about; outside it, wait until they are very close.
    // Urgent alerts and fall hazards (stairs, red lights) always stay.
    return out.filter((a) => levelAllows(a, this.level, c.quietNearMetres) &&
      (a.priority <= 1 || a.inPath || a.d == null || a.d < (c.sideAlertMetres ?? 1.5)));
  }

  // Returns {text, priority, urgent, key} or null.
  // A thing that is still there is not news. Each object is spoken about once while it stays in view (an "encounter"):
  // it is spoken again only if it gets clearly closer, or, for fall hazards and red lights, as a reminder every
  // reminderMs. An encounter ends when the object has been out of view for forgetMs. Dangerous vehicles (priority 0) keep
  // the old rule: repeats wait longer each time. Routine alerts are also capped per 10 s and per minute; urgent ones are exempt.
  // extra: ready-made candidates from other sources (the hazard lane's graduated classes, Package E). They go through the
  // same priority order, encounter memory and talk budget as everything else.
  next(tracks, frameW, frameH, tMs, extra = []) {
    const c = this.cfg;
    const advice = this.free.update(tracks, frameW, frameH); // every frame, so the smoothing keeps up
    let cands = this.candidates(tracks, frameW, frameH).concat((extra || []).filter((a) => levelAllows(a, this.level, c.quietNearMetres)));
    // Busy pavement (7 Nov): three or more people close in the walking path. Naming each one, each with "No clear way.
    // Stop.", was stressful and wrong (people move aside). Say it once as a crowd; keep the single, real warning for
    // someone very close straight ahead. Set crowdMin to 0 to turn this off.
    const crowdMin = c.crowdMin ?? 3;
    const nearPeople = crowdMin > 0 ? tracks.filter((t) => t.name === 'person' && (t.hits ?? 3) >= (c.minHitsPeople ?? 3) &&
      t.dist != null && t.dist < c.personNearMetres && inCorridor(t.box, frameW, frameH, c.corridor)) : [];
    if (crowdMin > 0 && nearPeople.length >= crowdMin) {
      const nearest = Math.min(...nearPeople.map((t) => t.dist));
      cands = cands.filter((a) => !a.key.startsWith('person:') || a.closeAhead);
      if (!cands.some((a) => a.key.startsWith('person:'))) {
        cands.push({ key: 'crowd', text: 'Busy ahead, several people.', priority: 2, kind: 'moving', dir: 'ahead', d: nearest, inPath: true, crowd: true, once: true, count: nearPeople.length });
      }
    }
    const clear = this.free.peekClear();
    if (clear) cands.push({ key: 'clear', text: clear, priority: 3, kind: 'moving', dir: 'ahead', d: 0, inPath: true });
    if (cands.some((x) => x.priority <= 2)) cands = cands.filter((x) => x.priority <= 2);
    cands.sort((a, b) => a.priority - b.priority);
    // Who is still in view? (done for every candidate first, because we stop at the first one we speak)
    const forget = c.forgetMs ?? 4000;
    const fresh = new Map();
    for (const a of cands) {
      const rec = this.last.get(a.key);
      fresh.set(a.key, !rec || tMs - (rec.seen ?? rec.t) > forget);
      if (rec) rec.seen = tMs;
    }
    this.spokenAt = this.spokenAt.filter((t) => tMs - t < (c.budgetWindowMs ?? 10000));
    this.spokenMin = (this.spokenMin || []).filter((t) => tMs - t < 60000);
    const minuteMax = (c.minuteMax || {})[this.level] ?? 99;
    for (let a of cands) {
      const rec = this.last.get(a.key);
      const closer = rec && a.d != null && rec.d != null && rec.d - a.d >= (c.repeatCloserMetres ?? 1.5);
      const base = a.still ? Math.max(c.cooldownMs[a.priority] ?? 10000, 6000) : (c.cooldownMs[a.priority] ?? 10000);
      if (rec) {
        if (a.priority === 0) {
          const n = !closer && tMs - rec.t < 30000 ? rec.n : 0;
          if (tMs - rec.t < (c.urgentGapMs ?? 8000)) continue; // never twice in a few seconds, even if closer
          if (!closer && tMs - rec.t < base * (1 + Math.min(n, 4))) continue;
        } else if (fresh.get(a.key)) {
          if (tMs - rec.t < base) continue; // flickering in and out of view is not a new encounter
        } else if (a.once) {
          continue; // said once for this encounter: never again while it stays in view
        } else if (!closer && !(a.priority === 1 && tMs - rec.t >= (c.reminderMs ?? 30000))) {
          continue; // still there, not closer: not news
        }
      }
      if (a.priority > 0 && !a.closeAhead && (this.spokenAt.length >= (c.budgetMax ?? 3) || this.spokenMin.length >= minuteMax)) continue;
      this.last.set(a.key, { t: tMs, d: a.d, n: rec && !closer ? rec.n + 1 : 0, seen: tMs });
      // The way ahead is blocked by what we are about to name: say which side is clearer, in the same breath.
      const hint = advice || this.free.advice(true);
      // In a crowd, "Stop" is kept for someone very close straight ahead; a busy pavement only gets the clearer side, if any.
      const crowdStop = hint && hint.stop && (a.crowd || (nearPeople.length >= crowdMin && crowdMin > 0 && !a.closeAhead && a.key.startsWith('person:')));
      if (hint && !crowdStop && a.inPath && a.priority >= 1 && a.priority <= 2 && (a.kind === 'moving' || a.kind === 'static') && !a.key.startsWith('manhole')) {
        // A parked vehicle with no way round on the pavement: the walker may have to step into the road.
        const extra = a.parked && hint.stop ? 'It is blocking the path. Take care if you step into the road.' : hint.text;
        a = { ...a, text: `${a.text} ${extra}` }; this.free.announcedBlocked = true;
      }
      if (a.priority > 0) { this.spokenAt.push(tMs); this.spokenMin.push(tMs); }
      if (a.key === 'clear') this.free.spokenClear();
      return { ...a, urgent: a.priority === 0 };
    }
    return null;
  }

  reset() { this.free.reset(); this.last.clear(); this.spokenAt = []; this.spokenMin = []; }
}
