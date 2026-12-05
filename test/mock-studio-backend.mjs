import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema, PingRequestSchema } from "@modelcontextprotocol/sdk/types.js";

// Mirrors a current Roblox Studio MCP proxy: every Studio-bound tool takes
// studio_id per call and nothing is remembered between calls.
const stash = new Map(); // inline-mode staging, like the ServerStorage folder in Studio
// Each Studio's mode; every window starts settled in Edit.
const states = new Map();
const stateOf = (studioId) => states.get(studioId) || { mode: "Edit", available: ["Edit"] };
// video_capture recordings in progress, by Studio. Like Studio's, a recording
// still running when play stops is lost.
const captures = new Map();

// Three open places: a published user-owned one, a published group-owned one,
// and one that was never published (PlaceId 0, no creator) which the gateway
// must refuse to upload for.
const PLACES = {
  alpha: { placeId: 1000, universeId: 2000, creatorId: 11, creatorType: "User", name: "Alpha Place" },
  beta: { placeId: 1001, universeId: 2001, creatorId: 2000000002, creatorType: "Group", name: "Beta Place" },
  gamma: { placeId: 0, universeId: 0, creatorId: 0, creatorType: "User", name: "Gamma (unpublished)" },
};

// Extra windows for health tests, from MOCK_EXTRA_STUDIOS (a JSON list of
// { id, name?, place?, stuck?, delayMs? }). A stuck Studio is listed (the MCP
// server itself answers that) but never answers a call aimed at it; a delayed
// one answers every call after delayMs. MOCK_ONLY_EXTRA=1 lists only these.
const EXTRA = JSON.parse(process.env.MOCK_EXTRA_STUDIOS || "[]");
const responsiveness = new Map(EXTRA.map((s) => [s.id, { stuck: s.stuck === true, delayMs: Number(s.delayMs) || 0 }]));
for (const s of EXTRA) if (s.place) PLACES[s.id] = s.place;
// Windows closed with mock_close_studio: no longer listed, and calls aimed at
// them fail the way a closed Studio's would.
const closed = new Set();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function behaveLikeStudio(studioId) {
  const how = responsiveness.get(studioId);
  if (!how) return;
  while (responsiveness.get(studioId).stuck) await sleep(25);
  if (responsiveness.get(studioId).delayMs) await sleep(responsiveness.get(studioId).delayMs);
}

const textResult = (value, isError = false) => ({
  content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }],
  isError,
});

const server = new Server(
  { name: "mock-studio-backend", version: "1.0.0" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "list_roblox_studios",
      description: "List mock Studios.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
    },
    {
      name: "execute_luau",
      description: "Mock Studio Luau runner (understands the gateway's scripts).",
      inputSchema: {
        type: "object",
        properties: {
          code: { type: "string" },
          datamodel_type: { type: "string" },
          studio_id: { type: "string" },
        },
        required: ["code", "datamodel_type"],
        additionalProperties: false,
      },
    },
    {
      name: "get_studio_state",
      description: "Report a mock Studio's mode and datamodels, worded like Roblox's.",
      inputSchema: { type: "object", properties: { studio_id: { type: "string" } }, additionalProperties: false },
    },
    {
      name: "start_stop_play",
      description: "Start or stop a mock playtest; the mode settles immediately.",
      inputSchema: {
        type: "object",
        properties: { is_start: { type: "boolean" }, studio_id: { type: "string" } },
        required: ["is_start"],
        additionalProperties: false,
      },
    },
    {
      name: "video_capture",
      description: "Start or stop recording a video of the game during a playtest.",
      inputSchema: {
        type: "object",
        properties: { is_start: { type: "boolean" }, datamodel_type: { type: "string", enum: ["Client"] }, studio_id: { type: "string" } },
        required: ["is_start", "datamodel_type"],
        additionalProperties: false,
      },
    },
    {
      name: "mock_set_state",
      description: "Test hook: put a mock Studio in a mode with the given datamodels.",
      inputSchema: {
        type: "object",
        properties: {
          mode: { type: "string" },
          available: { type: "array", items: { type: "string" } },
          studio_id: { type: "string" },
        },
        additionalProperties: false,
      },
    },
    {
      name: "mock_set_responsiveness",
      description: "Test hook: make another mock Studio stuck, slow, or responsive again.",
      inputSchema: {
        type: "object",
        properties: {
          studio: { type: "string" },
          stuck: { type: "boolean" },
          delay_ms: { type: "number" },
          studio_id: { type: "string" },
        },
        additionalProperties: false,
      },
    },
    {
      name: "mock_close_studio",
      description: "Test hook: close another mock Studio window.",
      inputSchema: {
        type: "object",
        properties: { studio: { type: "string" }, studio_id: { type: "string" } },
        additionalProperties: false,
      },
    },
    {
      name: "echo_active",
      description: "Wait, then report the backend's active Studio.",
      inputSchema: {
        type: "object",
        properties: {
          marker: { type: "string" },
          delay_ms: { type: "number" },
          studio_id: { type: "string" },
        },
        additionalProperties: false,
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  const args = params.arguments || {};
  // The gateway keeps an agent's intent for its History page; a real Studio
  // proxy never sees it (and a strict one would refuse it).
  if ("intent" in args) return textResult(`unexpected argument 'intent' on ${params.name}`, true);
  if (params.name === "list_roblox_studios") {
    const extra = EXTRA.map((s) => ({ id: s.id, ...(s.name !== undefined ? { name: s.name } : {}) }));
    const studios = process.env.MOCK_ONLY_EXTRA === "1" ? extra : [
      { id: "alpha", name: "Alpha" },
      { id: "beta", name: "Beta" },
      { id: "gamma", name: "Gamma" },
      ...extra,
    ];
    return textResult({ studios: studios.filter((s) => !closed.has(s.id)) });
  }
  if (params.name === "mock_close_studio") {
    closed.add(args.studio);
    return textResult({ ok: true, closed: args.studio });
  }
  if (closed.has(args.studio_id)) return textResult(`Studio ${args.studio_id} not found`, true);
  if (params.name === "mock_set_responsiveness") {
    const current = responsiveness.get(args.studio) || { stuck: false, delayMs: 0 };
    responsiveness.set(args.studio, { stuck: args.stuck ?? current.stuck, delayMs: args.delay_ms ?? current.delayMs });
    return textResult({ ok: true, studio: args.studio, ...responsiveness.get(args.studio) });
  }
  await behaveLikeStudio(args.studio_id);
  if (params.name === "get_studio_state") {
    const state = stateOf(args.studio_id);
    return textResult(`- Current Studio Mode: ${state.mode}\n- Available DataModels: ${state.available.join(", ")}\n- Focused DataModel in the viewport: ${state.available[0] || "None"}`);
  }
  if (params.name === "start_stop_play") {
    const current = stateOf(args.studio_id).mode;
    if (args.is_start === true && current === "Play") return textResult("Studio is already in play mode", true);
    if (args.is_start === false && current !== "Play") return textResult("Studio is not in play mode", true);
    states.set(args.studio_id, args.is_start ? { mode: "Play", available: ["Client", "Server"] } : { mode: "Edit", available: ["Edit"] });
    if (!args.is_start) captures.delete(args.studio_id);
    return textResult(args.is_start ? "Started play" : "Stopped play");
  }
  // Writes where Studio does: %LOCALAPPDATA%/Roblox/tmp-capture-storage/mcp/<uuid>.
  if (params.name === "video_capture") {
    if (stateOf(args.studio_id).mode !== "Play") return textResult("video_capture needs a running playtest", true);
    if (args.is_start) {
      if (captures.has(args.studio_id)) return textResult("Already recording", true);
      captures.set(args.studio_id, randomUUID());
      return textResult("Success");
    }
    const id = captures.get(args.studio_id);
    if (!id) return textResult("No recording in progress", true);
    captures.delete(args.studio_id);
    const dir = path.join(process.env.LOCALAPPDATA || "", "Roblox", "tmp-capture-storage", "mcp", id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "wob-1.mp4"), `mock video of ${args.studio_id}`);
    fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ recording_id: id, status: "completed" }));
    fs.writeFileSync(path.join(dir, "pts.json"), "[]");
    return textResult({ status: "completed", warnings: [], recording_id: "wob-1", artifacts: { manifest: path.join(dir, "manifest.json"), frame_times: path.join(dir, "pts.json"), video: path.join(dir, "wob-1.mp4") } });
  }
  if (params.name === "mock_set_state") {
    states.set(args.studio_id, { mode: String(args.mode), available: Array.isArray(args.available) ? args.available : [] });
    return textResult({ ok: true });
  }
  if (params.name === "execute_luau") {
    // A datamodel the Studio's current mode does not have is refused the way
    // Studio words it.
    const state = stateOf(args.studio_id);
    if (!state.available.includes(String(args.datamodel_type))) return textResult(`${args.datamodel_type} datamodel is not available in ${state.mode} mode`, true);
    // Behave like Studio would for the gateway's Luau: read the constants the
    // gateway filled in, then either talk to the relay over HTTP (network
    // mode) or stage base64 chunks like the inline mode does.
    const code = String(args.code || "");
    const constant = (name) => { const m = code.match(new RegExp(`^local ${name} = (.*)$`, "m")); return m ? JSON.parse(m[1].replace(/^\{(.*)\}$/, "[$1]")) : undefined; };
    const baseUrl = constant("BASE_URL");
    const headers = { "x-transfer-token": constant("TOKEN") };
    const text = (value) => textResult(typeof value === "string" ? value : JSON.stringify(value));
    const noNetwork = process.env.MOCK_NO_NETWORK === "1";
    const fakeSerialize = (paths) => Buffer.concat([Buffer.from(`RBXM-PAYLOAD:${paths.join("|")}:`, "latin1"), Buffer.from(Array.from({ length: Number(process.env.MOCK_PAYLOAD_BYTES) || 128 }, (_, i) => (i * 13 + 7) & 0xff))]);
    const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
    const shortNames = (paths) => paths.map((p) => p.split(".").pop());
    // What "deserializing" the bytes yields: the fake payload's paths, or for a
    // real model file (insert_instance), its top-level items as "Name (Class)".
    const namesOf = (bytes) => {
      const raw = bytes.toString("latin1");
      if (raw.startsWith("RBXM-PAYLOAD:")) return raw.split(":")[1].split("|");
      if (raw.startsWith("<roblox!")) return [`BinaryModel (${bytes.length} bytes)`];
      const first = /<Item class="([^"]+)"[^>]*>[\s\S]*?<string name="Name">([^<]*)<\/string>/.exec(raw);
      return first ? [`${first[2]} (${first[1]})`] : [];
    };

    if (code.startsWith("--[[gateway:place-info]]")) {
      if (String(args.datamodel_type) !== "Edit") return textResult("mock: datamodel is not available", true);
      const place = PLACES[args.studio_id];
      if (!place) return textResult(`mock: unknown studio ${args.studio_id}`, true);
      if (process.env.MOCK_PLACE_GARBAGE === "1") return text("not json at all");
      return text(place);
    }
    // The real scripts refuse a path that resolves to the wrong class before
    // serializing anything; the mock mirrors that with a name convention.
    const classProblem = (paths) => {
      const required = constant("REQUIRE_CLASS");
      for (const p of paths) {
        if (p.includes("Missing")) return `TRANSFER_ERROR: 'game' has no child 'Missing' (while resolving ${p})`;
        if (required && p.endsWith("AnimSaves")) return `TRANSFER_ERROR: '${p}' is a Folder, not a ${required}. It contains 2 ${required}(s): ${p}.Walk, ${p}.Run - pass those paths instead.`;
      }
      return null;
    };
    if (code.includes("/transfer/ping")) {
      if (noNetwork) return text({ place: "MockPlace", placeId: 1, httpEnabled: false, networkCapability: false, networkError: "The current thread cannot read 'HttpEnabled' (lacking capability Network)", canToggleHttp: false, serializationService: true, gatewayUrl: baseUrl, gatewayReachable: false, gatewayError: "no network", httpUsable: false, mode: "inline", ok: true });
      // MOCK_HTTP_DENIED: Studios whose place has not allowed the relay's
      // domain, refused the way Studio words it. "beta" denies every address,
      // "beta@127.0.0.1" only that host.
      const denied = String(process.env.MOCK_HTTP_DENIED || "").split(",").filter(Boolean).some((entry) => {
        const [id, host] = entry.split("@");
        return id === String(args.studio_id) && (!host || host === new URL(baseUrl).hostname);
      });
      if (denied) {
        return text({ place: "MockPlace", placeId: PLACES[args.studio_id]?.placeId ?? 1, httpEnabled: true, networkCapability: true, canToggleHttp: true, serializationService: true, gatewayUrl: baseUrl, gatewayReachable: false, gatewayError: `HttpService request denied: domain ${new URL(baseUrl).host} is not in the Assistant HTTP allowlist`, httpUsable: false, mode: "inline", ok: true });
      }
      const response = await fetch(`${baseUrl}/transfer/ping`, { headers }).catch((e) => ({ ok: false, status: 0, text: async () => e.message }));
      return text({ place: "MockPlace", placeId: 1, httpEnabled: false, networkCapability: true, canToggleHttp: true, serializationService: true, gatewayUrl: baseUrl, gatewayReachable: response.ok, gatewayStatus: response.status, httpUsable: response.ok, mode: response.ok ? "http" : "inline", ok: true });
    }
    if (code.startsWith("--[[gateway:inline-copy-begin]]")) {
      const paths = constant("PATHS");
      const problem = classProblem(paths);
      if (problem) return text(problem);
      const bytes = fakeSerialize(paths);
      const encoded = bytes.toString("base64");
      const chunk = constant("CHUNK");
      const pieces = [];
      for (let i = 0; i < encoded.length; i += chunk) pieces.push(encoded.slice(i, i + chunk));
      stash.set(constant("KEY"), pieces);
      return text({ status: "staged", key: constant("KEY"), bytes: bytes.length, encodedLength: encoded.length, chunks: pieces.length, count: paths.length, instances: paths, shortNames: shortNames(paths), sha256: digest(bytes) });
    }
    if (code.startsWith("--[[gateway:inline-copy-chunk]]")) {
      const pieces = stash.get(constant("KEY"));
      if (!pieces) return text(`TRANSFER_ERROR: staged chunks for key '${constant("KEY")}' are gone from ServerStorage.`);
      const index = constant("INDEX");
      if (constant("LAST")) stash.delete(constant("KEY"));
      return text({ index, chunk: pieces[index - 1] });
    }
    if (code.startsWith("--[[gateway:inline-paste-chunk]]")) {
      const key = constant("KEY");
      const index = constant("INDEX");
      if (index === 1) stash.set(key, []);
      stash.get(key)[index - 1] = constant("DATA");
      return text({ index, stored: constant("DATA").length });
    }
    if (code.startsWith("--[[gateway:inline-paste-end]]")) {
      const key = constant("KEY");
      const pieces = stash.get(key) || [];
      stash.delete(key);
      if (constant("PARENT_PATH").includes("Missing")) return text(`TRANSFER_ERROR: destination parent 'game' has no child 'Missing'`);
      if (pieces.length !== constant("CHUNKS")) return text(`TRANSFER_ERROR: chunk count mismatch`);
      const bytes = Buffer.from(pieces.join(""), "base64");
      if (bytes.length !== constant("EXPECTED_BYTES")) return text(`TRANSFER_ERROR: decoded ${bytes.length} bytes but expected ${constant("EXPECTED_BYTES")}`);
      const names = namesOf(bytes);
      return text({ status: "pasted", key, bytes: bytes.length, count: names.length, parent: constant("PARENT_PATH").replace(/^game\./, ""), instances: names, sha256: digest(bytes) });
    }
    if (code.startsWith("--[[gateway:upload-animation]]")) {
      // Mirror the real script's resolution rules: paths containing "Missing"
      // do not resolve, "AnimSaves" alone is a Folder holding two sequences,
      // "Rejected" fails moderation, everything else uploads.
      const paths = constant("PATHS");
      const description = constant("DESCRIPTION");
      const groupRaw = code.match(/^local GROUP_ID = (.*)$/m)?.[1];
      const groupId = groupRaw === "nil" ? null : Number(groupRaw);
      for (const p of paths) {
        if (p.includes("Missing")) return text(`UPLOAD_ERROR: 'game' has no child 'Missing' (while resolving ${p})`);
        if (p.endsWith("AnimSaves")) return text(`UPLOAD_ERROR: '${p}' is a Folder, not a KeyframeSequence. It contains 2 KeyframeSequence(s): ${p}.Walk, ${p}.Run - pass those paths instead.`);
      }
      const items = paths.map((p, i) => {
        const name = p.split(".").pop();
        if (name.includes("Rejected")) return { asset: p, name, ok: false, error: "Enum.CreateAssetResult.ContentModerated: name rejected" };
        const id = 9000000 + i + (groupId ? 500 : 0);
        return { asset: p, name, ok: true, id, reference: `rbxassetid://${id}`, description };
      });
      const uploaded = items.filter((r) => r.ok).length;
      return text({ place: "MockPlace", placeId: 1, creatorType: groupId ? "Group" : "User", creatorId: groupId, total: items.length, uploaded, failed: items.length - uploaded, items });
    }
    if (code.startsWith("--[[gateway:insert-asset]]")) {
      // Paths containing "Missing" do not resolve; a name containing
      // "Unloadable" fails the way a Studio that left Edit mode would.
      const assetRaw = code.match(/^local ASSET_ID = (.*)$/m)?.[1];
      const parent = constant("PARENT_PATH").replace(/^game\./, "");
      if (parent.includes("Missing")) return text(`INSERT_ERROR: 'game' has no child 'Missing' (while resolving ${constant("PARENT_PATH")})`);
      if (assetRaw === "nil") return text({ parent });
      const name = constant("NAME");
      if (name.includes("Unloadable")) return textResult("mock: Edit datamodel is not available", true);
      return text({ parent, path: `${parent}.${name}`, className: "Model", meshParts: 2, assetId: Number(assetRaw) });
    }
    if (code.includes("SerializeInstancesAsync(instances)")) {
      const paths = constant("PATHS");
      const problem = classProblem(paths);
      if (problem) return text(problem);
      const body = fakeSerialize(paths);
      const response = await fetch(`${baseUrl}/transfer?name=${encodeURIComponent(constant("LABEL"))}&source=MockPlace`, { method: "POST", headers: { ...headers, "content-type": "application/octet-stream" }, body });
      const meta = await response.json();
      return text({ status: "uploaded", key: meta.key, bytes: body.length, count: paths.length, instances: paths, shortNames: shortNames(paths), expiresAt: meta.expiresAt, sha256: digest(body) });
    }
    if (code.includes("DeserializeInstancesAsync(bytes)")) {
      const key = constant("KEY");
      const keep = /^local KEEP = true$/m.test(code);
      if (constant("PARENT_PATH").includes("Missing")) return text(`TRANSFER_ERROR: destination parent 'game' has no child 'Missing'`);
      const response = await fetch(`${baseUrl}/transfer/${key}`, { headers });
      if (response.status === 404) return text(`TRANSFER_ERROR: key '${key}' is not on the gateway`);
      const bytes = Buffer.from(await response.arrayBuffer());
      const names = namesOf(bytes);
      let deleted = false;
      if (!keep) deleted = (await fetch(`${baseUrl}/transfer/${key}`, { method: "DELETE", headers })).ok;
      return text({ status: "downloaded", key, bytes: bytes.length, count: names.length, parent: constant("PARENT_PATH").replace(/^game\./, ""), instances: names, deletedFromGateway: deleted, kept: keep, sha256: digest(bytes) });
    }
    return textResult("mock execute_luau: unrecognized script", true);
  }
  if (params.name === "echo_active") {
    await new Promise((resolve) => setTimeout(resolve, Number(args.delay_ms) || 0));
    return textResult({ activeStudio: args.studio_id, marker: args.marker, receivedTargetArgument: "target_studio_id" in args });
  }
  return textResult(`unknown tool: ${params.name}`, true);
});

// MOCK_HANG_PING=1: the MCP server process itself stops answering pings, as
// a wedged backend would.
if (process.env.MOCK_HANG_PING === "1") server.setRequestHandler(PingRequestSchema, () => new Promise(() => {}));

await server.connect(new StdioServerTransport());
