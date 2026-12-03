# Roblox Agent Gateway — UI/UX Playbook & Audit

A practical design and UX-writing playbook for the **Roblox Agent Gateway (RAG)** desktop app, grounded in primary work from recognised design leaders and top product engineering teams—never generic listicles—followed by a full audit of every tab and state.

**Design constraint:** Preserve RAG's existing visual identity (dark palette, Lexend typography, card hairlines, semantic colors). Improve **clarity, wording, layout, hierarchy, findability, and accessibility**.

---

## Part 1: UI/UX Playbook (Practitioners & Primary Sources)

### 1. Maximize Signal, Cut Chrome ("Data-Ink" & "Less, but Better")
**Who & what they say:**
- **Edward Tufte** (*The Visual Display of Quantitative Information*, 1983): Maximize the **data-ink ratio**—every pixel of ink should carry non-redundant information, stripping decorative boxes, duplicated labels, and "chartjunk" that bury meaning.
- **Dieter Rams** (*Ten Principles for Good Design*, Braun / Vitsœ): Principle 10 — *"Good design is as little design as possible: less, but better — because it concentrates on the essential aspects."* Principle 4 — *"Good design makes a product understandable."*
- **Linear (Karri Saarinen)** (*Linear Design: The Secret Origin* & 2024 UI Redesign, [linear.app/now/how-we-redesigned-the-linear-ui](https://linear.app/now/how-we-redesigned-the-linear-ui)): Application chrome (sidebars, headers, boxes, borders) should recede so the user's actual work and data hold center stage.
- **Figma (UI3)** ([figma.com/blog/ui3-figmas-redesigned-ui](https://www.figma.com/blog/ui3-figmas-redesigned-ui/)): Receding chrome and contextual density keep the workspace calm while surfacing controls only where they belong.

**For RAG:**
- **Do:** Collapse healthy device metadata into a single scannable status line so all three devices (`win`, `agent`, `igloo`) fit above the fold; collapse single-project Rojo folders into single rows; elevate only anomalies (errors, relay fallback, updates) as pills.
- **Don't:** Burn 70 px per device on 4-tile grids that repeat *"local / This device / this hub / this PC"* four times, or draw duplicate headers for single-item folders.

---

### 2. Self-Evident UI & "Omit Needless Words"
**Who & what they say:**
- **Steve Krug** (*Don't Make Me Think*, 3rd ed., Ch. 1 & Ch. 6): Krug's First Law — every screen should be self-evident at a glance because users *scan* rather than read. Krug's Third Law — *"Get rid of half the words on each page, then get rid of half of what's left."*
- **Apple Human Interface Guidelines** ([Writing](https://developer.apple.com/design/human-interface-guidelines/writing)): Use direct, conversational plain language; labels should tell people precisely what will happen, avoiding internal system jargon.
- **Jakob Nielsen** ([Match Between System and the Real World](https://www.nngroup.com/articles/ten-usability-heuristics/) & [The 3 C's of Informational Microcopy](https://www.nngroup.com/articles/microcopy-3-cs/)): Speak the user's language, keep one consistent term per concept, and never force users to translate engineering terms.

**For RAG:**
- **Do:** Replace cryptic labels (`Bleed transparent edges`, `Enabled`, `Uncommitted`, `Auto-approve with nothing to see or play`) with plain English + short 1-line inline descriptions. Use one consistent vocabulary (**Device**, **Decline**, **Activity** vs **Assets → History**).
- **Don't:** Hide crucial explanations inside invisible hover-only `title="..."` tooltips, name two unrelated tabs "History", or display `1 running` inside a tab titled "History".

---

### 3. Progressive Disclosure ("Obvious Always, Appropriate When Needed")
**Who & what they say:**
- **Luke Wroblewski** (*Web Form Design*, 2008 & [lukew.com](https://www.lukew.com/)): Keep primary, high-frequency controls immediately visible; reveal secondary or conditional options only when the user asks or when an earlier choice makes them relevant (*"obvious always, appropriate when needed"*).
- **Jakob Nielsen** ([Progressive Disclosure](https://www.nngroup.com/articles/progressive-disclosure/)): Defer advanced, rarely touched controls to a secondary layer so working memory stays clear for everyday decisions.
- **Stripe Dashboard (Katie Dill & Stripe Design)** ([stripe.com/blog](https://stripe.com/blog)): Surface high-level status and primary decisions up front; tuck raw IDs, JSON payloads, and deep diagnostics into expandable rows and detail drawers.

**For RAG:**
- **Do:** Put `Display label`, `Device enabled`, and `Max concurrent playtests` at the top of Device Settings and tuck `Command`, `Arguments`, `Environment`, and `Device ID` into a collapsible `Advanced connection` disclosure. Hide raw 42-char Studio UUIDs inside expanded Activity rows. Hide conditional sub-settings (like non-media auto-approve) when the parent toggle already covers them.
- **Don't:** Front-load CLI paths and environment variables above basic toggles, or dump 155 switches with no collapse or filter. Never hide critical alerts behind progressive disclosure.

---

### 4. Clear Signifiers, Feedback & Conceptual Models
**Who & what they say:**
- **Don Norman** (*The Design of Everyday Things*, Revised & Expanded Ed., 2013):
  - **Signifiers** tell users *where* and *how* they can act (a chevron signals expandability; a label signals what a button does; clickable stats look clickable).
  - **Feedback** confirms every action immediately and visibly (inline `Copied ✓`, sticky `Unsaved changes` bar, live timestamps).
  - **Constraints & Error Prevention** stop accidental destructive actions before they happen.
- **Jakob Nielsen** ([Visibility of System Status & Error Prevention](https://www.nngroup.com/articles/ten-usability-heuristics/) & [Icon Usability](https://www.nngroup.com/articles/icon-usability/)): Icons alone are rarely universally understood—pair them with short text labels. Always confirm bulk or destructive actions.

**For RAG:**
- **Do:** Label sidebar utility controls (`Connect agent`, `Updates`, `Settings`); put chevrons (`›`) on expandable Activity rows and collapsible Tools groups; make error counts (`8 recent errors ›`) and summary stats (`Rojo projects ›`, `Pending uploads ›`) clickable; add a sticky `Unsaved changes` bar on forms that don't auto-save; confirm bulk actions (`Enable N disabled`, `Restart all`).
- **Don't:** Ship unlabeled mystery icons in the sidebar footer, make `Refresh` the loudest white CTA on an auto-refreshing page, or mix auto-saving toggles (Devices) with manual-save toggles (Assets) without a clear dirty indicator.

---

### 5. Findability & Scannable Scale
**Who & what they say:**
- **Steve Krug** (*Don't Make Me Think*): Create unmistakable visual hierarchies, break pages into clearly defined areas, and make filtering/navigation effortless.
- **Stripe & Linear Design Systems**: Lists that grow beyond a dozen rows (`Projects`, `Tools`, `Assets History`, `Activity`, `Logs`) need instant search (`/`), status filter pills with live counts, and pinned headers so context never scrolls away.
- **Apple HIG** ([Layout](https://developer.apple.com/design/human-interface-guidelines/layout)): Group related items visually, preserve alignment, and avoid burying primary actions below scroll folds.

**For RAG:**
- **Do:** Add status filter pills + `/` search to Projects (`All / Running / Stopped`), Tools (`All / Disabled`), and Assets History (`All / Uploaded / Declined / Failed`). Pin the Logs header and toolbar above an independently scrolling log viewport. Summarize multi-item upload batches (`Item1, Item2 +7 more` · `9 Images`).
- **Don't:** Scroll the `Logs` title and `Clear` button off-screen, leave 29 projects or 80 uploads unfilterable, or truncate batches into unreadably long comma lists with no count.

---

### 6. Honest Empty, Loading & Error States
**Who & what they say:**
- **Don Norman** (*The Design of Everyday Things*): Good error handling explains what happened in human terms and points directly to recovery.
- **Stripe & Apple HIG** ([Feedback & Empty States](https://developer.apple.com/design/human-interface-guidelines/)): Empty screens should reassure ("All caught up") and offer a recovery button (`Clear filters`) when filters hide items.
- **Edward Tufte**: Never display dead visual clutter—hide sort dropdowns when a list is empty.

**For RAG:**
- **Do:** Render centered empty states with icon, clear title (`All caught up`), 1-line explanation, and `Clear filters` where applicable. Surface pending asset uploads and signed-out Studios as top-level action banners (`Review` / `Restart`).
- **Don't:** Leave bare `No requests` text floating in the top-left corner alongside an irrelevant sort dropdown.

---

### 7. Keyboard Craft, Focus & Contrast (Vercel Geist + WCAG 2.2 AA)
**Who & what they say:**
- **Vercel** ([Web Interface Guidelines](https://vercel.com/design/guidelines) & [Geist Design System](https://vercel.com/geist/introduction)):
  - *"Keyboard works everywhere"* — every interactive control must be reachable via `Tab` and operable with `Enter`/`Space`.
  - *"Clear focus"* — use crisp `:focus-visible` rings; sticky headers must never obscure focused content.
  - *"Tabular numerics"* — use `font-variant-numeric: tabular-nums` and aligned monospace columns for timestamps, counts, and logs.
- **Linear** (LCH theme architecture): Dark-mode muted text must maintain perceptual contrast without eye strain.
- **W3C WCAG 2.2 AA** ([Quick Reference](https://www.w3.org/WAI/WCAG22/quickref/)): ≥ 4.5:1 contrast for body/metadata text, ≥ 3:1 for UI graphics/focus rings, ≥ 24×24 px hit targets.

**For RAG:**
- **Do:** Give every `.nav-item`, clickable stat, Activity row, Settings device row, account switcher, and collapsible header keyboard focus (`tabindex="0"` + `Enter`/`Space`) and a 2 px `:focus-visible` accent ring; lift `--muted` (`#9a9ba2`) and `--faint` (`#82848c`) to pass WCAG AA ≥ 4.5:1 on `#1e2025`; align Logs in fixed-width monospace columns.
- **Don't:** Leave navigation as unfocusable `<div>`s, suppress focus with `outline: none` without a replacement, or use sub-3.5:1 faint grays for Studio IDs and disabled tool names.

---

## Part 2: Information Architecture Restructure & Full Audit

the user's core jobs in RAG:
1. **Health at a glance** — Are all 3 devices (`win`, `agent`, `igloo`) and their Studios healthy? What is running right now?
2. **Fast, safe asset approvals** — Spot waiting uploads immediately, understand scope & screening at a glance, approve/decline safely under the right Roblox account.
3. **Spot what needs him** — Signed-out Studio, waiting uploads, broken device, relay fallback, device updates.
4. **Find anything fast** — Jump to a setting, device log, Rojo project, or tool without hunting through tabs.

### Structural IA Changes (Before → After)

| Area | Before | After | Why (Practitioner Principle) |
|---|---|---|---|
| **Primary Navigation** | 6 flat tabs (`Studios`, `Projects`, `Tools`, `Assets`, `History`, `Logs`) + 3 unlabeled footer icons | **Quick Jump (`Ctrl+K`)** + **4 daily tabs** (`Overview`, `Uploads`, `Projects`, `Activity`) + **labeled secondary group** (`Tools`, `Connect agent`, `Updates`, `Settings`) | **Steve Krug & Linear:** Cut primary choices to the 4 everyday workflows, label every control, and put `Ctrl+K` instant search in the sidebar. |
| **Home Screen** | `Studios` — 70 px 4-tile device banners pushing `igloo` off-screen, plus 3–5 `.rbxl` test copies cluttering `agent` | **`Overview`** — Needs Attention banners, **Live Now** strip (when agents are active), clickable summary cards, 1-line device status strips (all 3 devices fit at once), and **collapsible Test Copies** (`3 test copies ▸`) | **Edward Tufte, Dieter Rams & Linear:** Maximize data-ink ratio; tuck ephemeral test copies behind progressive disclosure while keeping real places & anomalies prominent. |
| **Activity & Logs** | Split across two overlapping tabs (`History` showing `1 running`, plus `Logs` whose header scrolled off-screen) | **Unified `Activity` tab** with two clear sub-tabs: **`Calls`** (human-readable actions) and **`Raw logs`** (pinned header, aligned monospace columns) | **Don Norman & Stripe:** One mental model ("What's happening / what broke?") in one destination instead of forcing users to guess between two tabs. |
| **Tools** | 155 raw `snake_case` switches stacked in a 3-page scroll wall across 4 sections | **Device-scoped, category-grouped manager** (`Gateway \| win \| agent \| igloo \| Disabled (N)`) with readable labels + subtle monospace IDs | **Luke Wroblewski & Stripe:** Show one scope at a time, group by purpose, and surface disabled tools in 1 click. |
| **Uploads (Assets)** | Named `Assets`; bare empty state; long truncated comma lists; no history search/filters; generic `Approve` button | Renamed **`Uploads`**; centered empty state; batch count badges (`+7 more` · `9 Images`); inline screening summary on pending cards; `Approve as <Account>` in detail modal; history filters + search; `Upload rules` shortcut | **Steve Krug, Apple HIG & Don Norman:** Make scope, screening, and target account unmistakable at decision time. |
| **Settings** | Device CLI plumbing at the top; cryptic toggle labels (`Bleed transparent edges`, `Auto-approve with nothing to see or play`); manual Save buried off-screen | Reordered Device Detail (`General` first, `Advanced connection` collapsed); plain-English labels + inline help; conditional disclosure hiding redundant toggles; sticky unsaved-changes Save bar; `Upload rules` naming | **Luke Wroblewski & Apple HIG:** Obvious always, advanced tucked away, zero hover-only instructions. |

### Detailed Audit by Area

### Global Shell & Sidebar (`public/index.html`)
| # | Location | Problem | Principle / Source | Fix |
|---|---|---|---|---|
| G1 | Sidebar footer (`#nav-settings`, `#updates-btn`, `#mcp-btn`) | Three unlabeled tiny icons at the bottom of the sidebar; impossible to tell what the robot or yellow-dot download icon do without hovering. | #4 Signifiers (Don Norman, Jakob Nielsen) | Clean labeled sidebar footer rows (`Connect agent`, `Updates` + version pill, `Settings`). |
| G2 | Sidebar nav (`#nav-history`) | Named **History** while showing `1 running`, colliding with **Assets → History**. | #2 Plain Language & Consistency (Steve Krug, Jakob Nielsen) | Rename visible tab & heading to **Activity** (keep `#nav-history` ID & saved view compatibility). |
| G3 | Alerts bar (`#alerts`) | Pending asset uploads don't surface as a top alert; sign-in and down-device banners are wordy. | #1 Signal (Tufte) & #6 Error/Action States (Norman) | Add actionable pending-uploads banner (`N asset uploads waiting` → `Review`) when away from Assets; tighten alert copy while preserving `Sign in needed: Studio on <machine> is signed out`. |
| G4 | `.nav-item`, buttons, inputs, `--faint` token | `.nav-item` is an unfocusable `<div>` lacking `tabindex`/`aria-current`; buttons lack `:focus-visible`; `--faint` (`#6b6c70`) fails WCAG AA (~3.2:1). | #7 Keyboard & Contrast (Vercel Guidelines, WCAG 2.2) | Add `role="button"`, `tabindex="0"`, `aria-current`, universal `:focus-visible` ring, and WCAG AA contrast tokens. |

### Tab 1: Studios (`public/index.html`)
| # | Location | Problem | Principle / Source | Fix |
|---|---|---|---|---|
| S1 | Page header actions | `Refresh` is the bright white primary CTA on an auto-polling page; destructive `Restart all` sits at identical weight beside `Add device`. | #4 Error Prevention (Don Norman, Jakob Nielsen) | Calm action hierarchy: subtle `Refresh` with icon + live timestamp, clean `+ Add device`, muted danger-on-hover `Restart all`. |
| S2 | Top stat strip (`#studio-stats`) | Summary cards (`Devices`, `Studios open`, `Rojo projects`, `Asset requests`) are dead text. | #4 Signifiers (Don Norman) & #5 Findability | Make `Rojo projects` and `Pending uploads` clickable jump-links (`›`) to their tabs. |
| S3 | Device cards (`.dev-tiles`) | 70 px 4-tile banners repeat `local / This device / this hub / this PC` four times and push `igloo` completely off-screen. | #1 Data-Ink & Receding Chrome (Tufte, Rams, Linear) | Replace with a compact 1-line status strip (`Connected · up 1h 56m · v2.0.24 · Local`) so all 3 devices fit on screen at once. |
| S4 | `8 recent errors` text | Dead red text inside a tile—clicking does nothing. | #4 Signifiers & #6 Recovery (Don Norman) | Turn into a clickable pill (`8 recent errors ›`) that jumps to Logs filtered to that device + `Errors only`. |
| S5 | Studio rows (`studioRow`) | Creator and Place ID stack on two lines; timestamped `.rbxl` test copies read bare `Unpublished place`; relay warning distorts row alignment. | #1 Data-Ink (Tufte) & #2 Plain Language (Krug) | Combine creator + place ID on one line; tag timestamped `.rbxl` files as `Test copy` / `Local test file`; span relay warning cleanly underneath with concise fix text. |

### Tab 2: Projects (`public/index.html`)
| # | Location | Problem | Principle / Source | Fix |
|---|---|---|---|---|
| P1 | 29 projects list | No search box and no Running/Stopped filter—finding 1 running project requires scrolling past 20 stopped ones. | #5 Findability (Linear, Stripe, Krug) | Add `All / Running / Stopped` filter pills with counts + `/` search box; sort running projects first. |
| P2 | Single-project folders (25 of 27) | Every single-project folder renders two stacked rows repeating the status dot and project name. | #1 Data-Ink (Tufte, Dieter Rams) | Collapse single-project folders into single crisp rows inside one unified box; keep folder headers (`Start all` / `Stop all`) only for 2+ project folders. |
| P3 | Stats strip & header | `Folders: 27` is low-value noise; `Install Studio plugin` competes with `Add project`. | #1 Hierarchy & #4 Signifiers | Show clickable `Running`, `Stopped`, and `Rojo` stats; demote `Studio plugin` to a ghost button. |

### Tab 3: Tools (`public/index.html`)
| # | Location | Problem | Principle / Source | Fix |
|---|---|---|---|---|
| T1 | 155 switches across 4 sections | Impossible to find the few disabled tools among 155 switches; 3-page scroll wall. | #3 Progressive Disclosure (Wroblewski, Nielsen) & #5 Findability | Add `All / Disabled (N)` filter pill + space-aware search; make device sections collapsible with chevron + `30/32 on · 2 off` pill. |
| T2 | `Enable all everywhere` | Always active and runs with zero confirmation—risks wiping intentional disables. | #4 Error Prevention (Don Norman, Nielsen) | Show exact count (`Enable N disabled`), disable at 0, and confirm before enabling. |
| T3 | `.name.off` | Faint gray fails contrast. | #7 Contrast (WCAG 2.2) | Lift off-state text contrast and add subtle row tint. |

### Tab 4: Assets (`public/index.html`, `public/assets.js`, `public/assets.css`)
| # | Location | Problem | Principle / Source | Fix |
|---|---|---|---|---|
| A1 | Requests empty state | Bare `No requests` floating top-left; sort dropdown stays visible when empty. | #6 Empty States (Apple HIG, Tufte) | Centered `All caught up` empty state with icon + 1-line helper; hide sort control when empty. |
| A2 | History sub-tab (80 items) | No search or status filter. | #5 Findability (Stripe, Linear) | Add `All / Uploaded / Declined / Failed` filter pills with counts + search box. |
| A3 | Batch row titles | Long truncated comma walls with no item count visible. | #2 Omit Needless Words (Steve Krug) | Concise title (`Item1, Item2` + `+7 more` pill) and item count in meta (`9 Images · Hollow Game`). |
| A4 | Detail modal (`assets-detail`) | `rbxassetid://…` wraps mid-number with no Copy button; `· from the place` adds clutter. | #4 Feedback & #2 Copy (Norman, Krug) | Single-line `rbxassetid://…` with 1-click `Copy` button; cleaner Creator line. |

### Tab 5: Activity (was History) (`public/index.html`)
| # | Location | Problem | Principle / Source | Fix |
|---|---|---|---|---|
| H1 | Tab name & heading | Called `History` while displaying `1 running` and colliding with `Assets → History`. | #2 Consistency (Nielsen) | Rename visible label/heading to **Activity** with live running tag. |
| H2 | Activity rows (`.h-row`) | Full 42-char UUID on every collapsed row; repeats `(SSH) (agent)`; no expand affordance. | #3 Progressive Disclosure (Wroblewski, Stripe) & #4 Signifiers (Norman) | Move `Studio ID` into expanded details; clean device name; add expand chevron (`›`) + keyboard toggle. |
| H3 | Filtered empty state | Bare text with no reset action. | #6 Empty States | Add `Clear filters` button. |

### Tab 6: Logs (`public/index.html`)
| # | Location | Problem | Principle / Source | Fix |
|---|---|---|---|---|
| L1 | Scroll/sticky header bug | Opening Logs scrolls the `Logs` title and `Clear` button completely off-screen. | #5 Pinned Chrome (Linear) & #7 Focus Not Obscured (Vercel, WCAG 2.2) | Viewport-locked flex column: header + toolbar pinned at top, `#log-view` scrolls independently. |
| L2 | Column alignment & actions | `tool-start` breaks alignment; long lines wrap awkwardly; no Copy button. | #7 Tabular Alignment (Vercel Geist) | Fixed-width timestamp & tag columns, shortened Studio IDs (full on hover), line/error count, and `Copy` button. |

### Settings Window (`public/settings.js`, `public/assets.js`, `public/assets.css`)
| # | Location | Problem | Principle / Source | Fix |
|---|---|---|---|---|
| E1 | Settings → Device detail | CLI plumbing (`Command`, `Arguments`, `Environment`) dominates top of page while `Device enabled` and `Max playtests` sit below the fold; `Open` is vague. | #3 Progressive Disclosure (Luke Wroblewski, Stripe) | Put `General` (`Display label`, `Device enabled`, `Max concurrent playtests`) first; tuck CLI fields into collapsible `Advanced connection`; rename `Open` → `View Studios`. |
| E2 | Settings → Devices network | `LAN` and `Tailscale` hide explanations in hover tooltips. | #2 Self-Evident UI (Steve Krug) | Inline 1-line subtitles under `LAN` and `Tailscale`. |
| E3 | Settings → Accounts | Monitor icon instead of user icon; `Add account` misplaced below heading; form explanations hidden in hover tooltips. | #4 Consistency & #2 Plain Language | User icon; `Add account` in header bar; concise inline descriptions under `User ID`, `Open Cloud keys`, and `.ROBLOSECURITY cookie`. |
| E4 | Settings → Assets | Cryptic labels (`Bleed transparent edges`, `Enabled`, `Auto-approve with nothing to see or play`); manual Save button sits off-screen with no dirty indicator while Device toggles auto-save. | #2 Omit Needless Words (Krug), #3 Conditional Disclosure (Wroblewski), #4 Feedback (Norman) | Plain-English labels + 1-line inline help; hide redundant non-media sub-option when parent is ON; unify `Auto-decline`; add sticky `Unsaved changes` Save bar when dirty. |
| E5 | Settings → Rojo | Bare `Studio plugin [Install]` with no context. | #2 Plain Language (Apple HIG) | Concise 1-line subtitle explaining sync + restart requirement. |

### Updates Popover & Connect Agent Dialog (`public/index.html`)
| # | Location | Problem | Principle / Source | Fix |
|---|---|---|---|---|
| U1 | Updates popover | `Uncommitted` jargon lights a permanent warning dot on the sidebar. | #2 Plain Language & #1 Signal | Label `Local changes` (neutral tag); reserve sidebar attention dot for actual updates available or check errors. |
| U2 | Copy buttons | Rely only on bottom toast for confirmation. | #4 Feedback (Don Norman) | Inline `Copied ✓` button feedback + toast. |
