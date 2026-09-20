# Studio MCP Gateway

A persistent Windows desktop app that bridges Roblox Studio on multiple machines into one shared tool set, so MCP clients such as Codex, Claude Code, and T3 Code do not need restarting when a Studio connection drops.

- **MCP endpoint:** `http://127.0.0.1:4747/mcp` (Streamable HTTP)
- **Routing:** stateless and explicit per Studio-bound tool call
- **Desktop app:** the dashboard opens in its own Electron window instead of a browser tab
- **Tray:** green means all machines connected, amber means partial, red means none, and gray means starting. Closing the window keeps the gateway running; click the tray icon to reopen it.

## How routing works

Each machine (backend) in `config.json` runs an MCP server as a supervised stdio child process (local `mcp.bat`, or over SSH for remote machines), with auto-reconnect and one retry per tool transaction.

Tools are unified rather than namespaced per machine:

1. `list_roblox_studios` merges studios from every machine. Each result includes a machine-prefixed `target_studio_id`, such as `win:<id>` or `mac:<id>`.
2. Every Studio-bound tool call must include that `target_studio_id`. The gateway never inherits a target from an earlier call or another agent.
3. Newer stateless Studio proxies receive the selected `studio_id` on each request and can serve agents concurrently. Legacy proxies that still expose a mutable `set_active_studio` pointer remain serialized so agents cannot redirect one another.

`set_active_studio` remains available for compatibility and validation, but its selection is not stored as a gateway route. A later tool call still requires `target_studio_id`.

This design gives Codex, Claude Code, and T3 Code independent routing without requiring MCP v2 client support. The public endpoint remains compatible with the MCP version implemented by current clients; only the gateway's application-level routing is stateless.

Gateway meta-tools are `gateway_status` (diagnostics) and `gateway_restart` (recover a machine). Opening or closing Studio windows is left to the user; agents are instructed to ask instead of launching Studio.

Tools can be disabled per machine (`disabledTools` entries such as `"win:http_get"`). A disabled tool is refused for that target machine but remains available through other machines that provide it.

## Moving instances between Studios

Two gateway tools copy instances from one open Studio into another, on the same machine or across machines, without the serialized data ever entering the agent's context:

1. `copy_instance` (`target_studio_id` = source, `instance_paths`) runs `SerializationService:SerializeInstancesAsync` in the source Studio, which POSTs the `.rbxm` bytes to the relay. It returns a key plus names, count and byte size.
2. `paste_instance` (`target_studio_id` = destination, optional `key`, `destination_parent`, `keep`) GETs the bytes in the destination Studio, calls `DeserializeInstancesAsync`, parents the result (default `game.Workspace`) and DELETEs the relay copy. Without a key it pastes the latest copy; `discard: true` deletes a copy without pasting.

Both tools first preflight their Studio: SerializationService present, HttpService enabled (or enable-able from the plugin context; `HttpEnabled` is raised only around each request and restored), and the relay reachable from that machine. `check_only: true` runs just the preflight so an agent can verify both sides before copying. Pending copies are listed under `transfer` in `gateway_status` and expire after 6 hours.

If HttpService is unusable in a Studio (some Studio builds run `execute_luau` without the Network capability, so even reading `HttpEnabled` throws), that side automatically switches to an **inline mode**: the bytes travel base64-encoded inside the `execute_luau` exchange, staged through a temporary non-archivable `__StudioGatewayTransfer_<key>` Folder in ServerStorage because nothing else persists between calls. It is slower (about 67 KB per call when copying, 150 KB per call when pasting) but the payload still never enters the agent's context. Every result reports `mode` and `check.modeReason`.

## Uploading animations from a Studio

`upload_animation` publishes `KeyframeSequence` instances (the Animation Editor saves them under `<Rig>.AnimSaves.<Name>`) as Animation assets by running `AssetService:CreateAssetAsync(sequence, Enum.AssetType.Animation, params)` inside the target Studio - exactly what a bulk-uploader plugin does, without a prompt. Pass `target_studio_id` plus `instance_path` (one sequence) or `instance_paths` (many); optional `name` (single upload only, default = the sequence's Name), `description` (default "Uploaded via Studio MCP Gateway") and `group_id` (owner becomes that group instead of the logged-in user). The result lists each sequence's `assetId` / `assetUrl` (`rbxassetid://...`, ready for `Animation.AnimationId`) or its error; a partial batch is reported with `ok: false` but is not an MCP error. Pointing at a container fails and lists the KeyframeSequences it holds. The upload runs under whichever Roblox account is logged into that Studio, and animation assets cannot be deleted afterwards (only archived), so agents are told to confirm bulk uploads first. Only animations are supported for now.

Relay plumbing (all automatic; see `transfer` in `gateway_status`):

- Routes `POST/GET/DELETE /transfer[...]` are served on the main port and on a dedicated relay listener (`transfer.port`, default main port + 3) that is published tailnet-only with `tailscale serve --http=<port>` so Studios on remote machines can reach it. Every request needs the per-install `X-Transfer-Token` (`transfer.token`, generated on first start), which the gateway injects into the Luau it runs.
- A backend launched through `ssh` is treated as remote and uses `transfer.publicUrl` (auto-detected from `tailscale ip -4`); local backends use loopback. Override per backend with `transferUrl`, or set `transfer.tailscale: false` to skip publishing.
- Payloads live in `transfers/<key>.rbxm` (+ `.json` metadata) under the data directory.

## Desktop app

- **Studios** (default): shows all machines and open Studios, exposes copyable target IDs, and marks the backend's last pinned Studio for diagnostics only.
- **Tools:** per-machine card grid of enable/disable toggles.
- **Machine detail:** overview, live tool/stderr logs, and backend settings.

## Run

```powershell
npm install
npm start
```

Use `npm run server` to run only the HTTP/MCP server without the desktop app.

Diagnostics:

```powershell
npm run smoke              # routing and one live read call
npm run probe:tools        # every advertised tool, using non-destructive inputs
npm run probe:concurrency  # verifies same-machine calls overlap
```

Ordinary calls time out after 90 seconds and restart a wedged backend without repeating the operation. Generation and job-wait tools retain the 10-minute timeout. `/api/status` and `gateway_status` expose active calls plus per-backend in-flight/queue counts.

Build a Windows installer with:

```powershell
npm run build
```

**Start at login:** enable **Launch at Login** from the app's tray menu, or run `npm run install:startup`.

## Files

- `config.json` - port, machines (name/label/command/args/env), and per-machine disabled tools. Backend names use letters, numbers, and hyphens; `:` and `_` are reserved. Packaged builds copy this to the app's user-data directory on first launch.
- `cache/<machine>.tools.json` - cached tool catalogs so the merged tool list stays stable while a machine is down.
- `logs/gateway.log` - activity plus captured backend stderr (rotated at 2 MB on startup).
- `transfers/` - staged Studio-to-Studio payloads awaiting download (6-hour TTL).
- `electron/main.cjs` - desktop window, system tray, gateway supervisor, and login-launch integration.
- `scripts/tray.ps1` and `scripts/launch-hidden.vbs` - compatibility launchers for the Electron app. `scripts/install-startup.ps1` installs login autostart.

The app binds only to `127.0.0.1` and opens its locally served dashboard inside Electron. The only thing published beyond loopback is the token-guarded transfer relay port, and only to the tailnet.
