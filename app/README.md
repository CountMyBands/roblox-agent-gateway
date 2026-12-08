# The desktop app (app/)

v3's own Electron app. `main.js` (package.json `main`) gathers the real pieces and hands them to `shell.js`; nothing here loads a file from v2's tree. The tests drive `shell.js` with a fake Electron and fake deps (`test/app-shell.test.mjs`) and never load `main.js`.

| File | What it does | v2 |
|---|---|---|
| `main.js` | The Electron entry: real runner and spawn, `createGateway`, `startDevice`, the secret store with Electron's `safeStorage`, the first-run v2 import (`src/import/firstRun.js`, with `unseal.js` on Windows) | `electron/main.cjs` |
| `shell.js` | Single instance, data folder (`DATA_FOLDER_NAME`), hub or device mode, window on `#admin=` / `#device=`, tray and badge, notifications (approvals with sound and taskbar flash), Start at login (`app.launchAtLogin`), the Windows Start Menu shortcut kept on the running exe with `APP_ID` when it exists (`APP_START_MENU_SHORTCUT`: the taskbar icon comes from it; a deleted one is never recreated), quit and restart | `electron/main.cjs` |
| `badge.js` | Tray state, badge pick (`APP_BADGE_PRIORITY`: doorway, sign-in, approvals), tooltip | `main.cjs` pickBadge, tooltip |
| `doorway.js` | The doorway: a standalone Node program that holds the public ports (gateway and relay) across a gateway restart, up to `NETWORK_DOORWAY_HOLD_MS`, never replays a change, waits for the machines after a start | `lib/doorway.mjs` |
| `doorwayControl.js` | Copies the doorway to `<data>/doorway/`, starts it detached on plain Node, reuses or replaces a running one, stops it with its token | `lib/doorway.mjs` control half |
| `doorwayWatchdog.js` | Checks the doorway every `NETWORK_DOORWAY_WATCHDOG_CHECK_MS`, respawns it with backoff; never kills anything. A failed respawn is a badge, a notification and `desktop.doorway` on `/api/status` (the dashboard's banner), and the window moves to the gateway's own port | `electron/doorway-watchdog.cjs` |
| `releases.js` | The hub's release relay: downloads the newest GitHub release with `gh`, checks hashes, serves it at `/api/updates` | `lib/updates.js` |
| `updater.js` | A device's self-update from the hub: download, hash check, unpack, swap script, quit | `electron/updater.cjs` |
| `macSigning.js`, `mac/sign-app.sh` | Signs the Mac app with the Mac's own identity so permissions survive updates | `electron/mac-signing.cjs`, `electron/mac/sign-app.sh` |
| `macAccess.js`, `permissions.html`, `permissionsPreload.cjs` | Mac permissions window, screenshots, focus guard (not yet wired to the device link: P19) | `electron/mac-access.cjs`, `electron/permissions.*` |
| `mac/mac-control.swift`, `mac/build-mac-tools.sh` | The Mac helper (`bin/mac-tools/rag-mac-control`) | `lib/recorder/` |
| `assets/` | Icons, tray and badge art | `electron/assets/` |

Ports: `doorwayControl.js` `doorwayPorts()`. Until the cut-over the doorway holds the dev ports (`NETWORK_V3_DEV_PORT`, `TRANSFER_RELAY_V3_DEV_PORT`) and the gateway listens `NETWORK_INTERNAL_PORT_OFFSET` above each; at the cut-over the same code takes 4747 and 4750.

Quit: `features.rojo.shutdown({quit: true})`, then `gateway.close({quitting: true, drainMs})`, then the doorway stops. Restart and update leave Rojo and the doorway up for the next process.
