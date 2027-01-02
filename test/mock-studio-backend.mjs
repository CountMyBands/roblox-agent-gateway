// A mock Studio MCP server over stdio, adapted from v2's
// test/mock-studio-backend.mjs. Like a current Roblox Studio MCP proxy, every
// Studio-bound tool takes studio_id per call and nothing is remembered
// between calls. Tests never reach a real Studio or machine.
//
// Environment:
//   MOCK_NAME          machine name echoed in answers (default "mock")
//   MOCK_STUDIOS       JSON list of {id, name?, stuck?, delayMs?, dropsAfterMs?}; a stuck Studio is
//                      listed but never answers a call aimed at it; dropsAfterMs: a call to it never
//                      answers, and after that many ms the Studio leaves the list and stderr says
//                      "Bound studio <id> disconnected for proxy …" as Studio 0.749's StudioMCP does
//                      (with dropsOnCode, only a call whose code contains it)
//   MOCK_DELAY_TOOLS   JSON {tool: ms}: every call of that tool answers after ms
//   MOCK_LIST_DELAY_MS list_roblox_studios answers after this many ms
//   MOCK_DESC          prefix for every tool description (to tell machines apart)
//   MOCK_JUNK_SCHEMA=1 leak "__hidden_json_table" keys and a nameless tool, as some Studio builds do
//   MOCK_LEGACY=1      also offer the legacy set_active_studio pointer tool
//   MOCK_SAVE=1        also offer save_place (answers Saved), for the demo's window Save button
//   MOCK_PLACES        JSON {studioId: {placeId, universeId, creatorId, creatorType, name}}: the
//                      gateway's place-info script answers with that Studio's place
//   MOCK_HARNESS=1     execute_luau answers run_playtest's harness protocol (inject, units in
//                      Edit, ready/request/poll on the Server only in Play, console logs), as a
//                      Studio with the Framework PlayTest harness would; one unit and one suite pass
//   MOCK_TOOLS_AFTER_MS lists no tools until this many ms after it was first asked, then says so (tools/list_changed),
//                      as Studio MCP does until a Studio has connected to it
//   MOCK_LIST_CHANGED_SILENT=1 with MOCK_TOOLS_AFTER_MS: never says so (the gateway must ask again by itself)
//   MOCK_ROJO=1        execute_luau answers rojo_connect's plugin script as the Rojo Multiplex
//                      plugin (automation version 2) would, keeping each Studio's connected project
//   MOCK_RELAY_ALLOWLIST=1 execute_luau answers the gateway's copy relay check as a Studio whose Assistant
//                      HTTP allow list lacks the relay's address would: HTTP refused, so copies go the inline way
//   MOCK_STALE_PROXY_FILE a path: once a file there is newer than this process (Studio updated under
//                      this link), every Studio call fails with Studio MCP's "Client proxy is out of
//                      date" error; a link started after it (a restart) answers again
//   MOCK_EXIT_ON_CODE  execute_luau with this code never answers: its code is added to MOCK_RAN_FILE (as a call
//                      that ran) and the whole server process ends, as Studio MCP crashing mid-call does
//   MOCK_ENDS_WITH_INPUT=1 the server ends as soon as its input closes, also with a call still waiting (without it, a
//                      stuck Studio's call keeps it until the link's own limit ends it)
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError } from '@modelcontextprotocol/sdk/types.js';
import fs from 'node:fs';
import { allThere } from './copy-code.mjs';

const NAME = process.env.MOCK_NAME || 'mock';
const STUDIOS = JSON.parse(process.env.MOCK_STUDIOS || '[{"id":"alpha","name":"Alpha"},{"id":"beta","name":"Beta"}]');
const DELAYS = JSON.parse(process.env.MOCK_DELAY_TOOLS || '{}');
const DESC = process.env.MOCK_DESC ? `${process.env.MOCK_DESC} ` : '';
const JUNK = process.env.MOCK_JUNK_SCHEMA === '1';
const PLACES = JSON.parse(process.env.MOCK_PLACES || '{}');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const counts = {};
const states = new Map();
const stateOf = (id) => states.get(id) || { mode: 'Edit', available: ['Edit'] };
const requests = new Map();
const rojo = new Map();
const STARTED = Date.now();
/** MOCK_STALE_PROXY_FILE: Studio updated after this link started. */
const staleProxy = () => {
  const f = process.env.MOCK_STALE_PROXY_FILE;
  try { return Boolean(f) && fs.statSync(f).mtimeMs > STARTED; } catch { return false; }
};

/** rojo_connect's plugin script (MOCK_ROJO=1), or null for any other script. */
function rojoPlugin(args) {
  const code = String(args.code);
  if (!code.includes('Connect:Invoke')) return null;
  const action = /local action = "(\w+)"/.exec(code)?.[1];
  const project = /Connect:Invoke\(("(?:\\.|[^"\\])*")/.exec(code)?.[1];
  const was = rojo.get(args.studio_id) ?? null;
  if (action === 'connect') { rojo.set(args.studio_id, project ? JSON.parse(project) : null); return text({ connected: true, projectId: rojo.get(args.studio_id), pluginVersion: 2 }); }
  if (action === 'disconnect') { rojo.delete(args.studio_id); return text({ disconnected: Boolean(was), was: { connected: Boolean(was), projectId: was }, status: { connected: false }, pluginVersion: 2 }); }
  return text({ connected: Boolean(was), projectId: was, pluginVersion: 2 });
}

/** run_playtest's harness protocol (MOCK_HARNESS=1), or null for any other script. */
function harness(args) {
  const code = String(args.code);
  const play = stateOf(args.studio_id).mode === 'Play';
  if (args.datamodel_type === 'Server' && !play) return text('Target is not reachable (the Server datamodel is not available)', true);
  if (code.includes('Instance.new("ModuleScript")')) return text('OK 5 ServerScriptService.PlayTest ReplicatedStorage.PlayTest AT {"Server":["ServerScriptService","PlayTest"],"Client":["ReplicatedStorage","PlayTest"]} LOADQ 0');
  if (code.includes('SOURCES_CHECK')) return text(allThere(code));
  if (code.includes('RunUnits')) return text('STARTED');
  if (code.includes('UNITS_NOT_STARTED')) return text(JSON.stringify({ Ok: true, Seconds: 0.1, Cases: [{ Suite: 'Math', Case: 'adds', Status: 'pass', Seconds: 0.01 }] }));
  if (code.includes('"READY"')) return text('READY');
  if (code.includes('SetAttribute("Request"')) { requests.set(args.studio_id, /Id = "([^"]+)"/.exec(code)?.[1]); return text('SENT'); }
  if (code.includes('"PENDING"')) return text(JSON.stringify({ Id: requests.get(args.studio_id), Ok: true, Result: { Ok: true, Seconds: 2, Cases: [{ Suite: 'Round', Case: 'runs', Status: 'pass', Seconds: 2 }] } }));
  if (code.includes('LogService')) return text('[]');
  return null;
}

const text = (value, isError = false) => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }], isError });
const studio = { studio_id: { type: 'string' } };

const tools = [
  { name: 'list_roblox_studios', description: 'List mock Studios.', inputSchema: { type: 'object', properties: { verbose: { type: 'boolean' } }, additionalProperties: false } },
  { name: 'get_studio_state', description: 'Report a mock Studio\'s mode and datamodels.', inputSchema: { type: 'object', properties: { ...studio }, additionalProperties: false } },
  {
    name: 'execute_luau', description: 'Mock Luau runner.',
    inputSchema: { type: 'object', properties: { code: { type: 'string' }, datamodel_type: { type: 'string' }, ...studio, ...(JUNK ? { __hidden_json_table: true } : {}) }, required: ['code', 'datamodel_type', 'studio_id'], additionalProperties: false, ...(JUNK ? { __hidden_json_table: {} } : {}) },
  },
  { name: 'start_stop_play', description: 'Start or stop a mock playtest.', inputSchema: { type: 'object', properties: { is_start: { type: 'boolean' }, ...studio }, required: ['is_start'], additionalProperties: false } },
  { name: 'echo', description: 'Wait delay_ms, then echo the marker.', inputSchema: { type: 'object', properties: { marker: { type: 'string' }, delay_ms: { type: 'number' }, ...studio }, additionalProperties: false } },
  { name: 'generate_mesh', description: 'Mock long-running job.', inputSchema: { type: 'object', properties: { prompt: { type: 'string' }, delay_ms: { type: 'number' }, ...studio }, additionalProperties: false } },
  { name: 'list_roblox_skills', description: 'A very long always-loaded description.', inputSchema: { type: 'object', properties: { ...studio } }, _meta: { 'anthropic/alwaysLoad': true } },
  { name: 'mock_call_counts', description: 'Test hook: how often each tool was called.', inputSchema: { type: 'object', properties: {} } },
  // MOCK_SAVE=1: save_place answers as Studio's does (the demo's window Save button).
  ...(process.env.MOCK_SAVE === '1' ? [{ name: 'save_place', description: 'Mock save.', inputSchema: { type: 'object', properties: { ...studio }, additionalProperties: false } }] : []),
  // MOCK_OPEN_CLOUD=1: Studio's own open_cloud_invoke (signed with Studio's sign-in), answering "from studio".
  ...(process.env.MOCK_OPEN_CLOUD === '1' ? [{ name: 'open_cloud_invoke', description: 'Mock Open Cloud call.', inputSchema: { type: 'object', properties: { method: { type: 'string' }, endpoint: { type: 'string' }, body: { type: 'string' }, scopes: { type: 'array', items: { type: 'string' } }, ...studio }, required: ['method', 'endpoint'], additionalProperties: false } }] : []),
  // MOCK_STUDIO_MCP_V2=1: Studio's 2026-12 MCP tools (Start Page open/close/list_place, permissions, best practices, video-to-anim).
  ...(process.env.MOCK_STUDIO_MCP_V2 === '1' ? [
    { name: 'open_place', description: 'Opens a place in this Studio.', inputSchema: { type: 'object', properties: { place_id: { type: 'integer' }, universe_id: { type: 'integer' }, file_path: { type: 'string' }, ...studio }, required: ['studio_id'], additionalProperties: false } },
    { name: 'close_place', description: 'Closes the open place and returns to Start Page.', inputSchema: { type: 'object', properties: { ...studio }, required: ['studio_id'], additionalProperties: false } },
    { name: 'list_place', description: 'Lists places from Start Page.', inputSchema: { type: 'object', properties: { source: { type: 'string' }, ...studio }, required: ['source', 'studio_id'], additionalProperties: false } },
    { name: 'get_permissions', description: 'Lists Assistant permissions.', inputSchema: { type: 'object', properties: { experience_id: { type: 'integer' }, ...studio }, required: ['studio_id'], additionalProperties: false } },
    { name: 'request_permission_change', description: 'Asks the user to approve permission changes.', inputSchema: { type: 'object', properties: { permission: { type: 'string' }, allowed: { type: 'boolean' }, reason: { type: 'string' }, ...studio }, required: ['reason', 'studio_id'], additionalProperties: false } },
    { name: 'get_best_practices', description: 'A very long 3,900-char always-loaded best practices description.', inputSchema: { type: 'object', properties: { query: { type: 'string' }, area: { type: 'string' }, ...studio }, required: ['studio_id'], additionalProperties: false }, _meta: { 'anthropic/alwaysLoad': true } },
    { name: 'generate_animation_from_video', description: 'Uploads a video to Roblox to generate an animation.', inputSchema: { type: 'object', properties: { video_path: { type: 'string' }, datamodel_type: { type: 'string' }, ...studio }, required: ['video_path', 'datamodel_type', 'studio_id'], additionalProperties: false } },
  ] : []),
  ...(process.env.MOCK_LEGACY === '1' ? [{ name: 'set_active_studio', description: 'Legacy pointer.', inputSchema: { type: 'object', properties: { studio_id: { type: 'string' } } } }] : []),
].map((t) => ({ ...t, description: `${DESC}${t.description}` }));

const server = new Server({ name: 'mock-studio-backend', version: '1.0.0' }, { capabilities: { tools: { listChanged: true } } });
const toolsAfter = Number(process.env.MOCK_TOOLS_AFTER_MS || 0);
/** When the tools were first asked for (0: not yet). Counted from there, not from the start: on a busy PC the gateway's first ask comes late. */
let firstAskedAt = 0;

server.setRequestHandler(ListToolsRequestSchema, async () => {
  if (toolsAfter && !firstAskedAt) {
    firstAskedAt = Date.now();
    if (process.env.MOCK_LIST_CHANGED_SILENT !== '1') setTimeout(() => { void server.sendToolListChanged().catch(() => {}); }, toolsAfter + 10);
  }
  if (toolsAfter && Date.now() - firstAskedAt < toolsAfter) return { tools: [] };
  return { tools: JUNK ? [...tools, { description: 'a tool with no name' }] : tools };
});

server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  const args = params.arguments || {};
  counts[params.name] = (counts[params.name] || 0) + 1;
  // The gateway keeps an agent's intent for History; a strict Studio proxy refuses it.
  if ('intent' in args) return text(`unexpected argument 'intent' on ${params.name}`, true);
  if (params.name === 'mock_call_counts') return text(counts);
  if (params.name === 'list_roblox_studios') {
    if (process.env.MOCK_LIST_DELAY_MS) await sleep(Number(process.env.MOCK_LIST_DELAY_MS));
    return text({ studios: STUDIOS.map((s) => ({ id: s.id, ...(s.name !== undefined ? { name: s.name } : {}) })) });
  }
  if (params.name === 'set_active_studio') return text('legacy pointer moved', false);
  if (staleProxy()) throw new McpError(ErrorCode.InternalError, 'Client proxy is out of date, restart to update');
  const target = STUDIOS.find((s) => s.id === args.studio_id);
  if (!target) return text(`Studio ${args.studio_id} not found`, true);
  if (target.dropsAfterMs && (!target.dropsOnCode || String(args.code ?? '').includes(target.dropsOnCode))) {
    await sleep(target.dropsAfterMs);
    STUDIOS.splice(STUDIOS.indexOf(target), 1);
    process.stderr.write(`2026-12-07T14:32:27.381176Z  WARN StudioMCP::ws_server::server: Bound studio ${target.id} disconnected for proxy 41626a0f-5362-4d0c-bfac-8056fe3e29c9\n`);
    await new Promise(() => {});
  }
  while (target.stuck) await sleep(1000);
  if (target.delayMs) await sleep(target.delayMs);
  if (DELAYS[params.name]) await sleep(DELAYS[params.name]);
  switch (params.name) {
    case 'get_studio_state': {
      if (target.noPlaceOpen) return text('Place is not open', true);
      const s = states.get(args.studio_id) || { mode: target.mode || 'Edit', available: target.datamodels || ['Edit'] };
      return text(`- Current Studio Mode: ${s.mode}\n- Available DataModels: ${s.available.join(', ')}\n- Machine: ${NAME}\n- Studio: ${args.studio_id}`);
    }
    case 'execute_luau':
      if (process.env.MOCK_EXIT_ON_CODE && args.code === process.env.MOCK_EXIT_ON_CODE) {
        fs.appendFileSync(String(process.env.MOCK_RAN_FILE), `${args.code}\n`);
        process.exit(1);
      }
      if (String(args.code).includes('gateway:place-info')) {
        if (target.noPlaceOpen) return text('Place is not open', true);
        if (Array.isArray(target.datamodels) && !target.datamodels.includes(args.datamodel_type)) {
          return text(`Target is not reachable (the ${args.datamodel_type} datamodel is not available)`, true);
        }
        if (PLACES[args.studio_id]) return text(PLACES[args.studio_id]);
      }
      if (process.env.MOCK_RELAY_ALLOWLIST === '1' && String(args.code).includes('gateway:transfer-check')) {
        const url = /local BASE_URL = "([^"]*)"/.exec(String(args.code))?.[1] ?? '';
        const place = PLACES[args.studio_id] ?? {};
        return text({ place: place.name ?? 'Place', placeId: place.placeId ?? 0, serializationService: true, gatewayUrl: url, networkCapability: true, httpEnabled: true, canToggleHttp: true, gatewayReachable: false, gatewayError: `HttpService request denied: domain ${url.replace(/^https?:\/\//, '')} is not in the Assistant HTTP allowlist`, httpUsable: false, mode: 'inline', ok: true });
      }
      if (process.env.MOCK_HARNESS === '1') { const answer = harness(args); if (answer) return answer; }
      if (process.env.MOCK_ROJO === '1') { const answer = rojoPlugin(args); if (answer) return answer; }
      return text({ machine: NAME, studio: args.studio_id, ran: String(args.code) });
    case 'start_stop_play':
      states.set(args.studio_id, args.is_start ? { mode: 'Play', available: ['Client', 'Server'] } : { mode: 'Edit', available: ['Edit'] });
      return text(args.is_start ? 'Started play' : 'Stopped play');
    case 'open_cloud_invoke':
      return text({ status: 200, body: 'from studio' }); // not-a-rule: the HTTP status Studio's tool reports
    case 'echo':
    case 'generate_mesh':
      if (args.delay_ms) await sleep(Number(args.delay_ms));
      return text({ machine: NAME, studio: args.studio_id, marker: args.marker ?? args.prompt ?? null });
    case 'list_roblox_skills':
      return text({ skills: [] });
    case 'save_place':
      return text({ status: 'Saved', message: 'Saved.' });
    case 'open_place':
      return text({ opened: true, studio_id: args.studio_id, ...(args.file_path ? { file_path: args.file_path } : { place_id: args.place_id, ...(args.universe_id ? { universe_id: args.universe_id } : {}) }) });
    case 'close_place':
      return text({ closed: true, studio_id: args.studio_id });
    case 'list_place':
      return text({ source: args.source, places: [] });
    case 'get_permissions':
      return text({ requests_enabled: true, permissions: [] });
    case 'request_permission_change':
      return text({ approved: true });
    case 'get_best_practices':
      return text({ practices: [] });
    case 'generate_animation_from_video':
      return text({ job_id: 'anim-1' });
    default:
      return text(`unknown tool ${params.name}`, true);
  }
});

await server.connect(new StdioServerTransport());
if (process.env.MOCK_ENDS_WITH_INPUT === '1') process.stdin.once('end', () => process.exit(0));
