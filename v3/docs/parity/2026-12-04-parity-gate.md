# v3 parity gate: 2026-12-04 (result: FAIL)

This checks v3 against REBUILD-PLAN §6.2 and the live v2 gateway at `8397d61`.

How it was run:
- **Live probe.** `v3/scripts/parity-probe.mjs` compared v2 on :4747, using only read-only calls or calls refused before anything ran, with two v3 targets:
  - v3 dev in observe mode on :5747. It had win only, the user's imported rules, a temp data folder, and the StudioMCP path fixed by hand (P1).
  - `bin/demo.mjs` in full mode on fakes.
- **Code read.** v2 (`server.js`, `lib/`, `electron/`, `client/`) was read against `v3/src` for the rest.
- **Not done.** v3 wasn't run against agent or igloo, because of P2. Neither gateway was restarted.

The gaps were sent to the orchestration thread in batches as P1–P28. The details, with file:line references, are in those messages.

## §6.2 checklist

| Item | Result | Open gaps |
|---|---|---|
| Every MCP tool behaves the same (probe) | **FAIL** | P18: `set_emulated_device`, `list_devices` and `machine_screenshot` are missing. P28: small text drift. Everything else matches. |
| Routing: ids, stateless calls, cached tool lists | PASS | none |
| open_place: no double-open, launch gap, cooldown, sign-in refusal, background launch on the Mac | PASS | P24 (minor): the cooldown text doesn't say why |
| Test copies: download, deliver, open, idle/stray/unresponsive sweeps, cleanup | **FAIL** | P2 (blocker): observe mode kills v2's copies. P22: saving unhealthy hub Studios. P23: sweeps run during shutdown |
| Every test copy records its purpose | PASS | none |
| Playtests: queue, autoPick, agent Play, warm-up, ready polling, recording stop | PASS | P25/P26: refusal texts |
| run_playtest with the harness | **FAIL** | P18: the `device` option forwards `set_emulated_device`, which doesn't exist |
| Sign-in detection, refusal, state persisted | PASS (code) | P9: imported states aren't seeded |
| Transfer relay + ssh -R, copy/paste/insert | PASS | none |
| Uploads: types, screening, approval, accounts, history, cancel | **FAIL** | P5: no keychain or shell, so no keys. P6: no approval notification. P7: the screening standards file is lost at cut-over. P8: devices lose their approval right |
| Rojo projects and rojo_connect | **FAIL** at cut-over | P4: `rojo-projects.json` isn't migrated |
| Devices: pairing, updates, Mac permissions, screenshots, focus guard | **FAIL** | P16: no app. P17: v2 clients are refused. P19: no focus guard or capture |
| History, logs, saved images, recordings retention | PASS | none |
| Doorway hold-across-restart | **FAIL** | P14: no doorway |

## The rest of the brief

| Check | Result | Open gaps |
|---|---|---|
| Importer carries the user's live config over unchanged | **FAIL** | The dry-run values are right, apart from the P11 report line. P3: nothing applies them. P4: no data migration. P1: the stale StudioMCP path isn't followed |
| Doorway watchdog | **FAIL** | P15 |
| 15 s launch gap | PASS | none |
| Mac test-copy cap | PASS | the import carries agent=4 |
| playWarmupSeconds | PASS | none |
| Sign-in detection | PASS | none |
| Upload approval and screening | **FAIL** | P5–P8 |
| v3 never launches or closes while v2 is live | **FAIL** | P2 |

## Accepted differences

- Every v3 refusal ends with " (rule: …)" or " (fixed in code: …)".
- The `gateway_restart` "Unknown machine" text.
- `rojo_connect.takeover`, `open_test_copy.purpose`, and the cross-machine Rojo wording.
- `.rbxlx` copies are now recognised.

## Re-running

```
node bin/dev.mjs --machines <win-only machines.json> --data <temp>   # observe, :5747
node scripts/parity-probe.mjs --out probe.json
node bin/demo.mjs --url-file urls.json                                # fakes, full mode
node scripts/parity-probe.mjs --v3 <base from urls.json> --v3-target win:harbor --out probe-demo.json
```

Don't put agent or igloo in the dev machines file until P2 is fixed.
