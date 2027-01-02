// @ts-check
// The Keys tab (the user, 2026-12-05: "We need a keys tab"): one home for every
// secret the gateway uses, and never a value (ACCOUNTS_SECRETS_NEVER_SHOWN).
//
//   Open Cloud keys  name, owner, permissions (Open Cloud's own answer, asked
//                    with "Check permissions"), what each is used for, last
//                    used, status; add, replace, remove, check.
//   The cookie       the badge-icon .ROBLOSECURITY: set, valid, whose.
//   Gateway secrets  the dashboard key, the hub certificate key, paired devices'
//                    tokens, the relay token: what and when, read-only.
//
// Keys and the cookie still live on the uploads feature's account
// (features/uploads/accounts.js), which is what signs uploads, place
// downloads and Publish. The user never used more than one account ("the users
// thing"), so this tab has none: a key added here goes on the active account,
// or on a new "Default" one when there is none. A key's check (its scopes,
// never the key) is kept in keys.json beside the accounts.
import fs from 'node:fs';
import path from 'node:path';
import { describeSecret } from '../../secrets/index.js';
import { secretName } from '../uploads/accounts.js';
import { errorText } from '../../machines/backend.js';
import { ACCOUNTS_KEYS_USES, ACCOUNTS_KEY_USE_LABELS, KEYS_CHECK_TIMEOUT_MS, KEYS_GATEWAY_SECRETS, KEYS_GRANT_USES, KEYS_INTROSPECT_URL, KEYS_SCOPES_FOR_USE, KEYS_STUDIO_SIGN_IN, KEYS_STUDIO_SIGN_IN_LABEL, KEYS_STUDIO_SIGN_IN_OPTIONAL, KEYS_STUDIO_SIGN_IN_TEXT, KEYS_STUDIO_SIGN_IN_USES, KEYS_STUDIO_SIGN_IN_DEFAULT_USES, KEYS_HOLD_MODERATED, KEYS_HELD_ACCOUNT_TEXT, KEYS_HELD_ACCOUNT_WHO, KEYS_MANUAL_HOLD_TEXT, KEYS_MODERATED_MATCH, KEYS_MODERATED_TEXT, KEYS_HOLD_CLEARS_ON_CHECK } from '../../constants/accounts.js';
import { TEST_COPIES_DOWNLOAD_FALLBACK_KEYS, TEST_COPIES_DOWNLOAD_SCOPE } from '../../constants/testCopies.js';
import { UPLOADS_ALT_KEY_GRANT_SCOPE } from '../../constants/uploads.js';
import { SCREENING_ENDPOINT_KEY_SECRETS, SCREENING_ENGINE_LABELS } from '../../constants/screening.js';
import { fill } from '../../core/text.js';
import { isJsonObject, readStore, writeFileAtomic } from '../../core/files.js';

const CHECKS_FILE = 'keys.json'; // not-a-rule: file name
const OWNER_ONLY = 0o600; // not-a-rule: POSIX file mode (owner read/write)
const DEFAULT_ACCOUNT = 'Default'; // not-a-rule: the label of the one account a first key creates
const BAD_REQUEST = 400; // not-a-rule: HTTP status
const UNAUTHORIZED = 401; // not-a-rule: HTTP status
const NOT_FOUND = 404; // not-a-rule: HTTP status
/** Roblox answers a key it doesn't know with a bad-request or unauthorized status. */
const BAD_KEY = [BAD_REQUEST, UNAUTHORIZED];

/** A screening engine's endpoint key name; any other engine is a bad request. @param {string} engine */
const endpointSecret = (engine) => {
  const name = Object.hasOwn(SCREENING_ENDPOINT_KEY_SECRETS, engine) ? SCREENING_ENDPOINT_KEY_SECRETS[/** @type {'codex'|'claude'} */ (engine)] : null;
  if (!name) throw Object.assign(new Error(`No screening engine '${engine}': codex or claude.`), { status: BAD_REQUEST });
  return name;
};
const ERROR_CHARS = 200; // not-a-rule: how much of Roblox's error text a status line keeps
/** Every slot, in the Keys tab's order (no Generic Open Cloud slot any more). */
const SLOT_USES = ACCOUNTS_KEYS_USES;
/** @param {string} use */
const useLabel = (use) => /** @type {Record<string, string>} */ (ACCOUNTS_KEY_USE_LABELS)[use] || use;
/** A slot's required scopes, as {name, operation} (KEYS_SCOPES_FOR_USE). @param {string} use */
const needsOf = (use) => (/** @type {Record<string, string[][]>} */ (KEYS_SCOPES_FOR_USE)[use] ?? []).map(([name, operation]) => ({ name, operation }));
/** The grant's scope where an alt's upload in this slot is granted to the game (KEYS_GRANT_USES). @param {string} use */
const grantNeedsOf = (use) => (KEYS_GRANT_USES.includes(use) ? [{ name: UPLOADS_ALT_KEY_GRANT_SCOPE[0], operation: UPLOADS_ALT_KEY_GRANT_SCOPE[1] }] : []);
/** Which of these scopes a check lacks. @param {Check|null|undefined} check @param {{name: string, operation: string}[]} need */
const lacking = (check, need) => (check?.ok ? need.filter((n) => !check.scopes.some((s) => s.name === n.name && s.operations.includes(n.operation))) : []);
/** Why Studio's sign-in can't take a slot, or null when it can (KEYS_STUDIO_SIGN_IN_OPTIONAL, KEYS_STUDIO_SIGN_IN_USES). @param {string} use */
const studioWhyNot = (use) => (KEYS_STUDIO_SIGN_IN_USES.includes(use) || KEYS_STUDIO_SIGN_IN_OPTIONAL.includes(use) ? null
  : /** @type {Record<string, string>} */ (KEYS_STUDIO_SIGN_IN_TEXT)[use] ?? fill(KEYS_STUDIO_SIGN_IN_TEXT.noStudio, { label: useLabel(use) }));

/**
 * @typedef {{at: string, ok: true, name: string|null, userId: string|null, scopes: {name: string, operations: string[], limited: boolean}[], enabled: boolean, expired: boolean, expiresAt: string|null}
 *   | {at: string, ok: false, bad: boolean, error: string}} Check
 */

/**
 * A key's permission chips: every permission it has (green), then each one
 * its uses need that it lacks (grey). Limited: only for some games or groups.
 * @param {Check|null} check @param {string[]} uses
 * @returns {{granted: {name: string, operations: string[], limited: boolean}[], missing: {name: string, operation: string, for: string[]}[]}|null}
 */
export function permissionChips(check, uses) {
  if (!check?.ok) return null;
  const has = (/** @type {string} */ name, /** @type {string} */ op) => check.scopes.some((s) => s.name === name && s.operations.includes(op));
  /** @type {Map<string, {name: string, operation: string, for: string[]}>} */
  const missing = new Map();
  const all = uses?.length ? uses : Object.keys(KEYS_SCOPES_FOR_USE);
  for (const use of all) {
    for (const [name, op] of /** @type {Record<string, string[][]>} */ (KEYS_SCOPES_FOR_USE)[use] ?? []) {
      if (has(name, op)) continue;
      const k = `${name}:${op}`;
      if (!missing.has(k)) missing.set(k, { name, operation: op, for: [] });
      /** @type {*} */ (missing.get(k)).for.push(use);
    }
  }
  // A key "used for everything" (no uses ticked) only shows what it has: it isn't expected to cover every kind.
  return { granted: check.scopes, missing: uses?.length ? [...missing.values()] : [] };
}

/**
 * One word for a key's state: 'missing' (no value stored), 'unchecked',
 * 'ok', 'short' (works, but lacks a permission its uses need), 'expired',
 * 'off' (disabled), 'bad' (Roblox doesn't know it), 'failed' (couldn't ask).
 * @param {{set: boolean}} secret @param {Check|null} check @param {ReturnType<typeof permissionChips>} chips
 */
export function keyStatus(secret, check, chips) {
  if (!secret.set) return 'missing';
  if (!check) return 'unchecked';
  if (!check.ok) return check.bad ? 'bad' : 'failed';
  if (check.expired) return 'expired';
  if (!check.enabled) return 'off';
  return chips?.missing.length ? 'short' : 'ok';
}

/** Introspection's scopes, plain: {name, operations, limited}. @param {*} body */
function scopesOf(body) {
  const list = Array.isArray(body?.scopes) ? body.scopes : [];
  /** @type {Map<string, {name: string, operations: Set<string>, limited: boolean}>} */
  const by = new Map();
  for (const s of list) {
    const [name, op] = typeof s === 'string' ? s.split(':') : [s?.name, null];
    if (!name) continue;
    const e = by.get(name) ?? { name, operations: new Set(), limited: false };
    for (const o of typeof s === 'string' ? [op] : (Array.isArray(s.operations) ? s.operations : [])) if (o) e.operations.add(String(o));
    const ids = typeof s === 'string' ? [] : [...(s.universeIds ?? []), ...(s.groupIds ?? []), ...(s.userIds ?? [])];
    if (ids.length && !ids.includes('*')) e.limited = true;
    by.set(name, e);
  }
  return [...by.values()].map((e) => ({ name: e.name, operations: [...e.operations].sort(), limited: e.limited })).sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * @param {object} o
 * @param {*} o.uploads the uploads feature (service.accounts, api.accounts)
 * @param {import('../../secrets/index.js').SecretStore} o.secrets
 * @param {string} o.dataDir where keys.json goes (the uploads folder, beside accounts.json)
 * @param {import('../../core/activity.js').Activity} o.activity
 * @param {typeof fetch} [o.fetch]
 * @param {() => number} [o.now]
 */
/**
 * The .ROBLOSECURITY value from what the user pasted, or null when it is plainly not one (QA pass:
 * "not a cookie" was saved). Takes the bare value, or "name=value" with quotes or a trailing ';'.
 * Roblox's cookie starts with its _|WARNING: banner; anything else must at least be one long token
 * with no spaces, so a future format still goes through and is checked with Roblox as it is saved.
 * @param {*} raw @returns {string|null}
 */
export function cookieValue(raw) {
  let v = String(raw ?? '').trim().replace(/^\.?ROBLOSECURITY\s*=\s*/i, '').replace(/;\s*$/, '').trim();
  if (/^"[^"]*"$/.test(v)) v = v.slice(1, -1).trim();
  if (v.startsWith('_|WARNING:')) return v;
  return v.length >= 100 && !/\s/.test(v) ? v : null;
}

export function createKeys({ uploads, secrets, dataDir, activity, rules = null, fetch: doFetch = globalThis.fetch, now = Date.now }) {
  const file = path.join(dataDir, CHECKS_FILE);
  /** @type {Record<string, Check>} */
  let checks = {};
  /**
   * Held keys: Roblox said their account is moderated (source 'moderated', KEYS_HOLD_MODERATED; older entries have no source and are
   * these), or a person put them on hold in Keys (source 'manual', KEYS_MANUAL_HOLD_TEXT). Either way nothing signs with them.
   * @type {Record<string, {at: string, reason: string, source?: 'moderated'|'manual'}>}
   */
  let holds = {};
  /** The slots set to Studio's sign-in by choice (KEYS_STUDIO_SIGN_IN_OPTIONAL); the Studio-only ones are always it. @type {Set<string>} */
  let studioSlots = new Set(KEYS_STUDIO_SIGN_IN_DEFAULT_USES);
  /** The default slots (KEYS_STUDIO_SIGN_IN_DEFAULT_USES) already put on Studio's sign-in once; a person may move them after. @type {Set<string>} */
  let defaulted = new Set(KEYS_STUDIO_SIGN_IN_DEFAULT_USES);
  /** An older keys.json still had the auto-grant switch (options): written again without it. */
  let dropOptions = false;
  let newDefaults = false;
  const { data: saved, error } = readStore(file, (s) => isJsonObject(s.checks) && isJsonObject(s.holds)
    && Object.values(s.holds).every(isJsonObject) && (s.studio === undefined || Array.isArray(s.studio))
    && (s.defaults === undefined || Array.isArray(s.defaults)));
  if (error) activity.event({ type: 'keys', message: `${error.message} Cannot verify key holds, so signing is disabled.`, serious: error.serious });
  const requireChecks = () => {
    if (error) throw error;
    if (store().loadError) throw store().loadError;
  };
  if (saved) {
    checks = saved.checks ?? {};
    holds = saved.holds && typeof saved.holds === 'object' ? saved.holds : {};
    studioSlots = new Set((Array.isArray(saved.studio) ? saved.studio : []).filter((/** @type {*} */ u) => KEYS_STUDIO_SIGN_IN_OPTIONAL.includes(u)));
    defaulted = new Set(Array.isArray(saved.defaults) ? saved.defaults : []);
    // KEYS_STUDIO_SIGN_IN_DEFAULT_USES: a slot that newly takes a key starts on Studio's sign-in, once, as it always signed before.
    for (const use of KEYS_STUDIO_SIGN_IN_DEFAULT_USES) if (!defaulted.has(use)) { studioSlots.add(use); defaulted.add(use); newDefaults = true; }
    dropOptions = saved.options !== undefined;
  }
  const saveChecks = () => {
    if (error) throw error;
    fs.mkdirSync(dataDir, { recursive: true });
    writeFileAtomic(file, `${JSON.stringify({ checks, holds, studio: [...studioSlots], defaults: [...defaulted] }, null, 2)}\n`, { mode: OWNER_ONLY });
  };
  // The user (2026-12-06): no auto-grant switch; grants always happen on approval (the stored switch goes).
  if (dropOptions || newDefaults) saveChecks();
  /** Whether a use signs with Studio's sign-in now: fixed (KEYS_STUDIO_SIGN_IN_USES) or chosen (KEYS_STUDIO_SIGN_IN_OPTIONAL). @param {string} use */
  const viaStudio = (use) => KEYS_STUDIO_SIGN_IN_USES.includes(use) || studioSlots.has(use);
  /** A key's owner from its last check: {userId, name} (name only when it is the account's own user), or null. @param {*} account @param {*} key */
  const ownerOf = (account, key) => {
    const check = checks[key.id];
    if (!check?.ok || !check.userId) return null;
    const own = String(account.identity?.id ?? account.userId ?? '') === check.userId;
    return { userId: check.userId, name: own ? (account.identity?.displayName || account.identity?.name || null) : null };
  };
  const store = () => uploads.service.accounts;
  // The account store's one-time slot migration (no Generic slot; Place downloads and Publish apart), said in Activity.
  for (const line of store().migrated ?? []) activity.event({ type: 'keys', message: `Keys: ${line}` });
  /** @param {string} id */
  const find = (id) => {
    for (const account of store().accounts) {
      const key = (account.keys ?? []).find((/** @type {*} */ k) => k.id === id);
      if (key) return { account, key };
    }
    throw Object.assign(new Error('No such key.'), { status: NOT_FOUND });
  };

  async function list() {
    requireChecks();
    const A = store();
    const keys = [];
    for (const account of A.accounts) {
      for (const key of account.keys ?? []) {
        const secret = describeSecret(await secrets.meta(secretName.key(account.id, key.id)), now());
        const check = checks[key.id] ?? null;
        const chips = permissionChips(check, key.uses ?? []);
        const owner = check?.ok && check.userId
          ? { type: 'user', id: check.userId, userId: check.userId, label: String(account.identity?.id ?? account.userId ?? '') === check.userId ? (account.identity?.displayName || account.identity?.name || `User ${check.userId}`) : `User ${check.userId}` }
          : null;
        keys.push({
          id: key.id, label: key.label || check?.ok && check.name || 'Unnamed key', uses: key.uses ?? [],
          set: secret.set, setAt: secret.setAt ?? null, lastUsedAt: key.lastUsedAt ?? null,
          owner, check: check && (check.ok ? { at: check.at, ok: true, name: check.name, expiresAt: check.expiresAt } : { at: check.at, ok: false, error: check.error }),
          permissions: chips, status: holds[key.id] ? holdStatus(key.id) : keyStatus(secret, check, chips),
          held: holds[key.id] ? { at: holds[key.id].at, reason: holds[key.id].reason, source: holdSource(key.id), text: heldText(key) } : null,
        });
      }
    }
    const active = A.active();
    const cookieSecret = active ? describeSecret(await secrets.meta(secretName.cookie(active.id)), now()) : null;
    const cookie = cookieSecret?.set
      ? { set: true, setAt: cookieSecret.setAt ?? null, valid: active.cookieValid ?? null, checkedAt: active.cookieCheckedAt || null, who: active.identity ? (active.identity.displayName || active.identity.name || `User ${active.identity.id}`) : null }
      : { set: false };
    // What a key can be used for, with the words Uploads uses (ACCOUNTS_KEY_USE_LABELS), for the Add and Replace pills.
    const uses = SLOT_USES.map((id) => ({ id, label: useLabel(id) }));
    // Each screening engine's custom endpoint key (screening.codexEndpoint, screening.claudeEndpoint): set and when, never the value; address: one is entered, so a key is wanted.
    /** @type {Record<string, {set: boolean, setAt?: string|null, address?: boolean}>} */
    const screeningEndpoints = {};
    for (const [engine, name] of Object.entries(SCREENING_ENDPOINT_KEY_SECRETS)) {
      const meta = describeSecret(await secrets.meta(name), now());
      screeningEndpoints[engine] = { ...(meta.set ? { set: true, setAt: meta.setAt ?? null } : { set: false }), ...(rules?.get(`screening.${engine}Endpoint`) ? { address: true } : {}) };
    }
    return { keys, cookie, screeningEndpoints, gateway: await gatewaySecrets(), uses, slots: await slots() };
  }

  /**
   * What putting a key in a slot would mean, for the slot picker's warning before the pick (and the slot's flag after):
   * held (KEYS_HOLD_MODERATED), the slot's scopes it lacks (KEYS_SCOPES_FOR_USE), unchecked, or a check Roblox refused.
   * warning: one short line, null when the key fits. grantMissing is said apart: the upload still goes without it.
   * @param {*} key @param {string} use
   */
  function fitOf(key, use) {
    const check = checks[key.id] ?? null;
    const missing = lacking(check, needsOf(use));
    const grantMissing = lacking(check, grantNeedsOf(use));
    const held = Boolean(holds[key.id]);
    const broken = check && (!check.ok ? (check.bad ? 'Roblox does not accept this key' : 'its last check failed') : check.expired ? 'it has expired' : !check.enabled ? 'it is turned off on Roblox' : null);
    const warning = held ? (holdSource(key.id) === 'manual' ? 'on hold (you)' : 'held: Roblox moderated its account')
      : broken || (missing.length ? `lacks ${missing.map((m) => `${m.name}:${m.operation}`).join(', ')}` : null);
    return { keyId: key.id, label: key.label || (check?.ok && check.name) || 'Unnamed key', ok: !held && Boolean(check?.ok) && !broken && !missing.length, held, unchecked: !check, missing, grantMissing, warning };
  }

  /**
   * One slot per use (the user: "drag and drop a key in for each situation"); one key may fill many slots, and an empty slot signs
   * nothing (ACCOUNTS_KEYS_PICK_ORDER). Each slot:
   *   use, label, keyId, keyLabel     the key in it (null when empty or on Studio's sign-in)
   *   studio                          it signs with Studio's sign-in now; studioOnly: it can be nothing else (Animations)
   *   studioAllowed, studioWhy        whether the picker offers 'studio'; why not when it doesn't
   *   needs, grantNeeds               the scopes its key needs (KEYS_SCOPES_FOR_USE); the grant's, apart (KEYS_GRANT_USES)
   *   missing, grantMissing           which of those its key lacks (from the key's last check)
   *   status                          ok / missing / unchecked / failed / moderated (held) / none (empty: refused) / studio
   *   why                             why nothing signs it (none), or why it is Studio's sign-in only
   *   warning                         one short line when the key in it is held, lacks a scope or failed its check (flag the slot)
   *   candidates                      every key as the picker would offer it: fitOf (warn before the pick)
   *   downloadFallback                Place downloads only: the key test copies borrow when this slot can't download (or null)
   */
  async function slots() {
    const A = store();
    const out = [];
    const allKeys = A.accounts.flatMap((/** @type {*} */ a) => a.keys ?? []);
    for (const use of SLOT_USES) {
      const studioOnly = KEYS_STUDIO_SIGN_IN_USES.includes(use);
      const studioWhy = studioWhyNot(use);
      const base = { use, label: useLabel(use), studioOnly, studioAllowed: !studioWhy, studioWhy, needs: needsOf(use), grantNeeds: grantNeedsOf(use) };
      // Studio's sign-in: fixed (Animations), or chosen (Images); never a key then.
      if (viaStudio(use)) {
        out.push({
          ...base, keyId: null, keyLabel: KEYS_STUDIO_SIGN_IN_LABEL, studio: true, missing: [], grantMissing: [], status: 'studio',
          why: studioOnly ? fill(KEYS_STUDIO_SIGN_IN_TEXT.onlyStudio, { label: useLabel(use) }) : null, warning: null,
          candidates: studioOnly ? [] : allKeys.map((k) => fitOf(k, use)),
        });
        continue;
      }
      const key = allKeys.find((/** @type {*} */ k) => (k.uses ?? []).includes(use)) ?? null;
      const check = key ? checks[key.id] ?? null : null;
      const fit = key ? fitOf(key, use) : null;
      const status = !key ? 'none' : holds[key.id] ? holdStatus(key.id) : !check ? 'unchecked' : !check.ok || check.expired || !check.enabled ? 'failed' : fit?.missing.length ? 'missing' : 'ok';
      const fallback = use === 'place' && status !== 'ok' ? (await downloadKeys(key?.id ?? null, { values: false }))[0] ?? null : null;
      out.push({
        ...base, keyId: key?.id ?? null, keyLabel: fit?.label ?? null, studio: false,
        missing: fit?.missing ?? [], grantMissing: fit?.grantMissing ?? [], status,
        why: key ? null : await A.whyNoKey(A.active(), use) || `no key in the Keys tab's ${useLabel(use)} slot`,
        warning: fit?.warning ?? null,
        candidates: allKeys.map((k) => fitOf(k, use)),
        ...(use === 'place' ? { downloadFallback: fallback ? { keyId: fallback.keyId, label: fallback.label } : null } : {}),
      });
    }
    return out;
  }

  /**
   * Puts a key in a use's slot, or empties it (keyId null), or sets it to Studio's sign-in (keyId 'studio', KEYS_STUDIO_SIGN_IN) where
   * that works: the use leaves whichever key held it, so each slot has one signer, and the key keeps its other slots. An empty slot
   * signs nothing (ACCOUNTS_KEYS_PICK_ORDER).
   * @param {string} use @param {string|null} keyId @param {*} caller
   */
  async function assign(use, keyId, caller) {
    requireChecks();
    if (!SLOT_USES.includes(use)) throw Object.assign(new Error(`No such use: ${use}.`), { status: BAD_REQUEST });
    const studioOnly = KEYS_STUDIO_SIGN_IN_USES.includes(use);
    if (keyId === KEYS_STUDIO_SIGN_IN) {
      if (studioOnly) return list();
      const why = studioWhyNot(use);
      if (why) throw Object.assign(new Error(why), { status: BAD_REQUEST });
    }
    if (studioOnly && keyId) throw Object.assign(new Error(fill(KEYS_STUDIO_SIGN_IN_TEXT.onlyStudio, { label: useLabel(use) })), { status: BAD_REQUEST });
    const toStudio = keyId === KEYS_STUDIO_SIGN_IN;
    const pin = toStudio ? null : keyId;
    if (pin) find(pin);
    for (const account of store().accounts) {
      for (const key of account.keys ?? []) {
        const has = (key.uses ?? []).includes(use);
        const want = key.id === pin;
        if (has === want) continue;
        const uses = want ? [...(key.uses ?? []), use] : (key.uses ?? []).filter((/** @type {string} */ u) => u !== use);
        await uploads.api.accounts.save({ id: account.id, key: { id: key.id, uses } }, { caller });
      }
    }
    if (toStudio !== studioSlots.has(use)) {
      if (toStudio) studioSlots.add(use); else studioSlots.delete(use);
      saveChecks();
    }
    const label = pin ? find(pin).key.label || pin : null;
    activity.event({ type: 'keys', message: toStudio ? `${useLabel(use)}: signed by ${KEYS_STUDIO_SIGN_IN_LABEL}` : pin ? `${useLabel(use)}: signed by key ${label}` : `${useLabel(use)}: no key (refused until one is picked)` });
    return list();
  }

  /**
   * Which key signs a use right now, never its value (the user: "Keys are set on the hub and can be changed out at any given time": one
   * set of slots, read when the call runs, so a key swapped in applies to uploads still waiting): the slot's key and nothing else
   * (source 'slot'), held when its account is moderated or a person held it (heldBy says which). null when the slot is empty or on Studio's sign-in (viaStudio says which).
   * @param {string} use
   * @returns {Promise<{keyId: string, label: string, owner: {userId: string, name: string|null}|null, source: string, held?: string, heldBy?: 'moderated'|'manual'}|null>}
   */
  async function resolve(use) {
    requireChecks();
    if (viaStudio(use)) return null;
    for (const account of store().accounts) {
      const key = (account.keys ?? []).find((/** @type {*} */ k) => (k.uses ?? []).includes(use));
      if (!key) continue;
      const label = key.label || (checks[key.id]?.ok && /** @type {*} */ (checks[key.id]).name) || 'Unnamed key';
      const owner = ownerOf(account, key);
      // KEYS_HELD_ACCOUNT_TEXT: another key of a held key's account is held with it.
      const byAccount = holds[key.id] ? null : heldUser(owner?.userId, fill(KEYS_HELD_ACCOUNT_WHO.key, { label }));
      return {
        keyId: key.id, label, owner, source: 'slot',
        // KEYS_HOLD_MODERATED: still this key (never another), refused with why.
        ...(holds[key.id] ? { held: heldText(key), heldBy: holdSource(key.id) } : byAccount ? { held: byAccount, heldBy: 'account' } : {}),
      };
    }
    return null;
  }

  /**
   * The Roblox accounts on hold (KEYS_HELD_ACCOUNT_TEXT): the owner of each held key, from its last check, with that key's label.
   * @returns {{userId: string, label: string}[]}
   */
  function heldUsers() {
    requireChecks();
    /** @type {Map<string, string>} */
    const out = new Map();
    for (const account of store().accounts) {
      for (const key of account.keys ?? []) {
        const c = checks[key.id];
        if (holds[key.id] && c?.ok && c.userId && !out.has(String(c.userId))) out.set(String(c.userId), key.label || c.name || key.id);
      }
    }
    return [...out].map(([userId, label]) => ({ userId, label }));
  }

  /**
   * Why nothing may go up as this Roblox user (KEYS_HELD_ACCOUNT_TEXT), or null when its account holds nothing.
   * @param {*} userId @param {string} who KEYS_HELD_ACCOUNT_WHO's, filled
   */
  function heldUser(userId, who) {
    if (userId === null || userId === undefined || String(userId) === '') return null;
    const hit = heldUsers().find((h) => h.userId === String(userId));
    return hit ? fill(KEYS_HELD_ACCOUNT_TEXT, { who, userId: hit.userId, label: hit.label }) : null;
  }

  /** The gateway's own secrets: what and when, never a value (paired devices by machine). */
  async function gatewaySecrets() {
    const out = [];
    for (const g of KEYS_GATEWAY_SECRETS) {
      let names = [];
      try { names = g.name.endsWith('.') ? await secrets.names(g.name) : (await secrets.has(g.name) ? [g.name] : []); } catch { names = []; }
      if (!g.name.endsWith('.')) {
        for (const n of names) out.push({ name: n, what: g.what, setAt: (await secrets.meta(n))?.setAt ?? null });
        continue;
      }
      // Paired devices: one row per machine (its newest token), the hash in the name never shown.
      /** @type {Map<string, {count: number, setAt: string|null}>} */
      const by = new Map();
      for (const n of names) {
        const machine = n.slice(g.name.length, n.lastIndexOf('.'));
        const at = (await secrets.meta(n))?.setAt ?? null;
        const e = by.get(machine) ?? { count: 0, setAt: null };
        e.count += 1;
        if (at && (!e.setAt || at > e.setAt)) e.setAt = at;
        by.set(machine, e);
      }
      for (const [machine, e] of by) out.push({ name: `${g.name}${machine}`, what: `${g.what}: ${machine}`, machine, tokens: e.count, setAt: e.setAt });
    }
    return out;
  }

  /** Asks Open Cloud what a key may do and keeps the answer (never the key). @param {string} id */
  async function check(id) {
    requireChecks();
    const { account, key } = find(id);
    const value = await secrets.get(secretName.key(account.id, key.id));
    const at = new Date(now()).toISOString();
    if (!value) { delete checks[id]; saveChecks(); return list(); }
    /** @type {Check} */
    let result;
    try {
      const res = await doFetch(KEYS_INTROSPECT_URL, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ apiKey: value }),
        signal: AbortSignal.timeout(KEYS_CHECK_TIMEOUT_MS),
      });
      if (res.ok) {
        const body = await res.json();
        result = {
          at, ok: true, name: body?.name ?? null, userId: body?.authorizedUserId != null ? String(body.authorizedUserId) : null,
          scopes: scopesOf(body), enabled: body?.enabled !== false, expired: body?.expired === true, expiresAt: body?.expirationTimeUtc ?? null,
        };
      } else {
        const text = (await res.text().catch(() => '')).slice(0, ERROR_CHARS);
        let detail = text;
        try { const j = JSON.parse(text); detail = j.errors?.[0]?.message || j.message || text; } catch { /* not JSON */ }
        result = { at, ok: false, bad: BAD_KEY.includes(res.status), error: BAD_KEY.includes(res.status) ? 'Roblox does not accept this key' : `Roblox answered ${res.status}${detail ? `: ${detail}` : ''}` };
      }
    } catch (e) {
      result = { at, ok: false, bad: false, error: `Could not reach Roblox (${errorText(e)})` };
    }
    checks[id] = result;
    // KEYS_HOLD_MODERATED: only a person lifts a hold (clearHold), unless KEYS_HOLD_CLEARS_ON_CHECK.
    if (KEYS_HOLD_CLEARS_ON_CHECK && result.ok && holds[id]) { delete holds[id]; activity.event({ type: 'keys', message: `Key ${key.label || id} is no longer held: its check succeeded` }); }
    saveChecks();
    activity.event({ type: 'keys', message: result.ok ? `Checked key ${key.label || id}: ${result.scopes.length} permission(s)` : `Checked key ${key.label || id}: ${result.error}` });
    return list();
  }

  /** The account a new key or cookie goes on: the active one, else a new "Default". @param {*} caller @param {*} extra */
  async function saveOnAccount(caller, extra) {
    const active = store().active();
    return (await uploads.api.accounts.save({ ...(active ? { id: active.id } : { label: DEFAULT_ACCOUNT }), ...extra }, { caller })).account;
  }

  /**
   * A key's last check, never its value: {ok: true, at, scopes, enabled, expired}, {ok: false, at, error}, or null when never checked.
   * For the gateway's own callers (open_cloud_invoke checks a key's scopes before a call; keys.check(id) asks Roblox again).
   * @param {string} keyId
   */
  function checkOf(keyId) {
    const c = checks[keyId];
    if (!c) return null;
    return c.ok ? { ok: true, at: c.at, scopes: c.scopes, enabled: c.enabled, expired: c.expired } : { ok: false, at: c.at, error: c.error };
  }

  /**
   * Why nothing signs a use (resolve answered null and it isn't Studio's sign-in), for a person: "no key in the Keys tab's
   * Badges slot". '' when something does.
   * @param {string} use
   */
  async function whyNoKey(use) {
    if (viaStudio(use) || await resolve(use)) return '';
    return (await store().whyNoKey(store().active(), use)) || `no key in the Keys tab's ${useLabel(use)} slot`;
  }

  // The uploads service signs with what the Keys tab resolves (who owns each key, Studio's sign-in where chosen).
  /** Who held a key: 'manual' (a person, in Keys) or 'moderated' (Roblox). @param {string} id */
  function holdSource(id) { return holds[id]?.source === 'manual' ? 'manual' : 'moderated'; }
  /** A held key's status word: 'held' (by hand) or 'moderated'. @param {string} id */
  function holdStatus(id) { return holdSource(id) === 'manual' ? 'held' : 'moderated'; }
  /** The refusal for a held key (KEYS_MODERATED_TEXT, or KEYS_MANUAL_HOLD_TEXT for one held by hand). @param {*} key */
  function heldText(key) {
    const label = key.label || key.id;
    if (holdSource(key.id) !== 'manual') return fill(KEYS_MODERATED_TEXT, { label });
    const reason = holds[key.id]?.reason;
    return fill(KEYS_MANUAL_HOLD_TEXT, { label, reason: reason ? `: ${reason}` : '' });
  }

  /**
   * Holds a key whose call Roblox refused because its account is moderated (KEYS_HOLD_MODERATED); a Decision the first time.
   * True when the error was that refusal. @param {string} keyId @param {string} error
   */
  function noteError(keyId, error) {
    if (!KEYS_HOLD_MODERATED || !keyId || !String(error ?? '').toLowerCase().includes(KEYS_MODERATED_MATCH.toLowerCase())) return false;
    // Already held: by Roblox, nothing changes; by hand, it becomes the moderation hold it now is (the card tells the truth).
    if (holds[keyId] && holdSource(keyId) !== 'manual') return true;
    let label = keyId;
    try { label = find(keyId).key.label || keyId; } catch { /* gone */ }
    holds[keyId] = { at: new Date(now()).toISOString(), reason: String(error).slice(0, ERROR_CHARS), source: 'moderated' };
    saveChecks();
    activity.decide({ constant: 'accounts.KEYS_HOLD_MODERATED', action: 'hold', summary: `Held key ${label}: Roblox says the account behind it is moderated; nothing signs with it until it is cleared on roblox.com and Refresh succeeds`, detail: { keyId, label, reason: holds[keyId].reason } });
    return true;
  }

  /**
   * Puts a key on hold by hand (KEYS_MANUAL_HOLD_TEXT; Hold on the key's card): from now on it works like a moderation hold. A key
   * Roblox already holds stays that hold; one already held by hand takes the new reason. Activity says who and why.
   * @param {string} id @param {*} reason @param {*} caller
   */
  async function hold(id, reason, caller) {
    requireChecks();
    const { key } = find(id);
    const why = String(reason ?? '').trim().slice(0, ERROR_CHARS);
    if (holds[id] && holdSource(id) !== 'manual') return list();
    holds[id] = { at: holds[id]?.at ?? new Date(now()).toISOString(), reason: why, source: 'manual' };
    saveChecks();
    activity.event({ type: 'keys', message: `Key ${key.label || id} put on hold in Keys${why ? `: ${why}` : ''}; nothing signs with it until Clear hold`, ...(caller ? { caller } : {}) });
    return list();
  }

  /**
   * Lifts a hold (KEYS_HOLD_MODERATED, or one made by hand): a person says the account's moderation is over (Clear hold on the key's card). Activity says who.
   * @param {string} id @param {*} caller
   */
  async function clearHold(id, caller) {
    requireChecks();
    const { key } = find(id);
    if (holds[id]) {
      delete holds[id];
      saveChecks();
      activity.event({ type: 'keys', message: `Key ${key.label || id} is no longer held: cleared in Keys`, ...(caller ? { caller } : {}) });
    }
    return list();
  }

  /**
   * Place downloads only (TEST_COPIES_DOWNLOAD_FALLBACK_KEYS): the keys besides the Place downloads one whose last check grants
   * TEST_COPIES_DOWNLOAD_SCOPE, never a held one, for a download the Place downloads slot couldn't make (any reason). A download only
   * reads the place; no slot changes and nothing is uploaded or published with them. [{keyId, label, apiKey}] ({values: false}: no apiKey).
   * @param {string|null} skipKeyId @param {{values?: boolean}} [o]
   */
  async function downloadKeys(skipKeyId, { values = true } = {}) {
    if (!TEST_COPIES_DOWNLOAD_FALLBACK_KEYS || error) return [];
    const [scope, op] = TEST_COPIES_DOWNLOAD_SCOPE;
    const out = [];
    for (const account of store().accounts) {
      for (const key of account.keys ?? []) {
        const c = checks[key.id];
        if (key.id === skipKeyId || holds[key.id] || !c?.ok || !c.enabled || c.expired || heldUser(c.userId, '')) continue;
        if (!(c.scopes ?? []).some((/** @type {*} */ s) => s.name === scope && (s.operations ?? []).includes(op))) continue;
        if (!values) { if (await secrets.has(secretName.key(account.id, key.id))) out.push({ keyId: key.id, label: key.label || c.name || key.id, apiKey: '' }); continue; }
        const apiKey = await secrets.get(secretName.key(account.id, key.id));
        if (apiKey) out.push({ keyId: key.id, label: key.label || c.name || key.id, apiKey });
      }
    }
    return out;
  }

  uploads.service.useKeys?.({ resolve, viaStudio, checkOf, check: (/** @type {string} */ id) => check(id), noteError, heldUsers, heldUser });

  return {
    list,
    check,
    checkOf,
    whyNoKey,
    assign,
    resolve,
    viaStudio,
    noteError,
    heldUsers,
    heldUser,
    hold,
    clearHold,
    downloadKeys,
    /** @param {{label?: string, value?: string, uses?: string[]}} input @param {*} caller */
    async add(input, caller) {
      requireChecks();
      const value = String(input?.value ?? '').trim();
      if (!value) throw Object.assign(new Error('Paste the key.'), { status: BAD_REQUEST });
      const before = new Set(store().accounts.flatMap((/** @type {*} */ a) => (a.keys ?? []).map((/** @type {*} */ k) => k.id)));
      await saveOnAccount(caller, { key: { label: String(input?.label ?? '').trim(), uses: Array.isArray(input?.uses) ? input.uses : [], value } });
      const added = store().accounts.flatMap((/** @type {*} */ a) => a.keys ?? []).find((/** @type {*} */ k) => !before.has(k.id));
      return added ? check(added.id) : list();
    },
    /** A new value (and optionally a new name or uses); the old check goes, the new key is checked. @param {string} id @param {{label?: string, value?: string, uses?: string[]}} input @param {*} caller */
    async replace(id, input, caller) {
      requireChecks();
      const { account } = find(id);
      const value = String(input?.value ?? '').trim();
      await uploads.api.accounts.save({ id: account.id, key: { id, ...(input?.label !== undefined ? { label: String(input.label) } : {}), ...(Array.isArray(input?.uses) ? { uses: input.uses } : {}), ...(value ? { value } : {}) } }, { caller });
      if (!value) return list();
      delete checks[id]; saveChecks();
      return check(id);
    },
    /** @param {string} id @param {*} caller */
    async remove(id, caller) {
      requireChecks();
      const { account } = find(id);
      await uploads.api.accounts.save({ id: account.id, key: { id, remove: true } }, { caller });
      delete checks[id]; saveChecks();
      return list();
    },
    screeningEndpoint: {
      /**
       * Stores a screening engine's custom endpoint key (SCREENING_ENDPOINT_KEY_SECRETS: 'codex' or 'claude'); the next screening uses it.
       * @param {string} engine @param {string} value
       */
      async set(engine, value) {
        requireChecks();
        const name = endpointSecret(engine);
        const key = String(value ?? '').trim();
        if (!key) throw Object.assign(new Error("Paste the endpoint's API key."), { status: BAD_REQUEST });
        if (/\s/.test(key)) throw Object.assign(new Error('An API key has no spaces or line breaks. Copy just the key.'), { status: BAD_REQUEST });
        await secrets.set(name, key);
        activity?.event({ type: 'keys', message: `${SCREENING_ENGINE_LABELS[/** @type {'codex'|'claude'} */ (engine)]} endpoint key set` });
        return list();
      },
      /** @param {string} engine */
      async remove(engine) {
        requireChecks();
        if (await secrets.delete(endpointSecret(engine))) activity?.event({ type: 'keys', message: `${SCREENING_ENGINE_LABELS[/** @type {'codex'|'claude'} */ (engine)]} endpoint key removed` });
        return list();
      },
    },
    cookie: {
      /** @param {string} value @param {*} caller */
      async set(value, caller) {
        requireChecks();
        if (!String(value ?? '').trim()) throw Object.assign(new Error('Paste the cookie.'), { status: BAD_REQUEST });
        const cookie = cookieValue(value);
        if (!cookie) throw Object.assign(new Error("That doesn't look like a Roblox cookie. Copy the whole .ROBLOSECURITY value; it starts with _|WARNING:"), { status: BAD_REQUEST });
        await saveOnAccount(caller, { cookie });
        return list();
      },
      /** @param {*} caller */
      async remove(caller) {
        requireChecks();
        const active = store().active();
        if (active) await uploads.api.accounts.save({ id: active.id, clearCookie: true, cookieValid: null, cookieCheckedAt: null, identity: null }, { caller });
        return list();
      },
      /** @param {*} caller */
      async check(caller) {
        requireChecks();
        const active = store().active();
        if (!active) throw Object.assign(new Error('There is no cookie to check.'), { status: BAD_REQUEST });
        await uploads.api.accounts.verify(active.id, { caller });
        return list();
      },
    },
  };
}
