import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { RequestQueue } from "../lib/assets/requests.js";

const hash = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

test("changes between probing and queuing reject the request", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rbx-snapshot-"));
  const file = path.join(dir, "icon.png");
  fs.writeFileSync(file, "changed");
  const queue = new RequestQueue({ dataDir: dir });
  assert.throws(() => queue.create({ files: [file], fileHashes: [hash("original")] }, async () => {}), /Media changed/);
  assert.equal(queue.pending().length, 0);
  assert.deepEqual(fs.readdirSync(path.join(dir, "snapshots")), []);
});

test("altered snapshots fail before the upload runner starts", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rbx-snapshot-"));
  const file = path.join(dir, "icon.png");
  fs.writeFileSync(file, "original");
  const queue = new RequestQueue({ dataDir: dir });
  let ran = false;
  const request = queue.create({ files: [file], fileHashes: [hash("original")] }, async () => { ran = true; });
  fs.writeFileSync(request.files[0], "changed");
  await queue.approve(request.id);
  assert.equal(ran, false);
  assert.equal(request.state, "failed");
  assert.match(request.error, /Saved media changed/);
});

test("a batch runner receives verified bytes for every file", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rbx-snapshot-"));
  const files = ["first", "second"].map((value) => {
    const file = path.join(dir, value + ".png");
    fs.writeFileSync(file, value);
    return file;
  });
  const queue = new RequestQueue({ dataDir: dir });
  const request = queue.create({ files, fileHashes: [hash("first"), hash("second")] }, async (_request, _progress, bytes) => {
    assert.deepEqual(bytes.map(String), ["first", "second"]);
  });
  files.forEach((file) => fs.unlinkSync(file));
  await queue.approve(request.id);
  assert.equal(request.state, "completed");
});
