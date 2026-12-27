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
| `screening.js` | the provider interface, prompt, backdrop copies, chunking, merged and per-image verdicts, a missing program (`EngineMissing`), the fallback engine and model |
| `providers/index.js` | `createScreeningProviders()`: one provider per engine, `{claude, codex}` |
| `providers/claude.js` | the Claude Code provider (`claude -p`, stream-json in and out, no tools) |
| `providers/codex.js` | the Codex CLI provider (`codex exec`, v2's only one) |
| `providers/program.js` | what both share: finding the program (PATH, then its installer's folders), a clean environment, an npm `.cmd` shim through cmd.exe |
| `roblox.js` | the Open Cloud / Roblox client behind an injectable `fetch` |
| `accounts.js` | accounts; keys and cookies only through the secret store (`src/secrets/`) |
| `studio.js`, `luau.js` | place identity, mesh insert and animation upload, through the router's `execute_luau` |
| `media.js`, `png.js`, `bleed.js`, `attribution.js` | file probing and limits, PNG codec, alpha bleeding, the model stamp |

## Tools

`upload_images`, `upload_audios`, `upload_videos`, `upload_models`, `upload_meshes`, `upload_game_passes`, `upload_products`, `update_game_passes`, `update_products`, `upload_badges`, `update_badges`, `asset_request_status` (read-only), `cancel_asset_request`, `asset_context` (read-only), `upload_animations`.

**`upload_animations`** runs `AssetService:CreateAssetAsync` in the target Studio (`studio.createAnimations`, `LUAU_CREATE_ANIMATION`) as that Studio's signed-in account. It creates the assets under that user, or under `group_id` (any group: a game's animations play only when its owner owns them). With `group_id`, `studio.checkAnimations` (`LUAU_CHECK_ANIMATION`, which uploads nothing) runs first. It resolves the KeyframeSequences and reads the account (`StudioService:GetUserId`) and its role and rank in the group (`GroupService:GetGroupsAsync`). A non-member is refused before anything runs or is queued, and the card's "Uploads as" names the user, role and rank. The upload script repeats the check before `CreateAssetAsync`. Roblox has no Luau call for a role's permissions, so a member whose role can't create assets fails with Roblox's own reason. `dry_run: true` runs only the check: nothing is uploaded or queued. `uploads.autoUpload.animations` decides whether it waits for approval.

That is the default, with the Keys tab's Animations slot on Studio's sign-in (`KEYS_STUDIO_SIGN_IN_DEFAULT_USES`: a fresh install starts it there, and an existing one is moved there once). With a key in the slot, `animationsByKey` takes over. The Studio only serializes each KeyframeSequence (`studio.exportAnimation`, `LUAU_EXPORT_ANIMATION`: `SerializationService:SerializeInstancesAsync`, sent back as base64). The hub then uploads the `.rbxm` through Open Cloud's Assets API (`roblox.createAsset`, assetType `Animation`, `model/x-rbxm`) as `group_id`, or else as the key's owner. A group's own key needs `asset:read` and `asset:write`, and no Studio account has to be in the group. `dry_run` checks only the paths and the key's scopes (`missingScopes`). The approval rule is the same. Not yet proven by a real upload (2026-12-08: only fakes), so the tool description says so until it is.

**`open_cloud_invoke`** (`openCloud.js`) wraps Studio's own tool under the same name and schema:
- **The upload gate** (`UPLOADS_OPEN_CLOUD_GATED`, always on): `files`, and creating or changing assets, developer products, game passes, badges or place versions are refused, as a Decision, naming the gateway tool that does it with an approval card (`upload_audios` for an Audio asset, `update_products` for a product PATCH...). One entry per endpoint family, so another family is one line.
- **Who signs, who owns (alt keys)**: once the Keys tab binds (`service.useKeys({resolve, viaStudio, checkOf, check, noteError})`), every request is signed by the key in its use's slot and nothing else (an empty slot is refused with why: `ACCOUNTS_KEYS_PICK_ORDER`), read when the card is read and again at approval. Images may instead be set to Studio's sign-in (`KEYS_STUDIO_SIGN_IN_OPTIONAL`): still screened and approval-gated, then each approved file is served once at an unguessable loopback address (`GET /api/uploads/once/:token`, `UPLOADS_STUDIO_IMAGE_URL_TTL_MS`) and uploaded with Studio's own `upload_image` from a hub Studio (`studio.uploadImage`). The key's owner comes from its check with Open Cloud. On a user-owned place, a key owned by someone else (an alt) creates image, audio, video, model, mesh and animation assets as that owner (`UPLOADS_ALT_KEY_CREATES_AS_OWNER`); audio, video, animations and models then need a Use grant to the experience (`UPLOADS_ALT_KEY_GRANT_TYPES`): made right after each approved upload whenever the key has asset-permissions:write (`roblox.grantUse`; there is no switch any more); the card then says `grant.text`, "Grants <game> use (can't be undone)". Else the card warns (`UPLOADS_ALT_KEY_TEXT`). Passes, products and badges are made in the experience, so an alt's key only warns (`UPLOADS_ALT_KEY_WARN_EXPERIENCE`). Pending cards get `signer`, `creator`, `grant`, `warning` (`api.listWithSigners`); History gets `uploadedAs` and `grant`.
- **Who signs open_cloud_invoke**: always Studio's sign-in (`UPLOADS_OPEN_CLOUD_SIGNED_BY`): the call is forwarded to Studio, and each call that changes something (or fails) is one Activity line. The gateway never signs it with a key (the Generic Open Cloud slot was removed 2026-12-06).
- Every call that changes something is one Activity entry (`type: 'open-cloud'`: method, endpoint, status, who signed; never a body).

Schemas and result shapes are v2's. Each tool is `{name, description, inputSchema, readOnly, handler(args)}`; `description` is a getter, so a changed rule (e.g. `uploads.autoUpload.animations`) shows in the next tool list. Handlers never throw: refusals and bad arguments come back as `{ok: false, error}` with `isError: true`, as in v2. They expect `target_studio_id` in the arguments as the agent sent it (the router must not strip it) and no `intent`.

## Partial upload and what the agent hears

The user (batch 8, 2026-12-05): pass ones go, the rest stay queued (`UPLOADS_UPLOAD_CLEAR_AT_ONCE`).

- Once the screening has spoken, the images it called clear **one by one** upload at once (`queue.runPart`, under `uploads.autoUpload.images`, a Decision in Activity); the request stays `pending` with the rest. Image batches only; a pass, product or badge waits whole.
- A violation is still left out for good (`UPLOADS_AUTO_DECIDE_DECLINE_VIOLATIONS`); caution and unscreened images wait for a person.
- Unless the owner reviews it himself (`UPLOADS_OWNER_REVIEW`): a media batch the screening declined whole shows "Review it myself" in the hub's History. That reopens it as pending in Waiting, with the same saved files, the screening's verdict and reasons in red, and the screening never deciding it again. Approving asks `UPLOADS_OWNER_REVIEW_CONFIRM_TEXT` once (`confirmOverride: true`, hub only) and is a Decision naming the hub's owner as the decider. No agent tool reaches it. A batch that inserts into Studio, or whose saved copies are gone, is filed again instead.
- What went up is kept in `request.partial.byIndex`; when the rest is approved the runner hands those entries back instead of sending them again. Decline, cancel, expiry or a failure keep them in the result (`UPLOADS_TEXT_EARLY_KEPT`).
- After a restart, waiting requests can still be approved from their saved instructions and snapshots. An interrupted screening waits for a person and offers **Screen again**. A request missing its files or instructions moves to History and asks for the remaining items again. If an upload was in progress, check Roblox before retrying.
- The upload call answers as soon as there is news (`hasNews`: something uploaded early or flagged), instead of after the whole wait. `items[].status` per image: `uploaded` (id, reference), `flagged` (verdict, severity, category, reason; `left_out` for a violation), `waiting` (why) or `failed`. The note gives the two choices (`UPLOADS_TEXT_HELD_CHOICES`): wait with `asset_request_status`, or fix the flagged ones, upload them as a new request and `cancel_asset_request` the old one. A poll that already had that news long-polls as before.
- Severity and category come from the screening's concerns, pinned on files in `mergeChunks` (`concernIndex`, `flagOf` in screening.js).

## The dashboard API (`feature.api`)

Who is calling is a `caller`:

- `{hub: true}`: the hub's own dashboard session. It may always approve, decline and change accounts.
- `{device: '<machine name>'}`: a paired device. It may approve or decline only while the per-machine rule `devices.canApprove` is on for it, and never changes accounts.
- Anything else is refused (`UPLOADS_APPROVE_NEEDS_CALLER`).

Every refusal throws a `RuleRefusal` whose `decision` names the rule or constant (`devices.canApprove`, `uploads.UPLOADS_APPROVE_NEEDS_CALLER`, `accounts.ACCOUNTS_CHANGE_ONLY_FROM_HUB`) and is in the Activity feed. Map it to HTTP 403 with `e.message`.

| Call | Returns |
|---|---|
| `list()` | `{pending, history, needsYou, locked, forcedLock, screening}`: pending oldest first, every kept decided request newest first (`list({history: n})`: only the n newest), the icon-badge count, the lock state, and whether the screening program is there. Copies, safe to send. |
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

Settings: `uploads.locked`, `uploads.autoUpload.<type>` (one per asset type: images, icons, audio, video, meshes, models, animations, passEdits; on = goes up without asking), `screening.enabled`, `screening.engine`, `screening.model`, `screening.fallbackEngine`, `screening.fallbackModel`, `screening.effort`, `uploads.approvalExpiryHours` (undecided requests expire), `uploads.monetization.createOnSale`, `uploads.badges.createActive`, `uploads.attribution` (the line added to descriptions; empty: none), `uploads.altKey.grantUse` (approving another account's upload grants the game Use), `devices.canApprove` (read only).

Fixed in code (`src/constants/`): `UPLOADS_NOTIFY_SOUND`, `UPLOADS_NOTIFY_BRING_TO_FRONT`, `UPLOADS_AUTO_DECIDE_DECLINE_VIOLATIONS`, `UPLOADS_AUTO_DECIDE_SPLIT_VIOLATIONS`, `UPLOADS_AUTO_DECIDE_CAUTION`, `UPLOADS_LEDGER_DUPLICATE_CONTENT`, `UPLOADS_IMAGES_BLEED_ALPHA`, `UPLOADS_TEXT_ON_DECLINE`, `SCREENING_FALLBACK_ON`, `SCREENING_ON_ERROR`, `SCREENING_PROMPT`, `SECRETS_STORE`, `ACCOUNTS_COOKIE_ALLOWED`. Every automatic approval, decline, skip, expiry and refusal is a Decision in Activity.

## Screening providers

Two engines, picked by `screening.engine` (Claude Code or Codex, default Codex) with `screening.model` (empty = that engine's own default model), and by `screening.fallbackEngine` (None, Claude Code or Codex; default None) with `screening.fallbackModel`. The fallback may be the other program. It answers exactly when v2's fallback model did: the first one failed for a reason that is not local (`SCREENING_FALLBACK_ON`; usage spent, a refused model, no verdict), and it is not the very same engine and model. The review records which engine and model judged (`review.engine`, `review.model`, and `fellBackFrom` / `fellBackFromEngine`).

- **Claude Code** (`providers/claude.js`): `claude` with `SCREENING_CLAUDE_ARGS` (`-p`, stream-json in and out, `--no-session-persistence`, `--tools ""`, `--strict-mcp-config --safe-mode --restricted`, `--permission-mode dontAsk`), `--json-schema` (the answer schema on one line), `--effort` (`SCREENING_CLAUDE_EFFORTS`; minimal is low) and `--model` when set, run in the empty scratch folder. The prompt and images go on stdin as one user message: each image a base64 image block labelled `Image n: <name>`, then the prompt, so it sees them with no tool at all. The answer is the stream's last `result` line: its `structured_output`, else JSON found in its text; an error result throws its own words (not local, so the fallback may answer). An image over `SCREENING_CLAUDE_MAX_IMAGE_BYTES` is not sent (that call fails, not locally). Found on PATH or in `SCREENING_CLAUDE_PATHS`.
- **Codex** (`providers/codex.js`): `codex exec` with `SCREENING_CODEX_SANDBOX_ARGS` and `SCREENING_CODEX_NO_TOOLS_ARGS`, images by `-i`, the prompt on stdin, the verdict from `-o`. Found on PATH or in `SCREENING_CODEX_PATHS`.

Both time out after `SCREENING_TIMEOUT_MS` (killed; a local failure). An npm `.cmd` shim runs through cmd.exe with the line quoted once, and an argument holding a character cmd.exe would act on (`SCREENING_CMD_UNSAFE_PATTERN`) is refused first. Nothing an agent names reaches that line: snapshots, bled PNGs and backdrop copies are named by position only (`0.png`, `backdrop-1.png`; snapshots.js `stagedName`), the names people and the model see are kept as the request's `fileLabels`, and a model name must match `SCREENING_MODEL_NAME_PATTERN` or the screening is refused before anything starts (bug hunt G1).

**Not installed.** When the chosen engine's program is missing (`status().found === false`), the screening does not run and does not fall back: the request stays pending for a person, `review.state` is `error` with `SCREENING_ENGINE_MISSING_TEXT` (it names the setting: `screening.engine`, or `screening.fallbackEngine` when the fallback was needed and is missing), the same text is a warn banner on the request, and Activity gets a `hold` Decision on that setting. Same as v2's missing Codex, with the setting named.

A provider is `{name, label?, command?, judge(call), status?()}`. `judge` gets `{prompt, images, model, effort, schema, timeoutMs, workDir}` and returns `{verdict, summary, worstCase, concerns, images}` (the `SCREENING_OUTPUT_SCHEMA` shape), or throws. A message matching `SCREENING_LOCAL_FAILURE_PATTERN` is local and skips the fallback. `list().screening` is `{enabled, engine, model, found, detail, fallback: {engine, model, found, detail}|null}`. Tests pass `deps.screeningProviders` (`{claude, codex}`) or one `deps.screeningProvider` for every engine.

## `deps` (all optional)

`fetch` (Roblox), `sleep`, `roblox` (a whole client), `secrets` (a SecretStore; default from `SECRETS_STORE` + `safeStorage`), `safeStorage` (Electron's, for the OS keychain), `screeningProviders` / `screeningProvider`, `spawn` and `env` (the Claude Code and Codex providers), `standards` (`() => string`; default reads `reference/community-standards.md`), `requirePlace` (`(fullId) => Promise<PlaceInfo>`, the studios feature's shared place lookup), `argv` (for `--lock-uploads`), `approvalWaitMs` (tests only), `tmpDir`.

## Data

`<dataDir>/uploads/`: `requests.json` (last `UPLOADS_HISTORY_MAX_ITEMS`), `ledger.json`, `accounts.json` (no secrets), `snapshots/`, `staging/` (bled copies, swept at start). Secrets: wherever the SecretStore keeps them, named `uploads.account.<id>.cookie` and `uploads.account.<id>.key.<keyId>`.
