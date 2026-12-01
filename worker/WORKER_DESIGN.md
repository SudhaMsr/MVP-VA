# Google proxy on Cloudflare Workers Free: design (NOT DEPLOYED)

Status: 1 Dec 2026. Code, tests and this design are prepared. Nothing is deployed, no account exists yet, no DNS is touched, no billing method is connected, and no secret exists in any file.

## 1. Why a proxy

The Google key is public in `docs/js/config.js` (and in 223 commits of public history). Restricting it to our website and to five APIs helps, but anyone can read it and replay requests with a faked Referer. A proxy keeps the key out of the page, builds every Google request itself from a few checked fields, and enforces our own hard caps, which we need because Google will not let us lower any of the five APIs' quotas for this project (see `GOOGLE_QUOTAS.md`).

If the proxy cannot be run safely, the fallback is the existing no-Google mode (empty `GOOGLE_KEY`): phone voices, Chrome speech recognition, OpenStreetMap navigation, "Describe" and "Read" unavailable. Core on-device detection and basic speech do not depend on Google.

## 2. Cost and free-plan limits (checked in Cloudflare's current documentation, 1 Dec 2026)

| Item | Workers Free | Our expected use |
|---|---|---|
| Worker requests | 100,000/day, then requests fail until 00:00 UTC (no charge) | well under 1,000/day at our caps |
| CPU per request | 10 ms | validation and one JSON parse: measure with the largest Vision image before deploy |
| Durable Object (SQLite only on Free) | 100,000 requests/day, 5 M rows read/day, 100,000 rows written/day, 13,000 GB-s/day; past a limit operations fail, no charge | about 6 rows written per proxied call: under 3,000 rows/day at our caps |
| Workers Logs | 200,000 events/day, 3-day retention | a few hundred |
| Card or billing method | not required for Workers Free | none connected |
| Domain | `*.workers.dev` HTTPS URL, no DNS change | yes |

Expected cost: £0. When a free limit is passed Cloudflare refuses further operations on the Free plan rather than charging. Do not upgrade to Workers Paid or add a card without approval.

## 3. Routes

All routes are `POST` JSON unless stated. Errors are `{ "error": { "code", "message" } }` with stable codes.

| Route | Purpose | Google call (built server-side) | Charge unit |
|---|---|---|---|
| `/v1/session` | get a 15-minute token | none | session |
| `/v1/tts` | speech | `texttospeech.googleapis.com/v1/text:synthesize`, fixed MP3, voice from an allowlist of five en-GB Neural2 voices, 1 to 400 characters | characters |
| `/v1/stt` | speech recognition | `speech.googleapis.com/v1/speech:recognize`, en-GB, model `latest_short`, up to 100 phrase hints | 15 s per request |
| `/v1/vision` | `kind: read` (text) or `look` (objects, labels, logos, text) | `vision.googleapis.com/v1/images:annotate`, features fixed by `kind`, JPEG only | feature units (1 or 4) |
| `/v1/places/text` | place search (`profile: geocode` or `nearby`) | `places.googleapis.com/v1/places:searchText`, fixed field mask | requests |
| `/v1/places/nearby` | what is around (`profile: nearby` or `reverse`) | `places:searchNearby`, fixed field mask | requests |
| `/v1/route` | walking route | `routes.googleapis.com/directions/v2:computeRoutes`, `WALK`, fixed mask | requests |
| `GET /v1/health` | liveness | none | none |
| `GET /v1/usage` | today's and this month's global counters | none; bearer `ADMIN_TOKEN`, no CORS headers, use curl | none |

A caller can never choose the Google endpoint, field mask, voice, language, audio settings or Vision features. Responses are reduced to the fields the app uses. Google's error text is never passed on.

## 4. Secrets and variables

Set one at a time with `wrangler secret put` after you approve deployment. They are never in `wrangler.toml`, the repository, logs or this report.

- `GOOGLE_API_KEY`: the replacement key (see `ROTATION_PLAN.md`)
- `TOKEN_SECRET`: random 32+ bytes, signs session tokens
- `ADMIN_TOKEN`: random, protects `/v1/usage`
- `IP_SALT`: random, so stored counters hold a salted hash and never a raw address
- optional `TURNSTILE_SECRET`: turns on a Cloudflare Turnstile check at `/v1/session`

Plain variables: `ALLOWED_ORIGINS` (`https://sudhamsr.github.io`), optional `LIMITS` (JSON, can only change existing numbers; invalid values are ignored, so a typo cannot remove a cap), `DISABLED_OPS`, `KILL`. If a secret is missing the Worker refuses to run.

The key is sent to Google in the `X-Goog-Api-Key` header, never in a URL, so it cannot appear in logs or referrers. Verify with the real replacement key during the pre-deploy test that all five APIs accept the header.

## 5. Access control: what it does and does not do

Layers, in order:

1. Origin allowlist. Browsers send `Origin` on cross-origin calls, so other websites cannot use the proxy from a browser and CORS headers are only returned to our site. This is not authentication: anything that is not a browser (curl, a script) can set any `Origin` header.
2. Short-lived signed session token (15 minutes, HMAC). The page gets one from `/v1/session` and sends it as a bearer token. This is not strong authentication either, because `/v1/session` is open to anyone who can fake the Origin.
3. Optional Turnstile at `/v1/session`. Off by default. Turnstile is free, but its managed mode can show a challenge that a blind user cannot complete, so it should only be switched on if abuse actually appears, and tested with a screen reader first.
4. Per-IP limits (minute, hour, day) on a salted address hash.
5. Global daily and monthly caps per operation. These are the real protection.
6. Kill switches (`KILL`, `DISABLED_OPS`) that take effect on the next request after a config change.

How an unauthorised person can call the proxy: open the public site, read the JS, find the Worker URL, then run `curl` with `Origin: https://sudhamsr.github.io`, get a token from `/v1/session` and call any route. Nothing in a public, no-login web app can prevent that: whatever the page can do, a script can do.

How the risk is limited instead:

- They can only reach the six fixed operations with validated, size-limited input. No arbitrary Google calls, no expensive voices, no extra Vision features.
- One address gets 10 tokens an hour and small per-minute and per-day caps (for example 40 Places calls and 5,000 TTS characters a day).
- Many addresses together are stopped by the global caps, set below half of Google's free allowance (`GOOGLE_QUOTAS.md` section 5). Worst case, an attacker uses up the day's or month's allowance. They cannot make Google charge, because the Worker refuses calls past the cap.
- What they can do is deny service: use up the day's caps so real users fall back to device voice, Chrome speech recognition and OpenStreetMap navigation. That is why the app must keep working without the proxy.
- They can also use up the 100,000 Worker requests a day. The Worker then stops (no charge); the app falls back the same way.
- Kill switch and the replacement key can be changed in minutes if abuse is seen.

## 6. Cloudflare rate limits are not a hard cap

The Rate Limiting binding counts per Cloudflare location and is eventually consistent, so it cannot guarantee a global cap. This design does not rely on it. Every cap is a counter in one Durable Object (a single, globally unique instance that handles one request at a time), so checks and increments are exact and cannot be passed by spreading requests across locations. Trade-offs:

- One extra network hop for every call (the object lives in one place). Expect tens of milliseconds, possibly more than 100 ms for users far from it. The existing TTS client timeout is 3 s, so this is acceptable, but measure it.
- If the Durable Object is unavailable or its free limits are passed, the Worker fails closed (503 `limits_unavailable`) and the app uses its fallbacks. It never calls Google without a successful count.
- Counts are charged before Google is called and are not refunded when Google fails, so the cap errs on the side of fewer calls.
- Caps are estimates of Google's billing units. Assumptions to confirm before deploy: Speech-to-Text v1 billing in 15 s blocks (so 15 s is charged per request and clips over 15 s are refused); Vision billing per feature; which Places SKU each field mask bills as (a wider mask can move a call into a costlier SKU; masks here are fixed); TTS billing per character.
- Google's own dashboards remain the source of truth. The £2 budget alert is the second safety net, not a cap, and can lag by hours.

## 7. Input validation and size limits

- Body size: `tts` 2 KB, `stt` 200 KB, `vision` 1.4 MB, `places` and `route` 1 KB; checked from `Content-Length` and again on the text read. Over the limit: 413 `payload_too_large`.
- Text: 1 to 400 characters, control characters stripped. Rate 0.6 to 1.5.
- Audio: base64, WEBM_OPUS, OGG_OPUS or LINEAR16, five sample rates, one or two channels, up to 15 s (PCM length computed; compressed audio up to 120 KB).
- Image: base64 starting with the JPEG signature, up to about 1 MB.
- Coordinates: numbers in range; nearby radius 10 to 500 m (reverse 60 m); results at most 5 or 10; walking routes at most 30 km.
- Privacy: logs hold the operation, charge and Google status only. No text, audio, image, location, token or address is logged.

## 8. Daily and monthly counters and monitoring

- Counters per operation: per-IP minute, hour, day; global day and month (UTC windows). Old windows are deleted hourly.
- `GET /v1/usage` (curl with the admin token) shows used versus limit for the current day and month.
- Cloudflare dashboard shows Worker and Durable Object usage against the free limits; Workers Logs (3 days) shows request outcomes.
- Google Cloud usage dashboard and the £2 budget alert (50%, 80%, 100%) cover the Google side.
- Proposed routine: check `/v1/usage` and the Google usage page weekly during the first month. A scheduled alert from the Worker is not part of this design (no free email path); say if you want one.

## 9. Failure handling and offline fallback

| Situation | Worker response | App behaviour (client change still to do) |
|---|---|---|
| Offline or Worker unreachable | none | phone voice for speech, Chrome speech recognition, OSM navigation; "Describe is unavailable" |
| 401 `unauthorized` | token expired | fetch a new token once and retry once |
| 429 `rate_limited` / `cap_reached` | `Retry-After` set | use the fallback for that operation until the retry time; never loop |
| 503 `limits_unavailable`, `op_disabled`, `misconfigured` | fail closed | fallback, no retry storm |
| 502/504 Google error or timeout | mapped, no Google text | fallback for that call |

Urgent hazard warnings must never wait for the network: they keep using the on-device voice, as they do today (`cloudtts.js` comment). Photos for Describe/Read are sent only when the user asks; the client should say so the first time.

## 10. Client changes (not made in this branch)

A small `proxy.js` client that fetches and refreshes the token, calls the routes, and exposes the same shapes `cloudtts.js`, `cloudstt.js`, `cloudvision.js`, `nav.js`, `nearby.js` and `places.js` use today. `GOOGLE_KEY` is then removed from `config.js`. This changes the live app and needs your approval, so it is not implemented here. `places.js` already avoids the Geocoding API (it needs a key without referrer restrictions), so no sixth Google API is needed.

## 11. Deployment checklist (all need your explicit approval)

1. You create the Cloudflare account (free, no card) and the `workers.dev` subdomain. I never see the account credentials; I will ask you to run `wrangler login` yourself, or to create a scoped API token, set it as an environment variable in the session, and revoke it afterwards.
2. Create the replacement Google key (`ROTATION_PLAN.md`).
3. Deploy, set the four secrets (you type or paste them; they are not shown in chat or files).
4. Test every route with the real key and the largest Vision image; measure CPU time and latency.
5. Check Google's usage page for exactly the expected calls.
6. Only then switch the client to the proxy, publish, and rotate the old key.

## 12. Known limits

- Anyone can fake the Origin, so the caps (not the origin check) protect the money.
- A single Durable Object is a single point of failure and adds latency.
- A determined attacker can exhaust daily caps and degrade cloud features for the day.
- Per-IP limits can unfairly share a mobile carrier's address. Limits are generous for one walker and tight for a script.
- If any of the assumptions in section 6 turns out wrong, the cap numbers must be lowered before deploy.
