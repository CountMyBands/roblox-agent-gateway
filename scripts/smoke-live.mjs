import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const origin = process.env.STUDIO_GATEWAY_ORIGIN || "http://127.0.0.1:4747";
const client = new Client({ name: "studio-gateway-live-smoke", version: "1.0.0" });

try {
  await client.connect(new StreamableHTTPClientTransport(new URL(`${origin}/mcp`)));
  const catalog = await client.listTools();
  const studioTool = catalog.tools.find((tool) => tool.name === "get_studio_state");
  if (!studioTool) throw new Error("get_studio_state is not available");

  const studiosResponse = await fetch(`${origin}/api/studios`);
  if (!studiosResponse.ok) throw new Error(`Studio API returned HTTP ${studiosResponse.status}`);
  const studiosPayload = await studiosResponse.json();
  const studio = studiosPayload.studios.find((item) => item.machine === "win") || studiosPayload.studios[0];
  if (!studio) throw new Error("No open Studio is available for a routed smoke call");

  const missingTarget = await client.callTool({ name: studioTool.name, arguments: {} });
  const routed = await client.callTool({
    name: studioTool.name,
    arguments: { target_studio_id: studio.target_studio_id },
  });

  const summary = {
    toolCount: catalog.tools.length,
    checkedTool: studioTool.name,
    targetRequiredBySchema: studioTool.inputSchema.required?.includes("target_studio_id") === true,
    targetStudioId: studio.target_studio_id,
    missingTargetRejected: missingTarget.isError === true,
    routedCallSucceeded: routed.isError !== true,
  };
  console.log(JSON.stringify(summary, null, 2));
  if (!summary.targetRequiredBySchema || !summary.missingTargetRejected || !summary.routedCallSucceeded) process.exitCode = 1;
} finally {
  await client.close().catch(() => {});
}
