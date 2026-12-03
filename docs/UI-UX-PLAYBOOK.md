# Roblox Agent Gateway — UI/UX Playbook & Audit

A practical design and UX-writing playbook tailored to the **Roblox Agent Gateway (RAG)** desktop dashboard, followed by a full audit of every tab and state.

**Design constraint:** Keep the existing visual identity (dark palette, Lexend typography, card hairlines, status colors). Improve **clarity, wording, layout, hierarchy, findability, and accessibility**.

---

## Part 1: UI/UX Playbook

### 1. At-a-Glance Operational Hierarchy
Dashboards are operational instruments—like a car dashboard, they must answer *"Is everything healthy, and does anything need me right now?"* in under 3 seconds without scrolling.
- **Do:** Surface health, blockers (signed-out Studio, broken device, pending approvals), and live activity above the fold. Make summary stats clickable jump-links to their views.
- **Don't:** Burn half the viewport on redundant metadata tiles or bury the 3rd machine below the fold.
- **Sources:** [NN/g — Dashboards: Making Charts and Dashboards Easier to Scan](https://www.nngroup.com/articles/dashboards-preattentive/), [NN/g — Visual Hierarchy in UX](https://www.nngroup.com/articles/visual-hierarchy-ux-definition/), [Apple HIG — Layout](https://developer.apple.com/design/human-interface-guidelines/layout)

### 2. Progressive Disclosure
Show the 80% common information and actions first; tuck low-level plumbing, raw IDs, and rare configuration behind clear, obvious disclosures (accordions, expandable rows, "Advanced" toggles).
- **Do:** Put everyday controls (`Enabled`, `Max playtests`) at the top of a settings view and tuck CLI paths/arguments/env vars into an `Advanced` disclosure. Give expandable rows an explicit chevron affordance.
- **Don't:** Dump 150 raw switches, 42-character UUIDs, or command-line flags onto every row by default. Never hide *critical alerts* behind disclosure.
- **Sources:** [NN/g — Progressive Disclosure](https://www.nngroup.com/articles/progressive-disclosure/), [Apple HIG — Progressive Disclosure](https://developer.apple.com/design/human-interface-guidelines/layout)

### 3. Concise, Plain-Language UI Copy
Users scan interfaces rather than reading sentences. Every word must earn its pixel—match the user's mental model, not internal code names.
- **Do:** Use short, active, action-oriented labels (`View Studios`, `AI content screening`, `Fixes dark fringes on transparent PNGs`). Put essential 1-line helper text inline below the label—never hide critical explanations in hover-only `title` tooltips.
- **Don't:** Repeat the same fact four ways (`local`, `This device`, `this hub`, `this PC`), use internal jargon (`Uncommitted`, `Auto-approve with nothing to see or play`), or write multi-sentence paragraphs where 6 words suffice.
- **Sources:** [Microsoft Fluent 2 — Content Design](https://fluent2.microsoft.design/content-design), [NN/g — The 3 C's of Informational Microcopy](https://www.nngroup.com/articles/microcopy-3-cs/), [PlainLanguage.gov](https://www.plainlanguage.gov/guidelines/), [GOV.UK — Content Design](https://www.gov.uk/guidance/content-design/writing-for-gov-uk)

### 4. Consistent Terminology & Mental Models
One concept = one name everywhere in the app (Heuristic #4: Consistency and Standards).
- **Do:** Standardize on **Device** (not mixing *machine* / *device* / *client* / *hub PC*), **Decline** (not mixing *Decline* and *Auto-deny*), and distinguish **Activity** (sidebar live & recent agent calls) from **History** (past asset upload decisions inside Assets).
- **Don't:** Name two unrelated tabs "History" or show "1 running" on a tab called "History".
- **Sources:** [NN/g — 10 Usability Heuristics (#2 & #4)](https://www.nngroup.com/articles/ten-usability-heuristics/), [Apple HIG — Writing](https://developer.apple.com/design/human-interface-guidelines/writing)

### 5. Clear Action Hierarchy & Error Prevention
Visual weight must match frequency and safety (Heuristic #5: Error Prevention).
- **Do:** Reserve the bright primary button for the main positive action (`Add project`, `Approve`, `Save changes`). Keep destructive or disruptive actions (`Restart all`, `Disable all`, `Enable all disabled`) secondary/muted and confirm before running them. Give every save-required form a visible, sticky Save bar with an explicit unsaved-changes state.
- **Don't:** Make `Refresh` the loudest CTA on an auto-refreshing page, put destructive actions shoulder-to-shoulder with routine actions at identical visual weight, or mix auto-saving toggles with manual-save toggles without telling the user.
- **Sources:** [NN/g — 10 Usability Heuristics (#1 & #5)](https://www.nngroup.com/articles/ten-usability-heuristics/), [Material Design 3 — Buttons](https://m3.material.io/components/buttons/guidelines)

### 6. Recognition Over Recall & Findability
Users should never have to hunt through long unfiltered lists or guess what mystery icons do (Heuristic #6).
- **Do:** Label sidebar utility controls (`Settings`, `Updates`, `Connect agent`). Provide search + status filters on every list that grows past ~10 items (`Projects`, `Tools`, `Assets History`, `Activity`, `Logs`). Collapse single-item groups so lists scan cleanly.
- **Don't:** Use unlabeled icon-only buttons for primary utilities, scroll page headers and toolbars off-screen, or leave 29 projects / 80 uploads / 155 switches unfilterable.
- **Sources:** [NN/g — 10 Usability Heuristics (#6 & #7)](https://www.nngroup.com/articles/ten-usability-heuristics/), [NN/g — Icon Usability](https://www.nngroup.com/articles/icon-usability/)

### 7. Purposeful Empty, Loading, and Error States
Empty screens and failures should reassure, explain clearly, and offer a single clear next step.
- **Do:** Center empty states with a muted icon, a clear title (`All caught up` / `No matching projects`), 1 line of context, and a recovery button when filters hide results (`Clear filters`). Make error indicators (`8 recent errors`) clickable links directly to the filtered logs.
- **Don't:** Drop bare `No requests` text in a corner while leaving irrelevant sort controls visible, or show dead non-clickable error counts.
- **Sources:** [Material Design 3 — Empty States](https://m3.material.io/foundations/content-design/empty-states), [Material Design 3 — Error Messaging](https://m3.material.io/foundations/content-design/errors)

### 8. Accessibility: Contrast, Keyboard & Focus (WCAG 2.2 AA)
A power-user desktop tool must be effortless by keyboard and legible at a glance on dark surfaces.
- **Do:** Maintain ≥ 4.5:1 contrast for body/metadata text (no sub-3.5:1 faint grays on dark panels), pair color status with text/icons, give every interactive element (`nav` items, buttons, clickable rows, switches, inputs) semantic roles/keyboard focus (`button` or `tabindex="0"`) and a visible ≥ 2px `:focus-visible` ring, and keep hit targets ≥ 24×24 px (ideally 32–36 px).
- **Don't:** Use non-focusable `<div>`s for navigation, suppress focus outlines with `outline: none` without a replacement, or obscure sticky headers over focused content.
- **Sources:** [W3C WCAG 2.2 Quick Reference](https://www.w3.org/WAI/WCAG22/quickref/), [W3C WCAG 2.2 — Focus Appearance (2.4.11/2.4.13)](https://www.w3.org/WAI/WCAG22/Understanding/focus-appearance.html)

---

## Part 2: Full App Audit (the user's Jobs-to-be-Done)

the user's core jobs in RAG:
1. **Health at a glance** — Are all 3 devices (`win`, `agent`, `igloo`) and their Studios healthy?
2. **Fast, safe asset approvals** — Spot waiting uploads immediately, understand scope & screening at a glance, approve/decline safely.
3. **Spot what needs him** — Signed-out Studio, waiting uploads, broken device, relay fallback.
4. **Find a setting or log fast** — Debug an error, toggle a tool, manage a Rojo project or account without hunting.

### Global Shell & Sidebar (`public/index.html`)
| # | Location | Problem | Playbook Principle | Fix |
|---|---|---|---|---|
| G1 | Sidebar footer (`#nav-settings`, `#updates-btn`, `#mcp-btn`) | Three unlabeled tiny icons at the bottom of the sidebar; impossible to tell what the robot or yellow-dot download icon do without hovering. | #6 Recognition over Recall | Render clean labeled sidebar footer items (`Connect agent`, `Updates`, `Settings`) with status dot/version pill. |
| G2 | Sidebar nav (`#nav-history`) | Named **History** while displaying a `1 running` badge, colliding with **Assets → History**. | #4 Consistent Terminology | Rename sidebar tab & page heading to **Activity** (keep `#nav-history` ID & saved view compatibility). |
| G3 | Alerts bar (`#alerts`) | Pending asset uploads don't appear in top alerts; sign-in alert text is overly wordy. | #1 Hierarchy, #3 Copy | Add an actionable pending-approvals banner (`N asset uploads waiting` → `Review`) when not on Assets; tighten sign-in and down-device alert copy. |
| G4 | Sidebar `.nav-item`, buttons, inputs, `--faint` token | `.nav-item` is a non-focusable `<div>` with no `tabindex` or `aria-current`; buttons lack `:focus-visible`; `--faint` (`#6b6c70`) fails WCAG AA contrast (~3.2:1 on `#1e2025`). | #8 WCAG 2.2 | Add `role="button"`, `tabindex="0"`, `aria-current`, universal `:focus-visible` ring, and lift `--faint` / `--muted` to WCAG AA contrast while preserving the dark theme. |

### Tab 1: Studios (`public/index.html`)
| # | Location | Problem | Playbook Principle | Fix |
|---|---|---|---|---|
| S1 | Page header actions | `Refresh` is styled as the bright white primary CTA even though the page auto-polls; destructive `Restart all` has the same visual weight right beside `Add device`. | #5 Action Hierarchy | Make `Add device` clear, `Refresh` subtle with icon + last-updated hint, and `Restart all` muted/danger-on-hover separated from normal actions. |
| S2 | Top stat strip (`#studio-stats`) | Stat cards (`Devices`, `Studios open`, `Rojo projects`, `Asset requests`) are dead non-interactive text. | #1 Hierarchy, #6 Findability | Make `Rojo projects` and `Asset requests` clickable jump-links to their tabs (with hover cue); highlight issues clearly. |
| S3 | Device cards (`.dev-tiles`) | Each device burns ~70px on a 4-tile grid (`Status`, `Uptime`, `App version`, `Connection`) that repeats `local / This device / this hub / this PC` 4 times and pushes `igloo` completely below the fold. | #1 Hierarchy, #3 Copy | Collapse healthy metadata into a sleek single-line status strip inside the device header (`Connected · up 1h 42m · v2.0.24 · Local`). Elevate problems (`8 recent errors`, `Relay blocked`, `Update available`) as prominent clickable/actionable pills. |
| S4 | Device `8 recent errors` | Displayed as dead red text inside the tile—clicking it does nothing. | #7 Error States | Make it a clickable button/pill that jumps straight to `Logs` filtered to that device + `Errors only`. |
| S5 | Studio rows (`studioRow`) | Creator and Place ID stack on two separate lines, making rows tall; `.rbxl` test copies say bare `Unpublished place`; relay warning distorts row vertical alignment. | #2 Progressive Disclosure, #3 Copy | Put creator + place ID on one scannable line (`Close The Backdoor · Place 1310688…`); tag timestamped `.rbxl` files as `Test copy`; span relay warning cleanly across the bottom of the Studio row with concise fix text. |

### Tab 2: Projects (`public/index.html`)
| # | Location | Problem | Playbook Principle | Fix |
|---|---|---|---|---|
| P1 | Project list (29 projects) | No search box and no Running/Stopped filter—finding 1 of 29 projects requires scrolling past 20 stopped ones. | #6 Findability | Add a filter bar (`All`, `Running`, `Stopped` + search input wired to `/`) and default-sort running projects first (or cleanly filterable). |
| P2 | Single-project folders (25 of 27) | Every single-project folder renders two stacked rows (folder header + child row) duplicating both the status dot and project name. | #1 Hierarchy, #3 Copy | Render single-project folders as one crisp row inside a unified panel; only show a multi-project folder header (`Start all` / `Stop all`) when a folder has 2+ projects. |
| P3 | Stats strip & header | `Folders: 27` is low-value clutter; `Install Studio plugin` competes visually with `Add project`. | #1 Hierarchy, #5 Action Hierarchy | Show `Running`, `Stopped`, `Rojo` in the stat strip (clickable to filter); make `Studio plugin` subtle secondary. |

### Tab 3: Tools (`public/index.html`)
| # | Location | Problem | Playbook Principle | Fix |
|---|---|---|---|---|
| T1 | 155 switches across 4 sections | Impossible to spot the few disabled tools among 155 switches; all 4 sections expand into a 3-page scroll wall. | #2 Progressive Disclosure, #6 Findability | Add `All` / `Disabled only (N)` filter pill alongside search; make each device section collapsible with a chevron and clear `30/32 on · 2 off` summary; auto-expand when filtering. |
| T2 | `Enable all everywhere` button | Always enabled and fires with zero confirmation—easy to accidentally undo intentional disables (`upload_videos`, `upload_models`). | #5 Error Prevention | Show exact count (`Enable 4 disabled`), disable when 0 are off, and require confirmation before bulk-enabling. |
| T3 | Disabled tool text (`.name.off`) | Dark gray `#6b6c70` is hard to read. | #8 WCAG 2.2 | Keep disabled rows clearly distinguishable (muted badge/strikethrough-free contrast) while meeting WCAG AA contrast. |

### Tab 4: Assets (`public/index.html`, `public/assets.js`, `public/assets.css`)
| # | Location | Problem | Playbook Principle | Fix |
|---|---|---|---|---|
| A1 | Requests empty state | Bare `No requests` text floating in the top-left void; sort dropdown stays visible when empty. | #7 Empty States | Render a clean centered empty state (`All caught up` + icon + 1-line helper); hide sort dropdown when empty. |
| A2 | History sub-tab (80 items) | No search box and no status filter (`Uploaded`, `Failed`, `Declined`). | #6 Findability | Add search + status filter pills on History (`All`, `Uploaded`, `Declined`, `Failed`). |
| A3 | Batch row titles | Multi-item batches truncate into a long comma wall (`Menu_Woodlawn_Pizza, Menu_Woodlawn_Grill, Menu_Ellis_Ch...`) with no item count visible. | #1 Hierarchy, #3 Copy | Show concise batch summary (`Menu_Woodlawn_Pizza, Menu_Woodlawn_Grill +7 more`) and item count in meta (`9 Images · Hollow Game · 8m ago`). |
| A4 | Detail modal (`assets-detail`) | `rbxassetid://…` wraps mid-number and lacks a one-click Copy button; `Creator ... · from the place` is slightly noisy. | #6 Findability, #3 Copy | Add click-to-copy button on asset IDs with `white-space: nowrap`; clean up Creator display. |

### Tab 5: Activity (was History) (`public/index.html`)
| # | Location | Problem | Playbook Principle | Fix |
|---|---|---|---|---|
| H1 | Tab name & heading | Called `History` while displaying `1 running` live calls and colliding with `Assets → History`. | #4 Consistency | Rename visible label/heading to **Activity**. |
| H2 | Activity rows (`.h-row`) | Every collapsed row displays a full 42-char Studio UUID on a 4th line and repeats `(SSH) (agent)` on the device name; no visual hint that rows expand. | #2 Progressive Disclosure, #3 Copy | Move raw `targetStudioId` into the expanded detail panel; simplify device label (`MacBook`); add a subtle expand chevron (`›`) and keyboard support (`Enter`/`Space`). |
| H3 | Empty filtered state | Bare `No matching calls` with no quick way to reset filters. | #7 Empty States | Add a `Clear filters` button when filters hide existing entries. |

### Tab 6: Logs (`public/index.html`)
| # | Location | Problem | Playbook Principle | Fix |
|---|---|---|---|---|
| L1 | Scroll & sticky header bug | Opening Logs scrolls `#logs-page` to the bottom, pushing the `Logs` title and `Clear` button completely off-screen! | #6 Findability, #8 Focus Not Obscured | Make `#logs-page` a viewport-locked flex column so the header + toolbar stay pinned at the top while `#log-view` scrolls independently. |
| L2 | Monospace column alignment | `tool-start` exceeds `padEnd(7)`, misaligning columns; full 42-char UUIDs crowd lines. | #1 Visual Hierarchy | Render log rows with fixed-width CSS columns (time, concise tag, message, details) and add `Copy` + `Scroll to bottom` controls and line count. |

### Settings Window (`public/settings.js`, `public/assets.js`)
| # | Location | Problem | Playbook Principle | Fix |
|---|---|---|---|---|
| E1 | Settings → Device detail | Low-level plumbing (`Command`, `Arguments`, `Environment`) dominates the top of the screen while `Machine enabled` and `Max playtests` are pushed below the fold. `Open` button is vague; `Machine enabled` vs `Client` is cryptic. | #2 Progressive Disclosure, #3 Copy | Put `General` (`Label`, `Device enabled`, `Max concurrent playtests`) and `Companion app` (`Client` with clear subtitle) first; tuck `Command`, `Arguments`, `Environment`, and `Device ID` into a collapsible `Advanced connection` section; rename `Open` → `View Studios`. |
| E2 | Settings → Devices network | `LAN` and `Tailscale` hide their explanations in hover-only `title` attributes. | #3 Copy | Show concise 1-line subtitles inline (`Direct connections on local network` / `Remote connections over Tailscale`). |
| E3 | Settings → Accounts | Uses a monitor icon instead of a user icon; `Add account` sits below the title instead of in the header actions (inconsistent with Devices); field instructions are hidden in hover-only tooltips. | #4 Consistency, #3 Copy | Use a `user` icon; move `Add account` into the section header; display crisp 1-line inline descriptions under `User ID`, `Open Cloud keys`, and `.ROBLOSECURITY cookie`. |
| E4 | Settings → Assets (Uploads) | Cryptic labels (`Bleed transparent edges`, `Enabled`, `Auto-approve without images` + redundant `Auto-approve with nothing to see or play`); `Save` button is scrolled off-screen with no dirty indicator even though Device toggles auto-save! | #3 Copy, #2 Progressive Disclosure, #5 Error Prevention | Add short plain-English descriptions; rename `Auto-approve without images` → `Auto-approve non-image uploads` and progressively hide the sub-option when already covered; replace `Auto-deny` → `Auto-decline`; add a sticky save bar with `Unsaved changes` + `Discard` + `Save changes`. |
| E5 | Settings → Rojo | Single bare row `Studio plugin [Install]` with no context. | #3 Copy | Add 1-line helper explaining what it installs and that open Studios must be restarted. |

### Updates Popover & Connect Agent Dialog (`public/index.html`)
| # | Location | Problem | Playbook Principle | Fix |
|---|---|---|---|---|
| U1 | Updates popover | `Uncommitted` tag is dev jargon and triggers a permanent yellow warning dot on the sidebar footer. | #3 Copy, #1 Hierarchy | Show `Local changes` with clear tooltip, and reserve the attention dot for actual updates available or update check errors. |
| U2 | Copy buttons (`mcp-dialog`, `add-dialog`) | Rely only on a bottom toast for feedback. | #1 Status Visibility | Briefly flip the clicked Copy button to `Copied` with a check icon in addition to the toast. |
