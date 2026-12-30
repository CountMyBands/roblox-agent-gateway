# Gateway status (`gateway_status`, `gateway_restart`)

`gateway_status` (`readOnly: true`, so it also runs in observe mode) answers JSON in v2's shape, plus three parts v2 left out:

| Part | Source | |
|---|---|---|
| `machines` | the router's backends: `summary()` plus `enabled`, `hub`, `agentPlay`, `autoPick`, `playtestsAllowed`, `maxTestCopies`, `uptimeMs`, `toolCount`, `unresponsiveStudios`, `relay`, `signIn`, and `playtestPool` on machines that take playtests: `{in: true}`, `{in: true, checking: true, why, since, trialRunning, rule}` while an empty place is tried there and no new copy goes there, or `{in: false, why, since, failedTrials, nextTrialAt or trialRunning, rule}` (`playtests.takeOutFailingMachines`), and `recentCopyOpenings`: its last `TEST_COPIES_RECENT_OPENINGS` test copies since the gateway started, newest first, as `{at, seconds, connected}` (seconds from making the copy to its window connecting, the turn between Studio starts included; `connected: false`: it had not after that long), and `emptyStudiosHeld: {why, since, pid}` while no more empty Studios start there for the next copy (`TEST_COPIES_UNKNOWN_EMPTY_STUDIO_HOLDS_MORE`) | never `command`/`args`/`env`/`pid` (`TOOLS_GATEWAY_STATUS_HIDE_COMMANDS`) |
| `activeCalls` | `deps.activeCalls()` if the router keeps one, else the studios feature's `snapshot()` rows with calls in flight: `{target_studio_id, calls, startedAt, durationMs}` | |
| `unresponsiveStudios` | studios `healthSummary()` plus `agentPlay`, `name`, `listedSince`, `lastPlace` | |
| `transfer` | transfer `statusForAgents()` | |
| `assets` | uploads `api.list()`: `{pending: count, needsYou, uploadsLocked, account}` | |
| `playtests` | playtests `summary()` (queues by Studio) | |
| `launches` | launcher `summary()` | |
| `signIn` | the sign-in watch's `summary()` | new |
| `testCopies` | test copies `list()` | new |
| `runPlaytest` | scripted `summary()`: `{running, maxCopies, runs, inLine, machines}` (inLine: copies waiting in line; scripted/README.md) | new (v2 had it in /api/status only) |

A part whose source is not wired, or throws, is left out (`assets` is `null`), so the tool never fails over one feature.

`gateway_restart {backend}` (`readOnly: false`) restarts that machine's MCP server (`Backend.restart('gateway_restart tool')`). It answers v2's `Backend restarted and connected.` or `Restart started; backend is still unavailable.` (error). An unknown or turned-off machine is refused as a Decision naming `machines.enabled`. The rule "restart a machine only when it is down, never for one unresponsive Studio" is advice to agents, as in v2 (`AGENT_TEXT_INSTRUCTIONS_RESTART_ONLY_WHEN_DOWN`, "only told to agents"). It is in the tool description and the instructions, and is not enforced. `tools.disabled` and observe mode are applied by the router.

## Wiring (for `src/core/gateway.js`)

Done (2026-12-04) in `src/core/gateway.js`; covered end to end by `test/gateway-wiring.test.mjs`.

Create it last, after every source:

```js
import { createFeature as createStatus } from '../features/status/index.js';

const status = createStatus({
  ...ctx,
  deps: {
    signIn: signIn.watch,
    launcher: L.launcher,
    playtests: playtests.playtests,
    studios: S,
    testCopies: testCopies.copies,
    uploads: U.api,
    uploadAccount: () => U.service.accounts.active()?.label ?? null,
    transfer,
    scripted,                 // features/scripted
    ...fd.status,
  },
});
```

Then add `status` to the `features` list (it has no `start`/`stop`) and to `features: {...}`. Sources can also be filled in later with `status.status.setHooks({...})`; they are read at call time. `status.status.forAgents()` gives the same object without a tool call, for the dashboard if it wants it.

The gateway passes `activeCalls: () => [...router.activeCalls(), ...router.heldCalls()]` (every agent call in flight, gateway tools included, as v2's `status().activeCalls`, and every call a pending update holds: `held: true`, `state` "held for update until HH:MMZ at the latest", `APP_UPDATE_LISTS_HELD_CALLS`; the doorway or a paired machine's app asks again every few seconds while it holds one, and a call no longer asked drops off); without it the per-Studio counts are the fallback.
