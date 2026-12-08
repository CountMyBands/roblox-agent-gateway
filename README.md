# Roblox Agent Gateway

One MCP endpoint for AI agents across every machine running Roblox Studio, with every rule visible and editable. The plan it was built to is [`docs/REBUILD-PLAN.md`](docs/REBUILD-PLAN.md); the dashboard design guide is [`docs/DESIGN.md`](docs/DESIGN.md).

v3 replaced v2 in one cut-over commit ([`docs/CUTOVER.md`](docs/CUTOVER.md)); the rollback point is the tag `v2-final`.

## Set up

1. **Install the app** on the PC or Mac where you build (Windows: the installer; macOS: the app, opened once with right-click › Open, since it is signed only on your Mac). On the first start, choose **Make this PC the hub**.
2. **Follow Get started** on Devices. It ticks itself off:
   - **Open Roblox Studio** and turn on *Studio as MCP server* in Studio's Assistant settings. The gateway's Studio plugin installs itself.
   - **Connect an agent:** Connect (bottom left) gives the one command for Claude Code, Codex, Cursor and others. Agents reach `http://127.0.0.1:4747/mcp`.
   - **Pick where playtests run:** Settings › a machine › *Playtests here*. Only a person can turn it on.
   - **Add a Rojo project:** Projects › Add project, a folder with a `default.project.json`. The app brings its own [Rojo](https://rojo.space) on Windows and Mac, so there is nothing to install. On a Mac it is stock Rojo 7.7.1: a file that disappears mid-sync (a package manager, a branch switch) can stop its server, and the gateway starts it again.
   - **Add an Open Cloud key** for uploads: Keys › Add key, made at create.roblox.com › Credentials. Agents' uploads wait in Uploads for you to approve.
   - **Add another machine:** Add a machine › Code (install the app there and enter the code), or › SSH (`user@host`, which the hub already reaches with an SSH key).
3. **An agent can do the setup too:** `gateway_setup` lists what's left and how. `add_machine` adds a machine over SSH, `rojo_project` adds projects, and `remove_machine` removes one. Pairing codes and keys are secrets, so a person enters those.

**Remove a machine:** Settings › the machine › Remove. **Leave:** uninstall (on Windows it quits the app first), or quit from the tray and delete the app. The data folder (`agent-gateway-v3` in `%APPDATA%` or `~/Library/Application Support`) and `RobloxAgentGateway.rbxmx` in Studio's Plugins folder stay until you delete them.

## Rules

Every setting a person can change is a declared rule, with a default (today's v2 behaviour), a one-line reason, a type and scopes (global, per machine, per place). See `src/rules/`:

- `define.js`: `defineRule` and the rule types.
- `registry.js`: layered values (default → preset → user → machine → place), with where each value came from.
- `store.js`: `rules.json` (versioned, migrated with a backup) and `rules-history.jsonl` (every change, revertible).
- `decision.js`: every automatic action names its rule, or the constant behind it when no setting governs it; refusals are `RuleRefusal`s.
- `catalog/`: every rule, one file per group (conventions in `catalog/README.md`). 36 today, all editable: the user (2026-12-04), "If everyone would have it on, or everyone would have it off, it isn't a setting." The 83 cut that day are constants now.

## Constants

Values nobody changes (poll intervals, backoffs, caches, platform facts such as paths and log patterns, Roblox limits, the fixed wording agents are told) are not rules and the app does not show them: "If you can't change the settings, we shouldn't show them" (the user, 2026-12-04). They live in `src/constants/<area>.js`, one file per rule group, as `export const UPPER_SNAKE` values. Each has a comment saying what it is, why it has this value and where it lived in v2. 681 values today (776 exports with the 94 agent texts that go with them and the instruction-sentence map); conventions in `src/constants/README.md`.

`npm run check:rules` fails if code outside `src/rules/` and `src/constants/` holds a behaviour number of its own, or if a constant has no `/** */` comment.

## Run

```
npm test
npm run check
```

`node bin/dev.mjs` runs the gateway: beside the live gateway (observe mode, the dev ports 5747/5750/5760/5761/5871) until the cut-over, as the product (4747, full mode) after it. After the cut-over, pass `--beside` for any dev run next to a live gateway: it keeps the dev ports and observe mode (`src/core/beside.js`). `node bin/demo.mjs` runs it on fakes for the dashboard. The desktop app is `app/` (`package.json` `main`, `npm start` once the cut-over adds it; see `app/README.md`): it runs the gateway in its own process behind the doorway, with the tray, the dashboard window, Start at login, updates and, on a paired machine, the device side. Never start it beside the installed v2 app or with the real machines configured. A machine paired by code (Add a machine > Code) is reached through the gateway app on it: the hub opens the device port (`DEVICES_V3_DEV_PORT` until the cut-over) and the app runs `startDevice()` from `src/devices/index.js` (`node bin/device.mjs --hub <url> --code <code>` in dev runs): the link (`client.js`) and an agent endpoint on that machine (`agentMcp.js`, `http://127.0.0.1:5761/mcp` until the cut-over) whose calls reach the hub over the link. The device port also serves the dashboard to paired machines and is published on the tailnet. See "The device port" in `src/core/API.md`.

## Importing v2

`src/import/` carries a v2 install into v3's data folder, once. `importV2()` (`v2.js`) reads v2's folder and plans; `applyImport()` (`apply.js`) writes the rules (each change "Migrated from v2" in the history), `machines.json`, the secrets (relay token, device token hashes, Open Cloud keys, cookies) into the secret store, the upload accounts, sign-in states, Rojo projects, upload requests and ledger, after backing the folder up, and leaves `migrated-from-v2.txt` (every value: name, v2 value, v3 value; secret names only). It only fills in what v3 lacks, so a second run changes nothing. v2's folder is only read.

The app shell calls `migrateFromV2OnFirstRun()` (`firstRun.js`) before `createGateway`, with the same secret store, and `announce(gateway.activity)` after; it runs on a fresh folder, and again only while a secret waits (v2's sealed Open Cloud keys: given the process runner on Windows it opens them itself, with v2's Local State key and DPAPI (`unseal.js`); otherwise they wait and the report names the cut-over step "re-enter these keys"). By hand: `node scripts/import-v2.mjs --from <v2 folder>` (dry run) or `--apply --to <v3 data folder>`.

## Licence

FSL-1.1-ALv2 (Functional Source License, converting to Apache-2.0 two years after each release). See `LICENSE`.
