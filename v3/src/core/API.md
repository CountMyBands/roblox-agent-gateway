# Dashboard API

`src/core/api.js`, mounted at `/api` by `server.js`. The server listens on `127.0.0.1` only and answers only to a loopback `Host` (`NETWORK_GUARD_LOOPBACK_HOST`). JSON in and out.

## Who is calling

No Origin check (rebuild plan §3.3). A request proves its caller with a token (`src/core/auth.js`):

| Caller | Header | Where the token comes from |
|---|---|---|
| The hub's dashboard: `{hub: true}` | `x-gateway-admin: <token>` (`NETWORK_ADMIN_TOKEN_HEADER`) | One random token per install, kept in the secret store as `gateway.adminToken`. The app shell reads it with `gateway.adminToken()` and gives it to its dashboard window only. If the store can't be used (the OS keychain outside the app), a token for this run only. |
| A paired device: `{device: '<machine>'}` | `Authorization: Bearer <token>` | `POST /api/devices/<machine>/tokens` (hub only), or `POST /api/pair` with a pairing code (Add a machine > Code), shown once. Only its SHA-256 is kept (`devices.token.<machine>.<hash>` in the secret store), at most `DEVICES_MAX_TOKENS_PER_DEVICE` per machine. |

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
| `GET /api/settings[?machine=<id>]` | any | `{machines, rules}`: the 36 rules with `title, group, level, type, scopes, why, safetyRail, lockedBy, applies, appliesTo, default`, `global: {value, from, changed}` for global rules, and `machines: {<id>: {value, from, changed}}` for per-machine rules (one machine with `?machine=`) |
| `POST /api/settings` | hub | body `{rule, scope?: 'global'\|'machine'\|'place', target?, value \| reset: true, unlock?}`. `store.set`. A rule with `lockedBy` (the hub) needs `unlock: true`, else 409. Answers `{change, effective}`. Playtest queues re-check agent Play at once. |
| `GET /api/settings/history` | any | `{changes}` from `rules-history.jsonl`, newest last. Each has an `id` (its line number in the file, so it never moves); an undo carries `reverts: <id>`. |
| `POST /api/settings/revert` | hub | body `{id, unlock?}` undoes one recorded change (writes its old value back), or `{rule, scope?, target?, unlock?}` returns a value to the layer below (a global value to its default, a machine's to the value every machine has). A rule with `lockedBy` needs `unlock: true`, else 409 with `lock`. An unknown id is 404. Recorded as a gateway decision naming the rule. Answers `{change, effective, settings}` (`settings`: the whole `GET /api/settings` answer). |
| `GET /api/clients` | any | `{clients, latest}`: the caller's own machine's connected MCP clients (the hub admin sees the hub's, a paired device its own; never another machine's), most recently heard from first, each `{n, name, version, connectedAt, lastCallAt, inFlight: [{tool, intent?, target?, startedAt}]}`; `latest`: `{name, version, at}` of the latest named client heard from, kept after its session ends. Names only: never a session id, header or token. A client is listed from its `initialize` (`clientInfo`, shown by its title or `NETWORK_MCP_CLIENT_DISPLAY_NAMES`) until it ends its session (`DELETE /mcp`) or after `NETWORK_MCP_CLIENT_STALE_MINUTES` of silence. A session belongs to the hub, or to a paired device when its `initialize` carried that device's `Authorization: Bearer` token (`clients.js` `ownerOf`). Gap: a device has no MCP endpoint of its own yet and `/mcp` is this PC's only, so today every session is the hub's unless the agent sends a device token itself. |
| `GET /api/tools` | any | `{gateway, machines}`: the gateway's own listed tool names, and each machine's Studio tool names (`{<id>: [name]}`, its live or cached list), for the Settings Tools grids |
| `GET /api/accounts` | any | `{accounts, active, keyUses}`. Secrets show as `{set, setAgo, length}`, never their value. |
| `POST /api/accounts` | hub** | create or edit: `{id?, label?, userId?, cookie?, clearCookie?, key?: {id?, label?, uses?, value?, remove?}}` |
| `POST /api/accounts/:id/activate` | hub** | uploads sign as this account from now on |
| `POST /api/accounts/:id/verify` | hub** | tests the stored cookie with Roblox: `{ok, identity}` |
| `DELETE /api/accounts/:id` | hub** | removes it and every secret it held |
| `POST /api/devices/:machine/tokens` | hub | `{machine, token}`: a new device token, shown once |
| `DELETE /api/devices/:machine/tokens` | hub | Unpair: `{machine, revoked}`. Revokes all of that machine's tokens (`DEVICES_UNPAIR_REVOKES_ALL_TOKENS`); `devices.canApprove` goes back to its default, so a device paired again starts view-only; its app's device link is dropped at once. A Decision in Activity. |
| `POST /api/devices/pairing` | hub | Add a machine > Code: `{code, expiresAt, ttlMs}` (201). A new `DEVICES_PAIR_CODE_DIGITS`-digit code, shown only in this answer; it replaces any code waiting and works once, for `DEVICES_PAIR_CODE_TTL_MS`. |
| `GET /api/devices/pairing` | hub | `{state: 'none'\|'waiting'\|'paired'\|'expired'\|'locked', expiresAt, machine: {id, label, os}\|null, pairedAt}`: what became of the newest code (never the code) |
| `DELETE /api/devices/pairing` | hub | drops the code waiting; answers the status |
| `POST /api/pair` | **no token** | Also answered on the device port (below), so a machine on the network can pair. The joining device: body `{code, hostname, os: 'windows'\|'mac'}` (also `win32`, `darwin`). `{machine, label, os, token}` (201): the machine is added (reached through its app, `transport.kind: 'device'`), named after its host name (`-2`… when taken), labelled with it (editable: `machines.label`), and given a device token. Refusals (each a Decision): wrong, used or no code 403 (`DEVICES_PAIR_CODE_SINGLE_USE`), expired 403 (`DEVICES_PAIR_CODE_TTL_MS`), the `DEVICES_PAIR_CODE_MAX_ATTEMPTS`th wrong code voids the code: 429 until the hub makes a new one; not Mac or Windows 400 (`MACHINES_ADD_OS`). A bad report costs no attempt. |
| `POST /api/machines/ssh/check` | hub | Add a machine > SSH, the dry check (reaches nothing; allowed while watching): body `{address: 'user@host', name?}` (or `{host, user, name?}`). `{user, host, address, id, label}`: the name it would get. |
| `POST /api/machines/ssh` | hub, full | The same body. Tests the address with the hub's own SSH setup (`MACHINES_SSH_REUSE_KEY`; no key is ever sent), tells a Mac from a Windows PC, checks whether Studio is there, and adds the machine with SSH reach: `{machine: {id, label, os, reach: 'ssh'}, steps: {reach, os, studio}, hostKey: {type, fingerprint, recorded}\|null, warnings: [{step, text, reason}]}` (201). The first contact trusts an unknown host key and records it in known_hosts (`MACHINES_SSH_TRUST_ON_FIRST_USE`, ssh's accept-new; `recorded: true`, an approve Decision with the SHA256 fingerprint); every later connection is strict (`MACHINES_SSH_OPTIONS`). Studio not found: added anyway, `steps.studio: false` and a warning (`MACHINES_ADD_WITHOUT_STUDIO`). In observe mode 409 (`GATEWAY_MODE`), nothing runs. |
| `GET /api/rojo/projects` | any | `{projects, summary: {running, configured, rojo, managerPort, machines}}` |
| `POST /api/rojo/projects` | hub | body `{projectPath, start?, machine?}`. `{project, existing?}`, 201 when new. `machine` (not the hub): a project whose folder is on that machine, served there over its SSH link (a Mac that may host, `rojo.mayHost`); refused in observe mode (409), since it reaches that machine |
| `POST /api/rojo/projects/:id/start\|stop\|restart` | hub | `{project}` |
| `DELETE /api/rojo/projects/:id` | hub | `{removed}`. A project hosted on another machine: refused in observe mode (409); `{error}` (400) when its server there could not be stopped (the project stays) |
| `GET /api/rojo/projects/:id/logs` | any | `{project, lines, logPath}` |
| `DELETE /api/rojo/projects/:id/logs` | hub | `{ok, lines: []}` |
| `POST /api/rojo/plugin/install` | hub | body `{machine?}`: this PC by default, or that machine (a Mac, over its SSH link). `{installed, gatewayPlugin?, machine}` (`gatewayPlugin`: the gateway's own plugin, written beside Rojo Multiplex while `ROJO_PLUGIN_MANAGED`), or `{error}` (500) |
| `GET /api/rojo/projects/:id/windows` | any | the project picker: `{project, holder, windows}` (`features/rojo/README.md`) |
| `POST /api/rojo/projects/:id/sync` | hub | body `{action: 'move'\|'disconnect'\|'none', target_studio_id?}`. `{ok, action, holder, previous?, released?}`. A move is the user's: it may take a project from any window, the user's own included. |

Add a machine's routes answer a refusal as one plain line the window shows as is: `{error, reason?, field?: 'address'\|'name', step?: 'reach'\|'os'\|'studio'}`. Input problems are 400 (`field` says which box), a taken name or an address already added 409 (`MACHINES_ADD_UNIQUE_NAMES`, `MACHINES_ADD_ONE_PER_ADDRESS`), a failed test 400 with `step` and the line from `MACHINES_SSH_FAILURES` (or `MACHINES_SSH_HOST_KEY_CHANGED`: a changed host key, never replaced; or `MACHINES_ADD_OS`). A new machine joins the router at once (the map, Settings and agents see it) and is written to the machines file the gateway started from (`createGateway({machinesFile})`; without one it lasts for this run).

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
  rojo: [{ project, holder, also, name, label, host, port, state, link, syncing, placeIds }],   // the Rojo feature's api.map(), plus the project's servePlaceIds; link: how the holder gets it ('thisPC'|'sshTunnel'|'tailscale'|'lan'; 'thisPC' while idle); syncing.tunnel: {state, error?} for an SSH tunnel
}
```

A project's key is the place id when it is known, otherwise the Rojo project's name. Studios with neither are grouped under `key: null`. A test copy is named by its `purpose`, the agent's `purpose` argument or else the call's intent, and never "Test copy". Studios come from the studios feature's caches (`snapshot()`), so reading the map never asks a Studio anything.

## The device port

A machine paired by code is reached through the gateway app on it (`src/machines/deviceLink.js` on the hub, `src/devices/client.js` in the app). The hub listens on the device port (`DEVICES_PORT`; `DEVICES_V3_DEV_PORT` until the cut-over; `bin/dev.mjs --device-port`), on 127.0.0.1 and, with `devices.allowLan`, on the LAN address. It answers only:

| Route | Who | What |
|---|---|---|
| `POST /api/pair` | **no token** | the code exchange, as above |
| `GET <DEVICES_LINK_PATH>` (WebSocket upgrade, `/devices`) | a device token (`Authorization: Bearer`) of a machine paired by code | the device link. No or a revoked token 401 (`DEVICES_LINK_NEEDS_TOKEN`), a token of a machine reached another way 403 (`DEVICES_LINK_APP_MACHINES_ONLY`); the body is `{error, reason}`. The admin header counts for nothing here. |

Everything else is 404. On the link the app says hello (`DEVICES_PROTOCOL_VERSION`, host name, OS, app version; another protocol is refused with a line that says to update), the hub welcomes it and drives (`DEVICES_HUB_DRIVEN_ONLY`): it opens the machine's Studio MCP session through the app (the machine's Backend uses it as its transport, so every Studio call works as for an SSH machine), runs the app's own place host (`host.*`; place files and captures in pieces of `DEVICES_LINK_CHUNK_BYTES`) and asks for system info. One connection per machine (the newest wins), heartbeats (`DEVICES_HEARTBEAT_MS`, `DEVICES_MISSED_HEARTBEATS`), messages up to `DEVICES_MAX_MESSAGE_MB`. While the app is away the machine is down (`MACHINES_DEVICE_LINK_WAITING_MESSAGE`); it comes back when the app reconnects. Observe mode still refuses non-read-only tools in the router.

## Not here yet

There is no push stream: the dashboard polls. Uploads' `events` and the test-copy Activity entries are the cues a later WebSocket would send. The device port does not serve the dashboard to paired machines yet (v2 did), and Tailscale publishing of it (`DEVICES_TAILSCALE_PUBLISH`) is not run, so devices reach it on the LAN or through a route set up by hand.