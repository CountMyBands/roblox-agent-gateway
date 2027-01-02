// The Settings window, Connect and Add a machine (dashboard/views/settings.js,
// connect.js, addMachine.js): their layout covers every rule the API lists,
// their value helpers, and the API routes they use (GET /api/tools, the
// hub change with unlock). The views' DOM is checked by screenshots.
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { startGateway, mockMachine } from './helpers.mjs';
import { createRegistry } from '../src/rules/catalog/index.js';
import { TOOLS_PLAIN_NAMES } from '../src/constants/tools.js';

// The dashboard modules read location/sessionStorage when imported (api.js takes the token from the fragment).
globalThis.location = /** @type {*} */ ({ hash: '', pathname: '/', search: '', origin: 'http://127.0.0.1:4747', port: '4747' });
globalThis.sessionStorage = /** @type {*} */ ({ getItem: () => null, setItem: () => {} });
globalThis.history = /** @type {*} */ ({ replaceState: () => {} });
const S = await import('../dashboard/views/settings.js');
const C = await import('../dashboard/views/connect.js');
const A = await import('../dashboard/views/addMachine.js');
const API = await import('../dashboard/api.js');

const defs = createRegistry().list();
const ids = new Set(defs.map((d) => d.id));

/** The rows Settings shows only for the app it is open in (PAGES sections marked own). */
const ownRows = Object.values(S.PAGES).flatMap((p) => p.sections.filter((s) => s.own).flatMap((s) => s.rows));

test('notifications are each app\'s own: under General for the app Settings is open in, never on All machines or a machine\'s page, with no value for every machine (the user, 2026-12-30)', () => {
  const notify = defs.filter((d) => d.id.startsWith('app.notify.'));
  assert.deepEqual([...ownRows].sort(), notify.map((d) => d.id).sort());
  for (const d of notify) assert.deepEqual([...d.scopes], ['machine'], d.id);
  assert.deepEqual(S.PAGES.general.sections.find((s) => s.own)?.title, 'Notifications');
  const placed = S.placeRules(defs.map((d) => ({ id: d.id, scopes: [...d.scopes] })));
  for (const id of ownRows) { assert.equal(placed.global.get(id), 'general'); assert.ok(!placed.machine.has(id), `${id} not on a machine's page`); }
});

test('every rule has a place: global ones on a page, machine-only ones on each machine page', () => {
  const placed = S.placeRules(defs.map((d) => ({ id: d.id, scopes: [...d.scopes] })));
  assert.deepEqual(placed.otherGlobal, [], 'global rules no page shows (they would fall under General · Other)');
  assert.deepEqual(placed.otherMachine, [], 'machine rules no machine section shows');
  for (const d of defs) {
    if (d.scopes.includes('global')) assert.ok(placed.global.has(d.id), `${d.id} on a global page`);
    if (d.scopes.includes('machine') && !S.NOT_SHOWN_YET.has(d.id) && !ownRows.includes(d.id)) assert.ok(placed.machine.has(d.id), `${d.id} on the machine page`);
  }
});

test('G13: Start at login (app.launchAtLogin) is on the machine page now that the app shell reads it', () => {
  assert.ok(ids.has('app.launchAtLogin'), 'still a rule');
  assert.ok(!S.NOT_SHOWN_YET.has('app.launchAtLogin'));
  const connection = S.MACHINE_SECTIONS.find((s) => s.title === 'Connection');
  assert.ok(connection?.rows.includes('app.launchAtLogin'), 'in the Connection section');
  assert.ok(!connection?.rows.includes('machines.os'), 'machines.os is auto-detected, not a user setting');
  assert.ok(S.NOT_SHOWN_YET.has('machines.os'), 'machines.os documented in NOT_SHOWN_YET');
  const placed = S.placeRules(defs.map((d) => ({ id: d.id, scopes: [...d.scopes] })));
  assert.ok(placed.machine.has('app.launchAtLogin'));
  assert.ok(!placed.otherMachine.includes('app.launchAtLogin'), 'not under Other too');
  for (const id of S.NOT_SHOWN_YET.keys()) assert.ok(ids.has(id), `${id} is a rule`);
});

test('the layout names only real rules, and each in a scope it has', () => {
  for (const p of Object.values(S.PAGES)) for (const s of p.sections) for (const r of s.rows) {
    if (r.startsWith('@')) continue;
    assert.ok(ids.has(r), `${r} is a rule`);
    assert.ok(defs.find((d) => d.id === r).scopes.includes(s.own ? 'machine' : 'global'), `${r} has a ${s.own ? 'per-machine' : 'global'} value`);
  }
  for (const s of S.MACHINE_SECTIONS) for (const r of s.rows) {
    if (r.startsWith('@')) continue;
    assert.ok(ids.has(r), `${r} is a rule`);
    assert.ok(defs.find((d) => d.id === r).scopes.includes('machine'), `${r} has a per-machine value`);
  }
});

test('Playtest order (Alex 2026-12-07): All machines > Playtests lists the saved order, then every other machine with Playtests here on; a machine turned off since stays, marked off; Recent changes say "spread evenly" for none', () => {
  const all = [{ id: 'win', enabled: true }, { id: 'agent', enabled: true }, { id: 'home', enabled: true }, { id: 'edu', enabled: true }, { id: 'old', enabled: false }];
  const on = new Set(['agent', 'home', 'edu']);
  const allowed = (id) => on.has(id);
  assert.deepEqual(S.playtestOrderList([], all, allowed), [{ id: 'agent', on: true }, { id: 'home', on: true }, { id: 'edu', on: true }], 'spread evenly: the machines in machine order, for In order to start from');
  assert.deepEqual(S.playtestOrderList(['home', 'gone', 'edu'], all, allowed).map((x) => x.id), ['home', 'edu', 'agent'], 'a machine no longer known drops out; unlisted ones come after');
  on.delete('edu');
  assert.deepEqual(S.playtestOrderList(['home', 'edu'], all, allowed), [{ id: 'home', on: true }, { id: 'edu', on: false }, { id: 'agent', on: true }]);
  const rule = defs.find((d) => d.id === 'playtests.order');
  assert.deepEqual([...rule.scopes], ['global']);
  assert.equal(S.changeWords(rule, [], 'global'), 'spread evenly');
  assert.equal(S.changeWords(rule, ['home', 'agent'], 'global'), 'home, agent');
  assert.equal(S.PAGES.all.sections[0].rows[0], 'playtests.order');
});

test('Sync order (rojo.syncOrder, a setting so no machine is named in code): Rules > Rojo lists it; empty is "hub first", the hub leads the list In order starts from', () => {
  const all = [{ id: 'agent', enabled: true }, { id: 'win', enabled: true }, { id: 'den', enabled: true }, { id: 'edu', enabled: true }];
  const allowed = (id) => id !== 'edu';
  assert.deepEqual(S.playtestOrderList([], all, allowed, 'win').map((x) => x.id), ['win', 'agent', 'den'], 'the hub first, then machine order; a machine whose Studios may not sync is left out');
  assert.deepEqual(S.playtestOrderList(['den', 'edu'], all, allowed, 'win'), [{ id: 'den', on: true }, { id: 'edu', on: false }, { id: 'win', on: true }, { id: 'agent', on: true }]);
  const rule = defs.find((d) => d.id === 'rojo.syncOrder');
  assert.deepEqual([...rule.scopes], ['global']);
  assert.equal(rule.default.length, 0, 'empty by default: the hub first, so nothing changes for a machine set up before it');
  assert.equal(S.changeWords(rule, [], 'global'), 'hub first');
  assert.equal(S.changeWords(rule, ['den', 'win'], 'global'), 'den, win');
  assert.deepEqual(S.PAGES.rojo.sections.map((x) => x.rows[0]), ['rojo.syncOrder', 'rojo.links.allowed']);
});

test("Alex's annotation (2026-12-04): All machines holds Tools and the timings, machine pages go Permissions, Playtests, Rojo, Tools, Studio timings; Screening above an Approval table by asset type", () => {
  assert.deepEqual(Object.keys(S.PAGES), ['general', 'agents', 'access', 'uploads', 'rojo', 'network', 'storage', 'updates', 'all'], 'no Studio page: its timings are on All machines');
  assert.deepEqual(S.PAGES.all.sections.map((s) => s.title), ['Playtests', 'Files', 'Blender', 'Overload', 'Tools', 'Studio timings', 'Studio windows', 'Studio updates', 'App'], 'Agents may start Play is the start_stop_play switch under Tools (Alex, Q1: remove it)');
  assert.ok(!S.PAGES.agents.sections.some((s) => s.rows.includes('@tools') || s.rows.includes('playtests.agentPlay')), 'Agents no longer holds Tools or Agents may start Play');
  assert.deepEqual(S.MACHINE_SECTIONS.map((s) => s.title), ['Connection', 'Routes', 'Mode', 'Blender', 'Permissions', 'Files', 'Playtests', 'Rojo', 'Tools', 'Studio timings', 'Overload', 'Studio updates', 'App']);
  assert.deepEqual(S.PAGES.uploads.sections.map((s) => s.title), ['Screening', 'Approval', 'New on Roblox']);
  assert.deepEqual(S.PAGES.uploads.sections[1].rows, ['uploads.locked', '@approval', 'uploads.approvalExpiryHours']);
  assert.deepEqual(S.APPROVAL_TYPES.map((t) => [t.title, t.screened]), [
    ['Images', true], ['Badge, pass & product icons', true], ['Audio', false],
    ['Meshes', false], ['Models', false], ['Animations', false], ['Pass & product edits', false],
  ]);
  for (const t of S.APPROVAL_TYPES) assert.ok(defs.some((d) => d.id === t.rule && d.type.kind === 'switch'), `${t.rule} is a switch in the catalog`);
  const placed = S.placeRules(defs.map((d) => ({ id: d.id, scopes: [...d.scopes] })));
  for (const t of S.APPROVAL_TYPES) assert.equal(placed.global.get(t.rule), 'uploads');
  assert.equal(placed.global.get('tools.disabled'), 'all');
});

test('the settings made visible 2026-12-08 sit where a user would look: uploads on Uploads, launches and copies under All machines and each machine, the app under App', () => {
  const placed = S.placeRules(defs.map((d) => ({ id: d.id, scopes: [...d.scopes] })));
  const section = (/** @type {*[]} */ sections, /** @type {string} */ id) => sections.find((s) => s.rows.includes(id))?.title;
  assert.deepEqual(['uploads.approvalExpiryHours', 'uploads.monetization.createOnSale', 'uploads.badges.createActive', 'uploads.attribution', 'uploads.altKey.grantUse'].map((id) => [placed.global.get(id), section(S.PAGES.uploads.sections, id)]),
    [['uploads', 'Approval'], ['uploads', 'New on Roblox'], ['uploads', 'New on Roblox'], ['uploads', 'New on Roblox'], ['uploads', 'New on Roblox']]);
  assert.deepEqual([placed.global.get('playtests.scripted.collectWaitSeconds'), section(S.PAGES.agents.sections, 'playtests.scripted.collectWaitSeconds')], ['agents', 'Release checks']);
  for (const [id, title] of [['testCopies.idleCloseMinutes', 'Playtests'], ['studio.launch.relaunchCooldownMinutes', 'Studio timings'], ['app.window.quitWhenClosed', 'App'], ['devices.updates.autoInstall', 'App']]) {
    assert.equal(placed.global.get(id), 'all', `${id} under All machines`);
    assert.equal(section(S.PAGES.all.sections, id), title);
    assert.equal(section(S.MACHINE_SECTIONS, id), title, `${id} on each machine's page too`);
    assert.deepEqual([...defs.find((d) => d.id === id).scopes], ['global', 'machine']);
  }
  assert.equal(section(S.PAGES.all.sections, 'studio.launch.closeStartPage'), 'Studio windows');
  for (const id of ['uploads.attribution', 'uploads.altKey.grantUse']) assert.equal(defs.find((d) => d.id === id).safetyRail, true, `${id}: agents can't change it`);
});

test("Approval's two lists (Alex, 2026-12-05): where a type sits is its switch; flagged images pinned on Waits while any screened type goes up", () => {
  const R = (values) => ({ get: (id) => (id in values ? { id, global: { value: values[id] } } : S.APPROVAL_TYPES.some((t) => t.rule === id) ? { id, global: { value: true } } : null) });
  const keys = (list) => [...list.screened, ...list.other].map((t) => t.key);
  const all = S.approvalLists(R({}));
  assert.deepEqual(keys(all.up), ['images', 'icons', 'audio', 'meshes', 'models', 'animations', 'passEdits'], 'the defaults: everything goes up');
  assert.deepEqual(keys(all.wait), []);
  assert.equal(all.flagged, true, 'flagged images still wait');
  assert.equal(all.all, 'up', 'only "All wait" shows');
  const mixed = S.approvalLists(R({ 'uploads.autoUpload.audio': false, 'uploads.autoUpload.icons': false }));
  assert.deepEqual(mixed.up.screened.map((t) => t.key), ['images']);
  assert.deepEqual(keys(mixed.wait), ['icons', 'audio']);
  assert.deepEqual(mixed.wait.other.map((t) => t.key), ['audio'], 'audio under "Can\'t be screened" on the Waits side');
  assert.equal(mixed.all, null, 'both buttons show');
  const none = S.approvalLists(R(Object.fromEntries(S.APPROVAL_TYPES.map((t) => [t.rule, false]))));
  assert.deepEqual(keys(none.up), []);
  assert.equal(none.flagged, false, 'nothing screened goes up: no separate flagged pill');
  assert.equal(none.all, 'wait');
  assert.equal(S.approvalLists({ get: () => null }), null, 'no rules known yet: nothing drawn');
});

test('Screening: engine and model for the screening and its fallback, all under Advanced; each model box greys its engine\'s default', () => {
  const screening = S.PAGES.uploads.sections.find((s) => s.title === 'Screening');
  assert.deepEqual(screening.rows, ['screening.enabled', 'screening.promptFile', 'screening.engine', 'screening.model', 'screening.codexEndpoint', 'screening.claudeEndpoint', 'screening.fallbackEngine', 'screening.fallbackModel', 'screening.effort']);
  const def = (id) => defs.find((d) => d.id === id);
  assert.deepEqual([def('screening.promptFile').type.kind, def('screening.promptFile').default, def('screening.promptFile').level, def('screening.promptFile').safetyRail], ['text', 'default', 'advanced', true], 'Screening prompt: built-in default on by default, safety rail');
  assert.deepEqual([def('screening.codexEndpoint').type.kind, def('screening.codexEndpoint').default, def('screening.codexEndpoint').level], ['text', '', 'advanced'], "Codex endpoint: empty is Codex's own sign-in");
  assert.deepEqual([def('screening.claudeEndpoint').type.kind, def('screening.claudeEndpoint').default, def('screening.claudeEndpoint').level], ['text', '', 'advanced'], "Claude Code endpoint: empty is Claude's own sign-in");
  assert.deepEqual(def('screening.engine').type, { kind: 'choice', options: ['claude', 'codex'] }, 'two options: Claude Code, Codex');
  assert.equal(def('screening.engine').default, 'codex');
  assert.deepEqual(def('screening.fallbackEngine').type.options, ['none', 'claude', 'codex']);
  assert.equal(def('screening.fallbackEngine').default, 'none');
  for (const id of ['screening.model', 'screening.fallbackModel']) { assert.equal(def(id).type.kind, 'text'); assert.equal(def(id).default, ''); }
  for (const id of ['screening.engine', 'screening.model', 'screening.fallbackEngine', 'screening.fallbackModel']) assert.equal(def(id).level, 'advanced', `${id} is advanced`);
  assert.equal(def('playtests.scripted.reportDir').level, 'advanced');
  assert.deepEqual(S.MODEL_OF_ENGINE, { 'screening.model': 'screening.engine', 'screening.fallbackModel': 'screening.fallbackEngine' });
  assert.deepEqual(S.modelHint('claude'), { placeholder: 'Claude Code default', off: false });
  const defaults = { claude: 'claude-haiku-5-5', codex: 'gpt-6.2-sol' };
  assert.deepEqual(S.modelHint('claude', defaults), { placeholder: 'claude-haiku-5-5 (default)', off: false, model: 'claude-haiku-5-5' }, 'the default is named (Alex: not "Codex default"; Haiku for Claude Code)');
  assert.deepEqual(S.modelHint('codex', defaults), { placeholder: 'gpt-6.2-sol (default)', off: false, model: 'gpt-6.2-sol' });
  assert.deepEqual(S.modelHint('codex'), { placeholder: 'Codex default', off: false });
  assert.deepEqual(S.modelHint('none'), { placeholder: 'No fallback', off: true });
  assert.equal(S.words({ kind: 'choice' }, 'claude'), 'Claude Code');
  assert.equal(S.words({ kind: 'choice' }, 'none'), 'None');
});

test('durations in ms show as seconds and read back as ms; empty is "no limit" only when nullable', () => {
  const ms = { kind: 'duration', unit: 'ms' };
  assert.deepEqual(S.shown(ms, 15000), { text: '15', unit: 's' });
  assert.deepEqual(S.parseShown(ms, '2.5'), { value: 2500 });
  assert.deepEqual(S.shown({ kind: 'duration', unit: 'days' }, 7), { text: '7', unit: 'days' });
  assert.deepEqual(S.parseShown({ kind: 'number', nullable: true }, ''), { value: null });
  assert.ok(S.parseShown({ kind: 'number' }, '').error);
  assert.ok(S.parseShown({ kind: 'number' }, 'abc').error);
  assert.equal(S.words({ kind: 'number', nullable: true }, null), 'no limit');
  assert.equal(S.words({ kind: 'choice' }, 'xhigh'), 'X-high');
});

test('a global rule says where machines differ', () => {
  const nameOf = (id) => ({ win: 'Windows PC', igloo: "Kim's PC", agent: "Alex's MacBook" })[id];
  const rule = {
    type: { kind: 'switch' }, global: { value: true, from: 'default' },
    machines: { win: { value: false, from: 'machine' }, igloo: { value: false, from: 'machine' }, agent: { value: true, from: 'default' } },
  };
  assert.equal(S.overrideLine(rule, nameOf), "Off on Windows PC and Kim's PC.");
  const gap = { type: { kind: 'duration', unit: 'ms' }, global: { value: 15000, from: 'default' }, machines: { agent: { value: 30000, from: 'machine' }, win: { value: 15000, from: 'machine' } } };
  assert.equal(S.overrideLine(gap, nameOf), "30 s on Alex's MacBook.");
  assert.equal(S.overrideLine({ ...gap, machines: {} }, nameOf), null);
  assert.equal(S.joinNames(['a', 'b', 'c']), 'a, b and c');
});

test('tools group off ones first, then by purpose, with a filter', () => {
  const names = ['save_place', 'execute_luau', 'upload_images', 'generate_mesh', 'subagent', 'brand_new_tool', 'start_stop_play'];
  const g = S.toolGroups(names, ['subagent']);
  assert.equal(g[0].title, 'Off'); assert.deepEqual(g[0].tools, ['subagent']);
  const by = Object.fromEntries(g.map((x) => [x.title, x.tools]));
  assert.deepEqual(by.Uploads, ['upload_images']);
  assert.deepEqual(by['Studio windows'], ['save_place']);
  assert.deepEqual(by.Playtests, ['start_stop_play']);
  assert.deepEqual(by.Other, ['brand_new_tool']);
  assert.deepEqual(S.toolGroups(names, [], 'LUAU').map((x) => x.tools).flat(), ['execute_luau']);
  assert.deepEqual(S.toolGroups(names, [], 'nothing'), []);
});

test('each tool reads as plain English with its id under it: one documented map (TOOLS_PLAIN_NAMES), and the filter finds either (Alex, 2026-12-04)', () => {
  assert.equal(S.toolName('start_stop_play', TOOLS_PLAIN_NAMES), 'Start or stop Play');
  assert.equal(S.toolName('open_place', TOOLS_PLAIN_NAMES), 'Open a place');
  assert.equal(S.toolName('open_test_copy', TOOLS_PLAIN_NAMES), 'Open a test copy');
  assert.equal(S.toolName('video_capture', TOOLS_PLAIN_NAMES), 'Record video');
  assert.equal(S.toolName('mock_call_counts', TOOLS_PLAIN_NAMES), 'Mock call counts', 'a tool with no name: its id with spaces');
  assert.equal(S.toolName('start_stop_play'), 'Start stop play', 'no names sent: the same fallback');
  // Every tool the grid sorts by name has a plain name.
  const listed = ['open_place', 'open_test_copy', 'close_studio', 'save_place', 'list_roblox_studios', 'get_studio_state', 'list_devices', 'gateway_status', 'gateway_restart', 'report_gateway_problem',
    'start_stop_play', 'wait_for_playtest', 'run_playtest', 'user_mouse_input', 'user_keyboard_input', 'character_navigation', 'get_console_output', 'set_emulated_device', 'video_capture', 'screen_capture', 'machine_screenshot',
    'search_game_tree', 'inspect_instance', 'script_read', 'script_search', 'script_grep', 'list_plugin_actions', 'save_instances', 'search_place_file', 'execute_luau', 'multi_edit', 'insert_asset', 'insert_instance', 'copy_instance', 'paste_instance', 'open_plugin', 'search_asset',
    'save_image', 'store_image', 'http_get', 'subagent', 'submit_feedback', 'open_cloud_invoke', 'asset_request_status', 'cancel_asset_request', 'asset_context'];
  assert.deepEqual(listed.filter((n) => !TOOLS_PLAIN_NAMES[n]), [], 'every named tool has a plain name');
  const names = ['start_stop_play', 'execute_luau', 'video_capture'];
  assert.deepEqual(S.toolGroups(names, [], 'record', TOOLS_PLAIN_NAMES).flatMap((x) => x.tools), ['video_capture'], 'by plain name');
  assert.deepEqual(S.toolGroups(names, [], 'stop_play', TOOLS_PLAIN_NAMES).flatMap((x) => x.tools), ['start_stop_play'], 'by id');
  assert.equal(S.toolMatches('execute_luau', '  ', TOOLS_PLAIN_NAMES), true, 'an empty filter matches all');
});

test('the nav lists no machines and no "Add a machine" until the machine list loads (QA 2026-12-06: it flashed alone for ~120 ms)', () => {
  assert.deepEqual(S.machineNavShows({ loaded: false, hub: true }), { machines: false, add: false });
  assert.deepEqual(S.machineNavShows({ loaded: true, hub: true }), { machines: true, add: true });
  assert.deepEqual(S.machineNavShows({ loaded: true, hub: false }), { machines: true, add: false }, 'only the hub pairs machines');
});

test('search and routes', () => {
  assert.ok(S.matches('gap launch', 'Gap between Studio launches'));
  assert.ok(!S.matches('gap rojo', 'Gap between Studio launches'));
  assert.deepEqual(S.parseRoute(['machine', 'Alex%27s%20MacBook']), { page: null, machine: "Alex's MacBook" });
  assert.deepEqual(S.parseRoute(['uploads']), { page: 'uploads', machine: null });
  assert.deepEqual(S.parseRoute(['nope']), { page: 'general', machine: null });
  assert.deepEqual(S.parseRoute([]), { page: 'general', machine: null });
});

test('Connect copies the real MCP URL for every agent', () => {
  const url = C.mcpUrl({ origin: 'http://127.0.0.1:4747' });
  assert.equal(url, 'http://127.0.0.1:4747/mcp');
  assert.deepEqual(C.CLIENTS.map((c) => c.label), ['Claude Code', 'Codex', 'Cursor', 'VS Code', 'Gemini CLI', 'Other']);
  for (const c of C.CLIENTS) assert.ok(c.line(url).includes(url), `${c.label} names the URL`);
  assert.equal(C.CLIENTS[0].line(url), 'claude mcp add --transport http --scope user agent-gateway http://127.0.0.1:4747/mcp');
  assert.deepEqual(JSON.parse(C.CLIENTS.find((c) => c.id === 'cursor').line(url)), { mcpServers: { 'agent-gateway': { url } } });
});

test('Jump to finds Settings pages by name or by a setting on them ("port" finds Network; QA 2026-12-06: it found none)', async () => {
  const J = await import('../dashboard/jump.js');
  assert.deepEqual(J.SETTINGS_JUMP.map((p) => p.id).filter((id) => id !== 'changes'), Object.keys(S.PAGES), 'every Settings page, in its order');
  for (const p of J.SETTINGS_JUMP.filter((x) => x.id !== 'changes')) assert.equal(p.title, S.PAGES[p.id].title, p.id);
  assert.deepEqual(J.settingsJumpRows('port'), [{ label: 'Network', sub: 'Settings', hash: '#/settings/network', ic: 'settings' }]);
  assert.deepEqual(J.settingsJumpRows('screening').map((r) => r.hash), ['#/settings/uploads']);
  assert.deepEqual(J.settingsJumpRows('undo').map((r) => r.hash), ['#/settings/changes']);
  assert.deepEqual(J.settingsJumpRows(''), [], 'an empty query keeps the list short');
});

test("Connect's VS Code tab shows only VS Code, not claude-code or codex (QA 2026-12-06: it said 'Claude Code connected')", () => {
  const vscode = C.CLIENTS.find((c) => c.id === 'vscode');
  const at = '2026-12-06T03:00:00.000Z';
  assert.equal(C.tabSession({ clients: [{ name: 'claude-code', connectedAt: at }] }, vscode), null);
  assert.equal(C.tabSession({ clients: [{ name: 'codex-mcp-client', connectedAt: at }] }, vscode), null);
  assert.equal(C.tabSession({ clients: [{ name: 'Visual Studio Code', connectedAt: at }] }, vscode)?.name, 'VS Code');
  assert.equal(C.tabSession({ clients: [{ name: 'claude-code', connectedAt: at }] }, C.CLIENTS[0])?.name, 'Claude Code');
});

test('GET /api/tools lists each machine\'s tools and the gateway\'s own; the hub changes only with unlock', async () => {
  const g = await startGateway([mockMachine('win'), mockMachine('agent')]);
  try {
    const tools = await g.api('GET', '/tools');
    assert.equal(tools.status, 200);
    assert.ok(tools.body.machines.win.includes('execute_luau'), 'a machine\'s Studio tools');
    assert.ok(Array.isArray(tools.body.machines.agent));
    assert.ok(['open_place', 'open_test_copy'].every((n) => tools.body.machines.agent.includes(n)), 'each machine can switch off opening places there (TOOLS_MACHINE_ARGUMENT)');
    assert.ok(tools.body.gateway.includes('open_test_copy'), 'the gateway\'s own tools');
    assert.equal(tools.body.names.open_test_copy, 'Open a test copy', 'the plain names Settings shows (TOOLS_PLAIN_NAMES)');
    assert.equal((await g.api('GET', '/tools', undefined, { as: null })).status, 401, 'needs a token');
    const device = (await g.api('POST', '/devices/agent/tokens')).body.token;
    assert.equal((await g.api('GET', '/tools', undefined, { as: device })).status, 200, 'a paired device may read it');

    const settings = (await g.api('GET', '/settings')).body;
    assert.equal(settings.rules.length, defs.length, 'every rule in the catalog');
    const hubRule = settings.rules.find((r) => r.id === 'machines.hub');
    assert.ok(hubRule.lockedBy, 'the hub rule is locked');

    const locked = await g.api('POST', '/settings', { rule: 'machines.hub', value: 'agent' });
    assert.equal(locked.status, 409, 'Change hub without the warning is refused');
    assert.ok(locked.body.lock);
    const fromDevice = await g.api('POST', '/settings', { rule: 'machines.hub', value: 'agent', unlock: true }, { as: device });
    assert.equal(fromDevice.status, 403, 'only the hub may change it');
    const changed = await g.api('POST', '/settings', { rule: 'machines.hub', scope: 'global', value: 'agent', unlock: true });
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    assert.equal(changed.body.effective.value, 'agent');

    const bad = await g.api('POST', '/settings', { rule: 'testCopies.maxPerMachine', scope: 'machine', target: 'agent', value: 0 });
    assert.equal(bad.status, 400, 'a bad value answers an error the row shows');
    assert.match(bad.body.error, /at least 1/);
    const reset = await g.api('POST', '/settings', { rule: 'studio.launch.gapMs', scope: 'machine', target: 'agent', value: 30000 });
    assert.equal(reset.status, 200);
    assert.equal((await g.api('POST', '/settings', { rule: 'studio.launch.gapMs', scope: 'machine', target: 'agent', reset: true })).body.effective.from, 'default');
  } finally { await g.close(); }
});

test('G5: a tool off globally is off on every machine: the machine grid shows it locked off, the call is refused naming the rule, tools/list leaves it out', async () => {
  const g = await startGateway([mockMachine('win'), mockMachine('agent')], {
    mode: 'full',
    values: [
      { rule: 'tools.disabled', scope: 'global', value: ['execute_luau'] },
      { rule: 'tools.disabled', scope: 'machine', target: 'win', value: [] },
      { rule: 'tools.disabled', scope: 'machine', target: 'agent', value: ['echo'] },
    ],
  });
  try {
    const tools = (await g.api('GET', '/tools')).body;
    assert.deepEqual(tools.off.everywhere, ['execute_luau']);
    assert.deepEqual(tools.off.machines.win, ['execute_luau'], 'the router\'s list for win');
    assert.deepEqual(tools.off.machines.agent.sort(), ['echo', 'execute_luau']);
    const rule = (await g.api('GET', '/settings')).body.rules.find((r) => r.id === 'tools.disabled');
    assert.deepEqual([rule.machines.win.value, rule.machines.win.from], [[], 'machine'], 'win\'s own value is empty');
    const win = S.toolsOffFor('machine', rule.machines.win.value, tools.off, 'win', rule.global.value);
    assert.ok(win.locked.has('execute_luau') && win.off.has('execute_luau'), 'locked off, not an "on" switch');
    assert.ok(!win.off.has('echo'));
    const agent = S.toolsOffFor('machine', rule.machines.agent.value, tools.off, 'agent', rule.global.value);
    assert.ok(agent.off.has('echo') && !agent.locked.has('echo'), 'a machine\'s own off is a normal switch');
    // Without the API's list (an older hub) the global value still locks it.
    assert.ok(S.toolsOffFor('machine', [], null, 'win', ['execute_luau']).locked.has('execute_luau'));
    assert.equal(S.toolsOffFor('global', ['execute_luau'], tools.off).locked.size, 0, 'the global grid edits it');
    assert.match(S.TOOL_OFF_EVERYWHERE_TIP, /^Off for every machine \(Settings › All machines\)$/);

    const call = await g.call('execute_luau', { target_studio_id: 'win:alpha', datamodel_type: 'Edit', code: 'return 1', intent: 'Try' });
    assert.equal(call.isError, true);
    assert.match(call.content[0].text, /\(rule: Tools turned off\)/);
    const listed = (await g.client.listTools()).tools.map((t) => t.name);
    assert.ok(!listed.includes('execute_luau'), 'tools/list agrees');
    assert.ok(listed.includes('echo'), 'off on one machine only: still listed (TOOLS_HIDE_ONLY_WHEN_OFF_EVERYWHERE)');
    assert.deepEqual(g.gw.router.toolsOff('win'), { everywhere: ['execute_luau'], here: ['execute_luau'] });
  } finally { await g.close(); }
});

test("Rojo links: This PC has no switch, because a sync on the project's own machine always runs over loopback (QA 2026-12-06: the switch did nothing)", async () => {
  const { chooseLink } = await import('../src/core/rojoAccess.js');
  const rules = { get: (/** @type {string} */ id) => (id === 'rojo.links.allowed' ? [] : undefined) };
  const r = chooseLink({ rules: /** @type {*} */ (rules), host: 'win', machine: 'win', project: 'p', reach: { ssh: false, tailscale: null, lan: null }, order: ['sshTunnel', 'tailscale', 'lan'] });
  assert.equal(r.link, 'thisPC', 'with every link off, the same machine still syncs');
  assert.deepEqual(S.LINK_KINDS.filter((k) => k.fixed).map((k) => k.id), ['thisPC']);
  assert.match(S.LINK_KINDS[0].line, /Always on/);
});

test('insert_instance folders must be full paths: the box says so, and the API refuses a relative one (QA 2026-12-06: "relative/path" was saved)', async () => {
  for (const ok of ['C:\\Users\\you\\Models', 'C:/Models', '/Users/alex/Models', '~/Models', '~', '\\\\server\\share']) assert.equal(S.isFullFolder(ok), true, ok);
  for (const bad of ['relative/path', '.', '..\\up', 'Models', 'C:Models', '~x']) assert.equal(S.isFullFolder(bad), false, bad);
  const g = await startGateway([mockMachine('win')]);
  try {
    const bad = await g.api('POST', '/settings', { rule: 'transfer.insert.allowedFolders', scope: 'global', value: ['relative/path'] });
    assert.equal(bad.status, 400, bad.text);
    assert.match(bad.text, /full folder paths/);
    const good = await g.api('POST', '/settings', { rule: 'transfer.insert.allowedFolders', scope: 'global', value: ['~/Models', 'C:\\Models'] });
    assert.equal(good.status, 200, good.text);
  } finally { await g.close(); }
});

test('machine ids (MACHINES_ID_FROM_NAME): the dashboard makes the same id as the gateway, live, and says when it changes or is taken', async () => {
  const { idFromName } = await import('../src/machines/machineId.js');
  for (const name of ['MIA', 'MacBook', 'DE', 'EDU', 'Kim', "Kim's PC (SSH)", "Alex's MacBook Pro", 'USBDrive', 'PC2', '10.0.0.7', 'Zoë’s Mac', 'home-pc', '!!!', 'x'.repeat(80), 'iMac', 'Studio-iMac']) {
    assert.equal(S.idFromName(name), idFromName(name), name);
  }
  const ids = { win: { next: 'mia' }, agent: { next: 'agent' }, home: { next: 'home' } };
  const m = { id: 'win', configLabel: 'Windows PC (local)' };
  assert.equal(S.idLine(S.machineIdState(m, ids, { savedLabel: 'MIA' })).text, 'Id win → mia after a restart');
  assert.equal(S.idLine(S.machineIdState(m, ids, { savedLabel: 'MIA', label: 'Home' }), (x) => (x === 'home' ? 'DE' : x)).text, "home is DE's id. Pick another name.");
  assert.equal(S.idLine(S.machineIdState(m, ids, { savedLabel: 'MIA', label: 'Agent' })).bad, true, "another machine's id is taken");
  assert.equal(S.idLine(S.machineIdState(m, ids, { savedLabel: 'MIA', label: 'Old Mac' })).bad, false, 'an old id is free: it stopped working at its rename (MACHINES_OLD_ID_REFUSED)');
  assert.equal(S.idLine(S.machineIdState(m, ids, { savedLabel: 'MIA', id: 'Den Box' })).text, 'Id win → den_box after a restart', 'a typed id wins over the name');
  assert.deepEqual(S.idLine(S.machineIdState({ id: 'agent' }, ids, { savedLabel: 'agent' })).parts, ['Id ', { id: 'agent' }], 'no old ids shown: they no longer work');
  assert.equal(S.idLine(S.machineIdState({ id: 'win', configLabel: 'Windows PC' }, ids, {})).text, 'Id win → windows_pc after a restart', 'no name of its own: the machines file label');
  const connection = S.MACHINE_SECTIONS.find((s) => s.title === 'Connection');
  assert.deepEqual(connection.rows.slice(0, 2), ['machines.label', 'machines.id'], 'Name, then Id, at the top of the machine page');
});

test("Places agents can't open: a pasted roblox.com/games link keeps its place id; the dashboard saves it per machine and the API refuses anything but place ids", async () => {
  assert.equal(S.placeIdOf(' https://www.roblox.com/games/1234/Some-Game '), '1234');
  assert.equal(S.placeIdOf(' 5678 '), '5678');
  // The Mode section (the user 2026-12-19): the Mode, then what Playtest and Developer each show.
  assert.deepEqual(S.MACHINE_SECTIONS.find((x) => x.title === 'Mode').rows, ['machines.mode', 'studio.launch.agentsMayOpen', 'testCopies.maxPerMachine', 'studio.launch.placesAgentsCantOpen', 'machines.agentsMayFix']);
  const g = await startGateway([mockMachine('win')]);
  try {
    for (const value of [['place'], [1234], ['0'], ['12a']]) {
      const bad = await g.api('POST', '/settings', { rule: 'studio.launch.placesAgentsCantOpen', scope: 'machine', target: 'win', value });
      assert.equal(bad.status, 400, JSON.stringify(value));
      assert.match(bad.text, /must be place ids/);
    }
    assert.match((await g.api('POST', '/settings', { rule: 'studio.launch.placesAgentsCantOpen', scope: 'global', value: ['1234'] })).text, /can't be set per global/, 'per machine only');
    const good = await g.api('POST', '/settings', { rule: 'studio.launch.placesAgentsCantOpen', scope: 'machine', target: 'win', value: ['1234'] });
    assert.equal(good.status, 200, good.text);
  } finally { await g.close(); }
});

test("Places agents can't playtest: one list for every machine, next to the playtest order; it takes place ids only", async () => {
  assert.deepEqual(S.PAGES.all.sections[0].rows.slice(0, 2), ['playtests.order', 'playtests.placesAgentsCantPlaytest']);
  const rule = 'playtests.placesAgentsCantPlaytest';
  const g = await startGateway([mockMachine('win')]);
  try {
    assert.match((await g.api('POST', '/settings', { rule, scope: 'global', value: ['map'] })).text, /must be place ids/);
    assert.match((await g.api('POST', '/settings', { rule, scope: 'machine', target: 'win', value: ['1234'] })).text, /can't be set per machine/);
    const good = await g.api('POST', '/settings', { rule, scope: 'global', value: ['1234'] });
    assert.equal(good.status, 200, good.text);
  } finally { await g.close(); }
});

test("a device changes its own machine's Mode (was Playtests here) and Test copies at once, nothing else (the user 2026-12-18: \"devices should be able to turn off their playtests / change their own max playtests\")", () => {
  const you = { hub: false, device: 'office_pc', mayChange: ['machines.mode', 'testCopies.maxPerMachine'] };
  assert.equal(API.deviceMayChange(you, 'machines.mode', 'office_pc'), true);
  assert.equal(API.deviceMayChange(you, 'testCopies.maxPerMachine', 'office_pc'), true);
  assert.equal(API.deviceMayChange(you, 'machines.mode', 'studio_mac'), false, "another machine's");
  assert.equal(API.deviceMayChange(you, 'testCopies.idleCloseMinutes', 'office_pc'), false, 'another setting');
  assert.equal(API.deviceMayChange({ ...you, mayChange: null }, 'machines.mode', 'office_pc'), false, 'a hub that names none');
  assert.equal(API.deviceMayChange(undefined, 'machines.mode', 'office_pc'), false, 'before the settings load');
  assert.equal(API.deviceMayChange({ hub: true, device: null, mayChange: null }, 'machines.mode', 'office_pc'), false, 'the hub goes by isHub');
  const trusted = { ...you, mayChangeOthers: { studio_mac: ['machines.mode'] } };
  assert.equal(API.deviceMayChange(trusted, 'machines.mode', 'studio_mac'), true, "another device's Mode, once the hub permits it");
  assert.equal(API.deviceMayChange(trusted, 'testCopies.maxPerMachine', 'studio_mac'), false, 'only its Mode');
  assert.equal(API.deviceMayChange(trusted, 'machines.mode', 'hub_pc'), false, "never the hub's");
  const src = fs.readFileSync(new URL('../dashboard/views/devices.js', import.meta.url), 'utf-8');
  assert.match(src, /disabled: !may\('machines\.mode'\)/, "the Devices panel's Mode follows it");
  assert.match(src, /may\('testCopies\.maxPerMachine'\) \? h\('input'/, "the Devices panel's number follows it: a box where it may change, plain text where not");
});

test("Can change other devices' Mode (devices.canChangeOtherModes): off by default, only the hub gives it, only for other devices' Mode; every device always changes its own (the user 2026-12-24)", async () => {
  const g = await startGateway([mockMachine('win'), mockMachine('agent'), mockMachine('igloo')]);
  try {
    const token = (await g.api('POST', '/devices/agent/tokens')).body.token;
    const as = { as: token };
    const set = (/** @type {string} */ rule, /** @type {string} */ target, /** @type {*} */ value) => g.api('POST', '/settings', { rule, scope: 'machine', target, value }, as);
    const you = async () => (await g.api('GET', '/settings', undefined, as)).body.you;
    const PERMISSION = 'devices.canChangeOtherModes';
    const mode = (/** @type {string} */ machine) => g.gw.rules.get('machines.mode', { machine });

    assert.deepEqual((await you()).mayChangeOthers, {}, 'off by default');
    assert.equal((await set('machines.mode', 'agent', 'both')).status, 200, 'its own needs no permission');
    const refused = await set('machines.mode', 'igloo', 'playtest');
    assert.deepEqual([refused.status, refused.body.reason], [403, PERMISSION]);
    assert.equal(mode('igloo'), 'developer');
    for (const rule of [PERMISSION, 'devices.canApprove']) {
      for (const target of ['agent', 'igloo']) {
        assert.equal((await set(rule, target, true)).status, 403, `no device turns on ${rule}`);
        assert.equal((await g.api('POST', '/settings/revert', { rule, scope: 'machine', target }, as)).status, 403);
      }
      assert.equal(g.gw.rules.def(rule).safetyRail, true, `${rule}: agents are refused it too`);
    }

    assert.equal((await g.api('POST', '/settings', { rule: PERMISSION, scope: 'machine', target: 'agent', value: true })).status, 200, 'the hub gives it');
    assert.deepEqual((await you()).mayChangeOthers, { igloo: ['machines.mode'] }, 'the other devices, never the hub');
    assert.deepEqual((await g.api('GET', '/devices-map', undefined, as)).body.you, await you());
    const done = await set('machines.mode', 'igloo', 'playtest');
    assert.equal(done.status, 200, done.text);
    assert.equal(mode('igloo'), 'playtest');
    assert.equal((await g.api('POST', '/settings/revert', { id: done.body.change.id }, as)).status, 200, 'and undoes it');
    assert.equal(mode('igloo'), 'developer');
    assert.equal((await set('machines.mode', 'win', 'off')).status, 403, "never the hub's Mode");
    assert.equal((await set('machines.mode', 'nowhere', 'off')).status, 403, 'nor a machine that is not there');
    assert.equal((await set('testCopies.maxPerMachine', 'igloo', 1)).status, 403, "only the Mode of another device");
    for (const target of ['agent', 'igloo']) assert.equal((await set(PERMISSION, target, true)).status, 403, 'having it does not let a device give it');

    // Taken back: refused again, undoing an earlier change included.
    assert.equal((await g.api('POST', '/settings', { rule: PERMISSION, scope: 'machine', target: 'agent', value: false })).status, 200);
    assert.equal((await g.api('POST', '/settings/revert', { id: done.body.change.id }, as)).body.reason, PERMISSION);
    // Unpairing takes it back too (DEVICES_UNPAIR_RESETS_PERMISSIONS).
    await g.api('POST', '/settings', { rule: PERMISSION, scope: 'machine', target: 'agent', value: true });
    await g.api('DELETE', '/devices/agent/tokens');
    assert.equal(g.gw.rules.get(PERMISSION, { machine: 'agent' }), false);
  } finally { await g.close(); }
});

test('Screening prompt (screening.promptFile): default on by default; requires a selected, readable non-empty prompt file on save and undo; pick-file is hub-only', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-prompt-test-'));
  const custom = path.join(dir, 'custom-prompt.md');
  const emptyFile = path.join(dir, 'empty.md');
  fs.writeFileSync(custom, 'Flag barcodes and off-platform links as violation.');
  fs.writeFileSync(emptyFile, '<!-- only a comment -->\n   ');
  const g = await startGateway([mockMachine('win'), mockMachine('agent')]);
  try {
    const initial = (await g.api('GET', '/settings')).body;
    assert.equal(initial.rules.find((r) => r.id === 'screening.promptFile')?.global?.value, 'default');
    assert.equal(initial.canPickFile, false, 'no Electron dialog in headless gateway');
    assert.equal((await g.api('POST', '/settings/pick-file', {})).status, 501);
    const device = (await g.api('POST', '/devices/agent/tokens')).body.token;
    assert.equal((await g.api('POST', '/settings/pick-file', {}, { as: device })).status, 403, 'hub only');

    for (const [value, match] of [
      ['', /No screening prompt is selected/],
      ['   ', /No screening prompt is selected/],
      ['relative/prompt.md', /must be 'default' or a full path/],
      [path.join(dir, 'missing.md'), /file not found/],
      [dir, /folder, not a file/],
      [emptyFile, /empty/],
    ]) {
      const bad = await g.api('POST', '/settings', { rule: 'screening.promptFile', scope: 'global', value });
      assert.equal(bad.status, 400, `${JSON.stringify(value)} -> ${bad.text}`);
      assert.match(bad.text, match);
    }

    const ok = await g.api('POST', '/settings', { rule: 'screening.promptFile', scope: 'global', value: custom });
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.body.effective.value, custom);

    const back = await g.api('POST', '/settings', { rule: 'screening.promptFile', scope: 'global', value: 'default' });
    assert.equal(back.status, 200, back.text);
    assert.equal(back.body.effective.value, 'default');

    // Deleting the custom file after switching back blocks Undo from restoring an unreadable prompt.
    fs.unlinkSync(custom);
    const undo = await g.api('POST', '/settings/revert', { id: back.body.change.id });
    assert.equal(undo.status, 400, undo.text);
    assert.match(undo.text, /file not found/);
  } finally {
    await g.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

