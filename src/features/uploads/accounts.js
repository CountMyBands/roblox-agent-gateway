// @ts-check
// Roblox accounts. Credentials belong to a Roblox USER: an Open Cloud key is
// issued by a user and a .ROBLOSECURITY cookie is that user's session. Which
// creator an asset ends up under (the user or a group) comes from the place.
//
// Exactly one account is active (ACCOUNTS_ACTIVE_SCOPE); whatever is active
// when a request is approved is who the upload is signed as.
//
// v3 change (rebuild plan §3.3): accounts.json holds only labels, key ids,
// key uses and "set at" times. Every key and cookie is stored ONLY in the
// SecretStore (src/secrets/), and views never carry a secret: describe()
// says "set 2 days ago" (ACCOUNTS_SECRETS_NEVER_SHOWN).
// v2: lib/assets/accounts.js.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describeSecret } from '../../secrets/index.js';
import {
  ACCOUNTS_BLANK_KEEPS_SECRET, ACCOUNTS_FIRST_BECOMES_ACTIVE, ACCOUNTS_KEYS_PICK_ORDER, ACCOUNTS_KEYS_USES, ACCOUNTS_STRIP_PASTED_QUOTES, ACCOUNTS_KEY_USE_LABELS, KEYS_GENERIC_USE, KEYS_VIDEO_USE,
} from '../../constants/accounts.js';

/**
 * @typedef {import('../../secrets/index.js').SecretStore} SecretStore
 * @typedef {{id: string, label: string, uses: string[], lastUsedAt?: string}} KeyRecord
 * @typedef {{id: string, label: string, userId: string, identity: {id: string, name?: string, displayName?: string}|null, keys: KeyRecord[], createdAt: string, cookieValid?: boolean|null, cookieCheckedAt?: string|null}} Account
 * @typedef {{id?: string, label?: string, userId?: string, cookie?: string, clearCookie?: boolean, identity?: *, cookieValid?: boolean|null, cookieCheckedAt?: string|null,
 *   key?: {id?: string, label?: string, uses?: string[], value?: string, remove?: boolean}}} AccountInput
 */

const OWNER_ONLY = 0o600; // not-a-rule: POSIX file mode (owner read/write)
/** accounts.json's slots layout version: each step is in migrate(). */
const SLOTS_VERSION = 3; // not-a-rule: file format version

/** The secret names an account's values live under. */
export const secretName = {
  /** @param {string} accountId */
  cookie: (accountId) => `uploads.account.${accountId}.cookie`,
  /** @param {string} accountId @param {string} keyId */
  key: (accountId, keyId) => `uploads.account.${accountId}.key.${keyId}`,
  /** @param {string} accountId */
  prefix: (accountId) => `uploads.account.${accountId}.`,
};

/** @param {*} value */
const clean = (value) => {
  const text = String(value).trim();
  return ACCOUNTS_STRIP_PASTED_QUOTES ? text.replace(/^["']|["']$/g, '') : text;
};

export class AccountStore {
  /** @param {string} dir @param {{secrets: SecretStore, now?: () => number}} o */
  constructor(dir, { secrets, now = Date.now }) {
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, 'accounts.json');
    this.secrets = secrets;
    this.now = now;
    /** @type {Account[]} */
    this.accounts = [];
    /** @type {string|null} */
    this.activeId = null;
    /** What migrate() changed on this load, for the Keys feature's Activity line ([] when nothing). @type {string[]} */
    this.migrated = [];
    this.load();
  }

  /**
   * Brings a saved slot layout up to SLOTS_VERSION, once (a file already at it is left alone, so a slot the user empties stays empty):
   * the retired Generic Open Cloud mark (KEYS_GENERIC_USE) comes off every key and nothing takes its place, and the key in Place
   * downloads also goes in the new Publish slot (both were one Place downloads slot before); then the retired Video slot
   * (KEYS_VIDEO_USE) comes off every key. True when the file must be saved.
   * @param {*} saved the file as read ({} when there was none)
   */
  migrate(saved) {
    if (saved.slotsVersion >= SLOTS_VERSION) return false;
    const keys = this.accounts.flatMap((a) => a.keys ?? []);
    for (const key of keys) {
      if (!key.uses?.includes(KEYS_GENERIC_USE)) continue;
      key.uses = key.uses.filter((u) => u !== KEYS_GENERIC_USE);
      this.migrated.push(`key ${key.label || key.id} left the retired Generic Open Cloud slot`);
    }
    const place = keys.find((key) => key.uses?.includes('place'));
    if (!(saved.slotsVersion >= 2) && place && !keys.some((key) => key.uses?.includes('publish'))) {
      place.uses = [...place.uses, 'publish'];
      this.migrated.push(`key ${place.label || place.id} now fills both ${ACCOUNTS_KEY_USE_LABELS.place} and ${ACCOUNTS_KEY_USE_LABELS.publish}`);
    }
    for (const key of keys) {
      if (!key.uses?.includes(KEYS_VIDEO_USE)) continue;
      key.uses = key.uses.filter((u) => u !== KEYS_VIDEO_USE);
      this.migrated.push(`key ${key.label || key.id} left the retired Video slot (videos are uploaded by hand)`);
    }
    return true;
  }

  load() {
    /** @type {*} */
    let saved = null;
    try {
      saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.accounts = Array.isArray(saved.accounts) ? saved.accounts : [];
      this.activeId = saved.activeId || null;
    } catch {
      this.accounts = [];
      this.activeId = null;
    }
    if (!this.get(this.activeId)) this.activeId = this.accounts[0]?.id || null;
    if (saved && this.migrate(saved)) this.save();
  }

  save() {
    const temp = `${this.file}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify({ activeId: this.activeId, slotsVersion: SLOTS_VERSION, accounts: this.accounts }, null, 2)}\n`, { mode: OWNER_ONLY });
    fs.renameSync(temp, this.file);
  }

  /** @param {string|null|undefined} id */
  get(id) {
    return this.accounts.find((account) => account.id === id) || null;
  }

  active() {
    return this.get(this.activeId);
  }

  /** @param {string} id */
  setActive(id) {
    const account = this.get(id);
    if (!account) throw new Error('No such account.');
    this.activeId = id;
    this.save();
    return account;
  }

  /**
   * Creates or edits an account. Secrets are only ever replaced by a
   * non-empty value, so a form whose secret fields were left blank keeps what
   * is stored (ACCOUNTS_BLANK_KEEPS_SECRET). Keys arrive one at a time.
   * @param {AccountInput} input @returns {Promise<Account>}
   */
  async upsert(input) {
    const existing = input.id ? this.get(input.id) : null;
    if (input.id && !existing) throw new Error('No such account.');
    /** @type {Account} */
    const account = existing || { id: crypto.randomUUID(), label: '', userId: '', identity: null, keys: [], createdAt: new Date(this.now()).toISOString() };
    account.keys ||= [];

    if (input.label !== undefined) account.label = String(input.label).trim();
    if (input.userId !== undefined) account.userId = clean(input.userId);
    if (input.identity !== undefined) account.identity = input.identity;
    if (input.cookieValid !== undefined) account.cookieValid = input.cookieValid;
    if (input.cookieCheckedAt !== undefined) account.cookieCheckedAt = input.cookieCheckedAt;
    if (input.cookie && clean(input.cookie)) {
      await this.secrets.set(secretName.cookie(account.id), clean(input.cookie));
      account.cookieValid = null;
      account.cookieCheckedAt = null;
    } else if (input.cookie === '' && !ACCOUNTS_BLANK_KEEPS_SECRET) {
      await this.secrets.delete(secretName.cookie(account.id));
    }
    if (input.clearCookie) await this.secrets.delete(secretName.cookie(account.id));

    if (input.key) {
      const { id, label, uses, value, remove } = input.key;
      if (remove) {
        account.keys = account.keys.filter((key) => key.id !== id);
        if (id) await this.secrets.delete(secretName.key(account.id, id));
      } else {
        let key = account.keys.find((entry) => entry.id === id);
        if (!key) {
          key = { id: crypto.randomUUID(), label: '', uses: [] };
          account.keys.push(key);
        }
        if (label !== undefined) key.label = String(label).trim();
        // Only real slots (ACCOUNTS_KEYS_USES): the retired Generic one (KEYS_GENERIC_USE) is dropped; a new key in no slot stays in none.
        if (Array.isArray(uses)) key.uses = [...new Set(uses.filter((use) => ACCOUNTS_KEYS_USES.includes(use)))];
        if (value && clean(value)) await this.secrets.set(secretName.key(account.id, key.id), clean(value));
      }
    }

    if (!existing) {
      this.accounts.push(account);
      if (!this.activeId && ACCOUNTS_FIRST_BECOMES_ACTIVE) this.activeId = account.id;
    }
    this.save();
    return account;
  }

  /** Removes the account and every secret it held. @param {string} id */
  async remove(id) {
    const account = this.get(id);
    this.accounts = this.accounts.filter((a) => a.id !== id);
    if (this.activeId === id) this.activeId = this.accounts[0]?.id || null;
    this.save();
    if (account) for (const name of await this.secrets.names(secretName.prefix(id))) await this.secrets.delete(name);
  }

  /**
   * The key to sign a kind of request with, in ACCOUNTS_KEYS_PICK_ORDER: the
   * one in that use's slot, and nothing else. '' when none (whyNoKey says why).
   * @param {Account|null} account @param {string|null} use
   */
  async keyFor(account, use) {
    const key = await this.pick(account, use);
    return key && account ? (await this.secrets.get(secretName.key(account.id, key.id))) || '' : '';
  }

  /**
   * Marks the key that signs this kind of request as used now: the Keys tab's
   * "last used". Called where something actually leaves for Roblox (approval,
   * a place download or publish), never for a status check.
   * @param {Account|null} account @param {string|null} use
   */
  async markUsed(account, use) {
    const key = await this.pick(account, use);
    if (!key) return;
    key.lastUsedAt = new Date(this.now()).toISOString();
    this.save();
  }

  /**
   * A key's value by its id, on whichever account holds it ('' when none): the
   * key the Keys tab resolved for a use (features/keys resolve()). Server-side
   * only. @param {string} keyId
   */
  async keyValue(keyId) {
    const account = this.accounts.find((a) => (a.keys ?? []).some((key) => key.id === keyId));
    return account ? (await this.secrets.get(secretName.key(account.id, keyId))) || '' : '';
  }

  /** markUsed for a key by its id. @param {string} keyId */
  markKeyUsed(keyId) {
    const key = this.accounts.flatMap((a) => a.keys ?? []).find((k) => k.id === keyId);
    if (!key) return;
    key.lastUsedAt = new Date(this.now()).toISOString();
    this.save();
  }

  /** The key record keyFor picks, or null. @param {Account|null} account @param {string|null} use @returns {Promise<KeyRecord|null>} */
  async pick(account, use) {
    if (!account) return null;
    const withValue = [];
    for (const key of account.keys || []) if (await this.secrets.has(secretName.key(account.id, key.id))) withValue.push(key);
    /** @type {Record<string, () => Promise<KeyRecord|undefined>>} */
    const pickers = {
      scoped: async () => (use ? withValue.find((key) => key.uses?.includes(use)) : undefined),
    };
    for (const step of ACCOUNTS_KEYS_PICK_ORDER) {
      const key = await pickers[step]?.();
      if (key) return key;
    }
    return null;
  }

  /**
   * Why nothing signs a use, for a person: no key in its slot (nothing falls
   * through to another). '' when a key does. @param {Account|null} account @param {string|null} use
   */
  async whyNoKey(account, use) {
    if (await this.pick(account, use)) return '';
    const label = use ? /** @type {Record<string, string>} */ (ACCOUNTS_KEY_USE_LABELS)[use] || use : '';
    return label ? `no key in the Keys tab's ${label} slot` : 'no key for this';
  }

  /** @param {Account|null} account */
  async cookieFor(account) {
    return account ? (await this.secrets.get(secretName.cookie(account.id))) || '' : '';
  }

  /**
   * What a view may see: everything except the secrets themselves.
   * @param {Account|null} account
   */
  async describe(account) {
    if (!account) return null;
    const now = this.now();
    const keys = [];
    for (const key of account.keys || []) {
      const secret = describeSecret(await this.secrets.meta(secretName.key(account.id, key.id)), now);
      keys.push({ id: key.id, label: key.label || '', uses: key.uses || [], present: secret.set, lastUsedAt: key.lastUsedAt || null, ...secret });
    }
    const cookie = describeSecret(await this.secrets.meta(secretName.cookie(account.id)), now);
    return {
      id: account.id,
      label: account.label || account.identity?.displayName || account.identity?.name || 'Unnamed account',
      userId: account.userId || account.identity?.id || '',
      identity: account.identity,
      keys,
      hasApiKey: keys.some((key) => key.present),
      hasCookie: cookie.set,
      cookie,
      cookieCheckedAt: account.cookieCheckedAt || null,
      cookieValid: account.cookieValid ?? null,
      isActive: account.id === this.activeId,
    };
  }

  async list() {
    const out = [];
    for (const account of this.accounts) out.push(await this.describe(account));
    return out;
  }
}
