#!/usr/bin/env node
// Parity probe: compares what agents see on two gateways (v2 live on 4747,
// v3 on its dev port): the MCP instructions, the tool list, each tool's input
// schema and description, and the answers to a fixed set of calls that are
// read-only or refused by validation before anything happens.
//
// Read-only by design. It never calls a tool that could launch, close, play,
// edit or upload: every call below either reads, or carries arguments that are
// refused before any Studio, machine or Roblox is touched. Calls that need a
// Studio use the target given with --v2-target / --v3-target (default: the
// first hub Studio each gateway lists). Tools that could start Play, record,
// send input, open test copies or run playtests are compared by schema only.
//
// v3 in observe mode refuses most calls, so run it twice: against
// `node bin/dev.mjs` (real Studios, observe) for the tool list and Studio
// reads, and against `node bin/demo.mjs` (fakes, full mode; --v3-target
// win:harbor) for validation and refusal texts. Each v3 refusal ends with
// " (rule: …)" or " (fixed in code: …)" by design (plan principle 2).
//
//   node scripts/parity-probe.mjs [--v2 http://127.0.0.1:4747] [--v3 http://127.0.0.1:5747]
//                                 [--out <report.json>] [--no-calls]
import fs from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const args = process.argv.slice(2);
const opt = (/** @type {string} */ n, /** @type {string|undefined} */ d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const V2 = opt('--v2', 'http://127.0.0.1:4747');
const V3 = opt('--v3', 'http://127.0.0.1:5747');
const OUT = opt('--out');
/** The hub's machine id (--hub), for its Studio ids; without it the first listed Studio is the target. */
const HUB = opt('--hub');
const HUB_PREFIX = `${HUB ?? 'hub'}:`;
const CALLS = !args.includes('--no-calls');
const TIMEOUT = 20_000;

/** Calls safe on a live gateway: reads, or refused by validation first. {target} is replaced by the Studio id. */
const PROBES = [
  ['gateway_status', {}],
  ['list_roblox_studios', {}],
  ['list_roblox_studios', { compact: true }],
  ['gateway_restart', { backend: '__parity_missing_backend__' }],
  ['open_place', { machine: '__parity_missing_machine__', place_id: 1 }],
  ['open_place', {}],
  ['close_studio', { target_studio_id: `${HUB_PREFIX}__parity_missing_studio__` }],
  ['close_studio', {}],
  ['execute_luau', { target_studio_id: `${HUB_PREFIX}__parity_missing_studio__`, code: 'return 1', datamodel_type: 'Edit' }],
  ['execute_luau', { code: 'return 1' }],
  ['execute_luau', { target_studio_id: '__parity_no_colon__', code: 'return 1' }],
  ['execute_luau', { target_studio_id: '{target}', code: "return 'parity-ok'", datamodel_type: 'Edit' }],
  ['get_studio_state', { target_studio_id: '{target}' }],
  ['inspect_instance', { target_studio_id: '{target}', path: 'Workspace.__ParityMissing' }],
  ['script_grep', { target_studio_id: '{target}', query: '__parity_no_match__' }],
  ['script_search', { target_studio_id: '{target}', keywords: '__parity_no_match__' }],
  ['script_read', { target_studio_id: '{target}', target_file: 'game.__ParityMissing' }],
  ['search_game_tree', { target_studio_id: '{target}', path: 'Workspace', max_depth: 1, head_limit: 3 }],
  ['get_console_output', { target_studio_id: '{target}' }],
  ['wait_for_playtest', { target_studio_id: '{target}', ticket: 'pt_parity_missing', release: true }],
  ['copy_instance', { target_studio_id: '{target}', check_only: true }],
  ['paste_instance', { target_studio_id: '{target}', check_only: true }],
  ['insert_instance', { target_studio_id: '{target}', check_only: true }],
  ['store_image', { target_studio_id: '{target}', filePath: 'C:\\__parity_missing__.png' }],
  ['save_image', { image: '__parity_missing__', destination: 'C:/__parity_missing_dir__/x.png' }],
  ['upload_images', { target_studio_id: '{target}', images: [], model: 'probe' }],
  ['upload_audios', { target_studio_id: '{target}', audios: [], model: 'probe' }],
  ['upload_meshes', { target_studio_id: '{target}', meshes: [], model: 'probe' }],
  ['upload_animations', { target_studio_id: '{target}', instance_paths: [] }],
  ['upload_game_passes', { target_studio_id: '{target}', game_passes: [], model: 'probe' }],
  ['upload_products', { target_studio_id: '{target}', products: [], model: 'probe' }],
  ['upload_badges', { target_studio_id: '{target}', badges: [], model: 'probe' }],
  ['update_game_passes', { target_studio_id: '{target}', game_passes: [], model: 'probe' }],
  ['update_products', { target_studio_id: '{target}', products: [], model: 'probe' }],
  ['update_badges', { target_studio_id: '{target}', badges: [], model: 'probe' }],
  ['asset_request_status', { request_id: 0, wait: false }],
  ['cancel_asset_request', { request_id: 0, reason: 'probe' }],
  ['asset_context', {}],
  ['rojo_projects', {}],
  ['rojo_project', { project: '__parity_missing__' }],
  ['rojo_connect', { target_studio_id: '{target}', project: '__parity_missing__', check_only: true }],
  ['list_devices', {}],
  ['machine_screenshot', { machine: '__parity_missing_machine__' }],
  ['upload_models', { target_studio_id: '{target}', models: [], model: 'probe' }],
  ['upload_videos', { target_studio_id: '{target}', videos: [], model: 'probe' }],
];

const textOf = (/** @type {*} */ r) => (r?.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');

/** @param {string} origin */
async function connect(origin) {
  const client = new Client({ name: 'parity-probe', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${origin.replace(/\/$/, '')}/mcp`)));
  return client;
}

/** @param {Client} client @param {string} name @param {*} a */
async function call(client, name, a) {
  try {
    const r = await client.callTool({ name, arguments: { ...a, intent: 'Parity gate: read-only probe of v2 vs v3' } }, undefined, { timeout: TIMEOUT, maxTotalTimeout: TIMEOUT });
    return { isError: r.isError === true, text: textOf(r) };
  } catch (e) {
    return { isError: true, thrown: true, text: e instanceof Error ? e.message : String(e) };
  }
}

/** Removes ids that differ between gateways for the same Studio, timings and timestamps. @param {string} t */
const normalise = (t) => String(t)
  .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<uuid>')
  .replace(/\b\d{10,13}\b/g, '<ts>')
  .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '<iso>')
  .replace(/127\.0\.0\.1:\d+/g, '127.0.0.1:<port>');

/** @param {Client} client */
async function pickTarget(client) {
  const r = await call(client, 'list_roblox_studios', {});
  try {
    const studios = JSON.parse(r.text).studios ?? [];
    const hub = HUB ? studios.find((s) => String(s.target_studio_id ?? s[0]).startsWith(HUB_PREFIX)) : studios[0];
    return hub ? String(hub.target_studio_id ?? hub[0]) : null;
  } catch { return null; }
}

const v2 = await connect(V2);
const v3 = await connect(V3);
try {
  const [l2, l3] = [await v2.listTools(), await v3.listTools()];
  const t2 = new Map(l2.tools.map((t) => [t.name, t]));
  const t3 = new Map(l3.tools.map((t) => [t.name, t]));
  const props = (/** @type {*} */ t) => t?.inputSchema?.properties ?? {};
  const report = {
    generatedAt: new Date().toISOString(),
    v2: V2, v3: V3,
    instructions: { v2: v2.getInstructions() ?? '', v3: v3.getInstructions() ?? '' },
    onlyV2: [...t2.keys()].filter((n) => !t3.has(n)).sort(),
    onlyV3: [...t3.keys()].filter((n) => !t2.has(n)).sort(),
    /** @type {*[]} */ schemaDiffs: [],
    /** @type {*[]} */ calls: [],
  };
  for (const [name, a] of t2) {
    const b = t3.get(name);
    if (!b) continue;
    const pa = props(a), pb = props(b);
    const d = {
      tool: name,
      paramsOnlyV2: Object.keys(pa).filter((k) => !(k in pb)),
      paramsOnlyV3: Object.keys(pb).filter((k) => !(k in pa)),
      typeDiffs: Object.keys(pa).filter((k) => k in pb && JSON.stringify(pa[k].type ?? pa[k].anyOf ?? pa[k].enum) !== JSON.stringify(pb[k].type ?? pb[k].anyOf ?? pb[k].enum)).map((k) => ({ param: k, v2: pa[k], v3: pb[k] })),
      requiredV2: a.inputSchema?.required ?? [], requiredV3: b.inputSchema?.required ?? [],
      descriptionSame: (a.description ?? '') === (b.description ?? ''),
      descriptionV2: a.description ?? '', descriptionV3: b.description ?? '',
      annotationsV2: a.annotations ?? null, annotationsV3: b.annotations ?? null,
    };
    const reqSame = JSON.stringify([...d.requiredV2].sort()) === JSON.stringify([...d.requiredV3].sort());
    if (d.paramsOnlyV2.length || d.paramsOnlyV3.length || d.typeDiffs.length || !reqSame || !d.descriptionSame) report.schemaDiffs.push(d);
  }
  if (CALLS) {
    const target2 = opt('--v2-target') ?? await pickTarget(v2);
    const target3 = opt('--v3-target') ?? await pickTarget(v3);
    for (const [name, a] of PROBES) {
      const fill = (/** @type {string|null} */ t) => JSON.parse(JSON.stringify(a).replaceAll('{target}', t ?? `${HUB_PREFIX}__parity_no_target__`));
      const r2 = t2.has(name) ? await call(v2, name, fill(target2)) : { absent: true };
      const r3 = t3.has(name) ? await call(v3, name, fill(target3)) : { absent: true };
      const same = !('absent' in r2) && !('absent' in r3) && r2.isError === r3.isError && normalise(r2.text) === normalise(r3.text);
      report.calls.push({ tool: name, args: a, same, v2: r2, v3: r3 });
    }
  }
  const json = JSON.stringify(report, null, 2);
  if (OUT) fs.writeFileSync(OUT, json); else console.log(json);
  console.error(`tools: v2 ${t2.size}, v3 ${t3.size}; only v2: ${report.onlyV2.join(', ') || '-'}; only v3: ${report.onlyV3.join(', ') || '-'}; schema/description diffs: ${report.schemaDiffs.length}; calls differing: ${report.calls.filter((c) => !c.same).length}/${report.calls.length}`);
} finally {
  await v2.close().catch(() => {});
  await v3.close().catch(() => {});
}
