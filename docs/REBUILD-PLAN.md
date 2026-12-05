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

This carries over the v2 approval/reveal fix (being made in a separate thread) as a design rule:

- **A real local auth token, not an Origin check.** The admin API (approve, decline, reveal, rule changes, machine changes) needs a random per-install token. Only the Electron shell and the user's dashboard session hold it. It's stored in the OS keychain and sent as a header; requests without it are refused whatever their Origin. The MCP endpoint and the admin API are separate routers, and MCP clients never hold the admin token.
- **Secrets live in the OS keychain** (Windows Credential Manager / DPAPI via Electron `safeStorage`, macOS Keychain), never in config files. A secret is shown as "set 2 days ago · Replace". It can't be revealed, only replaced or tested.
- **Nothing is exposed off-box by default.** LAN, Tailscale and `tailscale serve` are rules, imported as the user has them today and shown with their exact ports.
- Paired devices get a scoped token, so they can't change hub rules.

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
- **Device cards group by project** (the user, 2026-12-04). Each project group holds the Rojo project if this device hosts it, then the place's Studio, then its test copies nested under the place. Test copies are named by their recorded `purpose` ("Edge cleanup verify"), never "Test copy". A project key is the place id when known, otherwise the Rojo project's name; a Rojo project syncing to another device keeps its cross-device line.
- **Scale:** machines with 4+ Studios collapse to "6 Studios · 2 active", expandable. 5+ similar machines stack into one card. Search ("Find a machine, Studio or project") dims the non-matches. There's zoom −/+/fit, and a Map / List toggle (List is the accessible, narrow-screen view of the same data).

### 5.5 Cross-machine Rojo (planned next)

Today `lib/rojo-projects.js` runs one `rojo serve` per project, bound to **127.0.0.1 on the hub**, plus a manager API on :34871. So only hub Studios can sync. The next feature lets a project on one machine sync into Studio on another.

| Link | How | Exposure | Default |
|---|---|---|---|
| **SSH tunnel** | The gateway adds `ssh -R <port>:127.0.0.1:<port>` (plus the manager port) to the machine's existing forward, like the transfer relay at :4750. The Studio plugin connects to `localhost` as it does today | none; the serve port stays on loopback | **preferred** when the machine is reached over SSH |
| **Tailscale** | Rojo stays on loopback; a gateway relay on the hub's tailnet address forwards only for the plugin secret of the machine holding the sync (built 2026-12-04). The plugin connects to `<hub>.ts.net:<port>` | your tailnet (encrypted by Tailscale) | opt-in rule |
| **LAN** | Rojo stays on loopback; the hub's relay serves TLS only, and the gateway app on a machine paired by code carries Studio's traffic to it, pinned to the hub's certificate (the user, 2026-12-04; `ROJO_LINKS_LAN_ENCRYPTED`). SSH machines use their SSH tunnel instead | only machines in the gateway, encrypted | opt-in rule |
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
Studio       { id, machineId, place: { id?, name }, project?: projectKey, kind: 'user'|'testCopy', mode: 'edit'|'play'|'transition',
               heldBy?: agentId, idleSince?, closesAt?,
               purpose?: string }   // test copies: the label the agent gave (open_test_copy `purpose`/run_playtest label), else the call's intent; recorded at open, shown as the copy's name
RojoProject  { id, name, hostMachineId, folder, port, state: 'serving'|'stopped'|'error' }
AgentRoute   { agentId, studioId, active: boolean }                    // not drawn; drives the "in use" tag + Activity
MachineLink  { machineId, transport: 'thisPC'|'ssh'|'companion', network, state: 'inUse'|'standby'|'offline' }
RojoSync     { projectId, studioId, link: 'thisPC'|'sshTunnel'|'tailscale'|'lan',
               state: 'syncing'|'standby'|'broken', lastSyncAt?, error? }
```

---

## 6. Migration: keep the user's games working

### 6.1 Where the code lives (decided 2026-12-04)

the user's call: **this repo, replacing v2**. The rollback point is the tag `v2-final` (89d5aed).

- v3 is built in **`v3/`** at the repo root. It has its own `package.json`, `node_modules`, tests, ports (5747 and up) and data folder (`%APPDATA%/agent-gateway-v3`).
- The live gateway never sees it:
  - `npm run update` packs only `build.files`.
  - Root `npm test` runs `test/*.test.mjs` only.
  - `release.yml` fires only on app paths, so pushes to `v3/**` never reach devices.
- **v2 files are never edited by the rebuild.** Other threads keep fixing v2 in place until cut-over.
- **Cut-over is one commit:** move `v3/*` to the root, delete v2, and update the `release.yml` paths. It happens only when parity is green and `gateway_status` shows nothing in flight, followed by `npm run update`.
- **Rollback:** `git revert <cut-over commit>` (or `git checkout v2-final -- .`), then `npm run update`.

### 6.2 Parity checklist (abridged; the full list is generated from the inventories)

- [ ] Every MCP tool behaves the same (probe script `probe-all-tools` run against both)
- [ ] Routing: `machine:studio` ids, stateless calls, cached tool lists for down machines
- [ ] open_place: no double-open, launch gap, cooldown, sign-in refusal, background launch on the Mac
- [ ] Test copies: download, deliver (inline or relay), open, idle, stray and unresponsive sweeps, file cleanup
- [ ] Every test copy records its purpose (agent label or intent) at open; Devices and Activity show it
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
3. **Parity probe, no shadow week** (dropped 2026-12-04): the parity gate's fixes are committed and `scripts/parity-probe.mjs` matches v2 against both gateways. What it misses is covered by the one-step rollback (step 5).
4. **Switch:** stop the old app, and the new one takes over 127.0.0.1:4747, so agents' MCP config doesn't change. The old build stays installed, and its data folder is untouched.
5. **Rollback** (one step): quit the new app and start the old one. Its config and data were never written to.

### 6.4 Phases after approval

| Phase | Scope | Gate |
|---|---|---|
| 2a | rules engine + config + migrations; machine adapters; core routing | parity probe green on a mock Studio |
| 2b | features to parity (studios, copies, playtests, sign-in, transfer, uploads, rojo) | parity probe green against a spare machine |
| 2c | dashboard from approved mock-ups | the user OKs each view live |
| 2d | onboarding, installer, updater, signing, secrets, docs | a clean-VM install by a stranger |
| 3 | the user's cut-over (§6.3, `docs/CUTOVER.md` after it; `v3/docs/CUTOVER.md` before) | parity gate green and the parity probe matching; rollback ready |
| 4 | external beta | licensing chosen, signing in place |

---

## 7. Defaults (decided 2026-12-04)

**Every default is today's behaviour. Nothing changes by default; everything becomes visible and editable.** That includes today's upload auto-approvals (clear images, non-image assets), "save my Studio before a test copy", the 10 min idle close, the 15 s launch gap, the 30 s Play hold, refusing launches while signed out, and the rest. the user's machine-specific values (hub, playtest machine, agent Play and autoPick per machine, disabled tools) come in through the import of his live config.

Rules that protect the account, machines or games are marked as **safety rails** (shield). Turning one off asks once and is recorded:

| Rail | Default (today's) | Protects |
|---|---|---|
| Gap between Studio launches (per machine) | 15 s | the Roblox session (concurrent-launch sign-out) |
| Hold Play on a new window (per machine) | 30 s | Studio crashes on early Play |
| Refuse launches while signed out | on | launching into a signed-out machine |
| Timed-out calls are never retried | on | double edits |
| Never close a Studio with unsaved edits / a running playtest | on | the user's work |
| No OS mouse, keyboard or window focus for agents | on (not a tool at all) | people working on those machines |
| Open test copies in the background + focus guard (Mac) | on | same |
| Playtests only on the playtest machine(s), no fallback | on | the user's own Studio |
| Agents can't change rules, approve uploads or read secrets | on (not switchable) | the approval gate itself |

## 8. Decisions

| # | Decision | Answer (2026-12-04) |
|---|---|---|
| 1 | Direction | **Approved.** Phase 2 started |
| 2 | Code location | **This repo, replacing v2.** `v3/` until a one-commit cut-over; `v2-final` tag for rollback |
| 3 | Defaults | **Exactly today's behaviour**, all visible and editable |
| 4 | Licence | **FSL-1.1, converting to Apache-2.0 after 2 years** |
| 5 | Home → **Devices** | One full-size column per device (Studios, test copies, Rojo projects), on a pan/zoom canvas. The gateway node is centred on top, with curved arrows labelled with their link (This PC / Tailscale / LAN / SSH). Rojo → Studio lines run between columns. No banners, and no settings on device cards or panels |
| 6 | Rules → **Settings** | One scrolling page holding every setting, app ones included. General (single-value) settings come first, then a separate **Per machine** part with one column per machine (permissions, launch and playtest values). The two kinds never share a section |
| 7 | Tabs | **Devices · Uploads · Activity**, with Settings and Connect an agent at the bottom of the sidebar. Settings opens as its own window, modelled on T3 Code's: categories on the left, a breadcrumb, calm cards, Advanced behind a disclosure, and per-machine values on each machine's page. Playtests (test copies, queue, test runs) live under Activity's feed. Add a machine is one window with Code / SSH tabs |
| 8 | Live security gap | Fixed in v2 by a separate thread; carried into v3 (§3.3) |
| 11 | Roles | No machine is labelled a "playtest machine". Taking test copies is the per-machine setting `playtests.allowed` ("Agents may open test copies here"); several machines may be on. Only the hub has a designation (badge), and changing it is locked behind `machines.hub.locked` plus a warning dialog. Every test copy records its purpose |
| 12 | Rojo | The hub isn't responsible for Rojo: any machine may host or sync (default hub-only, as today). The gateway has its own Rojo plugin (docs/rebuild/rojo-plugin.md). Leases are exclusive: one project syncs to one window. With one game open on two devices, the user picks the window in a **project picker** (Move here / Disconnect), and agents never take the sync from the user's own Studio. On Devices the sync line is Rojo red, with a "Syncing" pill and the Rojo logo; how a machine is reached shows only on the gateway arrows |
| 13 | Settings content | Only editable settings appear in the app (about 116). Internal constants live in `v3/src/constants/<area>.js`, each documented with why it has its value; there is no read-only list in the app |
| 10 | Imported approvals | Second PC keeps upload approval, as today (2026-12-04). The licensor in `v3/LICENSE` stays "CountMyBands" |
| 9 | Stack | Plain ESM JavaScript with JSDoc types, checked by `tsc --noEmit` (no build step, same as v2), Node 24 / Electron 43 |
