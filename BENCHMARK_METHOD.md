# Device benchmark and test method

Written 1 Dec 2026. The method is **device-independent**: adding a phone means adding a row to the device record and following the
same steps, never changing the method. Results come only from **physical devices**. Emulators and desktop "mobile mode" are not
used and are never cited as evidence of phone behaviour. iPhone compatibility is not claimed from anything but a real iPhone.

Exact phone models and OS versions are **not yet confirmed** (a Poco Android phone and an iPhone were discussed). They are recorded
per run from the phone itself; nothing here assumes a model.

Part A defines what is recorded, B the model and sustained-session benchmark, C the distance and proximity validation, D the physical
Android and iPhone test checklist. A `?bench` mode in the app (to be built in phase 2) produces the JSON for A and B; it must not
change normal behaviour when the parameter is absent.

## A. The device record (one per phone, kept with every result)

| Field | How it is obtained |
|-------|--------------------|
| Make, model, marketing name, model number | Phone "About" screen (typed in by the tester) |
| OS and version | Phone "About" screen |
| Browser and version | Browser "About" page; the user-agent string is also logged automatically |
| Chip, RAM, screen size | Phone "About" screen or manufacturer page (source noted) |
| Battery health | Phone setting where it exists, else "not available" |
| App version | The stamp shown by the app, and the git commit |
| Model files | File name and SHA-256 of every `.onnx` used |
| Runtime | onnxruntime-web version, execution provider (`wasm`, other), thread count, `crossOriginIsolated` yes or no, SIMD yes or no |
| Conditions | Room temperature, screen brightness (fixed at 50%), power-saving mode (off), airplane mode on or off, case on or off, headphones on or off |

## B. Model and sustained-session benchmark

### B1. Preparation (every run)

1. Phone unplugged, charge at least 80%, power-saving off, brightness 50%, notifications off, other apps closed, browser tabs closed.
2. Phone idle and cool: rested 10 minutes at room temperature before the run, and a note if it was recently charged or used.
3. Same room, same fixed scene or same video file, same position of the phone (propped, camera facing the scene) for every run.
4. Each configuration is run **three times**, in a randomised order recorded in the result file. Report the median of three and show
   the spread. If runs disagree by more than 10%, say so and add runs rather than choosing one.

### B2. Input

- **Fixed clip mode:** a recorded 90-second walking clip (same file everywhere) played into the detector in place of the camera. This
  makes runs comparable between phones and models and is used for model timing and for the decision logs.
- **Live camera mode:** the real camera pointed at the same fixed scene. This is used for the sustained session, because the camera
  pipeline itself costs time, memory and heat.

### B3. Single-inference benchmark (kept apart from the sustained result)

For each model and lane, in fixed clip mode:

- **Load time:** page opened to model ready, cold (cache cleared) and warm (cached model), measured with `performance.now()` from
  the start of the load call to the first completed inference.
- **First inference** (includes warm-up cost) reported separately.
- **Steady inference time:** after 20 warm-up runs, 200 timed runs of that model alone, with nothing else running: median, 95th
  percentile, maximum, standard deviation.
- Input and output shapes, and the number of classes, recorded.

### B4. Sustained-session benchmark (live camera, 30 minutes)

Everything the app really runs together (the lanes as configured, tracker, decision logic, speech with test phrases at a fixed rate,
screen on). Logged every 10 seconds:

- Main-lane frames per second and per-lane inference time (median and 95th percentile for that window).
- Dropped or skipped frames.
- JS heap size where the browser exposes it (not on every browser; "not available" is written when it is not).
- Battery level (Battery API where it exists; otherwise read by hand at the start, every 10 minutes and the end).
- Any warning the app itself raises (slow-phone mode switching on, detection pausing).

Reported: first 5 minutes against last 5 minutes of **frames per second and inference time**. A fall over the session is the
indirect measure of heat throttling, because browsers give no temperature.

### B5. Measurements the browser cannot give, and what we do instead

| Quantity | Android | iPhone |
|----------|---------|--------|
| Memory of the browser process | `adb shell dumpsys meminfo` at 0, 15, 30 min (needs a cable and a computer) | Safari Web Inspector or Instruments (needs a Mac and cable); otherwise **"not measured"** |
| Battery drop | Battery API plus `adb shell dumpsys battery` | Settings battery reading by hand at start and end; 1% resolution means a 30-minute run gives only a coarse figure, and that is stated |
| Temperature | `adb shell dumpsys thermalservice` where it reports; otherwise a handheld thermometer on the back of the phone at 0, 15 and 30 minutes, labelled as an approximate surface reading | No programmatic reading on the web; Instruments thermal state with a Mac; otherwise the same handheld reading, labelled approximate |

Anything that cannot be measured is written as "not measured" with the reason. It is never estimated.

### B6. End-to-end latency

From a frame being captured, to its detection, to the decision, to the speech starting. Timestamps are taken inside the app at each
step. The point at which sound leaves the speaker is not visible to the page, so a second device recording the speaker, or a
screen recording with sound, is used on a small sample to check the gap, and the result is stated with that caveat.

### B7. Configurations

Each candidate is run for each of the following, on each phone, and every cell is reported (no cell is hidden):

- Models: rod2 (current); rod5; rod5 reduced-precision version if one is produced and has passed the acceptance criteria's
  detection checks on the same data.
- Lanes: fast only; fast + slow; fast + slow + COCO (as the app runs now).
- Execution: WASM single thread; WASM multi-thread where the page is isolated; any hardware-accelerated option the phone offers
  (each tested as its own configuration, and each rejected if it changes detections beyond the acceptance tolerances).

**Detection quality is part of the same table.** For every model variant, the per-class precision, recall and AP50 from the
acceptance-criteria evaluation (same weights, same data) sit next to the timing, memory, battery and heat figures. A faster variant
is not preferred if it loses detection quality that matters. If a phone cannot run the full model adequately, the proposed fallback
(for example fewer lanes or a slower slow-lane interval) is reported with its measured cost, and the app must **say so out loud and
in the log** when it switches. It never reduces quality silently.

### B8. Storage of results

One JSON file per run: device record, configuration, raw per-window rows, summary. Stored as `bench/<device-id>/<date>-<config>.json`
(folder to be created in phase 2). A script that aggregates them into the comparison table is part of phase 2. Raw files are kept
so anyone can recompute the summary.

## C. Distance and proximity validation

Goal: find out whether any estimate of how far something is can be trusted enough to affect what is said.

1. **Controlled scene.** A flat, open, well-lit area with a tape measure or laser measure. Marks at **2, 3, 4, 6, 8, 10 and 15 m**
   from the phone position, plus a few off-axis positions (left and right of centre).
2. **Subjects (categories).** Person standing; parked car; bicycle; bin; bollard or pole; construction barrier. More added later.
   Each subject is photographed at each mark, three repeats with small repositioning, and different people and cars where possible.
3. **Phone.** Held at chest height, portrait, as a walker would, one run per phone model. Phone height and tilt are recorded.
4. **Methods compared.** (a) The current width-based estimate; (b) the floor-geometry estimate; (c) time-to-contact from box growth
   for moving cases (no distance); (d) a monocular depth model if one is evaluated. Each is a separate column.
5. **Ground truth.** The tape distance from the phone to the nearest point of the subject, recorded with the file name before any
   estimate is computed.
6. **Report.** For every sample: true distance, estimated distance, absolute error. Then error by distance range and by object
   category, median and spread, plus the failures (no estimate, wild estimate). No averages that hide bad ranges.
7. **Acceptance.** Nothing is decided now. The accepted error for any spoken proximity wording is set by amendment **before** the
   data are analysed, and is justified by what a walker needs (not by what the data happen to allow). Until then spoken proximity
   stays off.
8. **Dynamic cases** (approaching and receding): a walking helper or a pushed trolley at marked speeds, filmed from a fixed phone,
   used for the tracker and time-to-contact evaluation. Supervised; no one walks towards a moving vehicle.

## D. Physical device test checklist (Android and iPhone, each on real hardware)

For each phone record pass, fail or partial, and a short note, with the date, the app version and the device record from part A.

| Area | What to check |
|------|----------------|
| Camera | Permission prompt wording; rear camera chosen; portrait and landscape; preview and detection start; camera released on Stop; recovery after the camera is taken by another app, after a call, after the screen locks and unlocks |
| Continuous operation | Detection keeps running with the screen on for 30 minutes; what happens when the screen locks or the page goes to the background (expected: stops; check the spoken message and the resume behaviour) |
| Audio | Device voice available and chosen; clarity; speed control; alerts never overlap; urgent alert interrupts a routine one; repeat works; behaviour with headphones, Bluetooth, and when they connect or disconnect mid-session; silent switch or volume at zero; behaviour while a call or media is playing |
| Push-to-talk | Microphone is **off** until the control is pressed; the indicator goes off when released; Pause, Resume, Repeat, Stop by voice; the same four work with buttons and with a screen reader; nothing listens between presses |
| Pause and Resume | Pause keeps the camera ready and silences alerts; Resume restarts quickly; Stop releases the camera; state is announced |
| Network | Offline with the app installed: detection and device-voice alerts work; cloud features say plainly that they are unavailable; behaviour when the signal drops and returns mid-session |
| Interruption and recovery | Incoming call, notification, app switch, low-battery warning, orientation change; what is said; whether it recovers by itself |
| Accessibility | TalkBack (Android) and VoiceOver (iPhone) with all controls; large controls; nothing relies on small text |
| Heat, battery, memory | From part B on the same phone |
| Limitations | Every failure and workaround written down plainly, including things that cannot be fixed in a browser |

A feature is not marked complete on a phone until it has been seen working on that phone.
