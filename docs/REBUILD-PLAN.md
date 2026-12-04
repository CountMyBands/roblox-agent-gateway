# Rebuild plan: Agent Gateway v3

Status: **Phase 1 (inventory + design). Nothing is built until the user approves the direction.**
Date: 2026-12-03. Inputs: the full rule inventory in [`docs/rebuild/`](rebuild/), the `ui-ux-gemini` dashboard (the user's pick), `ui-ux-opus` (PR #1), and `docs/COMPARABLE-PRODUCTS.md` on `ui-research-comparables`.

---

## 1. What we found

The gateway runs on **903 hard-coded rules** spread across `server.js`, `lib/`, `lib/assets/`, `electron/` and `scripts/`, and the dashboard can show or edit **none of them** except the Tools switches, max test copies and the upload settings.

| Kind | Count | Meaning |
|---|---:|---|
| Policy (refusals, routing, what agents may do) | 207 | e.g. playtests refused everywhere but the playtest machine |
| Tuning (timeouts, intervals, sizes, retries) | 188 | e.g. idle test copies killed after 10 min |
| Platform facts (Studio paths, log wording, OS commands) | 189 | e.g. sign-in read from Studio's exact log lines |
| Already configurable (almost all **config.json only**, no UI) | 130 | e.g. `playWarmupSeconds`, `hub`, `autoPick`, the `health` block |
| Safety rails (protect the account, machines, games) | 92 | e.g. the 15 s launch gap, Play warm-up, sign-in refusal |
| Text sent to agents that states rules | 72 | the MCP instructions, tool descriptions, refusal texts |
| **Setup-specific values** | 53 | machine names, his repo, paths, models, account history |

Full tables, each with file:line, value, why and a proposed key: [server.js](rebuild/inventory-server.md) · [lib](rebuild/inventory-lib.md) · [assets, Electron, scripts](rebuild/inventory-assets-electron.md) · [today's screens](rebuild/inventory-screens.md).

### The worst ones

1. **Uploads skip the human by default.** Audio, meshes, models, iconless passes and "clear" images go straight to Roblox (`approveWithoutImages`, `approveUnreviewable`, `approveClear` all on). `upload_animations` skips approval entirely. The agent instructions say the opposite.
2. **An agent can approve its own upload.** Any local process that sends no `Origin` header can call `/api/assets/requests/:id/approve` and the secret-reveal routes. *This is a live security gap in today's gateway too.*
3. **Every secret is plain text on disk.** That includes Open Cloud keys, the `.ROBLOSECURITY` cookie, relay, device and doorway tokens, a Mac keychain password, and an orphaned `jev-keys.json`.
4. **Opening a test copy saves your own Studios first.** It runs `save_place` on every hub Studio that has the place open, Team Create included, and nothing turns this off. *(It's uncommitted work, but live.)*
5. **Test copies are force-killed and their files deleted on hidden timers.** They go after 10 min with no tool call, 2 + 4 min for strays and 5 min when unresponsive. A filename regex decides what counts as disposable, and `.rbxlx` copies escape it, which is a bug.
6. **Playtest routing is the user's household.** Every machine except the playtest machine is refused, there's no fallback, and the code comment says "other machines are people's own PCs".
7. **The network is opened without asking.** At startup the gateway runs `tailscale serve` on ports 4750 and 4760, and the device port listens on the LAN by default.
8. **Updates come from the user's private GitHub repo** through his `gh` login, and every push to main installs silently on every device.
9. **Screening only works through OpenAI's Codex CLI**, with the user's model names. The prompt includes "this account has already been terminated once", and artwork goes to OpenAI with no consent step.
10. **Invisible waits and refusals.** These are the 15 s launch gap, a 10 min refusal after a launch that never connected, "never retry after 180 s", a 30 s Play hold and the all-stuck backend restart. Agents and the user see a delay with no reason.

Bugs found along the way are listed at the end of `inventory-lib.md` (e.g. `.rbxlx` copies, a relative Rojo plugin path on a Mac hub, `Access-Control-Allow-Origin: *` on the Rojo API, and devices that can change some hub settings).

---

## 2. Principles

1. **No rule lives in code.** Every number, switch, refusal, routing choice and sentence sent to agents is a declared **rule** with a default, a reason and a control.
2. **Nothing happens unexplained.** Every automatic action (a hold, refusal, retry, kill, auto-approve) is logged as a **decision** that names the rule and its value. Agents get the same rule name in their error text.
3. **Safety rails stay on by default, never hidden.** They're marked with a shield. Turning one off asks once, says what it protects, and is recorded.
4. **Calm UI.** Grey when healthy, colour only when something needs you, no blinking. Little text: detail on demand.
5. **Nobody's setup is the default.** the user's machines, paths and games are one user's config, imported at cut-over.
6. **Live games keep working.** The rebuild never touches the running gateway until cut-over, and rollback is one step.

---

## 3. Architecture

### 3.1 The rules model

One **rule registry** is the only place behaviour is defined. The gateway reads it at runtime, the dashboard renders it, and the docs are generated from it.

```ts
defineRule({
  id: 'studio.launch.gapSeconds',
  title: 'Gap between Studio launches',
  group: 'opening-studio',
  type: duration({ unit: 's', min: 0, max: 300 }),
  default: 15,
  scopes: ['global', 'machine'],          // where it may be overridden
  safetyRail: true,
  why: 'Two Studios starting together sign your Roblox account out.',
  learnedFrom: { date: '2026-12-03', ref: 'd372909' },
  applies: 'immediately',                  // | 'next-launch' | 'machine-reconnect' | 'app-restart'
  agentText: 'Waiting {remaining} s before this launch (rule: Gap between Studio launches).',
  level: 'essential',                      // | 'advanced' | 'platform'
})
```

- **Rule kinds.** Number/duration, switch, choice, machine set (e.g. "Playtests run on"), text (agent instructions, screening prompt), list (allowed folders), and tool switches (one per tool × machine).
- **Layers and provenance.** The effective value is resolved in this order: built-in default, then preset (e.g. "One PC", "Hub + test Mac"), then user value, then per-machine override, then per-place override (where allowed). The dashboard always shows which layer won ("15 s · default", "off · you, 3 Dec").
- **Platform facts are rules too** (Studio paths, log patterns, process names) at level `platform`. They're shown under Advanced with the auto-detected value, so a Studio update that rewords a log line can be fixed without a release.
- **Enforced vs advised.** Each rule says whether the gateway *enforces* it or only *tells agents*. For example, "edits only on the hub" is advice-only today, and the Rules page shows that honestly.
- **Changes** are written to a versioned config file and appended to `rules-history.jsonl` (old, new, who, when) with one-click revert. **Agents can't change rules.** The Rules API needs the dashboard session.
- **Agent text is assembled from rules.** The MCP instructions are rendered from the rules in force. Rules › "What agents are told" shows the live text, with each sentence linked to its rule and editable.

**How "no hidden rules" stays true** (enforced in CI, not by good intentions):
- Core code reads behaviour only through `rule('id', ctx)`. A lint rule bans numeric and duration literals and policy string matches in `core/` and `machines/` outside the registry (with a short reviewed allowlist, e.g. `0`, `1`).
- Every refusal or automatic action uses a `Decision` type that requires a rule id. It can't be thrown without one.
- A coverage test fails if any rule lacks a `why`, any rule is never read, or any read names an unknown rule.
- The docs' rules reference is generated from the registry, so docs can't drift.

### 3.2 Components

| Package | Job |
|---|---|
| `core` | MCP endpoint, routing (`machine:studio`), call history, decision log, event bus |
| `rules` | registry, resolver, config file + migrations, history |
| `machines` | one adapter per OS × transport: Windows local, Windows over SSH, Mac local, Mac over SSH; later Linux/Vinegar. Each reports its **capabilities** instead of the gateway guessing |
| `features/*` | studios, open-place, test-copies, playtests (queue + scripted runs), sign-in, transfer, uploads (+ screening providers), rojo, recordings, images |
| `api` | typed, versioned HTTP + WebSocket API for the dashboard (session-token auth; MCP and admin API separated) |
| `app` | Electron shell: tray, notifications, installer, updater, secrets (safeStorage / Keychain / DPAPI) |
| `dashboard` | new SPA (Preact + Vite, small and fast), built from the screen list below |
| `companion` | the small app on other machines: pairing, updates, Mac permissions, screenshots, focus guard |

Stack: TypeScript, Node, Electron. Tauri/Rust was ruled out in Nov 2026 (memory: lightweight-resources), and the idle-resource budget from that work (~1.5 s CPU/min, ~220 MB) becomes a CI performance check.

### 3.3 Security

- The admin API needs a per-launch **session token** (set by the Electron shell). An Origin-less local process can no longer approve uploads or reveal secrets.
- **Secrets live in the OS store**, never in config files. A secret is shown in the UI as "set 2 days ago · Replace". It can't be revealed, only replaced.
- **Nothing is exposed off-box by default.** LAN, Tailscale and `tailscale serve` are opt-in rules, with the exact ports shown.
- Paired devices get a scoped token, so they can't change hub rules.

---

## 4. Productization

| Area | Plan |
|---|---|
| **No the user defaults** | Machines are named in onboarding. Roles ("hub", "runs playtests") are rules. the user's config becomes `alex.profile` imported at cut-over. Strip his account history from the screening prompt, his repo from updates, and his folders from insert roots |
| **First run** | Welcome → find Studio on this PC → sign-in check → add machines (this PC / SSH / companion app with a pairing code) → pick roles → connect an agent (live "connected" check) → optional upload account → tour of Rules. A checklist stays on Home until it's done |
| **Add machine** | SSH: host, user, key (or generate one), test the connection step by step with plain errors, install the companion. Companion: a 6-digit pairing code, no config files |
| **Installer** | Windows NSIS (per-user, no admin). Mac DMG (universal arm64 + x64). Uninstallers. No git checkout or system Node needed (Node bundled) |
| **Updates** | electron-updater from a public release feed, signature-verified, with stable and beta channels, "update now / tonight / ask me", and rollback to the previous version. The hub updates itself, and devices follow the hub |
| **Code signing** | Mac: Apple Developer ID ($99/yr) + notarization + hardened runtime, which also ends the per-Mac self-signed certificate. Windows: Azure Trusted Signing (~$10/mo) or an OV certificate. Needed before strangers install |
| **Errors** | An error catalog with codes. Each error says what happened, why (the rule if any), and what to do, plus a link. No stack traces in the UI |
| **Docs** | Getting started, Concepts (hub, machines, test copies, rules), Rules reference (generated), Troubleshooting (sign-outs, relay blocked, SSH), Privacy |
| **Tests / CI** | Unit tests per rule, adapter contract tests against a mock Studio, dashboard end-to-end tests (Playwright), PR CI on Windows + Mac, and an idle-resource budget check |
| **Config versioning** | `schemaVersion` plus ordered migrations. A backup before each one, and a visible "Migrated from v2" note. No silent imports |
| **Telemetry / privacy** | Default: **none**. Optional opt-in crash reports. Settings › Privacy lists every endpoint that data leaves to (Roblox, the screening provider, the update feed) with a switch for each. Screening providers are pluggable (off / Codex CLI / OpenAI / Anthropic / local) and need explicit consent |
| **Licensing / distribution** | Options in §8. The name should avoid leading with "Roblox" (trademark). Something like "Agent Gateway for Roblox Studio", and the icon should not trace the Studio logo. Remove the copied Community Standards text (link it instead) and add third-party notices (Rojo fork MPL-2.0, Electron, deps) |

---

## 5. Dashboard

### 5.1 Navigation

Seven tabs, one purpose each, plus two footer links:

| Tab | One purpose |
|---|---|
| **Home** | Is everything OK, where everything runs (map), what needs me |
| **Machines** | Each machine: how it's reached, its Studios, its roles, its health |
| **Playtests** | Test copies, the queue, scripted test runs, recordings |
| **Uploads** | What's waiting for approval, and what was decided |
| **Projects** | Rojo projects on the hub |
| **Activity** | Every agent call and every gateway decision, with raw logs on demand |
| **Rules** | Everything the gateway decides, editable (includes agent tools and what agents are told) |
| *Connect an agent* | Endpoint, one-click installs, "connected ✓" |
| *Settings* | You and the app: accounts and secrets, updates, privacy, data, about. **No behaviour lives here.** It all lives in Rules |

The split is **Rules = what the gateway does; Settings = who you are and app upkeep.** Today's Tools page becomes Rules › Agent tools, and the upload settings become Rules › Uploads.

**Proposed, pending the user:** fold Machines and Projects into Home, which is the map plus its List view, with an inspector on click. That leaves **5 tabs**: Home · Playtests · Uploads · Activity · Rules. The machine and project pages then live in Home's inspector and List view rather than in tabs of their own.

### 5.2 The bar each view must pass

- **3-second test:** a stranger can say what's happening and where it runs (machine, Studio, host:port).
- Labels and numbers, not sentences. "Why" opens on demand.
- No animation and no blinking. Grey when fine, amber when it's waiting on you, red when broken.
- List → select → side panel. Never everything at once.
- Each view links to the rules that shape it.

### 5.3 Screens, in review order

Mock-ups go to the user in batches, with two layout options per view and the recommended one first. Each view is co-designed with **Gemini 4 Neon** and **Fable 5.2**. Each partner drafts on its own, every draft is scored against the bar above (3-sec, little text, calm, one purpose, detail on demand, scales, spectacular), and the best of each is kept. Drafts, scores and notes are kept in `%TEMP%/rag-rebuild/` (`wf/`, `gemini/r1–r3/`, `fable/r1/`). Approved mock-ups are saved as `~/.t3/userdata/attachments/gateway-rebuild-<view>-<option>.png`.

Batch 1 result: **Home** went to Fable's map, where hosting is shown by containment (a Rojo project sits inside the machine that serves it), lines carry no colour at rest, and test copies are nested under their place. Gemini's map, with Rojo projects in their own column, is option B. **Rules** went to the Library (it opens on Key rules, with an inspector showing why, per-machine values, where the rule applies, and what agents are told), with Flows as option B.

| # | View | Batch |
|---|---|---|
| 1 | **Home** | 1 |
| 2 | **Rules** (library + rule detail) | 1 |
| 3 | Machines (list + one machine) | 2 |
| 4 | Add a machine | 2 |
| 5 | First-run onboarding | 3 |
| 6 | Connect an agent | 3 |
| 7 | Playtests (copies, queue, scripted runs, recordings) | 4 |
| 8 | Uploads (waiting + history) | 4 |
| 9 | Upload approval (one request) | 4 |
| 10 | Activity (calls, decisions, raw logs) | 5 |
| 11 | Projects (Rojo) | 5 |
| 12 | Rules › Agent tools (machine × tool grid) | 5 |
| 13 | Rules › What agents are told | 5 |
| 14 | Settings: accounts & secrets | 6 |
| 15 | Settings: updates, privacy, data, about | 6 |
| 16 | Update available / updating | 6 |
| 17 | Tray menu + notifications + badges | 7 |
| 18 | Alerts, empty, loading and error states | 7 |
| 19 | Mac permissions (companion) | 7 |

Parity: every surface in today's dashboard ([inventory-screens.md](rebuild/inventory-screens.md) §A, 21 surfaces and ~50 API routes) maps to a row above. The checklist in §6.2 tracks it.

### 5.4 The map (Home)

Home is a live map of **this PC (gateway) → links → machines → Studios**, with **Rojo projects** linked to the Studios they sync into. It's infrastructure only. the user's call (3 Dec): agents (Claude Code, Codex…) are not drawn as nodes or wired to machines. A Studio an agent is using shows a quiet "in use" tag, and who did what lives in Activity. It's modelled on T3 Code's Settings › Environments › Map (study: `rag-rebuild/t3-map-study.md`, from `apps/web/src/components/settings/EnvironmentsMap.tsx` and `environmentsMap.logic.ts`).

- **Drawing.** One SVG layer for the lines and HTML nodes on top, in fixed columns (Agents · Gateway · Machines with their Studios · Projects). The layout is a pure, tested function (data in, positions out), with no graph library. Lines are single cubic curves with level ends.
- **Links as pills on the line:** `This PC`, `SSH`, `LAN`, `Tailscale`. Parallel links between the same pair fan out 4 px apart, with their pills stacked.
- **One style table feeds both the lines and the legend.** In use: solid accent. Standby: thin grey. Offline: grey dashed. Broken: red, and only that line is red. The legend shows every state the map draws.
- **Motion:** only 150 ms fades on hover and selection, switched off under reduced motion. Nothing blinks or pulses, and a status change re-colours the map without moving anything.
- **Focus:** hovering or selecting a machine, Studio or project lights its route one hop each way and dims the rest. The selection opens the inspector (hosting, test copies, the rules that apply here, actions).
- **Scale:** machines with 4+ Studios collapse to "6 Studios · 2 active", expandable. 5+ similar machines stack into one card. Search ("Find a machine, Studio or project") dims the non-matches. There's zoom −/+/fit, and a Map / List toggle (List is the accessible, narrow-screen view of the same data).

### 5.5 Cross-machine Rojo (planned next)

Today `lib/rojo-projects.js` runs one `rojo serve` per project, bound to **127.0.0.1 on the hub**, plus a manager API on :34871. So only hub Studios can sync. The next feature lets a project on one machine sync into Studio on another.

| Link | How | Exposure | Default |
|---|---|---|---|
| **SSH tunnel** | The gateway adds `ssh -R <port>:127.0.0.1:<port>` (plus the manager port) to the machine's existing forward, like the transfer relay at :4750. The Studio plugin connects to `localhost` as it does today | none; the serve port stays on loopback | **preferred** when the machine is reached over SSH |
| **Tailscale** | `rojo serve --address <hub tailnet IP>`. The plugin connects to `<hub>.ts.net:<port>` | your tailnet | opt-in rule |
| **LAN** | `rojo serve --address <LAN IP>` | everyone on the LAN can read the source tree | opt-in rule, with a warning |
| **This PC** | today's behaviour | none | always |

- **Studio side.** Studio asks once per plugin before it allows HTTP to a non-localhost host, so the SSH tunnel also avoids that prompt. The gateway records which machines have the plugin installed, and its version.
- **Rules it adds:**
  - `rojo.links.allowed` (SSH tunnel by default; Tailscale and LAN off)
  - `rojo.projects.<p>.targets` (which machines may sync a project)
  - `rojo.connect.autoAcceptInitialSync` (today it's always on and replaces the Studio's managed folders; proposed **off** for non-hub targets)
  - `rojo.ports.range`
- **Data the map needs** (served by the API and the event stream):

```ts
Agent        { id, client: 'Claude Code'|..., connectedAt, lastCallAt, intent?, state: 'working'|'idle' }
Gateway      { host: '127.0.0.1', port: 4747, version }
Machine      { id, label, os, roles: ('hub'|'playtests'|'rojoHost')[], state: 'up'|'restarting'|'down'|'signedOut',
               lastSeen, reach: { kind: 'thisPC'|'ssh'|'companion', host?, network: 'local'|'lan'|'tailscale' } }
Studio       { id, machineId, place: { id?, name }, kind: 'user'|'testCopy', mode: 'edit'|'play'|'transition',
               heldBy?: agentId, idleSince?, closesAt? }
RojoProject  { id, name, hostMachineId, folder, port, state: 'serving'|'stopped'|'error' }
AgentRoute   { agentId, studioId, active: boolean }                    // not drawn; drives the "in use" tag + Activity
MachineLink  { machineId, transport: 'thisPC'|'ssh'|'companion', network, state: 'inUse'|'standby'|'offline' }
RojoSync     { projectId, studioId, link: 'thisPC'|'sshTunnel'|'tailscale'|'lan',
               state: 'syncing'|'standby'|'broken', lastSyncAt?, error? }
```

---

## 6. Migration: keep the user's games working

### 6.1 Where the code lives (recommendation)

**A new private repo** (`Documents/MCPs/agent-gateway`) on its own ports (5747+) and its own data folder. The live gateway can't load it, `npm run update` can't pack it, other sessions' `git add` can't sweep it in, and the history is clean for a public release later. Alternatives: a top-level `v3/` folder in this repo (safe at runtime, since `build.files` and the `test/*.test.mjs` glob both skip it, but this repo's history is full of the user's incidents); or a branch (unworkable: the shared checkout must never switch branches).

### 6.2 Parity checklist (abridged; the full list is generated from the inventories)

- [ ] Every MCP tool behaves the same (probe script `probe-all-tools` run against both)
- [ ] Routing: `machine:studio` ids, stateless calls, cached tool lists for down machines
- [ ] open_place: no double-open, launch gap, cooldown, sign-in refusal, background launch on the Mac
- [ ] Test copies: download, deliver (inline or relay), open, idle, stray and unresponsive sweeps, file cleanup
- [ ] Playtests: queue, autoPick, agent Play per machine, warm-up, ready polling, recording stop
- [ ] run_playtest with the Framework harness (as a configurable harness, not the user's paths)
- [ ] Sign-in detection and refusal, state persisted
- [ ] Transfer relay + ssh -R forwards, copy/paste/insert_instance
- [ ] Uploads: every asset type, screening, approval, accounts, history, cancel, badges/passes/products
- [ ] Rojo projects and rojo_connect
- [ ] Devices: pairing, updates, Mac permissions, screenshots, focus guard
- [ ] History, logs, saved images, recordings retention
- [ ] Doorway hold-across-restart behaviour

### 6.3 Cut-over

1. **Build side by side** on ports 5747+. Until cut-over the new gateway runs **observe-only** on the user's machines: it lists Studios and reads, but never launches, closes or plays. Two gateways launching on one machine would bring back the sign-out race, because the launch gap is per process. Launch tests use a spare machine or a test Roblox account.
2. **Import** the user's config into a `alex.profile`. The import shows a diff of every value it carries over, including the rules he'd never seen.
3. **Shadow week:** run the parity probe against both gateways daily. the user points one game's agents at :5747.
4. **Switch:** stop the old app, and the new one takes over 127.0.0.1:4747, so agents' MCP config doesn't change. The old build stays installed, and its data folder is untouched.
5. **Rollback** (one step): quit the new app and start the old one. Its config and data were never written to.

### 6.4 Phases after approval

| Phase | Scope | Gate |
|---|---|---|
| 2a | rules engine + config + migrations; machine adapters; core routing | parity probe green on a mock Studio |
| 2b | features to parity (studios, copies, playtests, sign-in, transfer, uploads, rojo) | parity probe green against a spare machine |
| 2c | dashboard from approved mock-ups | the user OKs each view live |
| 2d | onboarding, installer, updater, signing, secrets, docs | a clean-VM install by a stranger |
| 3 | the user's cut-over (§6.3) | a shadow week with no regressions |
| 4 | external beta | licensing chosen, signing in place |

---

## 7. Safety rails proposed as on-by-default

These stay on for every new install. Each is editable, with one confirmation to turn it off.

| Rail | Default | Protects |
|---|---|---|
| Gap between Studio launches (per machine) | 15 s | the Roblox session (concurrent-launch sign-out) |
| Hold Play on a new window | 30 s | Studio crashes on early Play (Mac, 4% vs 0.3%) |
| Refuse launches while signed out | on | launching into a signed-out machine |
| Every upload waits for you | on (**changed**: today's auto-approves become opt-in rules) | the Roblox account (moderation) |
| Timed-out calls are never retried | on | double edits |
| Never close a Studio with unsaved edits / a running playtest | on | the user's work |
| Never use the OS mouse, keyboard or window focus on a machine | on | people working on those machines |
| Open test copies in the background + focus guard | on (Mac) | same |
| Playtests only on machines marked "runs playtests" | on (onboarding asks which) | the user's own Studio |
| Agents can't change rules or approve uploads | on (not switchable) | the approval gate itself |
| Nothing exposed off this computer | on | the network |
| Save my Studio before a test copy | **off** by default (today it's always on) | it writes to the user's live place |

---

## 8. Decisions for the user

1. **Direction:** approve the rules-registry + new app plan above?
2. **Code location:** a new repo (recommended), a `v3/` folder, or a branch.
3. **Safety rails:** the list in §7, especially uploads waiting for you by default and save-first off.
4. **Licence:** (a) source-available with FSL-1.1 → Apache-2.0 after 2 years (recommended: users can read the code that holds their Roblox cookie, and nobody can resell it); (b) MIT/Apache open source; (c) closed and free; (d) paid licence keys.
5. **Distribution:** a public GitHub Releases feed + a simple site, with signing bought before the external beta.
6. **Mock-ups:** each batch, one view at a time.
