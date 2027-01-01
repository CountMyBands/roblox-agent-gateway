# Roblox Agent Gateway

One MCP endpoint for AI agents across every machine running Roblox Studio, with every rule visible and editable. The dashboard design guide is [`docs/DESIGN.md`](docs/DESIGN.md). What agents on other PCs can and can't do yet is in [`docs/EVERY-PC.md`](docs/EVERY-PC.md).

v3 replaced v2 in one cut-over commit; the rollback point is the tag `v2-final`.

## Set up

1. **Install the app** on the PC or Mac where you build (Windows: the installer; macOS: the app, opened once with right-click › Open, since it is signed only on your Mac). On the first start, pick **Create a network**: this PC becomes the main one, and the dashboard opens on Add a machine with the code the others join with.
2. **Follow Get started** on Devices. It ticks itself off:
   - **Open Roblox Studio** and turn on *Studio as MCP server* in Studio's Assistant settings. The gateway's Studio plugin installs itself.
   - **Connect an agent:** Connect (bottom left) gives the one command for Claude Code, Codex, Cursor and others. Agents reach `http://127.0.0.1:4747/mcp`.
   - **Pick where playtests run:** Settings › a machine › *Playtests here*. Only a person can turn it on.
   - **Add a Rojo project:** Projects › Add project, a folder with a `default.project.json`. The app brings its own [Rojo](https://rojo.space) on Windows and Mac, so there is nothing to install. On a Mac it is stock Rojo 7.7.1: a file that disappears mid-sync (a package manager, a branch switch) can stop its server, and the gateway starts it again.
   - **Add an Open Cloud key** for uploads: Keys › Add key, made at create.roblox.com › Credentials. Agents' uploads wait in Uploads for you to approve.
   - **Add another machine:** install the app there and pick **Join a network**, then enter the address and the code from Add a machine on this PC. Every machine talks to the hub through its app; each machine's Settings page lists its routes (LAN, then Tailscale, or an address you add), tried in the order you drag them into.
3. **An agent can do the setup too:** `gateway_setup` lists what's left and how. `rojo_project` adds projects, and `set_key` adds an Open Cloud key you give it (never shown back). Only a person adds a machine (the pairing code shows only on the hub, and someone enters it in the app on that machine), and only you remove a machine (Settings › the machine › Remove).

**Remove a machine:** Settings › the machine › Remove. **Leave:** uninstall (on Windows it quits the app first), or quit from the tray and delete the app. The data folder (`agent-gateway-v3` in `%APPDATA%` or `~/Library/Application Support`) and `RobloxAgentGateway.rbxmx` in Studio's Plugins folder stay until you delete them.

## Rules

Every setting a person can change is a declared rule, with a default (today's v2 behaviour), a one-line reason, a type and scopes (global, per machine, per place). See `src/rules/`:

- `define.js`: `defineRule` and the rule types.
- `registry.js`: layered values (default → preset → user → machine → place), with where each value came from.
- `store.js`: `rules.json` (versioned, migrated with a backup; one older than `OLDEST_MIGRATED_SCHEMA` starts fresh, backed up) and `rules-history.jsonl` (every change, revertible; written through `core/lineLog.js` in its sync mode, never capped, since a change's id is its line number).
- `decision.js`: every automatic action names its rule, or the constant behind it when no setting governs it; refusals are `RuleRefusal`s.
- `catalog/`: every rule, one file per group (conventions in `catalog/README.md`). 36 today, all editable: the user (2026-12-04), "If everyone would have it on, or everyone would have it off, it isn't a setting." The 83 cut that day are constants now.

## Constants

Values nobody changes (poll intervals, backoffs, caches, platform facts such as paths and log patterns, Roblox limits, the fixed wording agents are told) are not rules and the app does not show them: "If you can't change the settings, we shouldn't show them" (the user, 2026-12-04). They live in `src/constants/<area>.js`, one file per rule group, as `export const UPPER_SNAKE` values. Each has a comment saying what it is, why it has this value and where it lived in v2. 681 values today (776 exports with the 94 agent texts that go with them and the instruction-sentence map); conventions in `src/constants/README.md`.

`npm run check:rules` fails if code outside `src/rules/` and `src/constants/` holds a behaviour number of its own, or if a constant has no `/** */` comment.

## Run

```
node scripts/run-tests.mjs test/<file>.test.mjs    # while you work: the tests of the part you changed
npm run check                                      # once per release, on the finished release
```

`node bin/dev.mjs` runs the gateway as the product (4747, full mode). Pass `--beside` for any dev run next to a live gateway: the dev ports 5747/5750, free ports for the device port and the plugin API, no tailnet publishing, and observe mode (`src/core/beside.js`). `node bin/demo.mjs` runs it on fakes for the dashboard. The desktop app is `app/` (`package.json` `main`, `npm start` once the cut-over adds it; see `app/README.md`): it runs the gateway in its own process behind the doorway, with the tray, the dashboard window, Start at login, updates and, on a paired machine, the device side. Never start it beside the installed v2 app or with the real machines configured. A machine paired by code (Add a machine) is reached through the gateway app on it: the hub opens the device port (`DEVICES_PORT`) and the app runs `startDevice()` from `src/devices/index.js` (`node bin/device.mjs --hub <url> --code <code>` in dev runs): the link (`client.js`) and an agent endpoint on that machine (`agentMcp.js`, `http://127.0.0.1:<DEVICES_AGENT_MCP_PORT>/mcp`) whose calls reach the hub over the link. The device port also serves the dashboard to paired machines and is published on the tailnet. See "The device port" in `src/core/API.md`.

## Tests

Every release waits for the whole suite, so a test has to earn its place (the user, 2027-01-01, when 2,015 tests were cut to about 500):

- A new test must fail when something a user would notice breaks: a lost link, wrong or lost files, a wrong playtest result, the wrong Studio or place, a skipped approval, a leaked secret, a broken update, a dashboard that does not load.
- Put it in the file that already covers that part. A new file only for a new part of the app.
- No tests for wording, colours, icons, order on a page, default values or removed features, and none that search the source for a phrase, unless that is the only possible guard against something serious.
- A bug fix gets one test, and it fails without the fix.
- No real waiting: pass short times or a fake clock, and share one gateway, browser or git repo per file. Never require something to finish within a tight real-time limit: the PC may be busy.

`test/slow/` is not part of `npm run check`. Run `updates.test.mjs` there when `app/updater.js` changes, and `dashboard-layout.test.mjs` when the dashboard's layout changes.

## Licence

FSL-1.1-ALv2 (Functional Source License, converting to Apache-2.0 two years after each release). See `LICENSE`.
