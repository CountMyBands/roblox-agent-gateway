// A mock Studio MCP server over stdio, adapted from v2's
// test/mock-studio-backend.mjs. Like a current Roblox Studio MCP proxy, every
// Studio-bound tool takes studio_id per call and nothing is remembered
// between calls. Tests never reach a real Studio or machine.
//
// Environment:
//   MOCK_NAME          machine name echoed in answers (default "mock")
//   MOCK_STUDIOS       JSON list of {id, name?, stuck?, delayMs?}; a stuck Studio is
//                      listed but never answers a call aimed at it
//   MOCK_DELAY_TOOLS   JSON {tool: ms}: every call of that tool answers after ms
//   MOCK_LIST_DELAY_MS list_roblox_studios answers after this many ms
//   MOCK_DESC          prefix for every tool description (to tell machines apart)
//   MOCK_JUNK_SCHEMA=1 leak "__hidden_json_table" keys and a nameless tool, as some Studio builds do
//   MOCK_LEGACY=1      also offer the legacy set_active_studio pointer tool
//   MOCK_PLACES        JSON {studioId: {placeId, universeId, creatorId, creatorType, name}}: the
//                      gateway's place-info script answers with that Studio's place
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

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
  ...(process.env.MOCK_LEGACY === '1' ? [{ name: 'set_active_studio', description: 'Legacy pointer.', inputSchema: { type: 'object', properties: { studio_id: { type: 'string' } } } }] : []),
].map((t) => ({ ...t, description: `${DESC}${t.description}` }));

const server = new Server({ name: 'mock-studio-backend', version: '1.0.0' }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: JUNK ? [...tools, { description: 'a tool with no name' }] : tools }));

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
  const target = STUDIOS.find((s) => s.id === args.studio_id);
  if (!target) return text(`Studio ${args.studio_id} not found`, true);
  while (target.stuck) await sleep(1000);
  if (target.delayMs) await sleep(target.delayMs);
  if (DELAYS[params.name]) await sleep(DELAYS[params.name]);
  switch (params.name) {
    case 'get_studio_state': {
      const s = stateOf(args.studio_id);
      return text(`- Current Studio Mode: ${s.mode}\n- Available DataModels: ${s.available.join(', ')}\n- Machine: ${NAME}\n- Studio: ${args.studio_id}`);
    }
    case 'execute_luau':
      if (String(args.code).includes('gateway:place-info') && PLACES[args.studio_id]) return text(PLACES[args.studio_id]);
      return text({ machine: NAME, studio: args.studio_id, ran: String(args.code) });
    case 'start_stop_play':
      states.set(args.studio_id, args.is_start ? { mode: 'Play', available: ['Client', 'Server'] } : { mode: 'Edit', available: ['Edit'] });
      return text(args.is_start ? 'Started play' : 'Stopped play');
    case 'echo':
    case 'generate_mesh':
      if (args.delay_ms) await sleep(Number(args.delay_ms));
      return text({ machine: NAME, studio: args.studio_id, marker: args.marker ?? args.prompt ?? null });
    case 'list_roblox_skills':
      return text({ skills: [] });
    default:
      return text(`unknown tool ${params.name}`, true);
  }
});

await server.connect(new StdioServerTransport());
