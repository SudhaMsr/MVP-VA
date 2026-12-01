# Implementation report

A running record: completed work, test results, measurements, known issues, remaining work, and the decisions behind them. New
entries go at the top of "Log". Nothing is recorded as done unless it was shown working. Measurements are never estimated; a number
that was not measured is written "not measured".

## Baseline

- Tests: **366 passing** (`npm test`, 1 Dec 2026), plus one Python test (`tests/test_fetch_openimages.py`). This is the floor; any
  change that lowers it is rejected.
- App: browser-only, on-device, three detector lanes (see `ARCHITECTURE.md`, section 2).
- Models in the app: `best320` (fast), `rod2_416` (slow), `coco320`, `hazard320` (off by default), `rod4_416` (`?slow=rod4`, test only).
- rod5 (43 classes): training on Kaggle (started about 13:56 UTC, 1 Dec 2026). Acceptance criteria were committed before any result.
- Phone measurements: none yet. Device models and OS versions not yet confirmed.

## Decisions

See the table at the end of `ARCHITECTURE.md`.

## Log

### 1 Dec 2026: direction approved; criteria and plan committed

- **Done:** technical audit of the repository against the product specification; verification that the earlier Android / FastAPI
  prototype is not in this repository (the 2024 `GOOGLE` and `Vision-Assist` repositories are a Flask and Socket.IO server, not
  Android and not FastAPI; not run); acceptance criteria, architecture, benchmark method and this report written and committed before
  any rod5 result was read.
- **Checked while writing the criteria:** the Bristol test set is pre-labelled by a separate detector with a sampled review, so it is
  not outside validation; the SANPO test subset has isolated frames and no tracking ids, so it cannot be used for the tracker
  comparison without re-extraction.
- **Not done:** no model result, no phone measurement, no tracker or distance result.
- **Known issues:** see `ARCHITECTURE.md`, section 7.

## Remaining work

The nine phases in `ARCHITECTURE.md`, section 6, in that order. Spoken distances are removed first (see the next log entry when done).
