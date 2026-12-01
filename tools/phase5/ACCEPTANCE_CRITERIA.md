# Acceptance criteria for rod5 (and any later model)

Status: **committed before any rod5 result was read.** Written 1 Dec 2026 (see the git commit time of this file).

What had been seen of the rod5 run before this commit: only the Kaggle training log up to stage 1, epoch 3 of 10 (validation mAP50
0.24 to 0.27 over all 43 classes on the combined validation set, which is not the G1 set). No `gate_g1.json`, no `baseline_rod5.json`,
no per-class number, no confusion matrix.

**Rule for this file:** it is not edited after results are seen. A later change is a new dated entry in "Amendments" at the bottom,
with the reason, and it never applies to a result that was already read. Where a criterion here turns out to be badly chosen, the
honest answer is a new amendment and a re-run, not a quiet edit.

The numbers marked **provisional** are targets chosen by us. They are not established safety thresholds and must never be described
as such.

## 1. What is being decided

Whether rod5 (43 classes) may replace rod2 (30 classes) as the slow lane of the app. Nothing is swapped automatically. The Kaggle
script reports; a person reviews the report; only then does a separate pull request change `docs/js/config.js` and the model file.
Until then rod5 is reachable only with `?slow=rod5`, and its new classes are log-only.

The model compared against is **rod2**, because rod5 would replace rod2's lane. The fast lane (`wotr`, 20 classes) is not changed by
this decision and is not covered by it. (It has never been scored on SANPO; that is a separate piece of work, see
`ARCHITECTURE.md`.)

## 2. G1: old-class retention (pass or fail)

The run is pinned: it executes `tools/phase5/train_rod3.py` from commit `e41cb37aaa15f1c86b3753af18da88501f107300`
(`MAP_COMMIT` in the Kaggle cell), so the rule below cannot drift. This section describes what that script does.

- **Data:** the Phase 2 validation pictures only (932 images; names start with `phase2__`). Neither rod2 nor rod5 trained on them.
- **Scoring:** `tools/phase5/baseline_eval.py`, the same code for both models. AP50 per class, all-point interpolation, greedy
  matching at IoU 0.5, highest score first. Precision and recall at the app's confidence 0.40.
- **Qualifying classes:** classes of rod2 with at least **30 ground-truth boxes** on that set (`MIN_GT = 30`). Classes with fewer are
  reported with their count and are **not judged**. This means a class with few validation boxes has no protection from G1; the
  list of such classes is printed in the report and the gap is stated, not hidden.
- **Measure:** drop = (rod2 AP50 minus rod5 AP50) x 100, in **absolute percentage points**.
- **Limits:** drop at most **2.0** points. For **Person, Car, Truck, Bus, Motorcycle and Bike**: drop at most **1.0** point.
- **Result:** G1 passes only if no qualifying class exceeds its limit. One failing class fails G1.
- **No waivers.** Earlier chat notes mentioned waiving Chair. That is not in the script and is not part of these criteria. Chair
  is judged like any other class if it has 30 or more boxes.
- **Supporting count:** every class row carries the number of ground-truth instances behind it (`val_boxes` in `gate_g1.json`).

## 3. Uncertainty (added to G1, does not change the pass rule)

An AP50 difference on a few dozen boxes is noisy. For every judged class the report also gives a **95% confidence interval of the
drop**, from a paired bootstrap:

- 1,000 resamples, fixed seed 0, rod2 and rod5 scored on the same resampled images.
- The resampling unit is the **image** (if a source or video id can be read from the file name, the source is the unit instead,
  because frames from one source are not independent). Which unit was used is stated in the report.

Each judged class then gets one label, decided by these rules and nothing else:

- **FAIL:** point estimate of the drop is above its limit. (This is the script's rule and is unchanged.)
- **PASS-CONFIDENT:** point estimate within the limit **and** the upper end of the 95% interval within the limit.
- **PASS-UNCERTAIN:** point estimate within the limit, but the upper end of the interval is above the limit.

The interval never turns a FAIL into a pass and never turns a pass into a FAIL. PASS-UNCERTAIN classes are listed by name for an
explicit human decision; they are not silently accepted. A model with any FAIL is not accepted. A model with PASS-UNCERTAIN classes
is reviewed class by class.

Known limit of this set: it was split by picture, and it has not been checked whether near-identical frames of one video fall on both
sides of the Phase 2 train/val split. If they do, rod2-era scores are flattering for both models. The report says so; it is a reason
to read G1 as "no regression on the data we have", not "good in the real world".

## 4. Reported alongside G1 (no pass mark, all required)

For rod2 and rod5 on the same sets:

1. AP50 and **AP50-95** per class (with n).
2. Precision and recall per class at confidence 0.40 (and the precision-recall curve).
3. **Confusion matrix** (predicted class against true class, including a background row and column), matched at IoU 0.5, on the
   Phase 2 validation pictures. New classes are on the axes too.
4. **False positives and missed detections:** counts per class, and up to 10 examples each (file name, class, score, box) for every
   class that is judged, ranked by score for false positives and by box size for misses.
5. **Old-class retention table:** every old class, rod2 against rod5, with n, difference in points and its interval.
6. **New-class table** (the 13 new classes, ids 30 to 42): n, AP50, AP50-95, precision, recall on held-out pictures of the pack
   (`p5/images/test`). `step` is reported even though it has no earlier model.
7. **Real-world sets** (section 5), reported separately from G1.
8. **Phone performance** (section 7), reported separately.

## 5. The two outside sets: what they can and cannot support

Checked on 1 Dec 2026 from the repository notes and tools. Results of rod5 on them are reported; they are not pass marks.

**Bristol Mapillary test set (937 photos).**
- Source: Mapillary street photos, kept out of the training pack (`test_only` in `label_map.json`).
- Labels: **YOLO-World pre-labels** (a separate open-vocabulary detector), corrected by review on a stated **sample** only. They are
  not hand-made ground truth. HANDOFF records that the pre-labels found no kerbs although kerbs are visible, and that some photos
  are unusable.
- It has been used to score rod2, rod3 and rod4b, so earlier decisions have already seen it.
- It has **not** been checked whether any Bristol photo also appears in a training source (Mapillary Vistas shares the same origin).
- Conclusion: **it is not external validation.** It stays supporting evidence for people, vehicles and false alarms only. The
  Bristol clause in the G1 row of `tools/phase5/PLAN.md` is **not applied as a gate** because of this. If a hand-labelled Bristol set
  is built later (PLAN step 3), it can become a gate through a dated amendment made before it is scored.

**SANPO walker-view test subset (584 chest-camera frames).**
- Source: SANPO-Real sessions with human panoptic masks, up to 3 evenly spaced frames per session, CC BY 4.0, never trained on.
  US and Japan footage, no UK.
- What the labels support: boxes for **instance classes** (one box per object, from the instance id in the mask) are real ground
  truth for detection. Boxes for **semantic classes** (kerb, guard rail and similar) are one box per connected patch of mask, a
  derived shape. AP on those is reported and labelled "derived boxes", and is not compared with box-labelled classes. For
  surfaces the pixel metric in `score_seg_sanpo.py` is the honest one.
- Vehicles and traffic lights are scored pooled (SANPO cannot tell the members apart).
- **Tracking ground truth: not available in this subset.** The frames are isolated (3 per session) and the conversion drops the
  instance id. SANPO itself provides temporally consistent instance ids for a subset of sessions, annotated every fifth frame, with
  the frames between inferred by a model. Whether that is good enough for a tracker comparison is **unverified** and is the first
  step of the tracker evaluation (`ARCHITECTURE.md`, phase 5). Until then SANPO is not used for tracking.

## 6. G2: new classes may not speak until they earn it (provisional)

Passing every metric below **does not** by itself allow a class to speak. It only allows it to enter the next stage (a shadow run
and a supervised walking trial, point 6). A person decides each class separately.

For a class to be assessed at all:

1. **Sample.** At least **100 ground-truth instances** in an independent test set, from at least **20 independent sources**
   (different videos, sessions or places), with the split made by **source, not by frame**, so near-identical frames never fall on
   both sides. At least **200 pictures without the class** to measure false alarms. If the data does not reach this, the class is
   reported as "not assessable" and stays log-only. A small sample is never read as a pass.
2. **Metrics.** Precision and recall at the threshold the app would use, each with a 95% interval (bootstrap by source).
   **Provisional targets: precision at least 0.90, recall at least 0.60.** A class "meets" the target on its point estimates and is
   "confidently meets" it if the lower end of each interval also reaches the target. Both are reported.
3. **Environments.** Results are split by environment (at least: lighting such as day, dusk or shade; and place type such as
   pavement, shop front, crossing, building entrance), with n for each. Any environment where a point estimate is more than 0.15
   below the target is flagged. UK footage is reported on its own.
4. **Examples.** At least 20 false positives and 20 misses (all, if fewer) are looked at by a person and sorted into causes.
5. **Wording.** The sentence the app would say is written down and checked against the rules in `CLAUDE.md` (hedged, no distance, no
   claim that anything is safe).
6. **Usefulness in the walking context.** A class that meets 1 to 5 first runs **log-only** (shadow) on supervised walks, counting
   false alerts per minute and missed events, and is then rated by testers for usefulness, timing and confusion. Only after that
   can a person decide to let it speak, at a stated verbosity level. This step has no numeric pass mark yet; it is set in an
   amendment before the first trial.

`step` stays log-only until controlled testing is complete, whatever its metrics are.

## 7. Phone performance: reported, not a gate

Nothing here accepts or rejects a model on its own. The report gives the whole trade-off for each candidate: detection quality
(section 4), model load time, single-inference time, sustained frames per second, memory, battery, heating and the effect on the
other lanes, on each physical target phone, with single-inference figures and sustained-session figures kept apart. The choice is
the model with the best practical result on the target devices, not the fastest. Method: `BENCHMARK_METHOD.md`.

## 8. What happens next

1. The run finishes; `gate_g1.json`, `baseline_rod5.json` and `rod5_416.onnx` appear in the Kaggle output.
2. The extra analysis in sections 3 and 4 is run on the saved weights.
3. Everything is reported, including failures, in `IMPLEMENTATION_REPORT.md`.
4. A person reviews. Only then may a pull request propose using rod5.

## Amendments

(none yet)
