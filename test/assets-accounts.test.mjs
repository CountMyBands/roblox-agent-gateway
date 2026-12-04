import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { AccountStore, KEY_USES, USE_FOR_TYPE } from "../lib/assets/accounts.js";

const scratch = () => fs.mkdtempSync(path.join(os.tmpdir(), "rbx-acc-"));

test("the first account added becomes the active one", () => {
  const store = new AccountStore(scratch());
  assert.equal(store.active(), null);

  const first = store.upsert({ label: "Main", key: { value: "key-one" } });
  const second = store.upsert({ label: "Alt", key: { value: "key-two" } });

  assert.equal(store.active().id, first.id);
  assert.equal(store.describe(first).isActive, true);
  assert.equal(store.describe(second).isActive, false);
});

test("switching accounts is what changes who uploads", () => {
  const store = new AccountStore(scratch());
  store.upsert({ label: "Main", key: { value: "key-one" } });
  const alt = store.upsert({ label: "Alt", key: { value: "key-two" }, cookie: "cookie-two" });

  store.setActive(alt.id);

  assert.equal(store.keyFor(store.active()), "key-two");
  assert.equal(store.active().cookie, "cookie-two");
  assert.throws(() => store.setActive("nope"), /No such account/);
});

test("a blank secret field leaves the stored secret alone", () => {
  const store = new AccountStore(scratch());
  const account = store.upsert({ label: "Main", key: { label: "K", value: "original-key" }, cookie: "original-cookie" });
  const keyId = store.get(account.id).keys[0].id;

  // Renaming a key, or re-saving the form, must not wipe the secret under it.
  store.upsert({ id: account.id, label: "Renamed", cookie: "", key: { id: keyId, label: "Renamed key" } });

  assert.equal(store.get(account.id).label, "Renamed");
  assert.equal(store.get(account.id).keys[0].label, "Renamed key");
  assert.equal(store.keyFor(store.get(account.id)), "original-key");
  assert.equal(store.get(account.id).cookie, "original-cookie");
});

test("quotes pasted around a key or cookie are stripped", () => {
  const store = new AccountStore(scratch());
  const account = store.upsert({ label: "Main", key: { value: '"quoted-key"' }, cookie: "'quoted-cookie'" });
  assert.equal(store.keyFor(store.get(account.id)), "quoted-key");
  assert.equal(store.get(account.id).cookie, "quoted-cookie");
});

test("describe never exposes the secrets themselves", () => {
  const store = new AccountStore(scratch());
  const account = store.upsert({ label: "Main", key: { label: "K", value: "abcdefghij" }, cookie: "cookievalue" });
  const described = store.describe(account);

  assert.equal(JSON.stringify(described).includes("abcdefghij"), false);
  assert.equal(JSON.stringify(described).includes("cookievalue"), false);
  assert.equal(described.hasApiKey, true);
  assert.equal(described.keys[0].present, true);
  assert.equal(described.keys[0].length, 10);
  assert.equal(described.hasCookie, true);
});

test("accounts and the active choice survive a restart", () => {
  const dataDir = scratch();
  const first = new AccountStore(dataDir);
  first.upsert({ label: "Main", key: { value: "key-one" } });
  const alt = first.upsert({ label: "Alt", key: { value: "key-two" } });
  first.setActive(alt.id);

  const second = new AccountStore(dataDir);
  assert.equal(second.active().label, "Alt");
  assert.equal(second.list().length, 2);
});

test("removing the active account falls back to another", () => {
  const store = new AccountStore(scratch());
  const main = store.upsert({ label: "Main", key: { value: "key-one" } });
  store.upsert({ label: "Alt", key: { value: "key-two" } });

  store.remove(main.id);

  assert.equal(store.list().length, 1);
  assert.equal(store.active().label, "Alt");
});

test("credentials belong to a user, never to a group", () => {
  const store = new AccountStore(scratch());
  const account = store.upsert({ label: "Main", key: { value: "key" }, userId: "1000000001" });

  const described = store.describe(account);
  assert.equal(described.userId, "1000000001");
  assert.equal("creator" in described, false, "a group has no business on a credential");
});

test("accounts saved under the old group-shaped model are migrated", () => {
  const dataDir = scratch();
  fs.writeFileSync(path.join(dataDir, "accounts.json"), JSON.stringify({
    activeId: "a1",
    accounts: [
      { id: "a1", label: "Group one", apiKey: "k1", creator: { type: "group", id: "2000000002" } },
      { id: "a2", label: "User one", apiKey: "k2", creator: { type: "user", id: "42" } },
    ],
  }));

  const store = new AccountStore(dataDir);

  // The group is dropped; a user id is kept, because that is who the key is.
  assert.equal(store.get("a1").creator, undefined);
  assert.equal(store.get("a1").userId, undefined);
  assert.equal(store.get("a2").userId, "42");
  // The lone key becomes a general key rather than being lost.
  assert.equal(store.get("a1").apiKey, undefined);
  assert.equal(store.keyFor(store.get("a1")), "k1");
  assert.deepEqual(store.get("a1").keys[0].uses, []);
});

test("a key scoped to a kind beats a general one, and a general one is the fallback", () => {
  const store = new AccountStore(scratch());
  const account = store.upsert({ label: "Main", key: { label: "Everything", value: "general", uses: [] } });
  store.upsert({ id: account.id, key: { label: "Audio only", value: "audio-key", uses: ["audio"] } });

  const saved = store.get(account.id);
  assert.equal(store.keyFor(saved, "audio"), "audio-key", "the scoped key wins for its own kind");
  assert.equal(store.keyFor(saved, "image"), "general", "anything else falls back to the general key");
  assert.equal(store.keyFor(saved), "general");
});

test("with no general key, an unscoped kind gets nothing rather than the wrong key", () => {
  const store = new AccountStore(scratch());
  const account = store.upsert({ label: "Main", key: { label: "Badges", value: "badge-key", uses: ["badge"] } });

  const saved = store.get(account.id);
  assert.equal(store.keyFor(saved, "badge"), "badge-key");
  assert.equal(store.keyFor(saved, "image"), "", "a badge key must not be used to upload an image");
});

test("every request type maps onto a key use", () => {
  for (const [type, use] of Object.entries(USE_FOR_TYPE)) {
    assert.ok(KEY_USES.some((entry) => entry.id === use), `${type} maps to unknown use "${use}"`);
  }
});

// ------------------------------------------------- secrets at rest

// Stands in for the OS keychain (Electron safeStorage): reversible, and
// nothing like the plain text.
const fakeKeychain = () => {
  const box = { kind: "test-keychain", sealed: 0, opened: 0 };
  box.seal = (text) => { box.sealed++; return Buffer.from(`sealed:${text}`).toString("base64").split("").reverse().join(""); };
  box.open = (blob) => {
    box.opened++;
    const text = Buffer.from(String(blob).split("").reverse().join(""), "base64").toString("utf8");
    if (!text.startsWith("sealed:")) throw new Error("not ours");
    return text.slice("sealed:".length);
  };
  return box;
};
const fileOf = (dir) => fs.readFileSync(path.join(dir, "accounts.json"), "utf8");

test("with the OS keychain, keys and cookies never reach the file in plain text", () => {
  const dir = scratch();
  const keychain = fakeKeychain();
  const store = new AccountStore(dir, { protector: keychain });
  const account = store.upsert({ label: "Main", key: { label: "K", value: "key-plain-111" }, cookie: "cookie-plain-222" });
  const text = fileOf(dir);
  assert.equal(text.includes("key-plain-111"), false);
  assert.equal(text.includes("cookie-plain-222"), false);
  const saved = JSON.parse(text);
  assert.equal(saved.sealedWith, "test-keychain");
  assert.ok(saved.accounts[0].sealedCookie);
  assert.ok(saved.accounts[0].keys[0].sealedValue);
  assert.equal("value" in saved.accounts[0].keys[0], false);
  assert.equal("cookie" in saved.accounts[0], false);
  // In memory they are usable as before.
  assert.equal(store.keyFor(store.get(account.id)), "key-plain-111");
  assert.equal(store.get(account.id).cookie, "cookie-plain-222");

  // A new run opens them again.
  const again = new AccountStore(dir, { protector: fakeKeychain() });
  assert.equal(again.keyFor(again.active()), "key-plain-111");
  assert.equal(again.active().cookie, "cookie-plain-222");
  assert.equal(again.describe(again.active()).keys[0].present, true);
});

test("a plain-text accounts.json from before is sealed on the first start and keeps no plain copy", () => {
  const dir = scratch();
  fs.writeFileSync(path.join(dir, "accounts.json"), JSON.stringify({ activeId: "a1", accounts: [
    { id: "a1", label: "Old", userId: "11", keys: [{ id: "k1", label: "K", value: "old-key-333", uses: [] }], cookie: "old-cookie-444" },
    { id: "a2", label: "Older", apiKey: "legacy-key-555" },
  ] }));
  const logs = [];
  const store = new AccountStore(dir, { protector: fakeKeychain(), log: (entry) => logs.push(entry) });
  const text = fileOf(dir);
  for (const secret of ["old-key-333", "old-cookie-444", "legacy-key-555"]) assert.equal(text.includes(secret), false, secret);
  assert.equal(fs.existsSync(path.join(dir, "accounts.json.tmp")), false, "no temp copy left behind");
  assert.equal(store.keyFor(store.get("a1")), "old-key-333");
  assert.equal(store.get("a1").cookie, "old-cookie-444");
  assert.equal(store.keyFor(store.get("a2")), "legacy-key-555");
  assert.ok(logs.length === 0 || logs.every((entry) => entry.level !== "error"), JSON.stringify(logs));
  // Nothing in plain text the second time, so nothing more to do.
  const keychain = fakeKeychain();
  new AccountStore(dir, { protector: keychain });
  assert.equal(keychain.sealed, 0, "an already sealed file is not rewritten on load");
});

test("a keychain that does not give the secret back leaves the file as it was", () => {
  const dir = scratch();
  const before = JSON.stringify({ activeId: "a1", accounts: [{ id: "a1", label: "Old", keys: [{ id: "k1", value: "keep-me-666", uses: [] }], cookie: "" }] });
  fs.writeFileSync(path.join(dir, "accounts.json"), before);
  const broken = { kind: "broken", seal: (text) => `x${text}`, open: () => "something else" };
  const logs = [];
  const store = new AccountStore(dir, { protector: broken, log: (entry) => logs.push(entry) });
  assert.equal(fileOf(dir), before, "the key is not lost");
  assert.equal(store.keyFor(store.active()), "keep-me-666");
  assert.ok(logs.some((entry) => entry.level === "error" && /could not seal/.test(entry.message)));
  assert.throws(() => store.upsert({ id: "a1", cookie: "new-cookie" }), /did not give the secret back/, "and a new secret is never written in plain text");
});

test("without the keychain (plain node) sealed secrets stay sealed and untouched", () => {
  const dir = scratch();
  new AccountStore(dir, { protector: fakeKeychain() }).upsert({ label: "Main", key: { value: "sealed-key-777" }, cookie: "sealed-cookie-888" });
  const sealedFile = JSON.parse(fileOf(dir));
  const logs = [];
  const store = new AccountStore(dir, { log: (entry) => logs.push(entry) });
  assert.equal(store.keyFor(store.active()), "", "it cannot open them");
  assert.equal(store.active().cookie, "");
  assert.ok(logs.some((entry) => /sealed by the desktop app/.test(entry.message)));
  // A change to the account keeps the sealed values as they were.
  store.upsert({ id: store.active().id, label: "Renamed" });
  const after = JSON.parse(fileOf(dir));
  assert.equal(after.accounts[0].label, "Renamed");
  assert.equal(after.accounts[0].sealedCookie, sealedFile.accounts[0].sealedCookie);
  assert.equal(after.accounts[0].keys[0].sealedValue, sealedFile.accounts[0].keys[0].sealedValue);
  // And the app opens them again.
  const back = new AccountStore(dir, { protector: fakeKeychain() });
  assert.equal(back.keyFor(back.active()), "sealed-key-777");
  assert.equal(back.active().cookie, "sealed-cookie-888");
});
