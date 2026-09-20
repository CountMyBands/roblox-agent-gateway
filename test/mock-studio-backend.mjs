import { createHash } from "node:crypto";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

let activeStudio = null;
const stash = new Map(); // inline-mode staging, like the ServerStorage folder in Studio
const stateless = process.env.MOCK_STATELESS === "1";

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
    ...(!stateless ? [{
      name: "set_active_studio",
      description: "Pin a mock Studio.",
      inputSchema: {
        type: "object",
        properties: { studio_id: { type: "string" } },
        required: ["studio_id"],
        additionalProperties: false,
      },
    }] : []),
    {
      name: "execute_luau",
      description: "Mock Studio Luau runner (understands the gateway's transfer scripts).",
      inputSchema: {
        type: "object",
        properties: {
          code: { type: "string" },
          datamodel_type: { type: "string" },
          ...(stateless ? { studio_id: { type: "string" } } : {}),
        },
        required: ["code", "datamodel_type"],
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
          ...(stateless ? { studio_id: { type: "string" } } : {}),
        },
        additionalProperties: false,
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  const args = params.arguments || {};
  if (params.name === "list_roblox_studios") {
    return textResult({
      studios: [
        { id: "alpha", name: "Alpha", active: activeStudio === "alpha" },
        { id: "beta", name: "Beta", active: activeStudio === "beta" },
      ],
    });
  }
  if (params.name === "set_active_studio") {
    if (!new Set(["alpha", "beta"]).has(args.studio_id)) return textResult("unknown Studio", true);
    activeStudio = args.studio_id;
    return textResult(`active=${activeStudio}`);
  }
  if (params.name === "execute_luau") {
    // Behave like Studio would for the gateway's transfer Luau: read the
    // constants the gateway filled in, then either talk to the relay over
    // HTTP (network mode) or stage base64 chunks like the inline mode does.
    const code = String(args.code || "");
    const constant = (name) => { const m = code.match(new RegExp(`^local ${name} = (.*)$`, "m")); return m ? JSON.parse(m[1].replace(/^\{(.*)\}$/, "[$1]")) : undefined; };
    const baseUrl = constant("BASE_URL");
    const headers = { "x-transfer-token": constant("TOKEN") };
    const text = (value) => textResult(typeof value === "string" ? value : JSON.stringify(value));
    const noNetwork = process.env.MOCK_NO_NETWORK === "1";
    const fakeSerialize = (paths) => Buffer.concat([Buffer.from(`RBXM-PAYLOAD:${paths.join("|")}:`, "latin1"), Buffer.from(Array.from({ length: Number(process.env.MOCK_PAYLOAD_BYTES) || 128 }, (_, i) => (i * 13 + 7) & 0xff))]);
    const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
    if (code.includes("/transfer/ping")) {
      if (noNetwork) return text({ place: "MockPlace", placeId: 1, httpEnabled: false, networkCapability: false, networkError: "The current thread cannot read 'HttpEnabled' (lacking capability Network)", canToggleHttp: false, serializationService: true, gatewayUrl: baseUrl, gatewayReachable: false, gatewayError: "no network", httpUsable: false, mode: "inline", ok: true });
      const response = await fetch(`${baseUrl}/transfer/ping`, { headers }).catch((e) => ({ ok: false, status: 0, text: async () => e.message }));
      return text({ place: "MockPlace", placeId: 1, httpEnabled: false, networkCapability: true, canToggleHttp: true, serializationService: true, gatewayUrl: baseUrl, gatewayReachable: response.ok, gatewayStatus: response.status, httpUsable: response.ok, mode: response.ok ? "http" : "inline", ok: true });
    }
    if (code.startsWith("--[[gateway:inline-copy-begin]]")) {
      const paths = constant("PATHS");
      const bytes = fakeSerialize(paths);
      const encoded = bytes.toString("base64");
      const chunk = constant("CHUNK");
      const pieces = [];
      for (let i = 0; i < encoded.length; i += chunk) pieces.push(encoded.slice(i, i + chunk));
      stash.set(constant("KEY"), pieces);
      return text({ status: "staged", key: constant("KEY"), bytes: bytes.length, encodedLength: encoded.length, chunks: pieces.length, count: paths.length, instances: paths, sha256: digest(bytes) });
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
      if (pieces.length !== constant("CHUNKS")) return text(`TRANSFER_ERROR: chunk count mismatch`);
      const bytes = Buffer.from(pieces.join(""), "base64");
      if (bytes.length !== constant("EXPECTED_BYTES")) return text(`TRANSFER_ERROR: decoded ${bytes.length} bytes but expected ${constant("EXPECTED_BYTES")}`);
      const names = bytes.toString("latin1").split(":")[1].split("|");
      return text({ status: "pasted", key, bytes: bytes.length, count: names.length, parent: constant("PARENT_PATH").replace(/^game\./, ""), instances: names, sha256: digest(bytes) });
    }
    if (code.includes("SerializeInstancesAsync(instances)")) {
      const paths = constant("PATHS");
      const body = fakeSerialize(paths);
      const response = await fetch(`${baseUrl}/transfer?name=${encodeURIComponent(constant("LABEL"))}&source=MockPlace`, { method: "POST", headers: { ...headers, "content-type": "application/octet-stream" }, body });
      const meta = await response.json();
      return text({ status: "uploaded", key: meta.key, bytes: body.length, count: paths.length, instances: paths, expiresAt: meta.expiresAt, sha256: digest(body) });
    }
    if (code.includes("DeserializeInstancesAsync(bytes)")) {
      const key = constant("KEY");
      const keep = /^local KEEP = true$/m.test(code);
      const response = await fetch(`${baseUrl}/transfer/${key}`, { headers });
      if (response.status === 404) return text(`TRANSFER_ERROR: key '${key}' is not on the gateway`);
      const bytes = Buffer.from(await response.arrayBuffer());
      const names = bytes.toString("latin1").split(":")[1].split("|");
      let deleted = false;
      if (!keep) deleted = (await fetch(`${baseUrl}/transfer/${key}`, { method: "DELETE", headers })).ok;
      return text({ status: "downloaded", key, bytes: bytes.length, count: names.length, parent: constant("PARENT_PATH").replace(/^game\./, ""), instances: names, deletedFromGateway: deleted, kept: keep, sha256: digest(bytes) });
    }
    if (code.startsWith("--[[gateway:upload-animation]]")) {
      // Mirror the real script's resolution rules: paths containing "Missing"
      // do not resolve, "AnimSaves" alone is a Folder holding two sequences,
      // "Rejected" fails moderation, everything else uploads.
      const paths = constant("PATHS");
      const name = constant("NAME");
      const description = constant("DESCRIPTION");
      const groupRaw = code.match(/^local GROUP_ID = (.*)$/m)?.[1];
      const groupId = groupRaw === "nil" ? null : Number(groupRaw);
      for (const p of paths) {
        if (p.includes("Missing")) return text(`UPLOAD_ERROR: 'game' has no child 'Missing' (while resolving ${p})`);
        if (p.endsWith("AnimSaves")) return text(`UPLOAD_ERROR: '${p}' is a Folder, not a KeyframeSequence. It contains 2 KeyframeSequence(s): ${p}.Walk, ${p}.Run - pass those paths instead.`);
      }
      if (name && paths.length > 1) return text("UPLOAD_ERROR: 'name' can only be used when uploading a single KeyframeSequence");
      const results = paths.map((p, i) => {
        const sequence = p.split(".").pop();
        const assetName = name || sequence;
        if (sequence.includes("Rejected")) return { path: p, sequence, name: assetName, ok: false, result: "Enum.CreateAssetResult.ContentModerated", error: "Enum.CreateAssetResult.ContentModerated: name rejected" };
        const assetId = 9000000 + i + (groupId ? 500 : 0);
        return { path: p, sequence, name: assetName, ok: true, assetId, assetUrl: `rbxassetid://${assetId}`, description };
      });
      const uploaded = results.filter((r) => r.ok).length;
      return text({ place: "MockPlace", placeId: 1, creatorType: groupId ? "Group" : "User", creatorId: groupId, total: results.length, uploaded, failed: results.length - uploaded, results });
    }
    return textResult("mock execute_luau: unrecognized script", true);
  }
  if (params.name === "echo_active") {
    await new Promise((resolve) => setTimeout(resolve, Number(args.delay_ms) || 0));
    return textResult({ activeStudio: stateless ? args.studio_id : activeStudio, marker: args.marker, receivedTargetArgument: "target_studio_id" in args });
  }
  return textResult(`unknown tool: ${params.name}`, true);
});

await server.connect(new StdioServerTransport());
