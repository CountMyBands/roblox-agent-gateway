# RAG dashboard: screen inventory and redesign brief

Source of truth for A and B: the **current main working tree** (`public/index.html` 2,131 lines, `public/settings.js`, `public/assets.js`, `public/assets.css`, `electron/main.cjs`, `electron/permissions.html`, `electron/mac-access.cjs`, `electron/updater.cjs`, `scripts/tray.ps1`), read 2026-12-03. Server defaults come from `lib/**` (`DEFAULT_*` objects). C covers `ui-ux-gemini` (824800c) and `ui-ux-opus` (PR #1). D covers `ui-research-comparables:docs/COMPARABLE-PRODUCTS.md`. E is the proposed screen list.

Conventions: **[API]** is a fetch route. "Toast" is the pill at the bottom centre: 2.6 s, red border on errors. "confirm()" is a native browser confirm box.

---

## A. Every surface in the current main dashboard (parity checklist)

### A0. Global shell

**Window (Electron, `electron/main.cjs`)**
- Size 1240x820, minimum 940x620, title "Roblox Agent Gateway", background `#18191e`, menu bar auto-hidden.
- Closing the window **destroys** it, so nothing polls while it is closed. The tray reopens it.
- If a page fails to load, it retries after 1 s on the hub or 5 s on a device. A device first re-picks the hub's address.
- External `http(s)` links open in the browser. Navigating away from the app's origin is blocked.
- macOS only: an app menu (app/edit/view/window), needed for copy and paste.
- `document.title`:
  - "RAG - Roblox Agent Gateway" normally.
  - "⚠ RAG - Roblox Agent Gateway (offline)" when `/api/status` fails.
- Favicon: `/app-icon.svg`. Bundled font: Lexend (woff2, OFL). Dark theme only (`color-scheme: dark`).

**Sidebar (248 px)**
- Brand: icon, "RAG", and "Roblox Agent Gateway" under it.
- Nav items. Each is a `div`, not a button or link. Each has a glyph, a label, an optional count pill, and a `title` naming its key:

| Item | Key | Count pill |
|---|---|---|
| Studios | 1 | Number of open Studios, hidden until loaded |
| Projects | 2 | `running/total` Rojo projects |
| Tools | 3 | none |
| Assets | 4 | Pending upload requests; orange (hot) when > 0 |
| History | 5 | "N running" while tool calls run |
| Logs | 6 | Always hot (orange). Error lines since the last Clear |

- Footer row:
  - Left: **Settings** gear icon (`,`).
  - Right: **Updates** round button (`U`). It carries a pip: amber when something needs attention, red on a failed check. Its title is "<version> · <status> (U)".
  - Right: **Connect an agent** round robot button (`M`).
  - None of the three has a text label.

**Alert stack** (`#alerts`, top of the content column, on every page)
- **Gateway unreachable.** Red. Shown when `/api/status` fails.
- **Sign in needed.** One per signed-out machine; listed first; `role=alert`; red "!" icon.
  - Title: "Sign in needed: Studio on <machine> is signed out".
  - Body: `<fix>` or "Open Roblox Studio on <label> and sign in.", then " Signed out since <h:mm>.", then " Until then, agents cannot open test copies or places there."
  - No button.
- **Device down.** Red. "**<name>** (<label>) is down: <lastError | no error recorded>". Has a **Restart** button.
  - [API] `POST /api/backends/:name/restart`
  - Toast "Restarting <name>…"
- **Device connecting.** Amber. "**<name>** (<label>) is connecting…".
- Turned-off machines never alert.
- Pending uploads do **not** alert. They only show as the sidebar count.

**Keyboard**
- `1`–`6` switch pages.
- `,` opens or closes Settings. `Esc` closes Settings, the open dialog, the asset detail window, the account menu, and the Updates popover.
- `/` focuses the current page's search box.
- `U` toggles Updates. `M` opens Connect an agent.
- Keys are ignored while typing in a field, while a dialog or modal is open, or with a modifier held.
- There is no visible list of shortcuts.

**Persistence (localStorage)**
- `rag.view`: `{view, device}`, the last page opened. Settings reopens on the page underneath it.
- `rag.mcpAgent`: the last client tab chosen in Connect an agent.

**Other global behaviour**
- Dialogs close when a click both starts and ends on the backdrop.
- Every `api()` call times out after 40 s. Any non-2xx response becomes a toast showing `data.error`.

### A1. Studios page (default landing page, key 1)

- **Header:** "Studios", then three actions:
  - **Restart all.** confirm(): "Restart every device's MCP? Calls in progress on them are cut off."
    - [API] `POST /api/backends/restart-all`
    - Toasts "Restarting all devices…" then "All devices restarted".
  - **Add device.** Opens A8.1.
  - **Refresh.** White (the primary style). Title "Updated <time>".
    - [API] `GET /api/studios`
    - Toast "Studios refreshed".
- **Stat strip** (4 cells):

| Cell | Value | Sub-line | Hot (red) when |
|---|---|---|---|
| Devices | `up/enabled` | "all connected" (green) or "N not connected" | any enabled device is not connected |
| Studios open | count | "on N device(s)" | never |
| Rojo projects | running | "of N running" | never |
| Asset requests | pending count | "waiting" | anything is pending |

- **One group per backend** (device), in config order, all expanded:
  - **Head:**
    - State dot: connected/running green, connecting amber, down/error red, disabled hollow.
    - Name and label (the label only when it differs from the name).
    - A "This device" tag when the window is running on that machine.
    - Actions: **Restart** (`POST /api/backends/:name/restart`), **Logs** (opens the Logs page filtered to this machine, scrolled to the bottom), **Settings** (opens Settings › Devices › this device, and flashes it).
  - **Four device tiles:**
    - **Status:**
      - Connected. The sub-line is "Relay blocked in N Studio(s)" (amber) when any Studio's relay is inline, else "N recent error(s)" (red) when the activity window holds failures, else blank.
      - Connecting (amber).
      - Disconnected / "Turned off in Settings".
      - Unreachable, with the first line of `lastError` (≤120 chars), when the error matches the UNREACHABLE regex.
      - Disconnected, with `lastError` or "Its MCP is not running".
    - **Uptime:** `fmtUptime`, as `Ns` / `Nm Ns` / `Nh Nm` / `Nd Nh`, or "–".
    - **App version:**
      - On this hub: the hub version and "this hub".
      - On a device: "vX.Y.Z", with "update to vR" in amber when it is behind the release.
      - "Not installed".
    - **Connection:** "Local / this PC", or a route name (SSH, Tailscale, LAN, a manual route) with "MCP over SSH", or "SSH" with "app <state>" / "no app".
  - **Problem lines:** red rows for each `/api/studios` `problems[]` entry that starts with the machine's name.
  - **Empty state:** "No Studios", when connected with none open and no problems.
  - **Studio rows:**
    - Title: the Studio name with its "(placeId: N)" suffix removed.
    - A "Rojo: <project>" tag per project whose `servePlaceIds` includes this place. Hub machine only. Tooltip: "<label> on port <port> (<state>) lists this place in servePlaceIds".
    - Facts, the first that applies:
      - "by <creatorName | user/group id>" and "Place <placeId>". Tooltip: creator type and id, universe id.
      - "Unpublished place" or "Place unavailable", with the reason in the tooltip.
      - "Reading the place…".
    - Unresponsive line (amber): "Not responding since <time> · re-check <time> · place is last known". Tooltip: `lastError`.
    - Relay note, when `relay.mode === "inline"`: "Relay blocked: copies use a slower fallback. <fix>". Tooltip: the reason. A **Re-check** button:
      - [API] `POST /api/studios/:target_studio_id/relay-check`
      - Toast "<name> reaches the relay now" or "… still cannot reach the relay"
    - Studio ID, shortened when over 24 chars ("win:abcdefgh…123456"); the full ID on hover.
    - **Copy ID** puts the ID on the clipboard. Toast "Copied <id>".
  - Test copies are **not distinguished** from the user's own Studios, even though `/api/studios` returns `testCopy: true`, `agentPlay`, `autoPick` and their notes. None of these are shown.
- **Page empty state:** "No devices".
- **Polling:** `/api/studios` every 20 s. When any Studio is still "Reading the place…", it re-polls after 2 s.

### A2. Projects page (Rojo, key 2)

- **Header:** "Projects", plus a tag "on <hub>" (tooltip "Rojo projects run on the hub PC"). Actions:
  - **Install Studio plugin.**
    - [API] `POST /api/rojo/plugin/install`
    - Toast "Plugin installed. Restart open Studios to load it."
  - **Add project** (white). Opens A8.2.
- **Stat strip** (3 cells):
  - **Running:** count; "N failing" (red) or "of N projects".
  - **Folders:** distinct folders.
  - **Rojo:** server version, or "not running".
- **One group per folder:**
  - Dot: running if any project in it is live.
  - Folder name, and its path shortened under home (`~`); the full path on hover.
  - **Start all** when there are 2+ projects and not all are live. **Stop all** when 2+ and any are live. Both run `POST …/start|stop` for each project in parallel.
- **Project rows:**
  - Dot with the state as a tooltip: Running, Starting, Stopped, Error.
  - Name, then `localhost:<port>` · project file name (full path on hover).
  - The detail line when not running; red when in error.
  - Actions: **Logs** (A8.3).
    - While live: **Restart** and **Stop**.
    - While stopped: **Start**, and **Remove** (red). Remove asks: "Remove <name> from RAG? Its files are not touched; only the gateway forgets it."
  - [API] `POST /api/rojo/projects/:id/{start|stop|restart}`, `DELETE /api/rojo/projects/:id`
  - Toasts: "Starting/Stopping/Restarting <name>", "Removed <name>".
- **Empty states:** "Loading…", "No projects".
- **Polling:** `GET /api/rojo/projects` every 3 s, on every page, because Studios uses it for the Rojo tags.

### A3. Tools page (key 3)

- **Header:** "Tools", a search box "Filter tools…", and **Enable all everywhere**.
  - The button has **no confirm**.
  - [API] `POST /api/tools/enabled {disabled: []}`
  - Toast "All tools enabled on all devices".
- **One group per machine**, plus "Gateway / built-in tools" first:
  - Dot and name.
  - Label: "built-in tools" for the gateway, otherwise the machine label.
  - A tag "N of M enabled": green when all are on, amber when some are, grey when none are.
  - **Enable all** (disabled when all are on).
  - **Disable all.** confirm(): "Disable every tool on <machine | the gateway>? Agents' calls to them are refused until you enable them again."
- **Grid of tool cells:**
  - Each cell shows the raw `snake_case` name in monospace, greyed when off, and a switch. Tooltip "<tool> on <machine>".
  - A toggle sends the **whole disabled list** (`["machine:tool", …]`).
  - Toast "<tool> enabled|disabled on <machine>".
  - No categories, no descriptions, and no "off only" filter.
- **Empty states:** "No devices", "No tools" (per group), "No matching tools".
- **Polling:** `GET /api/tools` every 15 s.
- The routing rule (a tool turned off on one machine is still served by the others) is not stated anywhere.

### A4. Assets page (key 4; `assets.js`)

**Header**
- "Assets".
- **Sort** select: Newest first, By type, By game. Sorting by type or game groups the list under per-group heads with counts.
- **Account switch** chip: avatar, "Uploading as" over the account label ("No account" when none). Tooltip "The account that signs uploads". It opens the account menu:
  - Title "Upload as".
  - One row per account: avatar, label, "@name" or "User <id>" or "No user ID", and a tick on the active one.
  - "Manage accounts", which opens Settings › Accounts.
  - [API] `POST /api/assets/accounts/:id/activate`. Toast "Now uploading as <label>".

**Tabs**
- **Requests** (count; hot when > 0) and **History** (count).
- Hidden fallback tabs, Accounts and Settings, appear only if Settings fails to load.

**Lockbar.** A red bar, "Uploads are locked", while `uploadsLocked` is on.

**Request rows** (Requests and History)
- Thumbnail: one image, a 2x2 grid for a batch, or a glyph for the kind (Image, Audio, Video, Gamepass, Developer Product, Badge, Edit, file).
- Title: the names in the batch, comma-joined; or the legacy title with its prefix dropped; or "Request #id".
- Meta: "<Type> · <Game | Unknown game> · <Nm ago>" (the full date on hover).
- **Status tag:**

| Request state | Tag |
|---|---|
| pending | Blocked (red) · Can't upload yet (amber) · Screening (spinner) · Clear / Worth a look / Flagged (from the verdict) · Not screened · Waiting |
| approved, running | Uploading (spinner) |
| completed | Uploaded · Partly uploaded · Failed |
| failed | Failed |
| denied | Declined |
| expired | Expired |
| cancelled | Cancelled |

- **Pending actions:**
  - **Approve** (white). Only when the screening is clear or absent and nothing holds it.
    - Otherwise **Review**, which opens the detail window ("Look at the screening first").
    - Or a disabled Approve, with the reason as a tooltip: "Uploads are locked", "Screening…", or the blocked reason.
  - **Decline** (red).
- [API] `POST /api/assets/requests/:id/approve`
  - Toasts "Approved - uploading as <account>…" then "Done." or "Failed: <error>".
- [API] `POST /api/assets/requests/:id/deny`
  - Toast "Declined. Nothing was sent to Roblox."
  - **No reason is asked for, and there is no confirm.**
- **Empty states:** "No requests" (Requests) and "No decisions yet" (History).

**Request detail window** (`#assets-detail`; opened by clicking a row or pressing Enter/Space on it; closed by Esc, the backdrop, or ×)
- **Header:**
  - Title.
  - Meta: Type · Game · when · "requested by <model>".
  - Status tag, and a close button.
- **Status band** (coloured, with reasons):
  - Waiting for you.
  - Screening.
  - Can't be approved.
  - Uploads are locked.
  - Uploading.
  - Uploaded (N items).
  - Partly uploaded ("N of M uploaded · N left out by the screening · N failed · N not inserted into the place").
  - Upload failed. When the error is LOCKED: "Uploads were locked, so nothing was sent to Roblox."
  - Declined by the screening.
  - Declined ("Nothing was sent to Roblox.").
  - Expired.
  - Cancelled by the agent (<model>): "<reason>". "Withdrawn before approval. Nothing was sent to Roblox."
- **Preview column:** an image gallery (one, many, captions), video players, audio players.
- **Facts:**
  - Account: the active one, flagged in amber "requested as <x>" when it differs.
  - Creator, Game, Place (or Studio), Cost.
  - A shared Description, when every item has the same one.
- **Screening section:**
  - Verdict tag, and the model · effort. The tooltip says when the fallback model was used and how many images it saw.
  - "Only images were screened." when the screening could not cover the other media.
  - Summary.
  - Concerns list: severity, area, image, detail.
  - Or "Skipped", with a one-line reason (see B).
- **Items table**, by `batchKind`:
  - **media:** item, asset path, file · dimensions · duration · size, description.
  - **monetization:** Item, Price, "you get N". "Name already taken in this universe" is red.
  - **badges:** Badge.
  - **badge-edits:** Badge (id), Name before/after, Description before/after.
  - **monetization-edits:** Gamepass or Product (id, "New icon"), Name, Price, Sale, Description diffs, plus a duplicate-name warning.
  - **Status column**, once there are results: Uploaded or Updated plus the asset reference, "Icon failed: …", "Not inserted: …", "Left out" (the screening's reason), "Failed: …", or "Declined" (the per-image screening reason).
- **Footer** (pending only): **Approve** (white, gated as on the row) and **Decline**.
- **Polling:** `GET /api/assets/state` every 1.5 s while Assets is visible, and at most every 15 s behind other pages. It refreshes at once when the status poll sees the pending count change.

### A5. History page (key 5; agent tool calls)

- **Toolbar:**
  - A device select: "All devices", or "<label> (<name>)".
  - Search "Search tool, reason, place…". It matches the tool, the action, the intent, the place, the device and the Studio ID.
  - **Include reads** checkbox, off by default.
  - **Errors only** checkbox.
- **Day headers:** Today, Yesterday, or "Weekday, Mon D".
- **Row:**
  - Time, as HH:MM:SS (24 h).
  - Action, in words: the special wordings in B, otherwise the tool name in sentence case. The raw tool name sits beside it in monospace.
  - Intent. Without one, the row says "Read only" or "No reason given" in italics.
  - Where: device, place ("<name> · place N" or "(unpublished)"), Studio ID.
  - Right: Running (amber), Failed (red) or Done (green), plus the duration.
  - Left border coloured by state. Read rows are dimmed (0.72).
- **Click to expand.** The details show:
  - Arguments as JSON. Multi-line string arguments, such as Luau source, get their own blocks.
  - The error or the result preview.
  - Timing: started, finished, duration (or "Still running").
- **Empty states:** "No calls", "No matching calls".
- **Data:**
  - [API] `GET /api/history?limit=1000&epoch=&finished=`. After the first full load it fetches deltas.
  - It keeps 1,000 rows in memory and renders 400.
  - It polls every 3 s.

### A6. Logs page (key 6)

- **Header:** "Logs", and **Clear** ("Hide what is listed now"). Clear only hides lines on the client, for this session, and also resets the sidebar error count.
- **Sticky toolbar:**
  - A segmented machine filter: "All devices", then each backend.
  - Search "Search logs…".
  - **Errors only**.
- **Monospace log:**
  - Time, then a type tag padded to 7 characters: `tool` (blue), `err` (red, a tool with `ok:false`), `stderr` (amber), `backend`.
  - Then the message, `[backend]`, the Studio ID, the duration in ms, and "- <error>".
  - Error rows have a red tint. The view follows new lines when already at the bottom.
- **Empty states:** "No errors", "No matching lines", "No activity".
- **Data:**
  - [API] `GET /api/activity?limit=300&epoch=&after=` (deltas).
  - It keeps 300 lines and polls every 4 s.
- **Error rule:** a line counts as an error when `ok === false`, or when it is a backend message starting with "down".

### A7. Settings window (key `,` or the gear; a modal "window" over the current page, 1060x880 max; `settings.js`)

The left nav is Devices, Accounts, Assets and Rojo. The window syncs on every 3 s status poll, but never overwrites a focused field or unsaved text.

#### A7.1 Devices: list view

- **Head:** "Devices", with an **Add device** link (opens A8.1).
- **Group "How devices connect":**
  - **LAN** switch.
    - Tooltip: "Devices on this network connect straight to this PC".
    - Turning it on asks, via confirm(): "Open the device port on this PC's LAN address? Windows may ask to allow it through the firewall."
    - The sub-line is `<lan ip>:<port>`, "Starting…" or "Off".
    - [API] `POST /api/devices/settings {allowLan}`
    - Toasts "LAN connections allowed" and "LAN connections off".
    - Server default: `allowLan: true`, device port 4760.
  - **Tailscale.** Read-only.
    - Tooltip: "Devices connect through your tailnet from anywhere".
    - Sub-line: `<host>:<port>`, or "Not set up on this PC".
    - Tag: On, Checking, Not available, or Off.
- **Group "Devices":** one row per backend.
  - Dot, name, label.
  - "<State> · N Studios · app X".
  - A chevron. Clicking the row opens the detail view.
- **Empty states:** "Loading…", "No devices."

#### A7.2 Devices: one device (reached from the list, or from Studios › Settings)

- "‹ All devices" goes back.
- **Head:** dot, name, label, state word. **Open** jumps to that machine's box on Studios. **Logs** opens A8.5 and is shown only when the machine has a device app.
- A red error box with `lastError`: the backend error when it is down, or the app's error when the app is not connected.

**Group "Connection"** (manual save)

| Field | Control | Default / placeholder | Help |
|---|---|---|---|
| Label | text | placeholder = name | none |
| Name | text | — | Validated `^[A-Za-z0-9-]+$`: "Device name must use only letters, numbers, or hyphens." |
| Command | text, mono | — | "Command is required." |
| Arguments | textarea, one per line, 2–10 rows | "One per line" | none |
| Environment | Shows `KEY=•••` per key; **Edit** reveals a textarea | "KEY=VALUE, one per line" | Invalid lines: "Invalid environment line '<x>'. Use KEY=VALUE." |

- **Save & restart.** Disabled until something changes.
  - [API] `PUT /api/backends/:name {name,label,command,args,env,enabled}`
  - Toast "Saved: <name> is restarting" or "Renamed <a> to <b>".
- **Discard.** Shown only while there are changes.

**Group "Playtests"**
- **Playtests happening at once.**
  - A number field, min 1, placeholder "No limit". It saves on change or Enter, with no restart.
  - [API] `POST /api/backends/:name/test-copies {max|null}`
  - Toasts "At most N test copies on <name>" and "No test copy limit on <name>".

**Group "Status"**
- **Machine enabled.** A switch.
  - [API] `POST /api/backends/:name/enabled`
  - Toast "<name> enabled|disabled".
- **Client.** A switch, plus a line such as "via Tailscale · Connected · app 2.0.3 (updating to …) · N routes". Hidden when there is no device app.
  - [API] `POST /api/devices/:name/{enable|disable}`
  - Toast "<name> client turned on|off".
- **System.** Read-only: OS · arch · N cores · N GB RAM · up … · runtime. Otherwise "Last seen <date>", "No system info", or "Not installed · npm run install:device -- <name>".

**Group "Routes"** (device app only)
- Each route: its label and detail, plus a tag (In use, Available, or Off).
- Manual routes have **Remove**.
  - [API] `DELETE /api/devices/:name/routes?url=`
  - Toast "Route removed".
- Empty state: "No routes".
- **Add route** opens A8.4.

**Group "Danger zone"**
- **Unpair.** Paired remote devices only. confirm(): "Unpair <name>? Its app is refused until it is installed again."
  - [API] `POST /api/devices/:name/unpair`
- **Delete.** confirm(): "Delete <name>? Its MCP stops and it leaves the gateway."
  - [API] `DELETE /api/backends/:name`
  - Toast "<name> deleted".

Not exposed anywhere in the UI, though they are per-machine config: `autoPick`, `openPlace: false`, `relayForward`, `agentPlay` (derived from whether `start_stop_play` is on for that machine), `os`, and `hub` / `playtestMachine`.

#### A7.3 Accounts (rendered by `assets.js`)

- **Add account** (white).
  - [API] `POST /api/assets/accounts {label:"New account"}`
  - The new account opens expanded.
- **Account card head:**
  - Avatar, label, then "@name · userId" or "No user ID".
  - Tags: Active (green), Key or "No key" (amber), Cookie (red when the cookie is invalid).
  - **Use**, which activates the account. **Edit / Close**, which expands it. Clicking the head also toggles it.
- **Expanded form:**
  - **Label.**
  - **Roblox user ID.** Tooltip: "Who these credentials belong to. Filled in from a valid cookie. A user-owned place can only be uploaded to by this same user; group places work for any account with rights in the group."
  - **Open Cloud keys.** Tooltip: "One key can cover everything, or give each kind of asset its own." **Add key** creates one. Each key row has:
    - A label.
    - A password field: "Saved · N characters" or "Paste the key".
    - An eye button that reveals it.
      - [API] `GET /api/assets/accounts/:id/keys/:keyId/reveal`
    - **Remove**. Toast "Key removed".
    - A "uses" checkbox per kind: Images, Audio, Video, Models, Animations, Gamepasses, Developer products, Badges, Place downloads.
    - "Used for everything" shows when none is ticked. Tooltip: "A key with nothing ticked is used for everything".
  - **.ROBLOSECURITY cookie.**
    - Tooltip: "Only badge icons need it. Paste without quotes; it grants full account access."
    - A password field: "Saved · N characters" or "Not set".
    - An eye button that reveals it.
      - [API] `GET /api/assets/accounts/:id/cookie/reveal`
    - The status line "Valid/Invalid · checked Nm ago".
    - **Check**.
      - [API] `POST /api/assets/accounts/:id/verify`
      - Toasts "Cookie is live: <display> (@name)" and "That cookie no longer authenticates".
  - **Delete.** confirm(): "Delete this account from the gateway? Its keys and cookie are forgotten. Nothing on Roblox changes."
    - [API] `DELETE /api/assets/accounts/:id`
  - **Save.**
    - [API] `POST /api/assets/accounts`, once per key, then once for the account.
    - Toasts "Saved - cookie belongs to @name" and "Account saved".
- **Empty state:** "No accounts". "Loading…" while loading.

#### A7.4 Assets (upload settings; manual Save; `POST /api/assets/config`)

Banners at the top:
- "Locked by the --lock-uploads launch flag" (red). The Lock switch is disabled while this shows.
- "Screening is on, but <command> is not on PATH" (amber).

| Group | Field | Control | Server default | Help text (tooltip) |
|---|---|---|---|---|
| Uploads | Lock uploads | switch | off | "Requests still arrive and are screened, but approving one sends nothing to Roblox" |
| Uploads | Bleed transparent edges | switch | on | "Runs every PNG through chipng's alpha bleeding so edges do not turn dark when Roblox scales it" |
| Screening | Enabled | switch | on | "Codex judges every image against the Roblox Community Standards" |
| Screening (only while on) | Model | text | `gpt-5.6-luna` (fallback `gpt-reserve`, not editable here) | "<fallback> judges when this one is out of usage" |
| Screening (only while on) | Reasoning effort | select (minimal, low, medium, high, xhigh, max) | `max` | none |
| Screening (only while on) | Time limit | number, 30–1800 s | **600 s on the server; the UI falls back to 240 s if the value is missing** | none |
| Screening (only while on) | Auto-approve when clear | switch | on | none |
| Screening (only while on) | Auto-deny violations | switch | on | "Leaves out each flagged image; the rest go on by their own verdict" |
| Screening | Auto-approve without images | switch | on | "Audio, video, models, and items with no icons" |
| Screening | Auto-approve with nothing to see or play | switch | on | "When the one above is off: audio and video still wait for you" |
| Waiting | Approval wait | number, 10–600 s | 110 s | "How long a tool call blocks before the agent polls instead" |
| Waiting | Request lifetime | number, 1–168 h | 24 h | none |
| Alerts | Notification sound | switch | on | none |
| Alerts | Bring window to front | switch | off | none |

- **Save:** toast "Upload settings saved".
- The server clamps the wait to 10–600 s and the lifetime to 1–168 h.
- Hidden server settings: the screening `command` (`codex`), `fallbackModel`, and `maxHistory` (200).

#### A7.5 Rojo

- One row, **Studio plugin**, with an **Install** button.
  - [API] `POST /api/rojo/plugin/install`
  - Toast as on the Projects page.
- Nothing else is configurable. The hidden server defaults are manager port 34871, project ports from 34900, a 60 s start timeout, and logs capped at 500 lines or 1 MB.

### A8. Dialogs, popovers, menus

**A8.1 Add device** (from Studios › Add device, or Settings › Devices › Add device). Two steps.

*Step 1: "Add device"*
- **Kind**, a segmented control:
  - Mac (SSH): remote command `/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP`.
  - Windows PC (SSH): remote command `cd /d %LOCALAPPDATA%\Roblox && mcp.bat`.
  - Custom.
- **Fields:**
  - **Name**: placeholder "laptop". Tooltip: "Letters, numbers and hyphens; the prefix on its target Studio IDs".
  - **Label**: placeholder "Gaming laptop".
  - SSH only: **SSH address** ("user@host"; tooltip "user@host: a Tailscale name, hostname or IP").
  - SSH only: **SSH key**. Placeholder `C:\Users\you\.ssh\id_ed25519`. Prefilled from the newest SSH device.
  - **Advanced** (a disclosure; always open for Custom):
    - **Command**: prefilled with `C:\Program Files\OpenSSH\OpenSSH-Win64\ssh.exe`.
    - **Arguments**: auto-written from the SSH fields until hand-edited.
    - **Environment**.
- **Errors:** "SSH address is required.", "SSH key is required.", "Command is required.", and the name rule.
- **Add device.**
  - [API] `POST /api/backends {name,label,command,args,env,enabled:true}`
  - Toast "Added <name>".
  - Custom: the dialog closes and Studios scrolls to and flashes the new device.

*Step 2 (SSH): "Connect the app on <name>"*
- Install command `npm run install:device -- <name>`, with Copy. The tooltip says it runs in the hub repo.
- Hint: "Or put device.json in the app's data folder on that machine."
- **Download pairing file**: [API] `POST /api/devices/:name/pair`, then downloads `device.json`. Toast "Pairing file for <name> saved".
- **Done**: closes the dialog and jumps to the device.

**A8.2 Add project** (Projects › Add project)
- **Project file** path. Placeholder `C:\Users\you\Documents\GitHub\Game\default.project.json`. Surrounding quotes are stripped.
- **Start it now**, checked by default.
- [API] `POST /api/rojo/projects {projectPath,start}`
- Toasts "Added <name> on port <port>" and "<name> was already added".

**A8.3 Project log** (wide; from a project row's Logs)
- Title "<name> log", and the log path in monospace.
- **Copy**: toast "Log copied".
- **Clear** (red). confirm(): "Clear the saved log for <name>?"
  - [API] `DELETE /api/rojo/projects/:id/logs`
- **Close**.
- Body: the last lines, or "No log entries".
- [API] `GET /api/rojo/projects/:id/logs`, re-polled every 3 s while the dialog is open. It follows new lines when at the bottom.

**A8.4 Add route** (Settings › device › Routes › Add route)
- Title "Add route to <name>".
- **URL**, placeholder `ws://host:4760/devices`.
- [API] `POST /api/devices/:name/routes {url}`
- Toast "Route added to <name>".

**A8.5 Client log** (wide; Settings › device › Logs)
- Title "<name> client log", and its path.
- **Copy** and **Close**.
- [API] `GET /api/devices/:name/logs`, polled every 3 s.

**A8.6 Connect an agent** (robot button or `M`)
- **Header:** robot icon, "Connect an agent", and a status line: "N/M devices connected · N Studios open", or "Gateway unreachable".
- **Endpoint:**
  - `status.endpoint`, falling back to `http://127.0.0.1:4747/mcp`.
  - On a device window: `<hubUrl>/mcp`, with a token.
  - A Copy button. Toast "Endpoint copied".
- **Agent tabs**, each with a snippet, Copy (toast "Setup copied"), and a "where" hint:
  - **Claude Code:** `claude mcp add --transport http --scope user studio_gateway <url>`, plus `--header "Authorization: Bearer <device token>"` on a device. Hint: "Run in a terminal, then restart Claude Code."
  - **Codex:** a `[mcp_servers.studio_gateway]` TOML block (and `bearer_token_env_var = "RAG_DEVICE_TOKEN"` on a device). Hint: "Add to ~/.codex/config.toml, then restart Codex."
  - **Cursor:** `mcpServers` JSON. Hint: "Add to ~/.cursor/mcp.json."
  - **VS Code:** `servers` JSON with `type: http`. Hint: "Add to .vscode/mcp.json in your workspace."
  - **Other:** generic JSON. Hint: "Any MCP client that takes a Streamable HTTP URL (e.g. a project's .mcp.json)."
  - On a device, every hint adds: "Use this device's token from its device.json."
- **Done.**
- There are no install links, and nothing confirms that a client connected.

**A8.7 Updates popover** (round download button or `U`; anchored above the footer; closes on an outside click or Esc)
- **Head:** "Updates", with **Check now** ("Checking…" while it runs).
  - [API] `POST /api/updates/check`
  - Toasts "Latest release: vX", "No release yet", and "Could not reach GitHub: <err>".
- **This hub** row:
  - The version: "vX" when built from the release commit, otherwise "<version> · <sha7>" or "<version> · source".
  - A tag: Up to date, Uncommitted (amber), Differs (amber), or Source.
  - Tooltip "Built from <sha>" or "Packed builds come from npm run update".
- **Latest release** row: "vX" or "none", with "checked <h:mm>".
- The error line, if any.
- **Devices** section, one row per non-local device:
  - "app X".
  - Either **Update now** (when behind, connected, and the device can update) or a tag: Up to date, Update available, Offline, "Offline, behind", No app, or Not installed.
  - [API] `POST /api/devices/:name/update`
  - Toasts "<name> is updating" and "<name> cannot update itself".
- **Status word** behind the button pip: Update check failed (red), N devices behind (amber), Uncommitted changes (amber), Up to date (green), Updates off, Latest release vX, No release yet.

**A8.8 Account menu.** See A4.

**A8.9 Native confirm() dialogs** (the full list)
- Restart all.
- Disable all tools on a machine.
- Remove project.
- Clear project log.
- Unpair. There are two wordings: the index.html one, which mentions "npm run install:device", is dead code; settings.js has the live one.
- Delete device.
- Allow LAN.
- Delete account.

### A9. Toasts

The confirmations are listed inline above. A generic error toast shows the server's `error` text.

Copy failures say "Copy failed" or "Copy failed; select the text manually".

### A10. Tray, notifications, badges, OS windows (Electron)

**Tray icon** (polled every 5 s)
- Endpoint: `GET /api/tray`, falling back to `/api/status` on older hubs.
- States:
  - **good**: every enabled machine is connected.
  - **warning**: some are connected, or any is connecting.
  - **critical**: none are connected, or a device cannot reach the hub.
  - **off**: no machines are enabled, or the gateway is starting.
- The badged variant shows the badge mark in the corner.
- **Tooltip** (≤127 chars): "Roblox Agent Gateway - <badge text> - win: connected, mac: down…". Other forms: "starting…", "cannot reach the hub at <origin>", "quitting/restarting, finishing calls in progress...".
- Single-click and double-click open the window.

**Tray menu, hub**
- One line per signed-out machine: "Sign in needed: Studio on <machine> is signed out". Clicking opens the window.
- A disabled line: "N asset request(s) waiting for you" or "No asset requests waiting for you".
- Then, after a separator:
  - **Open Roblox Agent Gateway**.
  - **Restart Gateway**. While the doorway is active it reads "(agents wait)"; agents' requests are held for up to 120 s.
  - **Restart All Backends** (`POST /api/backends/restart-all`).
- Then, after a separator: **Launch at Login**, a checkbox. In dev runs it is disabled and reads "(packaged app only)". It launches with `--hidden`.
- Then **Quit**.

**Tray menu, device**
- The sign-in lines.
- The waiting-requests line.
- A disabled connection line:
  - "<device>: connected to the hub via Tailscale/LAN"
  - "… refused by the hub (<reason>)"
  - "connecting to the hub…"
  - "not connected to the hub"
- Then, after a separator:
  - **Open Roblox Agent Gateway**.
  - **Permissions…** (Mac only). It reads "(needs you)" until both permissions are granted.
  - **Reload**.
  - **Check for Updates (this is <version>)**.
- Then **Quit**.

**OS notifications**
- **"Approval needed"**: the request title and project or target. Critical urgency; silent when Notification sound is off. Clicking opens the window. Bring to front shows the window; otherwise the taskbar flashes until it is focused.
- **"Sign in needed"**: "Studio on <machine> (<label>) is signed out. <fix | Open Roblox Studio there and sign in.>". Shown once per sign-out; flashes the taskbar.
- **Device only:** "N asset requests waiting" / "Review it in Roblox Agent Gateway", whenever the count rises.
- **Device only:** "Roblox Agent Gateway is updating" / "Installing <version>; it restarts by itself."

**App badge**
- Windows taskbar overlay, macOS dock badge.
- Priority: (1) sign-in needed, shown as "!"; (2) uploads waiting, shown as a count. Only requests that need you count (`needsYou`); screening, running and finished requests show nothing.

**Mac Permissions window** (`permissions.html`, 620x660, fixed size)
- Shown at every start until both permissions are granted, when a screenshot fails for lack of permission, and when the hub asks.
- Title "Allow Roblox Agent Gateway". Intro: agents take screenshots through this app only.
- Two cards, each with an On/Off pill and "Open Settings" / "Turn On…":
  - **Screen & System Audio Recording**, with its path, and "If macOS offers Quit & Reopen, choose it".
  - **Accessibility**, "Mouse and keyboard input into Studio menus and dialogs…".
- "Both are on. You can close this window."
- A note: remove the old "RAG Screen Recorder" and "sshd-keygen-wrapper" entries.
- A signature warning: "Signature: <detail> Restart the app to fix it."
- Footer: the app version, **Restart App**, and **Close**. It polls every 2 s.

**Lifecycle**
- `--hidden`, `--restart`, `--stop` and `--quit` are sent to the running instance.
- `scripts/tray.ps1` is only a compatibility launcher. It starts Electron, `-StartHidden` maps to `--hidden`, and it throws if Electron is not installed.
- Device auto-updater: first check 1 min after start, then every 15 min.

### A11. Empty, loading and error states

| Where | States |
|---|---|
| Studios | "No devices", "No Studios", "Reading the place…" |
| Projects | "Loading…", "No projects" |
| Tools | "No devices", "No tools", "No matching tools" |
| Assets | "No requests", "No decisions yet" |
| History | "No calls", "No matching calls" |
| Logs | "No activity", "No errors", "No matching lines" |
| Settings | "Loading…", "No devices.", "No routes", "No accounts", "No keys" |
| Dialogs | "No log entries" |
| Global | "Gateway unreachable" alert and offline title |

None of these has an illustration, an explanation, or a next-step button.

### A12. API routes the dashboard uses

| Route | Used by |
|---|---|
| `GET /api/status` | 3 s poll; tray, alerts, devices, updates, settings |
| `GET /api/tray` | Tray only |
| `GET /api/studios` | 20 s poll (2 s while a place is being read) |
| `POST /api/studios/:id/relay-check` | Relay note's Re-check |
| `GET /api/tools` | 15 s poll |
| `POST /api/tools/enabled` | Every tool switch, with the full disabled list |
| `GET /api/history` | 3 s poll |
| `GET /api/activity` | 4 s poll |
| `POST /api/backends` | Add device |
| `PUT /api/backends/:name` | Save & restart |
| `DELETE /api/backends/:name` | Delete device |
| `POST /api/backends/:name/restart` | Restart a backend |
| `POST /api/backends/restart-all` | Restart all |
| `POST /api/backends/:name/enabled` | Machine enabled switch |
| `POST /api/backends/:name/test-copies` | Playtests at once |
| `GET /api/devices` | Viewer identity, at load |
| `POST /api/devices/settings` | LAN switch |
| `POST /api/devices/:name/{pair,unpair,enable,disable,update,reconnect}` | `reconnect` is only in dead code |
| `GET /api/devices/:name/logs` | Client log |
| `POST /api/devices/:name/routes` | Add route |
| `DELETE /api/devices/:name/routes?url=` | Remove route |
| `GET /api/rojo/projects` | 3 s poll |
| `POST /api/rojo/projects` | Add project |
| `DELETE /api/rojo/projects/:id` | Remove project |
| `POST /api/rojo/projects/:id/{start,stop,restart}` | Project actions |
| `GET /api/rojo/projects/:id/logs` | Project log |
| `DELETE /api/rojo/projects/:id/logs` | Clear project log |
| `POST /api/rojo/plugin/install` | Install Studio plugin |
| `POST /api/updates/check` | Check now |
| `GET /api/assets/state` | Assets poll |
| `POST /api/assets/requests/:id/approve` | Approve |
| `POST /api/assets/requests/:id/deny` | Decline |
| `GET /api/assets/accounts` | Accounts |
| `POST /api/assets/accounts` | Add/save account and keys |
| `DELETE /api/assets/accounts/:id` | Delete account |
| `POST /api/assets/accounts/:id/activate` | Switch account |
| `POST /api/assets/accounts/:id/verify` | Check cookie |
| `GET /api/assets/accounts/:id/cookie/reveal` | Reveal cookie |
| `GET /api/assets/accounts/:id/keys/:keyId/reveal` | Reveal key |
| `POST /api/assets/config` | Upload settings |

The server also exposes routes the UI never calls:
- `POST /api/backends/:name/relay-check`
- `GET /api/rojo/status`
- `GET /api/updates`
- `GET /api/updates/download/:name` (used by the device updater)
- `GET /api/assets/requests/:id/file` (used for previews)
- `POST /api/quit`

### A13. Dead or unreachable UI in main (decide whether to keep)

- `deviceActions()`: Logs, Unpair, and **Reconnect** (`POST /api/devices/:name/reconnect`). It is defined but never rendered, so Reconnect has no button.
- `unpairDevice()` in `index.html` has an older confirm wording. Unused.
- The Accounts and Settings sub-tabs in `assets.js` are a fallback for when Settings is missing. `#assets-count-accounts` does not exist.
- `DEVICE_DOT` and `showStudiosView` are unused.

---

## B. Rules hidden in the UI code (and server rules no screen shows)

### B1. Polling and timing (UI)

**Dashboard polls** (none run while the window is hidden; all catch up on `visibilitychange`)

| What | Interval |
|---|---|
| `/api/status` | 3 s |
| `/api/history` | 3 s |
| `/api/activity` | 4 s |
| `/api/rojo/projects` | 3 s |
| Open client log | 3 s |
| Open project log | 3 s |
| `/api/tools` | 15 s |
| `/api/studios` | 20 s, or 2 s while any place is still being read |

**Other timings**
- Assets state: 1.5 s while visible, ≤ 15 s otherwise, plus an immediate refresh when the pending count changes.
- Toast: 2.6 s.
- `api()` timeout: 40 s.
- Tray: 5 s poll, 2.5 s request timeout.
- Hub-origin re-pick on a device: every 2 min, only while the window is not focused.
- Permissions window: 2 s.
- Device updater: 1 min, then every 15 min.
- Load retry: 1 s on the hub, 5 s on a device.

### B2. Client-side limits and formatting

- **History:** fetches `limit=1000`, keeps 1,000, renders 400. Reads hidden by default.
- **Activity:** 300 lines.
- **Errors per machine:** counted only within those 300 lines. The Logs badge counts errors since Clear, which is per session and not persisted.
- **Truncation:**
  - A Studio ID over 24 chars shows as `machine:` + 8 chars + "…" + the last 6.
  - The device status reason is the first line of the error, capped at 120 chars.
- **Paths:** home folders show as `~` (Windows `C:\Users\x`, macOS/Linux `/Users/x` and `/home/x`). Surrounding quotes are stripped from pasted paths.
- **Device name:** `^[A-Za-z0-9-]+$`.
- **Environment:** `KEY=VALUE`, with a non-empty key.
- **Test-copy limit input:** min 1; blank means no limit.
- **Number bounds in Upload settings:** review timeout 30–1800 s, approval wait 10–600 s, lifetime 1–168 h.
- **Defaults mismatch:** the UI falls back to a 240 s review timeout and a 24 h lifetime, but the server default timeout is 600 s.
- **`versionBelow`:** compares only the first three numeric parts.
- **`UNREACHABLE` regex:** `timed? ?out|refused|unreachable|could not resolve|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH|no route to host|connection (closed|reset)`. A match turns the status into "Unreachable" instead of "Disconnected".

### B3. Colour and warning thresholds

**Dots and state words**
- connected/running: green. connecting/starting: amber. down/error: red. disabled/stopped: hollow grey.

**Stat strips**
- Devices is hot whenever up < enabled.
- Asset requests is hot when > 0.
- Projects is hot when any project is failing.

**Device Status tile**
- Amber when any Studio uses the inline relay ("Relay blocked").
- Red when any recent error exists.
- Green otherwise.
- "Turned off in Settings" is neutral.

**Tools tag**
- Green when all are on, amber when some are, grey when none are.

**Updates tone**
- Red: the check failed.
- Amber: any device is behind, or the hub has uncommitted changes.
- Green: the hub was built from the release commit.
- Neutral otherwise.
- The pip shows for red and amber, so a dirty dev checkout lights it permanently.

**Upload status mapping** (A4)
- Amber: Waiting, Can't upload yet, Worth a look (caution).
- Red: Blocked, Flagged (violation), Failed, Declined.
- Grey: Expired, Cancelled, Not screened.

**Band colours**
- A danger banner makes it red.
- Credential or warning notes make it amber.
- Otherwise it is info, or dim while screening.

**Approve gating**
- Disabled when uploads are locked, the screening is running, or the request is `blocked`.
- One-click only when the screening is absent or done with "clear". Otherwise the button is "Review".

**Screening error to sentence** (regexes)

| Match | Sentence |
|---|---|
| `usage limit\|insufficient quota\|429` | "Codex usage limit reached (resets …)[, and the reserve model timed out]." |
| `timed out` | "The screening timed out." |
| `not found on PATH\|Could not run` | "Codex is not installed or not on PATH." |
| Prompt files missing | "The screening prompt files are missing." |
| Anything else | "The screening could not run." |

**Credential problem**
- Parsed from a banner that starts with "This cannot be uploaded yet:".
- Duplicate-name notes are suppressed when a batch row already flags the duplicate.

**Tray colour**
- good / warning / critical / off, as in A10.
- Badge priority: sign-in first, then approvals.

### B4. Hard-coded names, paths and product strings in the UI

| What | Hard-coded value |
|---|---|
| SSH client | `C:\Program Files\OpenSSH\OpenSSH-Win64\ssh.exe` |
| SSH arguments | `-T -i <key> -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=15 -o ServerAliveCountMax=3 <target> <remote>` |
| Mac remote | `/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP` |
| Windows remote | `cd /d %LOCALAPPDATA%\Roblox && mcp.bat` |
| Install command | `npm run install:device -- <name>`. This assumes a source checkout, which matters when shipping to strangers. |
| MCP server name | `studio_gateway` |
| Fallback endpoint | `http://127.0.0.1:4747/mcp` |
| Token environment variable | `RAG_DEVICE_TOKEN` |
| Route placeholder | `ws://host:4760/devices` |
| Screening provider | Codex, named in UI text |
| Screening model placeholder | `gpt-5.6-luna` |
| Effort list fallback | minimal, low, medium, high, xhigh, max |
| PNG bleeding | "chipng" |
| Placeholders | "laptop", "Gaming laptop", `C:\Users\you\...`, `default.project.json` |
| Update source | GitHub, named in toasts. The server default repo is `CountMyBands/roblox-agent-gateway`. |

The main UI has no machine names hard-coded (win, agent, igloo, mac). They appear only in docs and in the Gemini/Opus playbooks.

### B5. Policy stated in UI text (keep it, and move it to the Rules page)

**Machines and Studios**
- Sign-in alert: "Until then, agents cannot open test copies or places there."
- Rojo runs on the hub only: remote machines' Studios get no Rojo tag. Also the Projects tooltip "Rojo projects run on the hub PC".
- "Relay blocked: copies use a slower fallback."
- Restart all: "Calls in progress on them are cut off."

**Tools**
- "Agents' calls to them are refused until you enable them again."

**Projects**
- Remove project: "Its files are not touched; only the gateway forgets it."

**Devices**
- Unpair: "Its app is refused until it is installed again."
- Delete: "Its MCP stops and it leaves the gateway."
- LAN: "Windows may ask to allow it through the firewall."
- Save & restart: saving a connection restarts that machine's MCP. The playtest limit does not.

**Accounts**
- "A user-owned place can only be uploaded to by this same user; group places work for any account with rights in the group."
- The cookie "grants full account access" and "Only badge icons need it".
- "A key with nothing ticked is used for everything".
- "Delete this account … Nothing on Roblox changes."

**Uploads**
- Lock uploads: "Requests still arrive and are screened, but approving one sends nothing to Roblox".
- Auto-deny "leaves out each flagged image; the rest go on by their own verdict".
- Only images are screened ("Only images were screened.").
- "When the one above is off: audio and video still wait for you".
- Approval wait: "How long a tool call blocks before the agent polls instead".
- Decline and cancel: "Nothing was sent to Roblox."

### B6. Server rules that no screen shows (for the Rules page)

**Agent instructions sent at MCP `initialize`** (`server.js` `instructions()`):
- Open Studio only via `open_place` or `open_test_copy`, and close what you opened.
- Edit only on the hub.
- Playtest only in your own test copy, on the playtest machine only (`config.playtestMachine`), never on the hub. If the playtest machine is down, wait or report the test as untested. Never playtest on an `autoPick: false` machine.
- Run independent tests in parallel.
- Queue with `wait_for_playtest` before `start_stop_play`.
- No real OS mouse or keyboard input. Drive the game only through Studio's own tools.
- Use the gateway's transfer, insert, Rojo and animation tools instead of hand-rolled `execute_luau`.
- Every upload goes through approval. Cancel requests instead of asking the user to decline them.
- Save images with `save_image`, never through PowerShell base64.
- Restart a machine only when it is down.

**Per-machine flags**
- `hub`, `playtestMachine`, `autoPick` (false keeps it out of automatic picks), `openPlace: false` ("Opening places is turned off for machine…").
- `agentPlay` is derived: Play is refused wherever `start_stop_play` is turned off on that machine. The Tools page is therefore secretly also a policy page.
- `relayForward`, `maxTestCopies`, `os`.

**Opening places** (`lib/place-launcher.js`)

| Setting | Default |
|---|---|
| Wait per call | 100 s (max 110 s) |
| Poll | 3 s |
| A window not listed in MCP after this is treated as having MCP off | 180 s |
| Identify timeout | 45 s |
| Relaunch cooldown after a launch that never connected | 10 min |
| Sign-in check | after 8 s, then every 15 s |
| `launchGapMs` between two launches on one machine | 15 s |

**Test copies** (`lib/test-copies.js`; the working tree has uncommitted changes here)

| Setting | Default |
|---|---|
| Built copies kept | 10 |
| Snapshot reuse | 60 s |
| Idle close | 10 min |
| Stray close | 2 min |
| Orphan minimum age | 4 min |
| Unresponsive close | 5 min |
| Build timeout | 5 min |
| Download timeout | 5 min |

**Playtest queue:** wait 100 s (max 110 s), poll 3 s, a waiting ticket expires after 60 s, a granted turn must start within 120 s. Play warm-up (`playWarmupSeconds`): 30 s.

**Scripted playtests**

| Setting | Default |
|---|---|
| Copies at once | 3 |
| Gap between launches | 12 s |
| Boot timeout | 120 s |
| Suite timeout | 600 s |
| Unit timeout | 120 s |
| Report folder | `~/.t3/userdata/attachments/release-checks` (personal path) |

**Studio health**

| Setting | Default |
|---|---|
| Probe timeout | 8 s |
| Call timeout | 90 s |
| Quarantine after | 2 timeouts |
| Quarantine | 15 s, doubling to 120 s |
| Restart when every Studio is stuck | at most every 10 min |

**Sign-in checks:** every 10 min; every 30 s while signed out; first check 20 s after start.

**Retention:** call history keeps 2,000 rows and rotates its file at 5 MB. Recordings are kept 7 days.

**Devices:** port 4760, heartbeat 15 s, request timeout 30 s, restart backoff 2–60 s, at most 8 tokens.

**Updates:** checked every 10 min; 2 versions kept.

**Doorway:** holds requests up to 120 s across restarts. The gateway runs on port +1 and the relay on the relay port +1.

**Assets:** batch max 50, `maxHistory` 200, the `--lock-uploads` launch flag, and the fallback model.

Shipping note: config.json's sample `playtestMachine` is `"mac"`, but the live machine is `agent`. No UI sets either value.

---

## C. The two redesign branches

### C1. Gemini (`ui-ux-gemini`, 824800c; the owner's pick)

The structure was built in 817b1ef, 66afe56 and e49398d. It was then polished in 80b632a (an "unslop" pass) and in 824800c (Quick Jump and Ctrl+K removed at the owner's request). The `docs/UI-UX-PLAYBOOK.md` audit grounds it in Tufte, Rams, Krug, Nielsen, Wroblewski, Norman, Vercel Geist, WCAG, Linear and Stripe.

**IA**

| | Main | Gemini |
|---|---|---|
| Primary nav | Studios, Projects, Tools, Assets, History, Logs | **Overview (1), Uploads (2), Projects (3), Activity (4)**, as focusable `role=button` divs |
| Secondary | 3 unlabelled footer icons | **Labelled footer rows:** Tools (5, with an "N off" meta), Connect agent, Updates (version and pip), Settings |
| Home | Studios | **Overview**. The page id is still `studios`. |
| Assets | Assets › Requests/History | **Uploads** › **Pending**/History, plus an **Upload rules** button that opens Settings › Upload rules |
| History and Logs | Two pages | **Activity** with sub-tabs **Calls** and **Raw logs**. Key 6 routes to Raw logs. |
| Settings | Devices, Accounts, Assets, Rojo | Devices, Accounts (user icon), **Upload rules**, Rojo |

**What moved and what is new**
- **Overview**
  - A quiet header: Restart all as a ghost button that turns red on hover, Refresh, Add device, and an "updated" hint.
  - **Clickable stat cards:** Rojo projects ›, Pending uploads ›. "Studios open" splits places from test copies.
  - A **Live now** strip: "N running now: <action> on <device> · … +N more", with a View activity › button.
  - **One-line device strip** replacing the four tiles: "Connected · up 1h · v2.0.24 · Local".
    - Pills on the right: **Update to vX** (opens Updates), **Relay fallback (N)**, **N recent errors ›** (opens Raw logs filtered to that machine and to errors).
  - **Collapsible test copies** per device: "N active test copies ▸ <base names>", plus "N not responding". They are detected by the file-name pattern `-YYYYMMDD-HHMMSS.rbxl`, not by the server's `testCopy` flag.
  - "Test copy" and "Local test file" tags.
- **Alerts:** a new info alert, "**N asset uploads waiting** for your approval [Review]", on every page except Uploads. The down alert is shorter: "<name> is down. <first line>".
- **Projects**
  - **All / Running / Stopped** filter and a search box.
  - Single-project folders collapse into one row; folder heads remain only for 2+ projects.
  - "Studio plugin" becomes a ghost button.
- **Tools**
  - A device-scope segmented control: Gateway | win | agent | igloo | **Disabled (N)**.
  - **Category groups:** Asset uploads; Playtesting & capture; Scripts & editing; Rojo sync; Scene & Studios; Gateway & devices. They are assigned by regex on the tool name.
  - Readable labels, with the monospace ID kept beside them.
  - "Enable all disabled" shows the count and asks to confirm.
- **Uploads**
  - A centred **"All caught up"** empty state, plus "No matching uploads [Clear filters]" and "No upload history yet".
  - Batch titles "Item1, Item2 **+7 more**".
  - History gets **All / Uploaded / Declined / Failed** with counts, and a search box.
  - **"Approve as <Account>"** on the detail button.
  - Inline screening summary on pending cards. A copyable `rbxassetid`.
- **Activity › Calls:** the main History, with Studio IDs moved into the expanded row, expand chevrons, keyboard toggling, "Clear filters", and a "N running" tag on the heading.
- **Activity › Raw logs**
  - A pinned header and toolbar over an independently scrolling log.
  - Aligned columns, short Studio IDs, a line/error count, and **Copy**.
  - "device" as the type label for backend lines.
- **Settings › device**
  - **General first:** Display label, Device enabled ("Allow agents to connect to Studios on this device"), Max concurrent playtests ("Leave blank for no limit (saves immediately)").
  - Then **Companion app & system**.
  - Then a collapsed **Advanced connection**: Device ID, Command, Arguments, Environment.
  - A sticky **"Unsaved changes. Saving restarts this device's MCP"** bar.
  - "Open" is renamed "View Studios".
- **Inline sub-text** replaces the hover tooltips:
  - LAN: "Allow devices on your local network to connect directly".
  - Tailscale: "Remote connections over your tailnet from anywhere".
  - Rojo plugin: "Syncs Rojo projects … Restart open Studios after installing."
- **Upload rules** gets plain labels and one-line help:
  - Lock all uploads.
  - Fix transparent PNG fringes.
  - AI screening › Screen images before upload / Auto-approve clear images / Auto-decline flagged images.
  - Non-image uploads › Auto-approve non-image uploads / "Still auto-approve models & meshes".
  - Timeouts › Agent wait time / Request expiration.
  - Notifications.
- **Accessibility and polish**
  - `:focus-visible` rings, WCAG-lifted `--muted` and `--faint`, ARIA on the account switch.
  - Updates says "Local changes" in a neutral tag; the pip lights only for real updates.
  - "Copied ✓" inline feedback.
  - The unslop pass: weights 500/600, sentence-case labels, neutral tags by default, no coloured row stripes, a 4 px grid, short placeholders.

**Good about it**
- It keeps every main feature, with no server changes.
- Fewer primary choices, all labelled.
- All three machines fit on one screen.
- Test copies are tucked away but countable.
- Uploads surface on every page.
- "Approve as <Account>" was judged the strongest safety pattern in the comparables research.
- Calls and logs live in one place.
- Settings uses progressive disclosure, with plain-English help shown inline rather than on hover.
- Filters with counts.

**Weak or left over**
- It is still a 2,691-line `index.html`, and the old ids are unchanged (`nav-studios` means Overview, `history-page` means Activity).
- Tool categories and test-copy detection are regex heuristics.
- "Device" stays the term, where Opus says "machine".
- There is no single "needs you" list: the information is spread across banners and pills.
- Since Quick Jump was removed, there is no settings search.
- Machine names appear in its docs and screenshots.

### C2. Opus (`ui-ux-opus`, PR #1; briefly)

- **Nav:** a "Search · Ctrl K" button, then **Home, Uploads, Activity, Projects, Logs**. The footer has labelled Connect agent, Updates (version and dot) and Settings.
- **Tools moved into Settings.** The Settings sections are Machines, Tools, Accounts, Uploads, Rojo.
- **Home › Needs you:** one inbox, driven by a single function that also feeds the sidebar badge and the slim line on other pages. It holds:
  - Up to 5 inline approval rows. Approve works only when the screening is clear; otherwise Review.
  - Sign in, down machine, failing project, uploads locked, unresponsive Studio, update ready, update check failed.
  - When empty: "Nothing needs you · all 3 machines connected".
- **Home › Machines:** identical side-by-side cards.
  - One status line, plus a plain sentence when something is wrong.
  - Studios, with test copies as "Test copy · Opened 3:27".
  - A "Slow transfers · how to fix" disclosure.
  - Logs (with the error count), Settings and Restart.
- **Home › Right now:** the last 5 calls, and an "All activity ›" link.
- **Slim line on other pages** instead of stacked banners. Only "Can't reach the gateway" keeps a full banner.
- **Ctrl+K:** navigation only. Groups: Go to, Actions, Settings, Machines, Studios, Projects, Tools (all 155). Plus a `?` shortcuts sheet and `/` for search.
- **Upload settings ordered like an upload flows:** When an upload arrives → Screening → Safety → Tell me → Timing.
- **Activity:** a single "Changes · Everything · Failed" switch instead of two checkboxes. Only running and failed rows are coloured.
- **Copy:** "machine" everywhere. "Machine on", "RAG app", "Connections".
- **Tooling:** `scripts/ui-preview.mjs` (a GET-only proxy with `--demo` fake states), reusable for the rebuild.
- **Weak:**
  - Still one large `index.html`.
  - 155 switches inside a modal.
  - No cross-machine Studios or test-copy view.
  - A routine upload lights the red badge.

---

## D. Takeaways from COMPARABLE-PRODUCTS.md that matter for layout

The research's top 10 ideas, ranked, with their sources and where each lands in the layout:

1. **Every waiting upload says why it waits; every decision names who made it** (Stripe Radar, Checkstep, Discord AutoMod, Hive).
   - A "why waiting" line on each card: "Waiting: caution on 2 of 9 images", "Waiting: audio waits for you (rule)".
   - History decisions written out in words: "Approved by screening (clear)", "Expired after 24 h", "Cancelled by agent (sonnet): reason", "Approved by you, signed as @account".
2. **One status cell per machine that also shows staleness; Restarting separate from Down** (Tailscale LAST SEEN, Buildkite stopping vs lost, GitHub Idle/Active/Offline, Fleet defined statuses).
   - "Down · last seen 4 min ago". "Restarting · you clicked Restart", in amber, never red.
   - A tooltip definition on every status word.
3. **Tools as a machine × tool grid that opens on "Off only"** (LaunchDarkly environment columns, Unleash bulk bar and a status sentence, GitHub fine-grained tokens, VS Code tri-state groups, Claude "Blocked" greyed rather than hidden).
   - A row sentence: "Off on win · still available on agent, igloo".
   - A bottom bulk bar.
4. **Activity row opens a right-hand drawer** (Datadog side panel, Grafana, Vercel, Railway).
   - Intent, args and result as copyable blocks.
   - "View in raw log" jumps to that time and machine.
   - Click a value to add it as a filter chip.
5. **Auto-approve rules shown as rules, with counts and overrides** (Stripe rule metrics, Hive three-band slider, Claude Code `/permissions`, VS Code approvals).
   - The strip "Clear → auto-approve · Caution → wait for me · Violation → auto-decline".
   - "41 this month", and "Caution: you approved 12 of 13".
   - **This is the model for the Rules page.**
6. **Test copies as a group on each machine with used/max and recently closed** (Docker Compose groups, Railway faded history, GitHub ephemeral runners, Buildkite capacity).
   - "Test copies 2 / 3", "3 / 3 · full: new playtests wait", "1 playtest waiting for a free copy".
   - Flag "Opened without connection · Close".
7. **Keyboard shortcuts on Approve/Decline, printed on the buttons, only when safe** (Stripe A/R, J/K; Linear Triage 1/2/3/H).
   - Only inside the detail window.
   - A only when the screening is clear.
   - D opens a reason picker.
   - A 5 s "Approving… Undo" toast.
   - Per-image "looked at" ticks before approving a caution batch (GitHub "Viewed").
8. **Live logs pause on scroll-up, with an "N new lines ↓" pill** (Grafana Explore, Vercel "Show New Logs", Render keys).
   - Lines coloured by level.
   - Duration bars on activity rows (Langfuse).
   - Group repeated polling: "Get console output ×14".
9. **Connect an agent proves the connection and has install links** (Tailscale add-device, Supabase Connect/MCP, LM Studio server tab, ngrok agent tab, Cursor `cursor://…/mcp/install` and VS Code `vscode:mcp/install`).
   - "Recently connected · Claude Code · 2 min ago". This needs the server to record `clientInfo`.
10. **Settings marks what you changed** (VS Code `@modified` and Reset, Docker Apply & Restart disabled until something changes, Raycast settings search).
    - A left bar and Reset on non-default values, plus a "Changed (4)" chip.
    - Secrets as "set (2 days ago) · Replace" (Vercel write-only).

Other layout points from the research:
- **Portainer and Fleet:** clickable counts that filter. Three machines need no table.
- **Docker and Tailscale tray:** the first menu line is a coloured status line ("● 3 machines connected · 2 uploads waiting"), then Open, then Quit.
- **Docker:** updates as a badge, not a pop-up.
- **Superhuman and cmdk:** every row of a command menu shows its shortcut, and aliases ("approve", "waiting", "assets") all find Uploads.
- **App Store "Developer Rejected":** cancelled and expired stay grey, never red.
- **Already covered by a redesign:**
  - A "needs you" inbox (Opus).
  - Clickable counts (Gemini).
  - Version arrows (Opus).
  - Collapsed short-lived items (Gemini).
  - "Approve as <Account>" (Gemini).
  - Approve-only-when-clear (Opus).
  - A sticky unsaved bar (Gemini).
  - Calls and raw logs on one page (Gemini).

---

## E. Recommended screens for the ground-up redesign (in review order)

The order below follows the brief: Overview and Rules first, then the daily screens, then setup, then the OS surfaces. Each screen gets one line on its purpose and its main content blocks.

1. **Overview (Home).** Answers "is everything OK, and does anything need me?" in one glance.
   - Blocks: a Needs-you inbox driven by one function (as in Opus); machine cards (one status cell with last-seen, Studios, a "Test copies n/max ▸" group); a Live-now strip; clickable count tiles.
2. **Rules.** Every behaviour rule in one place, readable as sentences and editable.
   - Blocks:
     - Rule groups: Uploads & screening (the three-band strip, with counts and overrides), Playtests & test copies (playtest machine, max copies, idle/stray close, launch gap, warm-up), Machines (hub, autoPick, open-place allowed, Play allowed), Tools availability (summary and link), Studio health (timeouts, quarantine, auto-restart), Sign-in checks, Retention, Agent instructions (a read-only preview of what agents are told).
     - Each rule shows its current value, its default, "Changed" and Reset, and a "why" line.
3. **Uploads.** The approval queue.
   - Blocks: Pending and History tabs; a "why waiting" line on each card; "decided by" in History; status filters with counts; search; the account switcher; a shortcut to Upload rules.
4. **Upload request detail** (a modal or a drawer). Where the decision is made safely.
   - Blocks: a status band; the media preview; per-image "looked at" ticks; the screening verdict and concerns; the items table with diffs; "Approve as <Account>"; Decline with a reason picker; an Undo toast.
5. **Machines and Studios** (cross-machine detail; Overview links into it). Inventory of every machine and every open Studio, including test copies.
   - Blocks: a machine list or cards; a per-Studio row (place, creator, Rojo tag, test-copy, autoPick/Play flags, unresponsive, relay fix and Re-check, Copy ID); Restart, Reconnect and Logs actions.
6. **Test copies** (a panel inside Machines, with its own deep link). Shows playtest capacity and cleanup.
   - Blocks: used/max per machine; open copies with their owner, age and last activity; "opened without connection · Close"; waiting playtests; recently closed (faded); a link to the limits in Rules.
7. **Activity** (Calls, plus a Raw logs sub-tab). What agents did, and what broke.
   - Blocks: the Changes / Everything / Failed switch; machine and tool facets with counts; grouped repeats; duration bars; a row drawer with copyable blocks and "View in raw log"; Raw logs with pause-on-scroll, "N new" and per-machine filters.
8. **Projects (Rojo).** Manage Rojo serve processes on the hub.
   - Blocks: All/Running/Stopped filter and search; folders grouped only when 2+ projects; row actions (Start, Stop, Restart, Logs, Remove); the Studio plugin install card; the project-log dialog.
9. **Tools.** Control which tools agents can use on which machine.
   - Blocks: a machine × tool grid opening on "Off only"; category groups with tri-state switches; a routing sentence on off rows; a bottom bulk bar; a note that turning `start_stop_play` off disables Play.
10. **Connect an agent** (dialog). Get any MCP client pointed at the gateway.
    - Blocks: the endpoint and Copy; client tabs with snippets and a "where" hint; Add to Cursor / Add to VS Code links; device-token handling; a "Recently connected" proof line.
11. **Add machine** (a wizard dialog). Bring a new Mac or PC in without editing config by hand.
    - Blocks: a kind picker; name and label; the SSH address and key, with a Test connection step; Advanced (command, args, env); step 2 installs or pairs the app (a pairing-file download plus an installer path that does not assume a source checkout); a success state that completes itself once the machine connects.
12. **Updates** (popover, plus an optional Settings section). Versions of the hub and of every machine's app.
    - Blocks: this hub's version and a neutral "Local changes" tag; the latest release and when it was checked; Check now; a per-machine row with a version arrow and "Update now"; an error line.
13. **Settings: Machines.** Connection plumbing for each machine.
    - Blocks: the Connections card (LAN switch with its firewall note, Tailscale status); the machine list; machine detail with General first (label, enabled, playtest limit), then the app and system, then Routes, then a collapsed Advanced connection, then the Danger zone (Unpair, Delete); a sticky unsaved bar.
14. **Settings: Accounts.** The Roblox identities that sign uploads.
    - Blocks: account cards (avatar, active, key and cookie state); Open Cloud keys with per-kind uses; the cookie shown as "set · Replace" with Check; Add, Use and Delete.
15. **Settings: Upload rules.** The rule editor behind Rules › Uploads, if it is kept separate.
    - Blocks: Lock; PNG bleed; screening (model, fallback model, effort, timeout); auto-decisions; non-image handling; wait and lifetime; notifications. Values marked when changed, with Reset.
16. **Settings: Rojo & general.** App-level options.
    - Blocks: Rojo (plugin, ports); Launch at login (moved in from the tray); notification options; data folder, log locations and the desktop log.
17. **Alerts and slim status line** (a shared component across pages). Lasting states that need action.
    - Blocks: a full banner only when the gateway cannot be reached; otherwise one slim line ("2 uploads waiting · win signed out [Review]") with toasts for passing confirmations.
18. **Empty, loading and error states** (a pattern sheet). Every list has an honest state with a next step.
    - Blocks: All caught up; No matching (with Clear filters); First-time (with a setup CTA); Loading; Unreachable.
19. **First-run onboarding.** A stranger goes from install to a first agent call.
    - Blocks: a welcome screen; check that Studio and MCP are found on this PC; sign in to Studio; add machines (optional); connect an agent (proved by a live check); set up an upload account (optional); a short review of the Rules; done, with a checklist that can be returned to later.
20. **Tray menu, notifications and badges** (OS surfaces). Status without opening the window.
    - Blocks: the first tray line is a coloured status ("● 3 machines connected · 2 uploads waiting"); then sign-in lines, Open, Restart Gateway, Restart All, Launch at Login, Quit; the device variant; notification copy (Approval needed, Sign in needed, Updating); the badge priority.
21. **Mac Permissions window.** Get the two macOS grants.
    - Blocks: a Screen Recording card and an Accessibility card, each with status and an Open Settings button; a cleanup note; a signature warning; Restart App.
