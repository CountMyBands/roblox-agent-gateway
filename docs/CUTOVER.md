# Cut-over: v3 replaces v2

One commit turns this repo from "v2 at the root, v3 in `v3/`" into "v3 is the product". The plan behind it is `docs/REBUILD-PLAN.md` §6.1 and §6.3. Nobody runs it until the user says go.

## The one switch

`GATEWAY_RELEASE` in `src/constants/app.js`: `false` beside v2, `true` from the cut-over. The dev ports stay named constants either way; `besidePort()` (`src/core/beside.js`) picks the dev port while beside a live gateway, else the release port:

| Port or mode | Beside a live gateway | After the cut-over |
|---|---|---|
| Agents, dashboard, doorway | `NETWORK_V3_DEV_PORT` 5747 | the `network.port` rule, **4747** (the gateway behind the doorway on 4748) |
| Relay | `TRANSFER_RELAY_V3_DEV_PORT` 5750 | the `transfer.relay.port` rule, **4750** |
| Paired machines | `DEVICES_V3_DEV_PORT` 5760 | `DEVICES_PORT`, **4760** |
| Agents on a paired machine | `DEVICES_AGENT_MCP_V3_DEV_PORT` 5761 | `DEVICES_AGENT_MCP_PORT`, **4747** |
| Studio plugin API | `ROJO_MANAGER_V3_DEV_PORT` 5871 | `ROJO_MANAGER_PORT`, **34871** |
| `GATEWAY_MODE` | observe | **full** |

Agents' MCP config (`http://127.0.0.1:4747/mcp`) does not change. The data folder does not change either: `DATA_FOLDER_NAME` (`src/constants/data.js`) is `agent-gateway-v3` before and after, so v2's `%APPDATA%/roblox-agent-gateway` is never written to and stays ready for the rollback.

After the cut-over, a dev run next to the live gateway takes `node bin/dev.mjs --beside ...`: every dev port above and observe mode (`besideOptions()`). Without `--beside` it runs as the product.

## What the script does

`node v3/scripts/cutover.mjs` (read its header for the lists). It checks everything first and changes nothing if any check fails.

- **Deletes v2:** `electron/`, `lib/`, `public/`, `client/`, `test/`, `server.js`, `config.json`, `package.json`, `package-lock.json`, `README.md`, `ARCHITECTURE.md`, `reference/screening-prompt.md` (v3's wording is in its constants) and v2's scripts (`generate-icons`, `install-device`, `install-startup.ps1`, `launch-hidden.vbs`, `probe-all-tools`, `probe-concurrency`, `smoke-live`, `tray.ps1`). `lib/` includes v2's Mac helper sources (`lib/recorder/`): v3 builds the helper from `app/mac/build-mac-tools.sh`.
- **Keeps:** `docs/`, `.github/`, `reference/` (upload screening reads `community-standards.md`), `scripts/update.mjs`, `scripts/release-manifest.mjs`, `scripts/prepare-rojo.mjs` (with `npm run update`, `start` and `prepare:rojo`). Where v3 ships a file at a kept path (`reference/community-standards.md` today), v3's wins; a clash under `docs/` or `.github/` is refused.
- **Moves** everything in `v3/` to the root (not `node_modules`, not the script and its test), merges `.gitignore` (`bin/` becomes `bin/*/`: v3's launchers are tracked, the bundled rojo, mac-tools and ffmpeg folders stay ignored) and `.gitattributes`, and fixes Markdown links that crossed `v3/`.
- **package.json:** v3's, version without `-dev`, plus v2's `update`, `pack`, `build`, `start`, `start:hidden` and `prepare:rojo` scripts where v3 has none.
- **release.yml:** `paths` follow v3's `build.files`; the test job runs `npm run check`; the Mac job builds the helper with `sh app/mac/build-mac-tools.sh bin/mac-tools`.
- **Flips the switch.**
- Refuses if `v3/` is gone (already cut over), on any root file in neither list, or on its own checkout without `--for-real`.
- In a git checkout it then warns about moved files an ignore rule would hide and about files `git add -A` would pick up that are neither v3's nor kept.

## Preconditions

1. **Parity gate green:** P1 (Studio updates), P2 (observe mode never closes, deletes or launches) and P3 (the import writes) committed, and the parity probe (`node v3/scripts/parity-probe.mjs`) matches v2 on the user's machines. There is no shadow week (dropped 2026-12-04): the probe plus the one-step rollback stand in for it.
2. **The app shell is in v3** (`--plan` lists what is missing): `package.json` has `main`, `electron` and `electron-builder`, and `build` with v2's `appId` (`com.robloxagentgateway.app`) and `productName` (`Roblox Agent Gateway`), so the install, the Mac's privacy permissions and `npm run update`'s exe carry over. `build.files` packs `src/`, `dashboard/` and `reference/`. The app sets its data folder to `DATA_FOLDER_NAME`, and its doorway takes 4747 over from v2's doorway (which keeps holding 4747 after v2's app stops).
3. **The import reviewed:** `node v3/scripts/import-v2.mjs --from "$APPDATA/roblox-agent-gateway"` (dry run, reads only) shows what the first run will carry; the user has seen the diff.
4. **Nothing in flight:** `gateway_status` idle, no playtests, no uploads waiting for approval, and **no test copies open** (close them with `close_studio`). v3 can't see a v2 copy, so it would never sweep it, count it or close it (parity N2).
5. **Clean tree** on `main`, everything pushed, and the tag `v2-final` exists.
6. **the user's go** (given 2026-12-04).
7. **a second user knows:** on its first start, v3 installs its Studio plugin on his PC too (Q14 b, parity N5).

## Rehearse (any time, on a copy)

From the repo root, in Git Bash:

```
tmp=$(mktemp -d)
git archive HEAD | tar -x -C "$tmp"
node v3/scripts/cutover.mjs --repo "$tmp" --rehearsal
cd "$tmp" && npm ci && npm run check
```

`--rehearsal` reports the readiness checks instead of refusing. On the real checkout, `node v3/scripts/cutover.mjs --plan` (or `npm run cutover:plan` in `v3/`) prints the same summary and changes nothing.

## Steps

From the repo root, in Git Bash. v2's app keeps serving agents from `dist/win-unpacked` until step 6, so steps 1 to 5 never interrupt them.

1. `git tag v2-last && git push origin v2-last` (the exact commit before the cut-over; `v2-final` stays where the plan put it).
2. `cp -r dist/win-unpacked "$TEMP/rag-v2-app"`, so the rollback can start v2 without a rebuild.
3. `node v3/scripts/cutover.mjs --plan`: no "not ready" lines. Then `node v3/scripts/cutover.mjs --for-real`. If its summary ends with a WARNING: for moved files an ignore rule hides, `git add -f` each one it names; for stray files `git add -A` would pick up, move them out of the repo (or add them to `.gitignore`) before step 5.
4. `npm ci`, then `npm run check`: all green.
5. `git add -A`, then `git status`: v2's files deleted, v3's renamed to the root, nothing else. Commit "Cut-over: v3 replaces v2". Do not push yet: a push builds the 3.0.N release, which paired machines install.
6. `npm run update`: v2's app drains and stops, v3's is packed and started.
7. **First start:** the app calls `migrateFromV2OnFirstRun()` (`src/import/firstRun.js`), which runs `applyImport()` (`src/import/apply.js`) from `%APPDATA%/roblox-agent-gateway` into `%APPDATA%/agent-gateway-v3`: a backup first, every value "Migrated from v2" in the rules history, and `migrated-from-v2.txt` with the diff. v2's Open Cloud keys open in the app's own process. Before Electron starts, a fresh v3 folder takes v2's safeStorage key (`seedV2SafeStorageKey`, `src/import/unseal.js`), so the app's safeStorage reads them: no PowerShell or other process (parity N1). This was checked on 2026-12-04 with real Electron on a copy: 6 secrets carried and nothing waiting. If a key still can't be opened, the report lists it under "waiting", with what to re-enter in Settings › Uploads. The app's doorway stops v2's doorway with v2's own token and takes 4747/4750 (parity N4). In full mode the gateway then installs its Studio plugin on every enabled machine by itself: Activity shows one plugin install per machine (win, agent, igloo). Test copies and idle agent windows restart on their own; the user's own windows show "Restart Studio to finish the update".
8. **Verify** (dashboard, or an agent on `http://127.0.0.1:4747/mcp`):
   - win, agent and igloo connected and signed in;
   - `rojo_projects` lists his projects;
   - one test copy opens and closes;
   - the dashboard shows his real machines.

   **Roll back at once if any of it fails** (Rollback, below: the fast path first).
9. `git push`. The release workflow builds 3.0.N for the paired machines.

## Rollback

v2's data folder was never written to, so v2 comes back as it was. From the repo root, in Git Bash:

**At once** (v2 back in under a minute, no rebuild):

```
"dist/win-unpacked/Roblox Agent Gateway.exe" --quit
"$TEMP/rag-v2-app/Roblox Agent Gateway.exe" --hidden &
curl -s http://127.0.0.1:4747/__doorway
```

The first line drains v3's app and stops it and its doorway. If the app is no longer running (a crash), `--quit` still closes the doorway it left, with v3's own token. v2's app can't stop v3's doorway, so this line must come first. The second line starts the v2 copy saved in step 2. The third shows v2's doorway answering: its `version` is v2's, not v3's. If it still shows v3's, run the first line again, then restart v2.

**Then the checkout:**

- Before step 9 (nothing pushed): `git branch cutover-attempt && git reset --hard v2-last && npm ci && npm run update` (rebuilds v2 into `dist` and swaps it in for the saved copy). The attempt stays on `cutover-attempt` for the next try.
- After step 9: `git revert <cut-over commit> && git push && npm ci && npm run update`.
- Script stopped half-way (before the commit): `git checkout -- . && git clean -fd` (the tree was clean before), then `npm ci` in `v3/`.

v3's own folder (`agent-gateway-v3`) stays for the next try; the import only fills in what is missing, so a second run changes nothing.

## After the cut-over

- `node bin/dev.mjs` runs as the product (4747, full mode). Next to the installed app, always pass `--beside` (dev ports, observe mode).
- Paired machines (agent, igloo) update to 3.0.N through the release; they pair again by code from the hub (Add a machine > Code) if their v2 pairing does not carry over.
- **Follow-ups right after** (agreed 2026-12-04):
  - TLS on the device link's port (the user: a, right after the cut-over; LAN Rojo sync is already encrypted).
  - The plugin panel on a paired machine lists its projects (today only on the hub).
  - Activity's refusal entries that still say "watching only".
  - A no-op import re-run should not write a `before-v2-import` backup folder.
- **Keep v2's data folder** (`%APPDATA%/roblox-agent-gateway`). It is the rollback, and the imported upload request cards read their images from its `snapshots/` (parity N3). Delete it only once no imported request is pending and the history it shows is no longer wanted.

## Cut-over log

- 2026-12-05, the user: "Just do it now." He overrode precondition 4 for the test copies and playtests other projects were running on agent ('Jungle Base' run_playtest, 'gang worker: crew Home capture'). Run with `cutover.mjs --for-real --override-idle "<reason>"`: what was busy is listed as OVERRIDDEN notes instead of refused. v2's leftover test copies were closed through v2 (close_studio) right before `npm run update`, so none were orphaned (N2). The upload that had been waiting cleared before the switch.
