# Test copies

`open_test_copy` makes a private copy of a game for one agent to playtest in: it saves the hub's open Studios of that place (`TEST_COPIES_SAVE_HUB_STUDIOS_FIRST`; only those the status reports idle or busy, `TEST_COPIES_SAVE_ONLY_STATUSES`, wired as `deps.studioStatus`), downloads the place with the active account (`TEST_COPIES_DOWNLOAD_ACCOUNT`), asks the Rojo feature whether the project's sync is live in those Studios (`TEST_COPIES_WARN_STALE_CODE`, wired as `deps.syncCheck`; if not, the answer's `warning` says the copy may have old code), gives the file a unique dated name, delivers it to the machine `src/core/playtestPick.js` picked, and opens it there through the launch feature's `open_place`. Once the copy is open, it gets one Rojo sync of the project's files (`TEST_COPIES_ROJO_SYNC`, wired as `deps.copySync`, the Rojo feature's `copySync`): the copy is a guest beside the project's holder (no lease taken or moved, the holder's window never asked), reached on the host or through a tunnel over its machine's app (`TEST_COPIES_ROJO_SYNC_LINKS`), with the copy's source place for Rojo's place check (the plugin's `copyOf`; the copy keeps PlaceId 0, two-way off), then disconnected. The answer's `rojo_sync` says how it went: synced (its `code` then names the files' time and commit, and the stale-code warning and `stale_source` go), skipped (the project's Rojo server is not running; nothing is started for a copy), or the error, which leads the `warning` (`TEST_COPIES_ROJO_SYNC_FAILED_TEXT`) and sets `stale_source`. `TEST_COPIES_ROJO_SYNC_EVERY_COPY` off syncs only copies the stale-code check warned about. With `harness: true` it then writes the game's PlayTest harness and tests in from disk, as run_playtest does (the scripted feature's `injectHarness`, wired as `deps.injectHarness`), so a playtest driven by hand has the Runner; the answer's `harness` says what went in, and a failure is a `warning` (the copy stays open). Sweeps close copies agents left behind. v2: `lib/test-copies.js`.

**Copy names.** A copy is `<project slug>-[n-]<yyyymmdd>-<hhmmss>.v3.rbxl` (`TEST_COPIES_FILE_NAME`, `TEST_COPIES_FILE_ENDING`). v2 writes its copies to the same machine folders (`~/.rag/places`, `%LOCALAPPDATA%\RAG\places`) as `<slug>-<stamp>.rbxl`, and its slugs never contain a dot, so `isTestCopyFile` (`TEST_COPIES_RECOGNISE_PATTERN`) never matches a v2 copy: no sweep, count, close or hub prune here ever takes one. v2's pattern doesn't match v3's names either.

**Observe mode.** While the gateway only watches (`router.mode !== 'full'`, `tools.GATEWAY_MODE`), nothing here makes, closes or deletes a copy: `start()` does not start the sweep timers, `sweep()`/`closeIdle()`/`closeCopy()`/`open()` stand down, and every place host the launch feature hands out refuses `launch`, `stopStudio` and `writePlace` (`src/features/launch/observe.js`). Each kind of skip is one Decision naming `tools.GATEWAY_MODE` per run.

**The pre-copy save** (`copies.saveFirst`, `HubSave`): before a copy takes or waits for room, the hub's Studios of the place (and the sync holder, `testCopies.saveSyncHolder`) are saved; open_test_copy runs it inside `open()` before `claim()`, run_playtest starts it while its run waits in line and passes it as `callCtx.saved`. Saves to one Studio run one after another (a save asked while one there is queued shares it); different Studios save at once. Each Studio gets a quick check first (`TEST_COPIES_HUB_SAVE_PROBE_FIRST`, `health.probeTimeoutMs`): no answer is `NotAnswering`, never a save that waits out `testCopies.hubSaveTimeoutSeconds`. The answer's `hub_save` is `saved`, `none_open` (nothing to save, no warning), `failed` (the copy runs from Roblox's last save and warns, `TEST_COPIES_SAVE_HUB_STUDIOS_FIRST_TEXT`) or `no_place`, with each window's status, seconds and reason.

**The pipeline log** (`<data>/logs/playtest-pipeline.jsonl`, `deps.pipelineLog`): one `hub-save` line per window and per save, one `download` line per download (place, route, the location's host and path, a hash of the whole address, the bytes' sha256, size, seconds), a `slot` line with `holder: 'opening'` per copy (making it to its window connecting) and `holder: 'hand'` when an open_test_copy copy closes or goes (its opening and open seconds). Passive: nothing reads it back.

Every copy records its **purpose**: the agent's `purpose` argument, else the call's `intent` (`src/core/testCopy.js` `purposeFrom`). The router strips `intent` before a tool runs, so the integrator must pass the raw call to the handler: `handler(args, { intent, rawArgs })`.

## The list of copies (for the Devices map)

```js
const testCopies = createFeature(ctx);   // src/features/testCopies/index.js
testCopies.copies.list();                // ListedCopy[], oldest first
testCopies.copies.byTarget('agent:1a2b'); // one ListedCopy, or null
testCopies.copies.testCopyOf('agent:1a2b'); // {machine, file, pid, purpose} for any window the gateway opened on a copy file, or null
```

`ListedCopy` is the `TestCopy` record from `src/core/testCopy.js` plus a state:

| Field | Meaning |
|---|---|
| `target` | the window's `target_studio_id` once it is listed (`''` before) |
| `machine` | where it runs |
| `file` | the copy's place file on that machine |
| `pid` | its Studio process, when known |
| `placeId` | the game it copies (as a string), when known; the Devices map's project key |
| `project` | the Rojo project it was made for; none for a reference copy (`TEST_COPIES_REFERENCE_NO_PROJECT`), whatever project its call named |
| `purpose` | its name for people, e.g. "Edge cleanup verify"; `null` when the agent gave neither a purpose nor an intent |
| `kind` | `test`, or `reference` for a copy of a `place_file` that isn't one of the project's own places (`TEST_COPIES_REFERENCE_COPIES`: not in the project's folder, and its name says neither the project nor a place it serves), or of any `place_file` opened without naming a project (`TEST_COPIES_REFERENCE_NO_PROJECT`). The Devices map shows a reference copy as a Studio window, outside the test-copy count; `testCopies.maxPerMachine` still counts it, and agents may Play in it |
| `reference` | a reference copy's name, from its place file ("Pt 2 Build the Pyramid"); its copy file is named after it too |
| `openedAt` | ISO time it was made |
| `lastUsedAt` | ISO time of the last tool call on it (the idle clock) |
| `state` | `built` (made with `open: false`), `starting` (launched, not listed yet), `open` (listed and connected) |

**Places no copy is made of** (`playtests.placesAgentsCantPlaytest`, "Places agents can't playtest", one list for every machine that only the user changes). open_test_copy (every kind, `open: false` too) and run_playtest refuse a listed place before anything is saved, downloaded or waited for: the place asked for, the one a place file is named for, or any copy of a project that serves only listed places (`bannedPlace`). A copy that waits, for room or for its launch turn, is refused too once its place is listed (a ticket answers the refusal). run_playtest `all` leaves such a project out and says why in `left_out` and its report. Agents may not start Play in a window of one either (playtests/agentPlay.js `placeRefusal`). A copy that is already open is left alone, and open_place still opens the place.

Copies whose window closed, or never connected, drop out of the list, and so does an opened copy whose launch record is gone (pruned, or the launch never started) once it is no longer being made. A copy whose window leaves its machine's Studio list without close_studio (it crashed, or someone closed it by hand) ends at once: the integrator calls `testCopies.copies.windowGone(target_studio_id)` from the studios feature's `onGone`, which settles its launch 'closed', drops it from the list and frees its `testCopies.maxPerMachine` slot. A copy that ended while nothing watched (the gateway was down) is caught by the next sweep. A copy still starting when the gateway restarted is picked up by the next process: each sweep first calls `launcher.resumeLeftover()` (`STUDIO_LAUNCH_RESUME_AFTER_RESTART`), which watches the launches an earlier process left unfinished once their machine is connected, so the window is adopted when it connects, and a copy that never connects is closed (`TEST_COPIES_CLOSE_ABANDONED`). A process still running behind a gone window still counts in the live check, and the stray sweep closes it. A copy that has picked its machine but is not built and delivered yet (no file) is not on the list; `beingMade()` lists those (state 'starting', target and file empty, with its purpose and project), so Devices shows every copy its "N of max" (`openCount`) counts. The list persists in `<data>/test-copies.json`, so purposes survive a restart; each record also keeps its project's id (`projectId`), which sync_test_copy goes by. There is no push event of its own: every copy made or closed writes an Activity entry (`type: 'test-copy'`, or a Decision naming the rule `testCopies.idleCloseMinutes` or a `testCopies.*` constant), which the dashboard's event stream can use as its cue to read the list again.

## Wiring

```js
const signIn = createSignIn(ctx);
const launch = createLaunch({ ...ctx, deps: { ...deps, signIn: signIn.watch } });
const testCopies = createTestCopies({ ...ctx, deps: { ...deps, launch, signIn: signIn.watch } }); // attaches itself to launch
```

`deps` for this feature:

| Dep | From | Default |
|---|---|---|
| `launch` | the launch feature (required) | |
| `projects.find(project)` | the Rojo feature: `{project: {id, name, projectPath}}` or `{error}` (required) | |
| `credentials()` | the accounts feature: the active account's `{apiKey, cookie}` for place downloads | none, so only `place_file` works |
| `fetch` | Roblox downloads | global `fetch` |
| `gitState(folder)` | the repo commit a copy was made next to | read-only `git rev-parse` / `git status` |
| `queueLength(machine)` | the playtests feature | 0 |
| `isActive(targetStudioId)` | a playtest is held or a call is running there, or in any Studio of its multi-client test (`studios.sessionOf`) | never active |
| `unresponsive()` | the studios feature's Studios that stopped answering `[{targetStudioId, since}]` (`stuckStudios`) | none |

Picking a machine waits at most `TEST_COPIES_PICK_SIGN_IN_WAIT_MS` for each machine's sign-in check, and a check already past that wait is not waited for again, so one slow machine does not hold every copy. On the hub, the copies folder keeps `TEST_COPIES_KEEP_ON_HUB` files; a new copy gets the current time (an old `place_file` keeps its own otherwise) and is never pruned, nor is the file of a copy still listed.

The integrator also calls `testCopies.copies.windowGone(target_studio_id)` when a window leaves its machine's list (`studios.onGone`), and `testCopies.copies.touch(target_studio_id)` before and after every tool call that names a Studio (`TEST_COPIES_TOUCH_ON_EVERY_CALL`; a call in one Studio of a multi-client test touches all of them, so the copy it runs from is never closed as unused while its server or a player is in use; after the call with the tool and its arguments, so a copy that was used but closed without Play or run_playtest is written to Activity, `TEST_COPIES_FLAG_UNPLAYED`), and `start()` / `stop()` for the sweep timers.

## Only current code, and trials

With `ref` the copy gets a branch, pull request or commit instead (`deps.codeAt`, the scripted feature's: `features/scripted/README.md`), and the answer's `code` and `code_at` name the exact commits; `sync_test_copy` takes `ref` the same way. A ref that is not there, or conflicts, answers before anything is saved or opened.

The answer's `rojo_sync` says what the sync into the opened copy did (`TEST_COPIES_ROJO_SYNC`): `synced: false` with an `error` or a `skipped` reason, plus `nothing_to_sync: true` when the project's file maps no files. open_test_copy keeps a copy without the current code and warns; run_playtest gives its copies the run's own frozen code instead (`codeFrom`), and tests nothing in one that did not get it (`features/scripted/README.md`).

`copies.openTrial(machine, {purpose, run, waitSeconds, weight})` opens the trial of a machine out of the playtest pool (`playtests.takeOutFailingMachines`, `features/scripted/README.md`): a copy of an empty place, opened as any copy is. `weight` is the Studios it will run at once, whose room it takes. It never waits in the line below: with no room there now it answers `refused: true` at once. `copies.playtestMachines({trial: true})` counts machines that are out, and `copies.machinesOut()` gives why each is.

## Waiting for room

**Blender jobs share the slots** (`claimBlender`, features/blender): each takes `blender.slots` of a machine's test slots, or the whole machine where the limit is lower, for as long as its files are sent and Blender runs. They wait in the copies' own line, so whoever came first gets the room: a copy that waits is not passed by a Blender job for the same machine, nor the other way round (`keptFor`). An empty Studio kept open makes way for a job and one starts again after it.

A machine also takes no more copies than its memory has room for (`memory.js`): what a copy takes is learned from the last ones on any machine, and the machine's free memory comes with its list of Studio processes (Windows; a Mac or an older app does not say, and goes by the number alone). `testCopies.maxPerMachine` stays the most it ever takes, and one copy always fits. run_playtest's slots count such a machine as that much smaller, so its copies go to others.

A full machine (`testCopies.maxPerMachine`, "Test copies at once", default 3: the one cap for agents' copies and run_playtest's together; copies being built or launched count, and a multi-client test takes one slot per Studio that plays, a server and 2 clients 3, whoever started it: its copy's idle Edit window is not one more (`TEST_COPIES_COUNT_PLAY_PROCESSES`, `testExtraSlots`). run_playtest's are held from the moment the copy is picked through `room.weight` until `reserve(target, 0)`; a pick counts the rest from the machine's processes (`playTestsOf`), and `openCount` between picks from the Studio list (`deps.playSessions`). A test of more Studios than the machine allows waits until it has the machine to itself) holds the copy in one line, first come first served (`TEST_COPIES_ROOM_FIRST_COME_FIRST_SERVED`): a newcomer queues behind anyone waiting for the same room and never takes room that frees ahead of them. A copy that may go to any machine does not wait behind one asked for a full machine: it takes another machine's room, and leaves that machine to the one ahead (`aheadOf`, `keptFor`). open_test_copy waits up to `TEST_COPIES_ROOM_WAIT_MS` (60 s), then answers a ticket (`TEST_COPIES_TICKET_AFTER_ROOM_WAIT`: `{ok: true, status: 'queued', ticket, position, waited_seconds, next}`) and keeps its place: `open_test_copy {ticket, wait_seconds?}` answers the copy once it opens, else its progress; `{ticket, release: true}` leaves the line. Tickets are kept in `<data>/test-copy-tickets.json` (`TEST_COPIES_TICKETS_KEPT` uncollected at most), so they outlive a gateway restart or update: `start()` puts the waiting ones back in line in the same order before the server listens (`carryOnTickets`), a copy that was being made but not launched goes first, and one that was launched answers with a warning to run sync_test_copy (`TEST_COPIES_TICKET_RESTARTED_TEXT`); `stop()` ends the waits with their progress. A copy already in line keeps its place while its machines are only away (`Pick.passing`: not connected, tools not listed yet, a stale link, a missed answer), for as long as it would have waited for room, and `waiting_for` says so; one not in line yet is refused at once, and a setting or a signed-out Studio ends the wait. `copies.open` called without a ticket wrapper still refuses after the wait (`TEST_COPIES_ROOM_WAIT_TEXT`, `TEST_COPIES_ROOM_QUEUE_TEXT`). A caller inside the gateway passes `callCtx.room` to `copies.open` (`Room` in copies.js): run_playtest waits with `waitMs: Infinity`, hears its place after each look (`onWait`), stops waiting when `giveUp()` gives a reason (an update: answered `{ok: false, error, ended: true}`), awaits `beforeLaunch` right before the launch (after the copy is built, checked and delivered: run_playtest takes its launch turn there), and hears `onLaunched` once the launcher has launched the copy, before the wait for its connection (`launcher.open`'s `onLaunched`). `copies.waitingForRoom()` counts the line; `copies.wakeWaiters()` makes everyone look again now.
