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

// ------------------------------------------------------------ cancelling

test("cancelling a pending request never runs it, wakes waiters and keeps it apart from denied", async () => {
  const queue = new RequestQueue({ dataDir: scratch() });
  let ran = false;
  const request = queue.create(stub(), async () => { ran = true; return { assetId: "1" }; });
  const waiters = [queue.wait(request.id, 60_000), queue.wait(request.id, 60_000)];

  queue.cancel(request.id, { reason: "user rejected the art", model: "Claude Opus 5" });

  for (const woken of await Promise.all(waiters)) assert.equal(woken.state, "cancelled", "every waiter wakes with the cancellation");
  assert.equal(ran, false, "a cancelled request must never reach Roblox");
  assert.equal(request.state, "cancelled");
  assert.ok(isTerminal("cancelled"));
  assert.equal(request.cancelReason, "user rejected the art");
  assert.deepEqual(request.cancelledBy, { by: "agent", model: "Claude Opus 5" });
  assert.equal(request.denyReason, null, "not a denial");
  assert.ok(request.finishedAt);
  assert.equal(queue.pending().length, 0, "it leaves the approval queue");
  assert.equal(queue.history()[0].id, request.id, "and shows in History");
  await assert.rejects(queue.approve(request.id), /already cancelled/);
  assert.throws(() => queue.deny(request.id), /already cancelled/);
  assert.equal(ran, false);
});

test("cancelling is refused once a request is approved, uploading or decided", async () => {
  const queue = new RequestQueue({ dataDir: scratch() });
  let release;
  const uploading = queue.create(stub(), () => new Promise((resolve) => { release = resolve; }));
  const running = queue.approve(uploading.id);
  assert.equal(uploading.state, "running");
  assert.throws(() => queue.cancel(uploading.id, { reason: "too late" }), /already approved and uploading.*cannot be cancelled/);
  assert.equal(uploading.state, "running", "a refused cancel changes nothing");
  release({ assetId: "9" });
  await running;
  assert.equal(uploading.state, "completed");
  assert.throws(() => queue.cancel(uploading.id), /already finished uploading/);

  const denied = queue.create(stub(), async () => ({}));
  queue.deny(denied.id, "no");
  assert.throws(() => queue.cancel(denied.id), /already declined/);

  const expired = queue.create(stub(), async () => ({}));
  expired.createdAt = new Date(0).toISOString();
  queue.sweep();
  assert.throws(() => queue.cancel(expired.id), /already expired/);

  const twice = queue.create(stub(), async () => ({}));
  queue.cancel(twice.id, { reason: "once" });
  assert.throws(() => queue.cancel(twice.id), /already cancelled/);
  assert.equal(twice.cancelReason, "once");

  assert.throws(() => queue.cancel(424242), /No request 424242/);
});

test("a pending request left from before a restart can still be cancelled, and stays cancelled", async () => {
  const dataDir = scratch();
  const first = new RequestQueue({ dataDir });
  const left = first.create(stub(), async () => ({}));
  first.save();
  await new Promise((resolve) => setTimeout(resolve, 200));

  const second = new RequestQueue({ dataDir });
  second.cancel(left.id, { reason: "no longer needed" });
  await new Promise((resolve) => setTimeout(resolve, 200));

  const third = new RequestQueue({ dataDir });
  assert.equal(third.get(left.id).state, "cancelled");
  assert.equal(third.get(left.id).cancelReason, "no longer needed");
});
