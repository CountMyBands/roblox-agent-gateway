// @ts-check
// The approval side of the gateway: every tool that would make something
// permanent on Roblox becomes a request in the queue and waits for a person
// or an auto-decide rule. Roblox is only reached through roblox.js, and only
// RequestQueue runs an upload, which is where the upload lock is checked, at
// the last moment.
//
// Every tool is a batch, and every batch belongs to ONE open Studio: the
// caller names it with target_studio_id, and the place id, universe and
// creator are read out of that Studio. Uploads are created under that
// creator (the group when the place is a group's, the user otherwise),
// signed by whichever account is active.
//
// v2: lib/assets/service.js (tools, cards, outcomes, auto-decisions, REST
// routes) and server.js toolUploadAnimations().
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { ASSET_LIMITS, formatBytes, probeFile } from './media.js';
import { Ledger, RequestQueue, alreadyUploaded, cancelRefusal } from './requests.js';
import { stagedName } from './snapshots.js';
import { AttributionError, withAttribution } from './attribution.js';
import { AccountStore } from './accounts.js';
import { bleedPng } from './bleed.js';
import { createRobloxClient, priceOf } from './roblox.js';
import { checkPromptFile, EngineMissing, flagOf, hasCompleteCoverage, loadPrompt, loadStandards, PromptError, runScreening, screeningSplit, worthScreening } from './screening.js';
import { createScreeningProviders } from './providers/index.js';
import { createStudioAccess, parseTarget } from './studio.js';
import { createSecretStore } from '../../secrets/index.js';
import { RuleRefusal } from '../../rules/decision.js';
import { uploadTypeOf } from '../../rules/catalog/uploads.js';
import { givenPath } from '../../core/callAtWork.js';
import { fill, errorText } from '../../core/text.js';
import {
  UPLOADS_APPROVAL_ANSWER_INLINE, UPLOADS_APPROVAL_SWEEP_MS, UPLOADS_APPROVAL_WAIT_MS, UPLOADS_APPROVE_NEEDS_CALLER, UPLOADS_APPROVE_NEEDS_CALLER_TEXT,
  UPLOADS_AUTO_DECIDE_REQUIRE_FULL_COVERAGE, UPLOADS_ANIMATIONS_DEFAULT_DESCRIPTION, UPLOADS_BADGES_DESCRIPTION_FROM_NAME, UPLOADS_BADGES_ICON_NEEDS_COOKIE,
  UPLOADS_BADGES_PAID_NEEDS_EXPLICIT_SOURCE, UPLOADS_BADGES_PAID_NEEDS_EXPLICIT_SOURCE_TEXT, UPLOADS_BADGES_PAYMENT_SOURCES, UPLOADS_BADGES_SKIP_FLAGGED_ICON,
  UPLOADS_BATCH_MAX_ITEMS, UPLOADS_BATCH_ONE_BLOCKER_BLOCKS_ALL, UPLOADS_BATCH_REFUSE_DUPLICATE_FILES, UPLOADS_BATCH_REFUSE_DUPLICATE_NAMES,
  UPLOADS_CANCEL_REQUIRE_REASON, UPLOADS_CANCEL_REQUIRE_REASON_TEXT, UPLOADS_CARD_SUBTITLE_MAX_CHARS, UPLOADS_CREDENTIALS_CHECK_AT_APPROVAL,
  UPLOADS_DECLINED_PREFIX, UPLOADS_DEVICE_CANNOT_APPROVE_TEXT, UPLOADS_FILE_PREVIEW_HEADERS, UPLOADS_FILE_URL_TEMPLATE,
  UPLOADS_INSERT_DEFAULT_PARENT, UPLOADS_LIMITS_MESH_EXTENSIONS, UPLOADS_LOCKED_BY_ENV, UPLOADS_LOCKED_BY_LAUNCH_FLAG, UPLOADS_MESHES_CHECK_PARENT_FIRST,
  UPLOADS_MONETIZATION_MARKETPLACE_CUT, UPLOADS_NAMING_FROM_FILE, UPLOADS_ROBLOX_POLL_MS, UPLOADS_SCREENED_OUT_PREFIX, UPLOADS_STAGING_REMOVE_RETRIES,
  UPLOADS_STAGING_REMOVE_RETRY_DELAY_MS, UPLOADS_TEXT_ANIMATIONS_FAILED, UPLOADS_TEXT_ANIMATIONS_NO_APPROVAL, UPLOADS_TEXT_ANIMATIONS_OK,
  UPLOADS_TEXT_ANIMATIONS_WITH_APPROVAL, UPLOADS_TEXT_APPROVAL_CONTRACT, UPLOADS_TEXT_APPROVED_UPLOADING, UPLOADS_TEXT_BADGE_QUOTA,
  UPLOADS_TEXT_CANCEL_DONE, UPLOADS_TEXT_CANCELLED_NOTE, UPLOADS_TEXT_CREDENTIAL_FIX, UPLOADS_TEXT_DECLINED_REASONS, UPLOADS_TEXT_FAILED_AFTER_APPROVAL,
  UPLOADS_TEXT_NOT_INSERTED, UPLOADS_TEXT_NOTHING_SENT, UPLOADS_TEXT_PARTIAL, UPLOADS_VIDEOS_BY_HAND_TEXT,
  UPLOADS_TEXT_PARTIAL_ICONS, UPLOADS_TEXT_PARTIAL_SCREENING, UPLOADS_TEXT_PARTLY_UPLOADED, UPLOADS_TEXT_REST_PERMANENT, UPLOADS_TEXT_SOME_FAILED,
  UPLOADS_TEXT_STILL_PENDING, UPLOADS_TEXT_UNFLAGGED_IN_DECLINED,
  UPLOADS_NOTIFY_SOUND, UPLOADS_NOTIFY_BRING_TO_FRONT,
  UPLOADS_LEDGER_DUPLICATE_CONTENT, UPLOADS_TEXT_ON_DECLINE, UPLOADS_AUTO_DECIDE_DECLINE_VIOLATIONS, UPLOADS_UPLOAD_CLEAR_AT_ONCE,
  UPLOADS_OWNER_REVIEW, UPLOADS_OWNER_REVIEW_BANNER_TEXT, UPLOADS_OWNER_REVIEW_CONFIRM_TEXT,
  UPLOADS_TEXT_HELD, UPLOADS_TEXT_HELD_CHOICES, UPLOADS_TEXT_HELD_WAIT, UPLOADS_TEXT_EARLY_KEPT, UPLOADS_TEXT_STATUS_TOOL, UPLOADS_TEXT_CANCEL_TOOL,
  UPLOADS_ALT_KEY_CREATES_AS_OWNER, UPLOADS_ALT_KEY_GRANT_SCOPE, UPLOADS_ALT_KEY_GRANT_TYPES, UPLOADS_ALT_KEY_NAME_CACHE_MS, UPLOADS_ALT_KEY_TEXT,
  UPLOADS_ALT_KEY_WARN_EXPERIENCE, UPLOADS_STUDIO_IMAGE_URL_TTL_MS, UPLOADS_STUDIO_IMAGE_TOKEN_BYTES, UPLOADS_STUDIO_IMAGE_TEXT,
} from '../../constants/uploads.js';
import { SCREENING_ENDPOINT_KEY_SECRETS } from '../../constants/screening.js';
import {
  ACCOUNTS_COOKIE_ALLOWED, ACCOUNTS_COOKIE_VERIFY_ON_SAVE, SECRETS_STORE, ACCOUNTS_KEY_USE_LABELS, ACCOUNTS_KEYS_USES,
  ACCOUNTS_USE_FOR_TYPE, KEYS_SCOPES_FOR_USE,
  KEYS_HELD_ACCOUNT_WHO,
} from '../../constants/accounts.js';

/** The uses whose requests create assets (Open Cloud's Assets API, scope asset:write), as against things made inside an experience. */
const ASSET_USES = new Set(Object.entries(KEYS_SCOPES_FOR_USE).filter(([, scopes]) => scopes.some(([name]) => name === 'asset')).map(([use]) => use));

/**
 * @typedef {import('../../rules/registry.js').Registry} Registry
 * @typedef {import('../../core/activity.js').Activity} Activity
 * @typedef {import('./requests.js').UploadRequest} UploadRequest
 * @typedef {import('./studio.js').Target} Target
 * @typedef {import('./studio.js').PlaceInfo} PlaceInfo
 * @typedef {import('./screening.js').ScreeningProvider} ScreeningProvider
 * @typedef {import('../../secrets/index.js').SecretStore} SecretStore
 * @typedef {{hub?: boolean, device?: string}} Caller  who is deciding: the hub's own dashboard session ({hub: true}) or a paired device ({device: name})
 * @typedef {{content: {type: string, text: string}[], structuredContent?: *, isError: boolean}} ToolResult
 * @typedef {{keyId: string, label: string, owner: {userId: string, name: string|null}|null, source: string, held?: string}} Signer  who signs (never the key's value); held: why it signs nothing (KEYS_HOLD_MODERATED)
 * @typedef {{
 *   resolve: (use: string) => Promise<Signer|null>,
 *   checkOf: (keyId: string) => {ok: boolean, scopes?: {name: string, operations: string[]}[]}|null,
 *   check?: (keyId: string) => Promise<*>,
 *   viaStudio?: (use: string) => boolean,
 *   noteError?: (keyId: string, error: string) => boolean,
 *   heldUsers?: () => {userId: string, label: string}[],
 *   heldUser?: (userId: *, who: string) => string|null,
 * }} KeysHook  the Keys tab (features/keys), bound by the integrator: service.useKeys(hook)
 */

/** A refusal of the agent's arguments, said to the agent as it is. */
export class ToolError extends Error {}

const isRecord = (/** @type {*} */ value) => value && typeof value === 'object' && !Array.isArray(value);
const robux = (/** @type {number} */ amount) => `${Number(amount).toLocaleString('en-US')} Robux`;
const netOf = (/** @type {number} */ price) => robux(Math.floor(price * (1 - UPLOADS_MONETIZATION_MARKETPLACE_CUT)));
const subtitle = (/** @type {string} */ text) => text.slice(0, UPLOADS_CARD_SUBTITLE_MAX_CHARS);
const cutPercent = Math.round(UPLOADS_MONETIZATION_MARKETPLACE_CUT * 100);
const IMAGE_EXTENSIONS = new Set(ASSET_LIMITS.Image.extensions);
const isImageFile = (/** @type {string} */ file) => IMAGE_EXTENSIONS.has(path.extname(file).toLowerCase());
/** Which file a batch row carries: a media row is its own file, the others point at their icon (or -1). @param {*} row */
const rowFile = (row) => row.fileIndex ?? row.index ?? -1;

/**
 * The screening (or the person approving the rest, by: 'user') left this file
 * out of the upload: the error its entry reports, or null. Every runner checks
 * it before sending an entry's file.
 * @param {*} request @param {number} fileIndex
 */
const screenedOut = (request, fileIndex) => {
  const entry = fileIndex >= 0 ? (request.screenedOut || []).find((/** @type {*} */ item) => item.index === fileIndex) : null;
  if (!entry) return null;
  return `${entry.by === 'user' ? UPLOADS_DECLINED_PREFIX : UPLOADS_SCREENED_OUT_PREFIX}${entry.reason}`;
};

/** A file name is usually already the asset name: 'rusty_shovel.png' reads 'Rusty Shovel'. @param {string} file */
export const nameFromFile = (file) => path.basename(file, path.extname(file))
  .replace(/[_-]+/g, ' ')
  .replace(/([a-z0-9])([A-Z])/g, '$1 $2') // not-a-rule: regex character class
  .replace(/\s+/g, ' ')
  .trim()
  .replace(/\b[a-z][a-z0-9]*\b/g, (word) => word[0].toUpperCase() + word.slice(1)); // not-a-rule: regex character class

/**
 * Why each item of a declined request was declined, shaped like a finished
 * request's items (ok: false + error). The reasons are the screening's, per
 * image, whoever pressed Decline; flagged: false marks an item declined only
 * along with the rest.
 * @param {*} request
 */
export function declinedItems(request) {
  const rows = Array.isArray(request.batch) ? request.batch.filter(Boolean) : [];
  const review = request.review?.state === 'done' ? request.review : null;
  const perImage = Array.isArray(review?.images) ? review.images : null;
  const anyFlagged = Boolean(perImage?.some((/** @type {*} */ entry) => entry.verdict !== 'clear'));
  const byScreening = request.decidedBy === 'screening';
  const prefix = byScreening ? UPLOADS_SCREENED_OUT_PREFIX : UPLOADS_DECLINED_PREFIX;
  return rows.map((/** @type {*} */ row) => {
    const item = { name: row.name || row.fileName || null, ...(row.asset != null ? { asset: row.asset } : {}), ok: false };
    const image = perImage?.find((/** @type {*} */ entry) => entry.index === rowFile(row) && entry.index >= 0);
    const imageNote = !image || image.verdict === 'clear' ? ''
      : image.verdict === 'violation' ? image.reason || 'flagged as a violation of the Community Standards'
        : `${image.verdict}: ${image.reason || 'no reason given'}`;
    const own = byScreening ? '' : request.denyReason || '';
    if (imageNote) return { ...item, error: `${prefix}${own ? `${own} (the screening noted: ${imageNote})` : imageNote}` };
    if (own) return { ...item, error: `${prefix}${own}` };
    if (anyFlagged) return { ...item, error: `${prefix}not flagged itself; declined with the rest of the batch`, flagged: false };
    return { ...item, error: `${prefix}${review?.summary || (byScreening ? 'flagged as a violation of the Community Standards' : 'no reason given')}` };
  });
}

// Each media tool: the request type on the card, the Open Cloud asset type,
// and the argument that carries the batch. Open Cloud's own Mesh type only
// takes re-uploads, so a mesh file goes up as a Model and is then inserted.
const MEDIA_TOOLS = /** @type {Record<string, {type: string, assetType: string, itemsKey: string, noun: string, plural?: string, extensions?: readonly string[], insert?: boolean}>} */ ({
  upload_images: { type: 'Images', assetType: 'Image', itemsKey: 'images', noun: 'image' },
  upload_audios: { type: 'Audios', assetType: 'Audio', itemsKey: 'audios', noun: 'audio file' },
  upload_models: { type: 'Models', assetType: 'Model', itemsKey: 'models', noun: 'model' },
  upload_meshes: { type: 'Meshes', assetType: 'Model', itemsKey: 'meshes', noun: 'mesh', plural: 'meshes', extensions: UPLOADS_LIMITS_MESH_EXTENSIONS, insert: true },
});
const plural = (/** @type {*} */ spec) => spec.plural || `${spec.noun}s`;
const nounPlural = (/** @type {string} */ noun) => (noun.endsWith('s') ? `${noun}es` : `${noun}s`);
const extensionsFor = (/** @type {*} */ spec) => [...(spec.extensions || /** @type {*} */ (ASSET_LIMITS)[spec.assetType].extensions)];

/**
 * @param {{rules: Registry, activity: Activity, router: *, dataDir: string, now?: () => number, deps?: Record<string, *>}} ctx
 *   deps (all optional, injectable for tests): fetch, sleep, roblox (a client), secrets (a SecretStore),
 *   safeStorage, screeningProviders ({claude, codex}), screeningProvider (one provider for every engine), spawn,
 *   standards (() => string), argv, env, approvalWaitMs, tmpDir
 */
export function createUploadService({ rules, activity, router, dataDir, now = Date.now, deps = {} }) {
  const dir = path.join(dataDir, 'uploads');
  /** How long an undecided request lasts, read on each use (uploads.approvalExpiryHours). */
  const ttlHours = () => Number(rules.get('uploads.approvalExpiryHours'));
  const queue = new RequestQueue({ dir, now, ttlHours });
  const ledger = new Ledger(dir, { now });
  /** @type {SecretStore} */
  const secrets = deps.secrets ?? createSecretStore({ kind: SECRETS_STORE, dataDir, deps: { safeStorage: deps.safeStorage, now } });
  const accounts = new AccountStore(dir, { secrets, now });
  for (const store of [accounts, queue, ledger]) {
    if (store.loadError) activity.event({ type: 'upload', message: store.loadError.message, serious: store.loadError.serious });
  }
  const roblox = deps.roblox ?? createRobloxClient({ fetch: deps.fetch, sleep: deps.sleep, now });
  const studio = createStudioAccess({ router, now, sleep: deps.sleep, requirePlace: deps.requirePlace });
  // The machine a bad target_studio_id's refusal gives as an example, as v2 did ('<hub>:<id>').
  const exampleMachine = () => String(router?.hubName?.() ?? router?.hub?.() ?? 'machine');
  /**
   * An engine's custom endpoint, read before each screening: screening.codexEndpoint or screening.claudeEndpoint and the key the Keys
   * page stores for it, or null for the program's own sign-in.
   * @param {'codex'|'claude'} engine
   */
  const endpointOf = (engine) => async () => {
    const url = String(rules.get(`screening.${engine}Endpoint`) ?? '').trim();
    return url ? { url, key: await secrets.get(SCREENING_ENDPOINT_KEY_SECRETS[engine]) } : null;
  };
  /** @type {Record<string, ScreeningProvider>} one per screening engine (screening.engine, screening.fallbackEngine) */
  const providers = deps.screeningProviders
    ?? (deps.screeningProvider ? { claude: deps.screeningProvider, codex: deps.screeningProvider } : createScreeningProviders({ spawn: deps.spawn, env: deps.env, now, codexEndpoint: endpointOf('codex'), claudeEndpoint: endpointOf('claude') }));
  /** The engine and model a setting pair chooses, or null for none. @param {string} engineRule @param {string} modelRule */
  const slot = (engineRule, modelRule) => {
    const engine = String(rules.get(engineRule));
    const provider = providers[engine];
    return provider ? { engine, provider, model: String(rules.get(modelRule)), setting: engineRule } : null;
  };
  const standards = deps.standards ?? loadStandards;
  const waitMs = deps.approvalWaitMs ?? UPLOADS_APPROVAL_WAIT_MS;
  const argv = deps.argv ?? process.argv;
  const env = deps.env ?? process.env;
  const forcedLock = argv.includes(UPLOADS_LOCKED_BY_LAUNCH_FLAG) || env[UPLOADS_LOCKED_BY_ENV] === '1';
  const events = new EventEmitter();
  /** @type {Set<Promise<*>>} screenings under way */
  const screenings = new Set();
  /** @type {NodeJS.Timeout|null} */
  let sweepTimer = null;

  // ------------------------------------------------------------ the gate

  // When locked, an approval still records the decision but nothing is sent
  // to Roblox. Checked at the last possible moment, inside the queue, and by
  // what goes up without the queue (animations that need no approval).
  /** Why nothing may be sent now, or null. @param {string} what @param {object} detail */
  const lockedWhy = (what, detail) => {
    if (forcedLock) {
      const d = activity.decide({ constant: 'uploads.UPLOADS_LOCKED_BY_LAUNCH_FLAG', action: 'refuse', summary: `Did not upload ${what}: uploads are locked by the launch flag`, detail: { ...detail, flag: UPLOADS_LOCKED_BY_LAUNCH_FLAG } });
      return d.forAgent();
    }
    if (rules.get('uploads.locked')) {
      const d = activity.decide({ rule: 'uploads.locked', action: 'refuse', summary: `Did not upload ${what}: uploads are locked`, detail });
      return d.forAgent();
    }
    return null;
  };
  queue.beforeRun = (request) => {
    const why = lockedWhy(`request #${request.id}`, { id: request.id });
    if (why) throw new Error(why);
  };

  const willScreen = (/** @type {*} */ request) => Boolean(rules.get('screening.enabled')) && worthScreening(request);
  const hasImages = (/** @type {*} */ request) => (request.files || []).some(isImageFile);
  /** The request's "goes up on its own" switch (uploads.autoUpload.<type>), or null when it has none. @param {*} request */
  const typeRule = (request) => uploadTypeOf(request.tool, hasImages(request))?.rule ?? null;
  /** Whether the request's type may go up without a person. @param {*} request */
  const typeGoesUp = (request) => { const rule = typeRule(request); return rule !== null && Boolean(rules.get(rule)); };
  // An image always needs the screening's verdict or a person's eyes. A
  // request without one has nothing to wait for while its type's switch is on.
  const autoApproveReason = (/** @type {*} */ request) => {
    if (request.noAutoDecide || hasImages(request) || willScreen(request)) return null;
    return typeGoesUp(request) ? 'no-images' : null;
  };
  const willAutoApprove = (/** @type {*} */ request) => autoApproveReason(request) !== null;
  const notify = () => ({ sound: UPLOADS_NOTIFY_SOUND, bringToFront: UPLOADS_NOTIFY_BRING_TO_FRONT });
  /** Tells the app a request now waits on a person (it notifies per UPLOADS_NOTIFY_*). @param {UploadRequest} request */
  const announceIfWaiting = (request) => { if (request.state === 'pending') events.emit('request', { request, notify: notify() }); };

  queue.on('created', (request) => {
    activity.event({ type: 'upload-request', message: `Upload request #${request.id} created: ${request.title}`, id: request.id, tool: request.tool, machine: request.project?.machine });
    if (!willScreen(request) && !willAutoApprove(request)) announceIfWaiting(request);
  });
  queue.on('changed', (request) => events.emit('changed', request));
  const historyWarning = 'Could not save the upload result to history. Copy any asset IDs before restarting the gateway and check Roblox before resending.';
  queue.on('saveFailed', (request, error) => {
    activity.event({ type: 'upload', id: request.id, message: `Request #${request.id}. ${historyWarning} (${errorText(error)})` });
  });

  // ------------------------------------------------------------ credentials

  /** The Keys tab, once bound (useKeys); unbound, the active account's own pick signs. @type {KeysHook|null} */
  let keysHook = null;
  /** @type {Map<string, {at: number, name: string|null}>} creator key ('user:1' / 'group:2') → its Roblox name */
  const names = new Map();
  /** A user's or group's Roblox name, kept a while (UPLOADS_ALT_KEY_NAME_CACHE_MS). @param {{type: string, id: string}} who */
  async function nameOf(who) {
    const k = `${who.type}:${who.id}`;
    const hit = names.get(k);
    if (hit && now() - hit.at < UPLOADS_ALT_KEY_NAME_CACHE_MS) return hit.name;
    const info = who.type === 'group' ? await roblox.groupInfo(who.id) : await roblox.userInfo(who.id);
    const name = info ? (info.displayName || info.name || null) : null;
    names.set(k, { at: now(), name });
    return name;
  }
  /** @param {string|null} kind */
  const useOf = (kind) => (kind ? /** @type {Record<string, string>} */ (ACCOUNTS_USE_FOR_TYPE)[kind] || null : null);
  /** @param {PlaceInfo} place */
  const placeOwner = (place) => ({ type: place.creatorType === 'Group' ? 'group' : 'user', id: String(place.creatorId) });

  /**
   * Which key signs a use now, with its owner (from the key's last check with Open Cloud; a key never checked is
   * checked first) and the owner's name. Unbound from the Keys tab: the active account's pick, owned by the account's user.
   * @param {string|null} use @returns {Promise<Signer|null>}
   */
  async function signerFor(use) {
    if (!use) return null;
    if (keysHook) {
      let signer = await keysHook.resolve(use);
      if (signer && !signer.owner && !keysHook.checkOf(signer.keyId) && keysHook.check) {
        try { await keysHook.check(signer.keyId); } catch { /* the owner stays unknown */ }
        signer = await keysHook.resolve(use);
      }
      if (signer?.owner && !signer.owner.name) signer = { ...signer, owner: { ...signer.owner, name: await nameOf({ type: 'user', id: signer.owner.userId }) } };
      return signer;
    }
    const account = accounts.active();
    const key = await accounts.pick(account, use);
    if (!key || !account) return null;
    const described = await accounts.describe(account);
    const userId = described?.userId ? String(described.userId) : null;
    return { keyId: key.id, label: key.label || 'Unnamed key', owner: userId ? { userId, name: described?.label ?? null } : null, source: key.uses?.includes(use) ? 'slot' : 'generic' };
  }

  /** Whether a key's last check has a scope. @param {string} keyId @param {readonly string[]} scope [name, operation] */
  const keyHas = (keyId, [name, op]) => Boolean(keysHook?.checkOf(keyId)?.scopes?.some((s) => s.name === name && s.operations.includes(op)));

  /**
   * Who an upload is created as, and what an alt's key means for it: a key whose owner is not the user who owns the
   * place creates assets as its owner (UPLOADS_ALT_KEY_CREATES_AS_OWNER), and the kinds an experience can't use from
   * another owner need a "Use" grant (UPLOADS_ALT_KEY_GRANT_TYPES), made at approval when uploads.altKey.grantUse is on
   * and the key may (else the warning says the owner must); things made inside the experience only warn
   * (UPLOADS_ALT_KEY_WARN_EXPERIENCE). Group places: as the group, as before.
   * @param {PlaceInfo} place @param {string|null} kind @param {Signer|null} signer @param {string} [experienceName]
   * @returns {Promise<{creator: {type: string, id: string}, grant: {needed: boolean, universeId: string, experienceName: string, assetType: string, auto: boolean}|null, warning: string|null}>}
   */
  async function ownership(place, kind, signer, experienceName) {
    const own = placeOwner(place);
    const ownerId = signer?.owner?.userId ?? null;
    if (own.type !== 'user' || !ownerId || ownerId === own.id) return { creator: own, grant: null, warning: null };
    const use = useOf(kind);
    const owner = signer?.owner?.name || `user ${ownerId}`;
    const experience = experienceName || place.name || `universe ${place.universeId}`;
    if (use && ASSET_USES.has(use)) {
      if (!UPLOADS_ALT_KEY_CREATES_AS_OWNER) return { creator: own, grant: null, warning: null };
      const creator = { type: 'user', id: ownerId };
      if (!kind || !UPLOADS_ALT_KEY_GRANT_TYPES.includes(kind)) return { creator, grant: null, warning: null };
      // Approving an alt's upload grants it when uploads.altKey.grantUse is on (read on each use; a safety rail: a grant
      // can't be undone) and its key may (asset-permissions:write).
      const allowed = rules.get('uploads.altKey.grantUse') !== false;
      const auto = allowed && keyHas(/** @type {Signer} */ (signer).keyId, UPLOADS_ALT_KEY_GRANT_SCOPE);
      return {
        creator,
        grant: { needed: true, universeId: String(place.universeId), experienceName: experience, assetType: kind, auto, ...(auto ? { text: fill(UPLOADS_ALT_KEY_TEXT.granted, { experience }) } : {}) },
        warning: auto ? null : fill(UPLOADS_ALT_KEY_TEXT.ungranted, { owner, experience, why: allowed ? UPLOADS_ALT_KEY_TEXT.grantScope : UPLOADS_ALT_KEY_TEXT.grantOff }),
      };
    }
    if (!UPLOADS_ALT_KEY_WARN_EXPERIENCE) return { creator: own, grant: null, warning: null };
    const creatorName = (await nameOf(own)) || `user ${own.id}`;
    return { creator: own, grant: null, warning: fill(UPLOADS_ALT_KEY_TEXT.experience, { owner, creator: creatorName, experience }) };
  }

  /** The hub machine's name, when the router knows it. @returns {string|null} */
  const hubName = () => (typeof router?.hubName === 'function' ? router.hubName() : null);

  /**
   * Why nothing may go up as this Roblox user (KEYS_HELD_ACCOUNT_TEXT: the account behind a held key), or null.
   * @param {*} userId @param {'studio'|'cookie'} who
   */
  const heldAs = (userId, who) => keysHook?.heldUser?.(userId, KEYS_HELD_ACCOUNT_WHO[who]) ?? null;
  /** Every held account's refusal by user id, for the Studio's own upload scripts (Luau HELD). @returns {Record<string, string>} */
  const heldForStudio = () => Object.fromEntries((keysHook?.heldUsers?.() ?? []).map((h) => [h.userId, heldAs(h.userId, 'studio') ?? '']));

  /**
   * Who SIGNS the upload is the key the Keys tab resolves for its use (signerFor), or Studio's sign-in where its slot is set to it
   * (KEYS_STUDIO_SIGN_IN_OPTIONAL: Images through Studio's upload_image, only from a hub Studio); who OWNS it is the place's creator,
   * or the key's owner for an alt's asset upload (ownership).
   * @param {PlaceInfo|null} place @param {string|null} kind @param {string} [experienceName] @param {string|null} [machine] the request's Studio's machine
   */
  async function credentialsNow(place, kind, experienceName, machine = null) {
    const account = accounts.active();
    const described = await accounts.describe(account);
    const use = useOf(kind);
    const viaStudio = Boolean(use && kind === 'Images' && keysHook?.viaStudio?.(use));
    if (viaStudio) {
      const hub = hubName();
      const studioWhy = machine && hub && machine !== hub ? fill(UPLOADS_STUDIO_IMAGE_TEXT.notHub, { hub, machine }) : '';
      /** @type {Signer} */
      const signer = /** @type {*} */ ({ keyId: null, label: UPLOADS_STUDIO_IMAGE_TEXT.signer, owner: null, source: 'studio', studio: true });
      return {
        accountId: account?.id || null, label: UPLOADS_STUDIO_IMAGE_TEXT.signer, userId: null, apiKey: '', keyWhy: studioWhy, studio: true, studioWhy,
        cookie: '', cookieAllowed: ACCOUNTS_COOKIE_ALLOWED, signer, creator: place ? placeOwner(place) : null, grant: null, altWarning: null,
      };
    }
    const signer = await signerFor(use);
    const cookieAllowed = ACCOUNTS_COOKIE_ALLOWED;
    const plan = place ? await ownership(place, kind, signer, experienceName) : null;
    return {
      accountId: account?.id || null,
      studio: false,
      studioWhy: '',
      label: signer?.owner?.name || described?.label || 'no account selected',
      userId: signer?.owner?.userId ?? (described?.userId ? String(described.userId) : null),
      // KEYS_HOLD_MODERATED: a held key signs nothing, and nothing else signs in its place.
      apiKey: signer?.held ? '' : signer ? await accounts.keyValue(signer.keyId) : use ? '' : await accounts.keyFor(account, use),
      keyWhy: signer?.held || (signer ? '' : await accounts.whyNoKey(account, use)),
      cookie: cookieAllowed ? await accounts.cookieFor(account) : '',
      cookieAllowed,
      signer,
      creator: plan?.creator ?? (place ? placeOwner(place) : null),
      grant: plan?.grant ?? null,
      altWarning: plan?.warning ?? null,
    };
  }

  /** What is missing, phrased for a person. Never thrown at request time. @param {*} credentials @param {{cookie?: boolean}} [needs] */
  function credentialProblems(credentials, { cookie = false } = {}) {
    const problems = [];
    if (credentials.studio) { if (credentials.studioWhy) problems.push(credentials.studioWhy); } else if (!credentials.apiKey) problems.push(credentials.keyWhy || 'no Open Cloud API key for this kind of asset');
    if (cookie && !credentials.cookie) {
      problems.push(credentials.cookieAllowed ? 'no .ROBLOSECURITY cookie on the active account (badge icons need one)' : 'a .ROBLOSECURITY cookie is not allowed in Settings (badge icons need one)');
    }
    return problems;
  }

  /**
   * Only called at approval time, when something is about to leave. With the request (record), notes who it goes up
   * as (uploadedAs, History). @param {PlaceInfo} place @param {string} kind @param {{cookie?: boolean}} [needs] @param {*} [record]
   */
  async function requireCredentials(place, kind, needs = {}, record = null) {
    const credentials = await credentialsNow(place, kind, record?.project?.game?.name, record?.project?.machine ?? null);
    const problems = credentialProblems(credentials, needs);
    // KEYS_HELD_ACCOUNT_TEXT: badge icons go up as the cookie's account, so never a held one's.
    if (needs.cookie && credentials.cookie && keysHook?.heldUsers?.().length) {
      const identity = await roblox.whoAmI(credentials.cookie).catch(() => null);
      if (!/^\d+$/.test(String(identity?.id)) || Number(identity.id) <= 0) throw new Error(`Could not verify ${KEYS_HELD_ACCOUNT_WHO.cookie} while a Roblox account is on hold in Keys. Check the cookie in Keys and send the request again.`);
      const held = heldAs(identity.id, 'cookie');
      if (held) problems.push(held);
    }
    if (UPLOADS_CREDENTIALS_CHECK_AT_APPROVAL && problems.length) throw new Error(fill(UPLOADS_TEXT_CREDENTIAL_FIX, { problems: problems.join('; ') }));
    if (record && credentials.signer) record.uploadedAs = { userId: credentials.userId, name: credentials.signer.owner?.name ?? null, keyLabel: credentials.signer.label, ...(credentials.studio ? { studio: true } : {}) };
    // The Keys tab's "last used": the key that signs this kind of upload, now that it is about to leave.
    try {
      if (credentials.studio) { /* Studio's sign-in: no key to mark */ } else if (credentials.signer) accounts.markKeyUsed(credentials.signer.keyId);
      else await accounts.markUsed(accounts.active(), useOf(kind));
    } catch { /* a note, never a reason to stop */ }
    return credentials;
  }

  /**
   * Grants the place's experience "Use" of an asset an alt's key just made, when ownership said so (grant.auto).
   * Never fails the upload: the answer goes on the entry. @param {*} credentials @param {string} assetId
   */
  async function grantIfAuto(credentials, assetId) {
    if (!credentials.grant?.auto) return null;
    try {
      await roblox.grantUse({ apiKey: credentials.apiKey, universeId: credentials.grant.universeId, assetIds: [assetId] });
      activity.event({ type: 'upload', message: `Granted ${credentials.grant.experienceName} use of asset ${assetId} (owned by ${credentials.label})` });
      return { ok: true };
    } catch (error) {
      activity.event({ type: 'upload', message: `Granting ${credentials.grant.experienceName} use of asset ${assetId} failed: ${errorText(error)}` });
      return { ok: false, error: errorText(error) };
    }
  }

  /** The request's grant line for History, from its entries. @param {*} credentials @param {*[]} results */
  function grantOf(credentials, results) {
    const tried = results.filter((r) => r.grant);
    if (!credentials.grant?.auto || !tried.length) return null;
    const failed = tried.find((r) => !r.grant.ok);
    return { universeId: credentials.grant.universeId, ok: !failed, ...(failed ? { error: failed.grant.error } : {}) };
  }

  /**
   * The card's read-only signer lines, recomputed on every read (keys can be swapped while a request waits):
   * signer, creator {type, id, name}, grant, warning. @param {*} request
   */
  async function signerCard(request) {
    const p = request.project;
    if (!p?.universeId) return { signer: null, creator: null, grant: null, warning: null };
    /** @type {PlaceInfo} */
    const place = /** @type {*} */ ({ placeId: p.placeId, universeId: p.universeId, name: p.name, creatorType: p.creatorType, creatorId: p.creatorId });
    const c = await credentialsNow(place, request.type, p.game?.name, p.machine ?? null);
    const creator = c.creator ? { ...c.creator, name: await nameOf(c.creator) } : null;
    return { signer: c.signer, creator, grant: c.grant, warning: (c.studio ? c.studioWhy || null : !c.apiKey && c.keyWhy) || c.altWarning || null };
  }

  /** @param {*} credentials @param {{cookie?: boolean}} [needs] */
  function credentialBanner(credentials, needs) {
    const problems = credentialProblems(credentials, needs);
    if (!problems.length) return credentials.altWarning ? { level: 'warn', text: credentials.altWarning } : null;
    return { level: 'warn', text: `This cannot be uploaded yet: ${problems.join('; ')}. The request is still here, and the screening still runs.` };
  }

  // ----------------------------------------------------- the target Studio

  /**
   * Which Studio, which place, which creator. An unpublished place, or one
   * whose creator cannot be read, is refused before anything is queued.
   * @param {string} tool @param {*} args @param {string} kind @param {{cookie?: boolean}} [needs]
   */
  async function targetContext(tool, args, kind, needs = {}) {
    const parsed = parseTarget(args.target_studio_id, exampleMachine());
    if ('problem' in parsed) throw new ToolError(`Every asset tool needs target_studio_id: the open Studio whose place this belongs to. ${parsed.problem}`);
    /** @type {Target} */
    const target = typeof router.target === 'function' ? router.target(parsed.fullId, tool) : parsed;
    let place;
    try { place = await studio.requirePlace(target); } catch (error) { throw new ToolError(errorText(error)); }
    const [game, icon, creatorLabel] = await Promise.all([roblox.gameInfo(place.universeId), roblox.gameIcon(place.universeId), roblox.creatorLabel(placeOwner(place))]);
    const credentials = await credentialsNow(place, kind, game?.name, target.machine);
    const project = {
      target: target.fullId, machine: target.machine, placeId: place.placeId, universeId: place.universeId, name: place.name,
      creatorType: place.creatorType, creatorId: place.creatorId,
      game: { name: game?.name || place.name, icon, playing: game?.playing, visits: game?.visits },
    };
    const fields = [
      { label: 'Studio', value: target.fullId, mono: true },
      { label: 'Place', value: `${place.name} (${place.placeId})`, strong: true },
      { label: 'Universe', value: String(place.universeId), mono: true },
      { label: 'Creator', value: `${creatorLabel || `${place.creatorType.toLowerCase()} ${place.creatorId}`} · from the place` },
      { label: 'Uploads as', value: credentials.signer ? `${credentials.label} (key ${credentials.signer.label})` : credentials.label },
    ];
    return { target, place, credentials, project, fields, credentialWarning: credentialBanner(credentials, needs) };
  }

  const requestBase = (/** @type {string} */ tool, /** @type {string} */ type, /** @type {*} */ context, /** @type {*} */ args) => ({
    tool, type, account: context.credentials.label, accountId: context.credentials.accountId, model: args.model,
    target: context.target.fullId, project: context.project, editable: {},
  });

  /** The duplicate-content warning: a warning, never a block (UPLOADS_LEDGER_DUPLICATE_CONTENT). @param {string} hash @param {string} name */
  function ledgerCheck(hash, name) {
    const previous = ledger.lookup(hash);
    if (!previous) return { banner: null, blocker: null };
    const text = `${name}: this exact file was already uploaded on ${new Date(previous.at).toISOString()} as ${previous.assetType} ${previous.assetId}. Approving creates a second copy.`;
    return { banner: { level: UPLOADS_LEDGER_DUPLICATE_CONTENT, text }, blocker: null };
  }

  /** The description as it goes to Roblox, with the line set in uploads.attribution (none when empty). @param {*} description @param {*} model */
  const attributed = (description, model) => withAttribution(description, model, { template: String(rules.get('uploads.attribution') ?? '') });

  // ------------------------------------------------------- alpha bleeding

  // Every PNG (UPLOADS_IMAGES_BLEED_ALPHA) headed for Roblox is bled
  // into a staged copy first, and that copy is what is probed, snapshotted,
  // screened and uploaded. Copies live only until the queue snapshotted them.
  const stagingRoot = path.join(dir, 'staging');
  const removeStaged = (/** @type {string} */ directory) => {
    try {
      fs.rmSync(directory, { recursive: true, force: true, maxRetries: UPLOADS_STAGING_REMOVE_RETRIES, retryDelay: UPLOADS_STAGING_REMOVE_RETRY_DELAY_MS });
    } catch (error) {
      activity.event({ type: 'upload-staging', message: `Could not remove staged copies in ${directory}: ${errorText(error)}` });
    }
  };
  if (fs.existsSync(stagingRoot)) for (const entry of fs.readdirSync(stagingRoot)) removeStaged(path.join(stagingRoot, entry));

  function imageStage() {
    /** @type {string[]} */
    const directories = [];
    /** @type {string[]} */
    const skipped = [];
    /** @type {Map<string, string>} staged copy -> the name of the file it was made from */
    const names = new Map();
    let seen = 0;
    let bled = 0;
    return {
      /** @param {string} file */
      prepare(file) {
        const resolved = path.resolve(file);
        if (path.extname(resolved).toLowerCase() !== '.png' || !fs.existsSync(resolved)) return resolved; // UPLOADS_IMAGES_BLEED_ALPHA
        seen += 1;
        let output;
        try {
          const input = fs.readFileSync(resolved);
          // Past the pixel cap the card blocks it anyway; do not decode it.
          const side = ASSET_LIMITS.Image.maxPixels;
          if (input.length >= PNG_IHDR_END && (input.readUInt32BE(PNG_WIDTH_AT) > side || input.readUInt32BE(PNG_HEIGHT_AT) > side)) return resolved;
          output = bleedPng(input);
        } catch (error) {
          skipped.push(`${path.basename(resolved)} (${errorText(error)})`);
          return resolved;
        }
        if (!output) return resolved;
        const directory = path.join(stagingRoot, crypto.randomUUID());
        fs.mkdirSync(directory, { recursive: true });
        directories.push(directory);
        // Named by position only, never the agent's name (bug hunt G1); nameOf keeps the name to show.
        const target = path.join(directory, stagedName(bled, resolved));
        fs.writeFileSync(target, output);
        names.set(target, path.basename(resolved));
        bled += 1;
        return target;
      },
      /** The name to show for a file prepare() returned: the original's, for a staged copy. @param {string} file */
      nameOf(file) { return names.get(file) ?? path.basename(file); },
      banners() {
        const banners = [];
        if (bled) banners.push({ level: 'info', text: `Transparent edges were bled on ${bled} of ${seen} PNG${seen === 1 ? '' : 's'} (chipng), so they will not go dark when Roblox scales them. The preview is exactly what uploads.` });
        if (skipped.length) banners.push({ level: 'warn', text: `Could not bleed the edges of ${skipped.join(', ')} - uploading as-is.` });
        return banners;
      },
      dispose() { for (const directory of directories) removeStaged(directory); },
    };
  }

  const fileUrl = (/** @type {number} */ id, /** @type {number} */ index) => fill(UPLOADS_FILE_URL_TEMPLATE, { id, index });
  const previewKind = (/** @type {*} */ file) => (file.mimeType.startsWith('audio') ? 'audio' : file.mimeType.startsWith('video') ? 'video' : file.mimeType.startsWith('image') ? 'image' : 'file');

  /** Icons on passes, products and badges go on the card as a gallery. @param {UploadRequest} request */
  function iconPreview(request) {
    for (const row of request.batch) if (row.fileIndex >= 0) row.url = fileUrl(request.id, row.fileIndex);
    const shown = request.batch.filter((/** @type {*} */ row) => row.url);
    if (shown.length) request.preview = shown.length === 1 ? { kind: 'image', url: shown[0].url } : { kind: 'gallery', urls: shown.map((/** @type {*} */ row) => row.url) };
    queue.save();
  }

  // ------------------------------------------------------- list arguments

  /** @param {*} args @param {string} key @param {{allowFolder?: boolean, extensions?: string[]}} [o] @returns {Record<string, *>[]} */
  function batchItems(args, key, { allowFolder = false, extensions = [] } = {}) {
    let items = Array.isArray(args[key]) ? args[key] : null;
    if (!items && allowFolder && args.folder) {
      const folder = path.resolve(String(args.folder));
      if (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) throw new ToolError(`No such folder: ${folder}`);
      items = fs.readdirSync(folder).filter((entry) => extensions.includes(path.extname(entry).toLowerCase())).sort().map((entry) => ({ file: path.join(folder, entry) }));
      if (!items.length) throw new ToolError(`No ${extensions.join('/')} files in ${folder}.`);
    }
    if (!items) throw new ToolError(allowFolder ? `Give '${key}' (a list) or 'folder' (a directory).` : `'${key}' must be a list with at least one entry.`);
    if (!items.length) throw new ToolError(`'${key}' is empty - nothing to do.`);
    if (items.length > UPLOADS_BATCH_MAX_ITEMS) throw new ToolError(`${items.length} entries is too many for one approval; split it into batches of ${UPLOADS_BATCH_MAX_ITEMS} or fewer.`);
    return items.map((/** @type {*} */ item, /** @type {number} */ index) => {
      if (typeof item === 'string') return { file: item };
      if (!isRecord(item)) throw new ToolError(`'${key}[${index}]' must be an object.`);
      return item;
    });
  }

  /** Probe warnings onto banners, the blockers into one list. @param {*[]} banners @param {string} who @param {*} probe @param {string[]} blockers */
  function probeBanners(banners, who, probe, blockers) {
    for (const warning of probe?.warnings || []) banners.unshift({ level: probe.blocking.includes(warning) ? 'danger' : 'warn', text: `${who}: ${warning}` });
    for (const text of probe?.blocking || []) blockers.push(`${who}: ${text}`);
  }
  /** @param {string[]} blockers */
  const blockedFields = (blockers) => ({ blocked: UPLOADS_BATCH_ONE_BLOCKER_BLOCKS_ALL ? blockers.length > 0 : false, blockedReason: blockers[0] || null });

  /**
   * Every one failing is a failure; some failing is a result the agent still
   * needs, because the ones that worked are permanent.
   * @param {*[]} results @param {string} account
   */
  function summarize(results, account) {
    const failed = results.filter((entry) => !entry.ok);
    if (results.length && failed.length === results.length) {
      const first = failed.find((entry) => !String(entry.error).startsWith(UPLOADS_SCREENED_OUT_PREFIX)) || failed[0];
      const error = /** @type {*} */ (new Error(`All ${results.length} failed. First error: ${first.error}`));
      error.items = results;
      throw error;
    }
    return { items: results, uploaded: results.length - failed.length, failed: failed.length, account };
  }

  // ---------------------------------------- Images through Studio's sign-in

  /**
   * Approved images waiting for Studio's upload_image to fetch them, by unguessable token: each served once (takeOnce), and
   * forgotten after UPLOADS_STUDIO_IMAGE_URL_TTL_MS whether fetched or not. Never a request's file before its approval.
   * @type {Map<string, {bytes: Buffer, type: string, expires: number}>}
   */
  const onceFiles = new Map();
  const sweepOnce = () => { for (const [t, f] of onceFiles) if (f.expires <= now()) onceFiles.delete(t); };
  /** @param {string} file */
  const imageType = (file) => ({ '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.bmp': 'image/bmp', '.tga': 'image/x-tga' })[path.extname(file).toLowerCase()] ?? 'application/octet-stream';

  /**
   * Uploads one approved image with Studio's upload_image (as the Studio's signed-in user): the file is served once at
   * {hub}/api/uploads/once/<token> on the hub's loopback port, so only a hub Studio can fetch it. The asset id, or throws.
   * @param {Target} target @param {string} file @param {Buffer|undefined} content
   */
  async function uploadImageViaStudio(target, file, content) {
    const base = deps.hubUrl?.() ?? null;
    if (!base) throw new Error(UPLOADS_STUDIO_IMAGE_TEXT.noPort);
    const hub = hubName();
    if (hub && target.machine !== hub) throw new Error(fill(UPLOADS_STUDIO_IMAGE_TEXT.notHub, { hub, machine: target.machine }));
    // KEYS_HELD_ACCOUNT_TEXT: upload_image goes up as the Studio's signed-in user, so never a held account (one that can't be read is refused while any is held).
    if (keysHook?.heldUsers?.().length) {
      const who = await studio.signedInUser(target);
      if ('error' in who) throw new Error(`could not read ${KEYS_HELD_ACCOUNT_WHO.studio} while a Roblox account is on hold in Keys, so nothing went up: ${who.error}`);
      const held = heldAs(who.userId, 'studio');
      if (held) throw new Error(held);
      if (!who.userId) throw new Error(`${KEYS_HELD_ACCOUNT_WHO.studio} can't be read while a Roblox account is on hold in Keys, so nothing went up; sign in to Studio there`);
    }
    sweepOnce();
    const token = crypto.randomBytes(UPLOADS_STUDIO_IMAGE_TOKEN_BYTES).toString('hex');
    const bytes = Buffer.isBuffer(content) ? content : fs.readFileSync(file);
    onceFiles.set(token, { bytes, type: imageType(file), expires: now() + UPLOADS_STUDIO_IMAGE_URL_TTL_MS });
    const url = `${base}/api/uploads/once/${token}${path.extname(file).toLowerCase()}`;
    try {
      return await studio.uploadImage(target, url);
    } finally {
      onceFiles.delete(token);
    }
  }

  // ------------------------------------------------------- media uploads

  /**
   * What uploads an approved media batch: each job (asset, name, description, probe.hash) in turn, the ones the
   * screening already sent or left out skipped. Built when the request is made, and again from the stored request
   * when the owner reopens one the screening declined (UPLOADS_OWNER_REVIEW).
   * @param {{spec: *, assetType: string, jobs: *[], place: *, insertParent: *, target: *}} o
   */
  function mediaRunner({ spec, assetType, jobs, place, insertParent, target }) {
    return async (approved, progress, media) => {
      const nowCreds = await requireCredentials(place, spec.type, {}, approved);
      const results = [];
      for (const [index, job] of jobs.entries()) {
        // Uploaded (or tried) earlier on its own, when the screening called it clear: handed back as it was, never sent twice.
        const earlier = approved.partial?.byIndex?.[index];
        if (earlier) { results.push(earlier); continue; }
        // A partial run sends only the files it was given (runPart).
        if (approved.runOnly && !approved.runOnly.includes(index)) continue;
        const skipped = screenedOut(approved, index);
        if (skipped) { results.push({ index, asset: job.asset, name: job.name, ok: false, error: skipped }); continue; }
        progress(`Uploading ${index + 1} of ${jobs.length} as ${nowCreds.label}: ${job.name}`);
        try {
          // Images on Studio's sign-in (KEYS_STUDIO_SIGN_IN_OPTIONAL): the approved file, once, through Studio's upload_image.
          const assetId = nowCreds.studio
            ? await uploadImageViaStudio(target, approved.files[index], media[index])
            : await roblox.createAsset({
              apiKey: nowCreds.apiKey, assetType, displayName: job.name, description: job.description, creator: /** @type {*} */ (nowCreds.creator),
              filePath: approved.files[index], fileContent: media[index],
              onTick: (attempt) => progress(`${job.name}: waiting for Roblox to finish processing (${Math.round((attempt * UPLOADS_ROBLOX_POLL_MS) / 1000)}s)...`),
            });
          try {
            ledger.record(job.probe.hash, { assetId, assetType, name: job.name, universeId: place.universeId, creatorType: place.creatorType, creatorId: place.creatorId });
          } catch (error) {
            activity.event({ type: 'upload', id: approved.id, message: `Uploaded ${job.name} as ${assetId}. Could not save it to the duplicate check ledger (${errorText(error)}). Keep the asset ID and avoid uploading it again.` });
          }
          /** @type {Record<string, *>} */
          const entry = { index, asset: job.asset, name: job.name, ok: true, id: assetId, reference: `rbxassetid://${assetId}` };
          // An alt's asset this experience can't use from another owner: granted now when the Keys tab says so (ownership).
          const granted = await grantIfAuto(nowCreds, assetId);
          if (granted) entry.grant = granted;
          // The upload is permanent whatever happens next, so a failed
          // insert is reported on the entry, never as a failed upload.
          if (insertParent) {
            progress(`Inserting ${job.name} into ${insertParent.resolved} in ${target.fullId}...`);
            try {
              const inserted = await studio.insertAsset(target, { assetId, name: job.name, parentPath: insertParent.path });
              entry.inserted = { ok: true, path: inserted.path, className: inserted.className, meshParts: inserted.meshParts };
            } catch (error) {
              entry.inserted = { ok: false, error: errorText(error) };
            }
          }
          results.push(entry);
        } catch (error) {
          results.push({ index, asset: job.asset, name: job.name, ok: false, error: errorText(error) });
          // KEYS_HOLD_MODERATED: Roblox moderated the key's account: held now, and the rest are not sent.
          if (nowCreds.signer && keysHook?.noteError?.(nowCreds.signer.keyId, errorText(error))) {
            const why = (await keysHook.resolve(useOf(spec.type)))?.held ?? errorText(error);
            for (const [rest, later] of jobs.entries()) if (rest > index && !(approved.runOnly && !approved.runOnly.includes(rest))) results.push({ index: rest, asset: later.asset, name: later.name, ok: false, error: why });
            break;
          }
        }
      }
      approved.grant = grantOf(nowCreds, results);
      return summarize(results, nowCreds.label);
    }
  }

  /** One card, one decision, every file on it. @param {string} tool @param {*} args */
  async function mediaBatchRequest(tool, args) {
    const spec = MEDIA_TOOLS[tool];
    const { assetType } = spec;
    const extensions = extensionsFor(spec);
    const context = await targetContext(tool, args, spec.type);
    const rawItems = batchItems(args, spec.itemsKey, { allowFolder: true, extensions });

    // Where inserted meshes go, resolved in the Studio now: a bad path is
    // refused here rather than discovered after a permanent upload.
    let insertParent = null;
    if (spec.insert) {
      const parentPath = String(args.parent ?? UPLOADS_INSERT_DEFAULT_PARENT).trim() || UPLOADS_INSERT_DEFAULT_PARENT;
      if (UPLOADS_MESHES_CHECK_PARENT_FIRST) {
        try { insertParent = { path: parentPath, resolved: await studio.resolveInsertParent(context.target, parentPath) }; } catch (error) { throw new ToolError(errorText(error)); }
      } else insertParent = { path: parentPath, resolved: parentPath };
    }

    const seen = new Set();
    const items = [];
    for (const [index, item] of rawItems.entries()) {
      const file = item.file ? path.resolve(String(item.file)) : null;
      if (!file) throw new ToolError(`'${spec.itemsKey}[${index}]' needs a file.`);
      if (!extensions.includes(path.extname(file).toLowerCase())) throw new ToolError(`${file} is not accepted for ${spec.type.toLowerCase()}: the gateway uploads ${extensions.join(', ')}.`);
      const dedupe = file.toLowerCase();
      if (UPLOADS_BATCH_REFUSE_DUPLICATE_FILES && seen.has(dedupe)) throw new ToolError(`${file} is listed twice in this batch.`);
      seen.add(dedupe);
      const name = String(item.name || (UPLOADS_NAMING_FROM_FILE ? nameFromFile(file) : '')).trim();
      if (!name) throw new ToolError(`'${spec.itemsKey}[${index}]' needs a name.`);
      items.push({ file, asset: givenPath(file), name, description: item.description });
    }

    const stage = imageStage();
    try {
      let probed;
      try {
        probed = await Promise.all(items.map((item) => probeFile(assetType === 'Image' ? stage.prepare(item.file) : item.file, assetType)));
      } catch (error) { throw new ToolError(errorText(error)); }
      const jobs = items.map((item, index) => ({ ...item, description: attributed(item.description ?? args.description, args.model), probe: probed[index] }));
      const shared = attributed(args.description, args.model);

      const banners = [];
      if (context.credentialWarning) banners.push(context.credentialWarning);
      banners.push(...stage.banners());
      /** @type {string[]} */
      const blockers = [];
      for (const job of jobs) {
        const duplicate = ledgerCheck(job.probe.hash, job.name);
        if (duplicate.banner) banners.unshift(duplicate.banner);
        if (duplicate.blocker) blockers.push(duplicate.blocker);
        probeBanners(banners, job.name, job.probe, blockers);
      }
      const totalBytes = jobs.reduce((sum, job) => sum + job.probe.bytes, 0);
      const place = context.place;

      const request = queue.create({
        ...requestBase(tool, spec.type, context, args),
        title: `Upload ${jobs.length} ${jobs.length === 1 ? spec.noun : plural(spec)}`,
        subtitle: subtitle(jobs.map((job) => job.name).join(', ')),
        fields: [
          { label: spec.type, value: String(jobs.length), strong: true },
          ...context.fields,
          ...(insertParent ? [{ label: 'Inserts into', value: insertParent.resolved, mono: true }] : []),
          { label: 'Total size', value: formatBytes(totalBytes) },
          { label: 'Description', value: shared, block: true },
        ],
        banners,
        files: jobs.map((job) => job.probe.path),
        fileLabels: jobs.map((job) => stage.nameOf(job.probe.path)),
        fileHashes: jobs.map((job) => job.probe.hash),
        ...blockedFields(blockers),
        batchKind: 'media', insertParent,
        batch: jobs.map((job, index) => ({
          index, name: job.name, asset: job.asset, fileName: stage.nameOf(job.probe.path), kind: previewKind(job.probe), mimeType: job.probe.mimeType,
          dimensions: job.probe.width ? `${job.probe.width} x ${job.probe.height}` : '', duration: job.probe.durationLabel || '',
          bytesLabel: job.probe.bytesLabel, description: job.description, url: null,
        })),
        preview: null,
      }, mediaRunner({ spec, assetType, jobs, place, insertParent, target: context.target }));

      for (const row of request.batch) row.url = fileUrl(request.id, row.index);
      const kinds = new Set(request.batch.map((/** @type {*} */ row) => row.kind));
      if (kinds.has('image') && kinds.size === 1) request.preview = { kind: 'gallery', urls: request.batch.map((/** @type {*} */ row) => row.url) };
      else if (request.batch[0].kind === 'audio' || request.batch[0].kind === 'video') request.preview = { kind: request.batch[0].kind, url: request.batch[0].url, mimeType: request.batch[0].mimeType };
      queue.save();
      return request;
    } finally {
      stage.dispose();
    }
  }

  // -------------------------------------------------- passes and products

  /** @type {import('./requests.js').Runner} */
  async function createProducts(approved, progress, media) {
    const { project: place, type, batch: jobs } = approved;
    const isPass = approved.tool === 'upload_game_passes';
    const nowCreds = await requireCredentials(place, type, {}, approved);
    const results = [];
    for (const [index, job] of jobs.entries()) {
      const at = job.fileIndex;
      const skipped = screenedOut(approved, at);
      if (skipped) { results.push({ name: job.name, ok: false, error: skipped }); continue; }
      progress(`Creating ${index + 1} of ${jobs.length} as ${nowCreds.label}: ${job.name}`);
      try {
        const iconArgs = at >= 0 ? { iconPath: approved.files[at], iconContent: media[at] } : {};
        const fields = { apiKey: nowCreds.apiKey, universeId: place.universeId, name: job.name, description: job.description, price: job.price, onSale: rules.get('uploads.monetization.createOnSale') !== false, ...iconArgs };
        const id = isPass ? await roblox.createGamePass(fields) : await roblox.createDeveloperProduct(fields);
        results.push({ name: job.name, ok: true, id, price: job.price, icon: at >= 0 ? approved.fileLabels?.[at] : null });
      } catch (error) {
        results.push({ name: job.name, ok: false, error: errorText(error) });
      }
    }
    return summarize(results, nowCreds.label);
  }

  /** @param {string} tool @param {*} args */
  async function monetizationRequest(tool, args) {
    const isPass = tool === 'upload_game_passes';
    const type = isPass ? 'Gamepasses' : 'Products';
    const noun = isPass ? 'gamepass' : 'developer product';
    const itemsKey = isPass ? 'game_passes' : 'products';
    const context = await targetContext(tool, args, type);
    const rawItems = batchItems(args, itemsKey);

    const stage = imageStage();
    try {
      const jobs = [];
      for (const [index, item] of rawItems.entries()) {
        const name = String(item.name ?? '').trim();
        if (!name) throw new ToolError(`'${itemsKey}[${index}]' needs a name.`);
        if (item.price == null) throw new ToolError(`'${itemsKey}[${index}]' (${name}) needs a price.`);
        if (typeof item.price === 'boolean' || !Number.isInteger(Number(item.price)) || Number(item.price) < 0) throw new ToolError(`'${itemsKey}[${index}]' (${name}): price must be a whole number of Robux.`);
        if (UPLOADS_BATCH_REFUSE_DUPLICATE_NAMES && jobs.some((job) => job.name.toLowerCase() === name.toLowerCase())) throw new ToolError(`"${name}" appears twice in this batch.`);
        let icon = null;
        try { icon = item.icon ? await probeFile(stage.prepare(String(item.icon)), 'Image') : null; } catch (error) { throw new ToolError(errorText(error)); }
        jobs.push({ name, price: Number(item.price), description: attributed(item.description, args.model), icon });
      }

      const place = context.place;
      const existing = isPass ? await roblox.listGamePasses(place.universeId) : await roblox.listDeveloperProducts(context.credentials.apiKey, place.universeId);
      const taken = new Set((existing || []).map((/** @type {*} */ entry) => String(entry.name).toLowerCase()));

      const banners = [];
      if (context.credentialWarning) banners.push(context.credentialWarning);
      banners.push(...stage.banners());
      /** @type {string[]} */
      const blockers = [];
      for (const job of jobs) {
        if (taken.has(job.name.toLowerCase())) banners.unshift({ level: 'danger', text: `A ${noun} named "${job.name}" already exists in this universe. Roblox rejects duplicate names, so that one will fail.` });
        probeBanners(banners, `${job.name} icon`, job.icon, blockers);
      }
      const files = jobs.filter((job) => job.icon).map((job) => job.icon);
      const fileIndex = (/** @type {*} */ job) => (job.icon ? files.indexOf(job.icon) : -1);
      const total = jobs.reduce((sum, job) => sum + job.price, 0);

      const request = queue.create({
        ...requestBase(tool, type, context, args),
        title: `Create ${jobs.length} ${jobs.length === 1 ? noun : nounPlural(noun)}`,
        subtitle: subtitle(jobs.map((job) => `${job.name} · ${robux(job.price)}`).join(', ')),
        fields: [
          { label: type, value: String(jobs.length), strong: true },
          ...context.fields,
          { label: 'Prices', value: jobs.map((job) => `${job.name}: ${robux(job.price)}`).join('\n'), block: true },
          { label: 'You receive', value: `${netOf(total)} per full set sold (after Roblox's ${cutPercent}% cut)` },
        ],
        banners,
        files: files.map((file) => file.path),
        fileLabels: files.map((file) => stage.nameOf(file.path)),
        fileHashes: files.map((file) => file.hash),
        ...blockedFields(blockers),
        batchKind: 'monetization',
        batch: jobs.map((job) => ({
          name: job.name, price: job.price, priceLabel: robux(job.price), net: netOf(job.price), description: job.description,
          duplicate: taken.has(job.name.toLowerCase()), fileIndex: fileIndex(job), url: null,
        })),
      }, createProducts);
      iconPreview(request);
      return request;
    } finally {
      stage.dispose();
    }
  }

  // -------------------------------------------------------------- badges

  /** @type {import('./requests.js').Runner} */
  async function createBadges(approved, progress, media) {
    const { project: place, batch: jobs, paid } = approved;
    const needsCookie = UPLOADS_BADGES_ICON_NEEDS_COOKIE && approved.files.length > 0;
    const nowCreds = await requireCredentials(place, 'Badges', { cookie: needsCookie }, approved);
    const results = [];
    for (const [index, job] of jobs.entries()) {
      // A badge whose icon was flagged is not created at all: badges can
      // never be deleted, and one with the default icon is not what was asked.
      const skipped = UPLOADS_BADGES_SKIP_FLAGGED_ICON ? screenedOut(approved, job.fileIndex) : null;
      if (skipped) { results.push({ name: job.name, ok: false, error: skipped }); continue; }
      progress(`Creating badge ${index + 1} of ${jobs.length} as ${nowCreds.label}: ${job.name}`);
      try {
        const currentQuota = Number(await roblox.badgeQuota(place.universeId));
        const expectedCost = currentQuota > 0 ? 0 : Number(await roblox.badgeCreationPrice());
        if (expectedCost > 0 && !paid && UPLOADS_BADGES_PAID_NEEDS_EXPLICIT_SOURCE) throw new Error(`Free quota ran out and no payment source was authorised (would cost ${robux(expectedCost)}).`);
        const id = await roblox.createBadge({
          apiKey: nowCreds.apiKey, universeId: place.universeId, name: job.name, description: job.description,
          paymentSource: /** @type {*} */ (UPLOADS_BADGES_PAYMENT_SOURCES)[paid || 'user'], expectedCost,
          active: rules.get('uploads.badges.createActive') !== false,
        });
        // Badges are created with the default icon; setting the real one is
        // a separate cookie call that must not undo the creation.
        let icon = null;
        const at = job.fileIndex;
        if (at >= 0) {
          try {
            progress(`Setting the icon for ${job.name}...`);
            const outcome = await roblox.setBadgeIcon({ cookie: nowCreds.cookie, badgeId: id, filePath: approved.files[at], fileContent: media[at] });
            icon = { ok: true, assetId: outcome.assetId };
          } catch (error) {
            icon = { ok: false, error: errorText(error) };
          }
        }
        results.push({ name: job.name, ok: true, id, cost: expectedCost, icon });
      } catch (error) {
        results.push({ name: job.name, ok: false, error: errorText(error) });
      }
    }
    return summarize(results, nowCreds.label);
  }

  /** @param {*} args */
  async function badgesRequest(args) {
    const context = await targetContext('upload_badges', args, 'Badges');
    const rawItems = batchItems(args, 'badges');
    const stage = imageStage();
    try {
      const jobs = [];
      for (const [index, item] of rawItems.entries()) {
        const name = String(item.name ?? '').trim();
        if (!name) throw new ToolError(`'badges[${index}]' needs a name.`);
        if (UPLOADS_BATCH_REFUSE_DUPLICATE_NAMES && jobs.some((job) => job.name.toLowerCase() === name.toLowerCase())) throw new ToolError(`"${name}" appears twice in this batch.`);
        let icon = null;
        try { icon = item.icon ? await probeFile(stage.prepare(String(item.icon)), 'Image') : null; } catch (error) { throw new ToolError(errorText(error)); }
        jobs.push({ name, description: attributed(item.description ?? (UPLOADS_BADGES_DESCRIPTION_FROM_NAME ? name : ''), args.model), icon });
      }
      const paid = args.paid ? String(args.paid) : null;
      if (paid && !Object.hasOwn(UPLOADS_BADGES_PAYMENT_SOURCES, paid)) throw new ToolError(`paid must be ${Object.keys(UPLOADS_BADGES_PAYMENT_SOURCES).map((k) => `'${k}'`).join(' or ')}.`);
      const place = context.place;
      const needsCookie = UPLOADS_BADGES_ICON_NEEDS_COOKIE && jobs.some((job) => job.icon);
      const credentialWarning = credentialBanner(context.credentials, { cookie: needsCookie });

      // Every universe gets a few free badge creations per UTC day; past that
      // each one costs the live price and needs explicit authorisation.
      let quota;
      try { quota = Number(await roblox.badgeQuota(place.universeId)); } catch (error) { throw new ToolError(`Could not read the free badge quota: ${errorText(error)}`); }
      const price = quota >= jobs.length ? 0 : Number(await roblox.badgeCreationPrice());
      const paidCount = Math.max(0, jobs.length - Math.max(0, quota));
      const cost = paidCount * price;
      const unauthorised = UPLOADS_BADGES_PAID_NEEDS_EXPLICIT_SOURCE && paidCount > 0 && !paid;

      const banners = [
        ...(credentialWarning ? [credentialWarning] : []),
        ...stage.banners(),
        { level: 'info', text: 'Badges can never be deleted. Retired badges are renamed and recycled instead of replaced.' },
        { level: 'info', text: 'Names and descriptions pass through moderation - a rejected one comes back as an error with that badge uncreated.' },
      ];
      if (paidCount === 0) banners.unshift({ level: 'info', text: `${quota} free badge creation${quota === 1 ? '' : 's'} left in this universe today - all ${jobs.length} are free.` });
      else if (!unauthorised) banners.unshift({ level: 'danger', text: `Only ${Math.max(0, quota)} free creation${quota === 1 ? '' : 's'} left today. Approving SPENDS ${robux(cost)} from ${paid || 'user'} funds for the other ${paidCount}.` });
      else banners.unshift({ level: 'danger', text: `Only ${Math.max(0, quota)} free creation${quota === 1 ? '' : 's'} left today and the caller did not authorise payment, so this cannot proceed. Deny it, send fewer badges, or re-run with paid="user" or paid="group" to spend ${robux(cost)}.` });
      /** @type {string[]} */
      const blockers = [];
      for (const job of jobs) probeBanners(banners, `${job.name} icon`, job.icon, blockers);
      const files = jobs.filter((job) => job.icon).map((job) => job.icon);
      const fileIndex = (/** @type {*} */ job) => (job.icon ? files.indexOf(job.icon) : -1);

      const request = queue.create({
        ...requestBase('upload_badges', 'Badges', context, args),
        title: `Create ${jobs.length} badge${jobs.length === 1 ? '' : 's'}`,
        subtitle: paidCount === 0 ? 'free (within daily quota)' : !unauthorised ? `${robux(cost)} from ${paid || 'user'} funds` : 'blocked - not enough quota, no payment authorisation',
        fields: [
          { label: 'Badges', value: String(jobs.length), strong: true },
          ...context.fields,
          { label: 'Free quota left today', value: String(quota) },
          { label: 'Cost', value: cost ? robux(cost) : 'free', strong: cost > 0 },
          { label: 'Payment source', value: paid ? `${paid} funds` : 'not authorised' },
        ],
        banners,
        files: files.map((file) => file.path),
        fileLabels: files.map((file) => stage.nameOf(file.path)),
        fileHashes: files.map((file) => file.hash),
        blocked: unauthorised || blockedFields(blockers).blocked,
        blockedReason: unauthorised ? `Not enough free badge quota (${Math.max(0, quota)} left, ${jobs.length} requested) and no payment source was authorised.` : blockers[0] || null,
        batchKind: 'badges', paid,
        batch: jobs.map((job) => ({ name: job.name, description: job.description, fileIndex: fileIndex(job), url: null })),
      }, createBadges);
      iconPreview(request);
      return request;
    } finally {
      stage.dispose();
    }
  }

  /** @type {import('./requests.js').Runner} */
  async function editBadges(approved, progress) {
    const { project: place, batch: jobs } = approved;
    const nowCreds = await requireCredentials(place, 'Badge edits', {}, approved);
    const results = [];
    for (const [index, job] of jobs.entries()) {
      progress(`Patching badge ${index + 1} of ${jobs.length} as ${nowCreds.label}: ${job.name}`);
      try {
        await roblox.updateBadge({ apiKey: nowCreds.apiKey, badgeId: job.badgeId, name: job.nameAfter ?? undefined, description: job.descriptionAfter ?? undefined });
        const after = await roblox.getBadge(job.badgeId).catch(() => null);
        results.push({ asset: job.badgeId, badge_id: job.badgeId, ok: true, id: job.badgeId, name: after?.name ?? job.nameAfter, description: after?.description ?? job.descriptionAfter });
      } catch (error) {
        results.push({ asset: job.badgeId, badge_id: job.badgeId, ok: false, error: errorText(error) });
      }
    }
    return summarize(results, nowCreds.label);
  }

  /** @param {*} args */
  async function badgeUpdatesRequest(args) {
    const context = await targetContext('update_badges', args, 'Badge edits');
    const items = batchItems(args, 'badges');
    const jobs = [];
    for (const [index, item] of items.entries()) {
      const badgeId = String(item.badge_id ?? '').trim();
      if (!/^\d+$/.test(badgeId)) throw new ToolError(`'badges[${index}]': badge_id must be numeric, got '${item.badge_id ?? '(missing)'}'.`);
      if (item.name == null && item.description == null) throw new ToolError(`'badges[${index}]' (badge ${badgeId}): give a new name, a new description, or both.`);
      const badge = await roblox.getBadge(badgeId).catch(() => null);
      jobs.push({ badgeId, current: badge, name: item.name != null ? String(item.name) : null, description: item.description != null ? String(item.description) : null });
    }
    const place = context.place;
    return queue.create({
      ...requestBase('update_badges', 'Badge edits', context, args),
      title: jobs.length === 1 ? `Edit badge: ${jobs[0].current?.name || jobs[0].badgeId}` : `Edit ${jobs.length} badges`,
      subtitle: subtitle(jobs.map((job) => job.current?.name || job.badgeId).join(', ')),
      fields: [{ label: 'Badges', value: String(jobs.length), strong: true }, ...context.fields],
      banners: [
        ...(context.credentialWarning ? [context.credentialWarning] : []),
        { level: 'info', text: 'Text runs through moderation; a rejected name comes back as an error and leaves that badge unchanged. The gateway reads each badge back afterwards to confirm what landed.' },
      ],
      files: [],
      batchKind: 'badge-edits',
      batch: jobs.map((job) => ({
        badgeId: job.badgeId, name: job.current?.name || job.badgeId, asset: job.badgeId, nameBefore: job.current?.name || 'unknown', nameAfter: job.name,
        descriptionBefore: job.current?.description || '', descriptionAfter: job.description,
      })),
    }, editBadges);
  }

  // ------------------------------------------- gamepass and product edits

  /** @type {import('./requests.js').Runner} */
  async function editProducts(approved, progress, media) {
    const { project: place, type, batch: jobs } = approved;
    const isPass = approved.tool === 'update_game_passes';
    const noun = isPass ? 'gamepass' : 'developer product';
    const idKey = isPass ? 'game_pass_id' : 'product_id';
    const nowCreds = await requireCredentials(place, type, {}, approved);
    const results = [];
    for (const [index, job] of jobs.entries()) {
      // A flagged icon skips the whole edit, so no half of it lands.
      const at = job.fileIndex;
      const skipped = screenedOut(approved, at);
      if (skipped) { results.push({ asset: job.id, [idKey]: job.id, ok: false, error: skipped }); continue; }
      progress(`Patching ${noun} ${index + 1} of ${jobs.length} as ${nowCreds.label}: ${job.name}`);
      try {
        const fields = {
          apiKey: nowCreds.apiKey, universeId: place.universeId, name: job.nameAfter ?? undefined, description: job.descriptionAfter ?? undefined,
          price: job.price ?? undefined, isForSale: job.isForSale ?? undefined, ...(at >= 0 ? { iconPath: approved.files[at], iconContent: media[at] } : {}),
        };
        await (isPass ? roblox.updateGamePass({ ...fields, gamePassId: job.id }) : roblox.updateDeveloperProduct({ ...fields, productId: job.id }));
        const after = await (isPass ? roblox.getGamePass(nowCreds.apiKey, place.universeId, job.id) : roblox.getDeveloperProduct(nowCreds.apiKey, place.universeId, job.id)).catch(() => null);
        results.push({
          asset: job.id, [idKey]: job.id, ok: true, id: job.id,
          name: after?.name ?? job.nameAfter ?? job.nameBefore,
          description: after?.description ?? job.descriptionAfter ?? job.descriptionBefore,
          price: priceOf(after) ?? job.price ?? job.currentPrice,
          is_for_sale: after?.isForSale ?? job.isForSale ?? job.currentSale,
          icon: at >= 0 ? approved.fileLabels?.[at] : null,
        });
      } catch (error) {
        results.push({ asset: job.id, [idKey]: job.id, ok: false, error: errorText(error) });
      }
    }
    return summarize(results, nowCreds.label);
  }

  /** @param {string} tool @param {*} args */
  async function monetizationUpdatesRequest(tool, args) {
    const isPass = tool === 'update_game_passes';
    const type = isPass ? 'Gamepass edits' : 'Product edits';
    const noun = isPass ? 'gamepass' : 'developer product';
    const Noun = isPass ? 'Gamepass' : 'Developer product';
    const itemsKey = isPass ? 'game_passes' : 'products';
    const idKey = isPass ? 'game_pass_id' : 'product_id';
    const context = await targetContext(tool, args, type);
    const items = batchItems(args, itemsKey);
    const place = context.place;
    const apiKey = context.credentials.apiKey;
    const read = (/** @type {string} */ key, /** @type {string} */ id) => (isPass ? roblox.getGamePass(key, place.universeId, id) : roblox.getDeveloperProduct(key, place.universeId, id));
    const stage = imageStage();
    try {
      const jobs = [];
      for (const [index, item] of items.entries()) {
        const id = String(item[idKey] ?? '').trim();
        if (!/^\d+$/.test(id)) throw new ToolError(`'${itemsKey}[${index}]': ${idKey} must be numeric, got '${item[idKey] ?? '(missing)'}'.`);
        const where = `'${itemsKey}[${index}]' (${noun} ${id})`;
        if (jobs.some((job) => job.id === id)) throw new ToolError(`${Noun} ${id} appears twice in this batch.`);
        if (item.name == null && item.description == null && item.price == null && item.is_for_sale == null && !item.icon) throw new ToolError(`${where}: give at least one of name, description, price, is_for_sale or icon.`);
        if (item.name != null && !String(item.name).trim()) throw new ToolError(`${where}: name cannot be empty.`);
        if (item.price != null && (!Number.isInteger(Number(item.price)) || Number(item.price) < 0)) throw new ToolError(`${where}: price must be a whole number of Robux.`);
        if (item.is_for_sale != null && typeof item.is_for_sale !== 'boolean') throw new ToolError(`${where}: is_for_sale must be true or false.`);
        const name = item.name != null ? String(item.name).trim() : null;
        if (UPLOADS_BATCH_REFUSE_DUPLICATE_NAMES && name && jobs.some((job) => job.name?.toLowerCase() === name.toLowerCase())) throw new ToolError(`"${name}" appears twice in this batch.`);
        let icon = null;
        try { icon = item.icon ? await probeFile(stage.prepare(String(item.icon)), 'Image') : null; } catch (error) { throw new ToolError(errorText(error)); }
        jobs.push({
          id, current: apiKey ? await read(apiKey, id).catch(() => null) : null, name,
          description: item.description != null ? attributed(item.description, args.model) : null,
          price: item.price != null ? Number(item.price) : null, isForSale: item.is_for_sale ?? null, icon,
        });
      }

      // Renaming onto another item's name is rejected by Roblox, so check
      // against everything in the universe except the one being renamed.
      const existing = isPass ? await roblox.listGamePasses(place.universeId) : apiKey ? await roblox.listDeveloperProducts(apiKey, place.universeId) : null;
      const takenBy = new Map((existing || []).map((/** @type {*} */ entry) => [String(entry.name).toLowerCase(), String(entry.productId ?? entry.gamePassId ?? entry.id)]));
      const duplicate = (/** @type {*} */ job) => Boolean(job.name) && takenBy.has(job.name.toLowerCase()) && takenBy.get(job.name.toLowerCase()) !== job.id;
      const label = (/** @type {*} */ job) => job.current?.name || job.id;
      const priceLabel = (/** @type {*} */ price) => (price == null ? null : robux(price));
      const saleLabel = (/** @type {*} */ value) => (value == null ? null : value ? 'on sale' : 'off sale');

      const banners = [];
      if (context.credentialWarning) banners.push(context.credentialWarning);
      banners.push(...stage.banners());
      banners.push({ level: 'info', text: `Only the fields shown change. Text runs through moderation; the gateway reads each ${noun} back afterwards to confirm what landed.` });
      /** @type {string[]} */
      const blockers = [];
      for (const job of jobs) {
        if (apiKey && !job.current) banners.unshift({ level: 'warn', text: `${Noun} ${job.id} could not be read in this universe - it may not exist or may belong to another game, in which case that one will fail.` });
        if (job.current?.isImmutable) banners.unshift({ level: 'danger', text: `${label(job)} is immutable (for example a commerce product), so Roblox will refuse to change it.` });
        if (duplicate(job)) banners.unshift({ level: 'danger', text: `Another ${noun} is already named "${job.name}". Roblox rejects duplicate names, so that one will fail.` });
        if (job.isForSale === false) banners.unshift({ level: 'warn', text: `${label(job)} is being taken OFF SALE - ${isPass ? 'players can no longer buy it' : 'in-game purchases of it will stop working'}.` });
        probeBanners(banners, `${label(job)} icon`, job.icon, blockers);
      }
      const files = jobs.filter((job) => job.icon).map((job) => job.icon);
      const fileIndex = (/** @type {*} */ job) => (job.icon ? files.indexOf(job.icon) : -1);

      const request = queue.create({
        ...requestBase(tool, type, context, args),
        title: jobs.length === 1 ? `Edit ${noun}: ${label(jobs[0])}` : `Edit ${jobs.length} ${nounPlural(noun)}`,
        subtitle: subtitle(jobs.map(label).join(', ')),
        fields: [{ label: isPass ? 'Gamepasses' : 'Products', value: String(jobs.length), strong: true }, ...context.fields],
        banners,
        files: files.map((file) => file.path),
        fileLabels: files.map((file) => stage.nameOf(file.path)),
        fileHashes: files.map((file) => file.hash),
        ...blockedFields(blockers),
        batchKind: 'monetization-edits',
        batch: jobs.map((job) => ({
          id: job.id, name: label(job), asset: job.id, nameBefore: job.current?.name || 'unknown', nameAfter: job.name, duplicate: duplicate(job),
          price: job.price, isForSale: job.isForSale, currentPrice: priceOf(job.current), currentSale: job.current?.isForSale ?? null,
          priceBefore: priceLabel(priceOf(job.current)) || 'unknown', priceAfter: priceLabel(job.price), net: job.price != null ? netOf(job.price) : null,
          descriptionBefore: job.current?.description || '', descriptionAfter: job.description,
          saleBefore: saleLabel(job.current?.isForSale) || 'unknown', saleAfter: saleLabel(job.isForSale), fileIndex: fileIndex(job), url: null,
        })),
      }, editProducts);
      iconPreview(request);
      return request;
    } finally {
      stage.dispose();
    }
  }

  // ---------------------------------------------------------- animations

  /** @param {Target} target @param {string[]} paths @param {*} options */
  async function uploadStudioAnimations(target, paths, { description, groupId, asWho }) {
    const outcome = await studio.createAnimations(target, { paths, description, groupId, held: heldForStudio() });
    if (outcome.error) return { error: outcome.error };
    const report = outcome.report;
    activity.event({ type: 'upload', machine: target.machine, studio: target.fullId, message: `upload_animations: ${report.uploaded}/${report.total} uploaded as ${report.creatorType}${groupId ? ` ${groupId}` : ''}${report.failed === 0 ? '' : ` (${report.failed} failed)`}` });
    return { report };
  }

  /** @param {Target} target @param {string[]} paths @param {*} options */
  async function uploadKeyAnimations(target, paths, { description, creator, creatorType, keyLabel, asWho }) {
    const creds = await requireCredentials(null, 'Animations');
    const items = [];
    for (const [index, assetPath] of paths.entries()) {
      const exported = await studio.exportAnimation(target, assetPath);
      if ('error' in exported) { items.push({ asset: assetPath, name: assetPath.split('.').pop(), ok: false, error: exported.error }); continue; }
      try {
        const assetId = await roblox.createAsset({
          apiKey: creds.apiKey, assetType: 'Animation', displayName: exported.name, description, creator,
          filePath: `${exported.name}.rbxm`, fileContent: exported.content,
        });
        items.push({ asset: assetPath, name: exported.name, ok: true, id: Number(assetId) || assetId, reference: `rbxassetid://${assetId}` });
      } catch (error) {
        items.push({ asset: assetPath, name: exported.name, ok: false, error: errorText(error) });
        // KEYS_HOLD_MODERATED: Roblox moderated the key's account: held now, and the rest are not sent.
        if (creds.signer && keysHook?.noteError?.(creds.signer.keyId, errorText(error))) {
          const why = (await keysHook.resolve(useOf('Animations') ?? ''))?.held ?? errorText(error);
          for (const rest of paths.slice(index + 1)) items.push({ asset: rest, name: rest.split('.').pop(), ok: false, error: why });
          break;
        }
      }
    }
    const uploaded = items.filter((item) => item.ok).length;
    const report = { route: 'open-cloud', key: keyLabel, creatorType, creatorId: Number(creator.id), total: items.length, uploaded, failed: items.length - uploaded, items };
    activity.event({ type: 'upload', machine: target.machine, studio: target.fullId, message: `upload_animations: ${uploaded}/${items.length} uploaded as ${asWho}${report.failed === 0 ? '' : ` (${report.failed} failed)`}` });
    return report;
  }

  /** @type {import('./requests.js').Runner} */
  async function runAnimations(approved) {
    const target = parseTarget(approved.target);
    if ('problem' in target) throw new Error(target.problem);
    const paths = approved.batch.map((/** @type {*} */ row) => row.asset);
    const options = approved.animation;
    if (options.creator) {
      const report = await uploadKeyAnimations(target, paths, options);
      return summarize(report.items, options.asWho);
    }
    const outcome = await uploadStudioAnimations(target, paths, options);
    if (outcome.error) throw new Error(outcome.error);
    return summarize(outcome.report.items, options.asWho);
  }

  /**
   * upload_animations: KeyframeSequences become Animation assets through
   * AssetService:CreateAssetAsync inside the target Studio, under its
   * signed-in user or group_id. With uploads.autoUpload.animations on (the
   * default) it runs at once; off, it waits on the approval card like the rest.
   * With group_id, the Studio's account must be a member of that group: checked (checkAnimations) before anything
   * runs or is queued, and again by the upload itself. dry_run: that check only, nothing uploaded or queued.
   * @param {*} args
   */
  async function animationsTool(args) {
    const fail = (/** @type {string} */ error) => result({ ok: false, error }, true);
    const raw = String(args.target_studio_id || '').trim();
    if (!raw) return fail('upload_animations requires target_studio_id (machine-prefixed, from list_roblox_studios) of the Studio that holds the KeyframeSequences.');
    const paths = Array.isArray(args.instance_paths) ? args.instance_paths.map((/** @type {*} */ p) => String(p).trim()).filter(Boolean) : [];
    if (!paths.length) return fail('upload_animations requires instance_paths: a list of KeyframeSequence paths, e.g. ["game.Workspace.Rig.AnimSaves.Walk"]. The Animation Editor\'s Save creates them under <Rig>.AnimSaves.');
    const parsed = parseTarget(raw, exampleMachine());
    if ('problem' in parsed) return fail(`upload_animations requires explicit stateless routing. ${parsed.problem}`);
    /** @type {Target} */
    const target = typeof router.target === 'function' ? router.target(parsed.fullId, 'upload_animations') : parsed;
    const description = String(args.description ?? UPLOADS_ANIMATIONS_DEFAULT_DESCRIPTION).trim();
    let groupId = null;
    if (args.group_id !== undefined && args.group_id !== null && String(args.group_id).trim() !== '') {
      if (!/^\d+$/.test(String(args.group_id).trim())) return fail(`upload_animations: group_id must be a numeric Roblox group id, got '${args.group_id}'.`);
      groupId = String(args.group_id).trim();
    }
    const dryRun = args.dry_run === true;
    // The Keys tab's Animations slot on a key (KEYS_STUDIO_SIGN_IN_OPTIONAL): Open Cloud uploads them; on Studio's sign-in, the Studio does.
    if (keysHook?.viaStudio && !keysHook.viaStudio(useOf('Animations') ?? '')) return animationsByKey({ args, target, paths, description, groupId, dryRun, fail });
    // The paths and the account first (uploads nothing): a group needs the Studio's account to be a member of it.
    /** @type {{userId?: number|null, group?: {id: number, name?: string, role?: string, rank?: number}|null}|null} */
    let account = null;
    // KEYS_HELD_ACCOUNT_TEXT: while any account is held, the Studio's is checked first (and again inside the upload script).
    const held = heldForStudio();
    if (groupId || dryRun || Object.keys(held).length) {
      const checked = await studio.checkAnimations(target, { paths, groupId, held });
      if (checked.error) return fail(`upload_animations: ${checked.error}`);
      account = checked.report?.account ?? null;
      const heldWhy = heldAs(account?.userId, 'studio');
      if (heldWhy) return fail(`upload_animations: ${heldWhy}; nothing was uploaded.`);
      if (dryRun) {
        return result({
          ok: true, dry_run: true, uploaded: 0, creatorType: checked.report.creatorType, creatorId: checked.report.creatorId ?? null,
          account, total: checked.report.total, items: checked.report.items,
          note: 'Dry run: nothing was uploaded or queued. Call again without dry_run to upload.',
        });
      }
    }
    const asWho = groupId ? `group ${groupId}${account?.group ? ` (as user ${account.userId}, ${account.group.role ?? 'member'}, rank ${account.group.rank ?? '?'})` : ''}` : "the Studio's signed-in user";
    const animation = { description, groupId, asWho };
    if (rules.get('uploads.autoUpload.animations')) {
      const locked = lockedWhy('animations', { target: target.fullId });
      if (locked) return fail(locked);
      const outcome = await uploadStudioAnimations(target, paths, animation);
      if (outcome.error) return result({ ok: false, stage: 'upload', error: outcome.error }, true);
      const report = outcome.report;
      const ok = report.failed === 0;
      return result({
        ok, creatorType: report.creatorType, creatorId: report.creatorId ?? null, ...(report.account ? { account: report.account } : {}), total: report.total, uploaded: report.uploaded, failed: report.failed, items: report.items,
        note: ok ? UPLOADS_TEXT_ANIMATIONS_OK : UPLOADS_TEXT_ANIMATIONS_FAILED,
      }, !ok && report.uploaded === 0);
    }

    const request = queue.create({
      tool: 'upload_animations', type: 'Animations', account: "the Studio's signed-in user", accountId: null, model: args.model ?? null, target: target.fullId,
      project: { target: target.fullId, machine: target.machine }, editable: {}, noAutoDecide: true,
      title: `Upload ${paths.length} animation${paths.length === 1 ? '' : 's'}`,
      subtitle: subtitle(paths.join(', ')),
      fields: [
        { label: 'Animations', value: String(paths.length), strong: true },
        { label: 'Studio', value: target.fullId, mono: true },
        { label: 'Uploads as', value: asWho },
        { label: 'Description', value: description, block: true },
      ],
      banners: [{ level: 'info', text: 'Animation assets cannot be deleted afterwards, only archived.' }],
      files: [], batchKind: 'animations', animation,
      batch: paths.map((/** @type {string} */ p) => ({ name: p.split('.').pop(), asset: p })),
    }, runAnimations);
    activity.event({ type: 'upload-approval', message: `upload_animations request #${request.id} waits for approval (Animation uploads wait for approval is on)`, id: request.id });
    return finishRequest(request);
  }

  /**
   * upload_animations with a key in the Animations slot: the Studio only serializes each KeyframeSequence
   * (exportAnimation) and the hub uploads the .rbxm through Open Cloud's Assets API (assetType Animation) as
   * group_id, or else as the key's owner. A group-owned key needs asset:read and asset:write (KEYS_SCOPES_FOR_USE);
   * no Studio account has to be in the group. Same approval rule as the Studio route; dry_run uploads nothing.
   * @param {{args: *, target: Target, paths: string[], description: string, groupId: string|null, dryRun: boolean, fail: (e: string) => ToolResult}} o
   */
  async function animationsByKey({ args, target, paths, description, groupId, dryRun, fail }) {
    const credentials = await credentialsNow(null, 'Animations');
    const problems = credentialProblems(credentials);
    if (problems.length) return fail(`upload_animations: ${problems.join('; ')}; nothing was uploaded.`);
    const signer = /** @type {Signer} */ (credentials.signer);
    const keyLabel = signer?.label ?? 'the Animations key';
    const ownerId = signer?.owner?.userId ?? null;
    /** @type {{type: string, id: string}|null} */
    const creator = groupId ? { type: 'group', id: groupId } : ownerId ? { type: 'user', id: String(ownerId) } : null;
    if (!creator) return fail(`upload_animations: the key in the Animations slot (${keyLabel}) has no known owner user, so pass group_id for the group it belongs to; nothing was uploaded.`);
    const missing = signer && keysHook?.checkOf(signer.keyId) ? KEYS_SCOPES_FOR_USE.animation.filter((scope) => !keyHas(signer.keyId, scope)).map(([name, op]) => `${name}:${op}`) : [];
    // The paths first (no group check: the key's own group governs what it may create).
    const checked = await studio.checkAnimations(target, { paths, groupId: null });
    if (checked.error) return fail(`upload_animations: ${checked.error}`);
    const asWho = `${creator.type} ${creator.id} (key ${keyLabel}, Open Cloud)`;
    const creatorType = creator.type === 'group' ? 'Group' : 'User';
    if (dryRun) {
      return result({
        ok: true, dry_run: true, uploaded: 0, route: 'open-cloud', key: keyLabel, creatorType, creatorId: Number(creator.id),
        ...(missing.length ? { missingScopes: missing } : {}), total: checked.report.total, items: checked.report.items,
        note: `Dry run: nothing was uploaded or queued.${missing.length ? ` The key lacks ${missing.join(', ')}, so the upload would fail.` : ''} Call again without dry_run to upload.`,
      });
    }
    const animation = { description, creator, creatorType, keyLabel, asWho };
    if (rules.get('uploads.autoUpload.animations')) {
      const locked = lockedWhy('animations', { target: target.fullId });
      if (locked) return fail(locked);
      const report = await uploadKeyAnimations(target, paths, animation);
      const ok = report.failed === 0;
      return result({ ok, ...report, note: ok ? UPLOADS_TEXT_ANIMATIONS_OK : UPLOADS_TEXT_ANIMATIONS_FAILED }, !ok && report.uploaded === 0);
    }
    const request = queue.create({
      tool: 'upload_animations', type: 'Animations', account: keyLabel, accountId: null, model: args.model ?? null, target: target.fullId,
      project: { target: target.fullId, machine: target.machine }, editable: {}, noAutoDecide: true,
      title: `Upload ${paths.length} animation${paths.length === 1 ? '' : 's'}`,
      subtitle: subtitle(paths.join(', ')),
      fields: [
        { label: 'Animations', value: String(paths.length), strong: true },
        { label: 'Studio', value: target.fullId, mono: true },
        { label: 'Uploads as', value: asWho },
        { label: 'Description', value: description, block: true },
      ],
      banners: [
        { level: 'info', text: 'Animation assets cannot be deleted afterwards, only archived.' },
        ...(missing.length ? [{ level: 'warning', text: `The key ${keyLabel} lacks ${missing.join(', ')}: Roblox will refuse the upload.` }] : []),
      ],
      files: [], batchKind: 'animations', animation,
      batch: paths.map((/** @type {string} */ p) => ({ name: p.split('.').pop(), asset: p })),
    }, runAnimations);
    activity.event({ type: 'upload-approval', message: `upload_animations request #${request.id} waits for approval (Animation uploads wait for approval is on)`, id: request.id });
    return finishRequest(request);
  }

  // ------------------------------------------------------- MCP interface

  // Compact on the wire: the text exists for clients that ignore structuredContent.
  /** @param {*} value @param {boolean} [isError] @returns {ToolResult} */
  const result = (value, isError = false) => ({ content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value, isError });
  const failure = (/** @type {string} */ message) => result({ ok: false, error: message }, true);

  /**
   * How a request reads back to the agent: only what it did not already send
   * or know, and a note only when there is something to act on.
   * @param {UploadRequest|null} request
   */
  function describeOutcome(request) {
    if (!request) return failure('That request no longer exists.');
    const base = {
      request_id: request.id,
      tool: request.tool,
      state: request.state,
      decided_by: request.decidedBy || (request.state === 'pending' ? null : 'user'),
      account: request.result?.account || request.account || null,
      ...(queue.unsavedResults.has(request.id) ? { warning: historyWarning } : {}),
      creator: request.project?.creatorType ? `${request.project.creatorType} ${request.project.creatorId}` : null,
      // A screening that failed, in its own words (Uploads shows only "Not screened: …"; the user: "remove technical stuff").
      ...(request.review?.state === 'error' ? { screening_error: String(request.review.error || 'failed') } : {}),
    };
    const items = request.result?.items;
    const early = earlyUploaded(request);
    // Uploaded on their own before the rest was decided: permanent whatever happens to the rest.
    const sentNote = early ? fill(UPLOADS_TEXT_EARLY_KEPT, { count: early }) : UPLOADS_TEXT_NOTHING_SENT;
    if (request.state === 'completed') {
      const list = (items || []).map((/** @type {*} */ entry) => withFlag(request, entry));
      const failed = request.result?.failed ?? list.filter((/** @type {*} */ entry) => !entry.ok).length;
      const notInserted = list.filter((/** @type {*} */ entry) => entry.inserted && !entry.inserted.ok).length;
      const screened = list.filter((/** @type {*} */ entry) => !entry.ok && String(entry.error || '').startsWith(UPLOADS_SCREENED_OUT_PREFIX)).length;
      const notes = [];
      if (screened) notes.push(fill(UPLOADS_TEXT_PARTLY_UPLOADED, { screened }));
      if (failed - screened > 0) notes.push(fill(UPLOADS_TEXT_SOME_FAILED, { failed: failed - screened }));
      else if (screened) notes.push(UPLOADS_TEXT_REST_PERMANENT);
      if (notInserted) notes.push(fill(UPLOADS_TEXT_NOT_INSERTED, { count: notInserted }));
      return result({ ok: true, ...base, uploaded: request.result?.uploaded ?? list.filter((/** @type {*} */ entry) => entry.ok).length, failed, items: list, ...(notes.length ? { note: notes.join(' ') } : {}) });
    }
    if (request.state === 'denied') {
      const declined = withEarly(request, declinedItems(request));
      const review = request.review?.state === 'done' ? request.review : null;
      const unflagged = declined.filter((/** @type {*} */ entry) => entry.flagged === false).length;
      return result({
        ok: false,
        ...base,
        deny_reason: request.denyReason || null,
        ...(declined.length ? { items: declined } : {}),
        ...(review ? { screening: { verdict: review.verdict, summary: review.summary || '', concerns: review.concerns || [] } } : {}),
        note: [
          sentNote,
          declined.length ? fill(UPLOADS_TEXT_DECLINED_REASONS, { screened: UPLOADS_SCREENED_OUT_PREFIX.trim(), declined: UPLOADS_DECLINED_PREFIX.trim() }) : '',
          UPLOADS_TEXT_ON_DECLINE,
          unflagged ? fill(UPLOADS_TEXT_UNFLAGGED_IN_DECLINED, { count: unflagged }) : '',
        ].filter(Boolean).join(' '),
      }, true);
    }
    const earlyItems = early ? { items: agentItems(request) } : {};
    if (request.resend) return result({ ok: false, ...base, error: request.error, ...earlyItems }, true);
    if (request.state === 'failed') return result({ ok: false, ...base, error: request.error, ...(items ? { items: items.map(stripIndex) } : earlyItems), note: UPLOADS_TEXT_FAILED_AFTER_APPROVAL }, true);
    if (request.state === 'expired') {
      return result({ ok: false, ...base, error: request.error || fill(String(rules.def('uploads.approvalExpiryHours').agentText), { id: request.id, ttlHours: ttlHours() }), ...earlyItems, note: sentNote }, true);
    }
    if (request.state === 'cancelled') {
      return result({
        ok: false, ...base, cancel_reason: request.cancelReason || null,
        cancelled_by: request.cancelledBy?.model ? `agent (${request.cancelledBy.model})` : request.cancelledBy?.by || 'agent',
        ...earlyItems,
        note: early ? sentNote : UPLOADS_TEXT_CANCELLED_NOTE,
      }, true);
    }
    if (request.state === 'approved' || request.state === 'running') {
      return result({ ok: null, ...base, progress: request.progress || null, note: fill(UPLOADS_TEXT_APPROVED_UPLOADING, { id: request.id }) });
    }
    // Pending. Once the screening has spoken, say per image what happened, and what the agent may do about it.
    if (!hasNews(request)) return result({ ok: null, ...base, note: fill(UPLOADS_TEXT_STILL_PENDING, { id: request.id }) });
    const list = agentItems(request);
    const count = (/** @type {string} */ status) => list.filter((/** @type {*} */ entry) => entry.status === status).length;
    const counts = { uploaded: count('uploaded'), flagged: count('flagged'), waiting: count('waiting'), failed: count('failed') };
    const tally = Object.entries(counts).filter(([, n]) => n).map(([status, n]) => `${n} ${status}`).join(', ');
    return result({
      ok: null,
      ...base,
      ...counts,
      items: list,
      ...(request.partial?.error ? { upload_error: request.partial.error } : {}),
      note: [fill(UPLOADS_TEXT_HELD, { tally }), fill(counts.flagged ? UPLOADS_TEXT_HELD_CHOICES : UPLOADS_TEXT_HELD_WAIT, { id: request.id })].join(' '),
    });
  }

  /** A result entry as the agent sees it: no internal file index. @param {*} entry */
  function stripIndex(entry) {
    if (!isRecord(entry) || !('index' in entry)) return entry;
    const { index: _index, ...rest } = entry;
    return rest;
  }

  /** A finished entry the screening left out, with what it was flagged for. @param {UploadRequest} request @param {*} entry */
  function withFlag(request, entry) {
    const plain = stripIndex(entry);
    if (entry?.ok !== false || !Number.isInteger(entry.index)) return plain;
    const flag = flagOf(request.review, entry.index);
    return flag ? { ...plain, ...flagFields(flag) } : plain;
  }

  /** @param {{verdict: string, reason: string, severity?: string, category?: string}} flag */
  const flagFields = (flag) => ({ verdict: flag.verdict, ...(flag.severity ? { severity: flag.severity } : {}), ...(flag.category ? { category: flag.category } : {}), reason: flag.reason });

  /** How many files already went up on their own (runPart). @param {*} request */
  const earlyUploaded = (request) => Object.values(request.partial?.byIndex || {}).filter((/** @type {*} */ entry) => entry?.ok).length;

  /** Rows a request carries, in order. @param {*} request */
  const rowsOf = (request) => (Array.isArray(request.batch) ? request.batch.filter(Boolean) : []);

  /** A declined request's items, with the files that went up earlier shown as uploaded. @param {*} request @param {*[]} declined */
  function withEarly(request, declined) {
    const byIndex = request.partial?.byIndex || {};
    return declined.map((item, pos) => {
      const earlier = byIndex[rowFile(rowsOf(request)[pos] || {})];
      return earlier ? stripIndex(earlier) : item;
    });
  }

  /**
   * Per file, for the agent while a request is not finished: uploaded (with
   * its id), failed, flagged (severity, category, reason; left_out when the
   * screening keeps it off Roblox for good) or waiting for a person.
   * @param {*} request
   */
  function agentItems(request) {
    const earlier = request.partial?.byIndex || {};
    const out = new Map((request.screenedOut || []).map((/** @type {*} */ entry) => [entry.index, entry]));
    return rowsOf(request).map((/** @type {*} */ row) => {
      const i = rowFile(row);
      const item = { name: row.name || row.fileName || null, ...(row.asset != null ? { asset: row.asset } : {}) };
      const done = earlier[i];
      if (done?.ok) return { ...item, status: 'uploaded', id: done.id, reference: done.reference };
      if (done) return { ...item, status: 'failed', error: done.error };
      const left = out.get(i);
      if (left?.by === 'user') return { ...item, status: 'declined', reason: left.reason };
      const flag = flagOf(request.review, i);
      if (left) return { ...item, status: 'flagged', ...flagFields(flag || { verdict: 'violation', reason: left.reason }), left_out: true };
      if (flag) return { ...item, status: 'flagged', ...flagFields(flag) };
      const review = request.review;
      const why = review?.state === 'running' ? 'still being screened'
        : review?.state !== 'done' || !Array.isArray(review.images) || !review.images.some((/** @type {*} */ e) => e.index === i) ? 'not screened'
          : 'a person approves it';
      return { ...item, status: 'waiting', why };
    });
  }

  /** The screening has spoken and something came of it: images uploaded early, or flagged. @param {*} request */
  function hasNews(request) {
    if (!request.settledAt || request.partRunning) return false;
    if (earlyUploaded(request) || request.partial?.error) return true;
    return rowsOf(request).some((/** @type {*} */ row) => flagOf(request.review, rowFile(row)) !== null);
  }

  // ----------------------------------------------------- auto-decisions

  const coverageOk = (/** @type {*} */ request) => !UPLOADS_AUTO_DECIDE_REQUIRE_FULL_COVERAGE || hasCompleteCoverage(request);

  /** Approves on a rule's say-so, recorded in Activity. @param {UploadRequest} request @param {string} rule @param {string} decidedBy @param {string} summary */
  async function autoApprove(request, rule, decidedBy, summary) {
    activity.decide({ rule, action: 'approve', machine: request.project?.machine, summary: `Approved upload request #${request.id} without asking: ${summary}`, detail: { id: request.id, tool: request.tool } });
    await queue.approve(request.id, {}, { decidedBy });
  }

  /** @param {UploadRequest} request @param {string} constant 'area.NAME' @param {string} reason */
  function autoDecline(request, constant, reason) {
    activity.decide({ constant, action: 'decline', machine: request.project?.machine, summary: `Declined upload request #${request.id}: ${reason}`, detail: { id: request.id, tool: request.tool } });
    queue.deny(request.id, reason, { decidedBy: 'screening' });
  }

  /** Nothing to look at: approve now (its type's uploads.autoUpload.<type>). @param {UploadRequest} request */
  async function approveIfNothingToReview(request) {
    if (request.state !== 'pending' || request.blocked) return;
    if (!autoApproveReason(request)) return;
    await autoApprove(request, /** @type {string} */ (typeRule(request)), 'no-images', 'it carries no image to screen');
  }

  /** What a clear or caution verdict may decide. @param {UploadRequest} request @param {string} verdict @param {string} [note] */
  async function applyVerdict(request, verdict, note = '') {
    if (verdict === 'clear' && typeGoesUp(request) && coverageOk(request)) {
      await autoApprove(request, /** @type {string} */ (typeRule(request)), 'screening', `the screening called every image clear${note}`);
      return;
    }
    // A caution verdict always goes to a person (UPLOADS_AUTO_DECIDE_CAUTION),
    // but only the images it is about: the clear ones go now.
    await uploadClearOnes(request);
  }

  /**
   * Partial upload (UPLOADS_UPLOAD_CLEAR_AT_ONCE): the images the screening
   * called clear one by one go up now, under uploads.autoUpload.images;
   * the flagged and unscreened ones stay pending for a person. Image batches
   * only: a pass, product or badge waits whole.
   * @param {UploadRequest} request
   */
  async function uploadClearOnes(request) {
    if (!UPLOADS_UPLOAD_CLEAR_AT_ONCE || !typeGoesUp(request)) return;
    if (request.state !== 'pending' || request.blocked || request.noAutoDecide || request.batchKind !== 'media') return;
    const review = request.review;
    if (review?.state !== 'done' || !Array.isArray(review.images)) return;
    const out = new Set((request.screenedOut || []).map((/** @type {*} */ entry) => entry.index));
    const earlier = request.partial?.byIndex || {};
    const rows = rowsOf(request).map((/** @type {*} */ row) => rowFile(row)).filter((/** @type {number} */ i) => i >= 0 && !out.has(i) && !earlier[i]);
    const clear = rows.filter((/** @type {number} */ i) => review.images.some((/** @type {*} */ entry) => entry.index === i && entry.verdict === 'clear'));
    if (!clear.length || clear.length === rows.length) return;
    const held = rows.length - clear.length;
    const ran = await queue.runPart(request.id, clear, { partBy: 'screening' });
    if (!ran) return;
    const uploaded = clear.filter((/** @type {number} */ i) => ran.partial?.byIndex?.[i]?.ok);
    const outcome = uploaded.length ? `Uploaded ${uploaded.length}` : 'Could not upload any';
    activity.decide({
      rule: /** @type {string} */ (typeRule(request)), action: 'approve', machine: request.project?.machine,
      summary: `${outcome} of ${rowsOf(request).length} from request #${request.id} without asking: the screening called them clear; ${held} wait${held === 1 ? 's' : ''} for a person`,
      detail: { id: request.id, tool: request.tool, uploaded, held, ...(ran.partial?.error ? { error: ran.partial.error } : {}) },
    });
  }

  /** What the screening may decide on its own. @param {UploadRequest} request */
  async function applyScreeningPolicy(request) {
    if (request.state !== 'pending' || request.blocked || request.noAutoDecide) return;
    const verdict = request.review?.verdict;
    if (verdict !== 'violation') return applyVerdict(request, verdict);
    // With the rail off, a violation is a flag like caution: it waits for a person.
    if (!UPLOADS_AUTO_DECIDE_DECLINE_VIOLATIONS) return uploadClearOnes(request);
    // A violation is always declined (UPLOADS_AUTO_DECIDE_DECLINE_VIOLATIONS).
    // Images flagged on their own are left out and the rest go on as their
    // own verdict allows; the whole request is refused only when nothing
    // would be left, or when the violation can't be pinned on single images
    // (UPLOADS_AUTO_DECIDE_SPLIT_VIOLATIONS).
    const split = screeningSplit(request.review);
    const rows = request.batch || [];
    const left = split ? rows.filter((/** @type {*} */ row) => !split.flagged.some((/** @type {*} */ entry) => entry.index === rowFile(row))).length : 0;
    if (!split || !left) {
      autoDecline(request, 'uploads.UPLOADS_AUTO_DECIDE_DECLINE_VIOLATIONS', request.review.summary);
      return;
    }
    const skipped = rows.length - left;
    const banner = {
      level: 'danger',
      text: `The screening flagged ${skipped} of ${rows.length}, so ${skipped === 1 ? 'it is' : 'they are'} left out and the other ${left} go${left === 1 ? 'es' : ''} ahead: ${split.flagged.map((/** @type {*} */ entry) => `${entry.label} (${entry.reason})`).join('; ')}.`,
    };
    queue.update(request, { screenedOut: split.flagged, banners: [banner, ...(request.banners || [])] });
    activity.decide({ constant: 'uploads.UPLOADS_AUTO_DECIDE_SPLIT_VIOLATIONS', action: 'skip', machine: request.project?.machine, summary: `Left ${skipped} of ${rows.length} out of upload request #${request.id}: the screening flagged them`, detail: { id: request.id, flagged: split.flagged.map((/** @type {*} */ e) => e.label) } });
    await applyVerdict(request, split.restVerdict, ` (without the ${skipped} it flagged)`);
  }

  /** The screening's part is over (verdict applied, clear images up): an upload call waiting on it may answer now. @param {UploadRequest} request */
  function markSettled(request) {
    if (request.state === 'pending' && !request.settledAt) queue.update(request, { settledAt: new Date(now()).toISOString() });
  }

  /**
   * Advisory screening, started the moment a request exists and never waited
   * on by the card: the verdict lands when ready.
   * @param {UploadRequest} request
   */
  function startReview(request) {
    if (!willScreen(request)) return;
    const main = /** @type {NonNullable<ReturnType<typeof slot>>} */ (slot('screening.engine', 'screening.model'));
    const fallback = slot('screening.fallbackEngine', 'screening.fallbackModel');
    const effort = String(rules.get('screening.effort'));
    const promptFile = rules.get('screening.promptFile');
    queue.update(request, { review: { state: 'running', model: main.model, engine: main.engine, effort, provider: main.provider.name } });
    const work = Promise.resolve()
      .then(() => {
        const template = typeof deps.prompt === 'function' ? deps.prompt(promptFile) : loadPrompt(promptFile);
        return runScreening(request, {
          ...main, fallback, template, standards: standards(), effort, tmpDir: deps.tmpDir, now,
        });
      })
      .then(async (verdict) => {
        activity.event({ type: 'upload-screening', id: request.id, message: `Screening verdict for request #${request.id}: ${verdict.verdict} (${verdict.engine}${verdict.model ? ` ${verdict.model}` : ''}, ${verdict.calls} call(s))` });
        queue.update(request, { review: { state: 'done', ...verdict } });
        await applyScreeningPolicy(request);
        markSettled(request);
        announceIfWaiting(request);
      })
      .catch((error) => {
        // A failed screening never makes a request harder to approve: a
        // person decides (SCREENING_ON_ERROR).
        queue.update(request, { review: { state: 'error', error: errorText(error) } });
        if (error instanceof EngineMissing) {
          // Not installed: held for a person, naming the setting that chose it.
          queue.update(request, { banners: [{ level: 'warn', text: error.message }, ...(request.banners || [])] });
          activity.decide({ rule: error.setting, action: 'hold', machine: request.project?.machine, summary: `Upload request #${request.id} waits for a person: the screening engine '${error.engine}' is not installed`, agentText: error.message, detail: { id: request.id, engine: error.engine } });
        } else if (error instanceof PromptError) {
          // Missing, unreadable or empty prompt: held for a person, never falls back or auto-approves.
          queue.update(request, { banners: [{ level: 'warn', text: error.message }, ...(request.banners || [])] });
          activity.decide({ rule: 'screening.promptFile', action: 'hold', machine: request.project?.machine, summary: `Upload request #${request.id} waits for a person: the screening prompt could not be read`, agentText: error.message, detail: { id: request.id, promptFile } });
        }
        activity.event({ type: 'upload-screening', id: request.id, message: `Screening failed for request #${request.id}: ${errorText(error)}; a person decides` });
        markSettled(request);
        announceIfWaiting(request);
      });
    screenings.add(work);
    work.finally(() => screenings.delete(work));
  }

  /** For the dashboard: on or off, whether the prompt is readable, and whether each chosen engine's program is there. */
  function screeningStatus() {
    const main = slot('screening.engine', 'screening.model');
    const fallback = slot('screening.fallbackEngine', 'screening.fallbackModel');
    const of = (/** @type {*} */ s) => ({ engine: s.engine, model: s.model, ...(s.provider.status ? s.provider.status() : {}) });
    const promptCheck = checkPromptFile(rules.get('screening.promptFile'));
    const prompt = promptCheck.ok
      ? { ok: true, isDefault: promptCheck.isDefault, file: promptCheck.file }
      : { ok: false, isDefault: Boolean(promptCheck.isDefault), error: promptCheck.error };
    return { enabled: rules.get('screening.enabled'), prompt, provider: main?.provider.name, ...(main ? of(main) : {}), fallback: fallback ? of(fallback) : null };
  }

  /** Screen, auto-approve what needs nobody, then wait for the decision. @param {UploadRequest} request */
  async function finishRequest(request) {
    startReview(request);
    // Awaited, so an agent creating a product with no icon gets its id back
    // from this one call (UPLOADS_APPROVAL_ANSWER_INLINE).
    if (UPLOADS_APPROVAL_ANSWER_INLINE) await approveIfNothingToReview(request);
    else void approveIfNothingToReview(request);
    // Answers early once the screening has spoken and something came of it
    // (clear ones uploaded, some flagged), so the agent can choose: wait, or fix and re-upload.
    const decided = await queue.wait(request.id, waitMs, hasNews);
    return describeOutcome(decided || queue.get(request.id));
  }

  /** @param {*} args */
  async function contextTool(args) {
    const parsed = parseTarget(args.target_studio_id, exampleMachine());
    if ('problem' in parsed) throw new ToolError(`asset_context needs target_studio_id. ${parsed.problem}`);
    /** @type {Target} */
    const target = typeof router.target === 'function' ? router.target(parsed.fullId, 'asset_context') : parsed;
    let place;
    try { place = await studio.requirePlace(target); } catch (error) { throw new ToolError(errorText(error)); }
    const account = accounts.active();
    const described = await accounts.describe(account);
    const creator = { type: place.creatorType === 'Group' ? 'group' : 'user', id: String(place.creatorId) };
    const [game, creatorLabel, quota] = await Promise.all([roblox.gameInfo(place.universeId), roblox.creatorLabel(creator), roblox.badgeQuota(place.universeId).catch(() => null)]);
    /** @type {Record<string, boolean>} */
    const keys = {};
    /** Per kind: the key and its Roblox account, Studio's sign-in, or why nothing goes up (the Keys tab's slots, held accounts refused). @type {Record<string, string>} */
    const uploadsAs = {};
    const who = keysHook?.heldUsers ? await studio.signedInUser(target).catch(() => ({ error: 'unreadable' })) : { error: 'unknown' };
    const studioUser = 'userId' in who ? who.userId : null;
    for (const use of ACCOUNTS_KEYS_USES) {
      if (keysHook?.viaStudio?.(use)) {
        const held = heldAs(studioUser, 'studio');
        keys[use] = false;
        uploadsAs[use] = held ? `refused: ${held}` : `Studio's sign-in: the Studio's own account${studioUser ? ` (this Studio: Roblox user ${studioUser})` : ''}`;
        continue;
      }
      const signer = keysHook ? await signerFor(use) : null;
      if (!keysHook) { keys[use] = Boolean(await accounts.keyFor(account, use)); uploadsAs[use] = keys[use] ? `a key on ${described?.label || 'the account'}` : 'nothing: no key'; continue; }
      keys[use] = Boolean(signer && !signer.held);
      uploadsAs[use] = !signer ? 'nothing: no key in this slot' : signer.held ? `refused: ${signer.held}`
        : `key '${signer.label}' (Roblox user ${signer.owner?.userId ?? 'unknown'}${signer.owner?.name ? `, ${signer.owner.name}` : ''})`;
    }
    const warnings = credentialProblems({ ...(await credentialsNow(place, null)), apiKey: 'x' }, {});
    const cookieAllowed = ACCOUNTS_COOKIE_ALLOWED;
    return result({
      ok: true,
      place: { placeId: place.placeId, universeId: place.universeId, game: game?.name || null },
      creator: { type: creator.type, id: creator.id, label: creatorLabel || `${creator.type} ${creator.id}` },
      uploadsAs,
      ...(studioUser ? { studioSignedInAs: studioUser } : {}),
      openCloudKeys: keys,
      robloSecurityCookie: !cookieAllowed ? 'not allowed in Settings (badge icons will not work)' : described?.hasCookie ? 'present (needed only for badge icons)' : 'missing (badge icons will not work)',
      freeBadgeQuotaToday: quota,
      warnings,
    });
  }

  /**
   * An agent withdrawing a pending request (UPLOADS_CANCEL_WHO: any agent;
   * each cancel is recorded with its model and reason).
   * @param {*} args
   */
  async function cancelTool(args) {
    const id = args.request_id;
    if (id === undefined || id === null || String(id).trim() === '') throw new ToolError('cancel_asset_request needs request_id: the id the upload tool returned.');
    const reason = String(args.reason ?? '').trim();
    if (UPLOADS_CANCEL_REQUIRE_REASON && !reason) throw new ToolError(UPLOADS_CANCEL_REQUIRE_REASON_TEXT);
    await queue.partDone(id);
    const request = queue.get(id);
    if (!request) return failure(`No request ${id}.`);
    if (request.state !== 'pending') return result({ ok: false, request_id: request.id, tool: request.tool, state: request.state, fault: request.resend ? 'gateway' : 'yours', error: cancelRefusal(request) }, true);
    const model = args.model ? String(args.model).trim() : null;
    queue.cancel(request.id, { reason, by: 'agent', model });
    activity.event({ type: 'upload-cancelled', id: request.id, tool: request.tool, message: `Upload request #${request.id} withdrawn${model ? ` (${model})` : ''}: ${reason}${alreadyUploaded(request)}` });
    const early = earlyUploaded(request);
    return result({ ok: true, request_id: request.id, tool: request.tool, state: request.state, cancel_reason: request.cancelReason, ...(early ? { items: agentItems(request) } : {}), note: early ? fill(UPLOADS_TEXT_EARLY_KEPT, { count: early }) : UPLOADS_TEXT_CANCEL_DONE });
  }

  /** @type {Record<string, (args: *) => Promise<UploadRequest>>} */
  const builders = {
    upload_images: (args) => mediaBatchRequest('upload_images', args),
    upload_audios: (args) => mediaBatchRequest('upload_audios', args),
    upload_models: (args) => mediaBatchRequest('upload_models', args),
    upload_meshes: (args) => mediaBatchRequest('upload_meshes', args),
    upload_game_passes: (args) => monetizationRequest('upload_game_passes', args),
    upload_products: (args) => monetizationRequest('upload_products', args),
    update_game_passes: (args) => monetizationUpdatesRequest('update_game_passes', args),
    update_products: (args) => monetizationUpdatesRequest('update_products', args),
    upload_badges: (args) => badgesRequest(args),
    update_badges: (args) => badgeUpdatesRequest(args),
  };

  /**
   * Runs one tool. Never throws: refusals and bad arguments come back as
   * {ok: false, error} results, as in v2.
   * @param {string} name @param {*} [args] @returns {Promise<ToolResult>}
   */
  async function handleTool(name, args = {}) {
    try {
      if (name === 'asset_context') return await contextTool(args);
      if (name === 'asset_request_status') {
        const request = queue.get(args.request_id);
        if (!request) return failure(`No request ${args.request_id}.`);
        if (args.wait === false) return describeOutcome(request);
        // Early only on news that was not there when the agent asked, so polling a held request still waits.
        return describeOutcome(await queue.wait(request.id, waitMs, hasNews(request) ? null : hasNews));
      }
      if (name === 'cancel_asset_request') return await cancelTool(args);
      if (name === 'upload_animations') return await animationsTool(args);
      const builder = builders[name];
      if (!builder) return failure(`Unknown asset tool '${name}'.`);
      return await finishRequest(await builder(args));
    } catch (error) {
      const message = error instanceof ToolError || error instanceof AttributionError || error instanceof RuleRefusal ? errorText(error) : `${name} could not be prepared: ${errorText(error)}`;
      activity.event({ type: 'upload-refused', tool: name, message });
      return failure(message);
    }
  }

  // --------------------------------------------------- the dashboard API

  /**
   * Who may approve or decline: the hub's own dashboard session always, a
   * paired device only with devices.canApprove. Refusals are Decisions.
   * @param {Caller|undefined} caller @param {'approve'|'decline'} action @param {*} id @returns {string} who, for the record
   */
  function approver(caller, action, id) {
    if (caller?.hub === true) return 'hub';
    const device = typeof caller?.device === 'string' && caller.device ? caller.device : null;
    if (!device) {
      if (!UPLOADS_APPROVE_NEEDS_CALLER) return 'unknown';
      throw new RuleRefusal(activity.decide({ constant: 'uploads.UPLOADS_APPROVE_NEEDS_CALLER', action: 'refuse', summary: `Refused to ${action} upload request #${id}: the caller named no device`, agentText: UPLOADS_APPROVE_NEEDS_CALLER_TEXT, detail: { action, id } }));
    }
    if (rules.get('devices.canApprove', { machine: device }) !== true) {
      throw new RuleRefusal(activity.decide({ rule: 'devices.canApprove', action: 'refuse', machine: device, summary: `Refused to ${action} upload request #${id} from '${device}': it may not approve uploads`, agentText: UPLOADS_DEVICE_CANNOT_APPROVE_TEXT, detail: { device, action, id } }));
    }
    return device;
  }

  /**
   * The hub, or a paired device the hub gave this permission (DEVICES_PERMISSIONS). Refusals are Decisions naming it.
   * @param {Caller|undefined} caller @param {string} permission @param {string} what
   */
  function requirePermission(caller, permission, what) {
    if (caller?.hub === true) return;
    const device = typeof caller?.device === 'string' && caller.device ? caller.device : null;
    if (device && rules.get(permission, { machine: device }) === true) return;
    throw new RuleRefusal(activity.decide({ rule: permission, action: 'refuse', ...(device ? { machine: device } : {}), summary: `Refused to ${what}${device ? ` from '${device}'` : ''}: the hub has '${rules.def(permission).title}' off for it`, detail: { device: device ?? 'this caller' } }));
  }

  /** The requests that wait on a person now: pending, past the screening, not about to approve themselves. */
  const needsYouCount = () => queue.pending().filter((request) => request.review?.state !== 'running' && !willAutoApprove(request)).length;

  async function accountsView() {
    const list = await accounts.list();
    await Promise.all(list.map(async (account) => {
      const userId = account?.identity?.id || account?.userId;
      if (account && userId) /** @type {*} */ (account).avatar = await roblox.avatarHeadshot(String(userId));
    }));
    return { accounts: list, active: list.find((account) => account?.isActive) || null, keyUses: ACCOUNTS_KEYS_USES.map((id) => ({ id, label: /** @type {Record<string, string>} */ (ACCOUNTS_KEY_USE_LABELS)[id] || id })) };
  }

  // ------------------------------------------------- the owner's own review

  /**
   * Why a request can't be reopened for the owner's own review, or null (UPLOADS_OWNER_REVIEW): only a media batch
   * the screening declined whole, whose saved copies are still there.
   * @param {UploadRequest|null} request @returns {string|null}
   */
  function ownerReviewProblem(request) {
    if (!UPLOADS_OWNER_REVIEW) return 'reviewing a declined request yourself is off';
    if (!request) return 'there is no such request';
    if (request.state !== 'denied' || request.decidedBy !== 'screening') return `request #${request.id} was not declined by the screening`;
    const spec = MEDIA_TOOLS[request.tool];
    if (!spec || request.batchKind !== 'media') return `request #${request.id} is not an image, audio or video batch`;
    if (spec.insert) return `request #${request.id} inserts what it uploads into a Studio, so it has to be filed again`;
    const files = Array.isArray(request.files) ? request.files : [];
    if (!files.length || !files.every((file) => fs.existsSync(file))) return `the gateway no longer has request #${request.id}'s files, so it has to be filed again`;
    if (!request.project?.universeId) return `request #${request.id} names no place`;
    return null;
  }

  /** The runner a reopened request uploads with, rebuilt from what it stored. @param {UploadRequest} request */
  function revivedRunner(request) {
    const spec = MEDIA_TOOLS[request.tool];
    const jobs = (request.batch || []).map((/** @type {*} */ row, /** @type {number} */ i) => ({ asset: row.asset, name: row.name, description: row.description, probe: { hash: request.fileHashes?.[i] } }));
    const target = parseTarget(request.target ?? request.project?.target);
    return mediaRunner({ spec, assetType: spec.assetType, jobs, place: request.project, insertParent: request.insertParent ?? null, target: 'problem' in target ? null : target });
  }

  /**
   * Restore the work, never an approval. The same runners recheck credentials and the queue verifies the
   * snapshot hashes at upload time. Older cards sometimes kept only display text for an edit.
   * @param {UploadRequest} request @returns {import('./requests.js').Runner|null}
   */
  function pendingRunner(request) {
    const { batch, files, fileHashes, tool } = request;
    /** @param {string} label */
    const field = (label) => Array.isArray(request.fields) ? request.fields.find((/** @type {*} */ f) => f?.label === label)?.value : null;
    if (!Array.isArray(batch) || !batch.length || !batch.every(isRecord)) return null;
    if (!Array.isArray(files) || !Array.isArray(fileHashes) || files.length !== fileHashes.length
      || !files.every((file, i) => typeof file === 'string' && fileHashes[i] && fs.existsSync(file))) return null;
    if (tool === 'upload_animations') {
      if ('problem' in parseTarget(request.target) || !batch.every((/** @type {*} */ row) => row.asset)) return null;
      if (!request.animation) {
        const description = field('Description');
        const asWho = field('Uploads as');
        if (typeof description !== 'string' || typeof asWho !== 'string') return null;
        const cloud = /^(?<type>user|group) (?<id>\d+) \(key (?<label>.+), Open Cloud\)$/.exec(asWho)?.groups;
        const group = /^group (\d+)(?: \(as user .*\))?$/.exec(asWho);
        if (cloud && cloud.label === request.account) {
          const creator = { type: cloud.type, id: cloud.id };
          request.animation = { description, asWho, creator, creatorType: creator.type === 'group' ? 'Group' : 'User', keyLabel: request.account };
        } else if (request.account === "the Studio's signed-in user" && (group || asWho === request.account)) {
          request.animation = { description, asWho, groupId: group?.[1] ?? null };
        } else return null;
      }
      return runAnimations;
    }
    if (!request.project?.universeId || !request.project.creatorId || !request.project.creatorType) return null;
    if (Object.hasOwn(MEDIA_TOOLS, tool)) {
      if (batch.length !== files.length || !batch.every((/** @type {*} */ row) => row.name)) return null;
      if (MEDIA_TOOLS[tool].insert) {
        const resolved = field('Inserts into');
        if (!request.insertParent && typeof resolved === 'string') request.insertParent = { path: resolved, resolved };
        if (!request.insertParent?.path || 'problem' in parseTarget(request.target)) return null;
      }
      return revivedRunner(request);
    }
    if (tool === 'update_badges') return batch.every((/** @type {*} */ row) => row.badgeId) ? editBadges : null;
    if (!batch.every((/** @type {*} */ row) => Number.isInteger(row.fileIndex) && row.fileIndex < files.length)) return null;
    if (tool === 'upload_badges') {
      // The old card was explicit about whose funds (if any) the caller authorised.
      if (request.paid === undefined) {
        const source = field('Payment source');
        request.paid = Object.keys(UPLOADS_BADGES_PAYMENT_SOURCES).find((key) => source === `${key} funds`) ?? null;
        if (!request.paid && source !== 'not authorised') return null;
      }
      if (request.paid !== null && !Object.hasOwn(UPLOADS_BADGES_PAYMENT_SOURCES, request.paid)) return null;
      return createBadges;
    }
    if (tool === 'upload_game_passes' || tool === 'upload_products') return createProducts;
    if (tool === 'update_game_passes' || tool === 'update_products') {
      for (const row of batch) {
        if (!row.id) return null;
        if (row.price === undefined && row.priceAfter != null) {
          const price = Number(String(row.priceAfter).replaceAll(',', '').replace(/ Robux$/, ''));
          if (!Number.isInteger(price) || price < 0 || robux(price) !== row.priceAfter) return null;
          row.price = price;
        }
        if (row.isForSale === undefined && row.saleAfter != null) {
          if (!['on sale', 'off sale'].includes(row.saleAfter)) return null;
          row.isForSale = row.saleAfter === 'on sale';
        }
      }
      return editProducts;
    }
    return null;
  }

  let needsSave = false;
  for (const request of queue.pending()) {
    const runner = pendingRunner(request);
    if (runner) {
      queue.runners.set(request.id, runner);
      // There is no automatic decision in progress after a restart.
      if (!hasImages(request)) request.noAutoDecide = true;
      continue;
    }
    const error = `The gateway could not restore the saved files or instructions. Send the remaining items again.${alreadyUploaded(request)}`;
    Object.assign(request, {
      state: 'failed', resend: true, error, finishedAt: queue.iso(),
      result: { items: rowsOf(request).map(() => ({ ok: false, error })) },
    });
    activity.event({ type: 'upload', id: request.id, message: `Upload request #${request.id}: ${error}` });
    needsSave = true;
  }
  if (needsSave) {
    try { queue.save(); } catch (e) {
      activity.event({ type: 'upload', message: `Could not save the requests that need to be sent again. Check the upload history before resending. ${errorText(e)}` });
    }
  }

  const api = {
    events,
    needsYouCount,
    /**
     * Pending requests (oldest first), history (newest first) and the badge count. History is every kept request
     * (UPLOADS_HISTORY_MAX_ITEMS) unless o.history limits it to that many newest rows (0: none, for callers that only
     * count). @param {{history?: number}} [o]
     */
    list({ history } = {}) {
      const wantHistory = Number.isInteger(history) && /** @type {number} */ (history) >= 0 ? /** @type {number} */ (history) : null;
      const kept = wantHistory === 0 ? [] : queue.history();
      const slice = wantHistory === null ? kept : kept.slice(0, wantHistory);
      return {
        pending: structuredClone(queue.pending()),
        // ownerReviewable: History offers "Review it myself" on it (UPLOADS_OWNER_REVIEW).
        history: slice.length ? structuredClone(slice).map((/** @type {*} */ r) => (ownerReviewProblem(r) ? r : { ...r, ownerReviewable: true })) : [],
        needsYou: needsYouCount(),
        locked: Boolean(rules.get('uploads.locked')) || forcedLock,
        forcedLock,
        screening: screeningStatus(),
      };
    },
    /** @param {*} id */
    get: (id) => { const r = queue.get(id); return r ? structuredClone(r) : null; },
    /**
     * list(), with each pending request's signer lines filled in now (signerCard: signer, creator, grant, warning),
     * since keys can be swapped while a request waits. For GET /api/uploads (read-only JSON serialization: skips
     * deep-cloning the entire history array). @param {{history?: number}} [o]
     */
    async listWithSigners(o = {}) {
      const wantHistory = Number.isInteger(o?.history) && /** @type {number} */ (o.history) >= 0 ? /** @type {number} */ (o.history) : null;
      const kept = wantHistory === 0 ? [] : queue.history();
      const slice = wantHistory === null ? kept : kept.slice(0, wantHistory);
      const pending = queue.pending().map((/** @type {*} */ r) => ({ ...r }));
      await Promise.all(pending.map(async (/** @type {*} */ r) => {
        try { Object.assign(r, await signerCard(r)); } catch { Object.assign(r, { signer: null, creator: null, grant: null, warning: null }); }
      }));
      return {
        pending,
        history: slice.length ? slice.map((/** @type {*} */ r) => (ownerReviewProblem(r) ? r : { ...r, ownerReviewable: true })) : [],
        needsYou: needsYouCount(),
        locked: Boolean(rules.get('uploads.locked')) || forcedLock,
        forcedLock,
        screening: screeningStatus(),
      };
    },
    /** get(id) with its signer lines filled in when it is still pending. @param {*} id */
    async getWithSigner(id) {
      const r = api.get(id);
      if (r && r.state === 'pending') { try { Object.assign(r, await signerCard(r)); } catch { /* the card shows what it had */ } }
      return r;
    },
    needsYouCount,
    busy: () => queue.busy(),
    /**
     * Approves and runs a request; resolves when the upload finished. Per
     * image: declineImages lists the file indexes the person declined; those
     * are left out (each answers `declined: <reason>`) and the rest go ahead.
     * Declining every file declines the request.
     * @param {*} id @param {{caller: Caller, edits?: Record<string, *>, declineImages?: number[], reason?: string}} o
     */
    async approve(id, { caller, edits = {}, declineImages = [], reason = '', confirmOverride = false }) {
      const who = approver(caller, 'approve', id);
      const request = queue.get(id);
      if (!request) throw new Error(`No request ${id}.`);
      // Reopened over the screening (UPLOADS_OWNER_REVIEW): the hub or a device that may review, only after the one confirm.
      if (request.ownerReview && request.state === 'pending') {
        requirePermission(caller, 'devices.canReviewDeclined', `approve upload request #${id}, reopened over the screening`);
        if (confirmOverride !== true) throw new Error(`${UPLOADS_OWNER_REVIEW_CONFIRM_TEXT} (confirm on the dashboard)`);
      }
      const files = Array.isArray(request.files) ? request.files.length : 0;
      const left = [...new Set((Array.isArray(declineImages) ? declineImages : []).map(Number))];
      const bad = left.filter((i) => !Number.isInteger(i) || i < 0 || i >= files);
      if (bad.length) throw new Error(`Request ${id} has no file ${bad.join(', ')} (it has ${files}).`);
      if (left.length && left.length === files) return api.decline(id, { caller, reason });
      // The screening already left the others out: declining the rest leaves nothing to upload, so it declines the request.
      if (left.length) {
        const out = new Set([...(request.screenedOut || []).map((/** @type {*} */ e) => Number(e?.index)), ...left]);
        const rows = Array.isArray(request.batch) ? request.batch.filter(Boolean) : [];
        const nothingLeft = rows.length ? rows.every((/** @type {*} */ row) => out.has(rowFile(row))) : Array.from({ length: files }, (_x, i) => i).every((i) => out.has(i));
        if (nothingLeft) return api.decline(id, { caller, reason });
      }
      if (left.length) {
        if (request.state !== 'pending') throw new Error(`Request ${id} is already ${request.state}.`);
        const why = String(reason || '').trim() || 'the user declined this one and approved the rest';
        const rows = Array.isArray(request.batch) ? request.batch.filter(Boolean) : [];
        const labelOf = (/** @type {number} */ i) => rows.find((/** @type {*} */ row) => rowFile(row) === i)?.name ?? `file ${i + 1}`;
        queue.update(request, { screenedOut: [...(request.screenedOut || []).filter((/** @type {*} */ e) => !left.includes(e.index)), ...left.map((i) => ({ index: i, label: labelOf(i), reason: why, by: 'user' }))] });
        activity.event({ type: 'upload-images-declined', id: request.id, message: `Upload request #${request.id}: ${left.length} of ${files} declined ${who === 'hub' ? 'on the hub' : `from '${who}'`}, the rest approved` });
      }
      // Recorded before the upload runs, so the record survives a crash mid-upload.
      activity.event({ type: 'upload-approved', id: request.id, machine: who === 'hub' ? undefined : who, message: `Upload request #${request.id} approved ${who === 'hub' ? 'on the hub' : `from '${who}'`}` });
      if (request.ownerReview) {
        activity.decide({ constant: 'uploads.UPLOADS_OWNER_REVIEW', action: 'approve', machine: request.project?.machine, summary: `Upload request #${request.id} approved ${who === 'hub' ? 'on the hub' : `from '${who}'`}, although the screening called it a ${request.ownerReview.verdict}`, detail: { id: request.id, decider: who === 'hub' ? 'the hub' : who, declined: left } });
      }
      const done = await queue.approve(id, edits, { decidedBy: 'user', approvedBy: who });
      return structuredClone(done);
    },
    /**
     * "Review it myself" (UPLOADS_OWNER_REVIEW), the hub or a device with devices.canReviewDeclined: a request the screening declined goes back to Waiting as
     * pending, same files, its verdict and reasons in red, never decided again by the screening.
     * @param {*} id @param {{caller: Caller}} o
     */
    reviewMyself(id, { caller }) {
      requirePermission(caller, 'devices.canReviewDeclined', `reopen upload request #${id}`);
      const by = caller.hub === true ? 'the hub' : String(caller.device);
      const request = queue.get(id);
      const problem = ownerReviewProblem(request);
      if (problem || !request) throw new Error(`Request ${id} can't be reopened: ${problem}.`);
      const review = request.review || {};
      const verdict = String(review.verdict || 'violation');
      const reason = String(request.denyReason || review.summary || 'no reason given').trim();
      const flagged = (Array.isArray(review.images) ? review.images : []).filter((/** @type {*} */ e) => e?.verdict && e.verdict !== 'clear').map((/** @type {*} */ e) => ({ index: e.index, label: e.label, verdict: e.verdict, reason: e.reason }));
      const text = fill(UPLOADS_OWNER_REVIEW_BANNER_TEXT, { verdict, reason: /[.!?]$/.test(reason) ? reason : `${reason}.` });
      queue.reopen(id, revivedRunner(request), {
        noAutoDecide: true,
        ownerReview: { at: new Date(now()).toISOString(), verdict, reason, flagged, confirm: UPLOADS_OWNER_REVIEW_CONFIRM_TEXT },
        banners: [{ level: 'danger', text }, ...(request.banners || []).filter((/** @type {*} */ b) => b?.text !== text)],
      });
      activity.decide({ constant: 'uploads.UPLOADS_OWNER_REVIEW', action: 'other', machine: request.project?.machine, summary: `Upload request #${request.id} reopened ${by === 'the hub' ? 'on the hub' : `from '${by}'`} for review: the screening had declined it (${verdict})`, detail: { id: request.id, decider: by, verdict, flagged: flagged.length } });
      return structuredClone(request);
    },
    /**
     * "Screen again": a waiting request whose screening failed or never ran (usage spent, the engine
     * missing, screening off when it came in) is screened again with today's settings, as if it had just come in: the
     * verdict lands on the card and the same rules decide what it may do on its own. Not while one runs, nor once one
     * has answered (a second opinion is a person's call, not a re-roll).
     * @param {*} id @param {{caller: Caller}} o
     */
    rescreen(id, { caller }) {
      approver(caller, 'screen again', id);
      const request = queue.get(id);
      if (!request) throw new Error(`No request ${id}.`);
      const state = request.review?.state;
      const problem = request.state !== 'pending' ? `it is ${request.state}, not waiting`
        : state === 'running' ? 'it is being screened right now'
          : state === 'done' ? 'the screening already answered'
            : request.partRunning ? 'part of it is uploading right now'
              : !rules.get('screening.enabled') ? 'screening is off (Settings > Uploads & screening)'
                : !willScreen(request) ? 'it has nothing the screening looks at'
                  : null;
      if (problem) throw Object.assign(new Error(`Request ${id} can't be screened again: ${problem}.`), { status: 409 }); // not-a-rule: HTTP conflict
      activity.event({ type: 'upload-screening', id: request.id, message: `Upload request #${request.id} screened again from ${caller?.hub === true ? 'the hub' : `'${caller?.device}'`}${request.review?.error ? ` (last time: ${request.review.error})` : ''}` });
      // The last failure's own banner (an engine not installed) goes; a new failure puts its own back.
      const stale = String(request.review?.error ?? '');
      if (stale && (request.banners || []).some((/** @type {*} */ b) => stale.includes(b?.text))) queue.update(request, { banners: request.banners.filter((/** @type {*} */ b) => !stale.includes(b?.text)) });
      startReview(request);
      return structuredClone(request);
    },
    /** @param {*} id @param {{caller: Caller, reason?: string}} o */
    decline(id, { caller, reason = '' }) {
      const who = approver(caller, 'decline', id);
      const request = queue.get(id);
      if (!request) throw new Error(`No request ${id}.`);
      const deny = () => {
        activity.event({ type: 'upload-declined', id: request.id, machine: who === 'hub' ? undefined : who, message: `Upload request #${request.id} declined ${who === 'hub' ? 'on the hub' : `from '${who}'`}${reason ? `: ${reason}` : ''}${alreadyUploaded(request)}` });
        return structuredClone(queue.deny(id, reason, { declinedBy: who }));
      };
      // Its clear images are uploading right now: decline the rest once they are up (a promise only then).
      return request.partRunning ? queue.partDone(id).then(deny) : deny();
    },
    /**
     * A request file's snapshot for the card preview, with the headers to send
     * (UPLOADS_FILE_PREVIEW_HEADERS), or null.
     * @param {*} id @param {number} index
     */
    file(id, index) {
      const file = queue.get(id)?.files?.[Number(index) || 0];
      if (!file || !fs.existsSync(file)) return null;
      return { path: file, headers: UPLOADS_FILE_PREVIEW_HEADERS };
    },

    /**
     * An approved image Studio's upload_image is fetching (uploadImageViaStudio): its bytes and type, once; null for an unknown,
     * used or expired token (UPLOADS_STUDIO_IMAGE_URL_TTL_MS). The token may carry the file's extension.
     * @param {string} raw
     */
    takeOnce(raw) {
      const token = String(raw ?? '').replace(/\.[a-z]+$/i, '');
      const f = onceFiles.get(token);
      if (!f) return null;
      onceFiles.delete(token);
      return f.expires > now() ? { bytes: f.bytes, type: f.type } : null;
    },

    accounts: {
      /** Every account without its secrets: "set 2 days ago", never the value. */
      list: () => accountsView(),
      /**
       * Creates or edits an account (keys one at a time; blank secrets keep
       * what is stored). A cookie is checked with Roblox as it is saved.
       * @param {import('./accounts.js').AccountInput} input @param {{caller: Caller}} o
       */
      async save(input, { caller }) {
        requirePermission(caller, 'devices.canManageKeys', 'change an account');
        const account = await accounts.upsert(input || {});
        if (input?.cookie && ACCOUNTS_COOKIE_VERIFY_ON_SAVE) {
          const identity = await roblox.whoAmI(await accounts.cookieFor(account));
          await accounts.upsert({
            id: account.id, cookieValid: Boolean(identity), cookieCheckedAt: new Date(now()).toISOString(),
            ...(identity ? { identity } : {}),
            ...(identity && !account.label ? { label: identity.displayName || identity.name } : {}),
            ...(identity && !account.userId ? { userId: identity.id } : {}),
          });
        }
        activity.event({ type: 'account', message: `Account ${input?.id ? 'updated' : 'added'}: ${account.label || account.id}` });
        return { account: await accounts.describe(accounts.get(account.id)), ...(await accountsView()) };
      },
      /** @param {string} id @param {{caller: Caller}} o */
      async remove(id, { caller }) {
        requirePermission(caller, 'devices.canManageKeys', 'remove an account');
        await accounts.remove(id);
        activity.event({ type: 'account', message: `Account removed: ${id}` });
        return accountsView();
      },
      /** Tests a stored cookie with Roblox (the "Test" button); the cookie itself never leaves. @param {string} id @param {{caller: Caller}} o */
      async verify(id, { caller }) {
        requirePermission(caller, 'devices.canManageKeys', 'test a cookie');
        const account = accounts.get(id);
        if (!account) throw new Error('No such account.');
        const cookie = await accounts.cookieFor(account);
        if (!cookie) throw new Error('That account has no cookie to check.');
        const identity = await roblox.whoAmI(cookie);
        await accounts.upsert({ id, cookieValid: Boolean(identity), cookieCheckedAt: new Date(now()).toISOString(), ...(identity ? { identity } : {}) });
        return { ok: Boolean(identity), identity, ...(await accountsView()) };
      },
    },
  };

  // ------------------------------------------------------------ the tools

  const TARGET_ARG = { type: 'string', description: 'Machine-prefixed Studio id; its place (must be published) sets the universe and creator.' };
  const MODEL_ARG = { type: 'string', description: "Your official model name, e.g. 'Claude Opus 5'. The gateway adds the attribution line itself." };
  const DESCRIPTION_ARG = { type: 'string', description: 'Player-facing Roblox description for entries without their own; not a note about your task.' };
  const APPROVAL = fill(UPLOADS_TEXT_APPROVAL_CONTRACT, { maxBatch: UPLOADS_BATCH_MAX_ITEMS });
  const ICON = { type: 'string', description: 'Icon image path (.png/.jpg/.bmp, 512x512 recommended).' };
  const lim = ASSET_LIMITS;
  const mb = (/** @type {number} */ bytes) => Math.round(bytes / (1024 * 1024)); // not-a-rule: bytes in a megabyte
  const minutes = (/** @type {number} */ s) => Math.round(s / 60);

  /** @param {*} spec */
  const mediaSchema = (spec) => ({
    type: 'object',
    properties: {
      target_studio_id: TARGET_ARG,
      [spec.itemsKey]: {
        type: 'array',
        description: `The ${plural(spec)} to upload: {file, name?, description?}.`,
        items: {
          type: 'object',
          properties: {
            file: { type: 'string', description: `Absolute path (${extensionsFor(spec).join(', ')}).` },
            name: { type: 'string', description: "Roblox name. Default: the file name tidied up ('rusty_shovel.png' -> 'Rusty Shovel')." },
            description: { type: 'string', description: 'Player-facing description for this entry; overrides the shared one.' },
          },
          additionalProperties: false,
        },
      },
      folder: { type: 'string', description: `Instead of '${spec.itemsKey}': upload every ${spec.noun} file in this directory.` },
      ...(spec.insert ? { parent: { type: 'string', description: `Where each inserted ${spec.noun} goes, e.g. 'game.Workspace.Props'. Default ${UPLOADS_INSERT_DEFAULT_PARENT}.` } } : {}),
      description: DESCRIPTION_ARG,
      model: MODEL_ARG,
    },
    required: ['target_studio_id', 'model'],
    additionalProperties: false,
  });

  /** @param {{itemsKey: string, idKey: string, offSale: string}} o */
  const editSchema = ({ itemsKey, idKey, offSale }) => ({
    type: 'object',
    properties: {
      target_studio_id: TARGET_ARG,
      [itemsKey]: {
        type: 'array',
        description: `Each entry needs ${idKey} and at least one field to change.`,
        items: {
          type: 'object',
          properties: {
            [idKey]: { type: 'string' },
            name: { type: 'string' },
            description: { type: 'string', description: 'Player-facing.' },
            price: { type: 'integer', description: 'Robux.', minimum: 0 },
            is_for_sale: { type: 'boolean', description: `false takes it off sale. ${offSale}` },
            icon: { type: 'string', description: 'New icon image path (.png/.jpg/.bmp, 512x512 recommended).' },
          },
          required: [idKey],
          additionalProperties: false,
        },
      },
      model: MODEL_ARG,
    },
    required: ['target_studio_id', itemsKey, 'model'],
    additionalProperties: false,
  });

  /** @param {string} key */
  const createSchema = (key) => ({
    type: 'object',
    properties: {
      target_studio_id: TARGET_ARG,
      [key]: {
        type: 'array',
        items: {
          type: 'object',
          properties: { name: { type: 'string' }, description: { type: 'string', description: 'Player-facing.' }, price: { type: 'integer', description: 'Robux.', minimum: 0 }, icon: ICON },
          required: ['name', 'price'],
          additionalProperties: false,
        },
      },
      model: MODEL_ARG,
    },
    required: ['target_studio_id', key, 'model'],
    additionalProperties: false,
  });

  /** @typedef {{name: string, description: string, inputSchema: *, readOnly: boolean, handler: (args: *, callCtx?: *) => Promise<ToolResult>}} FeatureTool */
  /** @param {string} name @param {() => string} describe @param {*} inputSchema @param {boolean} [readOnly] @returns {FeatureTool} */
  const tool = (name, describe, inputSchema, readOnly = false) => ({
    name,
    // A getter, so a changed rule shows in the next tool list.
    get description() { return describe(); },
    inputSchema,
    readOnly,
    handler: (args) => handleTool(name, args ?? {}),
  });

  /**
   * upload_videos is gone (UPLOADS_VIDEOS_BY_HAND_TEXT): never listed; a call from an agent's older tool list gets the one line and a Decision.
   * @type {FeatureTool & {hidden: true}}
   */
  const videosByHand = {
    name: 'upload_videos', description: UPLOADS_VIDEOS_BY_HAND_TEXT, inputSchema: { type: 'object' }, readOnly: true, hidden: true,
    handler: async () => {
      activity.decide({ constant: 'uploads.UPLOADS_VIDEOS_BY_HAND_TEXT', action: 'refuse', summary: 'Refused upload_videos: videos are uploaded by hand', agentText: UPLOADS_VIDEOS_BY_HAND_TEXT, detail: { tool: 'upload_videos' } });
      return { content: [{ type: 'text', text: UPLOADS_VIDEOS_BY_HAND_TEXT }], isError: true };
    },
  };

  const tools = [
    videosByHand,
    tool('upload_images', () => `Upload images (max ${lim.Image.maxPixels}x${lim.Image.maxPixels}, ${mb(lim.Image.maxBytes)} MB each) as Image assets; they can't be updated later. ${APPROVAL} ${UPLOADS_TEXT_PARTIAL_SCREENING}`, mediaSchema(MEDIA_TOOLS.upload_images)),
    tool('upload_audios', () => `Upload audio files (max ${minutes(lim.Audio.maxSeconds)} min, ${mb(lim.Audio.maxBytes)} MB each) as Audio assets; uses the monthly audio quota, can't be updated later. ${APPROVAL} ${UPLOADS_TEXT_PARTIAL}`, mediaSchema(MEDIA_TOOLS.upload_audios)),
    tool('upload_models', () => `Upload 3D models (max ${mb(lim.Model.maxBytes)} MB each), each as a package of MeshParts. ${APPROVAL} ${UPLOADS_TEXT_PARTIAL}`, mediaSchema(MEDIA_TOOLS.upload_models)),
    tool('upload_meshes', () => `Upload mesh files (max ${mb(lim.Model.maxBytes)} MB each) as packages of MeshParts and insert each into the Studio (Edit mode) under parent. ${APPROVAL} ${UPLOADS_TEXT_PARTIAL} A failed insert (inserted.error) keeps the upload: insert by id, don't upload again.`, mediaSchema(MEDIA_TOOLS.upload_meshes)),
    tool('upload_game_passes', () => `Create a batch of gamepasses in the Studio's universe; they go on sale at once. ${APPROVAL} ${UPLOADS_TEXT_PARTIAL_ICONS}`, createSchema('game_passes')),
    tool('upload_products', () => `Create a batch of developer products in the Studio's universe; they go on sale at once. ${APPROVAL} ${UPLOADS_TEXT_PARTIAL_ICONS}`, createSchema('products')),
    tool('update_products', () => `Edit existing developer products in the Studio's universe; only the fields given change, and each result reports what actually landed. ${APPROVAL} ${UPLOADS_TEXT_PARTIAL_ICONS}`, editSchema({ itemsKey: 'products', idKey: 'product_id', offSale: 'Off sale breaks in-game purchases of it.' })),
    tool('update_game_passes', () => `Edit existing gamepasses in the Studio's universe; only the fields given change, and each result reports what actually landed. ${APPROVAL} ${UPLOADS_TEXT_PARTIAL_ICONS}`, editSchema({ itemsKey: 'game_passes', idKey: 'game_pass_id', offSale: 'Off sale means players can no longer buy it.' })),
    tool('upload_badges', () => `Create a batch of badges in the Studio's universe; ${UPLOADS_TEXT_BADGE_QUOTA.charAt(0).toLowerCase()}${UPLOADS_TEXT_BADGE_QUOTA.slice(1)} ${APPROVAL} ${UPLOADS_TEXT_PARTIAL_ICONS}`, {
      type: 'object',
      properties: {
        target_studio_id: TARGET_ARG,
        badges: {
          type: 'array',
          items: {
            type: 'object',
            properties: { name: { type: 'string' }, description: { type: 'string', description: 'Player-facing. Default: the name.' }, icon: { type: 'string', description: 'Icon image path.' } },
            required: ['name'],
            additionalProperties: false,
          },
        },
        paid: { type: 'string', enum: Object.keys(UPLOADS_BADGES_PAYMENT_SOURCES), description: UPLOADS_BADGES_PAID_NEEDS_EXPLICIT_SOURCE_TEXT },
        model: MODEL_ARG,
      },
      required: ['target_studio_id', 'badges', 'model'],
      additionalProperties: false,
    }),
    tool('update_badges', () => `Rename and/or re-describe existing badges, e.g. to recycle retired ones; each result reports what actually landed after moderation. ${APPROVAL} ${UPLOADS_TEXT_PARTIAL}`, {
      type: 'object',
      properties: {
        target_studio_id: TARGET_ARG,
        badges: {
          type: 'array',
          items: {
            type: 'object',
            properties: { badge_id: { type: 'string' }, name: { type: 'string' }, description: { type: 'string', description: 'Player-facing.' } },
            required: ['badge_id'],
            additionalProperties: false,
          },
        },
        model: MODEL_ARG,
      },
      required: ['target_studio_id', 'badges', 'model'],
      additionalProperties: false,
    }),
    tool('asset_request_status', () => UPLOADS_TEXT_STATUS_TOOL, {
      type: 'object',
      properties: {
        request_id: { type: 'integer', description: 'From the pending result.' },
        wait: { type: 'boolean', description: 'Default true: block until decided or the wait window ends.' },
      },
      required: ['request_id'],
      additionalProperties: false,
    }, true),
    tool('cancel_asset_request', () => UPLOADS_TEXT_CANCEL_TOOL, {
      type: 'object',
      properties: {
        request_id: { type: 'integer', description: "From the upload tool's result." },
        reason: { type: 'string', description: "Why you are withdrawing it, shown to the user in Activity, e.g. 'User rejected this artwork; a new version follows'." },
        model: { type: 'string', description: "Your official model name, e.g. 'Claude Opus 5'; recorded as who cancelled it." },
      },
      required: ['request_id', 'reason'],
      additionalProperties: false,
    }),
    tool('asset_context', () => 'Read-only: what an upload from this Studio would use - place, universe, creator (group or user), the active account\'s Open Cloud keys and cookie, and free badges left today. Call it first when unsure. Refuses an unpublished place.', {
      type: 'object',
      properties: { target_studio_id: TARGET_ARG },
      required: ['target_studio_id'],
      additionalProperties: false,
    }, true),
    tool('upload_animations', () => (!rules.get('uploads.autoUpload.animations') ? fill(UPLOADS_TEXT_ANIMATIONS_WITH_APPROVAL, { contract: APPROVAL }) : UPLOADS_TEXT_ANIMATIONS_NO_APPROVAL), {
      type: 'object',
      properties: {
        target_studio_id: { type: 'string', description: 'The Studio holding the KeyframeSequences, machine-prefixed.' },
        instance_paths: { type: 'array', items: { type: 'string' }, description: 'KeyframeSequence paths (not containers), e.g. ["game.Workspace.Rig.AnimSaves.Walk"].' },
        description: { type: 'string', description: `Description for every asset. Default '${UPLOADS_ANIMATIONS_DEFAULT_DESCRIPTION}'.` },
        group_id: { type: 'string', description: "Group to own them (any group id). On Studio's sign-in, the Studio's signed-in account must be a member with rights to create the group's assets; membership is checked first. With a key in the Animations slot (not yet proven by a real upload), it must be the group's key (asset:read, asset:write). Default: the signed-in user, or the key's owner." },
        dry_run: { type: 'boolean', description: 'Only check the paths and who would upload them (the account and its group role and rank, or the key): nothing is uploaded or queued.' },
      },
      required: ['target_studio_id', 'instance_paths'],
      additionalProperties: false,
    }),
  ];

  return {
    tools,
    api,
    /** Binds the Keys tab: which key signs each use, its checks, Studio's sign-in where chosen (KeysHook). @param {KeysHook} hook */
    useKeys(hook) { keysHook = hook; },
    handleTool,
    /** The endings a media tool takes from a folder; null for other tools. @param {string} tool @returns {string[]|null} */
    extensionsOf: (tool) => (MEDIA_TOOLS[tool] ? extensionsFor(MEDIA_TOOLS[tool]) : null),
    describeOutcome,
    applyScreeningPolicy,
    queue,
    accounts,
    ledger,
    studio,
    secrets,
    events,
    /** Resolves once every screening under way has landed (for tests and shutdown). */
    async settled() { while (screenings.size) await Promise.allSettled([...screenings]); },
    start() {
      if (sweepTimer) return;
      sweepTimer = setInterval(() => sweep(), UPLOADS_APPROVAL_SWEEP_MS);
      sweepTimer.unref?.();
    },
    stop() {
      if (sweepTimer) clearInterval(sweepTimer);
      sweepTimer = null;
      queue.drain();
    },
    sweep,
  };

  /** Expires undecided requests (uploads.approvalExpiryHours), each a Decision. */
  function sweep() {
    for (const request of queue.sweep()) {
      activity.decide({ rule: 'uploads.approvalExpiryHours', action: 'close', machine: request.project?.machine, summary: `Upload request #${request.id} expired undecided${alreadyUploaded(request)}`, detail: { id: request.id, ttlHours: ttlHours() } });
    }
  }
}

// Where a PNG's width and height sit in its IHDR chunk (format facts).
const PNG_WIDTH_AT = 16; // not-a-rule: PNG format offset
const PNG_HEIGHT_AT = 20; // not-a-rule: PNG format offset
const PNG_IHDR_END = 24; // not-a-rule: PNG format offset
