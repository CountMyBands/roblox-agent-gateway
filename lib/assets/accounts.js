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
  constructor(dataDir) {
    this.file = path.join(dataDir, "accounts.json");
    this.accounts = [];
    this.activeId = null;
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
    this.migrate();
  }

  save() {
    // 0600: this file holds live session cookies.
    fs.writeFileSync(this.file, `${JSON.stringify({ activeId: this.activeId, accounts: this.accounts }, null, 2)}\n`, { mode: 0o600 });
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
    if (input.cookie) account.cookie = clean(input.cookie);
    if (input.clearCookie) account.cookie = "";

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
        if (value) key.value = clean(value);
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
