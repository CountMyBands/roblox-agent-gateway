# How RAG (Roblox Agent Gateway) works

## What it is

Roblox Studio ships with an MCP server, but it only reaches the Studios on one computer. The gateway is a Windows desktop app (Electron, with a Node/Express server inside) that connects to those MCP servers on several computers and gives agents **one MCP endpoint** with **one shared set of tools**. It also adds things Studio's MCP can't do: approved asset uploads, a playtest queue, opening places, copying instances between Studios, and recording video.

```
 Agents (MCP clients)
        │  Streamable HTTP, localhost
        ▼
 ┌──────────────┐
 │   Doorway    │  small separate Node process that owns the public ports
 └──────┬───────┘  and holds requests while the gateway restarts
        ▼
 ┌─────────────────────────────────────────────┐
 │  Gateway (server.js inside the Electron app)│
 │  • merged tool list + routing               │
 │  • gateway-only tools (assets, playtests,   │
 │    open_place, transfer)                    │
 │  • dashboard + REST API (loopback only)     │
 └───┬───────────────┬───────────────┬─────────┘
     │ stdio         │ stdio over ssh│ stdio over ssh
     ▼               ▼               ▼
  Studio MCP      Studio MCP      Studio MCP
  (local PC)      (remote Mac)    (remote PC)
     │               │               │
  Studios         Studios         Studios
```

## Core idea: routing with no saved state

1. **Backends.** Each machine in `config.json` gets a command that starts its Studio MCP server: a local `.bat` file, or `ssh` for a remote machine. The gateway runs each one as a supervised child process over stdio. It reconnects automatically and retries a failed call once.
2. **Merged tools.** The gateway combines the tool lists from every machine into one set, without per-machine prefixes. It caches each machine's tool list on disk, so the merged list stays the same while a machine is down.
3. **`list_roblox_studios`** returns every open Studio on every machine. Each entry has an ID prefixed with its machine name (`<machine>:<id>`), and once the gateway has read it, the place that Studio has open.
4. **Every call names its target.** Studio tools take a `target_studio_id`. The gateway removes it, swaps in the proxy's own per-call `studio_id`, and forwards the call to the right machine (`callUnified` in `server.js`). Nothing is remembered between calls, so many agents can work on different Studios at the same time, even on the same machine.
5. **Per-machine tool switches.** A tool can be turned off for one machine (e.g. `<machine>:http_get`) and stay available on the others.

## Intent and History

Every tool call takes an `intent`: one sentence explaining why the agent made the call. The gateway removes it before forwarding, so backends never see it, and records it on the dashboard's **History** page next to the tool, device, place, duration and result. History is saved to a rotating `logs/history.jsonl`.

## Knowing which place is open

For each Studio, the gateway runs a short Luau read of `PlaceId`, `GameId`, `CreatorType` and `CreatorId`, and caches the result. The checks are strict: every ID must be a positive integer and the creator type must be `User` or `Group`. An unpublished place, or one that reports creator 0, is recorded as a problem, not as data. Asset tools refuse that Studio until the place is published and reopened. Before any upload, a cached value older than ten minutes is read again.

## Handling Studios that stop answering

A Studio can be connected and still not answer, for example while it is loading or has a dialog open. Per Studio:

- Place reads in `list_roblox_studios` time out after a few seconds, and all Studios are checked in parallel.
- A **circuit breaker** marks a Studio `unresponsive`, then quarantines it. Calls to a quarantined Studio fail immediately instead of hanging. Background re-checks back off over time, and any answer lifts the quarantine.
- A machine's backend restarts only when the whole MCP connection stops answering pings, or when every Studio on that machine is stuck. One bad window never restarts a machine.

## Gateway-only features

### Asset uploads (approval-gated)

The gateway is meant to be the only way agents upload to Roblox. Each upload tool (images, audio, video, models, meshes, game passes, products, badges) takes a batch tied to one Studio:

1. The whole batch is checked up front (files, limits, duplicate names) and refused if any of it can't be honored.
2. A card appears on the **Assets** tab, with a desktop notification. Media is copied into `snapshots/`, and that copy is what gets previewed, screened and uploaded.
3. Images are **screened** by an AI model against the Roblox Community Standards. Only the image itself is sent. The verdict can auto-approve (`clear`), wait for a human (`caution`), or auto-deny (`violation`); each rule can be switched on or off in the **Assets** section of the dashboard's Settings window. Requests with no images can pass straight through.
4. The call waits up to about 110 s for a decision. If none arrives, the agent checks back with `asset_request_status`. While it is still pending, the agent can withdraw it with `cancel_asset_request`, which marks it `cancelled` and wakes every waiter; once approved it can't be cancelled.
5. Once approved, the upload goes out through the Open Cloud API, signed by whichever account is active (accounts are managed in the Settings window's **Accounts** section). The asset is created under the place's real creator (the group or user read from the Studio, never typed in). A global **Lock uploads** switch in Settings > Assets can block everything at the last step.

PNGs get alpha-bleeding applied so their edges don't go dark when Roblox scales them. `upload_animations` is the exception to all of this: it runs `CreateAssetAsync` inside Studio under the logged-in account, with no approval step.

### Playtest queue

A Studio can run only one playtest at a time. `wait_for_playtest` hands out FIFO tickets and returns `granted` when the Studio is in Edit mode and it's your turn. The queue doesn't enforce anything. It watches the Studio's mode, so play starting means the turn is in use and Edit returning means it's over. Tickets nobody polls expire, and a turn ends when its Studio goes away (it leaves its machine's list, or the watcher finds it closed). If no target is given, the gateway can pick an eligible Studio itself. Studios marked as user-owned, or with Play turned off for agents, are never picked.

### `open_place`

Agents open places through this tool, never directly. It never opens a place that is already open. It checks the MCP list first, then the machine's Studio processes (command lines, window titles, and the process IDs of windows it launched), to catch windows where MCP is off. It also limits relaunches. How it launches depends on the machine:

- **Local Windows:** spawns Studio detached.
- **Windows over SSH:** uses a one-shot interactive scheduled task, because SSH sessions have no desktop.
- **Mac:** uses `open` or starts the Studio binary directly.

### `close_studio`

Agents close any Studio window with this tool, test copies included (it replaced `close_test_copy`, still accepted unlisted for test copies). Closing ends the Studio process, so unsaved work is gone; a test copy just closes. Any other window is refused unless the gateway launched it (`user_studio: true` overrides that), unless it is in Edit mode with no agent holding a playtest turn on it, and unless it has no undo step newer than the one recorded when it first connected (`undoBaseline`), or it is a Team Create session (`discard_unsaved: true` overrides that). Closing settles the launch record as `closed`, so `open_place` can reopen the place at once and never answers with the dead window.

### Copying instances between Studios

`copy_instance` serializes instances in the source Studio, and `paste_instance` deserializes them in the destination. The bytes go through a token-protected HTTP relay on the gateway, published to remote machines over the tailnet, so they never enter the agent's context. Each remote machine also gets the relay at its own `127.0.0.1:<port>`, through a forward-only `ssh -N -R`, so a place's HTTP allow list needs the same one entry on every machine; the tailnet address is the fallback. Each Studio is checked on its own, because the allow list is per place. If HttpService can't be used, the bytes travel base64-encoded in chunks inside `execute_luau` calls instead.

`insert_instance` loads a `.rbxm`/`.rbxmx` file from the hub's disk, only from under configured roots and up to a size cap. The hub reads the file and parks it on the relay under a fresh key. It then hands the key to the same destination path `paste_instance` uses (`pasteParked`), and always deletes the parked copy afterwards.

### Video recording

Studio records playtest video itself through its `video_capture` tool (Studio 0.748 and later), which the gateway forwards. Studio writes the files on its own machine, so when a recording stops the gateway copies them to the hub and answers with the hub's paths. Stopping play stops a running recording first, so its video is kept. (From Studio 0.745 until then, the gateway recorded the Studio window itself, with a recorder in the Mac app and a bundled ffmpeg; both are gone.)

The Roblox Agent Gateway app on a Mac still takes OS-level screenshots for agents (`machine_screenshot`) and keeps test copies from taking the front (its focus guard). It runs them as its own children, so the app's own Screen Recording permission covers them (the app re-signs itself with a Mac-local identity so that permission survives updates). Nothing that captures is ever started over SSH, and no agent can move a machine's real mouse or keyboard.

### Test copies

The **hub** (`"hub"` in `config.json`, the machine the gateway runs on) is where the user edits: their own Studio and the repos. A Studio can't edit while it playtests, and it runs one playtest at a time, so `open_test_copy` gives each agent its own copy of the game in its own Studio window. That way many agents can playtest the same game at once. The hub saves its own Studio of that place (so the save holds the code Rojo has synced into it), downloads the place's latest saved version from Roblox and uses it as is; no Rojo build or Lune merge runs. It then pipes the `.rbxl` over SSH to the test machine and opens it there with `open_place`. The copy is a local file, so nothing done in it reaches the real place. A machine can limit how many copies are open at once (`maxTestCopies`). A copy belongs to its agent even on a machine with `autoPick: false`, and the agent closes it with `close_studio` when done. A copy that never connects is closed by `open_place` itself, and a sweep closes copies left unused, unresponsive, or open without a listed Studio (only ever test copies, never one with a playtest held or a call running).

Studio's sign-in state on each machine comes from Studio's own logs (`lib/studio-signin.js`): its newest `login [end][success]` or `show login dialog [start]`. A signed-out machine gets no launches (`open_place` and `open_test_copy` refuse with "Studio on <machine> is signed out: sign in"), and the app shows a Sign in needed alert until Studio signs in again.

### Scripted playtests

`run_playtest` runs a game's own tests in one call, with no agent turns in between. It opens a fresh test copy every run and closes it afterwards (never reused, since the user's place changes in Studio without the repo knowing). It writes the Framework PlayTest harness and the game's `PlayTest/Units` and `PlayTest/Suites` modules from disk into the copy, runs the units in Edit mode, then starts Play. Inside the game, the harness runs each suite's cases together on the server and the client. The tool reads errors from LogService, stops Play, and answers pass/fail JSON. Suites can be spread over up to three copies at once, which is how one agent gets parallel runs: its own calls in one message are serialized. `report: true` writes the release-check report. The game code under test is the copy's (the saved place); only the harness and the tests come from disk.

## Restarts without downtime

Agents connect to the **doorway**, not the gateway. It's a small Node process that owns the public ports and forwards to the gateway on internal ports.

- While the gateway restarts or updates, requests are **held**, and the agent just sees one slow call.
- A request the gateway had already received when it died is **never replayed** (except GETs), because the action may already have happened.
- A graceful stop **drains**: it stops accepting new work and lets running calls finish. Long-polls answer immediately. Pending approvals are saved to disk and carry over.
- If the doorway itself dies, the app's watchdog (`electron/doorway-watchdog.cjs`) starts a new one within about 5 s, with backoff and a tray badge when that fails.

`npm run update` drains, rebuilds and restarts the app while the doorway holds incoming requests.

## Desktop app and security

- **Pages:** Studios (target IDs and places), Projects (Rojo), Tools (per-machine on/off switches), Assets (approval requests and their history), History, and Logs.
- **Settings window** (opened from the sidebar foot): Devices (how devices connect, and per-machine settings), Accounts (Roblox accounts, Open Cloud keys and cookies), Assets (screening, auto-decide rules, Lock uploads) and Rojo.
- **Tray icon** colour shows connection health. Closing the window leaves the gateway running.
- **Network exposure:** everything binds to `127.0.0.1`. The only thing reachable from other machines is the token-protected transfer relay, and only on the tailnet.
- **Secrets:** API keys and cookies stay inside the process, and the UI only learns whether one is set.

## Where the code lives

| Area | File |
|---|---|
| Routing, backends, health, transfer, MCP endpoint | `server.js` |
| Restart-proof front door | `lib/doorway.mjs` |
| Upload approvals, screening, Open Cloud | `lib/assets/` |
| Playtest queue | `lib/playtest-queue.js` |
| Opening places and per-OS launching | `lib/place-launcher.js`, `lib/place-hosts.js` |
| Closing Studios | `lib/studio-closer.js` |
| Relay forward to remote machines | `lib/relay-forward.js` |
| Unresponsive-Studio circuit breaker | `lib/target-health.js` |
| Video capture (copies `video_capture`'s files to the hub) | `lib/video-capture.js` |
| Test copies (save, snapshot, deliver, sweep) | `lib/test-copies.js` |
| Studio sign-in state per machine | `lib/studio-signin.js` |
| Call history | `lib/call-history.js` |
| Scripted playtests (`run_playtest`) | `lib/scripted-playtests.js` |
| Desktop window, tray, supervisor | `electron/main.cjs` |

See `README.md` for each section in more depth, including the config blocks that change the timeouts.
