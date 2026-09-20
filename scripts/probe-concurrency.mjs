import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const origin = process.env.STUDIO_GATEWAY_ORIGIN || "http://127.0.0.1:4747";
const client = new Client({ name: "studio-gateway-concurrency-probe", version: "1.0.0" });
const textOf = (result) => (result.content || []).filter((item) => item.type === "text").map((item) => item.text).join("\n");

await client.connect(new StreamableHTTPClientTransport(new URL(`${origin}/mcp`)));
try {
  const listing = await client.callTool({ name: "list_roblox_studios", arguments: {} });
  const studios = JSON.parse(textOf(listing)).studios || [];
  const targets = [...new Map(studios.map((studio) => [studio.machine, studio.target_studio_id])).values()];
  const results = [];
  for (const target of targets) {
    const started = Date.now();
    const calls = await Promise.all(Array.from({ length: 3 }, () => client.callTool({
      name: "http_get",
      arguments: { target_studio_id: target, url: "https://create.roblox.com/docs/reference/engine/classes/Part.md", query: "__gateway_concurrency_probe__" },
    })));
    const elapsedMs = Date.now() - started;
    results.push({ target, calls: calls.length, elapsedMs, overlapped: elapsedMs < 4500 });
  }
  console.log(JSON.stringify(results, null, 2));
  if (results.some((result) => !result.overlapped)) process.exitCode = 1;
} finally {
  await client.close().catch(() => {});
}
