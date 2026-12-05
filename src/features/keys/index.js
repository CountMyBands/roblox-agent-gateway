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
// downloads and Publish. the user never used more than one account ("the users
// thing"), so this tab has none: a key added here goes on the active account,
// or on a new "Default" one when there is none. A key's check (its scopes,
// never the key) is kept in keys.json beside the accounts.
import fs from 'node:fs';
import path from 'node:path';
import { describeSecret } from '../../secrets/index.js';
import { secretName } from '../uploads/accounts.js';
import { errorText } from '../../machines/backend.js';
import { ACCOUNTS_KEYS_USES, ACCOUNTS_KEY_USE_LABELS, KEYS_CHECK_TIMEOUT_MS, KEYS_GENERIC_LABEL, KEYS_GENERIC_USE, KEYS_GATEWAY_SECRETS, KEYS_INTROSPECT_URL, KEYS_SCOPES_FOR_USE, KEYS_AUTO_GRANT_DEFAULT, KEYS_STUDIO_SIGN_IN, KEYS_STUDIO_SIGN_IN_LABEL, KEYS_STUDIO_SIGN_IN_TEXT, KEYS_STUDIO_SIGN_IN_USES, KEYS_HOLD_MODERATED, KEYS_MODERATED_MATCH, KEYS_MODERATED_TEXT, KEYS_HOLD_CLEARS_ON_CHECK } from '../../constants/accounts.js';
import { TEST_COPIES_DOWNLOAD_FALLBACK_KEYS, TEST_COPIES_DOWNLOAD_SCOPE } from '../../constants/testCopies.js';
import { fill } from '../../core/text.js';

const CHECKS_FILE = 'keys.json'; // not-a-rule: file name
const OWNER_ONLY = 0o600; // not-a-rule: POSIX file mode (owner read/write)
const DEFAULT_ACCOUNT = 'Default'; // not-a-rule: the label of the one account a first key creates
const BAD_REQUEST = 400; // not-a-rule: HTTP status
const UNAUTHORIZED = 401; // not-a-rule: HTTP status
const NOT_FOUND = 404; // not-a-rule: HTTP status
/** Roblox answers a key it doesn't know with a bad-request or unauthorized status. */
const BAD_KEY = [BAD_REQUEST, UNAUTHORIZED];
const ERROR_CHARS = 200; // not-a-rule: how much of Roblox's error text a status line keeps
/** Every slot: the upload uses, then the generic Open Cloud one (the user asked for it). */
const SLOT_USES = [...ACCOUNTS_KEYS_USES, KEYS_GENERIC_USE];
/** @param {string} use */
const useLabel = (use) => (use === KEYS_GENERIC_USE ? KEYS_GENERIC_LABEL : /** @type {Record<string, string>} */ (ACCOUNTS_KEY_USE_LABELS)[use] || use);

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
export function createKeys({ uploads, secrets, dataDir, activity, fetch: doFetch = globalThis.fetch, now = Date.now }) {
  const file = path.join(dataDir, CHECKS_FILE);
  /** @type {Record<string, Check>} */
  let checks = {};
  /**
   * The Keys tab's switches, kept with the checks: autoGrant is KEYS_AUTO_GRANT_DEFAULT until the switch is used
   * (autoGrantChosen). A saved autoGrant without that mark was only written beside a key check, never chosen, so it follows the default.
   */
  let options = { autoGrant: KEYS_AUTO_GRANT_DEFAULT, autoGrantChosen: false };
  /** @type {Record<string, {at: string, reason: string}>} keys held because Roblox said their account is moderated (KEYS_HOLD_MODERATED) */
  let holds = {};
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    checks = saved.checks ?? {};
    holds = saved.holds && typeof saved.holds === 'object' ? saved.holds : {};
    if (typeof saved.options?.autoGrant === 'boolean' && saved.options.autoGrantChosen === true) options = { autoGrant: saved.options.autoGrant, autoGrantChosen: true };
  } catch { checks = {}; }
  const saveChecks = () => {
    fs.mkdirSync(dataDir, { recursive: true });
    const temp = `${file}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify({ checks, options, holds }, null, 2)}\n`, { mode: OWNER_ONLY });
    fs.renameSync(temp, file);
  };
  /** A key's owner from its last check: {userId, name} (name only when it is the account's own user), or null. @param {*} account @param {*} key */
  const ownerOf = (account, key) => {
    const check = checks[key.id];
    if (!check?.ok || !check.userId) return null;
    const own = String(account.identity?.id ?? account.userId ?? '') === check.userId;
    return { userId: check.userId, name: own ? (account.identity?.displayName || account.identity?.name || null) : null };
  };
  const store = () => uploads.service.accounts;
  /**
   * Whether the Generic Open Cloud key may sign a use whose slot is empty: its
   * last check has the scopes the use needs (KEYS_SCOPES_FOR_USE). A key never
   * checked is checked first. @param {*} key @param {string} use
   */
  const genericCovers = async (/** @type {*} */ key, /** @type {string} */ use) => {
    if (!checks[key.id]) { try { await check(key.id); } catch { /* answered below */ } }
    const c = checks[key.id];
    if (!c) return { ok: false, why: 'is not checked with Roblox yet' };
    if (!c.ok) return { ok: false, why: c.bad ? 'is not accepted by Roblox' : 'could not be checked with Roblox' };
    if (c.expired) return { ok: false, why: 'has expired' };
    if (!c.enabled) return { ok: false, why: 'is turned off on Roblox' };
    const need = /** @type {Record<string, string[][]>} */ (KEYS_SCOPES_FOR_USE)[use] ?? [];
    const lacks = need.filter(([n, op]) => !c.scopes.some((s) => s.name === n && s.operations.includes(op))).map(([n, op]) => `${n}:${op}`);
    return lacks.length ? { ok: false, why: `lacks ${lacks.join(', ')}` } : { ok: true };
  };
  uploads.service.accounts.genericCovers = genericCovers;
  /** @param {string} id */
  const find = (id) => {
    for (const account of store().accounts) {
      const key = (account.keys ?? []).find((/** @type {*} */ k) => k.id === id);
      if (key) return { account, key };
    }
    throw Object.assign(new Error('No such key.'), { status: NOT_FOUND });
  };

  async function list() {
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
          permissions: chips, status: holds[key.id] ? 'moderated' : keyStatus(secret, check, chips),
          held: holds[key.id] ? { ...holds[key.id], text: heldText(key) } : null,
        });
      }
    }
    const active = A.active();
    const described = active ? await A.describe(active) : null;
    const cookie = described?.cookie?.set
      ? { set: true, setAt: described.cookie.setAt ?? null, valid: described.cookieValid ?? null, checkedAt: described.cookieCheckedAt ?? null, who: described.identity ? (described.identity.displayName || described.identity.name || `User ${described.identity.id}`) : null }
      : { set: false };
    // What a key can be used for, with the words Uploads uses (ACCOUNTS_KEY_USE_LABELS), for the Add and Replace pills.
    const uses = SLOT_USES.map((id) => ({ id, label: useLabel(id) }));
    return { keys, cookie, gateway: await gatewaySecrets(), uses, slots: await slots(), options: { ...options } };
  }

  /**
   * One slot per use (the user: "drag and drop a key in for each
   * situation"); one key may fill many slots. Each: the key pinned to it, else
   * the Generic Open Cloud key when it has the use's scopes (fallbackFrom
   * 'generic', ACCOUNTS_KEYS_PICK_ORDER), and whether that key has the scopes
   * the use needs (KEYS_SCOPES_FOR_USE). status: 'ok', 'missing' (a dropped
   * key lacks a scope: still allowed), 'unchecked', 'failed' (its check
   * failed), 'none' (nothing signs it: why says so, and its uploads are
   * refused). The Generic slot itself has no fallback key: empty, agents'
   * Open Cloud calls keep Studio's own sign-in ('studio').
   */
  async function slots() {
    const A = store();
    const active = A.active();
    const out = [];
    for (const use of SLOT_USES) {
      // Studio-only uses (KEYS_STUDIO_SIGN_IN_USES): Studio's sign-in, fixed; never a key.
      if (KEYS_STUDIO_SIGN_IN_USES.includes(use)) {
        out.push({
          use, label: useLabel(use), generic: false, keyId: null, keyLabel: KEYS_STUDIO_SIGN_IN_LABEL, fallback: false, fallbackFrom: null,
          why: fill(KEYS_STUDIO_SIGN_IN_TEXT.onlyStudio, { label: useLabel(use) }), needs: [], missing: [], status: 'studio', studio: true, studioOnly: true,
        });
        continue;
      }
      /** @type {*} */ let pinned = null;
      for (const a of A.accounts) { pinned = (a.keys ?? []).find((/** @type {*} */ k) => (k.uses ?? []).includes(use)) ?? null; if (pinned) break; }
      const generic = use === KEYS_GENERIC_USE;
      const key = pinned ?? (active && !generic ? await A.pick(active, use) : null);
      const check = key ? checks[key.id] ?? null : null;
      const need = /** @type {Record<string, string[][]>} */ (KEYS_SCOPES_FOR_USE)[use] ?? [];
      const missing = check?.ok ? need.filter(([n, op]) => !check.scopes.some((s) => s.name === n && s.operations.includes(op))).map(([n, op]) => ({ name: n, operation: op })) : [];
      out.push({
        use, label: useLabel(use), generic,
        keyId: key?.id ?? null, keyLabel: key ? (key.label || (check?.ok && check.name) || 'Unnamed key') : null, fallback: Boolean(key && !pinned),
        fallbackFrom: key && !pinned ? 'generic' : null,
        why: !key && !generic && active ? await A.whyNoKey(active, use) : null,
        needs: need.map(([n, op]) => ({ name: n, operation: op })), missing,
        status: !key ? (generic ? 'studio' : 'none') : holds[key.id] ? 'moderated' : !check ? 'unchecked' : !check.ok ? 'failed' : missing.length ? 'missing' : 'ok',
        // studio: Studio's sign-in acts for this slot now (the empty Generic slot: agents' Open Cloud calls); studioOnly: it can be nothing else.
        studio: !key && generic, studioOnly: false,
      });
    }
    return out;
  }

  /**
   * Puts a key in a use's slot, or empties it (keyId null): the use leaves
   * whichever key held it, so each slot has one key, and the key keeps its
   * other slots (one key may fill many). An empty slot falls back to the
   * Generic Open Cloud key when it has the use's scopes (ACCOUNTS_KEYS_PICK_ORDER).
   * @param {string} use @param {string|null} keyId @param {*} caller
   */
  async function assign(use, keyId, caller) {
    if (!SLOT_USES.includes(use)) throw Object.assign(new Error(`No such use: ${use}.`), { status: BAD_REQUEST });
    // Studio's sign-in (KEYS_STUDIO_SIGN_IN): fixed on the Studio-only uses; the empty Generic slot is it already; nowhere else.
    const studioOnly = KEYS_STUDIO_SIGN_IN_USES.includes(use);
    if (keyId === KEYS_STUDIO_SIGN_IN) {
      if (studioOnly) return list();
      if (use === KEYS_GENERIC_USE) keyId = null;
      else throw Object.assign(new Error(fill(KEYS_STUDIO_SIGN_IN_TEXT.noStudio, { label: useLabel(use) })), { status: BAD_REQUEST });
    }
    if (studioOnly && keyId) throw Object.assign(new Error(fill(KEYS_STUDIO_SIGN_IN_TEXT.onlyStudio, { label: useLabel(use) })), { status: BAD_REQUEST });
    if (keyId) find(keyId);
    for (const account of store().accounts) {
      for (const key of account.keys ?? []) {
        const has = (key.uses ?? []).includes(use);
        const want = key.id === keyId;
        if (has === want) continue;
        const uses = want ? [...(key.uses ?? []), use] : (key.uses ?? []).filter((/** @type {string} */ u) => u !== use);
        await uploads.api.accounts.save({ id: account.id, key: { id: key.id, uses } }, { caller });
      }
    }
    const label = keyId ? find(keyId).key.label || keyId : null;
    activity.event({ type: 'keys', message: keyId ? `${use}: signed by key ${label}` : `${use}: no key pinned` });
    return list();
  }

  /**
   * Which key signs a use right now, never its value (the user: "Keys are set on
   * the hub and can be changed out at any given time": one set of slots, read
   * when the call runs, so a key swapped in applies to uploads still waiting):
   * the slot's key, else the Generic Open Cloud key (for an upload use, only
   * when it has that use's scopes). source: 'slot' | 'generic'; null when
   * nothing does (an upload is refused; non-upload calls keep Studio's
   * sign-in).
   * @param {string} use
   * @returns {Promise<{keyId: string, label: string, owner: {userId: string, name: string|null}|null, source: string}|null>}
   */
  async function resolve(use) {
    const A = store();
    const out = (/** @type {*} */ account, /** @type {*} */ key, /** @type {string} */ source) => ({
      keyId: key.id, label: key.label || (checks[key.id]?.ok && /** @type {*} */ (checks[key.id]).name) || 'Unnamed key', owner: ownerOf(account, key), source,
      // KEYS_HOLD_MODERATED: still this key (never a fallback), refused with why.
      ...(holds[key.id] ? { held: heldText(key) } : {}),
    });
    const pinnedTo = (/** @type {string} */ u) => {
      for (const account of A.accounts) { const key = (account.keys ?? []).find((/** @type {*} */ k) => (k.uses ?? []).includes(u)); if (key) return { account, key }; }
      return null;
    };
    const p = pinnedTo(use);
    if (p) return out(p.account, p.key, 'slot');
    if (ACCOUNTS_KEYS_USES.includes(use)) {
      const active = A.active();
      const key = active ? await A.pick(active, use) : null;
      return key ? out(active, key, 'generic') : null;
    }
    const g = pinnedTo(KEYS_GENERIC_USE);
    return g ? out(g.account, g.key, 'generic') : null;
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
   * The key pinned to the generic Open Cloud slot, for the gateway's own
   * open_cloud_invoke-style calls: {keyId, label, apiKey, scopes, at} (scopes
   * and at from its last check, null when never checked or the check failed),
   * or null when the slot is empty (the call keeps Studio's sign-in).
   * Server-side only: the value never reaches a view. Marks the key used.
   */
  async function genericKey() {
    for (const account of store().accounts) {
      const key = (account.keys ?? []).find((/** @type {*} */ k) => (k.uses ?? []).includes(KEYS_GENERIC_USE));
      if (!key) continue;
      if (holds[key.id]) return { keyId: key.id, label: key.label || key.id, apiKey: '', scopes: null, at: null, held: heldText(key) };
      const apiKey = await secrets.get(secretName.key(account.id, key.id));
      if (!apiKey) return null;
      await store().markUsed(account, KEYS_GENERIC_USE).catch(() => {});
      const c = checks[key.id];
      return { keyId: key.id, label: key.label || key.id, apiKey, scopes: c?.ok ? c.scopes : null, at: c?.at ?? null };
    }
    return null;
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
   * Why nothing signs a use (resolve answered null), for a person, e.g. "no
   * key in the badge slot, and the Generic Open Cloud key "Alt" lacks
   * legacy-universe.badge:write". '' when a key does. For a non-upload use,
   * null from resolve means Studio's sign-in instead.
   * @param {string} use
   */
  async function whyNoKey(use) {
    if (await resolve(use)) return '';
    if (!ACCOUNTS_KEYS_USES.includes(use)) return "the Generic Open Cloud slot is empty: Studio's sign-in is used";
    const active = store().active();
    return active ? store().whyNoKey(active, use) : 'no key has been added';
  }

  /**
   * The Keys tab's switches (hub only): autoGrant, whether an approved upload an alt's key made is granted "Use" in the
   * place's experience (can't be undone; KEYS_AUTO_GRANT_DEFAULT). @param {{autoGrant?: *}} input @param {*} _caller
   */
  async function setOptions(input, _caller) {
    if (input?.autoGrant !== undefined) {
      if (typeof input.autoGrant !== 'boolean') throw Object.assign(new Error('autoGrant is true or false.'), { status: BAD_REQUEST });
      if (input.autoGrant !== options.autoGrant || !options.autoGrantChosen) {
        options = { autoGrant: input.autoGrant, autoGrantChosen: true };
        saveChecks();
        activity.event({ type: 'keys', message: input.autoGrant ? "Automatic grants on: an alt's approved audio, video, animation or model upload is granted Use in the game (can't be undone)" : 'Automatic grants off' });
      }
    }
    return list();
  }

  // The uploads service signs with what the Keys tab resolves (who owns each key, the auto-grant switch).
  /** The refusal for a held key (KEYS_MODERATED_TEXT). @param {*} key */
  function heldText(key) { return fill(KEYS_MODERATED_TEXT, { label: key.label || key.id }); }

  /**
   * Holds a key whose call Roblox refused because its account is moderated (KEYS_HOLD_MODERATED); a Decision the first time.
   * True when the error was that refusal. @param {string} keyId @param {string} error
   */
  function noteError(keyId, error) {
    if (!KEYS_HOLD_MODERATED || !keyId || !String(error ?? '').toLowerCase().includes(KEYS_MODERATED_MATCH.toLowerCase())) return false;
    if (holds[keyId]) return true;
    let label = keyId;
    try { label = find(keyId).key.label || keyId; } catch { /* gone */ }
    holds[keyId] = { at: new Date(now()).toISOString(), reason: String(error).slice(0, ERROR_CHARS) };
    saveChecks();
    activity.decide({ constant: 'accounts.KEYS_HOLD_MODERATED', action: 'hold', summary: `Held key ${label}: Roblox says the account behind it is moderated; nothing signs with it until it is cleared on roblox.com and Refresh succeeds`, detail: { keyId, label, reason: holds[keyId].reason } });
    return true;
  }

  /**
   * Lifts a KEYS_HOLD_MODERATED hold: a person says the account's moderation is over (Clear hold on the key's card). Activity says who.
   * @param {string} id @param {*} caller
   */
  async function clearHold(id, caller) {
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
   * TEST_COPIES_DOWNLOAD_SCOPE, never a held one, for a download when the Place downloads key is held. A download only reads the place;
   * no slot changes and nothing is uploaded or published with them. [{keyId, label, apiKey}].
   * @param {string|null} skipKeyId
   */
  async function downloadKeys(skipKeyId) {
    if (!TEST_COPIES_DOWNLOAD_FALLBACK_KEYS) return [];
    const [scope, op] = TEST_COPIES_DOWNLOAD_SCOPE;
    const out = [];
    for (const account of store().accounts) {
      for (const key of account.keys ?? []) {
        const c = checks[key.id];
        if (key.id === skipKeyId || holds[key.id] || !c?.ok || !c.enabled || c.expired) continue;
        if (!(c.scopes ?? []).some((/** @type {*} */ s) => s.name === scope && (s.operations ?? []).includes(op))) continue;
        const apiKey = await secrets.get(secretName.key(account.id, key.id));
        if (apiKey) out.push({ keyId: key.id, label: key.label || c.name || key.id, apiKey });
      }
    }
    return out;
  }

  uploads.service.useKeys?.({ resolve, checkOf, check: (/** @type {string} */ id) => check(id), autoGrant: () => options.autoGrant, noteError });

  return {
    list,
    check,
    checkOf,
    setOptions,
    /** The auto-grant switch now. */
    autoGrant: () => options.autoGrant,
    whyNoKey,
    assign,
    genericKey,
    resolve,
    noteError,
    clearHold,
    downloadKeys,
    /** @param {{label?: string, value?: string, uses?: string[]}} input @param {*} caller */
    async add(input, caller) {
      const value = String(input?.value ?? '').trim();
      if (!value) throw Object.assign(new Error('Paste the key.'), { status: BAD_REQUEST });
      const before = new Set(store().accounts.flatMap((/** @type {*} */ a) => (a.keys ?? []).map((/** @type {*} */ k) => k.id)));
      await saveOnAccount(caller, { key: { label: String(input?.label ?? '').trim(), uses: Array.isArray(input?.uses) ? input.uses : [], value } });
      const added = store().accounts.flatMap((/** @type {*} */ a) => a.keys ?? []).find((/** @type {*} */ k) => !before.has(k.id));
      return added ? check(added.id) : list();
    },
    /** A new value (and optionally a new name or uses); the old check goes, the new key is checked. @param {string} id @param {{label?: string, value?: string, uses?: string[]}} input @param {*} caller */
    async replace(id, input, caller) {
      const { account } = find(id);
      const value = String(input?.value ?? '').trim();
      await uploads.api.accounts.save({ id: account.id, key: { id, ...(input?.label !== undefined ? { label: String(input.label) } : {}), ...(Array.isArray(input?.uses) ? { uses: input.uses } : {}), ...(value ? { value } : {}) } }, { caller });
      if (!value) return list();
      delete checks[id]; saveChecks();
      return check(id);
    },
    /** @param {string} id @param {*} caller */
    async remove(id, caller) {
      const { account } = find(id);
      await uploads.api.accounts.save({ id: account.id, key: { id, remove: true } }, { caller });
      delete checks[id]; saveChecks();
      return list();
    },
    cookie: {
      /** @param {string} value @param {*} caller */
      async set(value, caller) {
        if (!String(value ?? '').trim()) throw Object.assign(new Error('Paste the cookie.'), { status: BAD_REQUEST });
        await saveOnAccount(caller, { cookie: String(value) });
        return list();
      },
      /** @param {*} caller */
      async remove(caller) {
        const active = store().active();
        if (active) await uploads.api.accounts.save({ id: active.id, clearCookie: true, cookieValid: null, cookieCheckedAt: null, identity: null }, { caller });
        return list();
      },
      /** @param {*} caller */
      async check(caller) {
        const active = store().active();
        if (!active) throw Object.assign(new Error('There is no cookie to check.'), { status: BAD_REQUEST });
        await uploads.api.accounts.verify(active.id, { caller });
        return list();
      },
    },
  };
}
