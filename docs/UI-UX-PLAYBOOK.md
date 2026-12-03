# RAG dashboard: UI/UX playbook, audit and new structure

This document is for the Roblox Agent Gateway (RAG) desktop dashboard. It has three parts:

1. **Playbook:** the principles we design by. Each one says who it comes from and gives a short do and don't.
2. **Audit:** what was wrong, judged against the jobs the user uses the app for.
3. **New structure:** the navigation, home screen and flows we built, and why.

The visual identity stays as it is: the dark palette, Lexend, hairline panels and status colours. What changes is the structure, the flows, what is shown versus hidden, and the wording. Every feature is still in the app, and the gateway and its MCP tools behave exactly as before.

---

## Part 1: The playbook

Every principle below comes from a named practitioner or product team, and each has a link to what they actually said.

### P1. Show status, always and truthfully
> "The design should always keep users informed about what is going on, through appropriate feedback within a reasonable amount of time." ([Jakob Nielsen, heuristic #1](https://www.nngroup.com/articles/ten-usability-heuristics/))

Apple's HIG says to "match the importance of the information to the level of interruption" ([Feedback](https://developer.apple.com/design/human-interface-guidelines/feedback)).

- **Do:** keep the health of every machine visible in one place, in words (Connected / Down / Signed out) plus colour. Say when the data was last read.
- **Don't:** turn every state into a banner. A normal state needs no announcement.

### P2. One inbox for everything that needs a person
Linear handles incoming work through a single Triage inbox where each item can be accepted or declined in one step ([Linear: Triage](https://linear.app/docs/triage)). Luke Wroblewski's "[Obvious always wins](https://www.lukew.com/ff/entry.asp?1945)" shows that critical things hidden behind menus get used less.

- **Do:** gather everything only the user can act on (uploads waiting, a signed-out Studio, a machine that is down, an update, a failing project) in one list on the home screen. Give each item its fix button.
- **Don't:** scatter the same problem across a banner, a stat tile, a sidebar badge and a pill. That made one fact appear four times.

### P3. Less, but better
> "Good design is as little design as possible. Less, but better – because it concentrates on the essential aspects." ([Dieter Rams, principle 10](https://www.vitsoe.com/us/about/good-design))

Nielsen says interfaces "should not contain information that is irrelevant or rarely needed" ([heuristic #8](https://www.nngroup.com/articles/ten-usability-heuristics/)). Linear's refresh says: "Don't compete for attention you haven't earned" ([Linear](https://linear.app/now/behind-the-latest-design-refresh)).

- **Do:** use colour only to mean state. Keep red for things that need action.
- **Don't:** use stat tiles that repeat the list below them, or put a red badge on a log count that needs nothing from anyone.

### P4. Maximise data-ink and use small multiples
Edward Tufte argues for a high data-ink ratio and for comparing like with like through small multiples ([The Visual Display of Quantitative Information](https://www.edwardtufte.com/book/the-visual-display-of-quantitative-information/)). On dashboards he says "simple designs showing high-resolution data, well-labelled… will do just fine" ([Executive dashboards](https://www.edwardtufte.com/notebook/executive-dashboards/)).

- **Do:** show the three machines as identical cards side by side, with the same facts in the same places, so a difference jumps out.
- **Don't:** stack each machine in a tall panel with its own 4-tile metadata grid that pushes the third machine below the fold.

### P5. Omit needless words
> "Get rid of half the words on each page, then get rid of half of what's left." (Steve Krug, *[Don't Make Me Think](https://sensible.com/dont-make-me-think/)*, ch. 5)

Fluent 2 says to "prune every excess word" and warns that "one person's subject matter expertise is another person's jargon" ([Fluent 2 content design](https://fluent2.microsoft.design/content-design)). Apple says to "avoid the temptation to be too cute or clever" ([Writing](https://developer.apple.com/design/human-interface-guidelines/writing)).

- **Do:** use sentence case, verb + noun buttons ("Add project", "Approve"), and plain words ("Changes only" instead of "Include reads").
- **Don't:** write paragraphs of explanation, use internal names ("backend", "client", "Studio MCP", "requests") or use three names for one thing.

### P6. One name for one thing
Nielsen's heuristic #4, consistency and standards: "Users should not have to wonder whether different words, situations, or actions mean the same thing" ([NN/g](https://www.nngroup.com/articles/ten-usability-heuristics/)).

- **Do:** call them **machines** everywhere, because that is the word the gateway, its tools and its agents use. **Uploads** is the feature, a single item is an **upload**, and the tab inside it for decided uploads is **History**. Agent tool calls live in **Activity**.
- **Don't:** mix device / machine / backend, or name the tab Assets while its settings say Uploads.

### P7. Progressive disclosure, with signifiers
NN/g says progressive disclosure "defers advanced or rarely used features to a secondary screen" ([NN/g](https://www.nngroup.com/articles/progressive-disclosure/)). Don Norman: "Signifiers specify how people discover those possibilities" ([jnd.org](https://jnd.org/signifiers-not-affordances/)). Figma's UI3 found that UI shown only on hover felt "too unstable" ([Figma](https://www.figma.com/blog/behind-our-redesign-ui3/)).

- **Do:** put rare configuration (150 tool switches, SSH arguments, routes) in Settings. Anything that expands gets a chevron. Controls are always visible, never shown only on hover.
- **Don't:** give a rarely-used configuration screen the same top-level weight as the approval queue.

### P8. Recognition over recall: let people search, don't make them hunt
Nielsen's heuristic #6 asks us to "minimize the user's memory load by making elements, actions, and options visible". Linear makes every action reachable from ⌘K, and `?` lists the shortcuts ([Linear docs](https://linear.app/docs/select-issues)).

- **Do:** add a command menu (Ctrl+K) that finds any page, machine, project, tool, setting or action by name. Keep `/` for the page's own search.
- **Don't:** make people remember which Settings tab holds a toggle.

### P9. Prevent errors, and make risky actions deliberate
> "Good error messages are important, but the best designs carefully prevent problems from occurring in the first place." ([Nielsen, heuristic #5](https://www.nngroup.com/articles/ten-usability-heuristics/))

Vercel's guidelines say: "Require confirmation or provide Undo with a safe window" ([Vercel](https://vercel.com/design/guidelines)). Apple says to use alerts sparingly and to label their buttons with the action, not "OK" ([Alerts](https://developer.apple.com/design/human-interface-guidelines/alerts)). Stripe allows one primary button per view ([Stripe Apps](https://docs.stripe.com/stripe-apps/components/button.md)).

- **Do:** only show Approve as a one-click action when the screening is clear. Otherwise the button reads Review and opens the full window. Keep Restart all, Disable all and Remove visually quiet and behind a confirmation.
- **Don't:** put a destructive action next to a routine one at the same weight.

### P10. Feedback where the action happened
Stripe uses short toasts (under 4 words) for passing confirmations and persistent banners for states that need action ([Stripe: Communicating state](https://docs.stripe.com/stripe-apps/patterns/communicating-state)). Vercel: when something is loading, show a spinner "& keep the original label" ([Vercel](https://vercel.com/design/guidelines)).

- **Do:** toast "Approved", "Copied" and "Saved". Banners are only for states that persist and need action.
- **Don't:** stack three banners on every page.

### P11. Hierarchy that matches how people scan
NN/g's eye-tracking shows people read in an F-pattern and "may skip important content simply because it appears on the right" ([NN/g](https://www.nngroup.com/articles/f-shaped-pattern-reading-web-content/)). Apple: a sidebar should show "no more than two levels of hierarchy" ([Sidebars](https://developer.apple.com/design/human-interface-guidelines/sidebars)). Linear's redesign aimed to "increase the hierarchy and density" ([Linear](https://linear.app/now/how-we-redesigned-the-linear-ui)).

- **Do:** put the status word and name on the left, keep sidebar items few and ordered by how often they're used, and let structure "be felt, not seen".
- **Don't:** leave the only signal of a problem in a pill on the far right of a row.

### P12. Keyboard and contrast for everyone
WCAG 2.2 asks for 4.5:1 contrast for text and 3:1 for UI parts ([1.4.11](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html)), and a focused element must not be hidden by sticky UI ([2.4.11](https://www.w3.org/WAI/WCAG22/Understanding/focus-not-obscured-minimum.html)). Vercel: "All flows are keyboard-operable" with visible `:focus-visible` rings ([Vercel](https://vercel.com/design/guidelines)). Stripe builds palettes so that contrast is "predictable" ([Stripe](https://stripe.com/blog/accessible-color-systems)).

- **Do:** make every row, card and menu item reachable by Tab, with Enter to act and a 2px focus ring. Shortcuts: 1–5 for pages, Ctrl+K for the command menu, `/` to search, `?` for help.
- **Don't:** use clickable `div`s that can't take focus, or grey text below 4.5:1.

### P13. Do the hard work to make it simple
> "Making something simple to use is much harder – especially when the underlying systems are complex." ([GOV.UK design principles](https://www.gov.uk/guidance/government-design-principles))

- **Do:** turn SSH output and relay diagnostics into one plain sentence with a fix ("Mac can't be reached · Restart"). Keep the raw text one click away.
- **Don't:** paste `ssh: connect to host … port 22` into a headline.

---

## Part 2: Audit

This audit judges the app as it was on `main` before this branch, against the user's four jobs:

1. **Glance at health.** Are all machines and Studios fine?
2. **Approve uploads** quickly and safely.
3. **Spot what needs him:** sign-in, uploads waiting, a broken machine.
4. **Find a setting or log** when something's wrong.

Screenshots are in `docs/screenshots/before/`.

### Top problems, worst first

| # | Where | Problem | Principle |
|---|---|---|---|
| 1 | Whole app | **There's no answer to "does anything need me?"** Problems sit in five places: a banner stack, the stat strip, device-strip pills, sidebar badges, and the Assets tab. With a signed-out Studio, a down machine and 2 uploads, three banners take ~180px off the top of every page. | P2, P10 |
| 2 | Studios page | **The landing page is a machine inventory, not a status board.** Each machine is a tall panel (header, status strip, Studios), so the third machine sits below the fold. The 4-tile stat strip repeats what's below and what the sidebar already says. | P1, P4 |
| 3 | Approving uploads | **Approving means going to another tab.** The Home banner says "2 asset uploads waiting", the sidebar says 2, and the stat tile says 2, but none of them can approve. | P2 |
| 4 | Navigation | **Six top-level tabs of equal weight mix daily jobs with rare configuration.** Tools (155 switches) is a top-level page, while Settings is a modal and the Studio plugin button sits in two places. Nothing is grouped by how often it's used. | P7, P11 |
| 5 | Findability | **No global search.** To find "upload_videos" or "LAN" you need to know which tab or Settings section holds it. | P8 |
| 6 | Words | One concept has many names: device / machine / backend / client; Assets / Uploads / Requests; "Studio MCP"; "Include reads"; "Relay fallback"; "Companion app". | P5, P6 |
| 7 | Attention | The Logs badge is a red count of every past error, even after they're resolved, so it is always "hot" and trains the user to ignore red. | P3 |
| 8 | Machine problems | "Unreachable" plus 80 characters of SSH error, an "Update to v2.0.25" pill and an "8 recent errors" pill sit on the far right of a strip, at the same weight as healthy facts. | P11, P13 |
| 9 | Projects | A stat strip (Running / Stopped / Rojo version) repeats the filter's counts. "Studio plugin" in the header duplicates Settings › Rojo. | P3 |
| 10 | Activity | Two checkboxes ("Include reads", "Errors only") that interact. Each row says the tool twice ("Run Luau (Edit)" plus `execute_luau`). | P5 |
| 11 | Uploads | The sort dropdown shows for 1–2 items. "Requests" is system language, when the user thinks "waiting for me". | P3, P5 |
| 12 | Keyboard | Shortcuts exist (1–6, `,`, U, M) but nothing teaches them. There's no `?` help and no Ctrl+K. | P8, P12 |

### Per screen (secondary findings)

- **Sidebar:** the brand block takes 60px. Counts show "9/29" for projects, which is a ratio and not something to act on.
- **Studios:** "Copy ID" is a full-width button on every Studio, though it's only for agents. The relay note is an orange box inside the row. "This device" tag.
- **Tools:** fine as a configuration screen, but it is configuration, so it belongs in Settings.
- **Logs:** fine. It's the right tool for "find a log", just needs a quieter badge.
- **Settings:** a good structure. Wording to fix: "Devices", "Device enabled", "Companion app", "How devices connect".
- **Updates popover and Connect agent:** fine, but reachable only from the footer or single-key shortcuts.

---

## Part 3: The new structure

### Navigation (5 pages + 3 utilities)

```
 ┌───────────────────────┐
 │ RAG                   │
 │ [Search…       Ctrl K]│  ← command menu (P8)
 │                       │
 │ Home              ●2  │  ← "needs you" count, the only red badge
 │ Uploads            2  │
 │ Activity     1 running│
 │ Projects              │
 │ Logs                  │
 │ ───────────────────── │
 │ Connect agent         │
 │ Updates        v2.0 ● │
 │ Settings              │
 └───────────────────────┘
```

- **Home** replaces Studios as the landing page. It answers job 1 and job 3 in one screen.
- **Uploads** (was Assets) holds job 2. Its tabs are **Waiting** and **History**.
- **Activity** and **Logs** keep their jobs: what agents did, and the raw log for when something's wrong.
- **Projects** stays as a page because the user starts and stops Rojo projects there.
- **Tools** moves into **Settings › Tools**. It is configuration (P7). The command menu still finds it, by name or by any tool name.
- **Settings** sections are now: Machines, Tools, Accounts, Uploads, Rojo.

### Home

```
Home                                   Updated 3:11 AM   [+ Add machine]
──────────────────────────────────────────────────────────────────────
NEEDS YOU · 4
 ▣  Approve 2 uploads            CostGo Floor…  [Approve] [Decline]     ← inline, same rules as Uploads
 !  Studio on igloo is signed out   Open Roblox Studio on Second PC and sign in.
 ●  agent is down                   Can't reach MacBook  [Restart] [Logs]
 ↑  igloo is behind (v2.0.20)                            [Update]
 (or one green line: "✓ Nothing needs you")

MACHINES                                                  [Restart all]
 ┌ win ─────────────┐ ┌ agent ───────────┐ ┌ igloo ───────────┐
 │● Connected       │ │● Down            │ │● Connected       │   ← small multiples (P4)
 │Windows PC · v2.0 │ │MacBook    │ │Second PC · 2.0.2│
 │up 2h 5m · Local  │ │8 errors          │ │up 2h · LAN       │
 │ Jungle Base  Rojo│ │                  │ │ Game             │
 │ its too late …   │ │                  │ │ its too late …   │
 │ Logs  Settings  ⟳│ │ Logs Settings  ⟳ │ │ Logs Settings  ⟳ │
 └──────────────────┘ └──────────────────┘ └──────────────────┘

RIGHT NOW                                            View all activity ›
 03:09  Run Luau · Use the lighter warehouse floor map   win · Done 82 ms
 …5 most recent changes, running calls first
```

Why:
- **Needs you** is the inbox (P2). Each item has its own fix, so one fact gets one line. When it's empty, the whole section shrinks to a single green line, so a healthy day looks calm (P1, P3).
- **Uploads approve inline.** The Home rows use the same code as the Uploads page, so the same safety rules apply. Approve is one click only when the screening is clear; otherwise it says Review and opens the full window (P9).
- **Machines are small multiples** (P4). All three fit above the fold. Each Studio shows on its machine card, and Copy ID and the relay re-check are still on each Studio row.
- **Right now** shows the last few changes so the user can see agents working without opening Activity.

### Banners

The stacked page banners are gone. When something needs the user and he is on another page, the top of that page shows **one** slim line ("2 things need you: 2 uploads waiting · View") that links to Home. The one exception is "Gateway unreachable": the app can't work without the gateway, so that one stays as an error banner (P1, P10).

### Command menu (Ctrl+K)

The menu searches every page, machine, Studio, project, tool, Settings section and common action (Connect agent, Check for updates, Add project, Add machine). Running a command only *navigates* or *opens* something. Nothing destructive can be run from the menu (P9).

### Wording rules (applied across the app)

| Old | New |
|---|---|
| Device(s), backend | Machine(s) |
| Assets (tab), Requests | Uploads, Waiting |
| Studios (tab) | Home › Machines |
| Include reads + Errors only | Changes · Everything · Failed |
| Enable all disabled | Turn on N tools |
| Device enabled / Companion app | Machine on / RAG app |
| How devices connect | Connections |
| Restart (device) | Restart (tooltip: "Restart this machine's Studio connection") |
| "8 recent errors" in red, far right | "8 errors" in the card's status line, linking to Logs |

---

## What was deliberately left alone

- **Colours, fonts, the dark theme and the overall look:** the user likes them.
- **The Uploads window** (`assets.js` detail view): it already follows P9 and P10 well (status band, screening, items table, one primary button).
- **Every feature, API and MCP tool:** this branch changes no server behaviour.

---

## Part 4: What changed, by screen

| Screen | Before | After |
|---|---|---|
| **Landing page** | Studios: a 4-tile stat strip and a tall panel for each machine, with the third machine below the fold. | **Home**: Needs you, then the machines as three equal cards, then Right now. On a healthy day it shows one calm line and all three machines without scrolling. |
| **What needs me** | Up to three stacked banners on every page, plus pills, tiles and badges that repeated the same facts. | One **Needs you** list on Home, where each item has its own fix button. Other pages show **one** slim line ("2 uploads waiting and 3 more · View"). The Home badge has the same number as the list, and it is red only when something is urgent. |
| **Approving uploads** | Only possible on the Assets page. | Possible inline on Home with the same rows and rules: Approve only when the screening is clear, otherwise Review. The page is renamed **Uploads**, with **Waiting** and **History** tabs. The sort menu appears only once there are 3 or more uploads. |
| **Machines** | A name/label header, a status strip with far-right pills, and a "Copy ID" button on every Studio. | One status line ("Connected · up 2h · v2.0.25 ↑ · LAN"), plus a plain sentence when something's wrong. The error count sits on the Logs button. Copy ID is a small icon. A test copy reads "jungle-base · Test copy · Opened 3:27 AM". The slow-transfer fix is behind a "how to fix" disclosure on its Studio. |
| **Navigation** | 6 equal tabs: Studios, Projects, Tools, Assets, History/Activity, Logs. | **Home, Uploads, Activity, Projects, Logs**, plus Connect agent, Updates and Settings in the footer. A **Search (Ctrl+K)** button sits at the top. |
| **Search** | None across the app. | A **command menu** that finds pages, actions, settings sections, machines (and their logs and settings), Studios, projects and all 155 tools. Choosing a tool opens Settings › Tools filtered to it. The menu only navigates. |
| **Tools** | A top-level page. | **Settings › Tools**, with "All / Off" filters, a sticky search box and "Turn on N tools". |
| **Activity** | "Include reads" and "Errors only" checkboxes. Every row repeated the tool's name and had a green bar and green "Done". | A **Changes · Everything · Failed** switch. The tool id shows only when it adds something. Finished rows are quiet, and only running and failed rows are coloured. |
| **Projects** | A stat strip, a "Studio plugin" button (duplicating Settings › Rojo), and a red "Remove" at the same weight as Start. | A header hint ("Rojo 7.7.1 · runs on win"). Remove is a quiet ✕ that still asks first. The sidebar badge appears only when a project fails. |
| **Logs** | Red badge counting every past error. | Neutral count. Filters say "All / win / agent / igloo". |
| **Settings** | Devices, Accounts, Assets, Rojo. "Device enabled", "Companion app", "How devices connect" above the list. | **Machines, Tools, Accounts, Uploads, Rojo.** "Machine on", "RAG app", and the list first with "Connections" below it. Upload settings are reordered the way an upload flows: *When an upload arrives → Screening → Safety → Tell me → Timing*. The Screening group hides while screening is off. |
| **Keyboard** | 1–6, `,`, U and M, with nothing to teach them. | 1–5, `,`, U, M, **Ctrl+K**, `/` (page search, or the command menu when the page has none) and **`?`**, which opens a shortcuts sheet. |

## Screenshots

`before/` comes from the live app on :4747 (main's build), plus main's code in the preview for demo states. `after/` comes from this branch in the preview server. "Demo" shots use fake states layered on the live data (2 uploads waiting, a signed-out Studio, a down machine, a failing project, a machine behind on updates); see `scripts/ui-preview.mjs --demo`.

| | Before | After |
|---|---|---|
| Landing / Home | `before/01-studios.png` | `after/01-home.png` |
| Problems + uploads | `before/10-demo-studios-problems.png` | `after/10-demo-home-needs-you.png`, `after/10b-demo-home-machines.png` |
| Other pages while things need you | (three stacked banners, see the shot above) | `after/13-demo-slim-line-on-other-pages.png` |
| Uploads waiting | `before/11-demo-uploads-waiting.png` | `after/11-demo-uploads-waiting.png` |
| Uploads (empty) | `before/04-assets.png` | `after/04-uploads.png` |
| Projects | `before/02-projects.png` | `after/02-projects.png` |
| Tools | `before/03-tools.png` | `after/03-tools-in-settings.png` |
| Activity | `before/05-activity.png` | `after/05-activity.png` |
| Logs | `before/06-logs.png` | `after/06-logs.png` |
| Settings | `before/07-settings.png`, `before/12-settings-uploads.png` | `after/07-settings-machines.png`, `after/12-settings-uploads.png` |
| Search | none | `after/08-command-menu.png`, `after/09-command-menu-search.png` |

## Left for later

- **Single-key approve/decline on the Uploads list** (Linear's triage keys). This was left out on purpose: a stray keypress shouldn't upload to Roblox. Revisit with a visible focus row and an undo window.
- **Logs** still uses an "Errors only" checkbox rather than a segmented control, to keep that change small. The project and machine log dialogs are unchanged.
- **The upload detail window** (assets.js) was already strong and was left as it is.
- **Sparklines** of each machine's call rate or errors on its card (Tufte's word-sized graphics). This needs a small history endpoint, which this branch deliberately doesn't add.
