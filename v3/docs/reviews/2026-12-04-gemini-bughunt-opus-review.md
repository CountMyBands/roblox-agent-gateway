# v3 bug hunt, 2026-12-04: Gemini 4 Neon findings, reviewed by Opus 5.5

Read-only review of the v3 working tree. Part 1 is Opus 5.5's verdict on each finding (it is the one to act on). Part 2 is Gemini 4 Neon's raw findings, kept for reference; its line numbers predate later edits.

---

# Part 1

# Opus review of Gemini's v3 bug hunt (G1-G18)

Reviewed: main checkout, v3/ working tree as of 2026-12-04 ~19:20 local (HEAD f4fc253). The worker kept editing during the review. When I finished, these files were uncommitted: dashboard/views/addMachine.js, dialogs.css, src/constants/machines.js, src/constants/screening.js, src/core/api.js, src/core/clients.js, src/core/gateway.js, src/core/server.js, src/machines/sshAdd.js. Line numbers are from the tree as I read each file.

Checks I ran:
- `npm run check:rules`: pass.
- `npm test`: **419/419 pass** (run before the worker's latest edits).
- Mock demo `node bin/demo.mjs --port 5761`:
  - The first start failed. sshAdd.js imported `MACHINES_SSH_NO_STUDIO_TEXT`, which the worker was renaming at that moment.
  - The second start worked. I probed G5 and `/api/clients` live, then stopped the demo; port 5761 is closed.
  - Probe script and output: `opus-probe/probe.mjs`, `opus-probe-out.txt`.

## 1. Summary

| id | verdict | final severity | file:line (now) | one-line fix |
|---|---|---|---|---|
| G1 | CONFIRMED | high (was critical) | v3/src/features/uploads/providers/codex.js:70,96; snapshots.js:39; screening.js:162; service.js:346 | Never put agent file names on a cmd.exe line: stage images as `${index}${ext}`, and refuse `viaShell` (or escape every arg) |
| G2 | PARTLY CONFIRMED | high (was critical) | v3/src/features/rojo/manager.js:71-139; links.js:123-126,141-143; pluginApi.js:59-72 | Forward remote machines to a separate, restricted, per-machine plugin listener (not the full manager router), and bind `machine` to it |
| G3 | CONFIRMED | high | v3/src/features/testCopies/copies.js:300,317-321,700-724; core/gateway.js:311 | On `S.onGone` of a test copy call `launcher.markClosed` + `forget`; in `list()` drop copies whose window is gone or whose launch record is gone |
| G4 | PARTLY CONFIRMED | medium | v3/src/core/gateway.js:344,362; features/rojo/links.js:188-199 | `onRulesChanged`: re-run `devices.listen({lan})`, release leases whose link or maySync no longer allows them, stop/start toggled backends |
| G5 | PARTLY CONFIRMED | medium | v3/src/core/router.js:297,313,423-425; dashboard/views/settings.js:478-490 | Use the effective per-machine value only (`rules.get('tools.disabled',{machine})`); never also check global |
| G6 | CONFIRMED | high | v3/src/features/rojo/sync.js:171-188; pluginApi.js:174-178,207-224 | `expectSync(target.fullId)` right after `claim()`, cleared in `failed()`/error paths |
| G7 | PARTLY CONFIRMED (in progress) | medium | v3/src/constants/machines.js:183,195,207,294; machines/sshAdd.js:77-85,220 | Finish and commit the worker's TOFU + changed-key + add-without-Studio edits (batch 13 #2/#3) |
| G8 | PARTLY CONFIRMED | low | v3/src/core/api.js:285-297 | `full()` on `POST /rojo/projects` when `start===true`, and on `DELETE /rojo/projects/:id` when the server is running |
| G9 | PARTLY CONFIRMED | low | v3/src/features/rojo/remote.js:79; machines/hosts/common.js:47 | Base64 `$l` like `$b`, or `tr -d '\000-\037"\\'` |
| G10 | CONFIRMED | low | v3/src/features/uploads/service.js:1299 | Decline when `screenedOut ∪ declineImages` covers every file |
| G11 | PARTLY CONFIRMED | medium | v3/src/features/testCopies/copies.js:213-244 | `fs.utimesSync(out, now, now)` after the copy (or skip `out` in `prune()`); the .rbxlx part is a non-issue |
| G12 | PARTLY CONFIRMED | low | v3/src/constants/uploads.js:707; testCopies/copies.js:191; uploads/service.js:353,1160; secrets/os.js:51 | Drop "Settings > Accounts" wording until that page exists; remove "Turn this off in Settings > Uploads" |
| G13 | CONFIRMED | low | v3/src/rules/catalog/app.js:10-16; dashboard/views/settings.js:45 | Hide the switch until the Electron shell reads it |
| G14 | CONFIRMED | medium | v3/src/features/transfer/index.js:236 | `router.forward(EXECUTE_LUAU, …, {capture:false})` |
| G15 | PARTLY CONFIRMED | low | v3/src/machines/deviceLink.js:586-592; backend.js:163,260-292; devices/client.js:178-199,229-261; pairing.js:140-143 | Persistent `server.on('error')`; serialize `openMcp`; roll back `registry.add` if the token fails |
| G16 | CONFIRMED | low | v3/src/features/images/recordings.js:127-128 | Reject `.`/`..` (or require `isInside(dir, folder)`) for the recording_id fallback |
| G17 | CONFIRMED | low | v3/src/core/gateway.js:281-295; features/status/index.js:54-61 | Pass `activeCalls: () => router.activeCalls()` to `createStatus` |
| G18 | CONFIRMED | low | v3/dashboard/views/activity.js:311 | Add the `'device' → 'App'` case (reuse devices.js's label function) |
| N1 | NEW | medium | v3/src/features/rojo/pluginApi.js:59-72,230-241 | Bind plugin calls to a per-machine token; refuse a `studioId` on another machine |
| N2 | NEW | low (part guess) | v3/src/features/testCopies/copies.js:281-285,313-316,344 | Bound each machine's probe with a short timeout inside `oneAtATime`, or lock per machine |
| N3 | NEW (status) | n/a | see section 4 | Batch 13: #1 committed, #2/#3/#4/#5 in progress, uncommitted |

Rejected outright: no whole finding. These sub-claims are rejected:
- G4: the `rojo.maySync` tunnel part.
- G4: "machines.enabled applies immediately".
- G7: "the advice makes the user trust a MITM key".
- G11: the .rbxlx collision part.
- G1: "only when there is no codex.exe in LOCALAPPDATA".

## 2. Confirmed and partly confirmed, by final severity

### High

**G3. CONFIRMED (high).** `copies.js:300` (`openOn`) counts every registry copy that isn't `'built'`. `list()` (`copies.js:700-724`) drops a copy only when its launch outcome is `closed/failed/open_without_mcp`, and only `closeCopy`/close_studio set that (`launcher.markClosed`, `copies.js:560,571`; `closer.js:164,172`). `gateway.js:311` wires `S.onGone` to Rojo only.
- **A crash or a manual close therefore stays counted for good.** Once dead copies reach `testCopies.maxPerMachine`, `pickPlaytestMachines` skips the machine at `copies.js:317-321`. That returns `{full}` before the live `listStudioProcesses()` check at `:344`, so every `open_test_copy` waits 60 s and is refused.
- The other cleanup paths miss it:
  - The idle sweep only looks at listed Studios (`:615-631`).
  - The stray sweep only looks at live processes (`:633-668`).
  - After 24 h the launch record is pruned (`launcher.js:137`, `STUDIO_LAUNCH_RECORD_TTL_MS`). `stateOf` then returns undefined, so the copy shows as `'starting'` on the Devices map for good.
- The b24f379 tests (`test/testcopies-open.test.mjs:147-200`) cover close_studio waking waiters but not a crash.
- Fix:
  - `S.onGone((id) => { rojo.onStudioGone(id); if (testCopies.copies.testCopyOf(id)) { L.launcher.markClosed(id, 'test copy window gone'); /* forget + wake */ } })`.
  - In `list()`, treat a missing launch record for an opened copy as ended.
  - Add a test: open one copy, kill it in FakeStudios, then `open_test_copy` must succeed with max 1.

**G1. CONFIRMED (high, not critical).**
- **The path is reachable.** `resolveCommand` (`codex.js:45-71`) searches PATH × PATHEXT first, and `SCREENING_CODEX_PATHS` only when nothing is on PATH. So an npm-installed Codex (`%APPDATA%\npm\codex.cmd`) gives `viaShell: true` whether or not a codex.exe exists elsewhere. Gemini had this precondition backwards.
- **The quoting is unsafe.** `codex.js:96` spawns `cmd.exe /d /s /c <shim> ...args` without `windowsVerbatimArguments`. libuv quotes an argument only if it contains a space, tab or `"`. The data folder (`%APPDATA%\agent-gateway-v3`, per dev.mjs:39) and `os.tmpdir()` normally have no spaces, so the `-i` paths reach cmd unquoted, and `&`, `|`, `<`, `>`, `^` run. `%VAR%` expands even inside quotes.
- **The agent controls the name.** `snapshots.js:39` keeps `path.basename(file)`. So do the bleed staging (`service.js:346`) and the backdrop copy (`screening.js:162`, via `imageLabel`). An MCP-only agent with no shell can create such a file: `save_image` writes any saved PNG to any absolute path with any basename (`images/saved.js:149-170`). Screening runs before a human sees the request.
- **It doesn't reach the user's hub today.** `where codex` there resolves to `...\Programs\OpenAI\Codex\bin\codex.exe` (not a shim). It is a v2 carry-over (`v2-final:lib/assets/review.js:352`).
- The worker's in-progress Claude Code engine (screening.js constants) sends images over stdin, so it avoids this, if its `.cmd` handling stays argument-free.
- Fix: name staged copies `${index}${ext}` (snapshots, bleed, backdrop). When `viaShell` is true, refuse any argument outside `[A-Za-z0-9._:\\/-]`, or escape for cmd (`^`-escape metacharacters and pass `windowsVerbatimArguments`).

**G2. PARTLY CONFIRMED (high when another machine may sync; otherwise v2 parity).**
- **Locally it is v2's design.** The plugin port listens on 127.0.0.1 only, with the same Host and Origin guard as v2 (`v2-final:server.js:3157-3165` + `lib/request-guard.js` `localRequestProblem`). It has no token because the Multiplex plugin can't hold one. For loopback-only it matches v2.
- **What is new is the tunnel.** With `ROJO_PLUGIN_MANAGED` (`links.js:141-143`) and every sync on an SSH machine (`:139`), v3 reverse-forwards this whole, unauthenticated router to `127.0.0.1:34871` on every SSH machine whose `rojo.maySync` is on. A request through that tunnel sends `Host: 127.0.0.1`, so it passes the guard. Any process on that machine (for example Second PC, if the user lets it sync) can then:
  - add any hub `.project.json` and start serving it (`manager.js:95-103`);
  - stop or delete hub projects (`:124-138`);
  - install the plugin into the hub's Studio (`:116-123`);
  - move leases (`/plugin/*`, see N1).
- **The default doesn't expose it.** `rojo.maySync` defaults to `'auto'`, which means hub only (`rojoAccess.js:19-22`), so no tunnel exists until the user turns on syncing for a machine. Batch 13 #1 (SSH tunnel on, f4fc253) makes enabling that the expected path.
- **The observe-mode part holds but is minor.** The plugin port has no `GATEWAY_MODE` check, though the MCP `rojo_project` tool is refused in observe mode. Observe mode is temporary.
- Severity: critical → high, scoped to "after enabling sync on another person's machine".
- Fix:
  - Point the projectList `-R` tunnel (`links.js:125`) at a second, per-machine loopback listener. That listener serves only `GET /projects`, `GET /status` and `/plugin/report|connect|disconnect`, with `machine` fixed to the tunnel's machine.
  - Keep the full router on the hub's own port.
  - Gate `POST /projects` (start) and `/projects/:id/start|restart` with `router.mode === 'full'`.

**G6. CONFIRMED (high).**
- **The race.** `sync.connect` claims at `sync.js:171`. It then awaits `send(previous,'disconnect')` (`:174`, a Studio round-trip) and `links.prepare` (`:184`, up to `ROJO_TUNNEL_UP_WAIT_MS` = 15 s), and only calls `expectSync` at `:187`. `pluginApi.connect` has the same gap (`claim :207` → `prepare :218` → `expectSync :224`).
- **The trigger.** The target's own plugin reports every `ROJO_GATEWAY_PLUGIN_REPORT_SECONDS` = 3 s (`constants/rojo.js:710`). A report with `connected: null` hits `pluginApi.js:174`. There `held` is now the new lease and `isConnecting` is false, so the lease is released and `sync.changed()` runs. That reconciles away the very tunnel `prepare()` is waiting for.
- **The effect.** The project-port tunnel is per-lease, so a retry starts it cold again. An SSH-tunnel sync whose `ssh -R` takes about 3 s or more can then fail repeatedly. SSH tunnels are now on by default (f4fc253).
- The existing test (`test/rojo-plugin.test.mjs:222-223`) covers the grace window only after `expectSync`.
- Fix: call `expectSync(target.fullId)` immediately after a successful `claim()`, and `connectDone(target.fullId)` in `failed()` and the prepare-error branch. Add a test where a `connected:null` report arrives while `prepare` is waiting.

### Medium

**G4. PARTLY CONFIRMED (medium).** `gateway.js:344` wires `onRulesChanged` to playtests only.
- **`devices.allowLan` holds** (`applies:'immediately'`, `catalog/devices.js:14`). It is read once at startup (`gateway.js:362`). v2 re-listened as soon as the dashboard toggle changed (catalog `v2:` note: lib/devices.js:700-706). This is a parity regression. A token is still required on the LAN port.
- **`rojo.links.allowed` holds.** It defaults to `applies:'immediately'` (`define.js:123`). Turning off `lan`/`tailscale` doesn't release existing leases. `links.reconcile` (`links.js:188-199`) keeps serving on the holder's LAN or tailnet address until that sync ends. This is a safetyRail rule.
- **`rojo.maySync` tunnels: rejected.** `projects` calls `onTick` on every polling pass (`rojo/index.js:110`, `projects.js:442`), which runs `links.reconcile`, and `wanted()` reads maySync live. Existing leases from a machine just set to `'no'` still aren't revoked; that is the same gap as `links.allowed`.
- **`machines.enabled` is overstated.** The rule is `applies:'machine-reconnect'` (`catalog/machines.js:36`), not immediately. Routing honours it at once (`backend.js:142` → `router.js:186-191`, `playtestPick.js`). Only the child process and the status state linger. Low.
- Fix: in `onRulesChanged`:
  - `devices.listen({port: devicePort, lan: rules.get('devices.allowLan') !== false})`;
  - `rojo.revalidateLeases()` (release with a Decision any lease whose `syncRefusal` or `chooseLink` now refuses);
  - `b.stop({disabled:true})` / `b.start()` for flipped backends.

**G5. PARTLY CONFIRMED (medium). Part 1 reproduced live.**
- **Part 1.** The registry makes a machine value replace the global value (`router.js:229-232` comment, `registry.js:80-84`), and the machine page shows that effective value (`settings.js:478-490`). But `router.js:423` refuses on the global list unconditionally, and `:297,313` hide on the global list.
- Live in the demo:
  - global `['execute_luau']` + win `[]`;
  - win's page shows execute_luau **on** (`{"value":[],"from":"machine"}`);
  - `tools/list` omits it, and a call on `win:dig` is refused with "(rule: Tools turned off)".
- **The intent is "off everywhere at global"** (rule `why`, v2 semantics, and `import/v2.js:521` unions global into machine values). The bug is the mismatch: the switch shows on but the call is refused.
- **Part 2 is real but low.** `machine` comes only from `target_studio_id` (`router.js:417`), so `open_place`/`open_test_copy`/`run_playtest` with `machine` skip per-machine checks. The machine page grid lists only Studio tools (`api.js:370-375`), so this is reachable only by a hand-written API value. v2 couldn't disable gateway tools per machine either.
- Fix: decide one meaning. Either:
  - the router uses only `rules.get('tools.disabled',{machine})` (machine replaces global) and `tools()` hides a tool only when off on every machine; or
  - keep union semantics and make the machine grid show globally-off tools as locked off.

**G7. PARTLY CONFIRMED (medium). In progress in the working tree.** At Gemini's snapshot it was all unbuilt. Now (uncommitted):
- `MACHINES_SSH_OPTIONS` adds `StrictHostKeyChecking=yes` (`constants/machines.js:183`).
- `MACHINES_SSH_TRUST_ON_FIRST_USE` = `accept-new` + `FingerprintHash=sha256` + `-v` (`:195`), used only on first contact (`sshAdd.js:77-85`).
- `MACHINES_SSH_HOST_KEY_CHANGED` refuses with `ssh-keygen -R` advice (`:207`). The old "Run ssh … once to trust" entry is removed from `MACHINES_SSH_FAILURES`.
- `MACHINES_ADD_WITHOUT_STUDIO = true` (`:294`, `sshAdd.js:220`). The fingerprint goes to Activity (`sshAdd.js:215`).
- `-v` debug lines are filtered before failure matching (`withoutDebug`).

The claim that the old text "actively advised trusting a MITM'd key" is rejected. With a changed key, `ssh user@host` refuses and never re-trusts; the text was unhelpful, not dangerous. Remaining work: commit it with tests. I didn't re-run the suite on these edits.

**G11. PARTLY CONFIRMED (medium).**
- **Part 1 holds.** `fs.copyFileSync(source.file, out)` (`copies.js:241`) keeps the source mtime on Windows (CopyFileW). `prune()` (`:213-219`, mtime-sorted, keeps `TEST_COPIES_KEEP_ON_HUB`) runs right after. An old `place_file` is deleted at once when 10 newer copies exist, which a release check produces easily. The snapshot path is safe (it touches the file, `:205`).
- Guess, not verified: `prune()` could also delete the file of a hub copy still open in Studio.
- **Part 2 is rejected as a bug.** `naming` reserves the `.rbxl` name before the rename, so two same-second `.rbxlx` builds still get different names. Only a pre-existing identical `.rbxlx` from the same second could collide.
- Fix: `fs.utimesSync(out, new Date(t), new Date(t))` after the copy, and exclude `out` (and files of open copies) from `prune()`.

**G14. CONFIRMED (medium).** `transfer/index.js:236` uses `router.call`, so internal scripts go through the agent path:
- they log an agent `'call'` event in History without a client (`router.js:380-385`);
- they count in `clients` / activeCalls (`:346`);
- they touch idle timers (`:367,375`) and run image saving.
- They are refused by the **global** `tools.disabled` (`:423`) and by GATEWAY_MODE (`:428`). So turning off `execute_luau` for agents also breaks copy_instance / paste_instance / insert_instance.
- The default path is untested; the tests inject `deps.runLuau`.
- Fix: `router.forward(EXECUTE_LUAU, {...}, {capture:false})`. Note that `#forward` still honours per-machine `tools.disabled` (`:454`); decide whether internal calls should.

### Low

**G8. PARTLY CONFIRMED (low).** As Gemini describes, `api.js:290` (`POST /rojo/projects` with `start:true`) and `:297` (DELETE) skip `full()` for hub projects, although `:295` gates start/stop/restart and the MCP `rojo_project` is refused in observe mode. The `fullWhen` comment (`:280-283`) says this is deliberate, but it contradicts the `full()` doc (`:88-93`, "starting a Rojo server serves files"). It needs the hub admin token, and observe mode is pre-cut-over only. Fix as in the table.

**G9. PARTLY CONFIRMED (low).** `remote.js:79` strips only `"` and `\`, and `extractResult` (`hosts/common.js:47`) is `JSON.parse`, so a raw control character in the last log line throws. `projects.js:359-362` then marks the host unreachable until the line changes. Guess, not verified: rojo serve probably doesn't write ANSI codes to a redirected file. Fix: base64 the line.

**G10. CONFIRMED (low).** `service.js:1299` compares only `declineImages` with the file count. Screening leftovers + the rest → `queue.approve` → every job skipped (`:500-501`) → `summarize` throws "All N failed" (`:406-413`), and the request ends `failed`, not `denied`. The dashboard avoids it (`views/uploads.js:84-95`); only direct API callers hit it. Fix as in the table.

**G12. PARTLY CONFIRMED (low).**
- No Accounts page exists. `settings.js:16-38` has no accounts entry, and nothing in dashboard/ calls `/api/accounts`. It is planned (REBUILD-PLAN §5.3 row 14, batch 6), so this is unbuilt rather than a bug.
- Several user- and agent-facing texts already send people there: `constants/uploads.js:707`, `testCopies/copies.js:191`, `service.js:1160`, `secrets/os.js:51`.
- The bleed banner (`service.js:353`) says "Turn this off in Settings > Uploads", but bleeding is now the fixed `UPLOADS_IMAGES_BLEED_ALPHA`. That is stale.

**G13. CONFIRMED (low).** `app.launchAtLogin` is the only catalog rule that nothing outside the catalog reads; I grepped every rule id. It is shown on every machine page (`settings.js:45`). The Electron shell isn't in v3 yet. Hide it, or mark it "takes effect in the app", until the shell is wired.

**G15. PARTLY CONFIRMED (low).**
1. `deviceLink.js:589` has only `once('error')`. A later server 'error' (for example accept EMFILE) is unhandled. This holds.
2. A stale `connecting` holds but recovers by itself. `markDown` leaves `connecting` set (`backend.js:260-280`), but the old attempt rejects when its link closes, clears it in `finally` (`:227`), and the reconnect timer runs. It is a delay, not a wedge.
3. `openMcp` can start two processes (`client.js:178-182`). This holds in theory, but backend `connecting` makes concurrent `mcp.open` unlikely. Abandoned chunk buffers do leak per session.
4. The pairing record persists before the token is issued (`pairing.js:140-143`). This holds; you get an orphan machine if the keychain fails.

**G16. CONFIRMED (low).** `recordings.js:127` lets `recording_id: '..'` through the `[^\w.-]` filter, and `path.join(dir,'..')` is the data folder. The artifact file names themselves are validated (`:45-51`). The input comes from the machine's Studio MCP result, not from an agent, so exploiting it needs a compromised machine. Fix: reject `.`/`..` or check `isInside`.

**G17. CONFIRMED (low).** `createStatus` deps (`gateway.js:281-295`) have no `activeCalls`. The fallback (`status/index.js:54-61`) reports only Studio-busy counts, while `router.activeCalls()` exists (`router.js:355`). This is a v2 parity gap: v2's `status().activeCalls` listed every call (`v2-final:server.js`).

**G18. CONFIRMED (low).** `activity.js:311` shows `'This PC'` for `reach.kind === 'device'`. `devices.js:24-25` maps it to `'App'`.

## 3. Rejected (sub-claims)

- **G4 rojo.maySync tunnels:** reconciled on every Rojo poll (`rojo/index.js:110` → `links.reconcile`, which reads maySync live in `links.js:141-143`).
- **G4 "machines.enabled is immediately":** it is `applies:'machine-reconnect'` (`catalog/machines.js:36`), and routing already refuses at once (`router.js:186-191`).
- **G7 "advises trusting a changed key":** OpenSSH refuses a changed key in an interactive run too. The text was unhelpful, not unsafe, and the worker has since replaced it.
- **G11 .rbxlx collision:** the `naming` reservation (`copies.js:234-236`) is taken on the `.rbxl` name before the rename, so concurrent builds can't collide.
- **G1 precondition:** it is not "when codex.exe is missing from LOCALAPPDATA". The PATH shim wins regardless (`codex.js:52-68`).
- **G2 "local bypass of the admin token":** on loopback this is v2's unchanged design for the Multiplex plugin. Only the tunnel exposure is new.

## 4. New findings

**N1. The plugin API trusts the identity the caller sends (medium).**
- `pluginApi.resolve` (`pluginApi.js:59-72`) takes `studioId` / `machine` / `session` from the request body.
- So any caller of the plugin port, local or through a G2 tunnel, can:
  - `POST /api/plugin/disconnect {studioId:'win:<id>'}` to release the hub Studio's lease (`:230-241`);
  - claim on another window's behalf with `/plugin/connect`.
- `ROJO_CONNECT_KEEP_USER_STUDIO` stops takeovers from the user's Studio, but not releases.
- Fix: write a per-machine secret into each machine's plugin copy at install (the machine name is already written there, per the `:19` comment), require it on `/plugin/*`, and refuse a `studioId` whose machine differs.

**N2. One slow machine slows every test-copy pick (low; partly a guess).** `claim` runs `pickMachine` inside one global `oneAtATime` chain (`copies.js:281-285,370`). `pickMachine` awaits `signIn.problemNow` for every enabled machine (`:313-316`) and `listStudioProcesses` over SSH (`:344`). A slow Mac (as in the 2026-12-04 swap incident) delays every agent's open_test_copy, and each waiting claim re-enters the chain every 5 s. I didn't check the per-probe timeouts. Fix: a short per-machine probe timeout, or a per-machine lock instead of a global one.

**N3. Batch 13 status.**
- #1 SSH tunnel on: **built and committed** in f4fc253 (`catalog/rojo.js:35`, tests updated).
- #2 TOFU + refuse a changed key + show the fingerprint: **in progress, uncommitted** (see G7).
- #3 add without Studio, with a warning: **in progress, uncommitted** (`MACHINES_ADD_WITHOUT_STUDIO`).
- #4 screening engine and fallback selectable (Claude Code or Codex): **in progress, uncommitted**.
  - Done so far: constants only (`SCREENING_CLAUDE_*`, `SCREENING_ENGINE_LABELS` in `constants/screening.js`).
  - Still missing: `providers/` holds only `codex.js`.
- #5 each device sees only its own connections: **in progress, uncommitted** (`clients.js` `ownerOf`/`seenBy`, `api.js:366-367`, `server.js` initialize). My live probe ran before that edit: a device token's `GET /api/clients` returned the hub's "Claude Code" session.

**Other notes (no finding):**
- Accounts routes are `need('any')` (`api.js:379-383`), but every write calls `requireHub` (`service.js:1341,1357,1365,1372`), so this matches v2's HUB_ONLY.
- `/mcp` has no Origin check, but the SDK's JSON content-type check blocks cross-site simple POSTs, and Host is loopback-guarded (`server.js:75-79`).

## 5. Not verified

- Real Windows cmd.exe behaviour for G1. I reasoned from libuv's quoting rules and didn't run a shim (no Codex shim install, no real screening). the user's hub resolves `codex.exe`.
- G2/N1 over a real SSH reverse tunnel. No SSH was used, by rule.
- G6 timing against a real tunnel. It follows from the code order and the 3 s report interval; there is no repro test.
- G9: whether rojo writes ANSI or other control characters to a redirected log.
- G15 #1: whether an 'error' after listen actually occurs.
- G11's open-hub-copy deletion.
- N2's timeouts.
- The worker's uncommitted G7 / #4 / #5 edits. They were changing while I read; I didn't re-run the test suite on them.
- Electron or tray behaviour (G13) and real-browser rendering (G18): the shell isn't in v3, and I used no browser.


---

# Part 2: raw findings (Gemini 4 Neon)

# v3 Rebuild Bug-Hunt Findings (`gemini-findings.md`)

**Repo**: `C:\Users\user\Documents\MCPs\Roblox Agent Gateway` (HEAD `b24f379`, including current uncommitted working-tree edits in `v3/`)  
**Checks run**:
- `node scripts/check-hidden-rules.mjs` (in `v3/`): PASS
- `node --test --test-concurrency=1 test/*.test.mjs` (in `v3/`): 387/394 passed during concurrent worker edits; re-running the 2 edited suites (`test/gateway-wiring.test.mjs`, `test/rojo-links.test.mjs`) passed 21/21
- Live mock demo (`node v3/bin/demo.mjs --port 5755`): exercised HTTP/MCP endpoints and confirmed runtime bugs G4 and G5 directly; stopped cleanly afterward.

---

## Critical

### G1. Command injection via agent-controlled upload filenames when Codex screening uses a `.cmd`/`.bat` shim on Windows
- **Severity**: `critical`
- **Location**: `v3/src/features/uploads/providers/codex.js:70,96` and `v3/src/features/uploads/snapshots.js:39`
- **What is wrong and why**: When `resolveCommand` falls back to a `.cmd`/`.bat` shim (`codex.cmd` on PATH), `codex.js:96` invokes `spawn(env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', program.command, ...args])`. The `args` include `-i <snapshotPath>`, and `snapshots.js:39` builds the snapshot filename directly from the agent's filename: `` `${index}-${path.basename(file)}` ``. Characters like `&`, `|`, `^`, `%`, `<`, `>` are legal in Windows filenames; `cmd.exe` interprets them as shell metacharacters in unquoted/un-escaped arguments. Note that `SCREENING_MODEL_NAME_PATTERN` (`v3/src/constants/screening.js:41`) specifically warns that the model name can pass through `cmd.exe`, but snapshot paths receive no such sanitization. (This bug was also carried over from v2 `lib/assets/review.js`.)
- **How to reproduce**:
  1. Ensure Codex resolves to a `.cmd`/`.bat` shim on Windows (no `%LOCALAPPDATA%\OpenAI\Codex\bin\codex.exe`).
  2. Call `upload_images` with a valid PNG named `icon&echo_pwned&.png`.
  3. `snapshots.capture()` writes `0-icon&echo_pwned&.png`; `codex.js:96` passes `-i <dir>\0-icon&echo_pwned&.png` to `cmd.exe /d /s /c`, executing the injected command after `&`.
- **Suggested fix**: Name snapshot files using only the index + validated extension (e.g., `${index}${ext}` or a sanitized `[A-Za-z0-9._-]` stem) in `snapshots.js:39`, and reject/escape `cmd.exe` metacharacters when `program.viaShell` is true.

### G2. Rojo plugin HTTP API allows unauthenticated local and SSH-tunneled mutation of projects, plugin installs, and leases — bypassing admin token and observe mode
- **Severity**: `critical`
- **Location**: `v3/src/features/rojo/manager.js:71-139` and `v3/src/features/rojo/links.js:123-126,141-143`
- **What is wrong and why**: `pluginRouter` on the Rojo plugin port (`34871` / dev `5871`) checks only `Host` (`127.0.0.1`/`localhost`) and `Origin` (only when the `Origin` header is present). It does **not** require `x-gateway-admin` and does **not** enforce `router.mode === 'full'` (`GATEWAY_MODE`). Worse, `links.js:125,142` automatically reverse-forwards that manager port to `127.0.0.1:34871` on every connected SSH machine whose Studios may sync. Any non-browser local process (e.g., an AI agent running a shell command, or any process on a remote SSH machine) can call `POST /api/projects` (adding arbitrary project paths and starting `rojo serve`), `POST /api/projects/:id/start|stop|restart`, `DELETE /api/projects/:id`, `POST /api/plugin/install`, and `POST /api/plugin/connect|disconnect` with zero authentication, even while the gateway is in `observe` mode.
- **How to reproduce**: With v3 running in observe mode (or full mode without an admin token), run:
  `curl.exe -X POST http://127.0.0.1:5871/api/projects -H "Content-Type: application/json" -d "{\"projectPath\":\"C:/path/default.project.json\",\"start\":true}"` (or `POST /api/plugin/install` / `DELETE /api/projects/<id>`). It succeeds without auth or observe-mode refusal.
- **Suggested fix**: Restrict the unauthenticated plugin port to read-only project listing (`GET /api/projects`, `GET /api/status`) and scoped plugin lease callbacks (gated by `GATEWAY_MODE` when mutating), and require the hub dashboard API (`/api/rojo/*` with `need('hub')` + `full()`) for adding/removing/starting/stopping projects and installing plugins.

---

## High

### G3. Test-copy cap (`b24f379`) permanently wedges a machine when a test copy crashes or is manually closed
- **Severity**: `high`
- **Location**: `v3/src/features/testCopies/copies.js:300,313-321,344`, `v3/src/core/gateway.js:311`, `v3/src/features/launch/launcher.js:604`
- **What is wrong and why**: Commit `b24f379` says the test-copy cap now holds and a full machine polls every 5 s for up to 60 s so crashes free slots. However, `pickMachine()` computes `state[id].copies = openOn(id)` from `list()` (the persisted `test-copies.json` + `launches.json` registry) and passes it to `router.pickPlaytestMachines()` **before** `copies.js:344` queries live OS processes (`reach.host.listStudioProcesses()`). When a test copy crashes or is manually closed by the user, `launcher.markClosed()` is never called — `gateway.js:311` wires `S.onGone` only to `rojo.onStudioGone(fullId)`, not to `launcher.markClosed` or `testCopies.copies.forget`. Because `state[id].copies >= limit` already causes `pickPlaytestMachines()` to skip the machine as `full` at lines 317–321, execution returns `{ full }` immediately and **never reaches `listStudioProcesses()` at line 344**. Since `test-copies.json` and `launches.json` persist on disk, the dead slot stays permanently wedged even across gateway restarts.
- **How to reproduce**:
  1. Set `testCopies.maxPerMachine` to `1` on a playtest machine.
  2. Open 1 test copy via `open_test_copy` (recorded in `launches.json` and `test-copies.json`).
  3. Kill/close that Studio process externally without calling `close_test_copy` / `close_studio`.
  4. Call `open_test_copy` again: `openOn(machine)` returns `1`, `pickPlaytestMachines` puts the machine in `pick.skipped` with `testCopies.maxPerMachine`, line 321 returns `{ full }`, the 60 s wait loop never calls `listStudioProcesses()`, and the call times out/refuses forever.
- **Suggested fix**: Reconcile `launches`/`testCopies` against live Studios/processes (call `launcher.markClosed(fullId)` from `S.onGone` once the Studio is gone, and/or prune dead PIDs/windows via `listStudioProcesses()` inside `pickMachine()` before concluding a machine is full).

### G4. Immediate-effect rules (`devices.allowLan`, `machines.enabled`, `rojo.links.allowed`, `rojo.maySync`) are saved in Settings but never applied at runtime
- **Severity**: `high`
- **Location**: `v3/src/core/gateway.js:344,362`, `v3/src/rules/catalog/devices.js:14`, `v3/src/rules/catalog/machines.js`, `v3/src/rules/catalog/rojo.js`, `v3/src/machines/deviceLink.js:612-624`
- **What is wrong and why**: `gateway.js:344` wires `onRulesChanged` **only** to `playtests.playtests.rulesChanged()`. As a result, four rules marked `applies: 'immediately'` fail to take effect when changed in Settings:
  1. **`devices.allowLan`**: Read only once at startup (`gateway.js:362`). Although `deviceLink.js:613` explicitly supports closing/opening `servers.lan` when `devices.listen({ port, lan })` is called, `onRulesChanged` never calls it — turning LAN off leaves the LAN HTTP/WS device port open until restart.
  2. **`machines.enabled`**: Turning a machine off never calls `backend.stop({ disabled: true })` (its SSH/MCP child stays connected and running); turning a disabled machine on never calls `backend.start()`.
  3. **`rojo.links.allowed`**: Turning off `'lan'` or `'tailscale'` never drops or reconciles active Rojo leases using that link, leaving `rojo serve` bound to the LAN/Tailscale IP exposing source code until manually disconnected.
  4. **`rojo.maySync`**: Changing a machine's sync permission never triggers `rojo` to add/remove its reverse manager-port SSH tunnel.
- **How to reproduce** (verified live against `node v3/bin/demo.mjs --port 5755`):
  1. `POST /api/settings` `{ "rule": "machines.enabled", "scope": "machine", "target": "agent", "value": false }` → `200 OK`.
  2. `GET /api/status` → `agent` still reports `state: "connected"`.
  3. `POST /api/settings` `{ "rule": "devices.allowLan", "scope": "global", "value": false }` → `deviceLink.listen()` is never invoked.
- **Suggested fix**: In `gateway.js:344` `onRulesChanged`, re-sync `devices.listen({ port: devicePort, lan: rules.get('devices.allowLan') !== false })`, stop/start backends whose `enabled` state flipped, and have `rojo` reconcile tunnels and revoke leases whose link is no longer allowed by `rojo.links.allowed`.

### G5. Per-machine `tools.disabled` overrides fail when a tool is disabled globally, and are bypassed for feature tools taking `machine` instead of `target_studio_id`
- **Severity**: `high`
- **Location**: `v3/src/core/router.js:313,417,423-425,431-435`
- **What is wrong and why**: `tools.disabled` has `scopes: ['global', 'machine']` (a per-machine value overrides global, per `rules/registry.js` and Settings UI: "A machine can set its own"). Two bugs break this:
  1. `router.js:423` checks global `r.get('tools.disabled').includes(name)` unconditionally before checking per-machine `this.#offOn(machine)`, and `router.js:313` filters `tools()` by global `globalOff`. Thus enabling a globally disabled tool on one machine never works — it stays hidden from `tools/list` and refused on `tools/call`.
  2. `router.js:417` derives `machine` **only** from `args.target_studio_id`. Feature tools that accept `machine` (e.g., `open_place`, `open_test_copy`, `run_playtest`, `gateway_restart`) have `machine === undefined` at line 432, so per-machine `tools.disabled` is completely bypassed for them.
- **How to reproduce** (verified live against `node v3/bin/demo.mjs --port 5755`):
  1. `POST /api/settings` `{ "rule": "tools.disabled", "scope": "global", "value": ["execute_luau"] }` and `{ "rule": "tools.disabled", "scope": "machine", "target": "win", "value": [] }`.
  2. MCP `tools/list` omits `execute_luau`; MCP `tools/call` `execute_luau` on `win:<id>` returns `"Tool 'execute_luau' is disabled in Roblox Agent Gateway. (rule: Tools turned off)"`.
  3. `POST /api/settings` `{ "rule": "tools.disabled", "scope": "machine", "target": "agent", "value": ["open_place"] }`, then MCP `tools/call` `open_place` with `{ "machine": "agent", ... }` — bypasses `tools.disabled` and enters `open_place`'s handler.
- **Suggested fix**: In `router.js:313`, include a tool if any enabled machine has it enabled (`!this.#offOn(b.id).has(name)`). In `router.js:417-435`, check `machine = this.#machineOf(args.target_studio_id) ?? (typeof args.machine === 'string' ? args.machine : undefined)` and evaluate `rules.get('tools.disabled', machine ? { machine } : {})` once rather than gating on global first.

### G6. Rojo lease race: periodic plugin `report` prematurely releases a lease while `connect` is awaiting disconnect or tunnel setup
- **Severity**: `high`
- **Location**: `v3/src/features/rojo/sync.js:171-189` and `v3/src/features/rojo/pluginApi.js:174-178,207-224`
- **What is wrong and why**: Both `sync.connect()` and `pluginApi.connect()` call `claim()` (granting the lease to `target.fullId`) **before** awaiting `send(previous, 'disconnect')` and `links.prepare()` (which can take up to `ROJO_TUNNEL_UP_WAIT_MS` = 15 s or `ROJO_CONNECT_TIMEOUT_SECONDS` = 45 s), and only call `expectSync(target.fullId)` **after** those awaits (`sync.js:187`, `pluginApi.js:224`). Meanwhile, the gateway plugin in `target.fullId` posts `POST /api/plugin/report` every 3 s (`ROJO_GATEWAY_PLUGIN_REPORT_SECONDS`) with `connected: null`. At `pluginApi.js:174`, `!connected && held && !sync.isConnecting(target.fullId)` evaluates to `true`, immediately releasing the newly granted lease and calling `sync.changed()` (which stops the SSH tunnel `prepare()` is waiting on!).
- **How to reproduce**:
  1. Target a Studio running the gateway plugin (reporting every 3 s) on an SSH machine whose tunnel takes >3 s to come up (or during a takeover whose disconnect takes >3 s).
  2. Call `rojo_connect` (or `POST /api/plugin/connect`).
  3. While `connect()` is awaiting `disconnect` or `links.prepare()`, a periodic `POST /api/plugin/report` arrives with `{ connected: null }` → `pluginApi.js:175` releases the lease and tears down the tunnel before `expectSync()` is ever reached.
- **Suggested fix**: Call `expectSync(target.fullId)` immediately after `claim()` (before any `await`), and clear it in `failed()` / error branches as well as after connect completes.

### G7. SSH Add-machine lacks trust-on-first-use, conflates changed host keys with unknown hosts (advising user to trust a changed key), and still refuses Studio-less machines
- **Severity**: `high`
- **Location**: `v3/src/constants/machines.js:183,272` and `v3/src/machines/sshAdd.js:123,163-170`
- **What is wrong and why**: Per the owner's Batch 13 decisions (`gateway.md`, "the user's decisions" Batch 13 #2 & #3):
  - First-time SSH add should use trust-on-first-use (`StrictHostKeyChecking=accept-new`) and show the host key fingerprint, while **refusing** a changed host key with a clear warning. Instead, `MACHINES_SSH_OPTIONS` (`machines.js:183`) omits `StrictHostKeyChecking=accept-new`, and `MACHINES_SSH_FAILURES` (`machines.js:272`) lumps `REMOTE HOST IDENTIFICATION HAS CHANGED` together with unknown host keys under the same error message: `"Run ssh {user}@{host} here once to trust {host}."` — actively advising the user to trust a potentially MITM'd/changed host key.
  - Batch 13 #3 decided a machine without Roblox Studio should still be allowed to be added (with a warning), whereas `sshAdd.js:169` still hard-refuses it (`if (!found.studio) refuse(...)`).
- **How to reproduce**: Inspect `v3/src/constants/machines.js:183,272` and `v3/src/machines/sshAdd.js:169`, or call `POST /api/machines/ssh` against a mock runner returning `REMOTE HOST IDENTIFICATION HAS CHANGED` in stderr — the response tells the user `"Run ssh user@host here once to trust host."`.
- **Suggested fix**: Pass `-o StrictHostKeyChecking=accept-new` during SSH add (recording/showing the new host fingerprint), split `REMOTE HOST IDENTIFICATION HAS CHANGED` into its own high-severity refusal that never advises trusting the host, and allow `!found.studio` with a warning instead of refusing.

### G8. Observe-mode (`GATEWAY_MODE`) bypass on hub-local `POST /api/rojo/projects` (with `start: true`) and `DELETE /api/rojo/projects/:id`
- **Severity**: `high`
- **Location**: `v3/src/core/api.js:285-297`
- **What is wrong and why**: `api.js:89-92` states that starting/stopping Rojo servers is refused in observe mode (`full()`), and `POST /api/rojo/projects/:id/{start,stop,restart}` all use `full(...)`. However, `POST /api/rojo/projects` (`api.js:290`) uses `fullWhen(..., (req) => otherMachine(req.body?.machine))` and `DELETE /api/rojo/projects/:id` (`api.js:297`) uses `fullWhen(..., (req) => Boolean(R.remoteHost(req.params.id)))`. For a hub-local project (`machine` omitted/hub), `POST /api/rojo/projects` with `{ projectPath, start: true }` starts a real `rojo serve` process on the hub in observe mode, and `DELETE /api/rojo/projects/:id` stops/kills a running (e.g., adopted v2) local Rojo server in observe mode.
- **How to reproduce**: Run v3 in observe mode (`router.mode === 'observe'`) and send `POST /api/rojo/projects` with `{ "projectPath": "...", "start": true }` or `DELETE /api/rojo/projects/<id>` for a local project; `full()` does not trigger.
- **Suggested fix**: Gate `POST /api/rojo/projects` with `fullWhen(..., (req) => otherMachine(req.body?.machine) || req.body?.start === true)` and gate `DELETE /api/rojo/projects/:id` unconditionally with `full(...)` (or whenever the project is running/remote).

---

## Medium

### G9. Remote Rojo `scripts.check` breaks JSON parsing on ANSI escapes or control characters in Rojo logs
- **Severity**: `medium`
- **Location**: `v3/src/features/rojo/remote.js:79,117`
- **What is wrong and why**: `scripts.check` builds a JSON object inline in shell using `l=$(tail -n 1 "$d"/<log> | tr -d '"\\' | cut -c1-300)` and `answer({ ..., last: '\"$l\"' })`. It strips `"` and `\`, but does **not** strip ASCII control characters (`0x00–0x1F`) such as ANSI color escapes (`\x1b[32m`, emitted by `rojo serve`), `\r`, or `\t`. `JSON.parse()` in `extractResult()` (`remote.js:117`) rejects raw control characters inside JSON strings with `SyntaxError`, causing `check()` to throw and marking a healthy remote Rojo host as unreachable.
- **How to reproduce**: Have a remote Rojo log whose last line contains `\x1b[32mRojo server listening...\x1b[0m` or a tab/CR; run `remote.check(...)` → `JSON.parse` throws `SyntaxError: Bad control character in string literal`.
- **Suggested fix**: Pipe `l` through `tr -d '\000-\037"\\'` (or base64-encode `l` just like `b` on line 78 and decode in JS).

### G10. Partial upload approval via HTTP API fails the request instead of declining when screening already left out the other images
- **Severity**: `medium`
- **Location**: `v3/src/features/uploads/service.js:406-413,1299-1310`
- **What is wrong and why**: In `api.approve()`, line 1299 checks `if (left.length && left.length === files) return api.decline(id, { caller, reason });` to convert a "decline everything" approval into a decline. It only compares `declineImages.length` against total `files`, ignoring items already in `request.screenedOut`. If screening left out 1 of 3 images and an API caller approves with `declineImages: [1, 2]`, line 1299 is skipped, `queue.approve()` skips all 3 items, `summarize()` (`service.js:411`) throws `"All 3 failed"`, and the request ends in `state: 'failed'` ("Approved, but the upload failed") instead of `state: 'denied'`. (Note: the dashboard UI's `decisionOf()` in `v3/dashboard/views/uploads.js:90-95` avoids this by sending `/decline` when zero images are staged as approved, so this affects direct HTTP API callers.)
- **How to reproduce**: Create a 2-image upload request where image `0` is in `screenedOut`, then call `POST /api/uploads/requests/<id>/approve` with `{ "declineImages": [1] }`. Result: `state: "failed"` instead of `"denied"`.
- **Suggested fix**: Compute the union of existing `request.screenedOut` indexes and `left`, and call `api.decline()` when that union covers all `files` (`merged.size === files`).

### G11. Test copy `build()` + `prune()` can immediately delete a newly copied old `place_file` on Windows, and `.rbxlx` extension swap runs after the collision check
- **Severity**: `medium`
- **Location**: `v3/src/features/testCopies/copies.js:215-244`
- **What is wrong and why**:
  1. `fs.copyFileSync(source.file, out)` (line 241) preserves the source file's `mtime` on Windows. Immediately afterward, `prune()` (line 242) sorts files in `copyDir` by `mtime` descending and deletes everything past `TEST_COPIES_KEEP_ON_HUB` (10). If `copyDir` already holds 10 recent copies and an agent passes a `place_file` whose `mtime` is older than those 10, `prune()` immediately deletes `out` right before `copies.js:472/477` reads/stats it (`ENOENT`).
  2. Line 235 checks `naming.has(name) || fs.existsSync(path.join(copyDir, name))` using `.rbxl`, and **after** that (line 239) rewrites `.rbxl` → `.rbxlx`, bypassing both the `existsSync` collision check and the `naming` reservation for `.rbxlx` files.
- **How to reproduce**: Populate `copyDir` with 10 `.rbxl` files touched today, then call `open_test_copy` with a `place_file` whose `mtime` is from yesterday; `fs.copyFileSync` preserves yesterday's `mtime`, `prune()` deletes `out`, and delivery fails with `ENOENT`.
- **Suggested fix**: Determine the `.rbxl`/`.rbxlx` extension before line 234's collision loop, and touch `out`'s mtime (`fs.utimesSync(out, nowDate, nowDate)`) or exclude `out` from `prune()`.

### G12. Missing dashboard UI for Roblox Accounts (`Settings > Accounts`) and stale Settings caption for alpha bleeding
- **Severity**: `medium`
- **Location**: `v3/dashboard/views/settings.js:17-41`, `v3/src/constants/uploads.js:707`, `v3/src/features/uploads/service.js:353`
- **What is wrong and why**:
  1. The backend exposes full `/api/accounts` routes (`api.js:379-383`) and `UPLOADS_TEXT_CREDENTIAL_FIX` (`v3/src/constants/uploads.js:707`) directs the user to `"Fix it on the Settings > Accounts tab and approve again."`, yet `v3/dashboard/views/settings.js` has no `accounts` page and nothing in `v3/dashboard/` calls `/api/accounts`. Users have no way in the v3 dashboard to add/activate/verify Roblox accounts or Open Cloud keys/cookies (a v2 parity gap).
  2. `v3/src/features/uploads/service.js:353` shows an upload banner saying `"Turn this off in Settings > Uploads"`, referring to PNG alpha bleeding (`UPLOADS_IMAGES_BLEED_ALPHA`), which was converted to a fixed constant and is no longer a setting in Settings > Uploads.
- **How to reproduce**: Open Settings in the dashboard (`#/settings`) — there is no Accounts tab, and under Uploads & screening there is no alpha-bleeding toggle.
- **Suggested fix**: Add the Accounts management section/page to `v3/dashboard/views/settings.js` (wired to `/api/accounts`), and remove `"Turn this off in Settings > Uploads."` from the banner text at `service.js:353`.

### G13. `app.launchAtLogin` is editable and saved in Settings per machine, but never read anywhere in `v3/src/`
- **Severity**: `medium`
- **Location**: `v3/dashboard/views/settings.js:45`, `v3/src/rules/catalog/app.js:10-16`
- **What is wrong and why**: Every machine's Settings page displays the `"Start at login"` switch (`app.launchAtLogin`) and persists changes to `rules.json`, but no code in `v3/src/` reads `app.launchAtLogin` or hooks it to OS login-item registration (Electron shell is not yet ported into `v3/`). Toggling it in Settings silently does nothing.
- **How to reproduce**: Grep `v3/src/` for `app.launchAtLogin`: it appears only in `src/rules/catalog/app.js` and comments in `src/constants/app.js`.
- **Suggested fix**: Wire `app.launchAtLogin` to Electron's `app.setLoginItemSettings` (and device-app login item) when the desktop shell lands, or hide/mark it unavailable until the shell is wired.

### G14. Transfer `runLuau` routes internal housekeeping scripts through `router.call()`, polluting Activity and resetting test-copy idle timers
- **Severity**: `medium`
- **Location**: `v3/src/features/transfer/index.js:236`
- **What is wrong and why**: `runLuau` falls back to `router.call(EXECUTE_LUAU, ...)` instead of `router.forward(EXECUTE_LUAU, ...)`. Every internal transfer script (`check.luau`, `upload.luau`, `download.luau`, inline chunks) therefore records fake agent `execute_luau` calls in Activity/History, counts toward `activeCalls`, and fires `hooks.touch()` resetting test-copy idle-close timers — violating the documented rule in `v3/src/core/router.js` and `v3/README.md` that internal gateway Luau uses `router.forward()`.
- **How to reproduce**: Call `copy_instance`, `paste_instance`, or `insert_instance` on a live/mock gateway and inspect `GET /api/activity` — internal `execute_luau` calls appear as agent tool calls.
- **Suggested fix**: Change `router.call(EXECUTE_LUAU, ...)` to `router.forward(EXECUTE_LUAU, ...)` at `v3/src/features/transfer/index.js:236`.

### G15. Device link runtime resilience & resource leaks (unhandled server error, stale reconnect promise, child/map leaks, non-atomic pairing)
- **Severity**: `medium`
- **Location**: `v3/src/machines/deviceLink.js:471-474,590`, `v3/src/machines/backend.js:163,260-283`, `v3/src/devices/client.js:178-199,229-261`, `v3/src/machines/pairing.js:140-143`
- **What is wrong and why**: Four related issues in the newly added device-link stack:
  1. **Unhandled HTTP server `'error'` event** (`deviceLink.js:590`): `listenOn()` attaches only `server.once('error', ...)`, leaving no `'error'` listener after the server starts listening (unlike `relay.js:96`). Any post-bind socket/server error becomes an uncaught EventEmitter error crashing Node.
  2. **Stale `backend.connecting` promise on rapid device reconnect** (`backend.js:163,260-283`, `deviceLink.js:471-474`): When a device reconnects while a previous `backend.connect()` attempt is still in flight, `closeSession` triggers `markDown()`, which does **not** clear `this.connecting`. `deviceLink.js:473` then calls `backend.connect()`, which returns the old failing `this.connecting` promise instead of connecting on the new session.
  3. **Child process & memory leaks in device client** (`devices/client.js:178-199,229-261`): Concurrent `mcp.open` calls can both pass `await closeMcp()` and spawn two `StudioMCP` child processes, leaking the first; failed/abandoned `host.writePlaceChunk` or 0-byte `host.readCapture` leaves buffers in the `uploads`/`reads` Maps until the WebSocket disconnects.
  4. **Non-atomic pairing** (`pairing.js:140-143`): `pending` is cleared and `registry.add()` persists the machine to disk **before** `await auth.issueDeviceToken(id)`. If token storage fails (e.g., OS keychain error), an orphaned, unreachable machine record remains persisted while the pairing code is gone.
- **How to reproduce**: Code inspection / unit test invoking each path (e.g., emit `'error'` on `servers.local` after `listen()` resolves; invoke `backend.connect()` while a previous connect promise is pending after `markDown()`).
- **Suggested fix**: Attach persistent `server.on('error', ...)` in `listenOn()`; clear `this.connecting` when `markDown()` advances `generation` (or serialize `connect()`); serialize `openMcp` and clean up `uploads`/`reads` on error/empty-read; issue the token or roll back `registry` if `issueDeviceToken` throws.

### G16. Path traversal edge case (`".."`) in recording folder name sanitization
- **Severity**: `medium`
- **Location**: `v3/src/features/images/recordings.js:127-128`
- **What is wrong and why**: When `folderFrom` has `<= 1` path segments, `folderName` falls back to `String(parsed.recording_id || ...).replace(/[^\w.-]/g, '')`. Because `.` is allowed in the character class, a `recording_id` of `".."` (or `"../../..."` whose slashes are stripped to `".."`) produces `folderName = ".."`, causing `path.join(dir, folderName)` to resolve to the parent `dataDir` instead of a subdirectory under `recordings/`.
- **How to reproduce**: Return a `video_capture` stop result with `{ recording_id: "..", artifacts: { video: "clip.mp4" } }` — `folderName` becomes `".."` and files are written into `dataDir` outside `recordings/`.
- **Suggested fix**: Reject `.` and `..` (or replace leading dots / verify `isInside(dir, outDir)` before writing).

---

## Low

### G17. `gateway_status.activeCalls` omits all non-Studio calls because `router.clients.activeCalls` is not wired into `status`
- **Severity**: `low`
- **Location**: `v3/src/core/gateway.js:281-295` and `v3/src/features/status/index.js:54-61`
- **What is wrong and why**: `status/index.js:55` supports an `activeCalls` dependency to return all in-flight calls from the router, falling back to Studio-level `busy` counters when omitted. `gateway.js:281-295` never passes `activeCalls: () => router.clients.activeCalls()`, so long-running non-Studio calls (`open_test_copy`, `run_playtest`, `upload_*`, `rojo_connect`) never appear in `gateway_status.activeCalls`.
- **How to reproduce**: Call `gateway_status` while an `upload_images` or `run_playtest` call is in flight; `activeCalls` is empty unless a Studio tool is also running.
- **Suggested fix**: Pass `activeCalls: () => router.clients.activeCalls()` into `createStatus` in `v3/src/core/gateway.js:283`.

### G18. Activity Playtests card mislabels paired-app (`device`) machines as `"This PC"`
- **Severity**: `low`
- **Location**: `v3/dashboard/views/activity.js:311`
- **What is wrong and why**: `activity.js:311` renders the machine link badge as `m.reach?.kind === 'ssh' ? 'SSH' : 'This PC'`, omitting the `'device'` case (whereas `devices.js:25` renders `'App'`). Any machine paired by code that runs playtests is shown as `"This PC"` on the Activity > Playtests card.
- **How to reproduce**: Pair a machine by code (or inspect `studio-imac` in demo mode after enabling playtests on it) and open `#/activity#playtests`.
- **Suggested fix**: Render `m.reach?.kind === 'ssh' ? 'SSH' : m.reach?.kind === 'device' ? 'App' : 'This PC'`.

---

## Areas Not Reached / Not Verified
- **Real desktop/Electron shell & installers**: No Electron main/preload/tray implementation exists in `v3/` yet, so tray menus, native notifications, auto-updater, and OS keychain (`safeStorage`) live behavior were not tested (only `v3/src/secrets/os.js` and `file.js` were audited statically).
- **Live browser rendering / interactive DOM testing**: Dashboard JS and CSS were audited statically and verified via HTTP/API probes against `demo.mjs`, but not rendered in a live browser (so layout overflow, keyboard focus edge cases, or SVG wire geometry were not visually tested).
- **Real OS/network integrations**: Real Roblox Studio processes, real SSH hosts, Tailscale networking, real Open Cloud / Roblox cookie calls, and real `codex` CLI execution were excluded per read-only / mocks-only constraints.
- **v2 migration (`v3/src/import/v2.js`) against real v2 data files**: `v3/src/import/v2.js` was read statically, not run against a production v2 config/accounts snapshot.
- **Concurrent worker edits**: Another worker had 26 modified files and several untracked files (`v3/src/devices/`, `v3/src/machines/deviceLink.js`, `v3/src/features/rojo/plugin/`, `pluginApi.js`, `remote.js`) in progress; line numbers and behaviors reflect the working tree at the end of this review.
