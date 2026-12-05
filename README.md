# RAG - Roblox Agent Gateway

A persistent Windows desktop app that bridges Roblox Studio on multiple machines into one shared tool set, serves your Rojo projects so agents can sync them into Studio, and is the only path through which agents upload assets to Roblox: every upload, gamepass, product and badge is a batch request that waits for your approval on the app's Assets tab.

Until 2026-10-29 it was called Studio MCP Gateway, and Rojo projects ran in a separate Rojo Multiplex app. The first start under the new name moves the data folder from `%APPDATA%\studio-mcp-gateway` to `%APPDATA%\roblox-agent-gateway`.

- **MCP endpoint:** `http://127.0.0.1:4747/mcp` (Streamable HTTP)
- **Routing:** every Studio-bound tool call names its Studio with `target_studio_id` - including every asset upload
- **Desktop app:** the dashboard opens in its own Electron window; asset requests raise a desktop notification and a taskbar badge
- **Tray:** green means all machines connected, amber means partial, red means none, and gray means starting. The tooltip and menu show how many asset requests are waiting. Closing the window keeps the gateway running; click the tray icon to reopen it.

## How routing works

Each machine (backend) in `config.json` runs an MCP server as a supervised stdio child process (local `mcp.bat`, or over SSH for remote machines), with auto-reconnect and one retry per tool transaction.

Tools are unified rather than namespaced per machine:

1. `list_roblox_studios` merges the open Studios from every machine. Each entry has a machine-prefixed `target_studio_id`, such as `win:<id>` or `mac:<id>`, plus `name`, `machine` and - once the gateway has read it - `place` (place id, universe id, name, creator type and creator id) or `placeProblem`.
   Notes that apply to several Studios (`agentPlay: false`, `autoPick: false`, `testCopy: true`) are given once under `notes`, not on every entry. `compact: true` returns one row per Studio instead: `[target_studio_id, name, placeId, flags]`.
2. Every Studio-bound tool call includes that `target_studio_id`. The gateway strips it, fills in the proxy's own per-call `studio_id`, and forwards the call. Nothing is remembered between calls, so several agents can drive different Studios on the same machine at once.

A local Windows backend whose command is a `StudioMCP.exe` inside a `Roblox/Versions/version-<hash>` folder runs the current Studio's `StudioMCP.exe` instead. That is the one the `roblox-studio:` protocol is registered to, or failing that the newest version folder. Studio installs every update into a new folder, so a pinned path would otherwise keep running the old MCP server. Each machine's tool list is read when the gateway connects to it, so a tool a Studio update adds appears after that machine reconnects (`gateway_restart`, or a gateway restart).

The gateway expects the current Roblox Studio MCP proxy, which takes `studio_id` on every call. Older builds that exposed a mutable `set_active_studio` pointer are not driven; the gateway logs a warning at connect time and hides that tool.

Gateway meta-tools are `gateway_status` (diagnostics, including the place cache and pending approvals) and `gateway_restart` (recover a machine). Agents open places with `open_place`, which never opens a place twice (see [Opening places](#opening-places)), and are told never to launch Studio any other way. They close windows with `close_studio` (see [Closing Studios](#closing-studios)).

`get_console_output` takes `errors_only` (with `warnings` for warnings too), `since` (an ISO time or Unix seconds) and `tail` (the last N lines). `errors_only` and `since` read each running datamodel's LogService, which records every line's type and time; Studio's own console output has neither. With none of them, the call goes to Studio as before.

Studio marks `list_roblox_skills`, `get_roblox_skill` and `list_roblox_studios` as always loaded (`anthropic/alwaysLoad`), which puts their full descriptions in every agent session's prompt. The gateway removes that flag from the two skill tools, so they load on demand like the rest, and gives all three short descriptions.

Tools can be disabled per machine (`disabledTools` entries such as `"win:http_get"`). A disabled tool is refused for that target machine but remains available through other machines that provide it. Roblox's own URL-based `upload_image` (which uploads as whatever account Studio is logged into, with no approval) is disabled by default on first run in favour of the gateway's approved `upload_images`; re-enable it from the Tools page if you want it.

## History and intent

Every tool takes an `intent`: one short sentence from the agent on why it is making that call ("Start a playtest to check the sword swing plays on click"). It is required on every tool that changes something and optional on reads (`list_roblox_studios`, `get_studio_state`, `inspect_instance`, `script_read` and the like). The gateway takes it out before forwarding, so no backend or gateway tool ever sees it, and a call without one is still run.

The dashboard's **History** page lists every call agents made through the gateway, newest first: what it did (`start_stop_play` reads as "Start playtest" or "Stop playtest"), the intent, the device it ran on (machine name and label, e.g. `Office Mac (SSH) (mac)`), the place open in that Studio (name and place id, or "unpublished"), the `target_studio_id`, how long it took and how it ended. Click a call for its arguments (long strings cut to 400 characters; a Luau script shown as text), its result or error, and its timing. Reads are hidden unless *Include reads* is ticked; the page also filters by device, errors and free text. Calls the gateway makes on its own (place probes, transfer chunks, playtest polling) are not agent calls and stay in the activity log instead.

Finished calls are appended to `logs/history.jsonl`, and the newest 2000 are read back at startup. The file is rotated to `.old` past 5 MB. An optional `history` block in `config.json` overrides `limit` and `maxFileBytes`. `GET /api/history?limit=N` returns the same entries as JSON.

## Which place a Studio has open

For every open Studio the gateway reads `game.PlaceId`, `game.GameId` (the universe), `game.CreatorType` and `game.CreatorId` out of the DataModel and caches them per `target_studio_id`. The cache is refreshed in the background whenever the Studio list is read, dropped when a Studio closes, and never trusted for an upload past ten minutes without being read again.

Nothing is cached unless it passed validation: the place id, universe id and creator id must all be positive integers and the creator type must be `User` or `Group`. An unpublished place (PlaceId 0) or a place reporting creator 0 is recorded as a problem, shown on the Studios page, and refused by every asset tool until the place is published and reopened. A garbage answer from a Studio is never data.

## Studios that stop answering

A Studio can accept its MCP connection and then never answer a call: it is still loading, a modal dialog is up, or its main thread is busy. One such window must not take its machine down with it, so the gateway handles it on its own:

- **Short probes.** The place read in `list_roblox_studios` waits at most `probeTimeoutMs` (8 s) per Studio, all Studios in parallel. A Studio that does not answer is listed with `state: "unresponsive"`, `since`, `lastError` and its last good place marked `stale`. Every other entry has `state: "ok"`.
- **Circuit breaker.** One timeout marks the Studio unresponsive and triggers an immediate re-check. A second timeout (or a single ordinary call that waited out the full `callTimeoutMs`, 90 s) quarantines it. While it is quarantined, calls to it fail fast with an explanation and are never sent. `get_studio_state` answers "connected but not responding" instead of timing out. A cheap background re-check (`get_studio_state`) runs with backoff from `quarantineMs` (15 s) to `maxQuarantineMs` (2 min). Any answer, from a re-check or from a call already in flight, lifts the quarantine at once. A timeout while another call to the same Studio is running counts as busy, not stuck, and is not held against it.
- **Restarts are scoped.** A timeout never restarts a machine's backend by itself. The backend is restarted only when it stops answering an MCP ping (5 s), or when every Studio on the machine is quarantined (at most once per `allStuckRestartCooldownMs`, 10 min). Each restart is recorded with its reason as `lastRestart: { at, reason, triggeringCall }` per machine in `gateway_status`, alongside a `restarts` count.
- **Naming without Luau.** When a Studio has no title and its place cannot be read, the gateway names it from the machine's Studio processes (the same `ps` / PowerShell reads `open_place` uses). The proxy's GUID appears in none of them, so processes belonging to Studios whose place is known are set aside by place id, file or window title. If exactly one process is left, the entry gets its `identity` (pid, window title, launch place or file, process uptime). If several are left, it gets them as `candidates`. The name says what is known, for example `Unresponsive Studio (pid 4242 up 15m, listed for 2m)`. It is never just the GUID.

Unresponsive Studios are listed under `unresponsiveStudios` in `gateway_status` and flagged on the Studios page. The timings can be overridden with an optional `health` block in `config.json` (`probeTimeoutMs`, `callTimeoutMs`, `quarantineAfter`, `quarantineMs`, `maxQuarantineMs`, `allStuckRestartCooldownMs`, all in milliseconds except `quarantineAfter`).

## Asset uploads

Every tool that creates something permanent is a **batch** bound to one Studio. The gateway resolves the place, universe and creator from that Studio and creates everything under that creator - `groupId` when the place belongs to a group, `userId` otherwise - signed with the Open Cloud key of the account that is active in Settings > Accounts. A user-owned place can only be uploaded to by that same user's account; the gateway says so on the card and refuses to send anything otherwise.

| Tool | What it does |
|---|---|
| `upload_images` | `.png .jpg .jpeg .bmp .tga`, ≤8000×8000; a list of `{file, name?, description?}` or a `folder` |
| `upload_audios` | `.mp3 .ogg .wav .flac`, ≤7 min - the card plays every file |
| `upload_videos` | `.mp4 .mov`, ≤5 min, ≤4096×2160 |
| `upload_models` | `.fbx .gltf .glb .rbxm .rbxmx` |
| `upload_meshes` | `.fbx .gltf .glb` uploaded as Models, then inserted into the target Studio under `parent` (default `game.Workspace`) with `InsertService:LoadAsset` |
| `upload_game_passes` | a list of `{name, description?, price, icon?}`; returns each new id |
| `update_game_passes` | edit existing gamepasses: name, description, price, on-sale state, icon; read back afterwards |
| `upload_products` | a list of `{name, description?, price, icon?}`; returns each new id |
| `update_products` | edit existing developer products: name, description, price, on-sale state, icon; read back afterwards |
| `upload_badges` | a list of `{name, description?, icon?}`; quota-aware as a batch, blocked past the free quota unless `paid` is set |
| `update_badges` | rename / re-describe existing badges |
| `asset_request_status` | long-poll a pending request |
| `cancel_asset_request` | withdraw a still-pending request (`request_id`, `reason`); refused once approved or decided |
| `asset_context` | resolve a Studio's place, creator, credential state and badge quota; read-only |

Every tool takes `target_studio_id` and `model` (the agent's own model name; the gateway writes the `Uploaded in an automation by <model>` attribution itself, stripping any the caller wrote). Every result is structured (`structuredContent` plus the same JSON as text): `request_id`, `state`, `decided_by`, `place`, and `items[]` with `asset` (file, instance path or edited id, where there is one), `name`, `ok`, `id` / `reference` and `error`. A batch with some failures is reported entry by entry, because the ones that worked are permanent.

### How a request flows

1. The agent calls a tool. The gateway validates the whole batch first - files, names, prices, duplicate names, Roblox's hard limits - and refuses it before anything is queued if it cannot be honoured.
2. A card appears on the Assets tab and a desktop notification fires. Media is copied into `snapshots/`; the preview, the screening and the upload all use that copy, so later changes to the source do not change the request.
3. The MCP call blocks for the approval wait window (default 110 s). Approve runs the Open Cloud calls one entry at a time and returns the ids; Deny returns the reason. If the wait elapses first, the result says `STILL PENDING` and the agent long-polls `asset_request_status`.
4. Undecided requests expire after the request lifetime (default 24 h).
5. An agent that no longer wants a pending request withdraws it with `cancel_asset_request`. It becomes `cancelled` (not `denied`): it leaves the queue, nothing goes to Roblox, History shows the agent's reason, and any call waiting on it returns `state: "cancelled"`. A request that is approved, uploading or already decided cannot be cancelled. MCP calls are stateless and requests don't record which agent made them, so any agent can cancel any pending request; each cancel is logged with the agent's model and reason, and the call (with its intent) appears in History.

`upload_meshes` is `upload_models` plus the step that puts the result in the game. Open Cloud's `Mesh` asset type only accepts re-uploads from Asset Delivery, so a mesh file goes up as a `Model` and Roblox's importer turns it into MeshParts. The `parent` path is resolved in the Studio before anything is queued, and after each upload the gateway loads the new asset there, names it, selects it and records one undo step. Each entry reports `inserted: {ok, path, className, meshParts}`. A failed insert (Studio closed, in play mode, asset not loadable yet) comes back as `inserted.error` with the upload's id intact.

Animations are different: `upload_animations` takes `instance_paths` of KeyframeSequences in the target Studio and runs `AssetService:CreateAssetAsync` inside that Studio, under the account logged into it (or `group_id`), with no approval step - exactly what a bulk-uploader plugin does. It returns the same per-entry shape.

Requests carrying no image at all - audio, video, models, a gamepass or product with no icon, a badge rename - go straight through unless that rule ("Auto-approve anything without images") is switched off in the Assets settings. Only images are ever screened, so a request without one has nothing to wait for. With that rule off, the narrower one applies: requests with nothing to look at or play still pass, while audio and video wait because you can still play them. Any request carrying an image always needs the screening's verdict or your decision, whichever rules are on.

### Screening

Every request carrying an image is screened: `upload_images` batches, and the icons on `upload_game_passes`, `update_game_passes`, `upload_products`, `update_products` and `upload_badges`. While one waits, its images are checked against the Roblox Community Standards by Codex (`gpt-5.6-luna` at `max` reasoning by default, with a 10-minute limit per call and `gpt-reserve` as the fallback when the first model is out of usage; the model, effort and limit are all in the Assets settings). Only the artwork is sent: never the titles, descriptions or prices. A batch larger than one call can carry is screened in several calls and the verdicts merged, so every image is seen; each concern names the image it is about. An image in a format the model cannot be shown (`.tga`) is not screened and waits for you.

| Verdict | What happens |
|---|---|
| `clear` | auto-approved only when every file in the request was a screened image; otherwise waits for you |
| `caution` | waits for you - open the card and read the concerns |
| `violation` | auto-denied |

Both automatic rules are switchable in the Assets settings, as is the pass-through for requests without images. **Auto-approve when clear is the setting that lets artwork reach Roblox with no human in the loop.** With screening off, every request carrying an image waits for you. The prompt lives in `reference/screening-prompt.md` and the standards in `reference/community-standards.md`; both are re-read on every screening.

### Accounts

Credentials belong to a Roblox **user**: an Open Cloud key is issued by a user and a `.ROBLOSECURITY` cookie is that user's session. Which creator an asset lands under is a property of the place, read from the Studio, never typed. Exactly one account is active at a time; whichever is active when you click Approve is the account that signs the upload. Keys can be scoped per kind of asset. Pasting a cookie makes the gateway ask Roblox who it belongs to. Secrets never leave the process - the window only learns that one is set and how long it is.

### Locking uploads

**Lock uploads** in the Assets settings is a hard stop, checked inside the approval queue at the last moment before anything leaves the machine. Requests still arrive and are still screened; approving one records the decision and sends nothing. `--lock-uploads` on the command line forces it on for the whole run.

### Bleeding transparent edges

**Bleed transparent edges (chipng)** in the Assets settings is on by default. Every PNG headed for Roblox - uploaded images and the icons on gamepasses, products and badges - is run through [chipng](https://github.com/rbxxaxa/chipng)'s alpha bleeding (urraka's [alpha-bleeding](https://github.com/urraka/alpha-bleeding) algorithm) before the request is made: fully transparent pixels keep alpha 0 but take the average colour of their visible neighbours, so edges do not go dark when Roblox scales the image. It happens in-process with no extra dependency, and the bled copy is what gets previewed, screened, snapshotted and uploaded. PNGs with no transparent pixels to fix, 16-bit PNGs and non-PNG formats go up untouched; a PNG the codec cannot read (e.g. interlaced) is uploaded as-is with a warning on the card.

### Migrating from the standalone Roblox Asset Gateway

On first start with no `accounts.json` of its own, the gateway imports accounts, the upload ledger, the request history with its media snapshots, and the screening settings from the old app's data directory (`%APPDATA%\rbx-asset-gateway`, or a sibling `rbx-asset-gateway` checkout, whichever is newer). Requests that were still undecided there are marked expired; ask the agent to submit them again. After that the old app can be uninstalled and its `asset_gateway` entry removed from every MCP client config.

## Rojo projects

The Projects page serves one `rojo serve` per `.project.json`, each on a port it keeps (34900 upward), so every Studio window can sync a different project. It replaced the Rojo Multiplex desktop app and took over its projects and ports. The Rojo Multiplex Studio plugin still reads the project list from `http://localhost:34871/api/projects`, which the gateway now answers.

- **The servers outlive the app.** They are started detached and their pids kept in `rojo-projects.json`, so a restart or `npm run update` adopts them and Studios stay synced. Quitting the app stops them. A started project is restarted (with backoff) if it crashes.
- **Rojo itself** is the bundled 7.7.1 build from the [rojo-multiplex](https://github.com/CountMyBands/rojo-multiplex) fork, which also fixes syncing through Windows symlinks. It runs from a copy in the data folder (`rojo-bin\rojo-<hash>.exe`) because Windows locks a running exe and the build must be able to replace the bundled one. Set `RAG_ROJO` to use another Rojo, for example `rojo` for a Rokit/Aftman shim on PATH.
- **Agent tools:** `rojo_projects` lists them; `rojo_project` adds, removes, starts, stops and restarts one; `rojo_connect` connects a Studio on this PC to a project, disconnects it, or reports its status. Connecting goes through the plugin's automation folder (`CoreGui.RojoMultiplex`, AutomationVersion 2) with `execute_luau`, and accepts the initial sync without the confirmation prompt.
- **The plugin** ships with the app; **Install Studio plugin** copies it to `%LOCALAPPDATA%\Roblox\Plugins`. Studios load it when they start. `npm run prepare:rojo` refreshes `bin/rojo/` from the rojo-multiplex repo after rebuilding `rojo.exe` or the plugin there.
- **Only the hub PC has Rojo.** Remote machines get no Rojo plugin or sync; `rojo_connect` refuses their Studios (in every action), the tool descriptions and server instructions name the hub's machine, and the dashboard tags only its Studios with their Rojo project.
- Each project's output is in `logs\rojo\<id>.log` (the Logs action on the Projects page).

## The hub and test copies

One machine is the **hub**: the PC the gateway runs on, where you work in your own Studio (Team Create) and the repos live. `"hub": "win"` in `config.json` names it. It must be a backend not reached over SSH; without the setting, the first such backend is the hub. Rojo runs only there, `list_roblox_studios` marks it `hub: true`, and the server instructions tell agents which machine it is. Agents make their in-Studio edits there.

**Where playtests go.** `"playtestMachine": "mac"` in `config.json` names the machine that takes playtests first. An `open_test_copy` without a `machine` opens there. With the setting, the hub never takes a playtest copy: asking for it is refused, and when the playtest machine is down or full the agent gets an error telling it to wait or report the test as untested. Without the setting, copies open on the hub.

**Many playtests of one game at once.** Studio can't edit a place while it playtests it, and a Studio runs one playtest at a time. So agents don't playtest in your Studio or queue behind each other. Each one calls `open_test_copy` (project, machine) and gets its own **test copy** of the game in its own Studio window, on any machine, the hub included. Building one takes these steps:

1. **Save.** The gateway saves every hub Studio that has the place open (`save_place`; test copies excluded). Rojo syncs the repo's code into that Studio, so after the save the place on Roblox holds the latest synced code. The answer lists each save under `saved`.
2. **Snapshot.** The hub downloads the place's latest saved version: the project's `servePlaceIds` entry, or `place_id`. The snapshot holds the map, every asset and the synced code. Downloads that start within `reuse_snapshot_seconds` (default 60) of each other share one copy, unless the save just made a new version. `place_file` uses a `.rbxl` on the hub instead. **The snapshot is the copy as is.** The answer still reports the repo's commit, branch and number of uncommitted files, and `code` says where the copy's code came from.
3. **No merge.** The gateway never runs Rojo builds or [Lune](https://github.com/lune-org/lune) for test copies: laying a build over the place with Lune held the whole place in memory (about 15 GB for a large map) and ran the hub PC out of memory. `merge_repo: true` is refused. Code reaches a copy only through Rojo's live sync into the hub Studio, so keep it in the main repo checkout Rojo serves.
4. **Deliver and open.** The `.rbxl` is piped over the machine's SSH connection into `%LOCALAPPDATA%RAGplaces` (Windows) or `~/.rag/places` (Mac). Files older than three days there are deleted. Then `open_place` opens it on that machine, and the answer carries its `target_studio_id` for the playtest queue. On the hub, the copy opens from `<data>placescopies` (the newest 10 are kept).

A test copy is a sandbox. Nothing done in it reaches the real place or the repo; code changes go into the repo, followed by a new copy. Its PlaceId is 0, so DataStores, teleports and uploads don't work in it.

**Test copy windows:**
- `list_roblox_studios` marks test copies `testCopy: true`. A copy belongs to its agent even on a machine with `autoPick: false`, so an agent can playtest its copy on the hub.
- Agents close their copy with `close_studio` (target_studio_id) as soon as they are done. Stopping play in a copy reminds them. For a test copy it ends the process that has the copy open (on a Mac, Studio ignores a plain `kill`, so it gets SIGKILL after a few seconds) and deletes the copy's file, with no further checks: nothing in a copy is worth keeping. `close_studio` replaced `close_test_copy`; the old name is still accepted, unlisted, and still closes only test copies.
- Copies an agent leaves open are closed for it: any copy no agent tool has touched for 10 minutes (`idleCloseMinutes`), any copy quarantined as unresponsive for 5 minutes (`unresponsiveCloseMinutes`), and any copy window no listed Studio accounts for, seen unlisted for 2 minutes and running for at least 4 (`strayCloseMinutes`, `orphanMinAgeMinutes`): one that never connected, or one a restarted gateway left behind. The sweep runs every minute (window lists every second minute) and 30 s after the gateway starts. It only ever closes test copies (files in a machine's places folder, `~/.rag/places` on a Mac), never a window the user opened, never one with a playtest held or a call running, and never on a machine whose Studio list just failed. 0 turns each one off.
- A test copy that never connects is closed as soon as `open_place` gives up on it, instead of being left open: the answer is `failed` with `closed: true`. Any other window is left for the user (`open_without_mcp`).
- There is no limit on test copies by default. To limit how many can be open at once on a machine, set **Test copies open at once** for that device in Settings > Devices. This is `"maxTestCopies"` on its backend in `config.json`, and it applies without restarting anything.

**Downloading needs permission.** The active account (Settings > Accounts) needs one of:
- an Open Cloud key with the Legacy Assets **manage** permission (`legacy-asset:manage`), ticked for **Place downloads**, or a key with nothing ticked;
- a `.ROBLOSECURITY` cookie.

The optional `"testCopies"` block in `config.json` overrides `keep`, `reuseSnapshotSeconds`, `idleCloseMinutes`, `strayCloseMinutes`, `orphanMinAgeMinutes`, `unresponsiveCloseMinutes`, `buildTimeoutMs` and `downloadTimeoutMs`.

**Sign in needed.** A signed-out Studio opens on its login dialog and never loads the MCP plugin, so a window launched there never connects. On 2026-12-03 the Mac's session ended at 04:06 UTC and agents opened eleven test copies in 20 minutes, each waiting out the 3-minute connect timeout on the login dialog. The gateway now reads each machine's sign-in state from Studio's own logs (`~/Library/Logs/Roblox` on a Mac, `%LOCALAPPDATA%\Roblox\logs` on Windows): every start logs `login [end][success]` or `show login dialog [start]`, and the newest of those across the newest Studio logs is the machine's state (`lib/studio-signin.js`). It checks every connected machine at startup and every 10 minutes, a signed-out one every 30 s, and a launch that has not connected after 8 s. While a machine is signed out:
- `open_test_copy` and `open_place` refuse to launch there, with `signed_out: true` and "Studio on <machine> is signed out: sign in".
- A launch that opens on the login dialog fails within seconds with that message, and a test copy's window is closed.
- `gateway_status` shows it under `signIn` and on the machine (`signIn: "signed_out"`); the app shows a **Sign in needed** alert in the dashboard, the tray and taskbar badge (more urgent than upload approvals), and a desktop notification.
The alert clears by itself once Studio there has signed in. The state is kept in `sign-in.json` in the data folder, so a restart starts from it, and a machine not yet checked since the start is checked before its first launch. The optional `"signIn"` block overrides `checkEveryMs`, `signedOutCheckEveryMs`, `reuseMs` and `startupDelayMs`, and `"enabled": false` turns the checks off.

**Launches are spaced 15 s apart per machine** (`launchGapMs` in the `"openPlace"` block). Studios started a second or two apart race for the saved Roblox session: the first refreshes its token, the next one's refresh fails, and that Studio deletes the saved cookie and logs it out on Roblox before showing its login dialog. That signs the account out for every Studio on the machine. On 2026-12-04 it signed the Mac out at 03:07 (copies 2 s apart) and again at 03:25 (three copies within 5 s). So every login dialog counts as a sign-out; none is a harmless race loser.

## Devices

This PC is the **hub**. Every other machine can run the same app in **device mode**: a window onto the hub's dashboard (tools, machines, projects, upload approvals), plus a small **RAG client** (`client/rag-client.mjs`) that keeps the machine connected so the gateway can grow its own tools there. The Devices page lists them like T3's environments: the route in use, app and client version, system info, and each route in priority order. The design and protocol are in [docs/DEVICES.md](docs/DEVICES.md).

- **Install on a machine:** **Pair** it on the Devices page (only the hub's own window can), then `npm run install:device -- <machine> --pairing <device.json>` from the hub PC installs the app with that token over the machine's SSH settings (a Mac builds the app itself; Windows gets `dist\win-unpacked`). A new device's dashboard only looks until its **Can approve uploads** switch is turned on.
- **Routes:** *local* (this PC's own client), *tailscale* (`ws://<hub>.ts.net:4760/devices`, published with `tailscale serve`), *lan* (on by default; the **LAN** switch under Settings > Devices) and *manual* URLs. The device port also serves the dashboard to paired devices; every request needs the device's token (the hub keeps only hashes, in `devices.json`). **Unpair** revokes a device.
- **Agent tool:** `list_devices` (read-only). New device tools call `devices.call(name, method, params)` and add a handler to the client's `METHODS`.
- Each device's log is in `logs\devices\<name>.log`. The device port is set with `devices.port` in `config.json`; `devices.tailscale: false` keeps it off the tailnet.

## Moving instances between Studios

Two gateway tools copy instances from one open Studio into another, on the same machine or across machines, without the serialized data ever entering the agent's context:

1. `copy_instance` (`target_studio_id` = source, `instance_paths`) runs `SerializationService:SerializeInstancesAsync` in the source Studio, which POSTs the `.rbxm` bytes to the relay. It returns a key plus names, count and byte size.
2. `paste_instance` (`target_studio_id` = destination, optional `key`, `destination_parent`, `keep`) GETs the bytes in the destination Studio, calls `DeserializeInstancesAsync`, parents the result (default `game.Workspace`) and DELETEs the relay copy. Without a key it pastes the latest copy; `discard: true` deletes a copy without pasting.

A third tool loads a model file from the hub's disk instead of from a Studio:

3. `insert_instance` (`target_studio_id` = destination, `file_path`, optional `destination_parent`, `check_only`) reads a `.rbxm` (binary) or `.rbxmx` (XML) file on the hub, parks it on the relay and pastes it through the same path as `paste_instance`. The parked copy is deleted afterwards whether the insert worked or not. It's for generated or exported files, such as KeyframeSequences written by Blender. The file must be an absolute path under an allowed folder, with no `..` segments, and must start with `<roblox`. By default the allowed folders are `Documents\GitHub` and `.t3\userdata\attachments` in the hub user's home; `insertInstance.roots` in `config.json` replaces them. Files are capped at 64 MB (`insertInstance.maxBytes` can lower that). The result has the same `count`, `bytes`, `parent` and `instances` as a paste, plus `file`.

All three tools first preflight their Studio: SerializationService present, HttpService enabled (or enable-able from the plugin context; `HttpEnabled` is raised only around each request and restored), and the relay reachable from that machine. `check_only: true` runs just the preflight so an agent can verify both sides before copying. Pending copies are listed under `transfer` in `gateway_status` and expire after 6 hours.

If HttpService is unusable in a Studio (some Studio builds run `execute_luau` without the Network capability, so even reading `HttpEnabled` throws), that side automatically switches to an **inline mode**: the bytes travel base64-encoded inside the `execute_luau` exchange, staged through a temporary non-archivable `__StudioGatewayTransfer_<key>` Folder in ServerStorage because nothing else persists between calls. It is slower (about 67 KB per call when copying, 150 KB per call when pasting) but the payload still never enters the agent's context. Every result reports `mode` and `check.modeReason`.

Whether HTTP reaches the relay is a per-place setting in Studio: a place's **Assistant Settings > MCP Permissions > Connect to the internet** must allow the Network capability and list the relay's domain in its HTTP domain allow list. That domain is `127.0.0.1:4750` on every machine (see the forward below), so one entry serves a place wherever it is open. So the gateway checks each open Studio on its own, in the background: once when it first shows up with a place, then every 10 minutes while it falls back, so a fix is noticed. A Studio where HTTP works isn't checked again until a preflight or a Re-check, because every check leaves an undo step. The dashboard's Studio list (`/api/studios`) gives each checked Studio a `relay` with its `mode` and, when it falls back, a `cause` (`allowlist`, `network`, `http-off` or `unreachable`) and the `fix`. The preflight's `check` carries the same. The Studios page shows that on the Studio's own row with a **Re-check** (`POST /api/studios/:id/relay-check`), and the device's Status tile counts its blocked Studios (`relay.blocked` in `gateway_status`).

Relay plumbing (all automatic; see `transfer` in `gateway_status`):

- Routes `POST/GET/DELETE /transfer[...]` are served on the main port and on a dedicated relay listener (`transfer.port`, default main port + 3) that is published tailnet-only with `tailscale serve --http=<port>` so Studios on remote machines can reach it. Every request needs the per-install `X-Transfer-Token` (`transfer.token`, generated on first start), which the gateway injects into the Luau it runs.
- **Every machine reaches the relay at `127.0.0.1:4750`.** For each remote machine reached over `ssh`, the gateway runs a forward-only `ssh -N -R 127.0.0.1:4750:127.0.0.1:4750` beside its MCP connection, with the backend's own ssh arguments minus the remote command (`lib/relay-forward.js`). The forward counts once ssh reports it, and a failed or dropped one is retried with backoff (2 s doubling to 60 s), separately from MCP, so a port still held for a moment by an old ssh never sticks. A machine restart keeps it; turning the machine off, removing it or quitting ends it. A Studio there tries `127.0.0.1:4750` first and then the tailnet address (`transfer.publicUrl` or the Tailscale name), and keeps whichever its check reached (`relay.url`), so a place that allows only the tailnet name still works. `transfer.machines` in `gateway_status` lists each machine's `relayUrls` and its `forward` state. `"relayForward": false` on a backend turns the forward off; `true` says the port is forwarded some other way; a backend `transferUrl` replaces all of this.
- A backend launched through `ssh` is treated as remote and uses `transfer.publicUrl` (auto-detected from `tailscale ip -4`); local backends use loopback. Override per backend with `transferUrl`, or set `transfer.tailscale: false` to skip publishing.
- Payloads live in `transfers/<key>.rbxm` (+ `.json` metadata) under the data directory.

## Scripted playtests (run_playtest)

`run_playtest` runs a game's own tests in one call, with no agent turns in between. It replaces most AI playtester runs: before it, each check was an `opus-playtester` child spending about 100 model turns opening a copy, writing a temporary module, playing, reading results and deleting the module.

```json
{ "project": "Throw Game", "suites": "all", "copies": 1 }
```

1. **Copy.** It opens a fresh test copy (`open_test_copy`) every run. Copies are never reused: a copy is a save of the user's place, which changes in Studio without the repo knowing, so a kept copy goes out of date. Launches on one machine are spaced `openGapMs` apart, because copies launched within seconds of each other can come up without MCP.
2. **Inject.** One Edit-mode `execute_luau` writes the Framework PlayTest harness (`Service`, `Controller`, `Runner`) and the game's `PlayTest/Units` and `PlayTest/Suites` modules (server and client) from the repo on disk into the copy, as fresh ModuleScripts. Old `Units`/`Suites` folders are removed first, so a run tests exactly what is on disk. The game code under test is the copy's: the saved place.
3. **Units** (when asked, or by default with `suites: "all"`): one Edit-mode call to `Runner:RunUnits`, which loads Knit's Libraries, Settings, Structures and Utilities like the server boot but starts no Service.
4. **Suites.** It queues with `wait_for_playtest`, sets the device if asked, starts Play, and waits until the client harness says it's ready (`PlayTestReady` on the player). Then it sends one `Suites` request through the harness's Request/Response attributes and polls the answer. Inside the game, each suite's cases start together (`task.spawn`) and are awaited once, and the server and client halves of a suite run side by side. Afterwards it reads errors from LogService in the Server and Client datamodels, records one clip if `clip: true`, and stops Play.
5. **Answer.** Pass/fail counts, one line per failure (`FAIL Suite > case [Client] (1.2s): message`) with its traceback, metrics, console errors, the commit, and timings per stage (`open`, `inject`, `units`, `boot`, `suites`, `stop`). `verbose: true` lists passing cases too. The copy is then closed.

`copies: 2` or `3` spreads suites over that many copies at once. One agent's gateway calls in one message run one after another, so parallelism has to come from inside one call. `project: "all"` runs every Rojo project's tests (one per repo; games with no `Units`/`Suites` are listed under `no_tests`). `report: true` also writes `<game>-<yyyy-mm-dd-hhmm>.md` and `.json` to `reportDir` (default `%USERPROFILE%\.t3\userdata\attachments\release-checks`), failures first. The `release-check` skill is that call. At most `maxCopies` (default 3) run_playtest copies are open at once across all callers; further runs wait for a slot. `gateway_status` shows how many are running under `runPlaytest`.

Measured on Throw Game (11 unit cases, 8 suite cases, Mac): 60 s (open 12 s, boot 36 s including the 30 s play warmup, suites 2.3 s, stop 5 s).

The folder layout, the suite and unit module format and the result JSON are defined by the Framework PlayTest harness and documented in each game's `playtesting` skill. The optional `"scriptedPlaytests"` block in `config.json` overrides `maxCopies`, `openGapMs`, `bootTimeoutMs`, `suiteTimeoutMs`, `unitTimeoutMs` and `reportDir`.

## Playtest queue

A Studio runs one playtest at a time, and several agents often share one. `wait_for_playtest` makes them take turns instead of stopping each other's sessions:

1. `wait_for_playtest` (`target_studio_id`, optional `label`) puts a ticket in that Studio's FIFO queue and long-polls (default 100 s, `wait_seconds` 0-110). It returns `status: "waiting"` with the ticket, the agent's position, who is ahead and whose turn it is; the agent calls again with the same `ticket` to keep its place.
2. Once the ticket is at the front **and** the Studio is settled in Edit mode, the call returns `status: "granted"`: it is that agent's turn.
3. The agent starts and stops play with `start_stop_play` as usual. Its turn ends when the Studio is back in Edit mode, and the next ticket is granted.

Nothing is enforced: `start_stop_play` is never refused and the gateway never stops a playtest itself. The queue only watches the Studio - Play coming up means the turn is in use, Edit coming back means it is over, however either happened (an agent, the user pressing Stop, a timed-out transition). A playtest started outside the queue is simply waited out, and waiting agents are told why. `release: true` with a ticket leaves the queue or gives up a turn.

Studio sometimes crashes ("quit unexpectedly") when play starts while a place it just opened is still loading, so `start_stop_play` on a window that connected less than 30 s ago waits until it is 30 s old before starting, and says so in its result (`playWarmupSeconds` in `config.json`; 0 turns this off).

So that an agent that disappears cannot hold up the queue, a waiting ticket not polled for 60 s is dropped, and a granted turn that is not started within 2 minutes expires.

A turn also ends when its Studio goes away: when it drops off its machine's list, or when the watcher finds it closed. So `gateway_status` never shows a holder "playing" in a window that no longer exists. The queue lives in memory, so restarting the gateway clears it; queues are listed under `playtests` in `gateway_status`. The timings can be overridden with an optional `playtest` block in `config.json` (`waitMs`, `maxWaitMs`, `pollMs`, `waitingTtlMs`, `grantTtlMs`, all in milliseconds).

## Recording playtest video

Playtest video is Roblox's own `video_capture` tool (Studio 0.748 and later), which the gateway forwards like any other Studio tool: `video_capture { is_start: true, datamodel_type: "Client" }` once play is running, then the actions, then `{ is_start: false }`. Studio records the playtest's viewport, with the game's UI and its audio (on the Mac: H.264 at the viewport's size, 928×672 in a default window), and writes the video, a `manifest.json` and the frame times (`pts.json`) under its `tmp-capture-storage` folder on the Studio's own machine. The video never enters the agent's context.

What the gateway adds (`lib/video-capture.js`):

- **Files on the hub.** When a recording stops, the gateway copies its files from the Studio's machine (over SSH for a remote one, and only files below `tmp-capture-storage`) to `recordings/<id>/` in the data folder, and answers with those paths. `machine` and `machine_artifacts` name the machine and the original paths there. A file it could not copy keeps its machine path, with the reason in `gateway_warnings`.
- **Nothing lost when play stops.** `start_stop_play { is_start: false }` on a Studio that is recording stops the recording first. The agent's own stop then gets that result.
- **Cleanup.** Copies are deleted after `keepDays` (7; 0 keeps them), set in an optional `recording` block in `config.json`. Running recordings are listed under `recordings` in the status API.

The gateway reads a machine's tool list when it connects to that machine. So a machine whose Studio gets `video_capture` (or any new tool) after the gateway connected only offers it after `gateway_restart` of that machine.

Before Studio 0.748, the gateway recorded the Studio window itself, because Studio 0.745 broke CaptureService. That meant a ScreenCaptureKit recorder in the Mac app, ffmpeg's Windows Graphics Capture on Windows, and a bundled ffmpeg to crop the video to the viewport. That recorder, `start_video_recording` / `stop_video_recording` and the bundled ffmpeg were removed once `video_capture` worked.

## Screenshots and input on a machine

`machine_screenshot` (a Studio's `target_studio_id`, or a `machine` for its whole screen) returns an OS-level screenshot: the Studio window with its panels, menus and dialogs, which `screen_capture` (the viewport only) cannot show. It runs inside the Roblox Agent Gateway app on that machine (`screen.capture` over its device connection; `lib/machine-control.js`, `electron/mac-access.cjs`), so it works on Macs running the app, and macOS attributes it to it. There is no OS-level input tool on purpose: people work on those machines, and an agent driving the real mouse took it and the front window away from them. Agents click and type in the game with `user_mouse_input` / `user_keyboard_input` and change the emulated device and orientation with `set_emulated_device` (`lib/device-simulator.js`, through `StudioDeviceSimulatorService`, the API behind Studio's Device dropdown).

Test copies on a Mac open in the background (`open -g`), and the app's focus guard (`rag-mac-control keep-back`) gives the front back to whatever the user was in when a test copy takes it by itself, as Studio does when it opens and when play starts or stops. Clicking a test copy, its Dock icon, or Cmd-Tabbing to it still brings it forward. Screenshots are kept in `screenshots/` in the data folder.

### Saving images

Every image a tool returns (`screen_capture`, `capture_plugin_gui`, `machine_screenshot`, ...) is saved on the hub in `screenshots/` in the data folder, and the result says where. `save_image` copies one to a file the agent names (`destination`, an absolute `.png`/`.jpg` path on the hub): pass the saved path as `source`, or `from_tool` (with `target_studio_id`) for that tool's newest image. It never overwrites a file unless `overwrite: true`, and it only copies images the gateway saved. Agents use it instead of decoding base64 through a shell, which antivirus blocks. Saved images are removed after 7 days.

### Mac permissions

Everything on a Mac that macOS guards (screenshots, the focus guard) runs as a child of the Roblox Agent Gateway app, so System Settings lists only **Roblox Agent Gateway**, with its icon, and two switches cover it all:

- **Privacy & Security > Screen & System Audio Recording > Roblox Agent Gateway**: screenshots.
- **Privacy & Security > Accessibility > Roblox Agent Gateway**: the focus guard, which hands the front back from a test copy.

No Automation permission is needed: input is posted as events (`rag-mac-control`, `lib/recorder/mac-control.swift`), not through System Events. The app's **Permissions** window (its menu-bar menu, and opened by itself at start until both are on, or when a screenshot needs one) shows both, with a button that asks macOS and opens the right list, so the user only flips the switch. The older entries **RAG Screen Recorder** and **sshd-keygen-wrapper** are not used any more and can be removed with **-**.

Permissions stay granted across updates because each Mac signs the app with its own identity: a self-signed code-signing certificate made the first time, in its own keychain under `signing/` in the app's data folder (`electron/mac/sign-app.sh`). A release is only ad-hoc signed, and an ad-hoc app's designated requirement is its exact code hash, so macOS would treat every update as a new app; signed on the Mac, the requirement is `identifier "com.robloxagentgateway.app" and certificate leaf = H"…"`, the same for every version. The updater signs each new version before opening it; a version that starts unsigned (the first one, or a manual install) signs itself and reopens within seconds.

## Opening places

Agents open places themselves with `open_place` (`machine` plus either `place_id` for a published place or `file` for an absolute `.rbxl`/`.rbxlx` path on that machine). A place whose Studio MCP connection is off never appears in `list_roblox_studios`, so an agent that only looks there would open it again and again. `open_place` exists so that cannot happen: **it never launches a place that is already open, MCP or not.**

Every call, in order:

1. **Listed in MCP?** Then it answers `connected` with the `target_studio_id`. A published place is matched by the `(placeId: N)` in its name or its probed place; a file by its file name.
2. **Running without MCP?** The gateway lists the machine's Studio processes. Windows names the place in each process's command line (`-placeId N`, a `roblox-studio:` protocol string, or the file path) and in the window title; the Mac usually does. Every window the gateway launched is also recognised by the pid it recorded. A window that has been up for longer than 3 minutes without appearing in MCP is `open_without_mcp` (MCP is off in it, or it is stuck on a dialog such as "no access to this place"), which is terminal: the agent is told only the user can fix it and not to call again. A younger one is waited for instead of launched.
3. **One decision per place:** concurrent and repeated calls for the same place share one launch and one wait.
4. **Guards:** after a launch that never connected (`failed` or `open_without_mcp`), the place is not relaunched for 10 minutes. There is no cap on how many places or windows the gateway launches. A place that connected and was later closed can be reopened straight away.
5. **Launch** (recorded first, so even a launch that dies halfway counts), find the new Studio process, then wait for MCP to list it. A call waits up to 100 s (`wait_seconds` 0-110) and answers `starting` if it is still loading; calling again keeps waiting on the same window.

How each machine launches:

- **Local Windows:** Studio (the exe the `roblox-studio:` protocol is registered to) is spawned detached, so restarting the gateway leaves it open.
- **Windows over SSH:** anything SSH starts runs in session 0, which has no desktop. The gateway registers a one-shot scheduled task with an Interactive logon for the SSH user, starts it, and deletes it, so Studio opens on that user's desktop. Somebody must be logged in.
- **Mac:** a published place opens with `open` and the `roblox-studio:` protocol string. A file is opened by starting the Studio binary (next to the backend's `StudioMCP`) directly with `-task EditFile -localPlaceFile <file>`, detached with `nohup`; its window still appears in the logged-in session. `open -a RobloxStudio <file>` does not work: Studio's protocol-handler stub turns it into `-protocolString file://...`, which Studio 0.741 treats as no launch intent, showing a start page and quitting after 120 s.

Remote machines reuse their backend's own `ssh` arguments with the remote command swapped. The OS is inferred from the StudioMCP command; set `"os": "windows"` or `"mac"` on a backend if it cannot be, or `"openPlace": false` to keep agents from opening places on it.

## Closing Studios

Agents close a window with `close_studio` (`target_studio_id`), on any machine. Studio can't be told from outside to save and close, and a polite close would leave a "Save changes?" dialog that nobody at the machine may answer. So closing ends the Studio process, the same way on every OS (`Stop-Process` on Windows, local or over SSH; `kill`, then SIGKILL, on the Mac), and whatever the window hadn't saved is gone. A test copy just closes (see above). For any other window the gateway checks three things first, and each answer says what happened in `unsaved_work`:

1. **Who opened it.** Without flags, only windows the gateway launched itself through `open_place`. Any other window, such as your own Studios on the hub, a window you opened by hand, or one `open_place` only found already open, is refused unless the agent passes `user_studio: true`. Agents are told to pass that only when you asked them to close that window.
2. **A playtest.** A window in Play mode, or one an agent holds a `wait_for_playtest` turn on, is never closed. The agent has to stop play first, and a playtest it didn't start (yours) is left alone.
3. **Unsaved work**, read from the Studio itself in its Edit datamodel. Its last undo step (`ChangeHistoryService:GetCanUndo()`) is compared with the one it had when it opened:
   - Nothing newer than that: nothing was edited since the place opened, so it closes (`unsaved_work: "none"`).
   - Edits in a Team Create session (in Edit mode, `Players` lists the editors only in Team Create): Team Create sends edits to Roblox as they're made, so it closes (`"team_create"`). Only uncommitted script drafts, in the old Drafts mode, would be lost.
   - Edits in any other session, undo history in a window with no baseline (any window the gateway didn't launch), or a Studio that can't be asked (unresponsive, MCP gone): refused with `reason: "unsaved_changes"`, unless the agent passes `discard_unsaved: true` (`"discarded"`). Agents are told to pass that only when you said to throw the changes away.

   Undo history alone doesn't mean anyone edited a window. Studio makes changes of its own while a place loads, and the first `execute_luau` in a fresh window records them as an undo step ("Assistant 1"). The gateway's relay check (copy/paste preflight) also flips `HttpEnabled` on and back, which leaves a step of its own. So when a window the gateway launched first connects, the gateway reads its undo step until two reads agree, and stores it in the launch record as `undoBaseline`. `open_place` answers only after that. After its relay check or the reading side of `copy_instance` in such a window, the gateway moves the baseline past the step it left, unless the window had already been edited. A read-only `execute_luau` adds no step. A paste, an inserted asset or any agent edit does, and counts.

The process is found by the pid `open_place` recorded, checked against the process's age and place so a reused pid is never ended. For a window the gateway didn't launch, it's the one Studio process showing that window's place; if there are none or several, nothing is closed. Closing settles the window's launch record as `closed`, so `open_place` opens the place again right away, with no cooldown. And the closed window's `target_studio_id`, which a machine's MCP proxy can list for a few seconds more, is never answered as the place being open.

Launch records live in `launches.json` in the data directory (24 hours), so a gateway restart or update forgets nothing; recent ones are listed under `launches` in `gateway_status`. The timings and the cooldown can be overridden with an optional `openPlace` block in `config.json` (`waitMs`, `maxWaitMs`, `pollMs`, `connectTimeoutMs`, `identifyTimeoutMs`, `relaunchCooldownMs`).

One gap: on the Mac, a window opened by hand from inside Studio may carry no place id, so if its MCP is off the gateway cannot tell which place it holds and may open that place once more. Its own launch record stops it from happening a second time.

## Desktop app

The sidebar lists Studios, Projects, Tools, Assets, History and Logs. Its footer works like T3 Code's: **Settings** (gear) on the left; on the right a round **Updates** button (a dot when something needs a look; it opens a popover with the version this hub runs, the latest release, **Check now** and devices behind) and a robot **MCP** button that opens **Connect an agent**: the endpoint plus the exact setup for Claude Code, Codex, Cursor, VS Code or any Streamable HTTP client. Keys 1-6 switch pages, `,` opens Settings, `u` Updates, `m` Connect an agent, `/` focuses the page's search. The app reopens on the last page.

- **Studios** (default): one box per device: its name, state and, at a glance, how long its MCP has run, its app and route, the machine and recent errors (**Restart**, **Logs**, **Settings**), then its open Studios, each with who made it (`by @username` or the group's name), its place ID and a copyable target ID. **Add device** walks through a Mac or Windows PC over SSH, then shows the install command and a pairing file.
- **Projects:** the Rojo projects on the hub (the title says which machine that is).
- **Tools:** per-device enable/disable toggles, including the gateway's own tools.
- **Assets:** pending requests (click one for the full record and the decision) and History.
- **Logs:** the gateway's activity, for every device or one (a device's **Logs** button opens it filtered), with search and **Errors only**; the sidebar counts errors.
- **Settings** (the gear): a window over the current page (Esc or × closes it). A list on its left shows one section at a time: Devices (how devices connect: LAN and Tailscale; then per device: connection, playtests at once, enabled, client, routes, unpair, delete), Accounts, Assets (lock, screening, waiting, alerts) and Rojo. Updates live in the footer's Updates popover.

The dashboard and its REST API are served on loopback only, with no credential.

## Restarts and updates without downtime

Agents never connect to the gateway itself. They connect to the **doorway** (`lib/doorway.mjs`), a small, separate process that owns the public ports (`port`, 4747, and the relay's `transfer.port`, 4750) and forwards every request to the gateway behind it on internal ports (4748 and 4751 by default). The doorway outlives the app. While the gateway is restarting or being updated, a request is **held** rather than refused, then delivered as soon as the gateway is back. To the agent it is one slow call.

- **What gets held:** anything the gateway did not receive: the connection was refused, or the old gateway turned it away while draining. Each request waits up to `doorway.holdSeconds` (120 s), then fails with a readable error.
- **What is never replayed:** a request the gateway received and then lost because its process died mid-call. An upload or tool call may already have happened, so the agent gets an error saying so instead of a second run. Only GETs are retried in that case.
- **Draining:** a graceful stop (Restart, Quit, `npm run update`) first stops taking new requests, then lets calls already running finish, for up to 90 s. That includes tool calls and uploads already approved. Approval and playtest long-polls answer straight away with their current state, so the agent's next poll goes to the new process. Pending approvals are on disk and carry over. Running video recordings are finished and saved. A playtest ticket does not: the new gateway queues that agent again at the back.
- **Machines reconnecting:** for the first seconds after a restart, MCP calls also wait until no machine is still `connecting` (up to 30 s), so a call doesn't fail just because its machine hasn't come back yet. The dashboard isn't held for this.

Lifecycle:

- **Tray → Restart Gateway**, or `"Roblox Agent Gateway.exe" --restart`: drain, exit, start again. The doorway holds requests meanwhile.
- **`npm run update`**: asks the running app to drain and stop (`--stop`), runs `npm run pack`, starts the new build, and waits for it to answer through the doorway. Add `-- --force` to kill an app that won't stop.
- **Tray → Quit**, or `--quit`: drain and exit, and close the doorway too, so agents are refused again.

**If the doorway dies** while the app runs (a crash, low memory), the app notices within 5 s and starts a new one on the same ports, with no gateway restart (`electron/doorway-watchdog.cjs`). A doorway whose process is still running gets three checks to answer first, and nothing is ever killed. `desktop.log` and the Logs page record each death and respawn. If a respawn fails, it retries after 5, 15, 30, then every 60 s, the tray icon gets a badge, and the window moves to the gateway's own port so the dashboard can show the alert.

The doorway runs on plain `node` from a copy in the data folder (`doorway/`), not from the packaged app. Windows won't let an update overwrite a running exe. If Node isn't installed (or `STUDIO_GATEWAY_NODE` doesn't point at it), the app runs without a doorway exactly as before, and `desktop.log` says so. When the app starts and finds a doorway from an older build, it replaces it. The doorway logs to `logs/doorway.log` and exits by itself if the gateway has been gone for 30 minutes with nothing waiting. Set `"doorway": { "enabled": false }` in `config.json` to turn it off; `gatewayPort` and `relayPort` there change the internal ports.

## Run

```powershell
npm install
npm start
```

Use `npm run server` to run only the HTTP/MCP server without the desktop app. It keeps its state (config, accounts, devices) in `data\` inside the checkout, which git ignores; the tracked `config.json` is only the default a new install starts from.

Diagnostics:

```powershell
npm test                   # everything, one file at a time (each starts its own gateway on a reserved port), with a mock Studio backend and mocked Roblox calls
npm run smoke              # routing and one live read call
npm run probe:tools        # every advertised tool, using non-destructive inputs
npm run probe:concurrency  # verifies same-machine calls overlap
```

Ordinary calls time out after 90 seconds and restart a wedged backend without repeating the operation. Generation and job-wait tools retain the 10-minute timeout. Approval waits are handled by the gateway itself and do not touch a backend. `/api/status` and `gateway_status` expose active calls plus per-backend in-flight counts.

Build a Windows installer with:

```powershell
npm run build
```

**Start at login:** enable **Launch at Login** from the app's tray menu, or run `npm run install:startup`. Both register only the packaged `dist\win-unpacked\Roblox Agent Gateway.exe`.

**"Electron" in Task Manager:** Task Manager names a process after its exe's version info. The packaged exe says "Roblox Agent Gateway"; the dev runtime used by `npm start` (`node_modules\electron\dist\electron.exe`) says "Electron". If you see "Electron", a dev run is still open, or a login entry points at `electron.exe`. Check `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` and `shell:startup`. Close the dev run, delete the stale entry, then run `npm run update` or `npm run install:startup`. To confirm the production build is running, check that `(Get-Process "Studio MCP Gateway").Path` ends in `dist\win-unpacked\Roblox Agent Gateway.exe`. The doorway (`node.exe ...\doorway\doorway.mjs`) is expected to show up as Node.js.

## Files

- `config.json` - port, machines (name/label/command/args/env), per-machine disabled tools, and the `assets` block (approval wait, request lifetime, screening, automatic decisions, notifications, lock). Backend names use letters, numbers, and hyphens; `:` and `_` are reserved. Packaged builds copy this to the app's user-data directory on first launch.
- `lib/assets/` - the approval service: `service.js` (the batch tools, the cards, the runners, the REST routes), `roblox.js` (every Open Cloud call, plus the cookie/CSRF badge-icon path), `media.js` (hashing and header-level probing), `accounts.js`, `review.js` (the Codex screening), `requests.js` (the queue and the ledger), `snapshots.js`, `png.js`, `migrate.js`.
- `lib/doorway.mjs` - the doorway: holds requests across restarts (no dependencies; also runs as `node doorway.mjs --config doorway.json`).
- `lib/scripted-playtests.js` - `run_playtest`: finding a repo's harness, units and suites, injecting them into a copy, the Edit-mode and Play runs and the release-check report.
- `lib/playtest-queue.js` - the playtest queue: `wait_for_playtest`, and the watcher that follows each Studio's mode and expires abandoned tickets.
- `lib/place-launcher.js` - `open_place`: the already-open checks, launch records, guards and the wait for MCP. `lib/place-hosts.js` - how it lists Studio processes, checks files and launches on local Windows, Windows over SSH and the Mac. `lib/studio-identity.js` - matching a listed Studio to its process. `lib/studio-closer.js` - `close_studio`: who opened a window, the playtest and unsaved-work checks, and ending its process. `lib/relay-forward.js` - the `ssh -N -R` that gives each remote machine the relay at its own `127.0.0.1`.
- `lib/video-capture.js` - around Roblox's `video_capture`: copies each recording's files to the hub (through `readCapture` in `lib/place-hosts.js`) and stops a recording before play stops. `lib/recorder/` - `rag-mac-control`, the Mac app's permissions and focus-guard tool, and its build script.
- `lib/luau.js` - Luau helpers shared by every gateway script.
- `reference/` - the screening prompt and the saved Community Standards.
- `cache/<machine>.tools.json` - cached tool catalogs so the merged tool list stays stable while a machine is down.
- `logs/gateway.log` - activity plus captured backend stderr (rotated at 2 MB on startup). `logs/history.jsonl` - every agent tool call with its intent, device and place (see [History and intent](#history-and-intent)). `logs/doorway.log` - the doorway's state changes.
- `doorway/` - the running doorway's copy of `doorway.mjs` and its `doorway.json` (routes and the stop token).
- `transfers/` - staged Studio-to-Studio payloads awaiting download (6-hour TTL).
- `recordings/` - playtest videos copied from `video_capture`, one folder per recording (7-day TTL by default).
- `launches.json` - `open_place` launch records. `accounts.json`, `ledger.json`, `requests.json`, `snapshots/` - asset state. `accounts.json` holds keys and cookies; none of these are ever committed.
- `electron/main.cjs` - desktop window, system tray, notifications, gateway supervisor, and login-launch integration.
- `scripts/tray.ps1` and `scripts/launch-hidden.vbs` - compatibility launchers for the Electron app. `scripts/install-startup.ps1` installs login autostart. `scripts/update.mjs` is `npm run update`.

The app binds only to `127.0.0.1` and opens its locally served dashboard inside Electron. The only thing published beyond loopback is the token-guarded transfer relay port, and only to the tailnet.
