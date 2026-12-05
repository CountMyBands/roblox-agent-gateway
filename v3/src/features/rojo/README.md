# Rojo

`features/rojo` serves Rojo projects and syncs them into Studio windows:
- `rojo_projects`, `rojo_project`, `rojo_connect` (v2's tools, same names, arguments and result shapes; `rojo_connect` adds `takeover`)
- the plugin API on `ROJO_MANAGER_PORT` (34871): v2's routes and the gateway plugin's
- the gateway's one Studio plugin (`plugin/`, "Gateway"): Rojo's client with the gateway's project list built in. It replaces Rojo Multiplex and v2's small gateway plugin
- projects hosted on a machine other than the hub (`remote.js`)
- the project picker the dashboard needs
- the Devices map's Rojo data

v2: `lib/rojo-projects.js`, `lib/rojo-tools.js`, `server.js:2789-2829, 3024, 3296-3324`.

| File | What |
|---|---|
| `projects.js` | One `rojo serve` per project on its own port. It saves pids and adopts running servers across restarts, restarts crashed servers with backoff, probes ports and keeps logs. Each project has a host machine (`host`, RojoProject.hostMachineId): the hub, or the machine it was added on (`addRemote`), served while `rojo.mayHost` allows it. |
| `remote.js` | `rojo serve` on another machine (a Mac over SSH): start, check, adopt and stop through the process runner, as short sh commands |
| `pluginApi.js` | The gateway's side of its plugin: the project list (every machine's), report, connect, disconnect, and which window a plugin is in |
| `pluginSecrets.js` | Each machine's plugin secret: issued at install, kept hashed in the secret store, checked on every plugin API request |
| `plugin/` | The plugin's Luau, vendored from the user's Rojo Multiplex fork (`SOURCE.json`: commit, packages, every change; MPL-2.0, `LICENSE.txt`) |
| `plugin/build/` | The built plugin, checked in: `RobloxAgentGateway.rbxmx` and `build.json` (its sources' and its own hash). `npm run build:plugin` rebuilds it |
| `plugin/model.js` | The source hash, and one machine's copy: the built file with its `GatewayConfig` module written in |
| `install.js` | Writing that copy on one machine: this PC, a Mac or a Windows machine over SSH, or a machine paired by code through its app |
| `sync.js` | Exclusive leases (`core/rojoLease.js`), the plugin script through `execute_luau`, the picker and the map |
| `links.js` | How a project reaches a Studio on another machine (SSH tunnel, Tailscale, LAN): picks the link, keeps the tunnels, relays and advertised addresses in line with the leases |
| `relay.js` | The Tailscale/LAN relay: one listener on this PC's tailnet or LAN address that forwards HTTP and WebSocket to the project's loopback Rojo, only for the lease holder's plugin secret |
| `tunnel.js` | One `ssh -N -R` forward, retried on its own with a doubling gap (modelled on `features/transfer/forward.js`) |
| `manager.js` | The plugin API (loopback only) |
| `adapters.js` | Real processes, the probe, the Rojo program, the plugin files, this PC's tailnet and LAN addresses |
| `fakes.js` | Fake processes, fake plugin Studios, fake ssh (`FakeSsh`), and `createRojoWorld` for tests |

## Creating it

```js
import { createFeature as createRojo } from './features/rojo/index.js';
const rojo = createRojo({ rules, activity, router, dataDir, now, deps: {
  leases,                    // the gateway's RojoLeases (already made in gateway.js), so studios/api see the same holders
  studios: S,                // studios.studios: snapshot() names windows and lists the picker's candidates
  isGatewayWindow: (id) => Boolean(testCopies.copies.testCopyOf(id)) || L.launcher.openedAs(id)?.launched === true,
  secrets,                   // the gateway's secret store (secrets/*): the plugin secrets' hashes
  ...fd.rojo,                // tests: processes, rojoCommand, managerPort, pluginFile, pluginsDir
}});
```

All `deps` are optional. Defaults:
- `processes`: real spawn, tasklist/ps and taskkill.
- `rojoCommand`: `RAG_ROJO`, else the bundled Rojo copied to `<dataDir>/rojo-bin`, else `rojo`. It is found on first use.
- `managerPort`: `ROJO_MANAGER_V3_DEV_PORT` while v3 runs beside the live gateway (so a dev run never takes v2's 34871), else `ROJO_MANAGER_PORT`. Use `0` for a free port, or `null` for no plugin API.
- `pluginFile`: the gateway's built plugin, `plugin/build/RobloxAgentGateway.rbxmx`. `null`: none (the install says it is not built).
- `legacyPluginFile`: Rojo Multiplex (`bin/rojo/RojoMultiplex.rbxm`), installed only as the fallback (`ROJO_PLUGIN_MANAGED` off).
- `secrets`: the secret store. Without one (or when the OS store is locked) the secrets live in memory until the gateway restarts, and an Activity event says so.
- `pluginsDir`: this PC's plugins folder: `ROJO_PLUGIN_INSTALL_FOLDER` on Windows, `ROJO_PLUGIN_INSTALL_FOLDER_MAC` on a Mac.
- `spawn`: starts the SSH tunnels' `ssh` (real `child_process.spawn`). Tests pass `FakeSsh`'s, or one that throws (`test/helpers.mjs`).
- `addresses`: this PC's `{tailscale, lan}` IPv4 addresses, read from its network interfaces (no program run).
- `relay`: makes the Tailscale/LAN relays (`relay.js createRelay`). Tests pass `FakeRelays`'s `relay` (no port opened), or a real one moved to 127.0.0.1.
- `run`: the process runner (`machines/hosts/run.js`), for installing the plugin on a Mac or Windows machine and running a project's Rojo on another machine, all over SSH. `gateway.js` passes `deps.run`; without it a remote install or a remote project says so. Tests pass `FakeRemoteHost`'s `run` or `machines/hosts/fakeRun.js`.
- `devices`: the device link (`machines/deviceLink.js`, its `call`), for installing the plugin on a machine paired by code. `gateway.js` passes it; without it that install says so.

Without `isGatewayWindow`, only windows the snapshot marks `testCopy` count as gateway-opened, so agents can never take over from an `open_place` window. Always wire it.

## Wiring steps for the integrator (gateway.js, api.js, helpers.mjs)

Done (2026-12-04): all eight steps below are in `src/core/gateway.js`, `src/core/api.js` and `test/helpers.mjs`; `test/gateway-wiring.test.mjs` covers them end to end. They stay here as the record of what the wiring does.

1. **Create it before test copies.** Pass `deps.projects: rojo.projects` to `createTestCopies`, replacing `NO_PROJECTS`. `rojo.projects.find(q)` returns `{project: {id, name, projectPath}}` or `{error}`.
2. **Add it to `features`** (the `router.use` tools list, `start`, `stop`). Its tools are `rojo_projects` (readOnly), `rojo_project` and `rojo_connect` (not readOnly). They are gateway-own tools; none `extendsStudioTool`.
3. **Studios hooks:**
   - Set `rojoProjectsOf: rojo.rojoProjectsOf`. It answers the same as today's lambda over `leases`.
   - Replace `S.onGone((id) => leases.onStudioGone(...))` with `S.onGone((id) => rojo.onStudioGone(id))`. That version also records the "freed" Decisions in Activity; today's wiring drops them.
4. **App quit:**
   - `gateway.close()` calls `stop()`, which keeps the Rojo servers running so the next gateway adopts them (an update or restart).
   - When the app really quits, call `features.rojo.shutdown({ quit: true })` first. That stops every server (`ROJO_STOP_ON_QUIT`).
5. **Tests, which matters:**
   - Add `rojo: { managerPort: null, processes: new FakeRojoProcesses().adapter(), rojoCommand: 'rojo-fake', pluginFile: null }` to `testDeps().features` in `test/helpers.mjs`.
   - Otherwise every e2e gateway would try to bind port 34871 and could start real Rojo.
6. **Devices map:** change `rojo: leases.list()` in `api.js devicesMap()` to `rojo: rojo.api.map()`. It keeps the `{project, holder, also}` keys and adds `name, label, host, port, state, link, syncing`.
7. **Dashboard routes:** mount them in `api.js` as below. `api` functions answer with plain bodies:
   - `{error, notFound: true}` → 404
   - `{error, refused: true, reason}` → 403 (`reason` is the rule or constant)
   - other `{error}` → 400
   - `statusOf(body)` in `manager.js` does this mapping.
8. **Instructions:** none needed. `AGENT_TEXT_INSTRUCTIONS_USE_GATEWAY_TOOLS` already names `rojo_connect`.

### Dashboard routes (`rojo.api`)

| Method and path | Who | Calls | Answer |
|---|---|---|---|
| `GET /api/rojo/projects` | any | `api.list()`, `api.summary()` | `{projects, summary: {running, configured, rojo, managerPort, machines}}` |
| `POST /api/rojo/projects` | hub; `full()` with a `machine` or `start: true` | `api.add({projectPath, start, machine?})` | `{project, existing?}` (201 when new). `machine`: a project whose folder is on that machine, served there. Devices' "Host a Rojo project here" sends `{machine, projectPath, start: true}` |
| `POST /api/rojo/projects/:id/start\|stop\|restart` | hub; `full()` | `await api.act(id, action)` | `{project}` |
| `DELETE /api/rojo/projects/:id` | hub; `full()` for a remote project or one whose server runs | `await api.remove(id)` | `{removed}`, or `{error}` when a remote server could not be stopped (the project stays) |
| `GET /api/rojo/projects/:id/logs` | any | `api.logs(id)` | `{project, lines, logPath}` |
| `DELETE /api/rojo/projects/:id/logs` | hub | `api.clearLogs(id)` | `{ok, lines: []}` |
| `POST /api/rojo/plugin/install` | hub; `full()` | `api.installPlugin({machine?})` | `{installed, removed, machine}` (`removed`: the old plugin files it deleted) or `{error}` (500); 409 in observe mode |
| `GET /api/rojo/projects/:id/windows` | any | `api.windows(id)` | the picker (below) |
| `POST /api/rojo/projects/:id/sync` | hub; `full()` | `await api.pick(id, {action, target_studio_id?})` | `{ok, action, holder, previous?, released?}` or `{ok: false, error, refused?, reason?}` |

**Picker** (`windows`). It returns `{project, holder, windows}`:
- `holder` is `{target_studio_id, machine, name, since, by, gone, userStudio}` or `null`.
- `windows` lists every listed Studio with `target_studio_id, machine, name, placeId`, plus:
  - `kind`: `'user'`, `'opened'` or `'testCopy'`
  - `holds`
  - `placeMatches` (the project's `servePlaceIds`)
  - `allowed`, with `why` and `reason` when the rules refuse it
- Order: the holder first, then the place's windows, then others, then refused ones.

**Picker choices** (`sync` body `action`):
- `move` syncs into `target_studio_id`. The user may take a project from any window, their own included. A move is a takeover Decision with `by: 'user'`.
- `disconnect` stops the holder's sync. It is an error if nobody holds it.
- `none` means nobody syncs it. It is fine if nobody already does.

### The plugin API (`ROJO_MANAGER_PORT`, served by the feature itself)

The routes are the same as v2's: `GET /api/projects` `{version: 1, projects}`, `GET /api/status`, `POST /api/projects` (this PC only), `POST /api/plugin/install`, `GET|DELETE /api/projects/:id/logs`, `POST /api/projects/:id/start|stop|restart`, and `DELETE /api/projects/:id`. The gateway's plugin adds `POST /api/plugin/projects`, `/api/plugin/report`, `/api/plugin/connect` and `/api/plugin/disconnect` (below).
- Every request must carry a machine's plugin secret in the `ROJO_PLUGIN_SECRET_HEADER` header (`ROJO_PLUGIN_API_REQUIRES_SECRET`, while `ROJO_PLUGIN_MANAGED`). Without it: 401, and one Decision per kind of refusal. The plugin routes are pinned to the secret's machine, whatever `machine` the body names, and a session id another machine's window used never names a window here.
- Another machine's plugin (its secret, through the forwarded port) gets only the panel's routes (`ROJO_PLUGIN_API_OTHER_MACHINES_PANEL_ONLY`): the project list, status, `/api/plugin/*`, and start of a project whose lease its machine holds. Adding, stopping, deleting and installing answer 403 "Only the hub manages Rojo projects", one Decision per machine and kind.
- Watching only (`GATEWAY_MODE` observe) answers 409 to what the dashboard also gates: install, start/stop/restart, an add with `start`, and deleting a running or remote project.
- It answers only to a loopback Host.
- It takes changes only with no Origin or a loopback one.
- It sends CORS `*` (`ROJO_PLUGIN_CORS_ORIGINS`).
- While the port is busy it retries every `ROJO_MANAGER_RETRY_MS`, and records one Decision.

## The gateway's plugin (`ROJO_PLUGIN_MANAGED`, on)

Design: `docs/rebuild/rojo-plugin.md`; panel: Gemini's r22 layout (the user's pick B), with his calm rules on top. One plugin, "Gateway" (dock tab and toolbar button, `ROJO_GATEWAY_PLUGIN_NAME`), replaces Rojo Multiplex and v2's small gateway plugin. It is Rojo's own client, vendored from the user's Rojo Multiplex fork (`plugin/SOURCE.json` names the commit, the packages and every change), with the project list, the leases and the sync address coming from the gateway.

- **The panel.** Header: the red Syncing pill (Rojo's R mark + "Syncing", Rojo-red outline; the panel's only icon) while this window syncs, else "Projects <count>". The project this window syncs is pinned in one card on top (`App/Gateway/ActiveCard`): its name with a quiet "This window" on the right (an agent's sync: "Agent syncing <project>", words only), "Served from <host machine>", Disconnect, and a quiet "Details · 2m ›" (time since Rojo last applied changes; amber only when Rojo could not apply something) that opens Rojo's own patch/diff/error pages. Every other project is a row under "Other projects" (the place's own first): name, host machine and one button, Sync (free) or Move here (held by another window this one may take it from); a project held elsewhere adds a quiet line "In MacBook › Hollow Game copy"; a row this window can't sync has no button and says why in its tooltip. A row at rest has no label. Move here is confirmed in the row itself: "Move <project> here?", the holder's window, "Stops it there and syncs here." ("Stops your own window there, syncs here." when it is the user's Studio), Cancel and Move here, the only amber in the panel; the other rows and the card fade. No refresh button (the panel polls), no spinners. A footer names this window as the gateway sees it, with a gear for Rojo's settings; when the gateway can't be reached it says "Can't reach the gateway" with Retry and the buttons go grey. Rojo's update check, auto-reconnect and sync reminders are left out.
- **Building.** `npm run build:plugin` (`scripts/build-plugin.mjs`) runs the local `rojo build plugin/plugin.project.json` into `plugin/build/RobloxAgentGateway.rbxmx` and writes `build.json` (the sources' hash, the built file's hash, the Rojo version). The built file is checked in, so installing needs no Rojo or Rust; `test/rojo-plugin.test.mjs` fails when the build is older than its sources or was changed by hand. Rebuild after any change under `plugin/`. `v3/.gitattributes` keeps `plugin/build/` byte for byte.
- **Installing** (`installPlugin`, Projects page "Install Studio plugin", behind `full()`). Each machine gets its own copy: the build with its `GatewayConfig` module written in (`plugin/model.js`): the port it finds the plugin API on (this PC's own; another machine's `localhost:ROJO_MANAGER_PORT`, forwarded over SSH), its machine id, and a new secret. It writes `ROJO_GATEWAY_PLUGIN_FILE_NAME` (through a `.part` file and a rename) and deletes `ROJO_GATEWAY_PLUGIN_OLD_FILE_NAMES` (Rojo Multiplex and v2's `AgentGatewayRojo.rbxmx`, by exact name; no other plugin is touched). Another machine (`install.js`): a Mac is one ssh command, the bytes raw on stdin; a Windows machine is one ssh command `powershell <STUDIO_HOST_POWERSHELL_ARGS> <encoded script>` (read the same whether its OpenSSH default shell is cmd or PowerShell), the bytes on stdin as base64 lines the script decodes (PowerShell over SSH reads stdin only through `$input`), written into that user's `%LOCALAPPDATA%\Roblox\Plugins`; the answer names the old files it found and removed. A machine paired by code gets the bytes over the device link in pieces (`plugin.installChunk`, then `plugin.install`) and its app writes them in its own plugins folder. The bytes carry the secret, so they never go on a command line. Only the gateway's own plugin file names are ever written or removed (`install.js PLUGIN_FILE_NAMES`; the device app checks them too). Restart Studio afterwards.
- **The machine secret.** Each install issues `ROJO_PLUGIN_SECRET_BYTES` random bytes for that machine (`pluginSecrets.js`). The secret store keeps only its hash (`ROJO_PLUGIN_SECRET_PREFIX<machine>.<sha256>`), the newest `ROJO_PLUGIN_SECRETS_PER_MACHINE` per machine; nothing logs it. The plugin sends it in `ROJO_PLUGIN_SECRET_HEADER` on every request, to the plugin API and to the Rojo server: the header is added in one place, `plugin/src/GatewayAuth.lua`, which `http/init.lua` (every HTTP request) and `ApiContext.lua` (the WebSocket) call. The plugin API refuses a request without a known secret (401) and pins the plugin routes to its machine.
- **Projects** (`POST /api/plugin/projects`, and in every report answer): `{window, holds, projects}`. Each project: `id, name, machine, hostLabel, host, port, state, placeIds, placeMatches`, its `holder` (`{studioId, machine, machineLabel, name, userStudio, by}`) and the `action` this window may take: `here`, `sync`, `move` or `none`, with `why`. `host`/`port` are the address this window's Rojo connects to.
- **Sync / Move here** (`POST /api/plugin/connect`, `{project, takeover?, confirm?}`): the lease first, then the links are readied, then the plugin connects Rojo to the address the gateway answered with. The lease rules are the agents': exclusive (`ROJO_CONNECT_EXCLUSIVE`), takeover only with an explicit Move here (`ROJO_CONNECT_TAKEOVER`). A window the gateway opened never takes the user's own Studio's sync (`ROJO_CONNECT_KEEP_USER_STUDIO`); the user may move it from their own panel after the confirm (`confirm: true`), recorded as `by: 'user'`. On a move the previous window is told to disconnect. The place's own project is accepted without the "Accept" click (`ROJO_GATEWAY_PLUGIN_AUTO_ACCEPT_PLACE_PROJECT`); another place's waits for it.
- **Report** (`POST /api/plugin/report`, every `ROJO_GATEWAY_PLUGIN_REPORT_SECONDS`): what Rojo syncs in the window. A sync the window holds is kept. One started by hand takes the lease under the same rules (`by: 'plugin'`), or the answer says `disconnect` and why. A window that stopped syncing frees its lease, except during `ROJO_GATEWAY_PLUGIN_CONNECT_GRACE_SECONDS` after a connect.
- **Disconnect** (`POST /api/plugin/disconnect`): the window's leases go.
- **Agents** keep syncing through `rojo_connect`: its script (`luau.js`) calls the plugin's automation API (`CoreGui.RobloxAgentGateway`, version `ROJO_GATEWAY_PLUGIN_AUTOMATION_VERSION`: Connect takes the gateway's host and port), and falls back to a Studio still running Rojo Multiplex (`CoreGui.RojoMultiplex`).
- **Which window.** `rojo_connect`'s script stamps the window's id into the plugin's CoreGui folder (`StudioId`). Without a stamp, the session it was matched to before, else the one listed window on its machine with its place, else with its name, else the only window there. A window it can't name can't hold a lease, so a hand sync there is refused and disconnected (`ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY`, one Decision per session).
- **Version.** It reports `ROJO_GATEWAY_PLUGIN_VERSION`; an older one is told to restart Studio after the plugin is reinstalled.
- **Reaching the gateway from another machine.** The plugin API's port is forwarded to every SSH machine whose Studios may sync (`ROJO_LINKS_FORWARD_MANAGER_PORT`), not only while a lease there needs it.

**Cut-over.** (1) Set `ROJO_MANAGER_V3_DEV_PORT` to `null`, so the plugin API takes `ROJO_MANAGER_PORT`. (2) On the Projects page, Install Studio plugin on the hub and on each other machine: each gets its own copy and secret, and Rojo Multiplex goes. (3) Restart those Studios. **Fallback:** set `ROJO_PLUGIN_MANAGED` to `false` and install again: that writes Rojo Multiplex alone (as v2) and removes `RobloxAgentGateway.rbxmx`; agents' `rojo_connect` works with either.

## Projects hosted on another machine (`remote.js`)

- **Adding.** `POST /api/rojo/projects` with `machine` (behind `full()`: it reaches that machine). The machine must be reached over SSH, be a Mac (`ROJO_REMOTE_HOST_OS`), and may host (`rojo.mayHost`: set it to yes there). Its project file is read there over SSH for its name and `servePlaceIds`; its id hashes the machine and the path.
- **Serving.** `rojo serve` runs there from the project's folder (`ROJO_REMOTE_COMMAND` with `ROJO_REMOTE_PATH` in front), on loopback, its output in `ROJO_REMOTE_LOGS_FOLDER` (each check copies the last line into the hub's log). A running server is checked every `ROJO_REMOTE_CHECK_MS`, one SSH command each; a starting or failing one every pass. An unreachable host is not taken for a dead server: its pid is kept and the project says why. Starts that fail back off as crashes do.
- **Across restarts.** Its pid is saved with `host` and `placeIds`; the next gateway checks it is still Rojo there and adopts it (`ROJO_ADOPT_ACROSS_RESTARTS`). Stop, restart and quit (`ROJO_STOP_ON_QUIT`) stop it there; a server that can't be reached to stop keeps its project.
- **Who syncs it.** A Studio on its host syncs it there (`thisPC`). A Studio on the hub reaches it over an `ssh -N -L` forward on the host's link (`ROJO_TUNNEL_SSH_ARGS_LOCAL`, when `sshTunnel` is allowed). Anywhere else (a third machine, Tailscale or LAN from that host) is refused naming `ROJO_REMOTE_HOST_LINKS`.
- **The map** draws it in its host's column (`host` in `api.map()`), with the same row, Syncing wire and status as a hub project; clicking it opens the same picker, whose header names the host.
- **From the dashboard.** A machine's side panel on Devices has "Host a Rojo project here" (the hub's dashboard only): shown where `rojo.mayHost` says yes (the map's `rojoHost` role), else a disabled row whose tooltip says to allow it in Settings. It opens a small dialog (`dashboard/views/hostRojo.js`, `#/host-rojo/<machine>`): the path of a `.project.json` on that machine, and Add, which posts `{machine, projectPath, start: true}`. In observe mode the add is refused (409) and the dialog says "Watching only".

## Rules it follows

- **Who may host and sync:**
  - `rojo.mayHost` is checked on start, restart, add with start, and the polling relaunch.
  - `rojo.maySync` is checked on connect, disconnect, status and picker moves.
  - `rojo.links.allowed` is checked across machines.
  - All three come through `core/rojoAccess.js`.
  - A settings change re-checks every lease at once (`revalidateLeases()`, from `core/rulesApplied.js`): one these rules now refuse, or whose link `rojo.links.allowed` no longer allows, is released with a Decision naming the rule, and its tunnel or relay goes with it. A link that merely can't reach right now keeps its lease.
- **Across machines** (`links.js`, `core/rojoAccess.js chooseLink`): a Studio on the host gets `thisPC`. Elsewhere the first link in `ROJO_LINKS_PREFERENCE` (sshTunnel, tailscale, lan) that `rojo.links.allowed` allows and that can reach the machine is used. None allowed: refused by the rule. Allowed but none can reach (no SSH, no tailnet or LAN address): refused by `ROJO_LINKS_PREFERENCE`, saying why for each.
  - **sshTunnel**: an `ssh -N -R` forward of the project's port (`ROJO_TUNNEL_SSH_ARGS`) over the machine's own ssh arguments. The plugin there connects to `localhost:<port>`, and the server stays on loopback. rojo_connect waits up to `ROJO_TUNNEL_UP_WAIT_MS` for it, else fails with why and frees the lease. A dropped tunnel retries on its own (`ROJO_TUNNEL_RETRY_*`, each a Decision); the lease stays.
  - **tailscale / lan**: Rojo stays on loopback (`ROJO_SERVE_ADDRESS`), always. A relay (`relay.js`) listens on this PC's tailnet or LAN address at the project's port and forwards HTTP and the WebSocket to it, only for a request carrying the plugin secret of the machine that holds the project's lease (`ROJO_LINKS_RELAY_KNOWN_MACHINES_ONLY`): no or an unknown secret gets 401, another machine's 403, one Decision per kind, and nothing reaches Rojo. The secret header is not forwarded. The project list's `host` points the plugin at the relay. It starts with the lease (a relay that can't listen fails the connect with why and frees the lease) and closes when the last such lease goes; nothing polls. LAN traffic is not encrypted (Tailscale's is).
  - The plugin reads its project list only at its own `localhost:ROJO_MANAGER_PORT`, so that port is forwarded to this PC's plugin API on every SSH machine whose Studios may sync (`ROJO_LINKS_FORWARD_MANAGER_PORT`).
  - Each lease records its link. A tunnel exists while a lease on its machine needs it: it starts when the sync starts and stops when the last such lease is released, taken over or freed. After a restart, the kept leases' tunnels are started again.
  - The map's rojo entries carry `link` (RojoSync.link) and, for an SSH tunnel, `syncing.tunnel: {state, error?}`.
- **Leases kept across restarts** (`ROJO_LEASES_KEEP_ACROSS_RESTARTS`): every lease change is written to `ROJO_LEASES_FILE` (`{schemaVersion, leases}`, written whole and renamed into place), and `start()` puts them back. A kept lease whose window is not listed gets the full `ROJO_CONNECT_RELEASE_AFTER_GONE_MS` from the restart, and keeps its project if the window is listed again in time. A missing file starts empty quietly. A corrupt or newer one starts empty with a Decision; it never stops the gateway. `RojoLeases` stays pure: `save()` and `restore()` hand the data over, and the feature does the file. Gone windows are swept on every polling pass.
- **Plugin install**: `installPlugin({machine?})`: this PC by writing the files; a Mac (`ROJO_PLUGIN_INSTALL_FOLDER_MAC`) or a Windows machine (`ROJO_PLUGIN_INSTALL_FOLDER`) over its SSH link through `run`, the bytes on stdin; a machine paired by code through its app over the device link. A machine reached over SSH whose OS the gateway can't tell is refused (set its OS in Settings). The gateway's plugin while `ROJO_PLUGIN_MANAGED` (the old plugin files removed), else Rojo Multiplex. The dashboard route is behind `full()` (409 in observe mode).
- **Exclusive leases:** `ROJO_CONNECT_EXCLUSIVE`. A second window is refused, and the refusal names the holder. `takeover: true` moves the project (`ROJO_CONNECT_TAKEOVER`). On a takeover, the previous window gets a plugin `disconnect` first.
- **The user's own Studio:** `ROJO_CONNECT_KEEP_USER_STUDIO`. Agents never take a project from a window the gateway did not open, with or without `takeover`. Only the picker (`by: 'user'`) can move it.
- **Server Decisions:**
  - `ROJO_RESTART_CRASHED` (restart, with backoff)
  - `ROJO_ADOPT_ACROSS_RESTARTS`
  - `ROJO_KILL_ONLY_REAL_ROJO` (a reused pid is never killed)
  - `ROJO_START_TIMEOUT_MS` (decided once)
  - `ROJO_STOP_ON_QUIT`
  - `ROJO_MANAGER_RETRY_MS`

## Not built yet (stubs)

- **A remote host other than a Mac** (`ROJO_REMOTE_HOST_OS`): a Windows machine over SSH would need PowerShell scripts. A project on another machine reaches only that machine and the hub (`ROJO_REMOTE_HOST_LINKS`): no Tailscale or LAN from it, no chained tunnels.
- **Adding a remote project from the dashboard's screens.** The API takes `machine`; no view asks for it yet (agents' `rojo_project add` stays on the hub).
- **The plugin rewriting itself.** An older plugin is told to restart Studio; the gateway does not reinstall it by itself on a version change, and does not show "restart to update" on Devices. Stock Rojo connected to a managed project ("unmanaged sync" in the design note) is not detected.
- **Tailscale and LAN need the project list over SSH.** The gateway's plugin reads it only at its own localhost, so those links work for machines reached over SSH (the plugin API's port is forwarded). A machine reached any other way can't find the list.
- **LAN is plain HTTP.** The relay lets in only the lease holder's secret, but on the LAN the secret and the synced source cross unencrypted; someone on that network who captures the secret could use it while that machine holds the lease. Tailscale encrypts.
- **A kept lease and a slow first Studio list.** After a restart, a kept lease whose window is not listed within `ROJO_CONNECT_RELEASE_AFTER_GONE_MS` is freed (a Decision says so). The plugin keeps syncing in Studio; only the gateway's record goes.
- **The plugin on a machine paired by code can't find the gateway yet.** The install works (over the device link), but the plugin reads its project list at `localhost:ROJO_MANAGER_PORT`, which is forwarded only over SSH; the device app does not relay that port, so the panel there says "Can't reach the gateway" until it does.
- **The plugin's Luau is untested in Studio.** The tests check the build (its scripts, its config module, no test code), the API and the install; the panel and the Rojo client changes have not been run in a real Studio yet.
- **An agent's Luau in the user's own Studio** can read that machine's plugin secret and call the plugin API as the panel would (a user-confirmed Move here). The secret stops other programs and other machines, not code already running inside that Studio.
- **v2's `rojo-projects.json`** must be copied into the v3 data folder at cut-over, keeping its pids so running servers are adopted. That is the import's job (`src/import/v2.js`).
- **Time limits:** done. The Studio call for `rojo_connect` gets `timeout_seconds + ROJO_CONNECT_CALL_MARGIN_SECONDS` (20 s, as v2) through `router.forward`'s `timeoutMs`, capped at `HEALTH_FORWARD_TIMEOUT_MAX_MS`.
