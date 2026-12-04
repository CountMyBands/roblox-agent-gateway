# RAG rebuild inventory: assets, reference, Electron, scripts, client, packaging, CI

Scope: `lib/assets/*`, `reference/*`, `electron/*`, `scripts/*`, `client/rag-client.mjs`, `bin/`, `package.json`, `.github/workflows/release.yml`, `config.json` (committed example), README.md, ARCHITECTURE.md, docs/DEVICES.md, plus the live runtime config/secret stores. I read the working tree as it stands, including other sessions' uncommitted edits. I didn't print any secret values.

Class key: **SAFETY-RAIL** (stops harm/loss), **TUNING** (number someone picked), **POLICY** (a behaviour decision), **AGENT-TEXT** (wording agents or users read that carries a rule), **SETUP-SPECIFIC** (his names, paths, accounts, history), **PLATFORM** (an external fact about Roblox, OS or tooling that can change), **ALREADY-CONFIGURABLE** (already a setting; noted where).

Most of `lib/assets` arrived in one bulk commit (72de798, 2026-10-19, "Commit the gateway work since the initial commit"), ported from the standalone `rbx-asset-gateway` app. `git log -S` therefore gives no per-rule history there, so the "why" column comes from code comments and memory notes. The Electron device, updater and doorway code came in with 3c6e053 (2026-10-29, "Become RAG"). Mac signing and access came in with 242c870 (2026-11-04).

---

## 1. Asset settings that already exist (`config.assets`, live in `%APPDATA%\roblox-agent-gateway\config.json`)

| ID | Rule | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| A-001 | Approval long-poll window | lib/assets/service.js:37 | 110000 ms | How long an upload call blocks before returning STILL PENDING | Kept under typical MCP client timeouts (~120 s) | ALREADY-CONFIGURABLE (assets.approvalWaitMs; dashboard) | assets.approval.waitMs |
| A-002 | Approval wait clamp | service.js:1546 | 10 s–600 s | REST /config silently clamps approvalWaitMs | Stops absurd values | TUNING (hidden clamp) | assets.approval.waitMs.{min,max} (schema bounds shown in UI) |
| A-003 | Request TTL | service.js:38; requests.js:241-253 | 24 h | Pending requests expire undecided | Stale requests must not run days later | ALREADY-CONFIGURABLE (assets.requestTtlHours) | assets.approval.ttlHours |
| A-004 | TTL clamp | service.js:1547 | 1–168 h | Silent clamp | Sanity | TUNING | schema bounds |
| A-005 | History size | service.js:39; requests.js:55 | 200 requests | requests.json keeps only the last 200 items | Keeps the file small | ALREADY-CONFIGURABLE (config only, no UI) | assets.history.maxItems |
| A-006 | Notify sound | service.js:40; electron/main.cjs:331 | true | Approval notification plays a sound | User attention | ALREADY-CONFIGURABLE | notifications.approval.sound |
| A-007 | Notify bring-to-front | service.js:40; main.cjs:338 | false | Opens the window on a new request, or else flashes the taskbar | Interrupting is opt-in | ALREADY-CONFIGURABLE | notifications.approval.bringToFront |
| A-008 | Uploads lock | service.js:41,148-151 | false | Approve records the decision but nothing goes to Roblox | Dry-run / kill switch | ALREADY-CONFIGURABLE + SAFETY-RAIL | assets.uploadsLocked |
| A-009 | Forced lock flag | service.js:139-140 | `--lock-uploads` or env STUDIO_GATEWAY_LOCK_UPLOADS=1 | Lock that the UI and API can't undo | A hard stop for tests and demos | SAFETY-RAIL (launch flag, not visible in settings) | assets.uploadsLocked.forcedBy (show the source in UI) |
| A-010 | Alpha bleed on PNGs | service.js:43,309-349 | true | Every PNG (uploads and icons) gets chipng bleeding before upload | Stops dark fringes when Roblox scales UI art | ALREADY-CONFIGURABLE | assets.images.bleedAlpha |
| A-011 | Defaults merged and saved at start | service.js:130-135 | fills missing keys and writes config | Silently persists defaults on first run | Upgrades pick up new keys | POLICY (no schema version) | config.schemaVersion + migration log |
| A-012 | shadowedBackendTools | server.js:785-787 (live config) | ["upload_image"] | Hides Roblox's own URL upload tool behind the gateway's | Every upload must go through approval | SAFETY-RAIL (config only) | tools.shadowed |

## 2. Automatic decisions (who can approve without a human)

| ID | Rule | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| A-013 | approveClear | service.js:33,1308-1312 | true | A "clear" screening verdict auto-approves and uploads images with no human | Don't stall agents on harmless art | ALREADY-CONFIGURABLE, but a POLICY default that bypasses the human | assets.autoDecide.approveClear (default false for new installs?) |
| A-014 | denyViolations | service.js:33,1314-1339 | true | "violation" auto-denies, or drops just the flagged images and lets the rest go | Protect the account | ALREADY-CONFIGURABLE | assets.autoDecide.denyViolations |
| A-015 | approveWithoutImages | service.js:33,163-168 | true | Audio, video, models, meshes, iconless passes/products and badge renames upload with NO approval | "Only images are screened; nothing to wait for" | ALREADY-CONFIGURABLE, but a hidden POLICY. Contradicts the "every upload waits for approval" wording in server instructions | assets.autoDecide.approveWithoutImages |
| A-016 | approveUnreviewable | service.js:33,166 | true | Narrower older rule: nothing to see AND nothing to play | Legacy | ALREADY-CONFIGURABLE (redundant while A-015 is on) | merge into A-015 or drop |
| A-017 | "caution" always goes to a human | service.js:1293-1294 | hard-coded | No auto-decision on caution | Caution exists for judgement calls | POLICY | assets.autoDecide.caution = human\|approve\|deny |
| A-018 | Complete coverage needed to auto-approve | service.js:1308; review.js:225-235 | every file must be a screened image of an IMAGE_KINDS type | Auto-approve only if the model saw everything | Can't vouch for unseen files | SAFETY-RAIL | (keep; explain in UI) |
| A-019 | Partial split on violation | service.js:1318-1338 | flagged images left out and the rest auto-approved if clear | Per-image exclusion instead of rejecting the whole batch | One bad image shouldn't block 49 | POLICY | assets.autoDecide.splitViolations |
| A-020 | Failed screening leaves the request pending | service.js:1356-1361 | hard-coded | An error never auto-denies; a human decides | "Must never make a request harder to approve" | SAFETY-RAIL | assets.review.onError = human\|deny |
| A-021 | Auto-approve awaited inline | service.js:1449-1452 | hard-coded | An agent gets its ids from one call when no human is needed | Avoid pointless polling | POLICY | — |
| A-022 | Blocked requests can't be approved by any path | requests.js:163-168 | hard-coded | queue.approve throws if `blocked` | Don't burn a request Roblox will refuse | SAFETY-RAIL | — |
| A-023 | Badge count "needs you" excludes screening/auto | service.js:1645-1647 | hard-coded | Tray and taskbar badge count only items that wait on a human | Badge = action needed | POLICY | — |
| A-024 | Any agent can cancel any pending request | service.js:1394-1398; requests.js:220-227 | hard-coded | No caller identity check | MCP calls are stateless | POLICY (gap) | assets.cancel.requireSameModel |
| A-025 | Local REST approve has no auth beyond Origin/Host | lib/request-guard.js:1-7 (out of scope, affects assets) | hard-coded | Any local process sending no Origin can POST /api/assets/requests/:id/approve or reveal keys | Dashboard is a local page | SAFETY gap (agents on the hub can approve their own uploads) | api.localAuth.token (require a per-install secret) |

## 3. Batching, validation and request cards (service.js)

| ID | Rule | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| A-026 | Max batch size | service.js:46,367 | 50 entries | Refuses larger batches | One card has to stay reviewable | TUNING | assets.batch.maxItems |
| A-027 | Folder upload | service.js:358-363 | every accepted file in a folder, sorted by name | `folder` arg expands to files | Convenience | POLICY | — |
| A-028 | Duplicate file in a batch refused | service.js:405-407 | case-insensitive path | Refuses the same file twice | Avoid double uploads | SAFETY-RAIL | — |
| A-029 | Name from file name | service.js:93-98 | "rusty_shovel.png" becomes "Rusty Shovel" | Default asset name | Agent convenience | POLICY | assets.naming.fromFile |
| A-030 | Meshes upload as Model | service.js:112-118 | Mesh → assetType Model, then inserted | Open Cloud Mesh type only accepts re-uploads | Roblox API limitation | PLATFORM | — |
| A-031 | Default insert parent | service.js:123,389 | game.Workspace | Where uploaded meshes are inserted | Sensible default | TUNING | assets.meshes.defaultParent |
| A-032 | Insert path resolved before upload | service.js:385-395 | hard-coded | A bad parent is refused before the permanent upload | Uploads are irreversible | SAFETY-RAIL | — |
| A-033 | Card subtitle truncation | service.js:441,580,768,873 | 120 chars | UI string cut | Card layout | TUNING | — |
| A-034 | Duplicate-content ledger banner | service.js:278-282; requests.js:279-300 | sha256 → previous asset id | Warns "already uploaded as …"; doesn't block | Avoid accidental re-uploads | POLICY | assets.ledger.blockDuplicates (warn\|block) |
| A-035 | Ledger never pruned | requests.js:281-299 | unbounded (live file 1.26 MB) | Keeps every uploaded hash | History | TUNING | assets.ledger.maxEntries |
| A-036 | One blocker blocks the batch | service.js:432-434 | hard-coded | A file over a hard limit makes the whole request unapprovable | One decision per card | POLICY | — |
| A-037 | Partial results semantics | service.js:518-530 | all failed = error; some failed = result | Agent gets per-item ok/error | Successful uploads are permanent | POLICY | — |
| A-038 | Price validation | service.js:549,829 | whole number ≥ 0 Robux | Refuses fractional or negative prices | Roblox requirement | PLATFORM | — |
| A-039 | Duplicate names in a batch refused | service.js:550 | case-insensitive | — | Roblox rejects duplicates | PLATFORM | — |
| A-040 | Existing-name check reads only 100 | roblox.js:191,195; service.js:560-569 | limit=100 / pageSize=100, no paging | A universe with >100 passes/products misses duplicates | Quick enrichment | TUNING (bug risk) | — (paginate) |
| A-041 | Passes/products go on sale at once | roblox.js:129,148 | isForSale=true | Created items are for sale immediately | Matches the dashboard flow | POLICY | assets.monetization.createOnSale |
| A-042 | Marketplace cut | roblox.js:26; service.js:890 | 30% | "Net" Robux shown on edit cards | Roblox fact | PLATFORM | roblox.marketplaceCut |
| A-043 | Immutable product warning | service.js:861 | danger banner | Commerce products can't change | Roblox rule | PLATFORM | — |
| A-044 | Free badge quota | service.js:657-662; roblox.js:202 | queried live (5/universe/UTC day per tool text) | Cost computed from the live quota and price | Spending Robux needs consent | PLATFORM | — |
| A-045 | Paid badges need explicit `paid` | service.js:651-693,713 | blocked unless paid=user\|group | Request can't be approved without a payment source | Real money | SAFETY-RAIL | assets.badges.allowPaid (off/ask) |
| A-046 | Payment source default inside the runner | service.js:719 | `PAYMENT_SOURCES[paid \|\| "user"]` | Falls back to user funds (only reached when cost 0) | — | SAFETY-RAIL (latent) | — |
| A-047 | Payment source ids | roblox.js:24 | user=1, group=2 | API enum | Roblox API | PLATFORM | — |
| A-048 | Badge description defaults to its name | service.js:647 | name | — | Roblox needs one | POLICY | — |
| A-049 | Badges created active | roblox.js:212 | isActive=true | — | — | POLICY | assets.badges.createActive |
| A-050 | Badge icons need a cookie | service.js:654; roblox.js:246-293 | .ROBLOSECURITY + CSRF | Only route to set a badge icon | Open Cloud has no badge-icon API | PLATFORM + SAFETY (full-account credential) | accounts.allowCookie |
| A-051 | Credential mismatch rule | service.js:203-205 | user place needs the same user's key | Refuses user-owned places when the active account is a different user | Open Cloud publishes only as its own user | PLATFORM | — |
| A-052 | Credentials checked only at approval | service.js:209-215 | hard-coded | Requests can be created without keys | Card is still useful | POLICY | — |
| A-053 | Unpublished place refused | service.js:232-237 | hard-coded | No place id means no request | Creator comes from the place | POLICY | — |
| A-054 | Asset notes on cards | service.js:100-106 | audio 100/month verified, 10 otherwise; video 20/day; images permanent | Shown to the user | Roblox quotas | PLATFORM (stale risk) | roblox.quotas.* (data file) |
| A-055 | Staged copies swept at start | service.js:298-308 | rmSync with maxRetries 5, retryDelay 100 ms | Removes leftover bleed copies | Antivirus holds files (Bitdefender) | TUNING | — |
| A-056 | Bleed skipped past the pixel cap | service.js:322-324 | > 8000 px side | Don't decode huge images | Card blocks them anyway | TUNING | — |
| A-057 | Dashboard history slice | service.js:1489 | 80 items | /api/assets/state returns 80 history rows | Payload size | TUNING | ui.assets.historyRows |
| A-058 | Secret reveal endpoints | service.js:1596-1611 | GET returns the raw key or cookie (logged) | Eye icon in the dashboard | Manual check | SAFETY (hub-only via request-guard) | accounts.allowReveal |
| A-059 | Cookie identity check on save | service.js:1567-1577 | calls users/authenticated | Labels the account from Roblox | Don't trust typed labels | POLICY | — |
| A-060 | Approval endpoint URL in state | service.js:1486 | `http://127.0.0.1:<port>/mcp` | Shown in the dashboard | — | TUNING | — |

## 4. Approval queue persistence (requests.js, snapshots.js)

| ID | Rule | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| A-061 | Expiry sweep interval | requests.js:30 | 60 s | Checks TTL every minute | — | TUNING | assets.approval.sweepSeconds |
| A-062 | Save debounce | requests.js:53-58 | 120 ms | Batches writes to requests.json | I/O | TUNING | — |
| A-063 | Crash mid-upload means failed | requests.js:42-49 | approved/running become failed at load | Never re-runs a possibly-done upload | Avoid duplicates | SAFETY-RAIL | — |
| A-064 | Restart means pending can't run | requests.js:183-187 | "Nothing left to run" | Runners live in memory only | Design limit | POLICY (gap) | — |
| A-065 | Only declared-editable fields change at approval | requests.js:170-174 | hard-coded | — | Prevent tampering | SAFETY-RAIL | — |
| A-066 | Drain answers waiters immediately | requests.js:140-151 | hard-coded | Long-polls return on restart | Doorway handoff | POLICY | — |
| A-067 | Media snapshot plus hash check | snapshots.js:12-41 | sha256 verify at capture and read; dir 0700, files 0600 | What was reviewed is exactly what uploads | TOCTOU safety | SAFETY-RAIL | — |
| A-068 | Snapshots never pruned | snapshots.js (no cleanup) | unbounded | Every uploaded file is copied forever | — | TUNING (disk) | assets.snapshots.retentionDays |

## 5. Media limits (media.js)

| ID | Rule | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| A-069 | Image types | media.js:12 | .png .jpg .jpeg .bmp .tga | Accepted extensions | Open Cloud types | PLATFORM | roblox.limits.image.extensions |
| A-070 | Image max pixels | media.js:12,387-389 | 8000×8000 (blocking) | Blocks approval | Roblox enforces it | PLATFORM | roblox.limits.image.maxPixels |
| A-071 | Max bytes, all types | media.js:12-16,375-381 | 20 MB (warning only) | Warns, doesn't block | A 20.87 MB audio went through in practice | PLATFORM + POLICY | roblox.limits.*.maxBytes, onExceed=warn\|block |
| A-072 | Audio types and length | media.js:13,390-392 | .mp3 .ogg .wav .flac; 7 min (blocking) | — | Roblox limit | PLATFORM | roblox.limits.audio.* |
| A-073 | Video types, length, size | media.js:14,393-395 | .mp4 .mov; 5 min; 4096×2160 (blocking) | — | Roblox limit | PLATFORM | roblox.limits.video.* |
| A-074 | Model types | media.js:15 | .fbx .gltf .glb .rbxm .rbxmx | — | Open Cloud | PLATFORM | roblox.limits.model.extensions |
| A-075 | Animation types | media.js:16 | .rbxm .rbxmx | — | Only round-trippable formats | PLATFORM | — |
| A-076 | Previewable types | media.js:28 | png jpg bmp mp3 ogg wav flac mp4 mov | Inline preview in the card | Browser support | PLATFORM | — |
| A-077 | Unreadable header is a warning | media.js:365-367 | warning, not blocker | — | Let Roblox be the judge | POLICY | — |
| A-078 | MP3 without Xing gets an estimate | media.js:396-398 | CBR estimate, warning | — | — | TUNING | — |
| A-079 | Probe windows | media.js:195,220,274 | ogg tail 64 KB; mp3 scan 64 KB; mp4 depth 6 | Header-only probing | No full decode | TUNING | — |

## 6. Screening (review.js, reference/)

| ID | Rule | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| A-080 | Screening on by default | review.js:22 | enabled: true | Every request with an image is screened | Account was terminated once (prompt) | ALREADY-CONFIGURABLE | assets.review.enabled |
| A-081 | Reviewer is the Codex CLI | review.js:23,258-270 | command "codex" (`codex exec`) | Only OpenAI Codex is supported | Built around the user's Codex subscription | POLICY / vendor lock | assets.review.provider (codex\|anthropic\|openai-api\|none) |
| A-082 | Primary model | review.js:24 | gpt-5.6-luna | Screening model | Picked by the user | ALREADY-CONFIGURABLE (SETUP-SPECIFIC default) | assets.review.model |
| A-083 | Fallback model | review.js:28 | gpt-reserve | Used when the first model's usage is spent | Screening must not silently stop | ALREADY-CONFIGURABLE (SETUP-SPECIFIC default) | assets.review.fallbackModel |
| A-084 | Effort | review.js:29 | max (live: xhigh) | Reasoning effort passed to codex | Thoroughness | ALREADY-CONFIGURABLE | assets.review.effort |
| A-085 | Per-call timeout | review.js:30 | 600000 ms | Kills codex | Hung CLI | ALREADY-CONFIGURABLE | assets.review.timeoutMs |
| A-086 | Timeout bounds | review.js:44; service.js:1538-1543 | 30 s – 30 min | Validation | Sanity | TUNING | schema bounds |
| A-087 | Effort list | review.js:43 | minimal…max | Allowed values | Codex CLI values | PLATFORM | — |
| A-088 | Model-name whitelist regex | review.js:35 | `[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}` | Blocks shell injection via cmd.exe | Security | SAFETY-RAIL | — |
| A-089 | Fallback trigger | review.js:49-55 | fall back on anything except local failures (not found, timeout, no prompt, can't run) | Inverted error list | Can't enumerate quota errors | POLICY | assets.review.fallbackOn |
| A-090 | Images per call | review.js:211,385 | 12 | Batches over 12 are split into calls | Codex attachment limit | PLATFORM/TUNING | assets.review.maxImagesPerCall |
| A-091 | Chunks run sequentially | review.js:390 | one call at a time | — | Usage limits | TUNING | assets.review.parallelCalls |
| A-092 | Viewable types | review.js:210 | png jpg jpeg webp gif | BMP/TGA never screened, so they always need a human | Codex input formats | PLATFORM | — |
| A-093 | IMAGE_KINDS for coverage | review.js:223 | Images, Gamepasses, Gamepass edits, Products, Product edits, Badges | Request types whose files are all images | — | POLICY | — |
| A-094 | Worst verdict wins | review.js:322-323,357 | clear<caution<violation | Merge rule | Conservative | POLICY | — |
| A-095 | Per-image verdicts discarded if inconsistent | review.js:329-341 | null, so judged as one batch | Never loosens | Safety | SAFETY-RAIL | — |
| A-096 | Output schema fixed in code | review.js:60-104 | verdict/summary/worstCase/concerns/images | Prompt prose can't change it | Parseable verdicts | POLICY | — |
| A-097 | Text never screened | review.js:1-4; prompt:8-10 | images only | Titles and descriptions aren't sent | "Produced noise" | POLICY | assets.review.includeText |
| A-098 | Prompt file | review.js:111; reference/screening-prompt.md | read from the app folder, hot-reloaded on mtime | Editable without code | Tunable | ALREADY-CONFIGURABLE (file inside app.asar when packaged, so effectively not editable) | assets.review.promptPath (userData override) |
| A-099 | Standards file | review.js:110; reference/community-standards.md | saved copy of about.roblox.com/community-standards | Fed verbatim | Model needs the standards | PLATFORM (stale; Roblox copyright) | assets.review.standardsPath + refresh |
| A-100 | Missing prompt refuses screening | review.js:150-158 | throws PromptError | No verdict from nothing | Safety | SAFETY-RAIL | — |
| A-101 | Prompt persona and history | screening-prompt.md:23 | "account has already been terminated once" | Makes the model strict | the user's own account history | SETUP-SPECIFIC + AGENT-TEXT | prompt template variable / remove |
| A-102 | Strictness rules | screening-prompt.md:31-49 | decode letter groups, worst reading, unsure means caution | Grading policy | Moderation reads to a stranger | POLICY (editable file) | assets.review.strictness preset |
| A-103 | Codex well-known path | review.js:166-168 | %LOCALAPPDATA%\OpenAI\Codex\bin\codex.exe | Finds codex off PATH | Windows .cmd shims | PLATFORM | assets.review.command (absolute) |
| A-104 | node_modules/.bin searched last | review.js:188-192 | hard-coded | Avoids stale local shims | Bug fix | TUNING | — |
| A-105 | Env stripped for the child | review.js:240-246 | ELECTRON_RUN_AS_NODE, ELECTRON_NO_ATTACH_CONSOLE, NODE_OPTIONS, CODEX_CLI_PATH | — | Electron env breaks the CLI | PLATFORM | — |
| A-106 | Codex sandbox flags | review.js:258-270 | --ephemeral --skip-git-repo-check -s read-only --color never | No session persisted, read-only | Least privilege | SAFETY-RAIL | — |
| A-107 | Temp dir prefix | review.js:253 | studio-gateway-review- | — | Old product name | SETUP-SPECIFIC (legacy name) | — |
| A-108 | Images leave the machine to OpenAI | review.js:269 | `-i <image>` | Artwork is sent to OpenAI via the user's Codex login | Screening | POLICY (privacy disclosure needed) | assets.review.consent |
| A-109 | "none found" filter | review.js:358 | regex | Drops empty worst cases | — | TUNING | — |

## 7. Accounts and credentials (accounts.js, attribution.js)

| ID | Rule | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| A-110 | Key scopes | accounts.js:21-32 | image, audio, video, model, animation, gamepass, product, badge, place | Keys tagged by use | Open Cloud keys are scoped | POLICY | — |
| A-111 | Request type to key use | accounts.js:35-48 | Meshes→model, edits→same | — | — | POLICY | — |
| A-112 | Key choice | accounts.js:149-155 | scoped, then general (no uses), then legacy apiKey | Which key signs | — | POLICY | — |
| A-113 | One active account | accounts.js:10-12,80-90 | the active account uploads | Global, not per-project | Simplicity | POLICY | accounts.perProject |
| A-114 | First account becomes active | accounts.js:135,143 | auto | — | — | POLICY | — |
| A-115 | Secrets stored plaintext, mode 0600 | accounts.js:71-74 | JSON file | 0600 has no effect on Windows ACLs | — | SAFETY gap | secrets.backend (safeStorage/keychain/DPAPI) |
| A-116 | Blank field keeps the secret | accounts.js:92-130 | hard-coded | Form semantics | UX | POLICY | — |
| A-117 | Quote stripping on paste | accounts.js:107 | strips surrounding quotes | — | Pasted .env values | TUNING | — |
| A-118 | Account migrations | accounts.js:187-210 | creator→userId; apiKey→keys[] | Silent upgrade on load | Old shapes | POLICY (no version) | config.schemaVersion |
| A-119 | Attribution line | attribution.js:24-28 | "Uploaded in an automation by <model>" | Appended to every description; agent copies stripped | Disclosure; can't be forged | POLICY + AGENT-TEXT | assets.attribution.template / enabled |
| A-120 | Model name 2–60 chars, single line | attribution.js:9-17 | — | Validation | — | TUNING | — |
| A-121 | `model` argument required | service.js:949; attribution.js:9 | example "Claude Opus 5" | Every upload must name the model | Attribution | POLICY | — |

## 8. Roblox API client (roblox.js)

| ID | Rule | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| A-122 | Endpoint constants | roblox.js:13-22 | apis/badges/publish/auth.roblox.com paths | All write calls | Open Cloud and legacy APIs | PLATFORM | roblox.endpoints (advanced) |
| A-123 | Default call timeout | roblox.js:57 | 60 s | Every call | — | TUNING | roblox.http.timeoutMs |
| A-124 | Upload POST timeout | roblox.js:116 | 5 min | Multipart upload | Large files | TUNING | roblox.upload.timeoutMs |
| A-125 | Operation poll | roblox.js:78-95 | every 2 s, give up after 5 min | Waits for the asset id | Async processing | TUNING | roblox.upload.pollMs / pollTimeoutMs |
| A-126 | Enrichment timeouts | roblox.js:179,191,195,202,232,298-347 | 15 s (badge list 20 s) | Card lookups; failures are soft | Card must render | TUNING | roblox.lookup.timeoutMs |
| A-127 | Badge icon timeout | roblox.js:279 | 120 s | — | — | TUNING | — |
| A-128 | CSRF harvested via logout | roblox.js:22,249-258 | POST auth.roblox.com/v2/logout | Gets the X-CSRF-TOKEN (doesn't log out without a token) | Legacy CSRF pattern | PLATFORM (fragile) | — |
| A-129 | Retry once on a rotated CSRF | roblox.js:282-286 | 1 retry | — | Token rotation | TUNING | — |
| A-130 | No retries on uploads | roblox.js:57-71 | none | One failure = item failed | Avoid duplicates | SAFETY-RAIL | roblox.upload.retries (default 0) |
| A-131 | Spoofed User-Agent | roblox.js:252,273,317 | "Mozilla/5.0" | Cookie endpoints | Roblox rejects odd UAs | PLATFORM | — |
| A-132 | Badge icon always image/png | roblox.js:264 | Content-Type image/png | Even for .jpg | Shortcut | TUNING (bug) | — |
| A-133 | Error body excerpt | roblox.js:67,290 | 300 / 200 chars | Error text length | — | TUNING | — |
| A-134 | Avatar headshot cache | roblox.js:328-340 | 6 h hit / 5 min miss | Dashboard avatars | Cut polling (2026-11-18 "lightweight") | TUNING | — |
| A-135 | Thumbnail sizes | roblox.js:302,306,335,343 | 128 / 150 / 48 px | Card images | — | TUNING | — |

## 9. Agent-facing text that carries rules (service.js tool descriptions and outcomes)

| ID | Rule | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| A-136 | Approval contract text | service.js:951 | "blocks until decided; on STILL PENDING poll… never resend… cancel_asset_request" | Agent behaviour | Prevent duplicate requests | AGENT-TEXT | agentText.assets.approval |
| A-137 | Self-fix-and-resend instruction | service.js:955-956,1226,1252 | "edit each one… upload it again yourself… without asking the user first" | Agents re-upload declined art on their own | Keep agents autonomous | AGENT-TEXT + POLICY (hidden; a stranger may want "ask me") | assets.onDecline.agentAction = selfFix\|askUser\|stop |
| A-138 | "Include unflagged as they are" | service.js:1253 | — | — | — | AGENT-TEXT | — |
| A-139 | Limits restated in tool text | service.js:1016-1036 | 8000×8000, 20 MB, 7 min, 5 min, 4096×2160, 20/day | Duplicates of media.js | — | AGENT-TEXT (drift risk) | generate from roblox.limits |
| A-140 | Badge tool text | service.js:1105 | "5 per universe per UTC day are free… ask the user first" | Spending guidance | — | AGENT-TEXT + PLATFORM | — |
| A-141 | Icon recommendation | service.js:1001,1054,1081 | "512x512 recommended" | — | Roblox guidance | AGENT-TEXT | — |
| A-142 | Restart-failure note | requests.js:46 | "check Roblox before retrying" | — | — | AGENT-TEXT | — |
| A-143 | Credential problem text points at "Settings > Accounts" | service.js:213,220,1385 | UI path | — | — | AGENT-TEXT | — |
| A-144 | Robux formatting | service.js:88 | en-US locale | — | — | TUNING (i18n) | ui.locale |
| A-145 | Model example in schema | service.js:949,1177 | 'Claude Opus 5' | — | — | AGENT-TEXT | — |

## 10. Legacy migrations (migrate.js, main.cjs, scripts)

| ID | Rule | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| A-146 | Import from the standalone asset gateway | lib/assets/migrate.js:14-19,36-101 | %APPDATA%\rbx-asset-gateway and ../rbx-asset-gateway | Copies accounts (keys and cookies), ledger, snapshots, history and config once | the user's old app | SETUP-SPECIFIC | drop, or migrations.importFrom (explicit) |
| A-147 | Import runs only without accounts.json | migrate.js:37 | auto, silent | A stranger with a folder of that name gets its secrets pulled in | — | SAFETY (surprise) | — |
| A-148 | Imported config keys | migrate.js:12 | approvalWaitMs … uploadsLocked | — | — | POLICY | — |
| A-149 | Imported pending becomes expired | migrate.js:376-383 | — | — | Runners don't survive | SAFETY-RAIL | — |
| A-150 | Skip-import env | server.js:2776 | STUDIO_GATEWAY_SKIP_IMPORT=1 | Tests | — | ALREADY-CONFIGURABLE (env) | — |
| A-151 | Data folder rename | electron/main.cjs:24-50 | %APPDATA%\studio-mcp-gateway → roblox-agent-gateway | Moves state on first packaged run | Renamed 2026-10-29 | SETUP-SPECIFIC (legacy) | drop in v3 |
| A-152 | Legacy startup shortcut removal | scripts/install-startup.ps1:13-16 | "Studio MCP Gateway.lnk" | — | Old name | SETUP-SPECIFIC | drop |
| A-153 | Legacy env names | main.cjs:144,151,305-310 | STUDIO_GATEWAY_* | Env interface | Old name | SETUP-SPECIFIC (naming) | RAG_* aliases |

## 11. Electron app: startup, data folder, doorway

| ID | Rule | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| A-154 | GPU off | main.cjs:14-16 | disableHardwareAcceleration() | Software rendering | Saves ~200 MB (2026-11-18) | TUNING | app.gpu |
| A-155 | `--hidden` start | main.cjs:13,735,782 | no window at launch | Login starts go to the tray | — | POLICY | app.startHidden |
| A-156 | Lifecycle flags | main.cjs:17-22,96-103 | --restart / --stop / --quit via second instance | Control a running app | `npm run update` | POLICY | — |
| A-157 | Single instance | main.cjs:71,93-95 | requestSingleInstanceLock | Second launch focuses the window | — | POLICY | — |
| A-158 | Dev data root = repo checkout | main.cjs:111-114 | appRoot when unpackaged | Dev runs write secrets into the repo folder (gitignored) | Legacy | POLICY (risk) | app.dataDir |
| A-159 | Packaged data root | main.cjs:113 | %APPDATA%\roblox-agent-gateway (userData) | — | Electron default | PLATFORM | app.dataDir |
| A-160 | First run copies the committed config | main.cjs:116-119 | config.json from the app | Seed config | — | POLICY (no wizard) | onboarding |
| A-161 | Default port | main.cjs:122 | 4747 | Public MCP/dashboard port | — | ALREADY-CONFIGURABLE (config.port) | server.port |
| A-162 | Derived ports | main.cjs:123,130-131 | relay = port+3 (4750); gateway internal = port+1; relay upstream = relay+1 | Hidden arithmetic | Doorway fronting | TUNING (partly doorway.gatewayPort/relayPort) | doorway.ports.* explicit |
| A-163 | Doorway hold | main.cjs:132 | 120 s (doorway.holdSeconds) | Holds agent requests during restart | Restarts invisible to agents | ALREADY-CONFIGURABLE (config only) | doorway.holdSeconds |
| A-164 | Doorway enabled | main.cjs:126 | true unless doorway.enabled=false | — | — | ALREADY-CONFIGURABLE | doorway.enabled |
| A-165 | Doorway needs system Node | main.cjs:148-156,219-220 | PATH, STUDIO_GATEWAY_NODE, Program Files\nodejs, /usr/local/bin, /opt/homebrew/bin | Without Node there's no doorway | Can't replace a running exe | PLATFORM (install assumption) | doorway.nodePath / bundle node |
| A-166 | Doorway version = sha256(source)[:12] | main.cjs:201 | — | Replaces an outdated doorway | — | POLICY | — |
| A-167 | Doorway timing | main.cjs:173,192,238 | health 1.5 s; stop wait 15 s; start wait 8 s | — | — | TUNING | — |
| A-168 | Env stripped for the doorway | main.cjs:144 | list | — | — | PLATFORM | — |
| A-169 | Gateway answer wait | main.cjs:284-292 | 15 s, every 250 ms | Startup | — | TUNING | — |
| A-170 | Local request timeout | main.cjs:248-262 | 2.5 s | Tray and status calls | — | TUNING | — |
| A-171 | /api/tray fallback | main.cjs:271-278 | 404 → /api/status | Old hubs | Compat | POLICY | — |
| A-172 | Startup failure means quit | main.cjs:784-787 | app.quit() + log | No error dialog | — | POLICY (UX gap) | — |
| A-173 | AppUserModelId | main.cjs:771 | com.robloxagentgateway.app | Windows identity | — | PLATFORM (branding) | build.appId |

## 12. Electron app: window, tray, badges, notifications, quit

| ID | Rule | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| A-174 | Window size | main.cjs:517-521 | 1240×820, min 940×620 | — | — | TUNING | ui.window.size (remember last) |
| A-175 | Window chrome | main.cjs:522-531 | title, bg #18191e, auto-hide menu, sandboxed | — | — | TUNING | ui.theme |
| A-176 | Close destroys the window | main.cjs:501-503,552 | no hide, full destroy | Frees renderer memory | Lightweight (2026-11-18) | POLICY | ui.window.closeAction |
| A-177 | Closing all windows keeps running | main.cjs:790 | noop | App lives in the tray | Gateway must stay up | POLICY | app.quitOnWindowClose |
| A-178 | Quit always drains | main.cjs:791-795,623-645 | before-quit is cancelled and drains first | — | Don't cut calls | SAFETY-RAIL | — |
| A-179 | Forced exit after quit | main.cjs:644 | 3 s | Avoids a hung process | SIGTERM/Quit & Reopen bug | TUNING | — |
| A-180 | External links open in the browser | main.cjs:534-537 | http(s) only | — | Security | SAFETY-RAIL | — |
| A-181 | Navigation locked to origin | main.cjs:538-540 | — | — | Security | SAFETY-RAIL | — |
| A-182 | Load-failure retry | main.cjs:541-550 | 1 s hub / 5 s device | Reloads the dashboard | Hub restarting | TUNING | — |
| A-183 | Tray poll | main.cjs:610 | 5 s | Status, badge, tooltip | — | TUNING | ui.tray.pollSeconds |
| A-184 | Tray state rule | main.cjs:575-584 | all connected=good; some=warning; none=critical; none enabled=off | Icon colour | — | POLICY | — |
| A-185 | State colours | main.cjs:354; scripts/generate-icons.mjs:11-14 | #0ca30c / #fab219 / #d03b3b / #898781 | — | — | TUNING | ui.theme |
| A-186 | Badge priority | main.cjs:378-392 | signed-out Studio beats pending approvals | One badge | Nothing works signed out | POLICY | ui.badge.priority |
| A-187 | Taskbar overlay / dock badge | main.cjs:426-432 | Windows overlay icon; Mac dock count or "!" | — | — | POLICY | ui.badge.enabled |
| A-188 | Tooltip length | main.cjs:565,595 | 127 chars | Windows limit | OS | PLATFORM | — |
| A-189 | Approval notification | main.cjs:322-341 | "Approval needed", urgency critical, flashes the frame | Always on | "The one thing worth interrupting for" | POLICY (no off switch except sound) | notifications.approval.enabled |
| A-190 | Sign-in notification | main.cjs:405-420 | "Sign in needed", critical, flash | On each newly signed-out machine | Sign-out kills launches | POLICY | notifications.signIn.enabled |
| A-191 | Device approval notification | main.cjs:596-599 | when the count rises | Devices learn by polling | — | POLICY | notifications.approval.onDevices |
| A-192 | Tray menu items | main.cjs:457-499 | Restart Gateway, Restart All Backends, Launch at Login, Quit | — | — | POLICY | — |
| A-193 | Launch at Login packaged-only | main.cjs:434-447,491-495 | `--hidden`; disabled in dev | Avoids "Electron" in Startup apps | Task Manager naming | POLICY | app.launchAtLogin |
| A-194 | Launch at Login default | main.cjs (none) | off until ticked; NSIS doesn't set it | — | — | POLICY | onboarding |
| A-195 | Mac app menu | main.cjs:763-767 | app/edit/view/window | Copy/paste works | macOS | PLATFORM | — |
| A-196 | Fallback tray icon | main.cjs:343-346 | SVG dot, 20 px | Missing art | — | TUNING | — |
| A-197 | Notification strings English | main.cjs:329-330,411-412,757 | — | — | — | TUNING (i18n) | ui.locale |

## 13. Electron device mode

| ID | Rule | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| A-198 | Device mode trigger | main.cjs:52-65 | device.json with hubUrl, device, token (or RAG_DEVICE_CONFIG) | No gateway runs; the window shows the hub | One hub, many devices | POLICY | app.mode = hub\|device (explicit) |
| A-199 | Token injected into every request to the hub | main.cjs:729-733 | Authorization: Bearer on all hub origins | — | Hub auth | SAFETY-RAIL | — |
| A-200 | Hub origin probe | main.cjs:681-701 | /api/devices, 2.5 s each, routes order (LAN before Tailscale) | Picks a reachable hub | Home vs away | TUNING | devices.routes.order |
| A-201 | Origin re-pick | main.cjs:740-745 | every 2 min, only when the window isn't focused | Moves back to LAN | No reload mid-use | TUNING | devices.recheckMinutes |
| A-202 | Device update method | main.cjs:664-671 | check 500 ms after the hub asks | Hub "Update now" | — | POLICY | — |
| A-203 | client.json reset on token change | main.cjs:649-658 | pinned routes from device.json | — | — | POLICY | — |
| A-204 | Hub never self-updates | DEVICES.md:118-122 | `npm run update` only | The hub is a dev checkout | the user edits code there | POLICY (product gap) | updates.hub.enabled |

## 14. Updater (electron/updater.cjs)

| ID | Rule | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| A-205 | First check delay / interval | updater.cjs:174-177 | 60 s, then every 15 min | Device app update checks | — | TUNING | updates.device.checkMinutes |
| A-206 | Source = the hub only | updater.cjs:121-139 | /api/updates on the hub | Devices never hit GitHub | Repo is private | POLICY | updates.source = hub\|github\|url |
| A-207 | Packaged only | updater.cjs:122 | — | — | — | POLICY | — |
| A-208 | Version compare | updater.cjs:17-22 | x.y.z only, no prerelease | — | — | POLICY | updates.channel |
| A-209 | Platform key | updater.cjs:13 | `${platform}-${arch}` | Asset match | — | PLATFORM | — |
| A-210 | SHA-256 verify | updater.cjs:137-143 | must match latest.json | Integrity (no signature check) | — | SAFETY-RAIL (integrity, not authenticity) | updates.requireSignature |
| A-211 | Timeouts | updater.cjs:25,125,138 | exec 5 min; meta 15 s; download 30 min | — | — | TUNING | — |
| A-212 | Unpack tools | updater.cjs:149-150 | ditto (Mac), tar (Win) | — | — | PLATFORM | — |
| A-213 | Mac swap | updater.cjs:68-88 | mv to .old, ditto, re-sign, open; rollback on failure | In-place bundle replace | — | SAFETY-RAIL | — |
| A-214 | Windows swap | updater.cjs:89-97 | robocopy /MIR /R:5 /W:2, 1 s settle, no rollback | In-place folder replace | — | POLICY (no rollback) | — |
| A-215 | PowerShell ExecutionPolicy Bypass | updater.cjs:108-109 | -ExecutionPolicy Bypass, hidden window relay | Runs the swap script | Detached PS doesn't run | PLATFORM (AV-sensitive) | — |
| A-216 | Auto-install without asking | updater.cjs:121-162 | downloads and quits | Silent update | Keep devices current | POLICY | updates.device.mode = auto\|notify\|off |

## 15. Mac signing (electron/mac-signing.cjs, electron/mac/sign-app.sh)

| ID | Rule | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| A-217 | Self-sign at start | mac-signing.cjs:85-109 | re-signs and relaunches if ad-hoc | Keeps TCC grants across updates | Ad-hoc cdhash changes every build | POLICY / PLATFORM | mac.signing.mode = local\|developerId\|none |
| A-218 | Retry window | mac-signing.cjs:15 | 30 min per build | Avoids a restart loop | — | TUNING | — |
| A-219 | codesign query timeout | mac-signing.cjs:39 | 20 s | — | — | TUNING | — |
| A-220 | Reopen hidden after re-sign | mac-signing.cjs:78 | `open … --args --hidden` | — | — | POLICY | — |
| A-221 | Cert CN | sign-app.sh:27 | "Roblox Agent Gateway Local Signing" | Identity name | — | PLATFORM (branding) | — |
| A-222 | Cert params | sign-app.sh:51 | RSA 2048, 7300 days | — | — | TUNING | — |
| A-223 | Transient p12 password | sign-app.sh:52,57 | "rag" | Temp file in mktemp dir | — | SAFETY (low; temp) | — |
| A-224 | Keychain password beside the keychain | sign-app.sh:25,37 | random 24 bytes hex in `signing/keychain-password` | — | Unattended signing | SAFETY (plaintext) | — |
| A-225 | Keychain never auto-locks | sign-app.sh:55 | set-keychain-settings | — | — | SAFETY trade-off | — |
| A-226 | Temporarily added to the search list | sign-app.sh:61-67 | then restored | codesign lookup | — | PLATFORM | — |
| A-227 | --deep signing | sign-app.sh:64 | deprecated flag | — | — | PLATFORM | — |

## 16. Mac access and permissions (electron/mac-access.cjs, permissions.html)

| ID | Rule | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| A-228 | TCC pane URLs | mac-access.cjs:23-26 | x-apple.systempreferences …Privacy_ScreenCapture / Privacy_Accessibility | Open Settings | — | PLATFORM | — |
| A-229 | Permissions window at every start until granted | mac-access.cjs:143-151 | shown and steals focus (`app.focus({steal:true})`, :124) | Onboarding nag | Grants needed for screenshots and focus guard | POLICY (conflicts with "never steal the Mac's focus") | mac.permissions.promptAtStart |
| A-230 | Screenshot PNG→JPEG threshold | mac-access.cjs:28,189-193 | 4 MB; JPEG q80, max 2560 px | Fits a device message | Message size | TUNING | mac.capture.* |
| A-231 | Tool timeouts | mac-access.cjs:30-32,63,91,181 | 30 s default, 10 s permissions, 60 s request; 16 MB buffer | — | — | TUNING | — |
| A-232 | Focus guard always on | mac-access.cjs:205-249 | `rag-mac-control keep-back` for the app's lifetime | Hands the front back when a test copy steals it | the user works on the Mac (no-os-input-on-mac) | SETUP-SPECIFIC POLICY | mac.focusGuard.enabled |
| A-233 | Focus guard backoff | mac-access.cjs:237-238 | 2 s·2^n, cap 5 min; reset after 60 s up | — | — | TUNING | — |
| A-234 | Permissions window size | mac-access.cjs:110-121 | 620×660, fixed | — | — | TUNING | — |
| A-235 | Permissions refresh | permissions.html:96 | every 2 s | — | — | TUNING | — |
| A-236 | Stale Accessibility text | permissions.html:49 | "Mouse and keyboard input into Studio menus" | Wrong since input was removed 2026-11-08; now it's for the focus guard | — | AGENT-TEXT (stale) | — |
| A-237 | "Not needed any more" note | permissions.html:55 | RAG Screen Recorder, sshd-keygen-wrapper | Cleanup advice from the user's own migration | — | SETUP-SPECIFIC | drop |
| A-238 | Bundled tool location | mac-access.cjs:57-59; package.json:85-94 | Contents/MacOS/rag-mac-control | TCC attribution to the app | One app in System Settings | PLATFORM | — |

## 17. RAG client (client/rag-client.mjs)

| ID | Rule | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| A-239 | Client and protocol version | rag-client.mjs:19-20 | 0.2.0 / 1 | Hello | Compat | POLICY | — |
| A-240 | Config dir | rag-client.mjs:22 | ~/.rag (RAG_CLIENT_HOME) | Token and routes | — | ALREADY-CONFIGURABLE (env) | client.home |
| A-241 | `info` exposes host details | rag-client.mjs:48-64 | hostname, username, CPU, RAM, uptime | Sent to the hub | Diagnostics | POLICY (privacy) | client.shareSystemInfo |
| A-242 | Route open timeout | rag-client.mjs:195-197 | 5 s | Fast LAN failover | Away from home | TUNING | client.connectTimeoutMs |
| A-243 | Better-route probe | rag-client.mjs:173-180,208-218 | every 2 min, 3 s probe | Moves up to the LAN | — | TUNING | client.upgradeCheckMinutes |
| A-244 | Heartbeat watchdog | rag-client.mjs:205-207 | hub heartbeatMs (default 15 s) ×3 | Drops dead sockets | — | TUNING | — |
| A-245 | Reconnect backoff | rag-client.mjs:262,289,299 | 1 s → 30 s; reset after 30 s up | — | — | TUNING | — |
| A-246 | Failure pause (app) | rag-client.mjs:252-256 | 30 s | Unpaired/rejected retry | — | TUNING | — |
| A-247 | Pinned routes kept | rag-client.mjs:99-103 | hard-coded | device.json routes survive the hub's list | — | POLICY | — |
| A-248 | Token stored plaintext 0600 | rag-client.mjs:31-36 | client.json | — | — | SAFETY gap (Windows ACL) | secrets.backend |
| A-249 | Runtime requirement | rag-client.mjs:258-261 | Node 22+ or Bun (WebSocket) | — | — | PLATFORM | — |

## 18. Scripts

| ID | Rule | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| A-250 | App and data names | scripts/install-device.mjs:20-22 | "Roblox Agent Gateway", roblox-agent-gateway, com.robloxagentgateway.app | Duplicated constants | — | PLATFORM (branding) | product.* single source |
| A-251 | Mac build sources list | install-device.mjs:24 | package.json … reference | Tarred to the Mac | Mac builds its own app | POLICY | — |
| A-252 | Hub config lookup | install-device.mjs:35-43 | APPDATA roblox-agent-gateway, studio-mcp-gateway, data/, repo config | — | — | SETUP-SPECIFIC (legacy) | — |
| A-253 | SSH reuse assumption | install-device.mjs:51,182 | backend args minus the last one = ssh target | Install rides the StudioMCP SSH line | — | POLICY (fragile) | devices.<name>.ssh |
| A-254 | SSH timeout | install-device.mjs:49 | 30 min | — | First Mac build | TUNING | — |
| A-255 | Windows install path | install-device.mjs:96-121 | %LOCALAPPDATA%\Programs\Roblox Agent Gateway; Programs + Startup shortcuts; kills the running app (-Force) | Remote install | — | POLICY | — |
| A-256 | Start via scheduled task | install-device.mjs:113-120 | temporary interactive task, 5 s | Runs in the user's session | SSH session isn't interactive | PLATFORM | — |
| A-257 | Mac PATH assumption | install-device.mjs:128 | /usr/local/bin, /opt/homebrew/bin | Finds node and npm | Homebrew | PLATFORM | — |
| A-258 | Mac build dir | install-device.mjs:129 | ~/.rag/build (node_modules cached) | — | — | TUNING | — |
| A-259 | Mac arm64 only | install-device.mjs:135; package.json:75-84; release.yml:102 | --arm64 | Intel Macs unsupported | the user's Mac is Apple silicon | SETUP-SPECIFIC / PLATFORM | build.mac.arch |
| A-260 | Mac install location | install-device.mjs:158 | /Applications or ~/Applications | — | — | POLICY | — |
| A-261 | Mac quit wait | install-device.mjs:154-157 | 10 × 1 s, then pkill | — | — | TUNING | — |
| A-262 | LaunchAgent login item | install-device.mjs:139-147,167-170 | RunAtLoad, Aqua, --hidden | Auto-start on Mac | — | POLICY | app.launchAtLogin |
| A-263 | Connect wait | install-device.mjs:199-207 | 60 × 2 s | — | — | TUNING | — |
| A-264 | Pairing API | install-device.mjs:78-83 | POST 127.0.0.1:<port>/api/devices/<name>/pair | Token issuance | Hub-local only | SAFETY-RAIL | — |
| A-265 | `npm run update` Windows-only | scripts/update.mjs:22-25 | — | Hub deploy | Hub is Windows | SETUP-SPECIFIC / PLATFORM | — |
| A-266 | Packed exe path | update.mjs:18-19 | dist\win-unpacked\Roblox Agent Gateway.exe | The hub runs from the repo's dist | Dev-checkout hub | POLICY (product gap) | — |
| A-267 | Stop deadline | update.mjs:75 | 150 s (drain is 90 s) | — | — | TUNING | — |
| A-268 | Port discovery | update.mjs:54-60 | APPDATA paths, then repo, default 4747 | — | — | TUNING | — |
| A-269 | Kills Rojo from dist | update.mjs:89-99 | taskkill /T /F | Lets the build replace rojo.exe | — | POLICY | — |
| A-270 | Build stamps | update.mjs:101-118 | buildCommit, buildDirty | Updates page | Dirty builds run on the hub (memory: hub-runs-dirty-builds) | POLICY | — |
| A-271 | New app wait / settle | update.mjs:131,138 | 90 s / 30 s | — | — | TUNING | — |
| A-272 | Startup shortcut | scripts/install-startup.ps1:3-24 | Startup folder .lnk to dist exe, --hidden | Login start | — | POLICY | app.launchAtLogin |
| A-273 | Dev launchers | scripts/launch-hidden.vbs:4-5; scripts/tray.ps1:5-11 | node_modules\electron\dist\electron.exe | Compatibility | Old tray | POLICY (legacy) | drop |
| A-274 | Rojo source repo | scripts/prepare-rojo.mjs:14 | ../../GitHub/rojo-multiplex (RAG_ROJO_REPO) | Copies rojo.exe and the plugin | the user's folder layout | SETUP-SPECIFIC | rojo.binaryPath / download release |
| A-275 | Release asset naming | scripts/release-manifest.mjs:19 | RAG-<ver>-(darwin-arm64\|darwin-x64\|win32-x64).zip | Manifest filter | — | POLICY | release.assetPattern |
| A-276 | Version format | release-manifest.mjs:12 | strict x.y.z | — | — | POLICY | — |
| A-277 | Smoke target machine | scripts/smoke-live.mjs:16 | prefers machine "win" | — | the user's hub name | SETUP-SPECIFIC | use config.hub |
| A-278 | Probe defaults | scripts/probe-all-tools.mjs:4-5,10-61 | 127.0.0.1:4747; 20 s; safe args incl. C:\ path | — | — | TUNING | — |
| A-279 | Concurrency probe | scripts/probe-concurrency.mjs:16-21 | 3 calls, overlap if <4500 ms | — | — | TUNING | — |
| A-280 | External docs URL in probes | probe-all-tools.mjs:46; probe-concurrency.mjs:18 | create.roblox.com/docs/…/Part.md | Network call | — | PLATFORM | — |
| A-281 | Icon art and badge colours | scripts/generate-icons.mjs:11-14,64-88 | Studio mark, red #e0241b badges, 1/1.25/1.5/2× | Branding | Uses Roblox Studio's logo shape | PLATFORM (trademark risk) | — |

## 19. Packaging (package.json, bin/)

| ID | Rule | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| A-282 | appId | package.json:37 | com.robloxagentgateway.app | Bundle/AUMID | — | PLATFORM (branding) | build.appId |
| A-283 | Author / no license | package.json:6 | author "Roblox Agent Gateway"; no `license` field | — | — | POLICY (legal gap) | license |
| A-284 | Version base | package.json:3; release.yml:43 | 2.0 + CI run number | — | — | POLICY | — |
| A-285 | Windows target | package.json:17,59-74 | `npm run build` = NSIS (unsigned; oneClick false; desktop + start menu); CI ships a zip | Two install paths | — | POLICY | build.win.* |
| A-286 | Rojo bundled on Windows only | package.json:62-67 | bin/rojo → resources/rojo | — | Hub-only Rojo | POLICY | — |
| A-287 | Mac target dir, arm64 | package.json:75-84 | no dmg, no zip by builder | — | — | PLATFORM | build.mac.* |
| A-288 | macOS minimum | package.json:97 | 14.0 | — | — | PLATFORM | — |
| A-289 | Screen capture usage string | package.json:96 | "…takes screenshots of Roblox Studio windows for your agents." | TCC prompt | — | AGENT-TEXT | — |
| A-290 | Signing identity null | package.json:99 | ad-hoc | No Developer ID | No Apple account | POLICY | build.mac.identity |
| A-291 | Packaged files | package.json:43-51 | includes reference/ (prompt and standards) inside asar | Prompt can't be edited in place when packaged | — | POLICY | — |
| A-292 | Empty bin dirs | bin/ffmpeg, bin/rojo (empty) | leftovers | ffmpeg recorder removed 2026-11-21 | — | — | drop |
| A-293 | Electron major | package.json:31 | ^43.3.0 | — | — | PLATFORM | — |

## 20. CI release workflow (.github/workflows/release.yml)

| ID | Rule | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| A-294 | Release on every push to main | release.yml:9-23 | path filter | Every app change ships to all devices within ~15 min | Fast iteration | POLICY | release.channel (stable/beta) |
| A-295 | Tests on Windows only | release.yml:45-54 | windows-latest, Node 24 | No Mac tests, no PR CI | — | POLICY | — |
| A-296 | China mirror fallback | release.yml:76,98,103 | npmmirror.com for Electron and builder binaries | Retry when GitHub 504s | Flaky downloads | PLATFORM (supply-chain note) | — |
| A-297 | Windows build x64 dir zip | release.yml:77-78 | RAG-<ver>-win32-x64.zip, unsigned | — | — | POLICY | — |
| A-298 | Mac ad-hoc codesign | release.yml:104-107 | `codesign --sign -` | No notarization | No Developer ID | POLICY | — |
| A-299 | Artifact retention | release.yml:83,113 | 3 days | — | — | TUNING | — |
| A-300 | Release title and notes | release.yml:130-134 | "RAG <ver>", notes = last commit subject | — | — | POLICY | — |
| A-301 | Pinned actions | release.yml:27,41-122 | commit SHAs; write token only in the release job | Supply-chain hygiene | — | SAFETY-RAIL | — |

## 21. Committed example config.json

| ID | Rule | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| A-302 | Example port | config.json:2 | 4747 | — | — | ALREADY-CONFIGURABLE | server.port |
| A-303 | Hub name | config.json:3 | "win" | Hub machine | the user's naming | SETUP-SPECIFIC default | machines.hub |
| A-304 | Playtest machine | config.json:4 | "mac" (live: "agent") | All test copies go there; the hub is refused | the user never playtests on win | SETUP-SPECIFIC default | playtests.machine |
| A-305 | Local backend command | config.json:9-12 | cmd.exe /c %LOCALAPPDATA%\Roblox\mcp.bat (live uses StudioMCP.exe directly) | Starts Studio MCP | Roblox install layout | PLATFORM (example is stale) | machines.<name>.command (auto-detect) |
| A-306 | SSH binary path | config.json:19 | C:\Program Files\OpenSSH\OpenSSH-Win64\ssh.exe | — | Win32-OpenSSH install | PLATFORM | ssh.binary (auto-detect) |
| A-307 | SSH options | config.json:21-33 | IdentitiesOnly, BatchMode, ConnectTimeout=10, ServerAliveInterval=15, ServerAliveCountMax=3 | — | Reliable non-interactive SSH | TUNING | ssh.options |
| A-308 | Mac StudioMCP path | config.json:35 | /Applications/RobloxStudio.app/Contents/MacOS/StudioMCP | — | Studio install layout | PLATFORM | — |
| A-309 | Empty assets block | config.json:41 | {} | Defaults come from code (A-001…A-010, review, autoDecide) | — | POLICY (defaults invisible in the file) | write the full defaults with comments |

## 22. Docs (README.md, ARCHITECTURE.md, docs/DEVICES.md)

| ID | Rule | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| A-310 | Rename history in the intro | README.md:5 | Studio MCP Gateway → RAG, 2026-10-29 | — | the user's history | SETUP-SPECIFIC | — |
| A-311 | Incident narrative in docs | README.md:163 | "On 2026-12-03 the Mac's session ended…" | — | the user's incident | SETUP-SPECIFIC | — |
| A-312 | Rojo fork link | README.md:129 | github.com/CountMyBands/rojo-multiplex | — | the user's GitHub | SETUP-SPECIFIC | — |
| A-313 | Network exposure claim | README.md:394; ARCHITECTURE.md:121 vs DEVICES.md:19-34 | "binds only 127.0.0.1; only the relay on the tailnet" vs device port 4760 on the LAN and Tailscale | Docs contradict each other | Docs not updated | AGENT-TEXT (stale) | — |
| A-314 | Hub repo is private | DEVICES.md:110-113 | devices never hit GitHub; the hub uses `gh` | — | Private repo | SETUP-SPECIFIC | updates.source |
| A-315 | Docs say Windows hub | ARCHITECTURE.md:5 | "a Windows desktop app" | — | — | PLATFORM | — |

## 23. Live config and secret storage at runtime (structure only, no values)

| ID | Rule | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| A-316 | Hub data folder | main.cjs:113; server.js:45-47 | `%APPDATA%\roblox-agent-gateway\` (packaged); `<repo>\data\` (`npm run server`); `<repo>\` (dev Electron); STUDIO_GATEWAY_DATA_DIR overrides | Everything below lives here | — | PLATFORM | app.dataDir |
| A-317 | config.json (live) | %APPDATA%\roblox-agent-gateway\config.json | keys: port, hub, playtestMachine, backends[{name,label,autoPick,command,args[],enabled,env}], disabledTools[], transfer{port, **token**}, assets{shadowedBackendTools, approvalWaitMs, requestTtlHours, maxHistory, notify, review{enabled,command,model,fallbackModel,effort,timeoutMs}, autoDecide{4 flags}, uploadsLocked, migratedFrom, bleedImages}, jev{} | Plaintext JSON. The relay token is a secret; SSH args hold key paths and hostnames | — | SAFETY (secret in config) | split secrets out |
| A-318 | Hand-made config backups | same folder | config.json.bak-2026-10-31-playtest, -11-11-playonlymac, -11-23-mac-down | Manual snapshots by agents | No config versioning | SETUP-SPECIFIC | config.history |
| A-319 | accounts.json | lib/assets/accounts.js:52,71-74 | {activeId, accounts[{id,label,userId,identity,keys[{id,label,**value**,uses[]}],**cookie**,createdAt,cookieValid,cookieCheckedAt}]}; live: 1 account, 2 keys labelled with the user's Roblox/group names, empty cookie | Plaintext JSON, mode 0600 (no-op on Windows) | — | SAFETY gap | secrets.backend = OS keychain / safeStorage |
| A-320 | devices.json | lib/devices.js (hub) | {allowLan, devices{win,agent,igloo:{enabled,manualRoutes,tokens[{**hash** sha256,label,at}],pairedAt,lastSeen}}} | Only token hashes are stored (good) | — | SAFETY-RAIL | — |
| A-321 | doorway/doorway.json | main.cjs:225 | {routes[{name,listenPort,upstreamPort,gated}], **token**, holdMs} | Plaintext stop token | — | SAFETY (local) | — |
| A-322 | device.json (devices) | main.cjs:58-61 | {hubUrl, device, **token**, routes} | Plaintext; written 0600 on Mac only | — | SAFETY gap | secrets.backend |
| A-323 | client.json | ~/.rag/client.json (hub's own client); `<data>/client/client.json` (app) | {token, pairedAt, hub{name,version}, routes[{kind,url}], device} | Plaintext 0600 | — | SAFETY gap | — |
| A-324 | Mac signing folder | sign-app.sh:24-26 | `signing/` holds rag-signing.keychain-db, **keychain-password** (plaintext), identity.sha1, attempt.json, logs | Keychain password next to the keychain | Unattended signing | SAFETY trade-off | — |
| A-325 | jev-keys.json + jev/ | data folder (no code reference left) | key "typesafe" (a secret, length 107) | Orphaned secret from a removed feature | — | SAFETY (orphan) | delete / migrate |
| A-326 | gh CLI auth | lib/updates.js:17,49-69 (hub) | `gh` login of the hub user; repo CountMyBands/roblox-agent-gateway | Release fetch | Private repo | SETUP-SPECIFIC | updates.repo (exists) + token in a secret store |
| A-327 | Codex auth | review.js (spawn codex) | the user's Codex/ChatGPT login (codex's own store) | Screening calls | — | PLATFORM | — |
| A-328 | Other state | data folder | requests.json (3 MB), ledger.json (1.26 MB), snapshots/ (every uploaded file), staging/, launches.json, rojo-projects.json, recordings/, screenshots/, transfers/, updates/<ver>/, logs/{gateway,history,doorway}.log, desktop.log, client/rag-client.mjs copy, Chromium caches | No retention on snapshots or ledger | — | TUNING | retention.* |

Row count: **328** (A-001 … A-328).

---

## (1) The 10 worst hidden rules and Setup-specific values for a stranger

1. **Images and art upload with no human by default.** `approveWithoutImages` and `approveUnreviewable` are on, so audio, video, models, meshes, iconless passes/products and badge renames go straight to Roblox. `approveClear` is also on, so a "clear" from the AI screening uploads images with no human either (A-013, A-015). This contradicts the "every upload waits for your approval" promise.
2. **Agents are told to fix and re-upload declined art "without asking the user first".** This is a behaviour policy buried in tool and result text, with no setting (A-137).
3. **The approval gate can be bypassed locally.** Any process on the hub that sends no Origin header can call `/api/assets/requests/:id/approve`, so an agent can approve its own upload. The same request-guard design applies to the key and cookie reveal endpoints (A-025, A-058).
4. **Secrets are stored in plaintext:** Open Cloud keys, the .ROBLOSECURITY cookie, the relay token, device tokens, the doorway token, the Mac keychain password and an orphaned `jev-keys.json`. `0600` does nothing on Windows, and there is no safeStorage, keychain or DPAPI (A-115, A-317, A-319, A-322…A-325).
5. **Screening is locked to OpenAI's Codex CLI** with the user's model names `gpt-5.6-luna` / `gpt-reserve`. A stranger without Codex gets "screening failed" on every image card. Their artwork is sent to OpenAI with no consent step (A-081…A-083, A-108).
6. **The screening prompt carries the user's account history** ("has already been terminated once"). The prompt and the copy of Roblox's Community Standards ship inside app.asar, so a packaged user can't edit the "editable" file (A-098, A-099, A-101).
7. **Silent import of a standalone `rbx-asset-gateway` folder.** It pulls accounts, keys, cookies and history from `%APPDATA%\rbx-asset-gateway` or a sibling `../rbx-asset-gateway` on first run, without asking (A-146, A-147).
8. **Update channel and source are the user's.** The hub fetches releases from the private repo `CountMyBands/roblox-agent-gateway` through `gh`. Every push to main auto-ships to all devices, which install silently. The hub itself only updates by `npm run update` from a git checkout on Windows (A-204, A-206, A-216, A-265, A-266, A-294, A-326).
9. **Machine names and roles are baked into defaults and scripts:** `hub: "win"`, `playtestMachine: "mac"`/"agent", `smoke-live` preferring "win", Rojo expected at `../../GitHub/rojo-multiplex`, arm64-only Mac builds, the always-on Mac focus guard, and Permissions-window text written for his migration (A-232, A-237, A-259, A-274, A-277, A-303, A-304).
10. **Hidden port arithmetic, no onboarding, and a Node dependency.** The relay is port+3, the gateway port+1 and the relay upstream +1. The app needs a system Node on PATH for the doorway. First run just copies `config.json` with SSH examples and no wizard. A startup failure quits silently, with only a line in desktop.log (A-160, A-162, A-165, A-172).

## (2) Productization gaps

- **Installer.** `npm run build` makes an unsigned NSIS installer (`oneClick:false`, desktop and Start-menu shortcuts), but nothing ships it. CI publishes bare zips (`RAG-<ver>-win32-x64.zip`, `-darwin-arm64.zip`). The hub is really "a git checkout + `npm install` + `npm run update`", running `dist\win-unpacked` from the repo. Devices are installed by `npm run install:device` over SSH: the Mac builds the app itself with npm, Xcode CLT, openssl and Homebrew Node; Windows gets a robocopied folder plus shortcuts and a temporary scheduled task. There's no uninstaller path for devices, no Intel Mac build, and no Linux.
- **Auto-update.** Devices only: the hub relays the GitHub release (`gh` with the user's login, private repo, every 10 min). Devices poll the hub (60 s, then every 15 min), check SHA-256 (integrity only, no signature), and swap in place with a shell or PowerShell script (`-ExecutionPolicy Bypass`, robocopy /MIR, no rollback on Windows). There are no channels, no opt-out on devices, and no user prompt. The hub never self-updates. Versions are major.minor from package.json plus the CI run number.
- **Code signing.** Windows: none (exe and zip unsigned, so SmartScreen warns and AV is sensitive to the PS swap script). Mac: an ad-hoc signature in CI, then each Mac re-signs with a self-made local cert (`sign-app.sh`, own keychain, password stored beside it) so TCC grants survive updates. There's no Developer ID, notarization, hardened runtime or entitlements, so a stranger downloading the zip hits Gatekeeper "damaged/unidentified" errors. That flow only works because install-device builds on the Mac.
- **Secrets storage.** Plaintext JSON for everything (see row 4 of the top 10). Devices.json stores hashes (good). Reveal endpoints return secrets (hub-only, logged). There's no encryption at rest and no OS credential store, and dev Electron runs write secrets into the repo folder (gitignored).
- **Telemetry.** None. There's no analytics or crash reporting (no Sentry etc.), and nothing phones a vendor of its own. Data does leave the machine to Roblox (by design), to OpenAI via the Codex CLI (artwork images, not disclosed in UI), and to GitHub via `gh` (hub only). The rag-client `info` sends hostname, username, CPU and RAM to the hub (internal).
- **Licensing.** There's no LICENSE file and no `license` field in package.json, so it's effectively all rights reserved. Third-party concerns: `reference/community-standards.md` is Roblox's copyrighted text copied verbatim; the icon traces the Roblox Studio logo (trademark); the bundled Rojo fork is MPL-2.0 and needs notice/source; bleed.js ports chipng/alpha-bleeding (check their licenses); Electron and npm deps need a third-party notices file.
- **Docs for new users.** README, ARCHITECTURE and DEVICES are deep and accurate on internals but the user-centric: dated incidents, his machine names, a rename history, a private-repo assumption, "Windows desktop app". There's no getting-started, no prerequisites list (Node on PATH, Codex CLI login, gh login, OpenSSH, Tailscale, Rojo build) and no troubleshooting for strangers. Docs contradict each other on network exposure (README/ARCHITECTURE say loopback plus relay only; DEVICES documents port 4760 on the LAN and Tailscale).
- **Config versioning and migrations.** There's no `schemaVersion`. Migrations are ad hoc and silent:
  - `createAssetService` merges defaults and saves.
  - `AccountStore.migrate` (creator→userId, apiKey→keys[]).
  - `migrate.js` imports the standalone asset gateway.
  - `migrateLegacyDataRoot` renames studio-mcp-gateway to roblox-agent-gateway.
  - server.js fills `shadowedBackendTools`.

  Agents made backups by hand (`config.json.bak-*`). Orphaned state (`jev`, `jev-keys.json`) is never cleaned. The example `config.json` has `assets: {}`, so every default is invisible, and its local backend example (`mcp.bat`) differs from what live uses (`StudioMCP.exe`).
- **Tests and CI.** 45 `node --test` files: asset queue, review (fake-codex), media, png, bleed, migrate, accounts, updates, devices, doorway and others. They run serially and only inside the release workflow on windows-latest on push to main. There's no PR CI, no Mac test job, no lint or typecheck, and no coverage. Live probes (`smoke`, `probe:tools`, `probe:concurrency`) are manual and point at 127.0.0.1:4747. CI falls back to `npmmirror.com` for Electron binaries (checksummed). Actions are SHA-pinned (good).

## (3) Every external network endpoint the app calls (from this scope, plus the few found elsewhere in lib/)

**Roblox (write, Open Cloud API key):**
- `POST https://apis.roblox.com/assets/v1/assets` (create asset). `GET https://apis.roblox.com/assets/v1/<operation path>` (poll).
- `POST/PATCH https://apis.roblox.com/game-passes/v1/universes/{u}/game-passes[/{id}]`. `GET …/{id}/creator`.
- `POST/PATCH https://apis.roblox.com/developer-products/v2/universes/{u}/developer-products[/{id}]`. `GET …/creator?pageNumber=1&pageSize=100`. `GET …/{id}/creator`.
- `POST https://apis.roblox.com/legacy-badges/v1/universes/{u}/badges`. `PATCH https://apis.roblox.com/legacy-badges/v1/badges/{id}`.

**Roblox (cookie + CSRF):**
- `POST https://auth.roblox.com/v2/logout` (CSRF harvest).
- `POST https://publish.roblox.com/v1/badges/{id}/icon`.
- `GET https://users.roblox.com/v1/users/authenticated` (whoAmI).

**Roblox (public reads, unauthenticated):**
- `https://badges.roblox.com/v1/universes/{u}/free-badges-quota`
- `https://badges.roblox.com/v1/badges/metadata`
- `https://badges.roblox.com/v1/badges/{id}`
- `https://badges.roblox.com/v1/universes/{u}/badges?limit=100`
- `https://games.roblox.com/v1/games?universeIds=`
- `https://games.roblox.com/v1/games/{u}/game-passes?limit=100`
- `https://thumbnails.roblox.com/v1/games/icons`, `/v1/badges/icons`, `/v1/users/avatar-headshot`, `/v1/groups/icons` (the returned `*.rbxcdn.com` image URLs are loaded by the dashboard)
- `https://users.roblox.com/v1/users/{id}`
- `https://groups.roblox.com/v1/groups/{id}`

**Roblox (elsewhere in lib/, for test copies and open_place):**
- `https://apis.roblox.com/universes/v1/places/{id}/universe`
- `https://apis.roblox.com/asset-delivery-api/v1/assetId/{id}` (Open Cloud "place" key)
- `https://assetdelivery.roblox.com/v2/assetId/{id}` (cookie)

**AI screening:** the OpenAI Codex CLI (`codex exec`). It sends the attached images and prompt to OpenAI under the user's Codex login. Endpoints are owned by the CLI (OpenAI API / ChatGPT backend).

**GitHub:**
- Hub: `gh release view` / `gh release download -R CountMyBands/roblox-agent-gateway` (api.github.com and the release asset CDN), every 10 min.
- CI: GitHub Actions, and `gh release create`.

**Mirrors (CI only):** `https://npmmirror.com/mirrors/electron/` and `https://npmmirror.com/mirrors/electron-builder-binaries/`, plus electron-builder's own GitHub downloads and npm registry.

**Hub ↔ devices (private network):**
- Device app → hub `http(s)://<hub LAN IP or <hub>.ts.net>:4760` (`/api/devices`, `/api/updates`, `/api/updates/download/*`, dashboard).
- rag-client WebSocket `ws://…:4760/devices`.
- `tailscale serve` (local CLI).

**Local only:** `http://127.0.0.1:4747` (doorway/MCP/dashboard), 4748 (gateway), 4750/4751 (relay), `/__doorway` health and stop.

**Docs and probes (manual scripts):** `https://create.roblox.com/docs/reference/engine/classes/Part.md` (via Studio `http_get`).

**Mac OS URLs (not network):** `x-apple.systempreferences:` panes.

No telemetry or analytics endpoints exist.
