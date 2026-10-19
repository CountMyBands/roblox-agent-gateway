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
