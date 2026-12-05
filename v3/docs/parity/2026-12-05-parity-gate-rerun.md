# v3 parity gate re-run, 3b0f769: NOT GREEN (1 cut-over blocker)

This re-run checks the fixes for P1–P28 from [the 2026-12-04 run](2026-12-04-parity-gate.md).

How it was run:
- **Live:** `scripts/parity-probe.mjs` compared v2 on :4747 with v3 `bin/dev.mjs --beside` in observe mode on :5747. v3 had win only, with the imported stale StudioMCP path, plus `bin/demo.mjs` (full mode, fakes).
- **Import:** `import-v2 --apply --to <temp> --secrets memory` ran from the live v2 folder, twice. v2's files were unchanged, and the temp copy was deleted afterwards.
- **Code:** everything else was read in the code. The 11 targeted test files passed, 92/92.
- **Not done:** v3 was never run against agent or igloo, and neither gateway was restarted.

## Results

| Item | Result | Evidence |
|---|---|---|
| P1 Studio updates | PASS (live) | Decision `MACHINES_FOLLOW_STUDIO_UPDATES`: ran version-7f4fdf…, 41 tools |
| P2 observe never launches, closes or deletes | PASS | `features/launch/observe.js` proxy; the sweeps don't start; `*.v3.rbxl` names |
| P3 import applies | PASS (live) | 18 settings, 3 machines, 4 secrets (2 waiting for the app), 1 account; a second apply is a no-op |
| P4 data migration | PASS (live) | 15 Rojo projects, 200 requests, 5,860 ledger entries |
| P5 unseal | PASS (code only) | `import/unseal.js`; see N1 |
| P6–P13 | PASS | notification, standards file, token seeding, sign-in seed, prompt (the user B), report line, comment, `GATEWAY_RELEASE` ports |
| P14 doorway, P15 watchdog | PASS | `app/doorway.js`, `app/doorwayWatchdog.js` |
| P16 native app | PASS (code) | `app/shell.js`; v2's appId and productName |
| P17 v2 hello | PASS | `deviceLink.js:609-640` |
| P18 three tools | PASS (live) | 70 = 70 tools, identical schemas |
| P19 focus guard and capture | PASS | `app/macAccess.js` |
| P20, P28 agent text | PASS (live) | instructions identical with the user's 3 machines; validation texts restored |
| P21, P27 | accepted / PASS | shadow week dropped |
| P22–P26 | PASS | `copies.js:281-284`, stopping flag, texts |

## New

- **N4: BLOCKER.** v3's app can't take 4747/4750 from v2's doorway.
  - `app/doorwayControl.js:164-171` `stop()` reads only v3's own `doorway.json`. v2's doorway survives v2's app quitting, and its token is in v2's data folder.
  - With no doorway, the gateway's bind to 4747 then fails.
  - Fix: fall back to v2's doorway token (or have `cutover.mjs` stop v2's doorway), and check the reverse case for rollback.
- **N1, minor.** The PowerShell DPAPI unseal (`import/unseal.js:57-76`) matches the browser-infostealer pattern, so antivirus will likely block it. Plan to re-enter the 2 Open Cloud keys.
- **N2, minor.** v2 test copies still open at cut-over are invisible to v3: never swept, not counted in the cap, refused by close_studio. Require zero of them before cutting over.
- **N3, minor.** "(open_without_mcp: )" when the message is empty. Request cards read their media from v2's `snapshots/`, so keep v2's folder.
- **N5, note.** In full mode, v3 installs its plugin by itself on every machine, Second PC included (the user's Q14 b). Tell a second user.

## Addendum: N4 re-check at 9ece77d (main 6d59106): GATE GREEN

- **N4: PASS.**
  - `app/doorwayControl.js` `stop()` tries v3's own token first, then v2's (`main.js` passes `%APPDATA%/roblox-agent-gateway/doorway/doorway.json`). A token the running doorway doesn't hold changes nothing.
  - Control requests go through `oneShotFetch` (no keep-alive), and "started" means the new version answers.
  - v2's `/stop` protocol matches: `POST /__doorway/stop`, `x-doorway-token`, `{ok:true}`.
  - `scripts/parity-doorway-takeover.mjs` ran v2's real `lib/doorway.mjs` and v3's control as separate processes on 46747/46750. All 8 checks passed:
    - Without v2's token, nothing moved.
    - The takeover took 242 ms. v2 exited 0, and the routes are identical.
    - Rollback: v3's stop freed the port, and v2's doorway started again.
  - The live 4747/4750 (pid 16744) were untouched.
- **N2: documented, not enforced.** `CUTOVER.md:40` requires no test copies open, but `scripts/cutover.mjs` doesn't check it. Suggested: refuse when v2's `/api/status` lists test copies.
- **N1: PASS (doc).** `CUTOVER.md:68` names the fallback: the keys stay "waiting", with what to re-enter in Settings › Uploads.
- **N3: PASS** (6d59106). **N5: PASS** (`CUTOVER.md:43`).
