import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { Ledger, RequestQueue, isTerminal } from "../lib/assets/requests.js";

const scratch = () => fs.mkdtempSync(path.join(os.tmpdir(), "rbx-queue-"));
const stub = (overrides = {}) => ({ tool: "upload_image", type: "Image", title: "Upload image: Icon", editable: {}, ...overrides });

test("approving runs the request and records the result", async () => {
  const queue = new RequestQueue({ dataDir: scratch() });
  let ran = false;
  const request = queue.create(stub(), async () => { ran = true; return { assetId: "123" }; });

  assert.equal(request.state, "pending");
  await queue.approve(request.id);

  assert.ok(ran);
  assert.equal(request.state, "completed");
  assert.deepEqual(request.result, { assetId: "123" });
  assert.ok(isTerminal(request.state));
});

test("denying never runs the request and keeps the reason", async () => {
  const queue = new RequestQueue({ dataDir: scratch() });
  let ran = false;
  const request = queue.create(stub(), async () => { ran = true; });

  queue.deny(request.id, "wrong universe");

  assert.equal(ran, false, "a denied request must never reach Roblox");
  assert.equal(request.state, "denied");
  assert.equal(request.denyReason, "wrong universe");
  assert.throws(() => queue.deny(request.id), /already denied/);
});

test("a failing runner marks the request failed with the message", async () => {
  const queue = new RequestQueue({ dataDir: scratch() });
  const request = queue.create(stub(), async () => { throw new Error("HTTP 403 from /assets/v1/assets"); });

  await queue.approve(request.id);

  assert.equal(request.state, "failed");
  assert.match(request.error, /403/);
});

test("wait resolves on decision and returns the still-pending request on timeout", async () => {
  const queue = new RequestQueue({ dataDir: scratch() });
  const request = queue.create(stub(), async () => ({ assetId: "1" }));

  const timedOut = await queue.wait(request.id, 30);
  assert.equal(timedOut.state, "pending", "a timeout leaves the request alive for later");

  const waiting = queue.wait(request.id, 5000);
  setTimeout(() => queue.deny(request.id, "nope"), 20);
  assert.equal((await waiting).state, "denied");
});

test("only declared editable fields are accepted at approval time", async () => {
  const queue = new RequestQueue({ dataDir: scratch() });
  let seen = null;
  const request = queue.create(stub({ editable: { name: "Icon", description: "" } }), async (approved) => {
    seen = approved.editable;
    return {};
  });

  await queue.approve(request.id, { name: "Better Icon", price: 99999, description: "" });

  assert.equal(seen.name, "Better Icon");
  assert.equal(seen.price, undefined, "a field the request never offered must not be injected");
  assert.deepEqual(request.edits, { name: "Better Icon" });
});

test("undecided requests expire instead of lingering forever", () => {
  const queue = new RequestQueue({ dataDir: scratch(), ttlHours: 24 });
  const request = queue.create(stub(), async () => ({}));
  request.createdAt = new Date(Date.now() - 25 * 3600_000).toISOString();

  queue.sweep();

  assert.equal(request.state, "expired");
});

test("requests survive a restart, and in-flight ones are marked failed", async () => {
  const dataDir = scratch();
  const first = new RequestQueue({ dataDir });
  const pending = first.create(stub(), async () => ({}));
  const flying = first.create(stub({ title: "Mid-flight" }), async () => ({}));
  flying.state = "running";
  first.save();
  await new Promise((resolve) => setTimeout(resolve, 200));

  const second = new RequestQueue({ dataDir });
  assert.equal(second.get(pending.id).state, "pending");
  assert.equal(second.get(flying.id).state, "failed");
  assert.match(second.get(flying.id).error, /restarted/);
  // The runner is gone with the old process, so approval cannot silently no-op.
  assert.equal(second.pending().length, 1);
});

test("the ledger remembers which hash became which asset", () => {
  const dataDir = scratch();
  const ledger = new Ledger(dataDir);
  assert.equal(ledger.lookup("abc"), null);

  ledger.record("abc", { assetId: "555", assetType: "Image", name: "Icon" });

  assert.equal(ledger.lookup("abc").assetId, "555");
  assert.ok(ledger.lookup("abc").at);
});

test("a beforeRun guard stops an approved request before it reaches the network", async () => {
  const queue = new RequestQueue({ dataDir: scratch() });
  let ran = false;
  queue.beforeRun = () => { throw new Error("UPLOADS ARE LOCKED"); };
  const request = queue.create(stub(), async () => { ran = true; return { assetId: "1" }; });

  await queue.approve(request.id);

  assert.equal(ran, false, "the runner must never be entered while locked");
  assert.equal(request.state, "failed");
  assert.match(request.error, /LOCKED/);
});

test("clearing the guard lets the same queue run again", async () => {
  const queue = new RequestQueue({ dataDir: scratch() });
  queue.beforeRun = () => {};
  const request = queue.create(stub(), async () => ({ assetId: "7" }));

  await queue.approve(request.id);

  assert.equal(request.state, "completed");
  assert.equal(request.result.assetId, "7");
});

test("draining answers every long-poll at once and counts uploads still running", async () => {
  const queue = new RequestQueue({ dataDir: scratch() });
  const waiting = queue.create(stub(), async () => {});
  let release;
  const uploading = queue.create(stub(), () => new Promise((resolve) => { release = resolve; }));

  const started = Date.now();
  const poll = queue.wait(waiting.id, 60_000);
  const running = queue.approve(uploading.id);
  assert.equal(queue.busy(), 1, "the approved upload is under way");

  queue.drain();
  const answered = await poll;
  assert.equal(answered.state, "pending", "the request is untouched; only the wait ended");
  assert.ok(Date.now() - started < 1000);
  assert.equal((await queue.wait(waiting.id, 60_000)).state, "pending", "a new wait answers at once too");

  release({ assetId: "1" });
  await running;
  assert.equal(queue.busy(), 0);
});
