import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

import { decode, encode } from "../lib/assets/png.js";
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

// The server module starts listening on import, so point it at a scratch data
// directory with a mock Studio backend before loading it in-process; that is
// what lets the Roblox calls be intercepted below.
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "studio-gateway-assets-"));
const PORT = await reservePort();
const RELAY_PORT = await reservePort();
fs.writeFileSync(path.join(DATA_DIR, "config.json"), JSON.stringify({
  port: PORT,
  transfer: { port: RELAY_PORT, tailscale: false, token: "test-token", publicUrl: "http://127.0.0.1:1" },
  backends: [{ name: "test", label: "Assets test machine", command: process.execPath, args: [path.join(TEST_DIR, "mock-studio-backend.mjs")], enabled: true }],
  disabledTools: [],
  // A tool call blocks until someone decides; a short window keeps the suite
  // fast while still exercising the real pending path. Never spawn Codex.
  assets: { approvalWaitMs: 400, requestTtlHours: 24, maxHistory: 50, notify: { sound: false, bringToFront: false }, review: { enabled: false } },
}));
// A staged copy an earlier run could not remove (a scanner held it open).
const LEFTOVER_STAGE = path.join(DATA_DIR, "staging", "left-by-an-earlier-run");
fs.mkdirSync(LEFTOVER_STAGE, { recursive: true });
fs.writeFileSync(path.join(LEFTOVER_STAGE, "tile.png"), "stale");
process.env.STUDIO_GATEWAY_DATA_DIR = DATA_DIR;
process.env.STUDIO_GATEWAY_EMBEDDED = "1";
process.env.STUDIO_GATEWAY_SKIP_IMPORT = "1";
Object.assign(process.env, DASHBOARD_ENV);

const networkFetch = globalThis.fetch;
const outbound = [];
globalThis.fetch = async (url, options = {}) => {
  const text = String(url);
  if (text.startsWith("http://127.0.0.1:")) return networkFetch(url, options);
  outbound.push({ url: text, method: options.method || "GET", body: options.body, headers: options.headers });
  if (text.endsWith("/assets/v1/assets")) return Response.json({ path: "operations/test" });
  if (text.endsWith("/operations/test")) return Response.json({ done: true, response: { assetId: String(1234 + outbound.length) } });
  if (text.endsWith("/game-passes")) return Response.json({ gamePassId: String(500 + outbound.length) });
  if (text.endsWith("/developer-products")) return Response.json({ productId: String(700 + outbound.length) });
  if (text.includes("/game-passes?")) return Response.json({ data: [{ id: 1, name: "Already There" }] });
  if (/\/game-passes\/\d+\/creator$/.test(text)) return Response.json({ gamePassId: Number(text.match(/(\d+)\/creator$/)[1]), name: "VIP", description: "old text", isForSale: true, priceInformation: { defaultPriceInRobux: 100 } });
  if (/\/game-passes\/\d+$/.test(text) && options.method === "PATCH") return new Response(null, { status: 204 });
  if (text.includes("/developer-products/creator")) return Response.json({ developerProducts: [{ productId: 3131, name: "Gold" }, { productId: 3132, name: "Gems" }] });
  if (/\/developer-products\/\d+\/creator$/.test(text)) return Response.json({ productId: Number(text.match(/(\d+)\/creator$/)[1]), name: "Gold", description: "old text", isForSale: true, isImmutable: false, priceInformation: { defaultPriceInRobux: 10 } });
  if (/\/developer-products\/\d+$/.test(text) && options.method === "PATCH") return new Response(null, { status: 204 });
  if (text.endsWith("/free-badges-quota")) return Response.json(Number(process.env.TEST_BADGE_QUOTA ?? 5));
  if (text.endsWith("/badges/metadata")) return Response.json({ badgeCreationPrice: 100 });
  if (/\/legacy-badges\/v1\/universes\/\d+\/badges$/.test(text)) return Response.json({ id: String(900 + outbound.length) });
  if (/\/legacy-badges\/v1\/badges\/\d+$/.test(text)) return Response.json({});
  if (/badges\.roblox\.com\/v1\/badges\/\d+$/.test(text)) return Response.json({ id: 4242, name: "First Dig", description: "old text" });
  if (/badges\.roblox\.com\/v1\/universes\/\d+\/badges/.test(text)) return Response.json({ data: [{ id: 4242, name: "First Dig" }, { id: 4243, name: "Copy of 07_Second Dig (1)" }], nextPageCursor: "" });
  if (text.includes("/v1/badges/icons")) return Response.json({ data: [] });
  if (text.includes("publish.roblox.com")) return Response.json({ targetId: "8080" }, { headers: { "x-csrf-token": "csrf" } });
  if (text.includes("auth.roblox.com")) return new Response("", { status: 403, headers: { "x-csrf-token": "csrf" } });
  return Response.json({ data: [] });
};

const server = await import("../server.js");
const { gateway, assets } = server;
after(async () => { await server.shutdown(false); fs.rmSync(DATA_DIR, { recursive: true, force: true }); });

const origin = `http://127.0.0.1:${PORT}`;
// What the dashboard window sends (the desktop app adds the token header).
const post = (pathname, body, headers = DASHBOARD_HEADERS) => fetch(`${origin}${pathname}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body || {}) })
  .then(async (response) => ({ status: response.status, body: await response.json() }));
const getJson = (pathname) => fetch(`${origin}${pathname}`, { headers: DASHBOARD_HEADERS }).then((r) => r.json());
const structured = (result) => result.structuredContent ?? JSON.parse(result.content[0].text);

for (let attempt = 0; attempt < 200 && gateway.status().backends[0].state !== "connected"; attempt++) {
  await new Promise((resolve) => setTimeout(resolve, 50));
}
assert.equal(gateway.status().backends[0].state, "connected", "the mock Studio backend must be up");

const png = (name, fill = 120, size = 4) => {
  const file = path.join(DATA_DIR, name);
  fs.writeFileSync(file, encode({ width: size, height: size, data: Buffer.alloc(size * size * 4, fill) }));
  return file;
};
// Every file in a folder with its bytes and mtime, to show nothing wrote there.
const snapshotFolder = (folder) => Object.fromEntries(fs.readdirSync(folder).sort().map((entry) => {
  const file = path.join(folder, entry);
  return [entry, { bytes: fs.readFileSync(file).toString("base64"), mtimeMs: fs.statSync(file).mtimeMs }];
}));
const latest = () => [...assets.queue.pending(), ...assets.queue.history()].sort((a, b) => b.id - a.id)[0];
const MODEL = "Claude Fable 5.1";

// A user account whose id matches the mock's alpha place owner (user 11).
const userAccount = assets.accounts.upsert({ label: "User Eleven", userId: "11", key: { label: "All", value: "key-eleven", uses: [] }, cookie: "cookie-eleven" });
assets.accounts.setActive(userAccount.id);

test("staged copies left behind by an earlier run are swept on start", () => {
  assert.equal(fs.existsSync(LEFTOVER_STAGE), false);
});

// ------------------------------------------------------------- catalogue

test("the merged catalogue advertises only the batch asset tools, all bound to a Studio", async () => {
  const client = new Client({ name: "assets-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${origin}/mcp`)));
  try {
    const { tools } = await client.listTools();
    const names = new Set(tools.map((tool) => tool.name));
    for (const expected of ["upload_images", "upload_audios", "upload_videos", "upload_models", "upload_meshes", "upload_animations", "upload_game_passes", "update_game_passes", "upload_products", "update_products", "upload_badges", "update_badges", "asset_request_status", "asset_context", "copy_instance", "paste_instance", "gateway_status"]) {
      assert.ok(names.has(expected), `missing tool ${expected}`);
    }
    assert.equal(assets.toolNames.has("upload_animations"), false, "animations upload inside Studio, not through approval");
    for (const gone of ["upload_image", "upload_audio", "upload_animation", "create_gamepass", "create_developer_product", "create_badge", "set_badge_icon", "set_badge_icons", "update_badge", "asset_gateway_context", "whiteout_image", "whiteout_images"]) {
      assert.equal(names.has(gone), false, `${gone} should no longer exist`);
    }
    for (const tool of assets.TOOLS) {
      assert.ok(tool.description.length > 60, `${tool.name} needs a real description`);
      for (const required of tool.inputSchema.required || []) assert.ok(tool.inputSchema.properties[required], `${tool.name}.${required} is required but undeclared`);
      if (/^(upload_|set_|update_)/.test(tool.name)) {
        assert.ok(tool.inputSchema.required.includes("target_studio_id"), `${tool.name} must require target_studio_id`);
        assert.ok(tool.inputSchema.required.includes("model"), `${tool.name} must require model`);
        assert.equal("project" in tool.inputSchema.properties, false, `${tool.name} must not take a repo path`);
        assert.equal("group_id" in tool.inputSchema.properties, false, `${tool.name} must not take a group id - the place decides`);
      }
    }
    // Roblox's own URL-based upload_image is shadowed by default.
    assert.ok(gateway.config.disabledTools.includes("upload_image"));

    // Structured results come back through the wire, not just in-process.
    const result = await client.callTool({ name: "asset_context", arguments: { target_studio_id: "test:alpha" } });
    assert.equal(result.isError, false);
    assert.equal(structured(result).place.placeId, 1000);
    assert.equal(assets.queue.pending().length, 0, "a read-only tool must not queue an approval");
  } finally {
    await client.close();
  }
});

// ----------------------------------------------------- the target Studio

test("every upload needs a target Studio, and an unpublished place is refused before anything is queued", async () => {
  const before = assets.queue.pending().length;
  const image = png("needs-target.png");

  const missing = structured(await assets.handleTool("upload_images", { images: [{ file: image }], model: MODEL }));
  assert.equal(missing.ok, false);
  assert.match(missing.error, /target_studio_id/);

  const unknown = structured(await assets.handleTool("upload_images", { target_studio_id: "nope:zzz", images: [{ file: image }], model: MODEL }));
  assert.match(unknown.error, /not enabled|Invalid target_studio_id/);

  // gamma reports PlaceId 0 / CreatorId 0: it must be refused and never cached.
  const unpublished = structured(await assets.handleTool("upload_images", { target_studio_id: "test:gamma", images: [{ file: image }], model: MODEL }));
  assert.equal(unpublished.ok, false);
  assert.match(unpublished.error, /not published/);
  assert.equal(gateway.places.get("test:gamma")?.info, null);
  assert.match(gateway.places.get("test:gamma")?.problem, /not published/);

  const context = structured(await assets.handleTool("asset_context", { target_studio_id: "test:gamma" }));
  assert.equal(context.ok, false);
  assert.match(context.error, /not published/);

  assert.equal(assets.queue.pending().length, before, "nothing should have been queued");
  assert.equal(outbound.some((entry) => entry.url.includes("/assets/v1/assets")), false, "nothing may reach Roblox");
});

test("a garbage place report is a problem, not data", async () => {
  // The cache only ever holds validated answers: a report that is not JSON
  // leaves the target unusable rather than silently cached.
  const target = gateway.parseTargetStudioId("test:beta");
  gateway.places.delete("test:beta");
  const saved = gateway.runLuauReport.bind(gateway);
  gateway.runLuauReport = async () => ({ report: { placeId: "1001", universeId: 2001, creatorId: 0, creatorType: "Group", name: "Beta" } });
  try {
    await assert.rejects(() => gateway.requirePlace(target), /creator id 0|not published/);
    assert.equal(gateway.places.get("test:beta").info, null);
  } finally {
    gateway.runLuauReport = saved;
    gateway.places.delete("test:beta");
  }
});

test("asset_context resolves the place, the creator and the credential state for a Studio", async () => {
  const context = structured(await assets.handleTool("asset_context", { target_studio_id: "test:alpha" }));
  assert.equal(context.ok, true, JSON.stringify(context));
  assert.equal(context.place.placeId, 1000);
  assert.equal(context.place.universeId, 2000);
  assert.deepEqual({ type: context.creator.type, id: context.creator.id }, { type: "user", id: "11" });
  assert.equal(context.uploadsAs, "User Eleven");
  assert.equal(context.openCloudKeys.image, true);
  assert.equal(context.freeBadgeQuotaToday, 5);
  assert.deepEqual(context.warnings, []);

  const group = structured(await assets.handleTool("asset_context", { target_studio_id: "test:beta" }));
  assert.deepEqual({ type: group.creator.type, id: group.creator.id }, { type: "group", id: "2000000002" });
});

test("approving, declining and reading a secret need the dashboard window's token; a program with no Origin gets 403", async () => {
  const state = await getJson("/api/assets/state");
  const account = state.activeAccount.id;
  const keyReveal = `/api/assets/accounts/${account}/keys/${state.activeAccount.keys[0].id}/reveal`;
  const cookieReveal = `/api/assets/accounts/${account}/cookie/reveal`;
  const pending = structured(await assets.handleTool("upload_images", { target_studio_id: "test:alpha", images: [{ file: png("token-check.png", 40) }], model: MODEL }));
  const id = pending.request_id;
  const before = outbound.filter((entry) => entry.url.endsWith("/assets/v1/assets")).length;

  // An agent's own HTTP client: no Origin header, and no token or a guessed one.
  const refusals = [
    ["no token", {}],
    ["a wrong token", { "x-rag-dashboard": "not-the-token" }],
    ["a token one character short", { "x-rag-dashboard": DASHBOARD_HEADERS["x-rag-dashboard"].slice(0, -1) }],
    ["the token as a cookie of another name", { cookie: `rag_token=${DASHBOARD_HEADERS["x-rag-dashboard"]}` }],
  ];
  for (const [why, headers] of refusals) {
    for (const action of ["approve", "deny"]) {
      const refused = await post(`/api/assets/requests/${id}/${action}`, {}, headers);
      assert.equal(refused.status, 403, `${action} with ${why}`);
      assert.match(refused.body.error, /only the Roblox Agent Gateway window/);
    }
    for (const reveal of [keyReveal, cookieReveal, `${cookieReveal}/`, cookieReveal.toUpperCase().replace(account.toUpperCase(), account)]) {
      const response = await fetch(`${origin}${reveal}`, { headers });
      assert.equal(response.status, 403, `${reveal} with ${why}`);
      const text = await response.text();
      assert.equal(text.includes("key-eleven") || text.includes("cookie-eleven"), false, "no secret in a refusal");
    }
    // Other changes only the window makes are refused the same way.
    assert.equal((await post("/api/assets/accounts", { label: "Agent's own account" }, headers)).status, 403, `new account with ${why}`);
    assert.equal((await post("/api/assets/config", { uploadsLocked: false }, headers)).status, 403, `settings with ${why}`);
    assert.equal((await post("/api/backends/restart-all", {}, headers)).status, 403, `restart with ${why}`);
  }
  // Slipping past the route pattern does not help: Express reads `#` and `\`
  // differently from the guard, so those are refused before routing.
  assert.equal((await fetch(`${origin}//api/assets/requests/${id}/approve`, { method: "POST" })).status, 403);
  const raw = (method, pathname) => new Promise((resolve, reject) => {
    const socket = net.connect(PORT, "127.0.0.1", () => socket.end(`${method} ${pathname} HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`));
    let text = "";
    socket.on("data", (chunk) => { text += chunk; });
    socket.on("end", () => resolve(text));
    socket.on("error", reject);
  });
  for (const [method, pathname] of [["GET", `${cookieReveal}#`], ["GET", `${keyReveal}#x`], ["GET", cookieReveal.replaceAll("/", "\\")], ["GET", `/api\\assets/accounts/${account}/cookie/reveal`], ["POST", `/api/assets/requests/${id}/approve#`], ["POST", `/api/assets/requests/${id}\\approve`]]) {
    const reply = await raw(method, pathname);
    assert.match(reply, /^HTTP\/1\.1 (403|400|404)/, `${method} ${pathname}`);
    assert.equal(reply.includes("key-eleven") || reply.includes("cookie-eleven"), false, `${method} ${pathname} leaked a secret`);
  }
  assert.equal(assets.queue.get(id).state, "pending", "nothing above decided the request");
  assert.equal(outbound.filter((entry) => entry.url.endsWith("/assets/v1/assets")).length, before, "and nothing was uploaded");

  // An agent still reads what the dashboard shows, and MCP is untouched.
  assert.equal((await fetch(`${origin}/api/assets/state`)).status, 200);
  assert.equal((await fetch(`${origin}/api/status`)).status, 200);
  // The status says when the window's token last arrived, never the token.
  const marked = (await getJson("/api/status")).dashboard;
  assert.ok(Date.parse(marked.signedAt) > Date.now() - 60_000, JSON.stringify(marked));
  assert.equal(JSON.stringify(await getJson("/api/status")).includes(DASHBOARD_HEADERS["x-rag-dashboard"]), false);

  // The window's token, with no Origin (the app's own requests) or its own.
  assert.equal((await getJson(keyReveal)).value, "key-eleven");
  assert.equal((await fetch(`${origin}${cookieReveal}`, { headers: { ...DASHBOARD_HEADERS, origin } }).then((r) => r.json())).value, "cookie-eleven");
  const approved = await post(`/api/assets/requests/${id}/approve`, {});
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  assert.equal(approved.body.request.state, "completed", JSON.stringify(approved.body));
  // Another site's page is refused whatever it sends.
  assert.equal((await post(`/api/assets/requests/${id}/deny`, {}, { ...DASHBOARD_HEADERS, origin: "https://evil.example" })).status, 403);
});

test("a gateway run without the app hands its token to one browser through a one-time link", async () => {
  const { createDashboardAuth, DASHBOARD_COOKIE } = await import("../lib/dashboard-auth.js");
  const env = { STUDIO_GATEWAY_DASHBOARD_TOKEN: "fixed-for-this-test" };
  const auth = createDashboardAuth({ env });
  assert.equal(env.STUDIO_GATEWAY_DASHBOARD_TOKEN, undefined, "children never inherit the token");
  assert.equal(auth.token, "fixed-for-this-test");
  assert.equal(createDashboardAuth({ env: {} }).token.length, 64, "a random token by default");
  assert.notEqual(createDashboardAuth({ env: {} }).token, createDashboardAuth({ env: {} }).token);
  const code = new URL(auth.loginUrl("http://127.0.0.1:4747")).searchParams.get("code");
  const reply = () => { const out = { cookies: [] }; return Object.assign(out, { status(code) { out.code = code; return out; }, type() { return out; }, send(body) { out.body = body; return out; }, set() { return out; }, cookie(name, value, options) { out.cookies.push({ name, value, options }); return out; }, redirect(code, to) { out.code = code; out.to = to; return out; } }); };
  const first = reply();
  auth.login({ query: { code } }, first);
  assert.deepEqual([first.code, first.to], [302, "/"]);
  assert.deepEqual(first.cookies, [{ name: DASHBOARD_COOKIE, value: "fixed-for-this-test", options: { httpOnly: true, sameSite: "strict", path: "/" } }]);
  const second = reply();
  auth.login({ query: { code } }, second);
  assert.equal(second.code, 403, "each link works once");
  const cookie = `a=b; ${DASHBOARD_COOKIE}=fixed-for-this-test`;
  assert.equal(auth.verify({ cookie }), true, "a read with the cookie");
  assert.equal(auth.verify({ cookie: `${DASHBOARD_COOKIE}=nope` }), false);
  // The cookie also goes to every other port of 127.0.0.1, so a change with it
  // must come from this exact origin.
  const host = "127.0.0.1:4747";
  assert.equal(auth.verify({ cookie, host, origin: "http://127.0.0.1:4747" }, "POST"), true);
  assert.equal(auth.verify({ cookie, host, origin: "http://127.0.0.1:9999" }, "POST"), false, "another local port");
  assert.equal(auth.verify({ cookie, host }, "POST"), false, "no Origin");
  assert.equal(auth.verify({ "x-rag-dashboard": "fixed-for-this-test" }, "POST"), true, "the app's header needs no Origin");
  assert.equal(auth.verify({}), false);
});

// ---------------------------------------------------------- media batches

test("a batch of images becomes one request, waits for a human, and uploads under the place's creator", async () => {
  const files = ["rusty_shovel", "stone-shovel", "IronShovel"].map((stem) => png(`${stem}.png`, 77));
  const pending = structured(await assets.handleTool("upload_images", { target_studio_id: "test:alpha", images: files.map((file) => ({ file })), description: "A digging tool.", model: MODEL }));
  assert.equal(pending.state, "pending");
  assert.equal(pending.ok, null);
  assert.match(pending.note, /STILL PENDING/);
  assert.equal(pending.creator, "User 11");
  // The agent sent the Studio and the files; none of that is echoed back.
  for (const echoed of ["target_studio_id", "place", "items"]) assert.equal(echoed in pending, false, `${echoed} should not be echoed`);

  const request = assets.queue.get(pending.request_id);
  assert.deepEqual(request.batch.map((row) => row.name), ["Rusty Shovel", "Stone Shovel", "Iron Shovel"]);
  assert.equal(request.type, "Images");
  assert.equal(request.title, "Upload 3 images");
  assert.equal(request.files.length, 3);
  assert.equal(request.preview.kind, "gallery");
  assert.equal(request.account, "User Eleven");
  assert.match(request.fields.find((field) => field.label === "Creator").value, /from the place/);
  assert.match(request.fields.find((field) => field.label === "Description").value, /Uploaded in an automation by Claude Fable 5\.1/);

  // Polling returns the same structured shape.
  const still = structured(await assets.handleTool("asset_request_status", { request_id: request.id, wait: false }));
  assert.equal(still.state, "pending");

  const before = outbound.filter((entry) => entry.url.endsWith("/assets/v1/assets")).length;
  const approved = await post(`/api/assets/requests/${request.id}/approve`, {});
  assert.equal(approved.body.request.state, "completed", JSON.stringify(approved.body));
  const uploads = outbound.filter((entry) => entry.url.endsWith("/assets/v1/assets")).slice(before);
  assert.equal(uploads.length, 3, "one Roblox call per image");
  for (const upload of uploads) {
    assert.equal(upload.headers["x-api-key"], "key-eleven");
    assert.match(upload.body.toString("latin1"), /"creator":\{"userId":"11"\}/, "the place's user is the creator");
  }

  const done = structured(await assets.handleTool("asset_request_status", { request_id: request.id }));
  assert.equal(done.ok, true);
  assert.equal(done.state, "completed");
  assert.equal(done.uploaded, 3);
  assert.equal(done.failed, 0);
  assert.equal(done.decided_by, "user");
  for (const item of done.items) {
    assert.equal(item.ok, true);
    assert.match(item.reference, /^rbxassetid:\/\/\d+$/);
    assert.ok(item.asset.endsWith(".png"));
  }
  assert.ok(assets.ledger.lookup(request.fileHashes[0]), "the ledger remembers the upload");
});

test("a group-owned place uploads under the group, whatever user the account is", async () => {
  const file = png("group-owned.png", 60);
  const pending = structured(await assets.handleTool("upload_images", { target_studio_id: "test:beta", images: [{ file, name: "Group Icon" }], model: MODEL }));
  assert.equal(pending.state, "pending");
  assert.equal(pending.creator, "Group 2000000002");
  const before = outbound.length;
  const approved = await post(`/api/assets/requests/${pending.request_id}/approve`, {});
  assert.equal(approved.body.request.state, "completed", JSON.stringify(approved.body));
  const upload = outbound.slice(before).find((entry) => entry.url.endsWith("/assets/v1/assets"));
  assert.match(upload.body.toString("latin1"), /"creator":\{"groupId":"2000000002"\}/);
});

test("a user-owned place refuses to upload as a different user", async () => {
  const other = assets.accounts.upsert({ label: "Someone Else", userId: "99", key: { value: "key-ninety-nine", uses: [] } });
  assets.accounts.setActive(other.id);
  try {
    const context = structured(await assets.handleTool("asset_context", { target_studio_id: "test:alpha" }));
    assert.match(context.warnings.join(" "), /belongs to user 11/);
    const file = png("wrong-user.png", 61);
    const pending = structured(await assets.handleTool("upload_images", { target_studio_id: "test:alpha", images: [{ file }], model: MODEL }));
    assert.equal(pending.state, "pending", "the request still arrives so the user can see why");
    const request = assets.queue.get(pending.request_id);
    assert.match(JSON.stringify(request.banners), /belongs to user 11/);
    const before = outbound.length;
    await assets.queue.approve(request.id);
    assert.equal(request.state, "failed");
    assert.match(request.error, /belongs to user 11/);
    assert.equal(outbound.slice(before).some((entry) => entry.url.endsWith("/assets/v1/assets")), false, "nothing may reach Roblox");
  } finally {
    assets.accounts.setActive(userAccount.id);
    assets.accounts.remove(other.id);
  }
});

test("a folder is a batch, an explicit name wins, and an unhonourable batch is refused before anything is queued", async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "studio-gateway-folder-"));
  for (const stem of ["a_pick", "b_axe"]) fs.writeFileSync(path.join(folder, `${stem}.png`), encode({ width: 4, height: 4, data: Buffer.alloc(64, 55) }));
  fs.writeFileSync(path.join(folder, "notes.txt"), "ignore me");
  const fromFolder = structured(await assets.handleTool("upload_images", { target_studio_id: "test:alpha", folder, model: MODEL }));
  assert.deepEqual(assets.queue.get(fromFolder.request_id).batch.map((item) => item.name), ["A Pick", "B Axe"]);
  assets.queue.deny(fromFolder.request_id, "test cleanup");

  const named = structured(await assets.handleTool("upload_images", { target_studio_id: "test:alpha", images: [{ file: png("whatever.png"), name: "Hand Chosen" }], model: MODEL }));
  assert.equal(assets.queue.get(named.request_id).batch[0].name, "Hand Chosen");
  assets.queue.deny(named.request_id, "test cleanup");

  const before = assets.queue.pending().length;
  const refuse = async (args) => structured(await assets.handleTool("upload_images", { target_studio_id: "test:alpha", model: MODEL, ...args })).error;
  assert.match(await refuse({}), /Give 'images' .* or 'folder'/);
  assert.match(await refuse({ images: [] }), /empty/);
  assert.match(await refuse({ images: [{ file: path.join(DATA_DIR, "sound.wav") }] }), /not accepted for images/);
  const twice = png("twice.png");
  assert.match(await refuse({ images: [{ file: twice }, { file: twice }] }), /listed twice/);
  assert.match(await refuse({ images: [{ file: twice }], model: "" }), /model/);
  assert.equal(assets.queue.pending().length, before, "nothing should have been queued");
});

test("a batch over a limit Roblox enforces cannot be approved by anyone", async () => {
  const huge = png("huge.png", 200, 1);
  fs.writeFileSync(huge, encode({ width: 9000, height: 2, data: Buffer.alloc(9000 * 2 * 4, 200) }));
  const pending = structured(await assets.handleTool("upload_images", { target_studio_id: "test:alpha", images: [{ file: png("fine.png") }, { file: huge, name: "Too Big" }], model: MODEL }));
  const request = assets.queue.get(pending.request_id);
  assert.equal(request.blocked, true);
  assert.match(request.blockedReason, /Too Big: .*exceeds the 8000x8000 image limit/);
  const before = outbound.length;
  const viaApi = await post(`/api/assets/requests/${request.id}/approve`, {});
  assert.equal(viaApi.status, 400);
  await assert.rejects(() => assets.queue.approve(request.id), /8000x8000/);
  await assets.approveIfNothingToReview(request);
  await assets.applyScreeningPolicy(request);
  assert.equal(request.state, "pending");
  assert.equal(outbound.length, before);
  assets.queue.deny(request.id, "test cleanup");
});

test("audio carries no image, so it goes straight through; with that rule off it waits and reports a partial failure honestly", async () => {
  const wav = (name, samples = 200) => {
    const body = Buffer.alloc(samples);
    const header = Buffer.alloc(44);
    header.write("RIFF", 0); header.writeUInt32LE(36 + body.length, 4); header.write("WAVE", 8);
    header.write("fmt ", 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20);
    header.writeUInt16LE(1, 22); header.writeUInt32LE(22050, 24); header.writeUInt32LE(44100, 28);
    header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
    header.write("data", 36); header.writeUInt32LE(body.length, 40);
    const file = path.join(DATA_DIR, name);
    fs.writeFileSync(file, Buffer.concat([header, body]));
    return file;
  };
  // By default a sound file has no image to screen, so nobody is asked.
  const straight = structured(await assets.handleTool("upload_audios", { target_studio_id: "test:alpha", audios: [{ file: wav("auto.wav"), name: "Auto" }], model: MODEL }));
  assert.equal(straight.state, "completed", "no image, nothing to wait for");
  assert.equal(straight.decided_by, "no-images");
  assert.equal("note" in straight, false, "a clean success carries no note");
  assert.equal(assets.queue.get(straight.request_id).type, "Audios");

  const previous = (await getJson("/api/assets/state")).config.autoDecide;
  await post("/api/assets/config", { autoDecide: { ...previous, approveWithoutImages: false } });
  try {
    const pending = structured(await assets.handleTool("upload_audios", { target_studio_id: "test:alpha", audios: [{ file: wav("one.wav"), name: "Ping" }, { file: wav("two.wav", 300), name: "Pong" }], model: MODEL }));
    assert.equal(pending.state, "pending", "with the rule off, nobody has heard it yet");
    const request = assets.queue.get(pending.request_id);
    assert.equal(request.type, "Audios");
    assert.equal(request.preview.kind, "audio");
    assert.equal(request.batch[0].kind, "audio");

    // The second upload fails at Roblox: the first is permanent and reported.
    let calls = 0;
    const saved = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
      if (String(url).endsWith("/assets/v1/assets") && ++calls === 2) return new Response(JSON.stringify({ message: "moderated" }), { status: 400 });
      return saved(url, options);
    };
    try {
      const approved = await post(`/api/assets/requests/${request.id}/approve`, {});
      assert.equal(approved.body.request.state, "completed");
    } finally {
      globalThis.fetch = saved;
    }
    const done = structured(await assets.handleTool("asset_request_status", { request_id: request.id, wait: false }));
    assert.equal(done.uploaded, 1);
    assert.equal(done.failed, 1);
    assert.equal(done.items[0].ok, true);
    assert.equal(done.items[1].ok, false);
    assert.match(done.items[1].error, /moderated/);
    assert.match(done.note, /1 failed; see items\[\]\.error/);
  } finally {
    await post("/api/assets/config", { autoDecide: previous });
  }
});

test("a model file has nothing to look at and goes straight through", async () => {
  const model = path.join(DATA_DIR, "prop.rbxmx");
  fs.writeFileSync(model, "<roblox></roblox>");
  const done = structured(await assets.handleTool("upload_models", { target_studio_id: "test:alpha", models: [{ file: model, name: "Prop" }], model: MODEL }));
  assert.equal(done.state, "completed", JSON.stringify(done));
  assert.equal(done.decided_by, "no-images");
  assert.equal("note" in done, false);
  assert.equal(done.items[0].ok, true);
});

test("meshes upload as models and are inserted into the target Studio under the parent", async () => {
  const files = ["crate.fbx", "barrel.fbx"].map((name) => { const file = path.join(DATA_DIR, name); fs.writeFileSync(file, `Kaydara FBX Binary  ${name}`); return file; });
  const before = outbound.length;
  const done = structured(await assets.handleTool("upload_meshes", { target_studio_id: "test:beta", meshes: [{ file: files[0] }, { file: files[1], name: "Oak Barrel" }], parent: "game.Workspace.Props", model: MODEL }));
  assert.equal(done.state, "completed", JSON.stringify(done));
  assert.equal(done.decided_by, "no-images");
  assert.equal(done.uploaded, 2);
  assert.deepEqual(done.items.map((item) => item.inserted), [
    { ok: true, path: "Workspace.Props.Crate", className: "Model", meshParts: 2 },
    { ok: true, path: "Workspace.Props.Oak Barrel", className: "Model", meshParts: 2 },
  ]);
  const uploads = outbound.slice(before).filter((entry) => entry.url.endsWith("/assets/v1/assets"));
  assert.equal(uploads.length, 2);
  const request = JSON.parse(/name="request"[^\r]*\r\nContent-Type: application\/json\r\n\r\n(.*?)\r\n/s.exec(uploads[0].body.toString("utf8"))[1]);
  assert.equal(request.assetType, "Model", "Open Cloud's Mesh type only takes Asset Delivery re-uploads");
  assert.deepEqual(request.creationContext.creator, { groupId: "2000000002" });
  assert.match(uploads[0].body.toString("latin1"), /Content-Type: model\/fbx/);
});

test("a mesh insert that fails keeps the upload and says how to recover", async () => {
  const file = path.join(DATA_DIR, "unloadable.glb");
  fs.writeFileSync(file, "glTF-binary");
  const done = structured(await assets.handleTool("upload_meshes", { target_studio_id: "test:alpha", meshes: [{ file, name: "Unloadable Rock" }], model: MODEL }));
  assert.equal(done.state, "completed", JSON.stringify(done));
  assert.equal(done.items[0].ok, true);
  assert.match(done.items[0].id, /^\d+$/);
  assert.equal(done.items[0].inserted.ok, false);
  assert.match(done.items[0].inserted.error, /Edit datamodel/);
  assert.match(done.note, /1 uploaded but not inserted/);
});

test("a mesh batch with a bad parent or a non-mesh file is refused before anything uploads", async () => {
  const file = path.join(DATA_DIR, "crate.fbx");
  const before = outbound.length;
  const badParent = structured(await assets.handleTool("upload_meshes", { target_studio_id: "test:alpha", meshes: [{ file }], parent: "game.Workspace.Missing", model: MODEL }));
  assert.equal(badParent.ok, false);
  assert.match(badParent.error, /no child 'Missing'/);
  const rbxm = path.join(DATA_DIR, "prop.rbxmx");
  const wrongType = structured(await assets.handleTool("upload_meshes", { target_studio_id: "test:alpha", meshes: [{ file: rbxm }], model: MODEL }));
  assert.equal(wrongType.ok, false);
  assert.match(wrongType.error, /\.fbx, \.gltf, \.glb/);
  assert.equal(outbound.slice(before).filter((entry) => entry.url.endsWith("/assets/v1/assets")).length, 0);
});

// -------------------------------------------------- passes and products

test("a batch of gamepasses is created in the place's universe and every id comes back", async () => {
  const done = structured(await assets.handleTool("upload_game_passes", { target_studio_id: "test:alpha", game_passes: [{ name: "Lucky Shovel", price: 99 }, { name: "Golden Pick", description: "Digs faster.", price: 250 }], model: MODEL }));
  assert.equal(done.state, "completed", JSON.stringify(done));
  assert.equal(done.decided_by, "no-images", "no icons, nothing to screen");
  assert.equal(done.uploaded, 2);
  assert.deepEqual(done.items.map((item) => item.name), ["Lucky Shovel", "Golden Pick"]);
  assert.deepEqual(done.items.map((item) => item.price), [99, 250]);
  assert.ok(done.items.every((item) => item.ok && /^\d+$/.test(item.id)));
  assert.ok(done.items.every((item) => !("rewrite" in item) && !("asset" in item)), "nothing about files in the result");
  const creates = outbound.filter((entry) => entry.url.endsWith("/universes/2000/game-passes"));
  assert.equal(creates.length, 2, "both created in the place's universe");
  assert.match(creates[1].body.toString("latin1"), /name="price"\r\n\r\n250/);
  assert.match(creates[1].body.toString("latin1"), /Digs faster\.\r?\n\r?\nUploaded in an automation by Claude Fable 5\.1/);
});

test("gamepass entries need a name and a whole-number price, once per batch", async () => {
  const before = outbound.length;
  const noName = structured(await assets.handleTool("upload_game_passes", { target_studio_id: "test:alpha", game_passes: [{ price: 10 }], model: MODEL }));
  assert.match(noName.error, /needs a name/);
  const noPrice = structured(await assets.handleTool("upload_game_passes", { target_studio_id: "test:alpha", game_passes: [{ name: "Free Lunch" }], model: MODEL }));
  assert.match(noPrice.error, /needs a price/);
  const badPrice = structured(await assets.handleTool("upload_game_passes", { target_studio_id: "test:alpha", game_passes: [{ name: "Half", price: 2.5 }], model: MODEL }));
  assert.match(badPrice.error, /whole number/);
  const twice = structured(await assets.handleTool("upload_game_passes", { target_studio_id: "test:alpha", game_passes: [{ name: "Twin", price: 5 }, { name: "twin", price: 6 }], model: MODEL }));
  assert.match(twice.error, /"twin" appears twice/);
  assert.equal(outbound.slice(before).filter((entry) => entry.url.endsWith("/game-passes")).length, 0, "nothing was created");
});

test("a gamepass batch with icons creates every pass, returns the ids and never touches the agent's files", async () => {
  const folder = fs.mkdtempSync(path.join(DATA_DIR, "agent-repo-"));
  const icon = path.join(folder, "speed.png");
  fs.writeFileSync(icon, encode({ width: 8, height: 8, data: Buffer.alloc(8 * 8 * 4, 140) }));
  fs.writeFileSync(path.join(folder, "Passes.lua"), 'return {\n\tSpeed = { Name = "Speed Coil", Price = 75, Ids = { Default = 0 } },\n}\n');
  const untouched = snapshotFolder(folder);

  const pending = structured(await assets.handleTool("upload_game_passes", { target_studio_id: "test:alpha", game_passes: [{ name: "Speed Coil", price: 75, icon }, { name: "Jump Coil", price: 50 }], model: MODEL }));
  assert.equal(pending.state, "pending", "an icon is something to look at");
  const request = assets.queue.get(pending.request_id);
  assert.deepEqual(request.batch.map((row) => [row.name, row.priceLabel]), [["Speed Coil", "75 Robux"], ["Jump Coil", "50 Robux"]]);
  assert.ok(request.batch.every((row) => !("rewrite" in row) && !("option" in row)));

  const approved = await post(`/api/assets/requests/${request.id}/approve`, {});
  assert.equal(approved.body.request.state, "completed", JSON.stringify(approved.body));
  const done = structured(await assets.handleTool("asset_request_status", { request_id: request.id }));
  assert.equal(done.uploaded, 2);
  assert.deepEqual(done.items.map((item) => [item.name, item.ok, item.icon]), [["Speed Coil", true, "speed.png"], ["Jump Coil", true, null]]);
  assert.ok(done.items.every((item) => /^\d+$/.test(item.id)));
  assert.deepEqual(snapshotFolder(folder), untouched, "the gateway reads only the icon it was given and writes nothing there");
});

test("a gamepass with an icon waits for a human and flags a duplicate name", async () => {
  const pending = structured(await assets.handleTool("upload_game_passes", { target_studio_id: "test:alpha", game_passes: [{ name: "Already There", price: 25, icon: png("pass-icon.png", 99, 8) }], model: MODEL }));
  assert.equal(pending.state, "pending", "an icon is something to look at");
  const request = assets.queue.get(pending.request_id);
  assert.equal(request.batch[0].duplicate, true);
  assert.ok(request.banners.some((banner) => banner.level === "danger" && /already exists/.test(banner.text)));
  assert.equal(request.preview.kind, "image");
  assets.queue.deny(request.id, "test cleanup");
});

test("gamepass edits patch only the changed fields in the place's universe and read each pass back", async () => {
  const refused = structured(await assets.handleTool("update_game_passes", { target_studio_id: "test:alpha", game_passes: [{ game_pass_id: "VIP", price: 5 }], model: MODEL }));
  assert.match(refused.error, /game_pass_id must be numeric/);
  const twice = structured(await assets.handleTool("update_game_passes", { target_studio_id: "test:alpha", game_passes: [{ game_pass_id: "5151", price: 5 }, { game_pass_id: "5151", name: "X" }], model: MODEL }));
  assert.match(twice.error, /Gamepass 5151 appears twice/);

  const before = outbound.length;
  const done = structured(await assets.handleTool("update_game_passes", { target_studio_id: "test:alpha", game_passes: [{ game_pass_id: "5151", price: 150 }, { game_pass_id: "5152", name: "Already There" }], model: MODEL }));
  assert.equal(done.state, "completed", JSON.stringify(done));
  assert.equal(done.decided_by, "no-images");
  assert.deepEqual(done.items.map((item) => item.game_pass_id), ["5151", "5152"]);
  assert.equal(done.items[0].price, 100, "what Roblox reports afterwards, not what was sent");
  const patches = outbound.slice(before).filter((entry) => entry.method === "PATCH");
  assert.deepEqual(patches.map((entry) => new URL(entry.url).pathname), ["/game-passes/v1/universes/2000/game-passes/5151", "/game-passes/v1/universes/2000/game-passes/5152"]);
  assert.match(patches[0].body.toString("latin1"), /name="price"\r\n\r\n150/);
  assert.doesNotMatch(patches[0].body.toString("latin1"), /name="(name|description|isForSale)"/, "unchanged fields are not sent");

  const request = assets.queue.get(done.request_id);
  assert.equal(request.type, "Gamepass edits");
  assert.equal(request.batch[0].priceBefore, "100 Robux");
  assert.equal(request.batch[0].net, "105 Robux");
  assert.equal(request.batch[1].duplicate, true, "another pass already holds that name");
});

test("developer products need a price per entry and go straight through without icons", async () => {
  const before = outbound.length;
  const refused = structured(await assets.handleTool("upload_products", { target_studio_id: "test:alpha", products: [{ name: "Coins" }], model: MODEL }));
  assert.equal(refused.ok, false);
  assert.match(refused.error, /needs a price/);
  assert.equal(outbound.slice(before).filter((entry) => entry.url.endsWith("/developer-products")).length, 0, "nothing was created");
  const done = structured(await assets.handleTool("upload_products", { target_studio_id: "test:alpha", products: [{ name: "Coins", price: 10 }], model: MODEL }));
  assert.equal(done.state, "completed", JSON.stringify(done));
  assert.equal(done.items[0].name, "Coins");
  assert.equal(done.items[0].price, 10);
  assert.match(done.items[0].id, /^\d+$/);
});

test("developer product edits send only the changed fields and read the product back", async () => {
  const refused = structured(await assets.handleTool("update_products", { target_studio_id: "test:alpha", products: [{ product_id: "3131" }], model: MODEL }));
  assert.match(refused.error, /at least one of name, description, price/);
  const badPrice = structured(await assets.handleTool("update_products", { target_studio_id: "test:alpha", products: [{ product_id: "3131", price: 1.5 }], model: MODEL }));
  assert.match(badPrice.error, /whole number/);

  const before = outbound.length;
  const done = structured(await assets.handleTool("update_products", { target_studio_id: "test:alpha", products: [{ product_id: "3131", price: 25 }, { product_id: "3132", description: "Shiny.", is_for_sale: false }], model: MODEL }));
  assert.equal(done.state, "completed", JSON.stringify(done));
  assert.equal(done.decided_by, "no-images");
  assert.deepEqual(done.items.map((item) => item.product_id), ["3131", "3132"]);
  assert.equal(done.items[0].name, "Gold", "what Roblox reports afterwards, not what was sent");
  const patches = outbound.slice(before).filter((entry) => entry.method === "PATCH");
  assert.equal(patches.length, 2);
  assert.ok(patches[0].url.endsWith("/universes/2000/developer-products/3131"), "patched in the place's universe");
  const first = patches[0].body.toString("latin1");
  assert.match(first, /name="price"\r\n\r\n25/);
  assert.doesNotMatch(first, /name="(name|description|isForSale)"/, "unchanged fields are not sent");
  const second = patches[1].body.toString("latin1");
  assert.match(second, /name="isForSale"\r\n\r\nfalse/);
  assert.match(second, /Shiny\.\r?\n\r?\nUploaded in an automation by Claude Fable 5\.1/);

  const request = assets.queue.get(done.request_id);
  assert.equal(request.batch[0].priceBefore, "10 Robux");
  assert.ok(request.banners.some((banner) => /OFF SALE/.test(banner.text)));
});

test("a product edit with an icon waits for a human and flags a name another product holds", async () => {
  const pending = structured(await assets.handleTool("update_products", { target_studio_id: "test:alpha", products: [{ product_id: "3131", name: "Gems", icon: png("product-icon.png", 77, 8) }], model: MODEL }));
  assert.equal(pending.state, "pending", "an icon is something to look at");
  const request = assets.queue.get(pending.request_id);
  assert.equal(request.batch[0].duplicate, true);
  assert.ok(request.banners.some((banner) => banner.level === "danger" && /already named "Gems"/.test(banner.text)));
  assert.equal(request.preview.kind, "image");
  assets.queue.deny(request.id, "test cleanup");

  // Keeping a product's own name is not a clash.
  const same = structured(await assets.handleTool("update_products", { target_studio_id: "test:alpha", products: [{ product_id: "3131", name: "Gold" }], model: MODEL }));
  assert.equal(same.state, "completed", JSON.stringify(same));
  assert.equal(assets.queue.get(same.request_id).batch[0].duplicate, false);
});

// -------------------------------------------------------------- badges

test("badges are counted against the daily quota as a batch, and blocked past it without authorisation", async () => {
  const badges = ["First Dig", "Second Dig", "Third Dig"].map((name) => ({ name, description: "Dig." }));
  process.env.TEST_BADGE_QUOTA = "2";
  try {
    const blocked = structured(await assets.handleTool("upload_badges", { target_studio_id: "test:alpha", badges, model: MODEL }));
    assert.equal(blocked.state, "pending");
    const request = assets.queue.get(blocked.request_id);
    assert.equal(request.blocked, true);
    assert.match(request.blockedReason, /2 left, 3 requested/);
    assert.ok(request.banners.some((banner) => banner.level === "danger" && /SPENDS|did not authorise/.test(banner.text)));
    assets.queue.deny(request.id, "test cleanup");
  } finally {
    delete process.env.TEST_BADGE_QUOTA;
  }

  // Within quota, with no icons, the whole batch goes straight through.
  const before = outbound.length;
  const done = structured(await assets.handleTool("upload_badges", { target_studio_id: "test:alpha", badges: badges.slice(0, 2), model: MODEL }));
  assert.equal(done.state, "completed", JSON.stringify(done));
  assert.equal(done.uploaded, 2);
  assert.deepEqual(done.items.map((item) => item.name), ["First Dig", "Second Dig"]);
  assert.ok(done.items.every((item) => item.ok && /^\d+$/.test(item.id) && item.cost === 0 && item.icon === null));
  const creates = outbound.slice(before).filter((entry) => /\/legacy-badges\/v1\/universes\/2000\/badges$/.test(entry.url));
  assert.equal(creates.length, 2);
  assert.match(creates[0].body.toString("latin1"), /name="name"\r\n\r\nFirst Dig\r\n/);
  assert.match(creates[0].body.toString("latin1"), /Dig\.\r?\n\r?\nUploaded in an automation by Claude Fable 5\.1/);

  const refused = structured(await assets.handleTool("upload_badges", { target_studio_id: "test:alpha", badges: [{ description: "No name." }], model: MODEL }));
  assert.match(refused.error, /needs a name/);
});

test("requests saved before definitions were dropped still read back and finish", async () => {
  // A record from before: batch rows and results carry the old definition fields.
  const old = assets.queue.create({
    tool: "upload_game_passes", type: "Gamepasses", title: "Create 1 gamepass", account: "User Eleven", editable: {}, files: [],
    batchKind: "monetization",
    batch: [{ name: "Old Pass", asset: "C:/repo/Old.lua", option: "Default", price: 5, priceLabel: "5 Robux", net: "3 Robux", rewrite: { file: "C:/repo/Old.lua", line: 3, before: "Ids = { Default = 0 }", after: "Ids = { Default = <new id> }" }, fileIndex: -1, url: null }],
  });
  const pending = structured(await assets.handleTool("asset_request_status", { request_id: old.id, wait: false }));
  assert.equal(pending.state, "pending");
  // No runner survives a restart, so approving it fails cleanly rather than throwing.
  const approved = await post(`/api/assets/requests/${old.id}/approve`, {});
  assert.equal(approved.body.request.state, "failed");
  const done = structured(await assets.handleTool("asset_request_status", { request_id: old.id, wait: false }));
  assert.equal(done.state, "failed");

  const finished = assets.queue.create({ tool: "upload_badges", type: "Badges", title: "Create 1 badge", account: "User Eleven", editable: {}, files: [], batchKind: "badges", batch: [{ name: "Old Badge", asset: "C:/repo/Badge.lua", rewrite: { file: "C:/repo/Badge.lua", line: 2, before: "Id = 0", after: "Id = 1" }, fileIndex: -1 }] });
  assets.queue.update(finished, { state: "completed", result: { items: [{ asset: "C:/repo/Badge.lua", name: "Old Badge", ok: true, id: "77", rewrite: { file: "C:/repo/Badge.lua", line: 2, before: "Id = 0", after: "Id = 77" } }], uploaded: 1, failed: 0 } });
  const read = structured(await assets.handleTool("asset_request_status", { request_id: finished.id, wait: false }));
  assert.equal(read.ok, true);
  assert.equal(read.items[0].id, "77");
  assert.ok((await getJson("/api/assets/state")).history.some((request) => request.id === finished.id), "the dashboard state still serves it");
});

test("badge edits are a batch with nothing to review, read back after moderation", async () => {
  const refused = structured(await assets.handleTool("update_badges", { target_studio_id: "test:alpha", badges: [{ badge_id: "4242" }], model: MODEL }));
  assert.match(refused.error, /new name, a new description, or both/);
  const done = structured(await assets.handleTool("update_badges", { target_studio_id: "test:alpha", badges: [{ badge_id: "4242", name: "First Dig!" }, { badge_id: "4243", description: "Twice." }], model: MODEL }));
  assert.equal(done.state, "completed", JSON.stringify(done));
  assert.equal(done.decided_by, "no-images");
  assert.deepEqual(done.items.map((item) => item.badge_id), ["4242", "4243"]);
  assert.equal(done.items[0].name, "First Dig", "what Roblox reports after moderation, not what was sent");
  const patches = outbound.filter((entry) => entry.method === "PATCH" && entry.url.includes("/legacy-badges/"));
  assert.equal(patches.length, 2);
});

// ------------------------------------------------------ decisions and policy

test("denial, expiry and the lock all read back as structured refusals", async () => {
  const pending = structured(await assets.handleTool("upload_images", { target_studio_id: "test:alpha", images: [{ file: png("deny-me.png", 10) }], model: MODEL }));
  assert.equal((await post(`/api/assets/requests/${pending.request_id}/deny`, { reason: "wrong game" })).status, 200);
  const denied = await assets.handleTool("asset_request_status", { request_id: pending.request_id });
  assert.equal(denied.isError, true);
  assert.equal(structured(denied).state, "denied");
  assert.equal(structured(denied).deny_reason, "wrong game");
  assert.match(structured(denied).note, /Fix it yourself: edit each declined item.*without asking the user first. Never resend an item unchanged/);

  const locked = structured(await assets.handleTool("upload_images", { target_studio_id: "test:alpha", images: [{ file: png("lock-me.png", 11) }], model: MODEL }));
  await post("/api/assets/config", { uploadsLocked: true });
  try {
    const request = assets.queue.get(locked.request_id);
    const before = outbound.length;
    await assets.queue.approve(request.id);
    assert.equal(request.state, "failed");
    assert.match(request.error, /LOCKED/);
    assert.equal(outbound.slice(before).some((entry) => entry.url.endsWith("/assets/v1/assets")), false);
    const failed = await assets.handleTool("asset_request_status", { request_id: request.id });
    assert.equal(failed.isError, true);
    assert.equal(structured(failed).state, "failed");
  } finally {
    await post("/api/assets/config", { uploadsLocked: false });
  }

  const gone = structured(await assets.handleTool("asset_request_status", { request_id: 999999 }));
  assert.match(gone.error, /No request/);
});

test("a declined request hands the agent the screening's reason for each item, whatever kind it is", async () => {
  // The user presses Decline without writing anything: each image carries what
  // the screening said about it, and the unflagged ones are marked as such.
  const files = ["dec-a.png", "dec-b.png", "dec-c.png"].map((name, index) => png(name, 60 + index));
  const pending = structured(await assets.handleTool("upload_images", { target_studio_id: "test:alpha", images: files.map((file) => ({ file })), model: MODEL }));
  const request = assets.queue.get(pending.request_id);
  assets.queue.update(request, { review: { state: "done", verdict: "caution", summary: "one looks like a weapon", concerns: [{ image: "Image 2", area: "Violence", detail: "gun shape", severity: "medium" }], images: [
    { index: 0, label: "dec-a.png", verdict: "clear", reason: "" },
    { index: 1, label: "dec-b.png", verdict: "caution", reason: "looks like a gun" },
    { index: 2, label: "dec-c.png", verdict: "clear", reason: "" },
  ] } });
  assert.equal((await post(`/api/assets/requests/${pending.request_id}/deny`, {})).status, 200);
  const denied = structured(await assets.handleTool("asset_request_status", { request_id: pending.request_id }));
  assert.equal(denied.state, "denied");
  assert.equal(denied.decided_by, "user");
  assert.deepEqual(denied.items.map((item) => [item.name, item.error, item.flagged]), [
    ["Dec A", "declined: not flagged itself; declined with the rest of the batch", false],
    ["Dec B", "declined: caution: looks like a gun", undefined],
    ["Dec C", "declined: not flagged itself; declined with the rest of the batch", false],
  ]);
  assert.equal(denied.screening.summary, "one looks like a weapon");
  assert.equal(denied.screening.concerns.length, 1);
  assert.match(denied.note, /Fix it yourself/);
  assert.match(denied.note, /2 with flagged: false were not objected to themselves; include them as they are/);

  // Icons on passes, products and badges get their image's reason the same
  // way; entries without an icon are declined with the rest.
  const icon = png("dec-icon.png", 80);
  const passes = assets.queue.create({ tool: "upload_game_passes", type: "Gamepasses", title: "x", editable: {}, files: [icon], fileHashes: [crypto.createHash("sha256").update(fs.readFileSync(icon)).digest("hex")], batchKind: "monetization", batch: [{ name: "VIP", fileIndex: 0 }, { name: "Speed", fileIndex: -1 }] }, async () => { throw new Error("must not run"); });
  assets.queue.update(passes, { review: { state: "done", verdict: "caution", summary: "s", concerns: [], images: [{ index: 0, label: "dec-icon.png", verdict: "caution", reason: "copyrighted logo" }] } });
  await post(`/api/assets/requests/${passes.id}/deny`, {});
  assert.deepEqual(structured(assets.describeOutcome(passes)).items.map((item) => item.error), ["declined: caution: copyrighted logo", "declined: not flagged itself; declined with the rest of the batch"]);

  // Kinds the screening never sees still name every item, so the agent knows
  // what was refused.
  for (const [tool, type, batchKind, batch] of [
    ["upload_audios", "Audios", "media", [{ index: 0, name: "Ping", asset: "C:/a/ping.wav" }, { index: 1, name: "Pong", asset: "C:/a/pong.wav" }]],
    ["upload_products", "Products", "monetization", [{ name: "Gold", fileIndex: -1 }]],
    ["upload_badges", "Badges", "badges", [{ name: "First Dig", fileIndex: -1 }]],
    ["update_badges", "Badge edits", "badge-edits", [{ name: "First Dig", asset: "4242", badgeId: "4242" }]],
    ["update_game_passes", "Gamepass edits", "monetization-edits", [{ name: "VIP", asset: "1", id: "1", fileIndex: -1 }]],
  ]) {
    const other = assets.queue.create({ tool, type, title: tool, editable: {}, files: [], batchKind, batch }, async () => { throw new Error("must not run"); });
    assert.equal((await post(`/api/assets/requests/${other.id}/deny`, {})).status, 200);
    const out = structured(await assets.handleTool("asset_request_status", { request_id: other.id, wait: false }));
    assert.equal(out.state, "denied", tool);
    assert.deepEqual(out.items.map((item) => [item.name, item.error]), batch.map((row) => [row.name, "declined: no reason given"]), tool);
    if (batch[0].asset) assert.equal(out.items[0].asset, batch[0].asset, tool);
  }
});

test("an agent cancels its own pending request over MCP: nothing is sent, waiters wake, History shows why", async () => {
  const client = new Client({ name: "assets-cancel-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${origin}/mcp`)));
  try {
    const { tools } = await client.listTools();
    const tool = tools.find((entry) => entry.name === "cancel_asset_request");
    assert.ok(tool, "cancel_asset_request is advertised");
    assert.deepEqual([...tool.inputSchema.required].sort(), ["intent", "reason", "request_id"], "it changes something, so it needs an intent");
    for (const name of ["upload_images", "upload_badges", "update_products"]) {
      assert.match(tools.find((entry) => entry.name === name).description, /cancel_asset_request/, `${name} says how to withdraw a request`);
    }
    assert.match(client.getInstructions(), /cancel it with cancel_asset_request instead of asking the user to decline it/);
    assert.match(client.getInstructions(), /never use another path or resend a request that is still pending/, "the no-resend rule stays");

    const pending = structured(await assets.handleTool("upload_images", { target_studio_id: "test:alpha", images: [{ file: png("tutorial-tap-hand.png", 12) }], model: MODEL }));
    assert.equal(pending.state, "pending");
    assert.match(pending.note, /cancel_asset_request/);
    const before = outbound.length;

    // A waiter already blocked on it, with a window far longer than the test.
    assets.config.approvalWaitMs = 30_000;
    let waiter;
    try {
      waiter = assets.handleTool("asset_request_status", { request_id: pending.request_id });
      await new Promise((resolve) => setTimeout(resolve, 30));

      const cancelled = await client.callTool({ name: "cancel_asset_request", arguments: { request_id: pending.request_id, reason: "User rejected the Tutorial Tap Hand image", model: MODEL, intent: "Withdraw the rejected tap-hand upload" } });
      assert.equal(cancelled.isError, false, JSON.stringify(structured(cancelled)));
      assert.equal(structured(cancelled).ok, true);
      assert.equal(structured(cancelled).state, "cancelled");

      const woken = await waiter;
      assert.equal(structured(woken).state, "cancelled", "the blocked waiter wakes with the cancellation");
    } finally {
      assets.config.approvalWaitMs = 400;
    }

    assert.equal(outbound.slice(before).some((entry) => entry.url.endsWith("/assets/v1/assets")), false, "nothing reaches Roblox");
    const status = await assets.handleTool("asset_request_status", { request_id: pending.request_id, wait: false });
    assert.equal(status.isError, true);
    assert.equal(structured(status).state, "cancelled");
    assert.equal(structured(status).decided_by, "agent");
    assert.equal(structured(status).cancel_reason, "User rejected the Tutorial Tap Hand image");
    assert.equal(structured(status).cancelled_by, `agent (${MODEL})`);
    assert.match(structured(status).note, /nothing was sent to Roblox/);

    const view = await getJson("/api/assets/state");
    assert.equal(view.pending.some((request) => request.id === pending.request_id), false, "off the approval queue");
    const shown = view.history.find((request) => request.id === pending.request_id);
    assert.equal(shown.state, "cancelled");
    assert.equal(shown.cancelReason, "User rejected the Tutorial Tap Hand image");
    assert.deepEqual(shown.cancelledBy, { by: "agent", model: MODEL });
    const call = gateway.history.list().find((entry) => entry.tool === "cancel_asset_request");
    assert.equal(call?.intent, "Withdraw the rejected tap-hand upload", "the cancel call and its intent are in the gateway's History");
    assert.equal(call.status, "ok");
    assert.equal(call.args.reason, "User rejected the Tutorial Tap Hand image");

    // The user can no longer approve or decline it, and a second cancel is refused.
    const approve = await post(`/api/assets/requests/${pending.request_id}/approve`, {});
    assert.equal(approve.status, 400);
    assert.match(approve.body.error, /already cancelled/);
    assert.equal((await post(`/api/assets/requests/${pending.request_id}/deny`, {})).status, 400);
    const again = await assets.handleTool("cancel_asset_request", { request_id: pending.request_id, reason: "again" });
    assert.equal(again.isError, true);
    assert.match(structured(again).error, /already cancelled/);
    assert.equal(outbound.slice(before).some((entry) => entry.url.endsWith("/assets/v1/assets")), false);
  } finally {
    await client.close();
  }
});

test("cancel_asset_request refuses anything that is not pending, and bad arguments", async () => {
  // Uploading: the runner is held open mid-upload.
  let release;
  const uploading = assets.queue.create({ tool: "upload_images", type: "Images", title: "Upload 1 image", editable: {}, files: [] }, () => new Promise((resolve) => { release = resolve; }));
  const running = assets.queue.approve(uploading.id);
  const refused = await assets.handleTool("cancel_asset_request", { request_id: uploading.id, reason: "changed my mind" });
  assert.equal(refused.isError, true);
  assert.equal(structured(refused).state, "running");
  assert.match(structured(refused).error, /already approved and uploading.*cannot be cancelled/);
  const mid = structured(await assets.handleTool("asset_request_status", { request_id: uploading.id, wait: false }));
  assert.match(mid.note, /APPROVED AND UPLOADING: it can no longer be cancelled/);
  release({ items: [{ ok: true, id: "1" }], uploaded: 1, failed: 0 });
  await running;
  assert.equal(uploading.state, "completed");
  assert.match(structured(await assets.handleTool("cancel_asset_request", { request_id: uploading.id, reason: "x" })).error, /already finished uploading/);

  // Declined and failed requests are already decided.
  const declined = assets.queue.create({ tool: "upload_badges", type: "Badges", title: "Create 1 badge", editable: {}, files: [] }, async () => ({}));
  assets.queue.deny(declined.id, "no");
  assert.match(structured(await assets.handleTool("cancel_asset_request", { request_id: declined.id, reason: "x" })).error, /already declined/);
  const failedOne = assets.queue.create({ tool: "update_products", type: "Product edits", title: "Edit product", editable: {}, files: [] }, async () => { throw new Error("HTTP 500"); });
  await assets.queue.approve(failedOne.id);
  assert.match(structured(await assets.handleTool("cancel_asset_request", { request_id: failedOne.id, reason: "x" })).error, /already ran and failed/);

  // Every approval-gated tool goes through the same queue, so any pending one cancels.
  for (const tool of ["upload_meshes", "upload_audios", "upload_game_passes", "upload_products", "update_badges", "update_game_passes"]) {
    const request = assets.queue.create({ tool, type: tool, title: tool, editable: {}, files: [] }, async () => { throw new Error("must not run"); });
    const done = await assets.handleTool("cancel_asset_request", { request_id: request.id, reason: `withdraw ${tool}` });
    assert.equal(done.isError, false, tool);
    assert.equal(request.state, "cancelled", tool);
  }

  assert.match(structured(await assets.handleTool("cancel_asset_request", { request_id: 999999, reason: "x" })).error, /No request 999999/);
  const pending = assets.queue.create({ tool: "upload_images", type: "Images", title: "Upload 1 image", editable: {}, files: [] }, async () => ({}));
  assert.match(structured(await assets.handleTool("cancel_asset_request", { request_id: pending.id })).error, /needs a reason/);
  assert.match(structured(await assets.handleTool("cancel_asset_request", { reason: "x" })).error, /needs request_id/);
  assert.equal(pending.state, "pending", "a refused call leaves it waiting");
  assets.queue.deny(pending.id, "test cleanup");
});

test("a screening verdict decides only what it is allowed to", async () => {
  const queueFor = (verdict, files = [], type = "Badge edits", tool = "update_badges") => {
    const sha256 = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    const request = assets.queue.create({ tool, type, title: `${type}: Auto`, editable: {}, banners: [], files, fileHashes: files.map(sha256) }, async () => ({ items: [{ ok: true, id: "1" }], uploaded: 1, failed: 0 }));
    assets.queue.update(request, { review: { state: "done", verdict, summary: `${verdict} summary`, concerns: [], mediaComplete: files.length > 0, sawImages: files.length } });
    return request;
  };
  // A clear verdict on a kind with no files is not coverage: it waits.
  const clear = queueFor("clear");
  await assets.applyScreeningPolicy(clear);
  assert.equal(clear.state, "pending");
  assets.queue.deny(clear.id, "test cleanup");

  // A clear verdict that saw every icon on a badge batch is coverage: the
  // artwork was screened, so it goes ahead without a human.
  const icons = queueFor("clear", [png("badge-icon-clear.png", 30, 8)], "Badges", "upload_badges");
  await assets.applyScreeningPolicy(icons);
  assert.equal(icons.state, "completed", "a screened icon batch is auto-approved");
  assert.equal(icons.decidedBy, "screening");
  assert.equal(structured(assets.describeOutcome(icons)).decided_by, "screening");

  // A violation on an icon is refused the same way.
  const badIcon = queueFor("violation", [png("badge-icon-bad.png", 200, 8)], "Gamepasses", "upload_game_passes");
  await assets.applyScreeningPolicy(badIcon);
  assert.equal(badIcon.state, "denied");
  assert.equal(badIcon.decidedBy, "screening");

  const violation = queueFor("violation");
  await assets.applyScreeningPolicy(violation);
  assert.equal(violation.state, "denied");
  assert.equal(violation.decidedBy, "screening");
  assert.equal(violation.denyReason, "violation summary");
  assert.equal(structured(assets.describeOutcome(violation)).decided_by, "screening");

  const caution = queueFor("caution");
  await assets.applyScreeningPolicy(caution);
  assert.equal(caution.state, "pending", "'caution' exists precisely because a human should decide");
  assets.queue.deny(caution.id, "test cleanup");

  const handled = queueFor("violation");
  assets.queue.deny(handled.id, "denied by hand first");
  await assets.applyScreeningPolicy(handled);
  assert.equal(handled.denyReason, "denied by hand first");
});

test("PNG edges are bled before the request is made, and the setting turns that off", async () => {
  // Left half visible teal, right half transparent black.
  const halves = (name) => {
    const data = Buffer.alloc(4 * 4 * 4);
    for (let index = 0; index < 16; index += 1) if (index % 4 < 2) data.set([0, 128, 128, 255], index * 4);
    const file = path.join(DATA_DIR, name);
    fs.writeFileSync(file, encode({ width: 4, height: 4, data }));
    return file;
  };
  assert.equal((await getJson("/api/assets/state")).config.bleedImages, true, "on by default");

  const file = halves("fringe.png");
  const original = fs.readFileSync(file);
  const pending = structured(await assets.handleTool("upload_images", { target_studio_id: "test:alpha", images: [{ file }], model: MODEL }));
  const request = assets.queue.get(pending.request_id);
  const snapshot = decode(fs.readFileSync(request.files[0]));
  for (let index = 0; index < 16; index += 1) {
    assert.deepEqual([...snapshot.data.subarray(index * 4, index * 4 + 4)], index % 4 < 2 ? [0, 128, 128, 255] : [0, 128, 128, 0]);
  }
  assert.equal(request.batch[0].fileName, "fringe.png");
  assert.ok(request.banners.some((banner) => /bled on 1 of 1 PNG/.test(banner.text)));
  assert.ok(fs.readFileSync(file).equals(original), "the caller's file is never modified");
  assert.deepEqual(fs.existsSync(path.join(DATA_DIR, "staging")) ? fs.readdirSync(path.join(DATA_DIR, "staging")) : [], [], "staged copies are gone once snapshotted");
  const approved = await post(`/api/assets/requests/${request.id}/approve`, {});
  assert.equal(approved.body.request.state, "completed");
  const upload = outbound.findLast((entry) => entry.url.endsWith("/assets/v1/assets"));
  assert.ok(upload.body.includes(fs.readFileSync(request.files[0])), "the bled bytes are what uploads");

  try {
    assert.equal((await post("/api/assets/config", { bleedImages: false })).body.config.bleedImages, false);
    const plainFile = halves("fringe-off.png");
    const plain = structured(await assets.handleTool("upload_images", { target_studio_id: "test:alpha", images: [{ file: plainFile }], model: MODEL }));
    const untouched = assets.queue.get(plain.request_id);
    assert.ok(fs.readFileSync(untouched.files[0]).equals(fs.readFileSync(plainFile)));
    assert.equal(untouched.banners.some((banner) => /bled/.test(banner.text)), false);
    assets.queue.deny(plain.request_id, "test cleanup");
  } finally {
    await post("/api/assets/config", { bleedImages: true });
  }
});

test("the automatic pass-throughs can be switched off, one layer at a time", async () => {
  const previous = (await getJson("/api/assets/state")).config.autoDecide;
  assert.equal(previous.approveWithoutImages, true, "on by default");
  try {
    // With only the broad rule off, an iconless gamepass still has nothing to
    // see or play, so the narrower rule passes it.
    await post("/api/assets/config", { autoDecide: { ...previous, approveWithoutImages: false } });
    const narrow = structured(await assets.handleTool("upload_game_passes", { target_studio_id: "test:alpha", game_passes: [{ name: "Narrow Pass", price: 25 }], model: MODEL }));
    assert.equal(narrow.state, "completed");
    assert.equal(narrow.decided_by, "nothing-to-review");

    // With both off, everything waits.
    await post("/api/assets/config", { autoDecide: { ...previous, approveWithoutImages: false, approveUnreviewable: false } });
    const pending = structured(await assets.handleTool("upload_game_passes", { target_studio_id: "test:alpha", game_passes: [{ name: "OffSwitch Pass", price: 25 }], model: MODEL }));
    assert.equal(pending.state, "pending", "with both rules off, it must wait");
    assets.queue.deny(pending.request_id, "test cleanup");
  } finally {
    await post("/api/assets/config", { autoDecide: previous });
  }
});

test("the screening model is a setting, and only a plain model name is accepted", async () => {
  const previous = (await getJson("/api/assets/state")).config.review;
  assert.equal(previous.model, "gpt-5.6-luna", "the default screening model");
  try {
    const saved = await post("/api/assets/config", { review: { model: "  gpt-test-model  " } });
    assert.equal(saved.body.config.review.model, "gpt-test-model", "trimmed and saved");
    assert.equal(saved.body.config.review.enabled, previous.enabled, "other review settings are left alone");

    // A model name reaches the codex command line, possibly through cmd.exe.
    for (const model of ["", "gpt & calc", "gpt\"x", "-m", "a".repeat(81)]) {
      const refused = await post("/api/assets/config", { review: { model }, requestTtlHours: 3 });
      assert.equal(refused.status, 400, `refuses ${JSON.stringify(model)}`);
    }
    const after = (await getJson("/api/assets/state")).config;
    assert.equal(after.review.model, "gpt-test-model", "a refused save changes nothing");
    assert.notEqual(after.requestTtlHours, 3, "not even the valid fields beside it");

    // Effort and the time limit are settings too, checked the same way.
    assert.equal(previous.effort, "max");
    assert.equal(previous.timeoutMs, 600000);
    const tuned = await post("/api/assets/config", { review: { effort: "high", timeoutMs: 300000 } });
    assert.equal(tuned.status, 200);
    assert.equal(tuned.body.config.review.effort, "high");
    assert.equal(tuned.body.config.review.timeoutMs, 300000);
    assert.ok(tuned.body.config.review.efforts.includes("xhigh"), "the UI is told which efforts exist");
    for (const review of [{ effort: "max; calc" }, { effort: "" }, { timeoutMs: 5000 }, { timeoutMs: 4 * 60 * 60 * 1000 }, { timeoutMs: "soon" }]) {
      assert.equal((await post("/api/assets/config", { review })).status, 400, `refuses ${JSON.stringify(review)}`);
    }
    assert.equal((await getJson("/api/assets/state")).config.review.effort, "high", "refusals change nothing");
  } finally {
    await post("/api/assets/config", { review: { model: previous.model, effort: previous.effort, timeoutMs: previous.timeoutMs } });
  }
});

// ------------------------------------------------------- the REST surface

test("the dashboard API serves asset state, previews from the snapshot, and never a secret", async () => {
  const state = await getJson("/api/assets/state");
  assert.ok(Array.isArray(state.pending));
  assert.ok(Array.isArray(state.history));
  assert.equal(state.activeAccount.label, "User Eleven");
  assert.equal(state.endpoint, `${origin}/mcp`);
  const serialised = JSON.stringify(state);
  assert.equal(serialised.includes("key-eleven"), false, "a key is not part of the account list");
  assert.equal(serialised.includes("cookie-eleven"), false, "a cookie is not part of the account list");
  // Only an explicit reveal, from the eye icon, returns a secret.
  const keyId = state.activeAccount.keys[0].id;
  assert.equal((await getJson(`/api/assets/accounts/${state.activeAccount.id}/keys/${keyId}/reveal`)).value, "key-eleven");
  assert.equal((await getJson(`/api/assets/accounts/${state.activeAccount.id}/cookie/reveal`)).value, "cookie-eleven");
  assert.equal((await fetch(`${origin}/api/assets/accounts/${state.activeAccount.id}/keys/nope/reveal`, { headers: DASHBOARD_HEADERS })).status, 404);

  const file = png("snapshot-original.png", 50, 2);
  const original = fs.readFileSync(file);
  const pending = structured(await assets.handleTool("upload_images", { target_studio_id: "test:alpha", images: [{ file, name: "Snapshot" }], model: MODEL }));
  const request = assets.queue.get(pending.request_id);
  assert.notEqual(request.files[0], file);
  fs.writeFileSync(file, "unreviewed replacement");
  const preview = await fetch(`${origin}/api/assets/requests/${request.id}/file`);
  assert.equal(preview.status, 200);
  assert.deepEqual(Buffer.from(await preview.arrayBuffer()), original);
  const approved = await post(`/api/assets/requests/${request.id}/approve`, {});
  assert.equal(approved.body.request.state, "completed");
  const upload = outbound.findLast((entry) => entry.url.endsWith("/assets/v1/assets"));
  assert.ok(upload.body.includes(original));
  assert.equal(upload.body.includes(Buffer.from("unreviewed replacement")), false);
});

test("the MCP endpoint lists the tools and refuses GET", async () => {
  const listing = await fetch(`${origin}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
  assert.equal(listing.status, 200);
  assert.match(await listing.text(), /upload_images/);
  assert.equal((await fetch(`${origin}/mcp`)).status, 405);
});

test("gateway_status and the status API report the place cache and pending approvals", async () => {
  const status = await getJson("/api/status");
  assert.equal(status.places["test:alpha"].place.creatorId, 11);
  assert.equal(status.places["test:gamma"].place, null);
  assert.match(status.places["test:gamma"].problem, /not published/);
  assert.equal(typeof status.assets.pending, "number");
  assert.equal(status.assets.account, "User Eleven");
});

test("the icon badge counts only requests waiting on the user, not ones still being screened", async () => {
  const before = assets.needsYouCount();
  const pendingBefore = assets.pendingCount();
  const make = (title) => {
    const file = png(`${title}.png`, 20);
    const sha256 = crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    return assets.queue.create({ tool: "upload_images", type: "Images", title, editable: {}, banners: [], files: [file], fileHashes: [sha256] }, async () => ({ items: [], uploaded: 0, failed: 0 }));
  };
  const screening = make("badge-screening");
  assets.queue.update(screening, { review: { state: "running" } });
  const waiting = make("badge-waiting");
  assert.equal(assets.pendingCount(), pendingBefore + 2, "both are pending");
  assert.equal(assets.needsYouCount(), before + 1, "only the one past the screening needs the user");
  const tray = await getJson("/api/tray");
  assert.equal(tray.assets.needsYou, assets.needsYouCount());
  assert.equal(tray.assets.pending, assets.pendingCount());
  assert.equal((await getJson("/api/status")).assets.needsYou, assets.needsYouCount());

  // A verdict that leaves it for a human puts it on the badge; a decided or
  // cancelled request leaves it.
  assets.queue.update(screening, { review: { state: "done", verdict: "caution", summary: "look", concerns: [] } });
  assert.equal(assets.needsYouCount(), before + 2);
  assets.queue.deny(screening.id, "test cleanup");
  assets.queue.deny(waiting.id, "test cleanup");
  assert.equal(assets.needsYouCount(), before);
});
