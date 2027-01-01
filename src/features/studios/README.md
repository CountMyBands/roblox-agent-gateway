# Studios (and how playtests plug in)

`features/studios` knows every open Studio window: which machine lists it and since when, calls in flight, its health (the per-Studio circuit breaker), the place it holds, and a name for windows that can't be asked. It serves `list_roblox_studios`. `features/playtests` builds on it: `wait_for_playtest`, `start_stop_play`, `get_console_output` and `set_emulated_device`.

## Creating them

```js
import { createFeature as createStudios } from './features/studios/index.js';
import { createFeature as createPlaytests } from './features/playtests/index.js';

const studios = createStudios({ rules, activity, router, machines: router.backends, deps: {
  listStudioProcesses,  // optional: (machine) => Promise<[{pid, title, file, placeId, age}]> | null (names untitled windows)
  lookupCreator,        // optional: (creatorType, creatorId) => Promise<'@name'|group name|null> (Roblox, cached)
  hooks,                // optional, or later via studios.studios.setHooks({...}); see below
}});
const playtests = createPlaytests({ rules, activity, router, deps: { studios: studios.studios, hooks } });
// start(): playtests starts the queue watcher. stop(): both clear their timers.
```

Hooks other features fill in (all optional; late binding via `setHooks`):

| Hook | Who provides it | Used for |
|---|---|---|
| `testCopyOf(fullId)` → record or null | test copies | `testCopy: true` in the list, the close-your-copy note when Play stops, the copy's name in the list: "<game> (test copy)[: <short purpose>]" from its record (`TEST_COPIES_AGENT_NAME`), never its .rbxl file name |
| `copyLaunching(machine, file)` → record or null | test copies (`launchingFor`) | a copy launched whose window lists before its launch connects, by the file its Studio opened: that window is the copy (`testCopy: true`, owner `testCopy`, named after its game, `launchingCopy` for Devices), never a plain Studio named "Game" (Studio's default place name while the file loads) |
| `openedAs(fullId)` → `{launched, connectedAt, pid, launchedAt, place}` | open_place / launcher | window age for the Play warm-up; the window's process (its launch's pid only while that process is still the launch's, `launch/processMatch.js`, as close_studio asks) |
| `rojoProjectsOf(fullId)` → `string[]` | rojo (`RojoLeases` holders) | `rojo` on `studios.list()` rows and `snapshot()` |
| `beforePlayStop(fullId)` → Promise (playtests hook) | capture | stops a running `video_capture` before Play stops |

`playtestHolder` is wired by the playtests feature itself.

## Tools

| Tool | readOnly | Notes |
|---|---|---|
| `list_roblox_studios` (studios) | yes | Replaces `Router.listStudiosTool`. `description` is a getter (machine names change). |
| `wait_for_playtest` (playtests) | no | Gateway-own tool. |
| `start_stop_play` (playtests) | no | `extendsStudioTool: true` |
| `get_console_output` (playtests) | yes | `extendsStudioTool: true` |
| `set_emulated_device` (playtests) | no | Gateway-own tool (v2 lib/device-simulator.js): StudioDeviceSimulatorService through `forward('execute_luau')`, Edit then Client. `run_playtest`'s `device` option calls it. |

A tool with `extendsStudioTool: true` has the same name as a Studio tool:
- **Catalog:** list `tool.describe(studioToolFromMachineCatalog)` instead of the Studio's definition. It adds the description suffix or filter properties. Then apply the usual `target_studio_id`/intent changes.
- **Calls:** call `tool.handler(args, { forward })` instead of forwarding. `args` are the agent's arguments without `intent`, with `target_studio_id`. `forward(name, args)` must send a Studio call the way the router forwards any Studio tool (same refusals, time limits and guard as below, never re-entering the feature tool). Without `forward`, the feature falls back to its own direct send (guard, `router.timeoutFor`, never resent).

## Router hooks needed

1. **Guard every Studio-bound call** in `Router.#callOnTarget`. Replace `this.#send(...)` with:
   ```js
   studios.guardCall({ fullId, machine }, name, limit.ms, () => this.#send(backend, name, args, limit.ms, fullId))
   ```
   This returns the fail-fast answer for a quarantined Studio without sending, records strikes on timeouts and rethrows them, and clears strikes on any answer. In the timeout branch:
   - Use `studios.timeoutAnswer(fullId, name) ?? <current text>`. get_studio_state answers with the known state.
   - Pass `marked: studios.markedText(fullId)` instead of `''`.
2. **Hint on mid-transition errors:** run every forwarded Studio result through `await playtests.playtests.decorateResult({ fullId, args, result })`.
3. **Studio lists from elsewhere:** if other code calls `router.listStudios()`, also call `studios.noteListed(machine, [{id, name}])`, so closed windows are forgotten. A list also drops the health record of every Studio on that machine it leaves out (HEALTH_FORGET_UNLISTED), so a call that timed out after its window closed never leaves an "unresponsive" ghost. The playtest queue and Rojo leases learn of them through `studios.onGone(fn)`.
4. **Rule changes:** after any `store.set`, call `playtests.playtests.rulesChanged()`. Tickets on Studios whose agent Play was just turned off end at once. The watcher also catches them within `PLAYTESTS_QUEUE_POLL_MS`.
5. **Order:** `tools.disabled` / observe-mode refusals stay in the router, before these tools. `start_stop_play` is not read-only. The queue also refuses where `start_stop_play` is turned off (`tools.disabled`, everywhere or on that machine; v3's own rule for it, `playtests.agentPlay`, was retired 2026-12-04).

## Studio state interface (`studios.studios`)

Lookups below ask no Studio unless marked *(asks)*.

| Call | Answer |
|---|---|
| `parse(raw)` | `{fullId, machine, studioId, backend}` or `{problem}` (v2 wording) |
| `machineOf(fullId)` / `machine(fullId)` | machine name / its `Backend` |
| `isListed(fullId)` | listed by its machine at the last list |
| `status(fullId)` | `'gone'`, `'quarantined'`, `'unresponsive'`, `'busy'` or `'idle'` |
| `isIdle`, `isQuarantined`, `isUnresponsive`, `inUse` | booleans. `inUse` = a call is running or an agent holds its playtest turn |
| `busy(fullId)` | calls in flight |
| `sessionOf(fullId)` | every listed Studio of the multi-client test it is part of (the one it runs from, its server, its players), or itself alone. A call in any of them keeps the Play turn and the copy of all |
| `lastCallAt(fullId)` | ms of the last call started through the guard, or null |
| `listedSince(fullId)` | ms when the gateway first listed it |
| `windowsListed(machine)` | its Studio list came back since its link last came up (Devices: "Looking for Studios…" until then) |
| `windowOpenedAt(fullId)` | `{at, from: 'launch'\|'listed'\|'beforeGateway'\|null}` |
| `windowAgeMs(fullId)` | ms since it opened, or null |
| `health(fullId)` / `healthSummary()` | `{state:'ok'}` or `{state:'unresponsive', since, lastError, lastTool, strikes, quarantined, quarantinedUntil?}` |
| `place(fullId)` / `placeEntry(fullId)` | cached `{place, placeProblem?}` / the raw cache entry |
| `requirePlace(fullId)` *(asks if stale)* | validated place no older than `HEALTH_PLACES_MAX_AGE_FOR_UPLOADS_MS`, else throws. For uploads |
| `probePlace(fullId)` *(asks)* | re-reads the place |
| `studioState(fullId)` *(asks)* | `{mode, available}` or null |
| `studioClosed(fullId)` *(asks the machine)* | true once its machine no longer lists it |
| `list({fromMap, fresh})` *(asks)* | the full rows behind `list_roblox_studios`, plus `testCopy`, `autoPick`, `inUse`, `rojo`. `fromMap` (`HEALTH_LIST_FROM_MAP`, what the tool uses) answers from what each machine listed last and asks only a connected machine not listed since its link came up (or every one with `fresh`); the background refresh (`HEALTH_MAP_LIST_REFRESH_MS`) keeps the map current, and the tool's `as_of` says when each machine's list came back |
| `targetGone(fullId)` *(asks the machine)* | a Studio call failed: if the window is no longer listed, the text the router adds: the window that replaced it under the same name (`replaced_by`) or the Studios open there now; null while it is listed |
| `snapshot()` | the dashboard's rows from caches only |
| `agentPlay(machine)`, `autoPick(machine)` | per machine: the start_stop_play switch, and "Playtests here" (`router.playtestsHere`, which playtests.autoPick merged into) |
| `callStudio(fullId, tool, args, ms, {own})` *(asks)* | the gateway's own guarded call, never throws: `{text}` or `{error}`. `own: true` (place reads): nobody waits for it, so its timeout marks the Studio unresponsive but never quarantines it on its own |
| `stuckStudios()` | `[{targetStudioId, since}]`: Studios that left `HEALTH_QUARANTINE_AFTER` checks in a row unanswered, quarantined or not. Test copies among them are closed after `TEST_COPIES_UNRESPONSIVE_CLOSE_MINUTES` |
| `rawCall`, `busyWhile` | unguarded call / mark busy around work (Play readiness polls) |
| `transitionWhile(fullId, fn)`, `transitionBarrier(fullId, tool)` | start_stop_play runs its send and its wait for READY in `transitionWhile`; the router awaits `transitionBarrier` before an agent's `execute_luau`, `search_game_tree` or `script_read` there (`PLAYTESTS_TRANSITION_BARRIER_TOOLS`), up to `playtests.transitionWaitSeconds` (0 off). A get_studio_state that times out meanwhile, or while another call runs, answers `State: transitioning` or `busy` (not an error) |
| `onGone(fn)` | `fn(fullId)` when a Studio leaves its machine's list; returns unsubscribe |

`playtests.playtests` gives: `summary()` (queues per Studio), `holderOf(fullId)`, `playRefusal(fullId)`, `playtestCandidates()`, `decorateResult()`, `rulesChanged()`, `drain()`.

## What agents see

Matches v2. The list has: `place` (`placeId`, `universeId`, `creatorType`, `creatorId`, `stale`), `placeProblem`, `agentPlay`, `testCopy`, `autoPick: false`, the unresponsive fields with `note`, `identity`, one `notes` entry per kind, and the compact `flags`.

`inUse` and `rojo` go only to `list()`/`snapshot()` (dashboard), not to agents. Where v2 named its config entry (`disabledTools`), v3 names the tool switch ("the tool start_stop_play, turned off for machine '<id>'") and where it is in Settings. Refusals and holds end with the `(rule: …)` / `(fixed in code: …)` suffix every Decision carries.

In observe mode (`GATEWAY_MODE`), the gateway sends no `execute_luau` of its own. Places stay unread, and `get_console_output`'s `errors_only`/`since` are refused.
