# Scripted playtests (`run_playtest`)

One tool call runs a game's whole scripted check: a test copy (a warm one when it still holds the latest place, else a fresh one through the test-copies feature, named by the run's intent or label `PLAYTESTS_SCRIPTED_RUN_LABEL`), the test harness and tests written in from the repo on disk, units in Edit, then a turn in the playtest queue, Play, the suites through the harness, console errors, Play stopped and the copy closed or kept warm. Suites can be spread over up to `PLAYTESTS_SCRIPTED_MAX_COPIES` copies at once (`copies: n`), but only over copies that can start now (`PLAYTESTS_SCRIPTED_SPLIT_ONLY_INTO_FREE_SLOTS`): while anyone waits in line, all of a game's suites go into one copy, else into no more copies than scripted slots are free; a copy given several copies' suites runs each copy's share in a fresh Play session of its own, one after another (Play stopped and started between them, each with its own `PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS`; units still run once in Edit first), so suites that keep state stay as far apart as in separate copies, and the answer says so with `packed: true` and `packed_note` (`PLAYTESTS_SCRIPTED_PACKED_TEXT`). `report: true` writes a release-check report (`.md` and `.json`) to the folder the `playtests.scripted.reportDir` setting names (empty: `release-checks` in the gateway's data folder, `PLAYTESTS_SCRIPTED_REPORT_DATA_SUBDIR`). v2: `lib/scripted-playtests.js`.

**Background runs (`async`, default true: `PLAYTESTS_SCRIPTED_ASYNC_DEFAULT`).** The call answers as soon as the run's first copy is queued or opening, with `{ok, run, state, doing, copies, next}`; `next` (`PLAYTESTS_SCRIPTED_COLLECT_TEXT`) says how to collect it. A run that ends before any copy (no harness, no tests) answers whole. `result_of: '<run id>'` waits up to `PLAYTESTS_SCRIPTED_RESULT_OF_WAIT_MS` (45 s) for the run to end, relaying its progress to that call's keep-alive, and answers the result, or the state again: `queued`, `opening` or `running`, with `doing` (each copy's latest line, such as the suites playing). `async: false` waits for the whole run in the call, as before. A pending update waits for background runs by name (`detached()`, the router's `playtestsRunning`), and never turns away or waits for a collect call (`APP_UPDATE_LETS_COLLECTS_THROUGH`). The gateway can't tell callers when a run ends: MCP over its stateless endpoint has no stream to push on, and a call names no T3 thread.

**The line for a copy.** A run waits its turn, first come first served, with no give-up: for a scripted slot (`PLAYTESTS_SCRIPTED_MAX_COPIES`; a slot that frees passes straight to the first run in line), for the open chain (one scripted launch at a time, `PLAYTESTS_SCRIPTED_OPEN_GAP_MS` apart; the next copy's turn comes once the previous one is launched, not connected: `PLAYTESTS_SCRIPTED_OPEN_CHAIN_UNTIL_LAUNCHED`, through the launcher's `onLaunched`), then in the test copies' own line for room on the Mac (`PLAYTESTS_SCRIPTED_WAIT_FOR_ROOM`, `TEST_COPIES_ROOM_FIRST_COME_FIRST_SERVED`). While it waits, its progress line and its state answer give its place in the whole line and an estimated wait (`queue: {position, estimatedWaitSeconds}`): whole rounds of `PLAYTESTS_SCRIPTED_MAX_COPIES` copies, each as long as the last `PLAYTESTS_SCRIPTED_ESTIMATE_SAMPLES` copies held their slot (`PLAYTESTS_SCRIPTED_ESTIMATE_DEFAULT_SECONDS` before any). A run still in line with no copy ends when an update starts waiting, wherever it waits. gateway_status's `runPlaytest.inLine` counts the line.

A run never stops because its caller went away: it finishes, closes its copies and keeps its answer. While it runs, the call's keep-alive (`NETWORK_MCP_KEEPALIVE_MS`, `src/core/keepAlive.js`) says `<run id>: <what it is doing>` every 20 s, with the report's path when `report: true` (the name is fixed when the run starts, and the report is written even when the run breaks). The answer carries `run` too. `result_of: '<run id>'` or `'last'` (your session's newest run of `project`) answers with that run's result instead of starting one, or `state: 'running'` while it goes on. The last `PLAYTESTS_SCRIPTED_RECENT_RUNS` runs and their answers are kept in `<data>/playtest-runs.json` (`PLAYTESTS_SCRIPTED_RUNS_FILE`), so `result_of` still finds them after the gateway restarts. A run still going when the gateway stopped comes back as failed, saying it was cut off by the restart and to re-run it. A run that isn't kept says it ran before the last restart or is too old, and to re-run it. When an update starts waiting to stop the app (npm run update), a run still queued for its first copy slot ends at once with "The gateway is updating; nothing ran. Re-run in a few minutes." (`PLAYTESTS_SCRIPTED_QUEUED_END_ON_UPDATE`), so the update waits only for runs already in a copy. The update itself gives up after `APP_UPDATE_WAIT_MAX_MS` (10 min). A copy that opened but did not connect in time is closed at once.

`clip: true` records the first copy's suites with Studio's own `video_capture`, sent through the router, so the recordings hook copies the clip to `<data>/recordings/<id>/` on the hub exactly as for an agent's own `video_capture` (Studio clears its capture folder later). `clip` in the answer and the report is that hub path. A clip the hub could not copy keeps the machine's path, and the copy's `clip_warning` (in the report too) says why. Play starting in a Studio empties its machine's capture folder as its Client loads, deleting every recording in progress in the other Studios there. Studio then logs "Failed to rename MCP capture" and the stop answer names files that never exist (2026-12-05: CarPack's and Jungle Base Guns' clips, each wipe within a millisecond of another copy's Play start). So `RECORDINGS_HOLD_PLAY_STARTS` makes `start_stop_play` wait while a recording runs in another Studio on its machine (up to `RECORDINGS_HOLD_MAX_MS`), and a recording wait while Play is starting in another Studio there, plus `RECORDINGS_PLAY_START_SETTLE_MS`. Launches don't empty it. A file already gone says `RECORDINGS_WIPED_TEXT`.

- `index.js`: the tool, the copy slots and open gap, one run, the recent-runs list.
- `harness.js`: finds the harness and tests on disk, builds the Luau, summarises and writes the report.
- `luau/*.luau`: the Studio code. `--@include <name>` pulls in a fragment, and `__NAME__` placeholders are filled with quoted literals or constants.

The harness contract: a game keeps its harness in folders named `PlayTest` (`PLAYTESTS_SCRIPTED_LAYOUT_HARNESS_FOLDER`) anywhere under its repo's `src`, up to `PLAYTESTS_SCRIPTED_LAYOUT_SEARCH_DEPTH` deep; the server one holds `Service.lua` (with `Units` and `Suites`), the client one `Controller.lua` and `Runner.lua` (with `Suites`). `findHarnessDirs` takes the shallowest, then by name. In the game, the harness talks through `ReplicatedStorage.PlayTest` and marks the test player ready with `PlayTestReady`. These are documented constants in `src/constants/playtests.js` (`PLAYTESTS_SCRIPTED_LAYOUT_*`, `PLAYTESTS_SCRIPTED_PROTOCOL_*`); none names anyone's own folders (the user's Framework games keep theirs at `src/Common/Server/Services/Core/PlayTest` and `src/Common/Client/Controllers/Core/PlayTest`, which the search finds).

Every hold, skip and close is a Decision naming its constant:
- waiting for a copy slot: `PLAYTESTS_SCRIPTED_MAX_COPIES`
- the gap between copy launches: `PLAYTESTS_SCRIPTED_OPEN_GAP_MS`
- a harness that never got ready: `PLAYTESTS_SCRIPTED_BOOT_TIMEOUT_MS`
- suites that never answered: `PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS`
- each copy closed, kept warm, or not reused: `PLAYTESTS_SCRIPTED_KEEP_WARM_MS`
- a copy handed straight to the next run of the same game in line: `PLAYTESTS_SCRIPTED_WARM_HANDOFF`
- suites put in fewer copies than asked: `PLAYTESTS_SCRIPTED_SPLIT_ONLY_INTO_FREE_SLOTS`
- a suite asking for more clients than allowed: `PLAYTESTS_SCRIPTED_MAX_CLIENTS`
- a multi-client copy waiting for its slots: `PLAYTESTS_SCRIPTED_MULTI_CLIENT_SLOTS`
- test Studios a multi-client test left behind, ended: `PLAYTESTS_SCRIPTED_MULTI_CLIENT_EXIT_GRACE_MS`

**Warm copies.** A run's copy may stay open for the next run of the same game, up to `PLAYTESTS_SCRIPTED_KEEP_WARM_MS` (5 min) unused. It keeps its scripted slot and its place under the Mac's cap (`testCopies.maxPerMachine`). It is reused only when a fresh copy would be made from the very same place file (`PLAYTESTS_SCRIPTED_WARM_SAME_SNAPSHOT_ONLY`): before each reuse `copies.placeState(project)` saves the hub's Studios of the place and fetches its latest saved version as `open_test_copy` does, and its sha256 hash must match the one in the warm copy's `snapshot.sha256`. A changed place, a hub Studio that could not be saved, or a failed check closes it and opens a fresh copy in the same slot; so does a warm copy that no longer takes the tests. It is also closed at once when any run or copy waits in line (`makeRoom`, which test copies' claim calls for `open_test_copy` too), when an update starts waiting, after `PLAYTESTS_SCRIPTED_WARM_MAX_RUNS` runs (units run in its Edit data model), when the run broke or its harness never answered, and when the gateway stops. Only a run on the same emulated device and orientation reuses it. The harness and tests are written in from disk every run. **Handed on (`PLAYTESTS_SCRIPTED_WARM_HANDOFF`).** With runs waiting in line for a slot, a run's copy is not kept but goes, slot and all, straight to the first of them that runs the same game on the same device and orientation, which checks the place as above before using it; the same limits apply (`PLAYTESTS_SCRIPTED_WARM_MAX_RUNS`, a broken run, an update waiting). That skips the line for the same game, so a run of another game may be passed over at most `PLAYTESTS_SCRIPTED_WARM_HANDOFF_MAX_PASSED` times; after that the copy closes and its slot goes to the front. The answer says `kept_warm: [target_studio_id]`, `handed_on: [target_studio_id]` and `copies[].warm: 'reused'`; gateway_status's `runPlaytest.warm` counts them and `scripted.warm()` lists them.

**Multi-client suites.** A suite with a `-- clients = 2` line (in either half; `PLAYTESTS_SCRIPTED_CLIENTS_LINE`), or every suite of a run given `clients: 2`, plays with a server and that many clients (at most `PLAYTESTS_SCRIPTED_MAX_CLIENTS`) through Studio's `StudioTestService:ExecuteMultiplayerTestAsync`, each suite in a test of its own, in its own copy, never packed with other suites. The copy's Edit gets a coordinator Script (`multi-server.luau`, idle unless the test's args carry `PLAYTESTS_SCRIPTED_MULTI_CLIENT_ARGS_KEY`) and a LocalScript (`multi-client.luau`); the server waits for every client to be ready, numbers them by name with the `PlayTestClient` attribute (`PLAYTESTS_SCRIPTED_CLIENT_NUMBER_ATTRIBUTE`), then, when the harness's server module has `RunSuites` (a Framework `PlayTestService:RunSuites(names, players, clientAPI)`, which pairs the halves itself with `t.syncHalf`), calls it with the numbered players, client 1 first, reading its `Client1` sides as `Client 1`; otherwise it runs the client halves on every client (side `Client <n>`) through the harness's `ClientAPI` and the server halves with `t.clients`, `t.players()`, `t.player()`/`t.client(req)` (client 1), `t.observer()`/`t.observerClient(req)` (client 2) and `t.clientOf(n, req)`, then hands the report back through `EndTest`, which Edit polls (`multi-poll.luau`). Lines read `[Server]`, `[Client 1]`, `[Client 2]`. A 2-client test adds three Studios (a server and two players, children of the copy's Studio), so the copy takes `PLAYTESTS_SCRIPTED_MULTI_CLIENT_SLOTS` scripted slots, is never kept warm or handed on, and its server and players count against the Mac's test-copy cap (`TEST_COPIES_COUNT_PLAY_PROCESSES`). Play-start holds (warm-up, recordings) apply as for `start_stop_play` (`playtests.play.guardedStart`). When a test ends, hangs or times out, test Studios still alive after `PLAYTESTS_SCRIPTED_MULTI_CLIENT_EXIT_GRACE_MS` are ended by parent pid (`copies.stopPlayChildren`), and closing any Studio on the Mac ends its test Studios first (`STUDIO_CLOSE_ENDS_PLAY_CHILDREN`). No clips or emulated devices in multi-client tests.

**Wire meter.** A multi-client suite with a `-- wire = true` line (`PLAYTESTS_SCRIPTED_WIRE_LINE`) is metered: Stats.Network's byte counters need plugin capability, so the gateway runs the sampler (`wire-sample.luau`, after Jungle Base's Docs/TwoClient.md) in each client's own Studio through execute_luau, finding the test's server and client Studios in the Studio list (`studios.list()`, the copy's `playSessions`). The test's server and the gateway keep in step through the Workspace attribute `GatewayWire` (`PLAYTESTS_SCRIPTED_WIRE_STATE_ATTRIBUTE`): the server sets "ready" once the clients are numbered and waits up to `PLAYTESTS_SCRIPTED_WIRE_WAIT_SECONDS` for "go" (else the suites run unmetered); after the suites it sets "done", the samplers close their last row, the gateway reads every client's rows and sets "collected", and the test ends. Samples (every `PLAYTESTS_SCRIPTED_WIRE_SAMPLE_SECONDS`) are cut into rows on the Workspace attribute `BenchPhase`; the `PLAYTESTS_SCRIPTED_WIRE_BURST_SECONDS` after each bump of `BenchMoved` (and after the start) count as a burst. The answer's `wire` holds one line per client and phase: `[Client 1] NetTest Street 42.0s: steady rx 3.2 KB/s, tx 0.8 KB/s over 38.5s; burst rx 120.0 KB, tx 4.0 KB in 3.0s; peak 45.1 KB/s at +12.5s`, plus a line saying why when a test ran unmetered. No bars are judged: a game holds the numbers to its own.

**Manual suites.** A suite with a `-- manual` line (`PLAYTESTS_SCRIPTED_MANUAL_LINE`) runs only when the run's `suites` names it; a suites 'all' pass (and project 'all') leaves it out, and the answer says `manual_skipped: [...]` with `manual_note` ("1 manual suite skipped: NetTest (it runs only when named in suites)"), as does the release-check report.

`injectHarness(project, target)` writes the same harness and tests into a copy that is already open, for open_test_copy's `harness: true`; it never throws (`{ok, units, suites, note}` or `{ok: false, error}`).

## Wiring (for `src/core/gateway.js`)

Done (2026-12-04) in `src/core/gateway.js`; covered end to end by `test/gateway-wiring.test.mjs`.

Create it after test copies, launch and playtests:

```js
import { createFeature as createScripted } from '../features/scripted/index.js';

const scripted = createScripted({
  ...ctx,
  deps: {
    testCopies,                                   // the feature: copies.open(args, callCtx) is called with {project, purpose: <run label>, wait_seconds}
    playtests,                                    // the feature: its wait_for_playtest and start_stop_play tool handlers are called
    closeStudio: (args) => L.closer.close(args),  // close_studio's work for each copy
    projects: deps.projects ?? NO_PROJECTS,       // find(q) -> {project} | {error}; list() -> [{id}] is needed for project 'all'
    forward: (name, args, o) => router.forward(name, args, o),  // execute_luau, video_capture (set_emulated_device is the playtests feature's tool)
    ...(deps.sleep ? { sleep: deps.sleep } : {}),
    ...fd.scripted,
  },
});
```

- Add `scripted` to the `features` list (tools, `stop()`) and to `features: {...}` in the returned gateway. Add `'scripted'` and `'status'` to `GatewayDeps.features`.
- `stop()` closes any copy a run still has open, waiting at most `PLAYTESTS_SCRIPTED_SHUTDOWN_WAIT_MS`. It has no `start()`.
- **Per-call time limits:** each execute_luau call passes its own limit as `forward(name, args, {timeoutMs})`. Examples: the unit run's `PLAYTESTS_SCRIPTED_UNIT_TIMEOUT_MS` is 120 s, and the inject's `PLAYTESTS_SCRIPTED_INJECT_TIMEOUT_MS` is 60 s. v2 sent these with `callDirect(..., {timeoutMs})`. `router.forward` honours it (capped at `HEALTH_FORWARD_TIMEOUT_MAX_MS`), so the unit run gets its 120 s, not `health.callTimeoutMs`.
- `gateway_status` shows `scripted.summary()` as `runPlaytest`: `{running, maxCopies, runs, inLine, warm}` (see `features/status/README.md`).

## Recent runs: `GET /api/playtests` → `testRuns`

In `src/core/api.js`, replace `testRuns: []` with `testRuns: scripted.runs.list()`. The list is newest first, holds at most `PLAYTESTS_SCRIPTED_RECENT_RUNS` runs, and includes running ones:

```js
{
  id: 'run_1a2b3c4d',
  label: 'run_playtest Game',            // also the copies' purpose and the queue label
  project: 'Game',                       // or 'all'
  state: 'running' | 'passed' | 'failed' | 'untested',
  startedAt: ISO, finishedAt: ISO | null, seconds: number | null,
  intent: string | null,                 // the call's intent
  copies: ['agent:1a2b', ...],           // target_studio_ids it opened
  games: [{ project, ok, untested?, units: {passed, failed} | null, suites: {passed, failed} | null, failures: ['FAIL Hud > shows timer [Client] (0.5s): ...'], error? }],
  report: { markdown, json } | null,     // paths on the hub when report: true
}
```

Every run also writes two Activity events (`type: 'run-playtest'`): one when it starts and one when it ends.
