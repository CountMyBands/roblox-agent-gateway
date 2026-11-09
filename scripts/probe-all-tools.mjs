import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const origin = process.env.STUDIO_GATEWAY_ORIGIN || "http://127.0.0.1:4747";
const perCallTimeout = Number(process.env.STUDIO_GATEWAY_PROBE_TIMEOUT_MS || 20_000);
const client = new Client({ name: "studio-gateway-all-tools-probe", version: "1.0.0" });

// Asset tools are given empty batches: they are refused by validation before
// anything is queued, which is exactly the non-destructive probe we want.
const safeArgs = {
  upload_image: { imagePaths: [] },
  upload_images: { images: [], model: "probe" },
  upload_audios: { audios: [], model: "probe" },
  upload_videos: { videos: [], model: "probe" },
  upload_models: { models: [], model: "probe" },
  upload_animations: { instance_paths: [] },
  upload_game_passes: { game_passes: [], model: "probe" },
  upload_products: { products: [], model: "probe" },
  upload_badges: { badges: [], model: "probe" },
  update_game_passes: { game_passes: [], model: "probe" },
  update_products: { products: [], model: "probe" },
  update_badges: { badges: [], model: "probe" },
  asset_request_status: { request_id: 0, wait: false },
  // Request 0 never exists, so this is refused without touching the queue.
  cancel_asset_request: { request_id: 0, reason: "probe" },
  copy_instance: { check_only: true },
  paste_instance: { check_only: true },
  search_game_tree: { datamodel_type: "Client", path: "Workspace", max_depth: 1, head_limit: 5 },
  script_search: { keywords: "__studio_gateway_probe_no_match__" },
  skill: { skill_name: "__studio_gateway_probe_invalid__" },
  subagent: {},
  multi_edit: {},
  start_stop_play: {},
  // Releasing a ticket that never existed answers without joining the queue.
  wait_for_playtest: { ticket: "pt_studio_gateway_probe", release: true },
  // A machine that does not exist is refused before anything could launch.
  open_place: { machine: "__studio_gateway_probe_missing__", place_id: 1 },
  // The probe passes a real target: only ever report, never close it.
  // Refused unless the Studio is playtesting; then a one-second recording.
  start_video_recording: { max_seconds: 1, label: "studio-gateway probe" },
  stop_video_recording: { recording_id: "rec_000000000000" },
  get_console_output: {},
  user_mouse_input: { actions: [], datamodel_type: "Client" },
  store_image: { filePath: "C:\\__studio_gateway_probe_missing__.png" },
  http_get: { url: "https://create.roblox.com/docs/reference/engine/classes/Part.md", query: "Anchored", context_lines: 1 },
  character_navigation: { datamodel_type: "Client" },
  script_read: { target_file: "game.__StudioGatewayProbeMissing" },
  get_studio_state: {},
  screen_capture: {},
  script_grep: { query: "__studio_gateway_probe_no_match__" },
  generate_procedural_model: {},
  run_as_job: {},
  insert_asset: { assetId: "0" },
  generate_material: {},
  execute_luau: { code: "return 'studio-gateway-probe-ok'", datamodel_type: "Client" },
  search_asset: { query: "__studio_gateway_probe_no_match__" },
  generate_mesh: {},
  inspect_instance: { path: "Workspace.__StudioGatewayProbeMissing" },
  user_keyboard_input: { actions: [], datamodel_type: "Client" },
};

function textOf(result) {
  return (result?.content || []).filter((item) => item.type === "text").map((item) => item.text).join("\n");
}

async function timedCall(name, args) {
  const started = Date.now();
  try {
    const result = await client.callTool(
      { name, arguments: args },
      undefined,
      { timeout: perCallTimeout, maxTotalTimeout: perCallTimeout },
    );
    return { tool: name, durationMs: Date.now() - started, responsive: true, isError: result.isError === true, detail: textOf(result).slice(0, 240) };
  } catch (error) {
    return { tool: name, durationMs: Date.now() - started, responsive: false, isError: true, detail: error?.message || String(error) };
  }
}

await client.connect(new StreamableHTTPClientTransport(new URL(`${origin}/mcp`)));
try {
  const catalog = await client.listTools();
  const listed = await timedCall("list_roblox_studios", {});
  let studios = [];
  try { studios = JSON.parse(listed.detail).studios || []; } catch {}
  // text was truncated for the report; fetch the complete list once for targets.
  const completeListing = await client.callTool({ name: "list_roblox_studios", arguments: {} });
  studios = JSON.parse(textOf(completeListing)).studios || [];
  const targets = [...new Map(studios.map((studio) => [studio.machine, studio.target_studio_id])).values()];

  const meta = [
    await timedCall("gateway_status", {}),
    await timedCall("gateway_restart", { backend: "__probe_missing_backend__" }),
    listed,
  ];
  const studioTools = catalog.tools
    .map((tool) => tool.name)
    .filter((name) => !new Set(["gateway_status", "gateway_restart", "list_roblox_studios"]).has(name));
  const results = [];
  for (const target of targets) {
    for (const name of studioTools) {
      results.push({ target, ...(await timedCall(name, { ...(safeArgs[name] || {}), target_studio_id: target })) });
    }
  }

  const all = [...meta, ...results];
  const report = {
    generatedAt: new Date().toISOString(),
    catalogTools: catalog.tools.map((tool) => tool.name),
    targets,
    attemptedCalls: all.length,
    responsive: all.filter((item) => item.responsive).length,
    unresponsive: all.filter((item) => !item.responsive),
    backendErrors: all.filter((item) => item.responsive && item.isError).length,
    results: all,
  };
  console.log(JSON.stringify(report, null, 2));
  if (report.unresponsive.length) process.exitCode = 1;
} finally {
  await client.close().catch(() => {});
}
