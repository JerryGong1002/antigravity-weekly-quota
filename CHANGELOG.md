# Changelog

## 0.3.7 — 2026-12-01

- Show Ready for a full quota window when the service omits its reset time. Keep displaying any reported countdown.

## 0.3.6 — 2026-11-14

- Switched the Cloud Code API endpoint to `https://daily-cloudcode-pa.googleapis.com/v1internal` to match active Antigravity IDE, Hub, and language server traffic after post-reset quota divergence on `cloudcode-pa.googleapis.com`.
- Added automatic post-reset refresh scheduling, window-focus refresh when stale or past reset, fresh-on-click details refresh, and 30-second countdown updates without extra network calls.
- Improved OAuth token selection and recovery: prefer newer/matching credentials, store only a `refresh_token_hash` alongside the cached access token to detect account switches, and retry once on HTTP 401.
- Added `%USERPROFILE%\.gemini\bin\agy.exe` as a fallback lookup path for Antigravity IDE installations.

## 0.3.5 — 2026-10-23

- Added a separate Argon weekly meter to the status bar, hover table, and details list.
- Updated the Hub request identity to 2.25.0; verified remote retrieval of the Argon weekly bucket without a local application dependency.
- Keep Argon separate from shared Gemini quotas and model fallback; omit absent, disabled, or malformed Argon buckets.
- Retain weekly-only display for Argon and the existing Gemini/Claude weekly and five-hour layout.

## 0.3.4 — 2026-10-23

- Restored Gemini weekly and 5h summary buckets using the verified Hub request identity instead of the legacy CLI identity.
- Confirmed the response difference with the same token, project, and body in CLI/Hub/CLI order; both production and daily hosts return Gemini buckets with the Hub identity.
- Retained model-quota fallback for incomplete summary responses.
- Documented IDE-only operation with a saved agy sign-in, quota interpretation, authentication requirements, and troubleshooting.
- Updated extension metadata and the packaging manifest to 0.3.4. All 10 regression tests pass; live retrieval returns both shared pools' weekly and five-hour buckets.

## 0.3.3 — 2026-10-23

- Added Gemini model-quota fallback when the summary endpoint omits Gemini, with separate window labeling and per-model details.
- Preserve Claude quota when fallback fails; show missing Gemini data as unknown.
- Recognize the `5h` window even without a display name.
- Verified live production model quota and all 10 regression tests.

## 0.3.2 — 2026-10-16

- Fixed missing Gemini weekly and five-hour quota by switching from the daily Cloud Code endpoint to the production endpoint.
- Verified Gemini and Claude quota retrieval; all 7 tests pass.
