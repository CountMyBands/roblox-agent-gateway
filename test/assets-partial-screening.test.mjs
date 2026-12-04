// A batch the screening flags only part of: the flagged entries are left out,
// the rest go through, and the result says which is which. The screening is
// the real runReview spawning a fake `codex` (fake-codex.mjs) that judges each
// image by its file name; Roblox is intercepted, so nothing leaves the machine.

import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import { encode } from "../lib/assets/png.js";
import { DASHBOARD_ENV, DASHBOARD_HEADERS } from "./dashboard-token.mjs";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));

const reservePort = () => new Promise((resolve, reject) => {
  const socket = net.createServer();
  socket.once("error", reject);
  socket.listen(0, "127.0.0.1", () => {
    const { port } = socket.address();
    socket.close((error) => error ? reject(error) : resolve(port));
  });
});

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "studio-gateway-partial-"));
const PORT = await reservePort();
const RELAY_PORT = await reservePort();

// `codex` for this run: a shim that hands every argument to fake-codex.mjs.
const FAKE = path.join(TEST_DIR, "fake-codex.mjs");
const SHIM = path.join(DATA_DIR, process.platform === "win32" ? "fake-codex.cmd" : "fake-codex");
fs.writeFileSync(SHIM, process.platform === "win32"
  ? `@"${process.execPath}" "${FAKE}" %*\r\n`
  : `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`, { mode: 0o755 });
const CALLS = path.join(DATA_DIR, "codex-calls.log");
process.env.FAKE_CODEX_LOG = CALLS;

fs.writeFileSync(path.join(DATA_DIR, "config.json"), JSON.stringify({
  port: PORT,
  transfer: { port: RELAY_PORT, tailscale: false, token: "test-token", publicUrl: "http://127.0.0.1:1" },
  backends: [{ name: "test", label: "Partial screening test machine", command: process.execPath, args: [path.join(TEST_DIR, "mock-studio-backend.mjs")], enabled: true }],
  disabledTools: [],
  // Long enough for the fake screening to finish inside the tool call.
  assets: {
    approvalWaitMs: 20000, requestTtlHours: 24, maxHistory: 50, notify: { sound: false, bringToFront: false },
    review: { enabled: true, command: SHIM, model: "fake-model", fallbackModel: "", effort: "low", timeoutMs: 30000 },
  },
}));
process.env.STUDIO_GATEWAY_DATA_DIR = DATA_DIR;
process.env.STUDIO_GATEWAY_EMBEDDED = "1";
process.env.STUDIO_GATEWAY_SKIP_IMPORT = "1";
Object.assign(process.env, DASHBOARD_ENV);

const networkFetch = globalThis.fetch;
const outbound = [];
globalThis.fetch = async (url, options = {}) => {
  const text = String(url);
  if (text.startsWith("http://127.0.0.1:")) return networkFetch(url, options);
  outbound.push({ url: text, method: options.method || "GET", body: options.body });
  if (text.endsWith("/assets/v1/assets")) return Response.json({ path: "operations/test" });
  if (text.endsWith("/operations/test")) return Response.json({ done: true, response: { assetId: String(1234 + outbound.length) } });
  if (text.endsWith("/game-passes")) return Response.json({ gamePassId: String(500 + outbound.length) });
  return Response.json({ data: [] });
};

const server = await import("../server.js");
const { gateway, assets } = server;
after(async () => { await server.shutdown(false); fs.rmSync(DATA_DIR, { recursive: true, force: true }); });

const origin = `http://127.0.0.1:${PORT}`;
const post = (pathname, body) => fetch(`${origin}${pathname}`, { method: "POST", headers: { "content-type": "application/json", ...DASHBOARD_HEADERS }, body: JSON.stringify(body || {}) })
  .then(async (response) => ({ status: response.status, body: await response.json() }));
const structured = (result) => result.structuredContent ?? JSON.parse(result.content[0].text);

for (let attempt = 0; attempt < 200 && gateway.status().backends[0].state !== "connected"; attempt++) {
  await new Promise((resolve) => setTimeout(resolve, 50));
}
assert.equal(gateway.status().backends[0].state, "connected", "the mock Studio backend must be up");

const account = assets.accounts.upsert({ label: "User Eleven", userId: "11", key: { label: "All", value: "key-eleven", uses: [] }, cookie: "cookie-eleven" });
assets.accounts.setActive(account.id);

// Every image distinct, so none is flagged as a repeat of another.
let fill = 1;
const png = (name) => {
  const file = path.join(DATA_DIR, name);
  fs.writeFileSync(file, encode({ width: 4, height: 4, data: Buffer.alloc(64, fill++) }));
  return file;
};
const MODEL = "Claude Opus 5.5";
const uploads = () => outbound.filter((entry) => entry.url.endsWith("/assets/v1/assets"));
const displayName = (entry) => entry.body.toString("latin1").match(/"displayName":"([^"]*)"/)[1];
const callCount = () => (fs.existsSync(CALLS) ? fs.readFileSync(CALLS, "utf8").trim().split("\n").length : 0);

test("a batch with a few flagged images uploads the rest and reports each flagged one", async () => {
  // 14 images take two screening calls; the Molotov is "Image 1" of the second
  // call, so it is only found at index 12 if the numbering is carried across.
  const names = Array.from({ length: 14 }, (_, index) => `icon${String(index).padStart(2, "0")}.png`);
  names[2] = "icon02-landmine.png";
  names[12] = "icon12-molotov.png";
  const before = uploads().length;
  const calls = callCount();
  const done = structured(await assets.handleTool("upload_images", { target_studio_id: "test:alpha", images: names.map((name) => ({ file: png(name) })), model: MODEL }));

  assert.equal(callCount() - calls, 2, "screened in two calls");
  assert.equal(done.state, "completed", JSON.stringify(done));
  assert.equal(done.ok, true);
  assert.equal(done.decided_by, "screening");
  assert.equal(done.items.length, 14, "every entry is reported");
  assert.equal(done.uploaded, 12);
  assert.equal(done.failed, 2);
  assert.deepEqual(done.items[2], { asset: path.join(DATA_DIR, names[2]), name: "Icon02 Landmine", ok: false, error: "screening: depicts a landmine" });
  assert.deepEqual(done.items[12], { asset: path.join(DATA_DIR, names[12]), name: "Icon12 Molotov", ok: false, error: "screening: depicts a Molotov cocktail" });
  for (const [index, item] of done.items.entries()) {
    if (index === 2 || index === 12) continue;
    assert.equal(item.ok, true, JSON.stringify(item));
    assert.match(item.id, /^\d+$/);
    assert.equal(item.reference, `rbxassetid://${item.id}`);
  }
  assert.match(done.note, /PARTLY UPLOADED: 2 left out/);
  assert.doesNotMatch(done.note, /resend only the failures/, "nothing failed besides the screening's skips");

  // Only the twelve unflagged images reached Roblox.
  const sent = uploads().slice(before).map(displayName);
  assert.equal(sent.length, 12);
  assert.equal(sent.some((name) => /Landmine|Molotov/.test(name)), false);

  const request = assets.queue.get(done.request_id);
  assert.deepEqual(request.screenedOut.map((entry) => entry.index), [2, 12]);
  assert.ok(request.banners.some((banner) => /flagged 2 of 14/.test(banner.text)));

  // asset_request_status reads back the same partial result.
  const status = structured(await assets.handleTool("asset_request_status", { request_id: done.request_id, wait: false }));
  assert.deepEqual({ uploaded: status.uploaded, failed: status.failed, items: status.items }, { uploaded: 12, failed: 2, items: done.items });
});

test("a batch whose every image is flagged is denied whole", async () => {
  const before = uploads().length;
  const denied = await assets.handleTool("upload_images", { target_studio_id: "test:alpha", images: [{ file: png("all-molotov.png") }, { file: png("all-landmine.png") }], model: MODEL });
  assert.equal(denied.isError, true);
  assert.equal(structured(denied).state, "denied");
  assert.equal(structured(denied).decided_by, "screening");
  assert.equal(uploads().length, before, "nothing reached Roblox");
  // The agent sees why each one was refused, in the words a partial upload uses.
  assert.deepEqual(structured(denied).items.map((item) => [item.name, item.ok, item.error]), [
    ["All Molotov", false, "screening: depicts a Molotov cocktail"],
    ["All Landmine", false, "screening: depicts a landmine"],
  ]);
  assert.match(structured(denied).note, /items\[\]\.error says why each one was declined/);
});

test("when the rest needs a human, the flagged images stay out of what the human approves", async () => {
  const before = uploads().length;
  const pending = structured(await assets.handleTool("upload_images", { target_studio_id: "test:alpha", images: ["fine-a.png", "bad-molotov.png", "chip-iffy.png"].map((name) => ({ file: png(name) })), model: MODEL }));
  assert.equal(pending.state, "pending", "a caution on the rest is a judgement call");
  const request = assets.queue.get(pending.request_id);
  assert.deepEqual(request.screenedOut.map((entry) => entry.index), [1]);

  const approved = await post(`/api/assets/requests/${request.id}/approve`, {});
  assert.equal(approved.status, 200);
  const done = structured(assets.describeOutcome(request));
  assert.equal(done.state, "completed");
  assert.equal(done.decided_by, "user");
  assert.equal(done.uploaded, 2);
  assert.deepEqual(done.items.map((item) => item.ok), [true, false, true]);
  assert.equal(done.items[1].error, "screening: depicts a Molotov cocktail");
  assert.deepEqual(uploads().slice(before).map(displayName), ["Fine A", "Chip Iffy"]);
});

test("a violation the screening cannot pin on single images still denies the whole request", async () => {
  process.env.FAKE_CODEX_MODE = "no-images";
  try {
    const before = uploads().length;
    const denied = structured(await assets.handleTool("upload_images", { target_studio_id: "test:alpha", images: ["ok-1.png", "old-molotov.png"].map((name) => ({ file: png(name) })), model: MODEL }));
    assert.equal(denied.state, "denied");
    assert.equal(denied.decided_by, "screening");
    assert.equal(uploads().length, before);
    // No per-image verdicts: every item carries the screening's summary.
    assert.equal(denied.items.length, 2);
    for (const item of denied.items) assert.match(item.error, /^screening: \S/);
    assert.equal(denied.screening.verdict, "violation");
  } finally {
    delete process.env.FAKE_CODEX_MODE;
  }
});

test("a gamepass whose icon is flagged is skipped; the other passes are created", async () => {
  const done = structured(await assets.handleTool("upload_game_passes", {
    target_studio_id: "test:alpha",
    game_passes: [
      { name: "Fine Pass", price: 10, icon: png("pass-fine.png") },
      { name: "Fire Pass", price: 11, icon: png("pass-molotov.png") },
      { name: "Plain Pass", price: 12 },
    ],
    model: MODEL,
  }));
  assert.equal(done.state, "completed", JSON.stringify(done));
  assert.equal(done.decided_by, "screening");
  assert.equal(done.uploaded, 2);
  assert.equal(done.failed, 1);
  assert.deepEqual(done.items[1], { name: "Fire Pass", ok: false, error: "screening: depicts a Molotov cocktail" });
  assert.ok(done.items[0].ok && done.items[2].ok);
  assert.ok(/^\d+$/.test(done.items[0].id) && /^\d+$/.test(done.items[2].id));
});
