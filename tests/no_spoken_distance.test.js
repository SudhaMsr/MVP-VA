// 1 Dec 2026, product owner's decision: nothing spoken from the camera picture names a distance, a number of steps, a speed or a
// proximity word such as "close". The box-size and floor estimates are not validated (ARCHITECTURE.md, section 5). They stay in the
// alert objects for the decision rules and in the developer log, labelled unvalidated.
// Route and place distances (map and GPS data) are a different source and are tested elsewhere; they are unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { AlertEngine, VEHICLES } from '../docs/js/alerts.js';
import { CONFIG, ROD4 } from '../docs/js/config.js';
import { setUnits } from '../docs/js/units.js';
import { explainAlert } from '../docs/js/trustcheck.js';
import { describeScene, findObject } from '../docs/js/describe.js';
import { alertDistanceRecord } from '../docs/js/floordist.js';
import { rod4Text } from '../docs/js/rod4cues.js';
import { readFileSync } from 'node:fs';

const W = 640, H = 480;
// A spoken line from the picture must contain none of these.
const BANNED = /\d|\b(steps|yards?|metres?|meters?|miles?|mph|feet|foot|close|closer|closest|near|nearby|nearest|far|away|about|very)\b/i;
const noDistance = (text, where) => assert.doesNotMatch(text, BANNED, `${where}: ${JSON.stringify(text)}`);

const BOXES = {
  aheadSmall: { x1: 270, y1: 230, x2: 370, y2: 330 },
  aheadLow: { x1: 250, y1: 300, x2: 400, y2: 475 },
  aheadBig: { x1: 100, y1: 40, x2: 560, y2: 470 },
  left: { x1: 20, y1: 230, x2: 160, y2: 330 },
  right: { x1: 480, y1: 250, x2: 620, y2: 400 },
};
const NAMES = [...VEHICLES, 'bicycle', 'person', 'dog', 'stairs', 'manhole', 'pole', 'ashcan', 'roadblock', 'reflective_cone', 'fire_hydrant',
  'bench', 'tree', 'chair', 'guard_rail', 'crosswalk', 'red_light', 'blind_road', 'warning_column', 'plant_pot', 'bicycle_rack'];
const track = (name, box, dist, speed, extra = {}) => ({ id: 1, cls: 0, name, hits: 12, dist, speed, speedN: 8, lat: 0, score: 0.8, box, ...extra });

function everyAlertText() {
  const out = [];
  for (const level of ['quiet', 'normal', 'detailed']) {
    for (const name of NAMES) {
      for (const [bn, box] of Object.entries(BOXES)) {
        for (const dist of [null, 0.8, 1.5, 3, 6, 12]) {
          for (const speed of [null, 0, 9]) {
            const tr = track(name, box, dist, speed);
            const eng = new AlertEngine(CONFIG, level);
            for (const a of eng.candidates([tr], W, H)) out.push({ a, where: `${level} ${name} ${bn} dist=${dist} speed=${speed} (candidate)` });
            const spoken = new AlertEngine(CONFIG, level).next([tr], W, H, 1000);
            if (spoken) out.push({ a: spoken, where: `${level} ${name} ${bn} dist=${dist} speed=${speed} (spoken)` });
          }
        }
      }
    }
  }
  return out;
}

test('no alert from the camera says a distance, steps, a speed or "close", whatever the class, size, distance or setting', () => {
  let n = 0;
  for (const unit of ['steps', 'metres', 'miles']) {
    setUnits(unit);
    try { for (const { a, where } of everyAlertText()) { noDistance(a.text, `${unit}: ${where}`); n += 1; } } finally { setUnits('miles'); }
  }
  assert.ok(n > 1000, `the grid really produced alerts (${n})`);
});

test('crowd, blocked-path and parked-vehicle sentences have no distance either', () => {
  const people = [1, 2, 3, 4].map((i) => ({ id: i, cls: 0, name: 'person', hits: 8, dist: 2 + i * 0.3, speed: 0, score: 0.8, box: { x1: 150 + i * 70, y1: 200, x2: 210 + i * 70, y2: 400 } }));
  const crowd = new AlertEngine(CONFIG, 'normal'); const said = [];
  for (let t = 0; t < 4000; t += 100) { const a = crowd.next(people, W, H, t); if (a) said.push(a.text); }
  assert.ok(said.some((t) => t.startsWith('Busy ahead')), JSON.stringify(said));
  for (const t of said) noDistance(t, 'crowd');
  const wide = { id: 1, cls: 0, name: 'car', hits: 8, dist: 2, speed: 0, lat: 0, score: 0.8, box: { x1: 10, y1: 200, x2: 630, y2: 470 } };
  const a = new AlertEngine(CONFIG, 'quiet').next([wide], W, H, 0);
  assert.equal(a.text, 'Parked car ahead. It is blocking the path. Take care if you step into the road.');
  noDistance(a.text, 'parked');
});

test('the decisions are unchanged: the same alerts fire with the same priority and key; only the words lost the distance', () => {
  const car = { id: 1, cls: 0, name: 'car', hits: 12, dist: 9, speed: 9, speedN: 8, lat: 0, score: 0.9, box: { x1: 480, y1: 250, x2: 620, y2: 400 } };
  const a = new AlertEngine(CONFIG, 'quiet').next([car], W, H, 1000);
  assert.equal(a.priority, 0);
  assert.equal(a.urgent, true);
  assert.equal(a.key, 'car:right:u');
  assert.equal(a.text, 'Caution. Car approaching, right.');
  // The estimates are still carried for the decision rules and the log.
  assert.equal(a.d, 9);
  assert.equal(a.sp, 9);
  // A car too far away, or not moving fast, is still not announced.
  assert.equal(new AlertEngine(CONFIG, 'quiet').next([{ ...car, dist: 40 }], W, H, 1000), null);
  assert.equal(new AlertEngine(CONFIG, 'quiet').next([{ ...car, speed: 1 }], W, H, 1000), null);
  const person = { id: 2, cls: 0, name: 'person', hits: 5, dist: 2.1, speed: 0, score: 0.8, box: { x1: 280, y1: 200, x2: 360, y2: 300 } };
  assert.equal(new AlertEngine(CONFIG, 'normal').next([person], W, H, 0).priority, 2);
  assert.equal(new AlertEngine(CONFIG, 'normal').next([{ ...person, dist: 9 }], W, H, 0), null, 'a distant person is still not announced');
});

test('"why did you say that?" gives no distance, steps or speed, for every kind of alert', () => {
  let n = 0;
  for (const { a, where } of everyAlertText()) { noDistance(explainAlert({ ...a, score: 0.9 }), `explain ${where}`); n += 1; }
  assert.ok(n > 1000);
  // a head count is not a distance; without one the sentence says "several"
  noDistance(explainAlert({ key: 'crowd', crowd: true, d: 3, text: 'Busy ahead, several people.' }), 'explain crowd');
  noDistance(explainAlert({ key: 'car:ahead:u', name: 'car', dir: 'ahead', d: 12, sp: 9, priority: 0, text: 'Caution. Car approaching, ahead.' }), 'explain vehicle');
});

test('"what is in front of me" and "is there a ..." give sides only', () => {
  const T = (name, dist, x) => ({ id: x, cls: 0, name, hits: 6, dist, speed: 0, box: { x1: x - 20, y1: 150, x2: x + 20, y2: 400 } });
  for (const unit of ['steps', 'metres', 'miles']) {
    setUnits(unit);
    try {
      const s = describeScene([T('bus', 2, 280), T('person', 3, 290), T('ashcan', 1.2, 20), T('person', 2, 600)], W);
      assert.doesNotMatch(s, /\d yards|steps|metres|miles|very close|about/, s);
      const f = findObject([T('bench', 3, 560)], 'bench', W);
      assert.doesNotMatch(f, /\d|steps|metres|yards|miles|about/, f);
    } finally { setUnits('miles'); }
  }
});

test('the hedged cues for the newer classes never carry a distance', () => {
  for (const name of Object.keys(ROD4.speak)) for (const dir of ['ahead', 'left', 'right']) noDistance(rod4Text(name, dir, ROD4.speak), `rod4 ${name} ${dir}`);
});

test('the developer log keeps both estimates and labels them unvalidated and not spoken', () => {
  const r = alertDistanceRecord({ text: 'Person, ahead.', name: 'person', box: 3.14159, floor: 2.6, used: 'box', pitch: 5 });
  assert.deepEqual(r, { text: 'Person, ahead.', name: 'person', box: 3.14, floor: 2.6, used: 'box', pitch: 5, validated: false, note: 'unvalidated estimate, not spoken' });
  const none = alertDistanceRecord({ text: 'Pole, ahead.', name: 'pole', box: null, floor: undefined });
  assert.equal(none.box, null);
  assert.equal(none.floor, null);
  assert.equal(none.validated, false);
});

test('the three speech modules do not use the distance wording helper any more (guards against it coming back)', () => {
  for (const f of ['alerts.js', 'describe.js', 'trustcheck.js']) {
    const src = readFileSync(new URL(`../docs/js/${f}`, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /nearDistance|roundDistance|\bmph\b/, `${f} must not word distances or speeds`);
  }
});

test('no crossing instruction is built from the camera tracks (structural guard, 1 Dec 2026)', () => {
  const app = readFileSync(new URL('../docs/js/app.js', import.meta.url), 'utf8');
  const line = (app.split('\n').find((l) => l.includes("case 'cross':")) || '').split('//')[0]; // code only, not the comment
  assert.ok(line, "the 'cross' command case exists");
  assert.match(line, /say\(CROSSING_TEXT, 'status'\)/);
  assert.doesNotMatch(line, /scene|tracks|\.dist\b|\.speed\b/, 'the crossing answer must not read the scene');
  const notes = readFileSync(new URL('../docs/js/notes.js', import.meta.url), 'utf8');
  assert.doesNotMatch(notes, /crossingAdvice|CROSSING_TEXT/, 'no track-reading crossing helper may come back in notes.js');
  // The only other crossing text comes from route steps (map data), never from tracks.
  const nav = readFileSync(new URL('../docs/js/nav.js', import.meta.url), 'utf8');
  const fn = nav.slice(nav.indexOf('_crossing(step)'), nav.indexOf('_crossing(step)') + 400);
  assert.doesNotMatch(fn, /tracks|\.dist\b|\.speed\b|scene/);
});
