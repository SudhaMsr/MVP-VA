# Vision Assist: architecture and plan

Written 1 Dec 2026 after the technical audit. Direction approved by the product owner the same day. This file records the
architecture we are building towards, why, the order of work, and the risks still open. It does **not** describe things that are
already built unless it says so. Companion files: `tools/phase5/ACCEPTANCE_CRITERIA.md` (model acceptance),
`BENCHMARK_METHOD.md` (device measurements), `IMPLEMENTATION_REPORT.md` (running record of work, results and decisions).

## 1. Principles (decided)

1. **Inference stays on the phone.** Camera frames are never uploaded for detection. The earlier 2024 prototype (`SudhaMsr/GOOGLE`,
   `SudhaMsr/Vision-Assist`: Flask and Socket.IO, frames sent to a server) is historical and is not revived. Its width-based
   distance and speed method is reference material only; it is not validated because it existed before.
2. **The app is a complement to a cane or guide dog**, never a replacement, and never says anything is safe.
3. **Detecting is not alerting.** A detection is evaluated first; a separate decision says whether to speak, and every decision,
   including a decision to stay silent, carries a reason code.
4. **No unvalidated number reaches the user's ears.** Distances and speeds estimated from the picture are logged, labelled
   unvalidated, and not spoken.
5. **Uncertain detections never produce confident wording.**
6. **Obstacle awareness must work with no cloud service.** Cloud features are optional and explicit.
7. **Quality is never reduced silently.** If a phone cannot run everything, the app says so and logs it.
8. **No change is called complete until it has been shown working**, with tests, and measurements are never invented.

## 2. Today (built, as audited on 1 Dec 2026)

Browser-only static site (GitHub Pages, `/docs`), plain ES modules, no build step, 366 tests passing. onnxruntime-web 1.17.3
(WASM only). Three detector lanes: fast `wotr` (20 classes, 320 px, every frame), slow `rod2` (30 classes, 416 px, every 2 s),
COCO (every 3.5 s). `rod4b` is reachable with `?slow=rod4`; rod5 is training. A simple same-class overlap tracker. Left / centre /
right thirds and a trapezoid walking corridor. `alerts.js` mixes assessment and decision. Google key in the page serves Text-to-Speech,
Speech-to-Text, Cloud Vision, Places and Routes. Distances are spoken in steps. Pause is the same as Stop.

## 3. Target architecture (on-device)

```mermaid
flowchart TD
  subgraph Phone["Phone (everything here runs on the device)"]
    CAM["1 Capture and lifecycle<br/>camera, wake lock, Pause / Resume / Stop"]
    DET["2 Perception<br/>detector lanes behind one runtime interface<br/>fast / slow / coco / (hazard, off)"]
    SCN["3 Scene<br/>tracker, left-centre-right, walking corridor<br/>distance + speed: logged, unvalidated"]
    ASM["4a Hazard assessment<br/>one structured record per track"]
    DEC["4b Alert decision<br/>speak or suppress + reason code"]
    OUT["5 Speech output<br/>device voice first, queue, interrupt, repeat"]
    CTL["6 Controls<br/>buttons first; push-to-talk only"]
    LOG["7 Developer log + dashboard<br/>assessments, decisions, timings"]
  end
  subgraph Cloud["Optional cloud (explicit user action only)"]
    PXY["Small secured proxy<br/>keys, auth, validation, rate limits, quotas, monitoring"]
    G["Google: TTS fallback, STT, Vision Describe / Read, Places, Routes"]
  end
  CAM --> DET --> SCN --> ASM --> DEC --> OUT
  CTL --> CAM
  CTL --> DEC
  ASM --> LOG
  DEC --> LOG
  OUT --> LOG
  OUT -. "only if the device voice is inadequate" .-> PXY
  CTL -. "push-to-talk audio" .-> PXY
  CTL -. "Describe / Read: one photo, only after a tap" .-> PXY
  PXY --> G
```

Camera frames go to layers 2 and 3 on the phone and nowhere else. The only image that can leave the phone is the single photo sent
by Describe or Read after an explicit action (section 6).

### 3.1 The assessment and the decision (the core of the product)

Both are plain data, produced by pure functions that take values in and return values out, so they can be tested without a browser
and ported to a native app. Shapes (draft; the final field list is fixed when the code is written and the tests pin it):

```
assessment {
  t, trackId, lane, cls, name, score, box, hits, clippedByEdge,
  zone:        'left' | 'ahead' | 'right',
  inCorridor:  boolean,
  motion:      { lateral: number|null, closing: 'approaching' | 'receding' | 'steady' | 'unknown', basis: string },
  distance:    { value: number|null, validated: false }      // never spoken while validated is false
  uncertainty: { level: 'low' | 'medium' | 'high', reasons: string[] },
  duplicateOf: trackId | null
}
decision {
  t, trackId, action: 'speak' | 'suppress', reason: <code>, priority, text: string|null, key
}
```

Draft reason codes (finalised from `alerts.js` in phase 3 of the plan): `SPEAK_*` for each kind of spoken alert (vehicle approaching,
vehicle passing, vehicle blocking, person in path, static hazard in path, stairs, busy pavement, and so on) and `SUPPRESS_*` for
`LOW_SCORE`, `NOT_CONFIRMED` (a fall-hazard class needing two slow runs), `FEW_HITS`, `OUTSIDE_CORRIDOR`, `CLIPPED_BY_EDGE`, `PARKED`,
`COOLDOWN`, `BUDGET`, `STALE`, `QUIET_LEVEL`, `LOG_ONLY_CLASS`, `DUPLICATE`, `PAUSED`. Every suppressed decision is logged, not only
spoken ones. The developer dashboard reads these two records and shows, per track, why it was or was not spoken.

Uncertainty feeds wording: below a confidence the app either stays silent or uses a hedged phrase that sends the walker to the cane
(existing behaviour for the new classes). The assessment never contains a spoken distance.

### 3.2 Reuse in a future native app

- The model files (ONNX) run on ONNX Runtime Mobile, or can be converted from the same weights (Core ML, TFLite).
- The assessment and decision functions are small and pure. We will save real walks as **golden traces** (detections in,
  decisions out) so a native port can prove it behaves the same way.
- The runtime sits behind a small interface (load, run, names) so the browser and native runtimes are interchangeable.

What the browser can and cannot do reliably, and what would need native code, is **not yet established**. It is written up in
phase 9 from the physical-device tests, not assumed. Expected problem areas to test: running with the screen locked or the page in
the background; audio interruptions and routing; thermal and battery information; hardware-accelerated inference; deep screen-reader
integration.

## 4. Speech and the Google services

- **Device voice first.** Basic alerts use the phone's own text-to-speech so they work offline. Quality, interruption and
  compatibility are tested on a physical Android phone and iPhone.
- **Pre-recorded audio is not the main design.** Dynamic messages and accessibility needs rule it out as the primary path.
- **One secured proxy for all five Google services** (Text-to-Speech, Speech-to-Text, Cloud Vision Describe, Cloud Vision Read, Places
  and Routes). The browser never holds the Google key. The proxy needs: server-side credentials; authentication or access
  controls so it is not an open relay; request validation (type, size, length, allowed fields only); rate limits and quotas per
  client; monitoring and alerts; no storage of audio or photos beyond the request; no camera frames ever.
- **Describe and Read are optional.** One photo is sent only after an explicit tap or command, the user is told it goes to an
  external cloud service, nothing is uploaded automatically, nothing is kept. The main obstacle awareness does not depend on them.
- Until the proxy exists the restricted key stays where it is (`CLAUDE.md` rule), and this is listed as an open risk.

## 5. Distance, speed and proximity

- Today's estimates (box width against a typical real width, and a floor-geometry experiment) are **unvalidated**.
- **Done first:** remove numbers, steps and similar proximity words from speech that comes from the picture. Keep the estimates in the
  log, marked unvalidated. Spoken alerts use side (left, ahead, right) and walking-corridor information only. Map and GPS distances
  for route directions are a different source and are unchanged.
- **Open:** the vehicle alert decisions still use estimated distance and closing speed internally. Changing that is a decision for
  the tracker and distance work, because it would change when alerts fire. It is listed under risks.
- Validation: see `BENCHMARK_METHOD.md`, part C. Time-to-contact (how fast a box grows) is investigated as a signal that does not
  need absolute distance, and is not used for alerts until evaluated.

## 6. Phases (approved order)

| # | Work | Done when |
|---|------|-----------|
| 1 | Finish rod5; run the pre-agreed G1 evaluation | Report in `IMPLEMENTATION_REPORT.md`, reviewed by a person |
| 2 | Benchmark the model on the target phones | Method in `BENCHMARK_METHOD.md` followed; per-device JSON stored |
| 3 | Structured assessments, decisions and reason codes, with the developer dashboard | Pure functions with tests; all 366 older tests still pass; suppressed decisions logged |
| 4 | Real Pause / Resume and push-to-talk only (no always-listening microphone) | Camera kept on pause, speech stopped, buttons work with no voice recognition; tests |
| 5 | Tracker evaluation: current tracker against ByteTrack, and time-to-contact | Ground truth verified first; ByteTrack adopted only on demonstrated gain |
| 6 | Validate distance and proximity estimates | Tape-measured data set and error report; spoken proximity stays off until accepted |
| 7 | Secure the Google architecture; device-voice fallback behaviour | Proxy built to the requirements in section 4; key removed from the page |
| 8 | Physical Android and iPhone testing | Checklist in `BENCHMARK_METHOD.md`, part D, filled in on real devices; no claim from emulation |
| 9 | Document browser limits; native migration plan | Written from the evidence of phases 2 and 8 |

**Already approved and done outside the order:** removal of spoken distances (section 5), because it concerns what the user hears.

**On hold:** the extra pole and signboard data and any second training run, until failure analysis shows what the model misses and
where. `step` stays log-only.

Every phase adds tests for new behaviour, keeps the existing 366 passing, avoids unrelated refactoring, and ends with a report of
what works, what does not, test results and measurements.

## 7. Risks that still need a decision

1. **Vehicle alerts depend on estimated distance and speed.** Removing the spoken numbers does not change when they fire. Options:
   keep as is until phases 5 and 6, or add a conservative rule now. Needs a decision, and a test proving any change does not
   weaken vehicle alerts.
2. **The Google key stays in the page until phase 7.** Choice of proxy host and who operates it (cost, monitoring, abuse handling).
3. **Bristol set is pre-labelled, not ground truth** (see the acceptance criteria). A hand-labelled outside set would need someone
   to label it.
4. **Tracking ground truth** is unverified; it may need our own labelled clips.
5. **Distance validation needs physical measuring sessions** with a tape measure and a helper.
6. **Target devices are not fixed.** One Android phone (a Poco) and one iPhone were discussed; exact models, OS versions, Mac and
   cable availability are unconfirmed. The method is device-independent so devices can be added.
7. **Fast-lane model (`wotr`) has never been scored on independent walking footage.** It runs every frame and carries people and
   vehicles, so this matters more than any slow-lane result.
8. **Runtime upgrades change every result.** onnxruntime-web is pinned at 1.17.3; any upgrade (needed for newer hardware
   acceleration) is its own benchmark, not a side effect.
9. **Non-commercial data** may be used for now only if tagged for removal before any commercial release.

## 8. Decisions log

| Date | Decision | Reason |
|------|----------|--------|
| 1 Dec 2026 | On-device inference; no frame upload | Privacy, offline use, no hosting |
| 1 Dec 2026 | Old Flask prototype not revived | Frame upload is ruled out; kept as history |
| 1 Dec 2026 | Keep the browser app and improve it; investigate native later | Evidence first, no rewrite now |
| 1 Dec 2026 | Push-to-talk only | No always-listening microphone |
| 1 Dec 2026 | Device voice first; one secured proxy for all five Google services | Offline basics, no key in the page |
| 1 Dec 2026 | Pre-recorded audio is not the main speech design | Dynamic messages, accessibility |
| 1 Dec 2026 | Remove spoken distances and step counts; do not replace with "close" | Not validated |
| 1 Dec 2026 | Assessment and decision separated, reason code on every decision | Testable, explainable, reusable natively |
| 1 Dec 2026 | Tracker change only on demonstrated improvement | Avoid heavier code without benefit |
| 1 Dec 2026 | Acceptance criteria committed before rod5 results | No moving the goalposts |
| 1 Dec 2026 | Phone speed is reported, not a gate | Choose best practical model, not the fastest |
| 1 Dec 2026 | Extra pole / signboard training on hold | Analyse failures first |
| 1 Dec 2026 | `step` stays log-only | Needs controlled testing |
