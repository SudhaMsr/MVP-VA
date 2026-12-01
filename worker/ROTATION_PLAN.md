# Google API key rotation plan (NOT STARTED)

Status: 1 Dec 2026. Plan only. No new key has been created and the live key has not been changed except for the earlier restriction to five APIs and the Vision Assist site. No key value appears in this file, in reports, or in Git. Keys are referred to by project and short fingerprint only.

## Facts

- The live key is a literal in `docs/js/config.js`. It has been in public Git history since 24 Oct 2026 (223 revisions touched the file) and is served to every visitor. Treat it as public and permanently burned. Rewriting Git history would not help: forks, clones and caches may already hold it.
- Owner: Google Cloud project `vision-assist-512619`, key "Maps Platform API Key", created 24 Oct 2026. Current restrictions: website `https://sudhamsr.github.io/*` and five APIs (Speech-to-Text, Text-to-Speech, Vision, Places API (New), Routes API). The website restriction is a header check, not authentication.
- Full-history scan of `SudhaMsr/MVP-VA` (all 223 revisions): one Google key, the live one, only in `docs/js/config.js`. No service-account files, private keys or tokens.
- Other exposures found earlier in older public repositories (hash ids only):
  - `SudhaMsr/vision-assist` and `SudhaMsr/google`: an older Google API key (id 22f2a95e), not the live key. Owner project not yet located.
  - `SudhaMsr/google`: service-account key files for three projects (`cryptic-yen-420810`, `alien-topic-412616`, `visual-api-testing`). One key (`text-speech-demo@cryptic-yen-420810`, id prefix b51acb) was still Active when checked. I have not confirmed which Google account owns the other two projects.
  - `SudhaMsr/google` was cloned shallow; a full-history scan was started and its result will be added.

## Order of work (do not reorder: disabling the old key first would break the live app)

| # | Step | Who | Approval needed |
|---|---|---|---|
| 0 | Delete the three leaked service-account keys and review their projects (independent of the app, no app impact) | you or me in the console | yes, before I delete anything |
| 1 | Create the replacement key in `vision-assist-512619`, name it `vision-assist-proxy-server`, API restrictions only: the same five APIs. No website restriction (server calls have no Referer). Application restriction is "None" because Cloudflare egress addresses are not fixed; the Worker caps are the control. Do not enable any new API. | me in the console, key string copied straight to the secret prompt, never to chat | yes |
| 2 | Store it only as the Worker secret `GOOGLE_API_KEY` (`wrangler secret put`, typed by you). Nothing in Git, `wrangler.toml`, logs or reports. | you | yes (deployment) |
| 3 | Test the proxy: every route, largest Vision image, TTS/STT latency, Places SKU and STT billing assumptions, the `X-Goog-Api-Key` header on all five APIs, the failure and fallback paths. Check Google's usage page shows exactly the expected calls. | me, with your account | yes (deployment) |
| 4 | Client change: add `proxy.js`, remove `GOOGLE_KEY` from `config.js`, update tests, `CLAUDE.md`, README, HANDOFF. PR, your review, merge, version stamp, publish. Confirm the live served `config.js` no longer holds a key (the same hash check I used before). | me | yes (merge) |
| 5 | Wait for the new site version to propagate and old tabs to refresh (service worker cache: bump the stamp, check a hard reload). Then disable the old key in the console (set its API restrictions to none of the five, or delete it). Disable first for a day if you prefer a reversible step, then delete. | me or you | yes |
| 6 | Check the other old public repositories for further credentials (see below) and write the redacted result. | me | no (read-only) |

Rollback for steps 1 to 4: leave the old key restricted and live until step 5. If the proxy misbehaves, revert the client PR and the app goes back to the current behaviour.
No-Google fallback at any step: setting `GOOGLE_KEY` to an empty string gives phone voices, Chrome speech recognition and OpenStreetMap navigation.

## Old repositories (step 6) and what I propose

- Revoke, do not just delete files. A key that was ever public must be disabled in Google Cloud. Deleting the file or repository does not remove copies.
- Service-account keys in `SudhaMsr/google`: delete the keys in each project's IAM > Service accounts > Keys (and delete the service accounts if unused). Then either make the repository private or delete it after confirming nothing needs it.
- Old API key 22f2a95e: locate its project (search the three projects above and any others on the account), then delete or restrict it.
- GitHub secret scanning and push protection can be switched on for the repositories (free for public repositories). I will not change repository settings without approval.
- Not mine to fix but on your list: the Kaggle API token that was exposed earlier should be expired from Kaggle account settings and a new one created only when needed.

## Rules I will follow

- No key, token or secret is typed into chat, files, commits, screenshots or reports. The new key goes from the console straight to the Worker secret prompt, which you run.
- I will never ask for, see or store your Cloudflare or Google passwords or 2-step codes.
- No new billable API is enabled and no quota is raised.
- `CLAUDE.md` currently says the key "is intentionally public ... do not move or rotate it". That rule is out of date; it is updated in the client change (step 4) to say the key lives only in the Worker.
