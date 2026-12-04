# Dashboard API

`src/core/api.js`, mounted at `/api` by `server.js`. The server listens on `127.0.0.1` only and answers only to a loopback `Host` (`NETWORK_GUARD_LOOPBACK_HOST`). JSON in and out.

## Who is calling

No Origin check (rebuild plan §3.3). A request proves its caller with a token (`src/core/auth.js`):

| Caller | Header | Where the token comes from |
|---|---|---|
| The hub's dashboard: `{hub: true}` | `x-gateway-admin: <token>` (`NETWORK_ADMIN_TOKEN_HEADER`) | One random token per install, kept in the secret store as `gateway.adminToken`. The app shell reads it with `gateway.adminToken()` and gives it to its dashboard window only. If the store can't be used (the OS keychain outside the app), a token for this run only. |
| A paired device: `{device: '<machine>'}` | `Authorization: Bearer <token>` | `POST /api/devices/<machine>/tokens` (hub only), shown once. Only its SHA-256 is kept (`devices.token.<machine>.<hash>` in the secret store), at most `DEVICES_MAX_TOKENS_PER_DEVICE` per machine. |

- **any**: the hub or a device. **hub**: the hub only. A device is refused with `DEVICES_HUB_ONLY_ACTIONS` (403).
- No token or an unknown one: 401, naming `NETWORK_GUARD_DASHBOARD_TOKEN`.
- Every refusal is a Decision in Activity. Errors answer `{error}`. A `RuleRefusal` is 403 with `reason` (the rule or constant). A locked rule is 409 with `lock`. Anything else is 400 (404 for a missing request).
- The `/api/rojo` routes answer the Rojo feature's own bodies: an unknown project is 404, a refusal 403 with `reason` (e.g. `rojo.maySync`), any other `{error}` 400.

## Routes

| Method and path | Who | Answer |
|---|---|---|
| `GET /api/activity[?kind=decision\|event\|call]` | open | `{entries}`: Decisions and events, newest last. `kind=call` gives tool calls only. Tool calls carry `readOnly` (the tool only reads). |
| `GET /api/status` | open | `router.status()`: the hub, the mode, machines, the gateway's own tool names |
| `GET /api/devices-map` | any | `{gateway, hub, machines, links, studios, testCopies, rojo}` (below) |
| `GET /api/uploads` | any | the uploads feature's `api.list()`: `{pending, history, needsYou, locked, forcedLock, screening}`, plus `you: {hub, device, canApprove}` (who is looking; a device without `devices.canApprove` sees the queue view-only) |
| `GET /api/uploads/requests/:id` | any | one request |
| `GET /api/uploads/requests/:id/file?i=N` | any | the snapshot of file N, sent with `UPLOADS_FILE_PREVIEW_HEADERS`. The cards' `batch[].url` points here. |
| `POST /api/uploads/requests/:id/approve` | any* | body `{edits?, declineImages?: number[], reason?}`. Approves the whole request, or with `declineImages` approves the rest and leaves those file indexes out (each answers `declined: <reason>`). Declining every file declines the request. Resolves when the upload has run. |
| `POST /api/uploads/requests/:id/decline` | any* | body `{reason?}`. Declines the whole request. |
| `GET /api/history` | any | `{calls}`: every tool call (tool, machine, studio, intent, ms, isError, readOnly), newest last |
| `GET /api/playtests` | any | `{copies, queue, timeline, testRuns}`: open test copies with their purpose, the playtest queues per Studio, the playtest-related Activity (including `run-playtest` events), and `testRuns`: `run_playtest`'s recent runs, newest first, running ones included (`features/scripted/README.md`), and `idleCloseMinutes` (`TEST_COPIES_IDLE_CLOSE_MINUTES`) |
| `GET /api/settings[?machine=<id>]` | any | `{machines, rules}`: the 32 rules with `title, group, level, type, scopes, why, safetyRail, lockedBy, applies, appliesTo, default`, `global: {value, from, changed}` for global rules, and `machines: {<id>: {value, from, changed}}` for per-machine rules (one machine with `?machine=`) |
| `POST /api/settings` | hub | body `{rule, scope?: 'global'\|'machine'\|'place', target?, value \| reset: true, unlock?}`. `store.set`. A rule with `lockedBy` (the hub) needs `unlock: true`, else 409. Answers `{change, effective}`. Playtest queues re-check agent Play at once. |
| `GET /api/settings/history` | any | `{changes}` from `rules-history.jsonl` |
| `GET /api/tools` | any | `{gateway, machines}`: the gateway's own listed tool names, and each machine's Studio tool names (`{<id>: [name]}`, its live or cached list), for the Settings Tools grids |
| `GET /api/accounts` | any | `{accounts, active, keyUses}`. Secrets show as `{set, setAgo, length}`, never their value. |
| `POST /api/accounts` | hub** | create or edit: `{id?, label?, userId?, cookie?, clearCookie?, key?: {id?, label?, uses?, value?, remove?}}` |
| `POST /api/accounts/:id/activate` | hub** | uploads sign as this account from now on |
| `POST /api/accounts/:id/verify` | hub** | tests the stored cookie with Roblox: `{ok, identity}` |
| `DELETE /api/accounts/:id` | hub** | removes it and every secret it held |
| `POST /api/devices/:machine/tokens` | hub | `{machine, token}`: a new device token, shown once |
| `DELETE /api/devices/:machine/tokens` | hub | `{machine, revoked}`: revokes all of that machine's tokens |
| `GET /api/rojo/projects` | any | `{projects, summary: {running, configured, rojo, managerPort, machines}}` |
| `POST /api/rojo/projects` | hub | body `{projectPath, start?}`. `{project, existing?}`, 201 when new |
| `POST /api/rojo/projects/:id/start\|stop\|restart` | hub | `{project}` |
| `DELETE /api/rojo/projects/:id` | hub | `{removed}` |
| `GET /api/rojo/projects/:id/logs` | any | `{project, lines, logPath}` |
| `DELETE /api/rojo/projects/:id/logs` | hub | `{ok, lines: []}` |
| `POST /api/rojo/plugin/install` | hub | `{installed}`, or `{error}` (500) |
| `GET /api/rojo/projects/:id/windows` | any | the project picker: `{project, holder, windows}` (`features/rojo/README.md`) |
| `POST /api/rojo/projects/:id/sync` | hub | body `{action: 'move'\|'disconnect'\|'none', target_studio_id?}`. `{ok, action, holder, previous?, released?}`. A move is the user's: it may take a project from any window, the user's own included. |

\* A device may approve or decline only while `devices.canApprove` is on for it. Otherwise 403 with `reason: 'devices.canApprove'`. The uploads feature decides.
\*\* Devices pass the token check, and then the uploads feature refuses them (`ACCOUNTS_CHANGE_ONLY_FROM_HUB`, 403).

## The Devices map

```js
{
  gateway: { host: '127.0.0.1', version, port, mode },
  hub: 'win',
  machines: [{ id, label, enabled, state, remote, roles: ['hub'|'playtests'|'rojoHost'], signIn: 'signed_in'|'signed_out'|'unknown', signInSince,
               reach: { kind: 'thisPC'|'ssh', via?: 'tailscale'|'lan' },   // via: the kind of network only, never the host
               downSince,        // ISO time it was last reported down (null while connected)
               testCopiesMax,    // testCopies.maxPerMachine here (null = no limit)
               projects: [{ key, name, rojo: [project], studios: [target_studio_id], testCopies: [{ target, purpose, state }] }] }],
  links:   [{ machineId, transport: 'thisPC'|'ssh', state: 'inUse'|'standby'|'offline' }],
  studios: [{ id, machine, name, place: {id, universeId, name}|null, project, kind: 'user'|'testCopy', purpose?, status, inUse, heldBy, rojo, openedAt, lastCallAt, lastAgentCallAt }],   // lastAgentCallAt: an agent's last tool call in it (the gateway's own probes don't count)
  testCopies: [ListedCopy],   // features/testCopies/README.md: purpose, state, placeId, project, ..., plus closesAt (lastUsedAt + TEST_COPIES_IDLE_CLOSE_MINUTES while open)
  rojo: [{ project, holder, also, name, label, host, port, state, link, syncing, placeIds }],   // the Rojo feature's api.map(), plus the project's servePlaceIds
}
```

A project's key is the place id when it is known, otherwise the Rojo project's name. Studios with neither are grouped under `key: null`. A test copy is named by its `purpose`, the agent's `purpose` argument or else the call's intent, and never "Test copy". Studios come from the studios feature's caches (`snapshot()`), so reading the map never asks a Studio anything.

## Not here yet

There is no push stream: the dashboard polls. Uploads' `events` and the test-copy Activity entries are the cues a later WebSocket would send. Pairing over the device link (`DEVICES_PORT`) and the Rules page's revert button are not wired yet; `store.revert` exists but has no route.
