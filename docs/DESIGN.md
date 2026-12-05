# Roblox Agent Gateway — Dashboard Design System

> **Status:** Proposed design (**Option C — Command Deck**), pending the user's pick among Options A, B, and C.
> Live `dashboard/` is unchanged until an option is adopted; preview any option locally with `node design-options/serve.mjs <option-a|option-b|option-c>`.

This proposed guide defines the visual rules, interaction model, and backend contracts for the Roblox Agent Gateway (RAG) desktop dashboard and its alignment with the in-Studio plugin ([`style.lua`](../src/features/rojo/plugin/src/App/Gateway/style.lua)).

---

## 1. Design Principles

1. **Calm by default — grey when fine, colour only when the user must act.**
   - *Why:* An all-day companion beside Studio must save colour for real action.
   - *Do:* Render healthy machines, idle windows, neutral Rojo sync wires, and resolved History outcomes (including `Declined`) in neutral greys. Use amber (`--warning`) only when waiting on the user or retrying (`syncDown.retrying`, missing key scope, waiting upload) and red (`--critical`) only when broken (`signed_out`, unreachable, failed server, `syncDown` gave up, failed upload). Reserve `--accent` (`#34d399`) for focus rings, active selection borders, and active sidebar icon tints; reserve `--good` (`#3ccf6e`) for active feedback dots + words only, never at rest. Keep `--rojo` (`#e13835`) for the Rojo `R` mark (and, in the Studio plugin, the in-window `Syncing` pill); when Option C is adopted, update `dashboard/theme.css`'s `--rojo` comment so wires stay neutral grey until selected (`--accent`) or broken (`--warning` / `--critical`).
   - *Don't:* Paint healthy Rojo sync wires red, colour declined items red, or put green "OK" dots on healthy machines at rest.

2. **Pass the 3-second test on every screen.**
   - *Why:* the user checks the dashboard between Studio tasks to see what is running and what needs him.
   - *Do:* Show the single worst active issue verbatim in the fixed-slot topbar Triage Pill (`● Second PC signed out +2`) and keep each tab's primary map or list above the fold.
   - *Don't:* Stack dynamic banners that shift the page down, hide outgoing upload accounts in clipped popovers, or bury key-slot health behind extra clicks.

3. **Zero layout shock.**
   - *Why:* Moving targets cause misclicks and break spatial memory.
   - *Do:* Open Map inspection in a fixed `368px` right overlay that never changes map zoom (and honours `prefers-reduced-motion` when panning a covered column); expand list rows inline; sort Projects strictly alphabetically per machine so Stop/Start never teleports rows; hold a 1.5 s shift-guard after an upload decision so double-clicks never hit the next request.
   - *Don't:* Shrink Devices map zoom on click, reorder rows when state changes, or push content down with auto-hiding strips.

4. **Plain human names and local time everywhere.**
   - *Why:* the user thinks in games, machines, and accounts — never internal hashes or UTC.
   - *Do:* Show game/purpose names (`Sword Fighting`, `Studio Start Page`), owner accounts (`@mainaccount`), and browser-local times (`10:42 AM`). Fold technical fields (PID, Place ID, file path, port, project ID) under a collapsed `Technical ▸` disclosure.
   - *Don't:* Show raw IDs (`win:75fa8bd8`), `"Default"` when a resolved key/account exists, or raw UTC ISO strings in primary UI.

5. **Safe reversibility and honest confirms.**
   - *Why:* Fast daily work needs zero friction for safe steps and clear pauses before irreversible ones.
   - *Do:* Restrict hover quick-actions strictly to reversible navigation (`Settings`, `Open in Projects`, `View in Activity`). Show an inline amber/red confirm before stopping a syncing Rojo server, yanking sync from an active agent or different game, declining a whole upload batch, turning ON the irreversible auto-grant switch on Keys (turning OFF needs no confirm), removing a key, or closing any non-gateway or unsaved Studio window (`409 needsConfirm`). Provide 10 s Undo toasts (`showToast(..., { ms: 10000, undo })`) for bulk key swaps.
   - *Don't:* Put Close, Stop, or Decline on hover; silently leave a zombie panel after closing; or double-confirm the same action.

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
- **Primary tabs:** `Devices`, `Projects`, `Uploads`, `Keys`, `Activity`.
- **Utility footer:** `Settings`, `Connect`, and version (`vX.Y.Z`).
- **Full pages, not nested modals:** `Settings` and `Connect` mount inside the main view with the sidebar always visible. Modal dialogs (`.scrim`) are used **only** to create or replace an item (`+ Add machine`, `Serve Rojo project`, `+ Add key`, `Set cookie`).
- **Sidebar badges:** Amber count pills only when action is needed (`Uploads` waiting, `Keys` slot issues); red dot on `Devices` when a machine is unreachable/signed out or a Rojo sync gave up.

### Topbar (`52px`)
1. **Return chip** (`← <Origin>`), shown after any cross-tab jump (also `Alt+←`), restoring exact prior tab and selection.
2. **Page title** (`h1`, `17px`).
3. **Fixed-slot Triage Pill / Jump trigger** (`Ctrl+K`): shows the worst active issue verbatim (`● Second PC signed out +2`) or quiet `Jump… Ctrl+K` when calm. Opens the Jump Bar (`Needs you` → `Recent` → `Machines / Windows / Copies / Projects / Keys / Pages`).
4. **Right page actions** (`.right`): strictly view-specific controls (`+ Add machine` + `Map | List` on Devices; `All | Active` on Projects; `Waiting | History` on Uploads; `+ Add key` on Keys). Never duplicate sidebar links.

### Unified Thing Card Anatomy
Every inspectable entity (machine, Rojo project, Studio window, test copy) uses one consistent layout:
1. **Header:** icon, human title, clickable parent breadcrumb (`← Back · Game · Machine ›`).
2. **Status & Alerts:** inline red/amber alert when broken/retrying (`signed_out`, unreachable, `syncDown`), followed by concise status (`Agent working · Claude · Up 14 min`, plus `Playtest: Server, Player 1, Player 2` when `playSessions` exist).
3. **Agent Context:** latest agent intent quote and last 3 local-time actions.
4. **Primary Actions:** grouped bar (`Save`, `Publish`, `Restart`, `Close` for windows; `Start`/`Restart`/`Stop` + `Synced window` picker for Rojo). Inline confirm replaces the action bar when needed.
5. **Elsewhere links:** cross-tab jumps (`Machine settings ›`, `Activity ›`, `View in Projects ›`) with a Return chip.
6. **Technical fold (`<details>`):** collapsed by default; holds `PID`, `Place ID`, `Port`, `Project ID`, or `File` in `--mono`.

**Placement:**
- **Devices Map:** fixed `368px` right overlay (`.dv-panel`), zero zoom change, 4 dismiss paths (empty canvas click, `×`, `Esc`, re-click). Dismissing calls `history.replaceState` so Browser Back never resurrects closed panels.
- **Devices List, Projects, Activity:** inline expansion directly below the clicked row.

---

## 3. Per-Tab Contracts

### Devices
- Preserves the dotted dark canvas, top Gateway card, curved link pills, machine columns (`Rojo projects` / `Studio windows` / `Test copies`), and sync arrows, plus a `List` view with inline Thing Cards.
- **Studio-window identification:** `owner` values are `user`, `testCopy`, `playSession`, and `startPage`. Show `"Yours"` **only** when `owner === 'user'`. When `owner === 'startPage'`, show `"Studio Start Page"`; when `noPlaceOpen` is true, show grey `"No place open"`. In both cases disable `Save`, `Publish`, and `Restart` while keeping `Close` enabled. Put `pid` under `Technical ▸`. Fold `playSessions[]` (`role`, `playerNumber`) onto the parent copy row (`+2 players`) and list `Playtest: Server, Player 1, Player 2` in details.
- **Close confirmation (`409 needsConfirm`):** triggers for non-gateway windows and `unsaved_changes`. Show the window's name, machine, and PID from `body.window { name, machineLabel, place, pid, age }`, warn about unsaved Studio edits, offer `Save first` (unless Start Page), and retry with `confirm: true`. When refused because a playtest is running, show the server's refusal inline without a confirm prompt.
- **Rojo `syncDown`:** `null` when healthy; otherwise `{ studioId, label, machine, since, retrying, tries }` (`retrying = !gaveUp`). Colour **both** the Rojo row and the target window (`syncDown.studioId`, including test copies) amber when `retrying` is true and red when false; leave everything else grey. In details, show `"down since HH:MM · N tries"` in local time.

### Projects
- Summary strip + per-machine cards sorted strictly alphabetically + collapsed footer for machines with no projects.
- Inline expansion shows Start/Restart/Stop, the shared `syncChoices` picker (amber inline confirm before yanking from an active agent or different game), local-time server log with Copy, and any `syncDown` amber/red alert.
- Clickable `→ Window` pill jumps to that window on Devices with a Return chip.

### Uploads
- Top request switcher pill bar (when >1 pending) + header + wide 4–5 col grid + `384px` full-res Image Inspector (`←`/`→`, `A`, `D`, `Space` lightbox, `Esc`).
- **Signing & alt-account uploads:** signer is resolved per use from Keys (never an account switcher on upload cards). Show the resolved account per card/group (`Uploads as @owner · Keys ›`, falling back to key label); when `signer ≠ creator`, show `Signed by @alt · Created as @owner`. Render `warning` verbatim in amber (or red if `blocked`). Show `grant.needed` / `grant.auto` as grey `"Use granted"` (or `"Owned by @owner; grants <game> use (can't be undone)"`) when automatic, or amber `"Not granted"` when off.
- Decided tiles stay visible and dimmed with 1-click toggle; hold a 1.5 s shift-guard after Submit/Decline so double-clicks never hit the next request.
- **History:** grouped by request, showing read-only `uploadedAs` (`@name` / key label), grant outcome (grey `"Use granted"`, red `"Grant failed"`), calm grey `Declined` tags (red only for `Failed`), and local timestamps.

### Keys
- Two-column workspace: left `Open Cloud uses` + `Roblox cookie` + read-only `Studio sign-in` + collapsed `Gateway secrets`; right docked `API keys` rail.
- **One place to assign keys (no per-game overrides):** 9 use slots (`Images`, `Audio`, `Video`, `Models & meshes`, `Animations`, `Game passes`, `Developer products`, `Badges`, `Places`) + droppable `Generic Open Cloud` (`openCloud`) slot.
- **Fallback rules:** an empty upload slot uses the Generic key only if it has that use's scopes; otherwise it shows amber `"No key · uploads refused"`. An empty `Generic Open Cloud` slot (non-upload calls) shows grey `"Uses Studio's sign-in"`.
- **Auto-grant switch (`POST /api/keys/options { autoGrant }`):** default off, labelled `"Let my game use what an alt uploads (can't be undone)"`. Turning it **ON** requires an inline amber confirm (since Roblox cannot undo grants); turning it **OFF** applies immediately.
- Drag-and-drop + click/keyboard slot menu + `Swap in` bulk alt-account replacement with a 10 s Undo toast.

### Activity
- Default `Agents` chip hides routine Gateway startup/reconnect chatter (kept under `Everything` and `System`), plus `Needs you`, machine selector, and search.
- Supports `?machine=` and `?studio=` deep-links with removable filter chips; local timestamps everywhere; clickable `WHERE` links and Playtests timeline jump to Devices with a Return chip.

### Settings & Connect
- **Settings:** full in-app page with left category rail (all editable Global, Per-Machine, and Per-Place rules, plus History). Supports `#/settings/machine/<id>?highlight=<rule>` deep-links with Return chip. Never displays non-editable constants.
- **Connect:** full in-app page with connected sessions and one-click Copy setup commands per client.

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
- Existing exports: `h`, `render`, `svg`, `icon`, `navIcon`, `rojoMark`, `ago`, `onPollError`, `poll`, `STATUS`.
- Proposed Option C additions to fold in on adoption: `localTime`, `localDateTime`, `humanError`, `showToast` (5 s default; pass `ms: 10000` for Undo toasts), `notifyShell`.

### In-Studio Plugin Alignment (`src/features/rojo/plugin/src/App/Gateway/style.lua`)
- Calm Studio theme at rest; Rojo red (`theme.BrandColor`) for the in-window `Syncing` pill.
- Studio-tuned near-matches: `Amber = Color3.fromRGB(240, 178, 50)` (`#f0b232`, used only on `Move here` confirms and Rojo apply warnings) and `Offline = Color3.fromRGB(232, 110, 64)` (`#e86e40`).
- Non-participating rows dim while confirming (`FadeWhileConfirming = 0.6`).

### UI Vocabulary (User-Facing Strings)
Use these exact words in labels, headings, tooltips, and toasts:
- **machine** (never *host*, *node*, or *peer* in UI copy; use *"Serve Rojo project"* / *"machines with no projects"*)
- **Gateway** (never *Gateway node*)
- **Studio window** / **test copy**
- **Rojo project** (never *serve instance*)
- **key** / **slot** / **Uploads as `@account`** (never *credential*, *token*, or *Default*)

---

## 5. Pre-Ship UI Checklist

Before merging any dashboard change, verify in headless Chrome at `1440×900` against `bin/demo.mjs --machines 3`:

- [ ] **Zero errors:** 0 uncaught exceptions and 0 console errors across all 7 pages and creation dialogs.
- [ ] **Calm 3-second check:** Healthy items are grey; only amber (needs you / retrying) and red (broken) draw the eye; nothing blinks or pulses.
- [ ] **Zero layout shock:** Selecting on Devices Map preserves exact zoom; stopping/starting a project preserves alphabetical order; deciding an upload cannot double-click the next request.
- [ ] **Round-trip navigation:** Every cross-tab jump offers a Return chip (`Alt+←`); `Esc` closes menus, Jump bar, and panels predictably.
- [ ] **Human names & local time:** No raw studio IDs, raw filenames, `"Default"` accounts, or UTC strings in primary text; technical details stay in `Technical ▸`.
- [ ] **Honest confirms:** Stopping active sync, yanking an agent's sync, declining all uploads, turning ON auto-grant (off needs none), removing a key, and closing a non-gateway/unsaved Studio window (`409 needsConfirm`, naming window/machine/PID) each show an inline confirm.
- [ ] **Start Page & play sessions:** `owner === 'startPage'` / `noPlaceOpen` disable Save/Publish/Restart and keep Close enabled; `playSessions[]` fold onto the parent copy row (`+N players`).
- [ ] **3.0.92 contracts:** `rojo[].syncDown` colours both project and `syncDown.studioId` window (amber retrying / red down) with local `since` + `tries`; Keys shows 9 slots + Generic + auto-grant switch; empty upload slots with no scoped Generic show `"No key · uploads refused"`; Uploads shows `signer`/`creator`/`grant`/`warning` and History `uploadedAs`/`grant`.
- [ ] **Secret & brand hygiene:** No secret values in DOM; `app-icon.svg` is untouched.
- [ ] **Keyboard & focus:** All interactive controls are reachable by Tab with a `2px --accent` focus ring, and `Ctrl+K` Jump bar works from any tab.
