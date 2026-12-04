# Rojo

`features/rojo` serves Rojo projects and syncs them into Studio windows:
- `rojo_projects`, `rojo_project`, `rojo_connect` (v2's tools, same names, arguments and result shapes; `rojo_connect` adds `takeover`)
- the Rojo Multiplex plugin API on `ROJO_MANAGER_PORT` (34871)
- the project picker the dashboard needs
- the Devices map's Rojo data

v2: `lib/rojo-projects.js`, `lib/rojo-tools.js`, `server.js:2789-2829, 3024, 3296-3324`.

| File | What |
|---|---|
| `projects.js` | One `rojo serve` per project on its own port. It saves pids and adopts running servers across restarts, restarts crashed servers with backoff, probes ports and keeps logs. Projects are hosted on the hub while `rojo.mayHost` allows it. |
| `sync.js` | Exclusive leases (`core/rojoLease.js`), the plugin script through `execute_luau`, the picker and the map |
| `links.js` | How a project reaches a Studio on another machine (SSH tunnel, Tailscale, LAN): picks the link, keeps the tunnels and serve addresses in line with the leases |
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
  ...fd.rojo,                // tests: processes, rojoCommand, managerPort, pluginFile, pluginsDir
}});
```

All `deps` are optional. Defaults:
- `processes`: real spawn, tasklist/ps and taskkill.
- `rojoCommand`: `RAG_ROJO`, else the bundled Rojo copied to `<dataDir>/rojo-bin`, else `rojo`. It is found on first use.
- `managerPort`: `ROJO_MANAGER_V3_DEV_PORT` while v3 runs beside the live gateway (so a dev run never takes v2's 34871), else `ROJO_MANAGER_PORT`. Use `0` for a free port, or `null` for no plugin API.
- `pluginFile`: the bundled `bin/rojo/RojoMultiplex.rbxm`.
- `pluginsDir`: this PC's plugins folder: `ROJO_PLUGIN_INSTALL_FOLDER` on Windows, `ROJO_PLUGIN_INSTALL_FOLDER_MAC` on a Mac.
- `spawn`: starts the SSH tunnels' `ssh` (real `child_process.spawn`). Tests pass `FakeSsh`'s, or one that throws (`test/helpers.mjs`).
- `addresses`: this PC's `{tailscale, lan}` IPv4 addresses, read from its network interfaces (no program run).
- `run`: the process runner (`machines/hosts/run.js`), for installing the plugin on a Mac over SSH. `gateway.js` passes `deps.run`; without it a remote install says so.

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
| `POST /api/rojo/projects` | hub | `api.add({projectPath, start})` | `{project, existing?}` (201 when new) |
| `POST /api/rojo/projects/:id/start\|stop\|restart` | hub | `await api.act(id, action)` | `{project}` |
| `DELETE /api/rojo/projects/:id` | hub | `await api.remove(id)` | `{removed}` |
| `GET /api/rojo/projects/:id/logs` | any | `api.logs(id)` | `{project, lines, logPath}` |
| `DELETE /api/rojo/projects/:id/logs` | hub | `api.clearLogs(id)` | `{ok, lines: []}` |
| `POST /api/rojo/plugin/install` | hub | `api.installPlugin()` | `{installed}` or `{error}` (500) |
| `GET /api/rojo/projects/:id/windows` | any | `api.windows(id)` | the picker (below) |
| `POST /api/rojo/projects/:id/sync` | hub | `await api.pick(id, {action, target_studio_id?})` | `{ok, action, holder, previous?, released?}` or `{ok: false, error, refused?, reason?}` |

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

The routes are the same as v2's: `GET /api/projects` `{version: 1, projects}`, `GET /api/status`, `POST /api/projects`, `POST /api/plugin/install`, `GET|DELETE /api/projects/:id/logs`, `POST /api/projects/:id/start|stop|restart`, and `DELETE /api/projects/:id`.
- It answers only to a loopback Host.
- It takes changes only with no Origin or a loopback one.
- It sends CORS `*` (`ROJO_PLUGIN_CORS_ORIGINS`).
- While the port is busy it retries every `ROJO_MANAGER_RETRY_MS`, and records one Decision.

## Rules it follows

- **Who may host and sync:**
  - `rojo.mayHost` is checked on start, restart, add with start, and the polling relaunch.
  - `rojo.maySync` is checked on connect, disconnect, status and picker moves.
  - `rojo.links.allowed` is checked across machines.
  - All three come through `core/rojoAccess.js`.
- **Across machines** (`links.js`, `core/rojoAccess.js chooseLink`): a Studio on the host gets `thisPC`. Elsewhere the first link in `ROJO_LINKS_PREFERENCE` (sshTunnel, tailscale, lan) that `rojo.links.allowed` allows and that can reach the machine is used. None allowed: refused by the rule. Allowed but none can reach (no SSH, no tailnet or LAN address): refused by `ROJO_LINKS_PREFERENCE`, saying why for each.
  - **sshTunnel**: an `ssh -N -R` forward of the project's port (`ROJO_TUNNEL_SSH_ARGS`) over the machine's own ssh arguments. The plugin there connects to `localhost:<port>`, and the server stays on loopback. rojo_connect waits up to `ROJO_TUNNEL_UP_WAIT_MS` for it, else fails with why and frees the lease. A dropped tunnel retries on its own (`ROJO_TUNNEL_RETRY_*`, each a Decision); the lease stays.
  - **tailscale / lan**: the server is restarted on this PC's tailnet or LAN address (`rojo serve --address <ip>`) and the project list's `host` points the plugin there. When that sync ends the server goes back to loopback (`ROJO_SERVE_ADDRESS`).
  - The plugin reads its project list only at its own `localhost:34871`, so every cross-machine sync on an SSH machine also forwards `ROJO_MANAGER_PORT` there to this PC's plugin API (`ROJO_LINKS_FORWARD_MANAGER_PORT`).
  - Each lease records its link. A tunnel exists while a lease on its machine needs it: it starts when the sync starts and stops when the last such lease is released, taken over or freed. After a restart, the kept leases' tunnels are started again.
  - The map's rojo entries carry `link` (RojoSync.link) and, for an SSH tunnel, `syncing.tunnel: {state, error?}`.
- **Leases kept across restarts** (`ROJO_LEASES_KEEP_ACROSS_RESTARTS`): every lease change is written to `ROJO_LEASES_FILE` (`{schemaVersion, leases}`, written whole and renamed into place), and `start()` puts them back. A kept lease whose window is not listed gets the full `ROJO_CONNECT_RELEASE_AFTER_GONE_MS` from the restart, and keeps its project if the window is listed again in time. A missing file starts empty quietly. A corrupt or newer one starts empty with a Decision; it never stops the gateway. `RojoLeases` stays pure: `save()` and `restore()` hand the data over, and the feature does the file. Gone windows are swept on every polling pass.
- **Plugin install**: `installPlugin({machine?})`: this PC by copying, or a Mac over its SSH link through `run` (the bytes go on stdin to `ROJO_PLUGIN_INSTALL_FOLDER_MAC`). The dashboard route is behind `full()`.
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

- **Hosting a project on a machine other than the hub.** Projects are served from this PC's disk only; `rojo.mayHost` on another machine does not make it serve anything. Cross-machine links carry hub projects to other machines' Studios, never the other way.
- **The gateway's own Rojo plugin:** `ROJO_PLUGIN_MANAGED`, off. The plugin today is Rojo Multiplex, and it does not read leases. If someone connects a window by hand in Studio, the gateway does not see it. `status` reports the plugin's own view, without reconciling it with the leases.
- **Tailscale and LAN need the project list over SSH.** Rojo Multiplex reads its list only at its own localhost, so those links work for machines reached over SSH (the manager port is forwarded). A machine reached any other way can't find the list.
- **A kept lease and a slow first Studio list.** After a restart, a kept lease whose window is not listed within `ROJO_CONNECT_RELEASE_AFTER_GONE_MS` is freed (a Decision says so). The plugin keeps syncing in Studio; only the gateway's record goes.
- **Installing the plugin on a remote Windows machine** over SSH is not built (Macs only); it says so.
- **v2's `rojo-projects.json`** must be copied into the v3 data folder at cut-over, keeping its pids so running servers are adopted. That is the import's job (`src/import/v2.js`).
- **Time limits:** done. The Studio call for `rojo_connect` gets `timeout_seconds + ROJO_CONNECT_CALL_MARGIN_SECONDS` (20 s, as v2) through `router.forward`'s `timeoutMs`, capped at `HEALTH_FORWARD_TIMEOUT_MAX_MS`.
