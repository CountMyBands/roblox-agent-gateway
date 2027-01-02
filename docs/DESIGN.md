# Roblox Agent Gateway — Dashboard Design System

> **Status:** Adopted design (the user's final mix across Options A, B, and C, live in `dashboard/`).

This guide defines the visual rules, interaction model, and backend contracts for the Roblox Agent Gateway (RAG) desktop dashboard and its alignment with the in-Studio plugin ([`style.lua`](../src/features/rojo/plugin/src/App/Gateway/style.lua)).

---

## 1. Design Principles

1. **Calm by default — grey when fine, colour only when the user must act.**
   - *Why:* An all-day companion beside Studio must save colour for real action.
   - *Do:* Render healthy machines, idle windows, neutral Rojo sync wires, healthy Keys chips, and resolved History outcomes (including `Declined`) in neutral greys. Use amber (`--warning`) only when waiting on the user (a dropped sync whose reconnects keep failing or that a run needs, missing key scope, waiting upload) and red (`--critical`) only when broken (`signed_out`, unreachable, failed server, failed upload). A dropped sync is never red. Reserve `--accent` (`#34d399`) for focus rings, active selection borders, and active sidebar icon tints; reserve `--good` (`#3ccf6e`) for active feedback dots + words only, never at rest. Keep `--rojo` (`#e13835`) for the Rojo `R` mark (and, in the Studio plugin, the in-window `Syncing` pill); Rojo sync wires on Devices stay neutral grey until selected (`--accent`) or broken (`--warning` / `--critical`).
   - *Don't:* Paint healthy Rojo sync wires red, colour declined items red, or put green "OK" dots on healthy machines at rest.

2. **Pass the 3-second test on every screen.**
   - *Why:* the user checks the dashboard between Studio tasks to see what is running and what needs them.
   - *Do:* Show the single worst active issue verbatim in the fixed-slot topbar Triage Pill (`● Second PC signed out +2`) and keep each tab's primary map or list above the fold.
   - *Don't:* Stack dynamic banners that shift the page down, hide outgoing upload accounts, or bury key-slot health behind extra clicks.

3. **Zero layout shock.**
   - *Why:* Moving targets cause misclicks and break spatial memory.
   - *Do:* Open Devices map inspection in a fixed `384px` right overlay that never changes map zoom (and auto-pans clear of covered columns); keep Projects flat with inline `Start`/`Stop`/`Restart` controls sorted by most recent sync per machine (Start/Stop never move a row; only a sync starting moves its project up); use the same `384px` right side panel on Uploads Waiting and Uploads History.
   - *Don't:* Shrink Devices map zoom on click, reorder rows when state changes, or push content down with auto-hiding strips.

4. **Plain human names and local time everywhere.**
   - *Why:* the user thinks in games, machines, and accounts — never internal hashes or UTC.
   - *Do:* Show game/purpose names (`Sword Fighting`, `Studio Start Page`), owner accounts (`@mainaccount`), and browser-local times (`10:42 AM`). Never show technical fields (PID, Place ID, file path, port, project ID, error codes, rule ids, the gateway's raw sentences): no `Technical ▸` fold anywhere (the user 2026-12-15: "remove technical stuff. just make sure agents can read it by mcp"). Agents read them through MCP: `list_devices` (problems, studioAccount, routes, warnings), `list_roblox_studios` (pid, place), `rojo_projects` (paths, port, pid, logPath, syncDown, syncLogPath), Activity's `<data>/history.jsonl`.
   - *Don't:* Show raw IDs (`win:75fa8bd8`), `"Default"` when a resolved key/account exists, or raw UTC ISO strings in primary UI.

5. **Safe reversibility and honest confirms.**
   - *Why:* Fast daily work needs zero friction for safe steps and clear pauses before irreversible ones.
   - *Do:* Show an inline amber/red confirm before stopping a syncing Rojo server, yanking sync from an active agent, removing a key or project, or closing any non-gateway or unsaved Studio window (`409 needsConfirm`). Provide 10 s Undo toasts (`showToast(..., { ms: 10000 })`) for bulk key swaps and Settings saves.
   - *Don't:* Put destructive actions on hover; silently leave a zombie panel after closing; or double-confirm the same action.

6. **No blinking, pulsing, or decorative motion.**
   - *Why:* Peripheral animation distracts while building in Studio.
   - *Do:* Use static state cues and <= 150 ms hover/switch transitions that honour `@media (prefers-reduced-motion: reduce)`.
   - *Don't:* Add pulsing dots, idle spinners, or bouncing badges.

7. **Secrets are never shown; brand mark is never altered.**
   - *Why:* Frequent screenshots and screen shares demand strict secret hygiene and a consistent app mark.
   - *Do:* Use `dashboard/app-icon.svg` exclusively for the RAG brand mark (`RAG` / `Roblox Agent Gateway` in the top-left sidebar) and `dashboard/rojo-r.png` for Rojo marks. Accept API keys and `.ROBLOSECURITY` cookies only in password inputs; display only labels, owner `@account`, and scopes thereafter.
   - *Don't:* Render secret prefixes/values in the DOM or redraw/substitute the logo.

---

## 2. Navigation & Interaction Architecture

### Shell & Permanent Sidebar (`216px`)
- **Jump bar trigger:** `Jump to…` button at the top of the sidebar (search icon + faint `Ctrl+K` hint), opening the global `Ctrl+K` Jump Bar (`Needs you` → `Recent` → `Machines / Windows / Copies / Projects / Keys / Pages`).
- **Primary tabs:** `Devices`, `Projects`, `Uploads`, `Keys`, `Activity`.
- **Utility footer:** `Settings`, `Connect`, and version (`vX.Y.Z`).
- **Overlays over the app (`.scrim`):** `Settings` opens as a centered floating pop-up window over the app; `Connect` opens as a compact `480px` dialog over the app; creation dialogs (`+ Add machine`, `Serve Rojo project`, `+ Add key`, `Set cookie`) also open over the app.
- **Sidebar badges:** Amber count pills only when action is needed (`Uploads` waiting, `Keys` slot issues, counted and coloured exactly as the Triage Pill lists them); dot on `Devices` when a machine is unreachable/signed out or a Rojo sync gave up.
- **A read that fails:** the last known counts stay, and a page that has stopped updating says so in one grey line under the topbar (`Not updating since 14:05`) until it reads again.
- **Narrow screens (a phone, a tablet; the app's own window is never this narrow):** up to `900px` the sidebar is a bar along the bottom (icon over name) and Settings fills the screen with its pages in one sideways row; up to `600px` panels fill the page, side-by-side parts stack, and Devices lists its machines instead of drawing the map (`devicesPhone.js`). Every stylesheet uses these two steps.

### Topbar (`52px`)
1. **Return chip** (`← <Origin>`), shown after any cross-tab jump (also `Alt+←`), restoring exact prior tab and selection.
2. **Page title** (`h1`, `17px`).
3. **Topbar Triage Pill:** shown only when something needs the user (`● Second PC signed out +2`); clicking goes straight to that item (no `Ctrl+K` chip on the pill).
4. **Right page actions** (`.right`): strictly view-specific controls (`+ Add machine` on Devices; `All | Active` on Projects, with `Install Studio plugin` on each connected machine's card, and `+ Add project` on each that may host one (the user 2026-12-06; the same words in the machine panel and its window); History's search on Uploads; `+ Add key` on Keys). Never duplicate sidebar links.

### Unified `384px` Right Side Panels
Devices (map selection), Uploads Waiting (selected image), and Uploads History (selected item) all use the same `384px` right side panel rhythm (`--panel` surface, `--line-2` left border, crisp `×` / `Esc` dismiss):
- **Devices — Rojo project clicked (the user 2026-12-07: "make it so the side bar is the same"):** the same inspector Projects docks (`dashboard/views/projectPanel.js`, one component), in the 384 px panel: same sections, same buttons, no `View in Projects ↗`. Its `Synced window` picker shows the currently synced window, compatible windows (same game's place or unpublished copies; another machine's window that syncs only when the user picks it, such as Second PC, has no caption), and `None` (never different games, and no `"N others can't sync"` line). Rows never say who opened a window or that it is a "Studio window"; the synced row has no subline (its radio and Disconnect say it). A move refused for a missing plugin reads `Plugin not installed` with `Install` (then `Restart`), the gateway's sentence under Technical.
- **Devices — Test copy or Studio window clicked:** Exact vertical order:
  1. Concise top header & state: the window/copy name, then its facts one quiet grey line each, an icon instead of the label (clock `1 h 52 min`; never its PID or place id), then game and `on <machine>` in the same grey, then the synced project behind Rojo's red R (rojoMark: the same red R everywhere it shows, the user 2026-12-06). The status word sits there only when no issue banner below says it (the user 2026-12-06), plus `Playtest: Server, Player 1, …` when active. Machine and Rojo panels show their facts the same way (`Tailscale`, account; a plug icon and `34872`). A window on an old plugin, refused or waiting for a restart to finish an update, has one tag, `Old plugin`, and the panel's Restart is its fix (no `Restart to update`).
  2. Primary action buttons (`Save`, `Publish`, `Restart`, `Close`, with inline confirm when needed).
  3. Clean horizontal divider line.
  4. Agent card (`Claude Code` / active agent: who is working, latest action/intent, `"View in Activity ›"` link), only when there is one.
- **Reference copies:** a copy of a place file that isn't one of its project's own places (only when the gateway says so: a studios row or `referenceCopies` entry of `kind: 'reference'`; never guessed) is just a place opened there: a Studio window row with the window icon, named after its file (`reference`), not in `Test copies` and not counted in its `N of max` (`testCopiesOpen`, the box header's top right, grey). The box turns amber when the limit is reached, which counts reference copies too (`referenceCopiesOpen`, said on hover).
- **Full width (the user 2026-12-06: "why does this not fill the screen"):** Projects, Keys and Uploads use the page's whole width like Devices; Projects stacks one table per machine across the width, the inspector docked beside it. Settings stays a centred window.
- **Devices map stays put (the user 2026-12-06: "why does this move"):** every machine card is 300 px wide, names cut with an ellipsis, so a tag or icon change never resizes a card or moves the others. Rojo syncs inside one card each get their own lane right of the rows (shortest innermost, squeezed closer when many, never widening the gap), each with a round chip on its own arrow holding Rojo's red R, moved apart so no two touch. A sync to a card next door is one curve through the gap; one that would cross another card never goes over it (the user 2026-12-06: "move this arrow out of the way"): down the gap beside its source, along its own lane under every card it passes, up the gap beside its target, its chip on that bottom run (syncRoute); the map grows at the bottom to hold the lanes. A sync its window isn't confirming (`syncing.connected` false) draws dashed and faint, and its project row reads grey `Connecting` / `Not syncing`.
- **Synced window picker:** `Studio windows` under the cards' heading style, `None` last. It never offers another game's window (by the project's place ids), a window an agent works in, or any test or reference copy (the user 2026-12-15: "also why am i able to sync test copies"; a copy's code comes from `sync_test_copy`, and the sync route refuses a move into one, `ROJO_PICK_TEST_COPY_TEXT`). A copy that holds the sync now still shows, to disconnect.
- **Settings first open:** the window draws once, complete: it waits up to 0.7 s for its data instead of a half-empty `Loading…` frame; the body keeps a stable scrollbar gutter.
- **Uploads tabs (the user 2026-12-06, "just put these tabs in this tab list"):** one tab list at the top of the page, `Waiting · All · Uploaded · Declined`, no top-bar toggle. Waiting has its count only when something waits; Cancelled, Expired and Failed sit in All. It opens on Waiting when something waits, else All; `#/uploads/history` (old links) opens All, `#/uploads/uploaded` and `#/uploads/declined` their tabs.
- **Uploads Waiting & History:** Identical `384px` right side panel with `← 1 of N →` stepper, `Esc ×`, large preview stage (`Space` lightbox), file title, verdict/outcome card, and actions (`Decline D` / `Approve A` + `Next flagged F` on Waiting; metadata + `Copy Asset ID` / `Review it myself` on History).

---

## 3. Per-Tab Contracts

### Devices (Map only)
- **No redundant words (the user, 2026-12-06):** machine names show exactly as typed (`machineName` in ui.js; no word is added or cut); no connection words; no counts a list beside them already shows; no who-did-it lines; no help sentences ("Click an image…", "Drag a key…").
- Map-only view (no Map/List toggle): dotted dark canvas, top Gateway card (its address `localhost:<port>` grey under the name; the user 2026-12-07 "the gateway showed localhost:port underneath the word gateway"), curved links, each with a small grey label on its middle saying which route the machine's app link is on (`This PC`, `LAN`, `Tailscale`, or a route added by hand; no "App" or "SSH" word, since every machine is on its app's link: the user 2026-12-09; never the port: the user 2026-12-07 "why does it say the port"), brighter while the machine is in use, machine columns (`Rojo projects` / `Studio windows` / `Tasks`), and calm neutral Rojo sync wires (red = broken only).
- **Studio-window identification:** `owner` values are `user`, `testCopy`, `playSession`, and `startPage`. Never show `"Yours"` or `"Idle"` badges anywhere (test copies stay distinguishable by their own group/naming). When `owner === 'startPage'`, show `"Studio Start Page"`; when `noPlaceOpen` is true, show grey `"No place open"`. In both cases disable `Save`, `Publish`, and `Restart` while keeping `Close` enabled. Put `pid` under `Technical ▸`. Draw `playSessions[]` (`role`, `playerNumber`) as Client 1, Client 2 right under the row the test runs from, with no row for the server (`testTree`; one not open yet is `Reserved`), and list `Playtest: Server, Client 1, Client 2` in details.
- **Close confirmation (`409 needsConfirm`):** triggers for non-gateway windows and `unsaved_changes`. Show the window's name, machine, and PID from `body.window { name, machineLabel, place, pid, age }`, warn about unsaved Studio edits, offer `Save first` (unless Start Page), and retry with `confirm: true`. **A playtest never turns these buttons off (the user 2027-01-01: "why do i have to stop the playtest to use the buttons"):** `Close` and `Restart` end it with the window (a test copy at once, any other window after its one confirm, which says `The playtest running here stops.`); `Save` and `Publish` need it stopped, so they ask (`409 needsConfirm`, `reason: 'playtest_running'`) and go on with `stop_playtest: true`.
- **Rojo `syncDown` is quiet (the user 2026-12-06: "what if i just dont want to sync right now"):** `null` when healthy; otherwise `{ studioId, label, machine, since, retrying, tries, needed? }` (`retrying` only while the gateway really reconnects it). By default the Rojo row and its window say grey `Not syncing` (`Reconnecting` while `retrying`), with one grey line and a `Reconnect` button in the Rojo panel, the window panel and the Projects drawer: no banner, border or header alert. Amber (`Sync retrying` / `Sync needed`, one line, a header alert) only when `syncDownLoud` (ui.js): `retrying` with 3+ failed tries, or `needed` (an agent's run depends on it). Never red.
- **Broken pairing (`reason: 'pairingRejected' | 'pairingMissing'`):** when a code-paired machine (`reach.kind === 'device'`) is down with a pairing `reason`, show `"Pair again"` (instead of `"Unreachable"`) on its map column, Machine side panel, topbar triage pill, and Settings machine page, with a `"Pair again"` button (hub only) opening `#/add-machine/code`. A disconnected machine without `reason` still reads `"Unreachable"`.

### Projects
- Per-machine cards sorted strictly alphabetically (no `"N machines not hosting"` or `"N windows can't sync"` lines).
- **Grouped by game, recently synced first (the user 2026-12-06):** syncing now on top, then the newest `lastSyncedAt`, then never-synced ones alphabetically; a group sits by its most recently synced place and orders its places the same way. Multi-place games (e.g. `[Game] Dart Fishin'` + `[Lobby] Dart Fishin'`, or multiple project files in one repo) sit together in a darker band that runs edge to edge across the machine card under one calm game heading (text only, no icon), as `Game` / `Lobby` rows that are plain project rows (same height, padding, folder icon, name and state edges; the user 2026-12-06); single-place games stay plain flat rows with no group container or heading.
- **Split inspector (the user 2026-12-07 picked direction A; the drawer extras folded in):** each machine card is a table, `Project` / `Syncing to` / `Branch` / `State`. A row shows the project or place name (dimmed when stopped), the window it syncs into with Rojo's R and how long (`q4 sprint · 1 h 35 min`; `Connecting…` for 20 s after a pick; `Last in <window>` after a drop; else `—`), its git branch in mono (`GET /rojo/projects/:id/info`, read once a minute), and a grey state word on the right (`Syncing` only while its window's plugin confirms it (`syncing.connected`, syncLink), `Running`, `Starting`, `Stopped`; red `Failed`; amber `Folder missing`, or a dropped sync once `syncDownLoud`). Nothing is picked on `#/projects`; a click picks a row (raised, a 3 px green edge) and docks the inspector on the right (420 px; `#/projects/<id>` opens it, a second click, `×` or `Esc` closes it). A machine with no projects is one slim line (`No projects hosted here yet.` + `Add project`).
- **The inspector:** the name (a place of a game as `Dart Fishin'` with a `Game` tag) and `Windows PC · Syncing`; a sync box (the window with Rojo's R, `Studio window · 1 h 35 min` and `Window ›`; or `Server stopped` / `No window yet` / `Reconnecting to …` with `Reconnect` / the red failure), its grey caption `branch · synced N min ago` (the port only when it failed); `Start`/`Restart`/`Stop`, then `Open folder`, `Log` and `Remove` on the right, with inline confirms; `Synced window` (the windows it can sync into, `Move here` / `Disconnect` / `None`, the same picker Devices had); `Places` with `Open in Studio` or `Window ›`; `Recent log` (its four newest server lines, `Full log ›` opens the log window); `Technical ▸` at the bottom (folder, project file, port, process, Rojo version, id). Below 1080 px of room the inspector lies over the list's right edge; below 760 px the Branch column goes, below 520 px Syncing to.

### Uploads
- **Waiting & Opened:** Unified `max-width: 1320px` centered inner column inside the right workspace (scales cleanly at 1440px and 2000px with no stretched voids): anchored header (title, single status tag, who/when + `Details`, Approve/Decline), flush one-line screening verdict strip (`[icon] Screening: <verdict> · <summary>`, colour on icon & verdict word only, `More` toggle only when clipped), flush calm alt-key grant note (`request.grant?.auto` + `grant.text`: approving an upload made with an alt's key also grants the game Use of it, which can't be undone; not a switch, there is no auto-grant setting since 6c8fd54), toolbar/progress strip, media card grid (square preview + filename + 2-line per-image screening reason directly on each flagged tile), `384px` right Image Inspector (`←`/`→`, `A`, `D`, `F`, `Space` lightbox, `Esc`), and centred `Upload N images anyway?` confirm dialog (keeping approved tiles visible dimmed with check marks through confirm and uploading).
- **History:** Preserves the tile grid look, and opening a history tile opens the **same `384px` right side panel** as Waiting (stepper, `Space` lightbox, outcome card, `Game` / `Uploaded as` / `Game grant` / `When` / `Asked by` / `Asset ID`, `Copy Asset ID`, and `Review it myself` when applicable).

### Keys
- Single-column centered workspace: **API keys grid sits ABOVE the slot rows** (no right sidebar).
- **Scopes (in each key card, the user 2026-12-06: "just list the scopes underneath"):** under the key's name, one quiet line per scope it has (`Assets read · write`, `Places write`, `Badges manage and spend Robux · write`; `some games` when limited; the raw name on hover). Nothing for what it lacks: the slot table says what a slot needs. No separate Scopes table.
- **Which key signs what (one place to assign keys, no per-game overrides):** driven directly from server `slots[]` (9 slots: Images, Audio, Models, Animations, Gamepasses, Developer products, Badges, Place downloads, Publish — no Generic slot and no auto-grant switch). Under each slot name sits its required scopes line from `slot.needs` + `slot.grantNeeds` (`asset-permissions:write (to grant game use)`), or `no key needed` when on Studio's sign-in; the scopes its key lacks (`slot.missing`, `slot.grantMissing`) are the only amber words there, so the right side just says `Missing scope`; a slot that can't use Studio's sign-in explains why (`slot.studioWhy`) on hover; `Place downloads` shows `Test copies download with <label> meanwhile` from `slot.downloadFallback`.
- **Slot picker menus:** single-option slots (`studioOnly`, e.g. Animations) render as the same compact picker with only `"Studio's sign-in"` selected; multi-option slots list `No key`, `Studio's sign-in` (where `studioAllowed`), the API keys (showing `candidates[].warning` when `!ok` — never a `✓` on unselected keys), and `+ Add new key…`, with the selection tick strictly matching the closed picker.
- Each API key card offers `Refresh`, `Edit` (name + optional new key), `Hold` (with inline confirm + optional reason calling `POST /api/keys/:id/hold`), and `Remove` (with inline confirm); assign keys via drag-and-drop or the compact right-aligned slot pickers. When a key is held (`status: 'moderated' | 'held'`, `held: { at, reason, source, text }`), the card itself takes the app's attention style (Devices' `.dv-alert`: red stroke + faint red wash, no inner box), its header word says `On hold (you)` or `Account moderated`, one short line replaces the sub line (the hold's reason, or `Clear it once the ban is over`, + relative time), and the actions row becomes `Clear hold` (hub only, `POST /api/keys/:id/clear-hold`, hint `"Only once its ban is over"` for moderated holds) · `Edit` · `Remove`; only a moderation hold has a `Technical ▸` fold (Roblox's `held.text`). A red topbar alert and red `Keys` sidebar badge appear only once for Roblox moderation holds (never for manual holds) until Keys is opened.
- Below slots: `Roblox cookie` (for badge icons & cookie place downloads). Internal gateway tokens are never listed in Keys.

### Activity
- Default `Agents` chip hides routine Gateway startup/reconnect chatter (kept under `Everything` and `System`), plus `Needs you` (only what the user can act on: a setting that refused something, a failure they can fix; never an agent's own mistake), wide machine selector, and search. Desktop `app-error` events render as `App` with the error style (red dot + red left bar) in `System`, `Needs you`, and `Everything`.
- Supports `?machine=`, `?studio=`, and `?agent=` deep-links with removable filter chips; local timestamps everywhere; clickable `WHERE` links and Playtests timeline jump to Devices with a Return chip.

### Settings & Connect
- **Settings:** Floating pop-up modal window over the app (`.scrim` + centered `.set-win`), with left category rail (all editable Global, Per-Machine, and Per-Place rules, plus Recent changes). Operating system (`machines.os`) is auto-detected and not shown as a user setting. Supports `#/settings/machine/<id>?highlight=<rule>` deep-links, live signed-out red dots & machine banner, and `Saved · Undo` toasts.
- **Connect:** Compact `480px` dialog over the app with live active sessions bar, single-line client tabs (`Claude Code`, `Codex`, `Cursor`, `VS Code`, `Gemini CLI`, `Other`), safe copy with toast, and tab-accurate status footer.

---

## 4. Tokens, Shared Helpers & Plugin Alignment

### CSS Tokens (`dashboard/theme.css`)
- **Surfaces:** `--page: #18191e`, `--side: #1e2025`, `--panel: #1e2025`, `--raised: #26282d`, `--surface-3: #2e3036`
- **Borders & Canvas:** `--line: #26282d`, `--line-2: #35373b`, `--hair: rgba(255,255,255,0.06)`, `--dots: rgba(255,255,255,0.10)`
- **Typography & Sizing:** `--font: "Lexend", system-ui, "Segoe UI", sans-serif` (`14px` on `:root`), `--mono: ui-monospace, "Cascadia Mono", Consolas, monospace` (`12px` on `.mono`), `--nav-icon-stroke: 1.4px`
- **Ink:** `--ink: #f1f1f2`, `--ink-2: #c9c9cb`, `--desc: #adadad`, `--muted: #8b8c90`, `--faint: #6b6c70`
- **Accent & Nav:** `--accent: #34d399`, `--accent-down: #2bb884`, `--nav-on: var(--surface-3)`, `--nav-on-ic: #6ee7b7`
- **Status & Brand:** `--good: #3ccf6e` (filled dot + word during active feedback only, never at rest), `--warning: #f5b83d`, `--critical: #ff6a3d`, `--rojo: #e13835`
- **Radii:** `--radius-sm: 6px`, `--radius: 8px`, `--radius-lg: 12px`

### Shared Helpers (`dashboard/ui.js`)
- Exports: `h`, `render`, `svg`, `icon`, `navIcon`, `rojoMark`, `ago`, `localTime`, `localDateTime`, `humanError`, `showToast`, `clearToast`, `copyText`, `notifyShell`, `onPollError`, `poll`, `STATUS`.

### In-Studio Plugin Alignment (`src/features/rojo/plugin/src/App/Gateway/style.lua`)
- Calm Studio theme at rest; Rojo red (`theme.BrandColor`) for the in-window `Syncing` pill.
- Studio-tuned near-matches: `Amber = Color3.fromRGB(240, 178, 50)` (`#f0b232`, used only on `Move here` confirms and Rojo apply warnings) and `Offline = Color3.fromRGB(232, 110, 64)` (`#e86e40`).
- Non-participating rows dim while confirming (`FadeWhileConfirming = 0.6`).

### UI Vocabulary (User-Facing Strings)
Use these exact words in labels, headings, tooltips, and toasts:
- **machine** (never *host*, *node*, or *peer* in UI copy; use *"Serve Rojo project"*)
- **Gateway** (never *Gateway node*)
- **Studio window** / **test copy**
- **Rojo project** (never *serve instance*)
- **key** / **slot** / **Uploads as `@account`** (never *credential*, *token*, or *Default*)

---

## 5. Pre-Ship UI Checklist

Before merging any dashboard change, verify in headless Chrome at `1440×900` against `bin/demo.mjs --machines 3`:

- [ ] **Zero errors:** 0 uncaught exceptions and 0 console errors across all pages and overlays.
- [ ] **Calm 3-second check:** Healthy items are grey; only amber (needs you / retrying) and red (broken) draw the eye; nothing blinks or pulses.
- [ ] **Zero layout shock:** Selecting on Devices Map preserves exact zoom; stopping/starting a project keeps its place in the recently-synced order; Devices, Uploads Waiting, and Uploads History share the same `384px` side panel.
- [ ] **Round-trip navigation:** Every cross-tab jump offers a Return chip (`Alt+←`); `Esc` closes menus, Jump bar, overlays, and panels predictably.
- [ ] **Human names & local time:** No raw studio IDs, raw filenames, `"Default"` accounts, or UTC strings in primary text; technical details are for agents (MCP), never shown.
- [ ] **Honest confirms:** Stopping active sync, yanking an agent's sync, putting a key on hold, removing a key/project, and closing a non-gateway/unsaved Studio window (`409 needsConfirm`, naming window/machine/PID) each show an inline confirm.
- [ ] **Start Page & play sessions:** `owner === 'startPage'` / `noPlaceOpen` disable Save/Publish/Restart and keep Close enabled; `playSessions[]`' clients hang right under the parent row; the server has no row.
- [ ] **3.0.92+ contracts:** `rojo[].syncDown` is grey `Not syncing` + `Reconnect` on both project and window, amber only when syncDownLoud, never red; Keys shows API keys above 10 server-driven slots (no Generic slot or auto-grant switch); empty upload slots show calm plain grey `"No key"` at rest; History shows `uploadedAs`/`grant` in the `384px` side panel.
- [ ] **Secret & brand hygiene:** No secret values in DOM; `app-icon.svg` is untouched.
- [ ] **Keyboard & focus:** All interactive controls are reachable by Tab with a `2px --accent` focus ring, and `Ctrl+K` Jump bar works from any tab.
