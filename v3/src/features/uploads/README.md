# Uploads, screening and accounts

Every tool that makes something permanent on Roblox, the approval queue those tools wait in, the AI screening of their artwork, and the Roblox accounts that sign them. Defaults are v2's behaviour (`lib/assets/*`, `server.js` `toolUploadAnimations()`).

```js
import { createFeature } from './features/uploads/index.js';
const uploads = createFeature({ rules, activity, router, dataDir, deps });
uploads.tools;   // the MCP tools below
uploads.api;     // what the dashboard calls
uploads.start(); // the expiry sweep (UPLOADS_APPROVAL_SWEEP_MS)
uploads.stop();  // stops it and answers every long-poll at once (before a restart)
```

## Files

| File | Job |
|---|---|
| `index.js` | `createFeature(ctx)` |
| `service.js` | the tools, approval cards, outcomes, auto-decisions, the dashboard API |
| `requests.js` | `RequestQueue` (pending → approved → running → completed/failed; denied, expired, cancelled), `Ledger`, `cancelRefusal` |
| `snapshots.js` | each request's files copied and hash-checked, so what uploads is what was reviewed |
| `screening.js` | the provider interface, prompt, backdrop copies, chunking, merged and per-image verdicts, fallback model |
| `providers/codex.js` | the Codex CLI provider (v2's only one) |
| `roblox.js` | the Open Cloud / Roblox client behind an injectable `fetch` |
| `accounts.js` | accounts; keys and cookies only through the secret store (`src/secrets/`) |
| `studio.js`, `luau.js` | place identity, mesh insert and animation upload, through the router's `execute_luau` |
| `media.js`, `png.js`, `bleed.js`, `attribution.js` | file probing and limits, PNG codec, alpha bleeding, the model stamp |

## Tools

`upload_images`, `upload_audios`, `upload_videos`, `upload_models`, `upload_meshes`, `upload_game_passes`, `upload_products`, `update_game_passes`, `update_products`, `upload_badges`, `update_badges`, `asset_request_status` (read-only), `cancel_asset_request`, `asset_context` (read-only), `upload_animations`.

Schemas and result shapes are v2's. Each tool is `{name, description, inputSchema, readOnly, handler(args)}`; `description` is a getter, so a changed rule (e.g. `uploads.animations.requireApproval`) shows in the next tool list. Handlers never throw: refusals and bad arguments come back as `{ok: false, error}` with `isError: true`, as in v2. They expect `target_studio_id` in the arguments as the agent sent it (the router must not strip it) and no `intent`.

## The dashboard API (`feature.api`)

Who is calling is a `caller`:

- `{hub: true}`: the hub's own dashboard session. It may always approve, decline and change accounts.
- `{device: '<machine name>'}`: a paired device. It may approve or decline only while the per-machine rule `devices.canApprove` is on for it, and never changes accounts.
- Anything else is refused (`UPLOADS_APPROVE_NEEDS_CALLER`).

Every refusal throws a `RuleRefusal` whose `decision` names the rule or constant (`devices.canApprove`, `uploads.UPLOADS_APPROVE_NEEDS_CALLER`, `accounts.ACCOUNTS_CHANGE_ONLY_FROM_HUB`) and is in the Activity feed. Map it to HTTP 403 with `e.message`.

| Call | Returns |
|---|---|
| `list()` | `{pending, history, needsYou, locked, forcedLock, screening}`: pending oldest first, the last `UPLOADS_HISTORY_DASHBOARD_ROWS` decided newest first, the icon-badge count, the lock state, and whether the screening program is there. Copies, safe to send. |
| `get(id)` | one request (a copy), or null |
| `needsYouCount()` | requests waiting on a person: pending, not still being screened, not about to approve themselves |
| `busy()` | uploads under way (a restart waits for these) |
| `await approve(id, {caller, edits?})` | the request after its upload ran (`completed` or `failed`). Throws if not pending, blocked, or the caller may not. Only fields the card declared editable are taken from `edits`. |
| `decline(id, {caller, reason?})` | the declined request. The agent gets the reason per item (`declined: <reason>`). |
| `file(id, index)` | `{path, headers}` for a card preview (the snapshot, never the agent's file), or null. Send the file with exactly these headers (`UPLOADS_FILE_PREVIEW_HEADERS`). Cards link to `UPLOADS_FILE_URL_TEMPLATE` = `/api/uploads/requests/{id}/file?i={index}`. |
| `events` | an EventEmitter: `'request'` `{request, notify: {sound, bringToFront}}` when a request starts waiting on a person (notify per `uploads.notify.*`); `'changed'` (request or null) on any change, for live updates. |
| `accounts.list()` | `{accounts, active, keyUses}`. A secret shows as `{set, setAt, setAgo: 'set 2 days ago', length}`, never its value. |
| `await accounts.save(input, {caller})` | creates or edits an account: `{id?, label?, userId?, cookie?, clearCookie?, key?: {id?, label?, uses?, value?, remove?}}`. Keys one at a time; a blank secret keeps what is stored; a cookie is checked with Roblox as it is saved. Hub only. |
| `await accounts.activate(id, {caller})` | who uploads sign as from now on. Hub only. |
| `await accounts.remove(id, {caller})` | removes the account and every secret it held. Hub only. |
| `await accounts.verify(id, {caller})` | tests the stored cookie with Roblox (`{ok, identity}`); the cookie never leaves. Hub only. |

There is no reveal: v2's eye icon is gone (rebuild plan §3.3, `ACCOUNTS_SECRETS_NEVER_SHOWN`); the rule `accounts.reveal.allowed` was removed.

## Rules it reads

Settings: `uploads.locked`, `uploads.autoDecide.approveClear`, `uploads.autoDecide.approveWithoutImages`, `uploads.animations.requireApproval`, `screening.enabled`, `screening.model`, `screening.effort`, `devices.canApprove` (read only).

Fixed in code (`src/constants/`): `UPLOADS_APPROVAL_TTL_HOURS`, `UPLOADS_NOTIFY_SOUND`, `UPLOADS_NOTIFY_BRING_TO_FRONT`, `UPLOADS_AUTO_DECIDE_DECLINE_VIOLATIONS`, `UPLOADS_AUTO_DECIDE_SPLIT_VIOLATIONS`, `UPLOADS_AUTO_DECIDE_CAUTION`, `UPLOADS_LEDGER_DUPLICATE_CONTENT`, `UPLOADS_IMAGES_BLEED_ALPHA`, `UPLOADS_ATTRIBUTION_ENABLED`, `UPLOADS_ON_DECLINE_AGENT_ACTION`, `SCREENING_FALLBACK_MODEL`, `SCREENING_ON_ERROR`, `SCREENING_PROMPT`, `SECRETS_STORE`, `ACCOUNTS_COOKIE_ALLOWED`. Every automatic approval, decline, skip, expiry and refusal is a Decision in Activity.

## Screening providers

A provider is `{name, judge(call), status?()}`. `judge` gets `{prompt, images, model, effort, schema, timeoutMs, workDir}` and returns `{verdict, summary, worstCase, concerns, images}` (the `SCREENING_OUTPUT_SCHEMA` shape), or throws. A message matching `SCREENING_LOCAL_FAILURE_PATTERN` is local and skips the fallback model. The default is `createCodexProvider()`; pass another as `deps.screeningProvider`.

## `deps` (all optional)

`fetch` (Roblox), `sleep`, `roblox` (a whole client), `secrets` (a SecretStore; default from `SECRETS_STORE` + `safeStorage`), `safeStorage` (Electron's, for the OS keychain), `screeningProvider`, `spawn` and `env` (the Codex provider), `standards` (`() => string`; default reads `reference/community-standards.md`), `requirePlace` (`(fullId) => Promise<PlaceInfo>`, the studios feature's shared place lookup), `argv` (for `--lock-uploads`), `approvalWaitMs` (tests only), `tmpDir`.

## Data

`<dataDir>/uploads/`: `requests.json` (last `UPLOADS_HISTORY_MAX_ITEMS`), `ledger.json`, `accounts.json` (no secrets), `snapshots/`, `staging/` (bled copies, swept at start). Secrets: wherever the SecretStore keeps them, named `uploads.account.<id>.cookie` and `uploads.account.<id>.key.<keyId>`.
