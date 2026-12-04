// Credentials belong to a Roblox USER, not to a repo and not to a group. An
// Open Cloud key is issued by a user and a .ROBLOSECURITY cookie is that user's
// session, so a key copied into six repo .env files is the same secret six
// times over, expiring in six places.
//
// Which creator an asset ends up under - the user themselves, or one of their
// groups - is a property of the GAME being uploaded into, so it comes from the
// repo, not from here.
//
// Exactly one account is active at a time. Whatever is active when you click
// Approve is the account that uploads - switching accounts switches who you
// are uploading as, which is why the window says so at the top.
//
// On disk, keys and cookies are sealed by the OS (lib/secret-protector.js):
// accounts.json holds key.sealedValue and account.sealedCookie, never the
// secret. A file from before that is sealed the first time the app loads it.
// Without a protector (plain node), sealed values stay sealed and unusable,
// and new secrets are written as they were before.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// The kinds of thing a key can be scoped to. Open Cloud keys carry their own
// permissions, so one key rarely covers everything a creator does - hence more
// than one per account, each marked with what it is for.
export const KEY_USES = [
  { id: "image", label: "Images" },
  { id: "audio", label: "Audio" },
  { id: "video", label: "Video" },
  { id: "model", label: "Models" },
  { id: "animation", label: "Animations" },
  { id: "gamepass", label: "Gamepasses" },
  { id: "product", label: "Developer products" },
  { id: "badge", label: "Badges" },
  // Not an upload: test copies download the place (legacy-asset:manage).
  { id: "place", label: "Place downloads" },
];

// Which use a given request maps onto.
export const USE_FOR_TYPE = {
  Images: "image",
  Audios: "audio",
  Videos: "video",
  Models: "model",
  Meshes: "model",
  Animations: "animation",
  Gamepasses: "gamepass",
  "Gamepass edits": "gamepass",
  Products: "product",
  "Product edits": "product",
  Badges: "badge",
  "Badge edits": "badge",
};

export class AccountStore {
  constructor(dataDir, { protector = null, log = () => {} } = {}) {
    this.file = path.join(dataDir, "accounts.json");
    this.protector = protector;
    this.log = log;
    this.accounts = [];
    this.activeId = null;
    this.locked = 0;
    this.load();
  }

  load() {
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, "utf8"));
      this.accounts = Array.isArray(saved.accounts) ? saved.accounts : [];
      this.activeId = saved.activeId || null;
    } catch {
      this.accounts = [];
      this.activeId = null;
    }
    if (!this.get(this.activeId)) this.activeId = this.accounts[0]?.id || null;
    let plain = 0;
    this.locked = 0;
    for (const account of this.accounts) plain += this.openSecrets(account);
    if (this.locked) this.log({ type: "assets", level: "warn", message: `${this.locked} saved key(s) or cookie(s) are sealed by the desktop app and cannot be opened here; run the gateway from the app to use them.` });
    // Secrets still in plain text are sealed by the first save (migrate's, or this one).
    try {
      if (this.migrate() || !plain || !this.protector) return;
      this.save();
      this.log({ type: "assets", message: `sealed ${plain} saved key(s) and cookie(s) in accounts.json with the OS keychain` });
    } catch (e) {
      this.log({ type: "assets", level: "error", message: `could not seal the saved keys and cookies (${e.message}); accounts.json is unchanged` });
    }
  }

  // Opens an account's sealed secrets in memory. Returns how many secrets it
  // holds in plain text (a file from before sealing).
  openSecrets(account) {
    let plain = 0;
    const open = (holder, sealedField, field) => {
      if (holder[sealedField]) {
        if (!this.protector) { holder[field] = ""; this.locked++; return; }
        try { holder[field] = this.protector.open(holder[sealedField]); delete holder[sealedField]; }
        catch { holder[field] = ""; this.locked++; }
      } else if (holder[field]) plain++;
    };
    open(account, "sealedCookie", "cookie");
    for (const key of Array.isArray(account.keys) ? account.keys : []) open(key, "sealedValue", "value");
    if (account.apiKey) plain++;
    return plain;
  }

  // A secret as it goes to disk. Each seal is opened again before it is
  // trusted, so a broken keychain never eats a key.
  seal(text) {
    const sealed = this.protector.seal(text);
    if (this.protector.open(sealed) !== text) throw new Error("the OS keychain did not give the secret back");
    return sealed;
  }

  // The file's form of one account: no plain secret when there is a protector.
  stored(account) {
    const copy = JSON.parse(JSON.stringify(account));
    const put = (holder, sealedField, field) => {
      if (holder[field] && this.protector) { holder[sealedField] = this.seal(holder[field]); delete holder[field]; }
      else if (holder[sealedField]) delete holder[field];
    };
    put(copy, "sealedCookie", "cookie");
    for (const key of copy.keys || []) put(key, "sealedValue", "value");
    return copy;
  }

  save() {
    const body = { activeId: this.activeId, accounts: this.accounts.map((account) => this.stored(account)) };
    if (this.protector) body.sealedWith = this.protector.kind || "os";
    // 0600, and a whole file or none: a half-written file loses every account.
    const temp = `${this.file}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(temp, this.file);
  }

  get(id) {
    return this.accounts.find((account) => account.id === id) || null;
  }

  active() {
    return this.get(this.activeId);
  }

  setActive(id) {
    const account = this.get(id);
    if (!account) throw new Error("No such account.");
    this.activeId = id;
    this.save();
    return account;
  }

  // Secrets are only ever replaced by a non-empty value, so submitting a form
  // whose password fields were left blank keeps what is already stored.
  upsert(input) {
    const existing = input.id ? this.get(input.id) : null;
    const account = existing || {
      id: crypto.randomUUID(),
      label: "",
      userId: "",
      identity: null,
      keys: [],
      cookie: "",
      createdAt: new Date().toISOString(),
    };
    account.keys ||= [];

    const clean = (value) => String(value).trim().replace(/^["']|["']$/g, "");

    if (input.label !== undefined) account.label = String(input.label).trim();
    if (input.userId !== undefined) account.userId = clean(input.userId);
    if (input.cookie) { account.cookie = clean(input.cookie); delete account.sealedCookie; }
    if (input.clearCookie) { account.cookie = ""; delete account.sealedCookie; }

    // Keys arrive one at a time: a blank value edits the label or scope of an
    // existing key without disturbing the secret already stored under it.
    if (input.key) {
      const { id, label, uses, value, remove } = input.key;
      if (remove) {
        account.keys = account.keys.filter((key) => key.id !== id);
      } else {
        let key = account.keys.find((entry) => entry.id === id);
        if (!key) {
          key = { id: crypto.randomUUID(), label: "", value: "", uses: [] };
          account.keys.push(key);
        }
        if (label !== undefined) key.label = String(label).trim();
        if (Array.isArray(uses)) key.uses = uses.filter((use) => KEY_USES.some((entry) => entry.id === use));
        if (value) { key.value = clean(value); delete key.sealedValue; }
      }
    }
    if (input.identity !== undefined) account.identity = input.identity;

    if (!existing) {
      this.accounts.push(account);
      if (!this.activeId) this.activeId = account.id;
    }
    this.save();
    return account;
  }

  remove(id) {
    this.accounts = this.accounts.filter((account) => account.id !== id);
    if (this.activeId === id) this.activeId = this.accounts[0]?.id || null;
    this.save();
  }

  // The key to sign a given kind of request with: one scoped to that kind if
  // there is one, otherwise a key marked for everything.
  keyFor(account, use) {
    if (!account) return "";
    const keys = (account.keys || []).filter((key) => key.value);
    const scoped = use && keys.find((key) => key.uses?.includes(use));
    const general = keys.find((key) => !key.uses?.length);
    return (scoped || general)?.value || account.apiKey || "";
  }

  // What the dashboard may see: everything except the secrets themselves.
  describe(account) {
    if (!account) return null;
    const keys = (account.keys || []).map((key) => ({
      id: key.id,
      label: key.label || "",
      uses: key.uses || [],
      present: Boolean(key.value),
      length: key.value?.length || 0,
    }));
    return {
      id: account.id,
      label: account.label || account.identity?.displayName || account.identity?.name || "Unnamed account",
      userId: account.userId || account.identity?.id || "",
      identity: account.identity,
      keys,
      hasApiKey: keys.some((key) => key.present) || Boolean(account.apiKey),
      apiKeyLength: account.apiKey?.length || 0,
      hasCookie: Boolean(account.cookie),
      cookieLength: account.cookie?.length || 0,
      cookieCheckedAt: account.cookieCheckedAt || null,
      cookieValid: account.cookieValid ?? null,
      isActive: account.id === this.activeId,
    };
  }

  list() {
    return this.accounts.map((account) => this.describe(account));
  }

  // Accounts saved under older shapes: a group-shaped creator, or a single
  // apiKey before keys could be scoped.
  migrate() {
    let changed = false;
    for (const account of this.accounts) {
      if ("creator" in account) {
        if (account.creator?.type === "user" && !account.userId) account.userId = account.creator.id;
        delete account.creator;
        changed = true;
      }
      if (!Array.isArray(account.keys)) {
        account.keys = [];
        changed = true;
      }
      if (account.apiKey) {
        // The lone key becomes a general one, good for anything.
        account.keys.push({ id: crypto.randomUUID(), label: "Open Cloud key", value: account.apiKey, uses: [] });
        delete account.apiKey;
        changed = true;
      }
    }
    if (changed) this.save();
    return changed;
  }
}
