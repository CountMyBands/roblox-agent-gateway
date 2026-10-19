import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { importLegacyState } from "../lib/assets/migrate.js";
import { RequestQueue } from "../lib/assets/requests.js";

const scratch = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

function legacyDir() {
  const dir = scratch("legacy-asset-gateway-");
  fs.writeFileSync(path.join(dir, "accounts.json"), JSON.stringify({ activeId: "a1", accounts: [{ id: "a1", label: "Main", keys: [{ id: "k", label: "K", value: "secret-key", uses: [] }], cookie: "secret-cookie" }] }));
  fs.writeFileSync(path.join(dir, "ledger.json"), JSON.stringify({ abc: { assetId: "1", assetType: "Image", name: "Icon", at: "2026-09-19T00:00:00.000Z" } }));
  const snapshots = path.join(dir, "snapshots", "uuid");
  fs.mkdirSync(snapshots, { recursive: true });
  fs.writeFileSync(path.join(snapshots, "0-icon.png"), "png bytes");
  fs.writeFileSync(path.join(dir, "requests.json"), JSON.stringify({
    nextId: 3,
    items: [
      { id: 1, state: "completed", title: "Upload image: Icon", files: [path.join(snapshots, "0-icon.png")], preview: { kind: "image", url: "/api/requests/1/file" }, batch: [] },
      { id: 2, state: "pending", title: "Upload image: Waiting", files: [], batch: [{ url: "/api/requests/2/file?i=0" }] },
    ],
  }));
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ port: 4949, approvalWaitMs: 5000, review: { enabled: false }, autoDecide: { approveClear: false }, uploadsLocked: true, projects: ["ignored"] }));
  return dir;
}

test("everything the standalone gateway kept comes across once, with paths and routes rewritten", () => {
  const source = legacyDir();
  const target = scratch("studio-gateway-import-");
  const log = [];
  const result = importLegacyState(target, { candidates: [source], log: (entry) => log.push(entry) });

  assert.equal(result.source, source);
  assert.deepEqual(result.copied.sort(), ["accounts.json", "ledger.json", "requests.json", "snapshots/"]);
  assert.deepEqual(result.config, { approvalWaitMs: 5000, review: { enabled: false }, autoDecide: { approveClear: false }, uploadsLocked: true });
  assert.equal("projects" in result.config, false, "repo paths are meaningless now");

  assert.ok(fs.readFileSync(path.join(target, "accounts.json"), "utf8").includes("secret-key"), "credentials survive the move");
  assert.ok(fs.existsSync(path.join(target, "snapshots", "uuid", "0-icon.png")));

  const queue = new RequestQueue({ dataDir: target });
  const done = queue.get(1);
  assert.equal(done.files[0], path.join(target, "snapshots", "uuid", "0-icon.png"), "snapshot paths point at the new folder");
  assert.equal(done.preview.url, "/api/assets/requests/1/file");
  assert.equal(done.imported, true);
  const waiting = queue.get(2);
  assert.equal(waiting.state, "expired", "the old process's runners are gone, so it cannot be approved here");
  assert.match(waiting.error, /submit it again/);
  assert.equal(waiting.batch[0].url, "/api/assets/requests/2/file?i=0");
  assert.equal(queue.nextId, 3);
  assert.equal(queue.pending().length, 0);

  // A second start with accounts.json present imports nothing.
  assert.equal(importLegacyState(target, { candidates: [source], log: () => {} }), null);
  assert.equal(log.length, 1);
});

test("nothing to import is not an error, and a directory cannot import from itself", () => {
  const target = scratch("studio-gateway-empty-import-");
  assert.equal(importLegacyState(target, { candidates: [path.join(target, "does-not-exist")] }), null);
  fs.writeFileSync(path.join(target, "accounts.json"), "{}");
  fs.unlinkSync(path.join(target, "accounts.json"));
  assert.equal(importLegacyState(target, { candidates: [target] }), null);
});
