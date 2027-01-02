// The studios feature: the call guard (fail fast, what is known, strikes, re-checks) and Start Page windows, against
// fake machines behind the real Router; which window is which process, whose it is and which multi-client test it belongs
// to (src/features/studios/identity.js, resolveStudios), from process lists as a Mac and a Windows PC give them; and the
// same through one whole gateway with a Mac's windows: list_roblox_studios, gateway_status, the Devices page and the
// unused test copies' sweep. Nothing touches a real machine.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { McpError, ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { Router } from '../src/core/router.js';
import { createFeature } from '../src/features/studios/index.js';
import { claimsProcess, describeUnknownStudio, formatDuration, identifyStudios, nameUnpublishedStudios, parseProcessRole, placeFromListedName, resolveStudios } from '../src/features/studios/identity.js';
import { playTestsOf } from '../src/features/launch/processMatch.js';
import { parseMacProcesses } from '../src/machines/hosts/mac.js';
import { parseWindowsProcesses } from '../src/machines/hosts/windows.js';
import { HEALTH_QUARANTINE_RECHECK_MS } from '../src/constants/health.js';
import { STUDIO_LAUNCH_START_PAGE_SETTLE_MS } from '../src/constants/launches.js';
import { appMachine, mockMachine, startGateway, textOf, tmpDir } from './helpers.mjs';

globalThis.location = /** @type {*} */ ({ hash: '', pathname: '/', search: '', origin: 'http://127.0.0.1:1', port: '1' });
globalThis.sessionStorage = /** @type {*} */ ({ getItem: () => null, setItem: () => {} });
globalThis.history = /** @type {*} */ ({ replaceState: () => {} });
const D = await import('../dashboard/views/devices.js');

const text = (value, isError = false) => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }], isError });
const timeout = () => new McpError(ErrorCode.RequestTimeout, 'Request timed out');
const STUDIO_TOOLS = ['list_roblox_studios', 'get_studio_state', 'execute_luau', 'echo'];

/**
 * A machine whose Studio MCP server is a function: studios are {id, name?,
 * place?, stuck?, mode?}; place is the report LUAU place-info returns.
 */
function fakeBackend(id, studios, { remote = false } = {}) {
  const b = {
    id, label: `${id} label`, enabled: true, state: 'connected', remote, generation: 0, restarts: [], calls: [],
    studios,
    tools: STUDIO_TOOLS.map((name) => ({ name, inputSchema: { type: 'object', properties: name === 'list_roblox_studios' ? {} : { studio_id: { type: 'string' } } } })),
    async call(tool, args) {
      b.calls.push({ tool, args });
      if (tool === 'list_roblox_studios') return text({ studios: b.studios.map((s) => ({ id: s.id, ...(s.name !== undefined ? { name: s.name } : {}) })) });
      const s = b.studios.find((x) => x.id === args.studio_id);
      if (!s) return text(`Studio ${args.studio_id} not found`, true);
      if (s.stuck) throw timeout();
      if (tool === 'get_studio_state') return text(`- Current Studio Mode: ${s.mode ?? 'Edit'}\n- Available DataModels: ${s.mode === 'Play' ? 'Client, Server' : 'Edit'}`);
      if (tool === 'execute_luau' && s.noPlaceOpen) return text('Place is not open', true);
      if (tool === 'execute_luau' && String(args.code).includes('gateway:place-info')) return s.place ? text(JSON.stringify(s.place)) : text('PLACE_ERROR: no place');
      return text({ ran: tool, studio: s.id });
    },
    async answersPing() { return true; },
    async restartIfSilent() { return 'answers'; },
    async restart(reason) { b.restarts.push(reason); return true; },
    async connect() { return true; },
    summary() { return { name: id }; },
  };
  return b;
}

const place = (placeId, name = `Place ${placeId}`) => ({ placeId, universeId: placeId * 10, creatorId: 7, creatorType: 'User', name });

function fakeClock(start = 1_700_000_000_000) {
  let t = start;
  let timers = [];
  return {
    now: () => t,
    set: (v) => { t = v; },
    setTimer(fn, ms) { const h = { at: t + ms, fn }; timers.push(h); return h; },
    clearTimer(h) { timers = timers.filter((x) => x !== h); },
    async advance(ms) {
      const end = t + ms;
      for (;;) {
        const due = timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        timers = timers.filter((x) => x !== due);
        t = due.at;
        due.fn();
        for (let i = 0; i < 20; i++) await Promise.resolve();
      }
      t = end;
    },
  };
}

function setup(backends, { deps = {} } = {}) {
  const rules = createRegistry();
  const activity = new Activity(rules);
  const router = new Router({ rules, activity, backends, mode: 'full' });
  const clock = fakeClock();
  const feature = createFeature({ rules, activity, router, machines: router.backends, deps: { clock, ...deps } });
  // fresh: each list asks the machines now, as these cases change them between lists.
  const list = async () => JSON.parse(textOf(await feature.tools[0].handler({ fresh: true })));
  const decisions = (reason) => activity.list().filter((e) => e.kind === 'decision' && (e.rule === reason || e.constant === reason));
  return { clock, studios: feature.studios, list, decisions };
}

test('guardCall: two timeouts quarantine a Studio; calls then fail fast, get_studio_state answers from what is known, and a re-check lifts it', async () => {
  const pc = fakeBackend('pc', [{ id: 'a', name: 'A', place: place(1) }, { id: 'b', name: 'B', place: place(2) }]);
  const s = setup([pc]);
  await s.list();
  const t = s.studios.parse('pc:a');
  const send = () => pc.call('echo', { studio_id: 'a' });
  pc.studios[0].stuck = true;
  await assert.rejects(s.studios.guardCall(t, 'echo', 1000, send), /timed out/);
  assert.equal(s.studios.markedText('pc:a'), ' It is now marked unresponsive and is being re-checked.');
  assert.equal(s.studios.status('pc:a'), 'unresponsive');
  await assert.rejects(s.studios.guardCall(t, 'echo', 1000, send), /timed out/);
  assert.equal(s.studios.isQuarantined('pc:a'), true);
  assert.equal(s.studios.markedText('pc:a'), ' It is now quarantined: further calls to it fail fast until it answers again.');

  const before = pc.calls.length;
  const fast = await s.studios.guardCall(t, 'echo', 1000, send);
  assert.equal(pc.calls.length, before, 'nothing was sent');
  assert.equal(fast.isError, true);
  assert.match(textOf(fast), /^Studio pc:a is not responding: likely loading, a modal dialog, or a busy main thread \(unresponsive since .*; last error: .*Request timed out\)\. Quarantined until .*rejoins by itself as soon as it answers\. The call was not sent\..*\(fixed in code: health\.HEALTH_QUARANTINE_AFTER\)$/s);
  const state = await s.studios.guardCall(t, 'get_studio_state', 1000, send);
  assert.match(textOf(state), /^- Current Studio Mode: Unknown \(not responding\)\n- Available DataModels: none\nStudio pc:a is connected \(listed by machine 'pc''s Studio MCP server since /);
  assert.equal(s.decisions('health.HEALTH_QUARANTINE_AFTER').filter((d) => d.action === 'refuse').length, 1);

  // The list shows it unresponsive, with its last place marked stale and the note.
  const row = (await s.list()).studios.find((r) => r.target_studio_id === 'pc:a');
  assert.equal(row.state, 'unresponsive');
  assert.equal(row.place.stale, true);
  assert.ok(row.quarantinedUntil && row.since && row.listedSince);
  assert.match(row.note, /Connected but not answering/);

  // Its other Studio too: the machine is left as it is, for a restart would end whatever still runs there (2026-12-07).
  pc.studios[1].stuck = true;
  for (let i = 0; i < 2; i++) await assert.rejects(s.studios.guardCall(s.studios.parse('pc:b'), 'echo', 1000, () => pc.call('echo', { studio_id: 'b' })), /timed out/);
  assert.equal(s.studios.isQuarantined('pc:b'), true);
  assert.deepEqual(pc.restarts, []);

  // It answers again: the background re-check lists it, asks its state, and lifts the quarantine.
  pc.studios[0].stuck = false;
  await s.clock.advance(HEALTH_QUARANTINE_RECHECK_MS);
  assert.equal(s.studios.isQuarantined('pc:a'), false);
  assert.equal(s.studios.status('pc:a'), 'idle');
  assert.equal(s.studios.isQuarantined('pc:b'), true, 'the other one still does not answer');
  assert.deepEqual(pc.restarts, []);
});

test('a Studio still loading: the place read and its re-checks go unanswered, and the first call somebody makes is sent, not refused', async () => {
  const pc = fakeBackend('pc', [{ id: 'a', name: 'A', place: place(1), stuck: true }]);
  const s = setup([pc]);
  await s.list();
  await s.clock.advance(HEALTH_QUARANTINE_RECHECK_MS);
  assert.ok(pc.calls.filter((c) => c.tool === 'get_studio_state').length >= 2, 'it was re-checked');
  assert.equal(s.studios.status('pc:a'), 'unresponsive');
  assert.deepEqual(s.studios.stuckStudios().map((x) => x.targetStudioId), ['pc:a']);
  const reads = () => pc.calls.filter((c) => c.tool === 'execute_luau').length;
  const before = reads();
  await s.list();
  assert.equal(reads(), before, 'no place read is piled onto it');

  // A test copy's code sync: sent while the place is still loading, answered once it has loaded.
  let loaded = () => {};
  const loading = new Promise((resolve) => { loaded = () => resolve(undefined); });
  const sync = s.studios.guardCall(s.studios.parse('pc:a'), 'execute_luau', 80_000, async () => { await loading; return text('synced'); });
  await s.clock.advance(HEALTH_QUARANTINE_RECHECK_MS * 2);
  assert.equal(s.studios.isQuarantined('pc:a'), false);
  pc.studios[0].stuck = false;
  loaded();
  assert.equal(textOf(await sync), 'synced');
  assert.equal(s.studios.status('pc:a'), 'idle');
});

test('STUDIO_LAUNCH_START_PAGE_HOLDS_NO_PLACE: startPageWindowOfProcess names a process\'s window only while it answers "Place is not open"', async () => {
  const pc = fakeBackend('pc', [{ id: 'sp', name: 'map place (placeId: 111)', place: place(111, 'map place') }]);
  const launchedAt = Date.UTC(2026, 11, 12, 9, 57);
  const s = setup([pc], {
    deps: {
      // The window the gateway launched for place 111: its process still names the place on its command line.
      listStudioProcesses: async () => [{ pid: 63, placeId: 111, commandLine: 'RobloxStudioBeta.exe -task EditPlace -placeId 111', title: 'Roblox Studio', age: 600 }],
      hooks: { openedAs: (id) => (id === 'pc:sp' ? { launched: true, pid: 63, launchedAt, place: { place_id: 111 } } : null) },
    },
  });
  s.clock.set(launchedAt + 600_000);
  await s.list();
  assert.equal(await s.studios.startPageWindowOfProcess('pc', 63), null, 'its place is open');
  pc.studios.find((x) => x.id === 'sp').noPlaceOpen = true;
  assert.equal(await s.studios.startPageWindowOfProcess('pc', 63), 'pc:sp', 'the place closed: on its Start Page');
  assert.equal(await s.studios.startPageWindowOfProcess('pc', 64), null, 'another process');
  assert.equal(await s.studios.startPageWindowOfProcess('mac', 63), null, 'another machine');
});

test('STUDIO_LAUNCH_START_PAGE_SETTLE_MS: startPageWindow finds a window listed since a launch that keeps answering "Place is not open"', async () => {
  const pc = fakeBackend('pc', [{ id: 'old', noPlaceOpen: true }, { id: 'harbor', name: 'Hollow Game', place: place(111, 'Hollow Game') }]);
  // 70 is the launch; 71 is another home screen that came up later (e.g. opened by a person).
  const s = setup([pc], { deps: { listStudioProcesses: async () => [{ pid: 70, age: 5 }, { pid: 71, age: 5 }], hooks: { openedAs: (id) => ({ 'pc:sp': { launched: true, pid: 70 }, 'pc:other': { launched: true, pid: 71 } })[id] ?? null } } });
  await s.list();
  await s.clock.advance(1000);
  const launchedAt = s.clock.now();
  pc.studios.push({ id: 'copy', name: 'harbor-20261205-120000.v3.rbxl' }, { id: 'other', noPlaceOpen: true }, { id: 'sp' });
  await s.list();
  assert.equal(await s.studios.startPageWindow('pc', launchedAt, 70), null, 'too new to tell from a copy still loading');
  await s.clock.advance(STUDIO_LAUNCH_START_PAGE_SETTLE_MS);
  assert.equal(await s.studios.startPageWindow('pc', launchedAt, 70), null, 'it answers with a place, and the other home screen is not this launch\'s');
  pc.studios.find((x) => x.id === 'sp').noPlaceOpen = true;
  assert.equal(await s.studios.startPageWindow('pc', launchedAt, 70), 'pc:sp', 'a window on the Start Page since the launch');
  assert.equal(await s.studios.startPageWindow('pc', s.clock.now(), 70), null, 'never one listed before the launch (the user’s own Start Page)');
  // PLAYTESTS_ONLY_GATEWAY_WINDOWS: agents are told plainly a Start Page window is no copy, and Play there is refused.
  const out = await s.list();
  assert.equal(out.studios.find((x) => x.target_studio_id === 'pc:old').startPage, true);
  assert.match(out.notes['startPage: true'], /^Studio on its Start Page: no place is open, so it is no test copy/);
  assert.equal(s.studios.ownerOf('pc:old'), 'startPage');
  assert.equal(s.studios.ownerOf('pc:harbor'), 'user');
  assert.equal(s.studios.ownerOf('pc:nope'), 'unknown');
});

// ------------------------------------------------------------------ which window is which process

test('identity: a Studio nobody can ask is matched to its process by elimination', () => {
  const studios = [
    { target_studio_id: 'pc:known', placeId: 111, names: ['Hollow Game'] },
    { target_studio_id: 'pc:mystery', names: [] },
  ];
  const processes = [
    { pid: 1, title: 'Hollow Game - Roblox Studio', placeId: 111, age: 30 },
    { pid: 2, title: 'Obby.rbxl - Roblox Studio', file: 'C:\\Games\\Obby.rbxl', age: 4000 },
  ];
  const ids = identifyStudios(studios, processes);
  assert.deepEqual(ids.get('pc:mystery'), { pid: 2, title: 'Obby.rbxl - Roblox Studio', file: 'C:\\Games\\Obby.rbxl', processUptimeSeconds: 4000 });
  assert.equal(ids.has('pc:known'), false);
  assert.equal(describeUnknownStudio({ unresponsive: true, identity: ids.get('pc:mystery'), listedForSeconds: 75 }), 'Unresponsive Studio (pid 2 "Obby.rbxl - Roblox Studio" Obby.rbxl up 1h6m, listed for 1m)');
  assert.equal(describeUnknownStudio({ unresponsive: false, identity: null, listedForSeconds: null }), 'Unidentified Studio');
  // Two unknowns and two processes left: candidates, not a guess.
  const two = identifyStudios([{ target_studio_id: 'pc:a' }, { target_studio_id: 'pc:b' }], processes);
  assert.equal(two.get('pc:a').candidates.length, 2);
  // An unpublished place is named after its file.
  const names = nameUnpublishedStudios([{ target_studio_id: 'pc:known', placeId: 111, names: ['Hollow Game'] }, { target_studio_id: 'pc:u', unpublished: true }], processes);
  assert.equal(names.get('pc:u'), 'Obby.rbxl');
  assert.deepEqual(placeFromListedName('Hollow Game (placeId: 42)'), { placeId: 42, file: null });
  assert.deepEqual(placeFromListedName('C:\\x\\Obby.rbxlx'), { placeId: null, file: 'Obby.rbxlx' });
  assert.deepEqual([formatDuration(5), formatDuration(600), formatDuration(7200), formatDuration(90000)], ['5s', '10m', '2h', '1d1h']);
});

const COPY1 = '/Users/alex/.rag/places/jungle-base-20261205-102028.v3.rbxl';
const COPY2 = '/Users/alex/.rag/places/jungle-base-20261205-101706.v3.rbxl';

const MAC_PS = [
  ' 6553 01-06:24:32 /Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio -userid 10000000001 -parentPid 98316 -parentSessionGuid 01257cc7-e4fe-46a3-bdde-961fccff7ee4 -baseUrl https://www.roblox.com/ -channel production',
  '98316 01-07:11:33 /Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio -protocolString roblox-studio:1+launchmode:edit+task:EditPlace+placeId:10000000000003+universeId:10000000011 -protocolHandlerLaunch',
  `35945       02:04 /Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio -task EditFile -localPlaceFile ${COPY1}`,
  `34875       02:07 /Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio -task EditFile -localPlaceFile ${COPY2}`,
  `35153       01:38 /Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio -task StartServer -editpid 34875 -numTestServerPlayersUponStartup 2 -port 0 -universeId 0 -creatorId 0 -placeId 0 -studiotestservicemode -localProjectFile ${COPY2} -userid 10000000001 -parentPid 34875 -instanceId StudioServer -playTestSessionGuid 0c7515c5-f00e-4130-83af-231cc6f00e79`,
  `35201       01:27 /Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio -numTestServerPlayersUponStartup 2 -editpid 34875 -task StartClient -port 62264 -placeId 0 -universeId 0 -studiotestservicemode -localProjectFile ${COPY2} -userid 10000000001 -parentPid 35153 -instanceId StudioPlayer_0 -playTestSessionGuid 0c7515c5-f00e-4130-83af-231cc6f00e79`,
  `35208       01:26 /Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio -numTestServerPlayersUponStartup 2 -editpid 34875 -task StartClient -port 62264 -placeId 0 -universeId 0 -studiotestservicemode -localProjectFile ${COPY2} -userid 10000000001 -parentPid 35153 -instanceId StudioPlayer_1 -playTestSessionGuid 0c7515c5-f00e-4130-83af-231cc6f00e79`,
].join('\n');

test("playTestsOf groups a test's server and clients under the Edit Studio that started it, as ps lists them", () => {
  assert.deepEqual(playTestsOf(parseMacProcesses(MAC_PS)).map((t) => [t.editPid, t.studios]), [[34875, 3]]);
  const line = (pid, commandLine) => ({ pid, commandLine });
  assert.deepEqual(playTestsOf([
    line(1, 'x -task StartServer -editpid 10'), line(2, 'x -task StartServer -editpid 20'),
    line(3, 'x -task StartClient -parentPid 1'), line(4, 'x -task StartClient -editpid 20'), line(5, 'x -task StartClient -editpid 20'),
    line(6, 'x -task StartClient -playTestSessionGuid abc-1'), line(7, 'x -task EditFile'),
  ]).map((t) => [t.editPid, t.studios]), [[10, 2], [20, 3], [null, 1]], 'two tests at once, and a client whose server is gone');
});

test('parseProcessRole reads StartServer, StartClient (StudioPlayer_N), EditFile, EditPlace and Start Page on Mac and Windows', () => {
  const procs = parseMacProcesses(MAC_PS);
  const byPid = Object.fromEntries(procs.map((p) => [p.pid, p]));

  assert.deepEqual(parseProcessRole(byPid[35153]), {
    role: 'server', editPid: 34875, parentPid: 34875, playerNumber: null, sessionGuid: '0c7515c5-f00e-4130-83af-231cc6f00e79', startPage: false,
  });
  assert.deepEqual(parseProcessRole(byPid[35201]), {
    role: 'client', editPid: 34875, parentPid: 35153, playerNumber: 1, sessionGuid: '0c7515c5-f00e-4130-83af-231cc6f00e79', startPage: false,
  });
  assert.deepEqual(parseProcessRole(byPid[35208]), {
    role: 'client', editPid: 34875, parentPid: 35153, playerNumber: 2, sessionGuid: '0c7515c5-f00e-4130-83af-231cc6f00e79', startPage: false,
  });
  assert.equal(parseProcessRole(byPid[34875]).role, 'edit');
  assert.equal(parseProcessRole(byPid[98316]).role, 'edit');
  assert.deepEqual(parseProcessRole(byPid[6553]), {
    role: null, editPid: null, parentPid: 98316, playerNumber: null, sessionGuid: null, startPage: true,
  });

  // Windows process list with quoted paths and StartServer/StartClient arguments.
  const winJson = JSON.stringify([
    { pid: 400, age: 90, session: 1, title: 'Server - Roblox Studio', commandLine: '"C:\\Roblox\\RobloxStudioBeta.exe" -task StartServer -editpid 300 -localProjectFile "C:\\Users\\me\\AppData\\Local\\RAG\\places\\harbor-20261205-101706.v3.rbxl" -instanceId StudioServer -playTestSessionGuid aaaa-bbbb' },
    { pid: 401, age: 85, session: 1, title: 'Player1 - Roblox Studio', commandLine: '"C:\\Roblox\\RobloxStudioBeta.exe" -task StartClient -editpid 300 -parentPid 400 -localProjectFile "C:\\Users\\me\\AppData\\Local\\RAG\\places\\harbor-20261205-101706.v3.rbxl" -instanceId StudioPlayer_0 -playTestSessionGuid aaaa-bbbb' },
  ]);
  const winProcs = parseWindowsProcesses(`GATEWAY_JSON:${winJson}`);
  assert.equal(parseProcessRole(winProcs[0]).role, 'server');
  assert.equal(parseProcessRole(winProcs[0]).editPid, 300);
  assert.equal(parseProcessRole(winProcs[1]).role, 'client');
  assert.equal(parseProcessRole(winProcs[1]).playerNumber, 1);

  // Edit Studio must NOT claim StartServer/StartClient children even though they share -localProjectFile.
  assert.equal(claimsProcess({ target_studio_id: 'agent:copy', file: 'jungle-base-20261205-101706.v3.rbxl' }, byPid[34875]), true);
  assert.equal(claimsProcess({ target_studio_id: 'agent:copy', file: 'jungle-base-20261205-101706.v3.rbxl' }, byPid[35153]), false);
  assert.equal(claimsProcess({ target_studio_id: 'agent:copy', file: 'jungle-base-20261205-101706.v3.rbxl' }, byPid[35201]), false);
  assert.equal(claimsProcess({ target_studio_id: 'agent:srv', file: 'jungle-base-20261205-101706.v3.rbxl', playSessionRole: 'server' }, byPid[35153]), true);
});

test('resolveStudios ties every Mac Studio to its exact PID, owner, parent copy and readable name', () => {
  const procs = parseMacProcesses(MAC_PS);
  const studios = [
    { target_studio_id: 'agent:84261289', listedName: null, noPlaceOpen: true, listedForSeconds: 1300 },
    { target_studio_id: 'agent:d3b2df53', listedName: "mainaccount's Place (placeId: 10000000000003)", placeId: 10000000000003, placeName: 'Place1', hadEdit: true },
    { target_studio_id: 'agent:7466fdc2', listedName: 'jungle-base-20261205-102028.v3.rbxl', unpublished: true, hadEdit: true, testCopy: { target: 'agent:7466fdc2', file: COPY1, pid: 35945, purpose: 'run_playtest Jungle Base' } },
    { target_studio_id: 'agent:dd34d7c7', listedName: 'jungle-base-20261205-101706.v3.rbxl', unpublished: true, hadEdit: true, testCopy: { target: 'agent:dd34d7c7', file: COPY2, pid: 34875, purpose: 'CarPackOnline 2-client feel' } },
    { target_studio_id: 'agent:d0c5bdc2', listedName: null, reportedName: 'Server', unpublished: true, runContext: 'server', listedForSeconds: 80 },
    { target_studio_id: 'agent:1aad7e16', listedName: null, reportedName: 'Game', unpublished: true, runContext: 'client', localPlayer: 'Player1', listedForSeconds: 70 },
    { target_studio_id: 'agent:416442ca', listedName: null, reportedName: 'Game', unpublished: true, runContext: 'client', localPlayer: 'Player2', listedForSeconds: 69 },
  ];
  const res = resolveStudios(studios, procs);

  assert.equal(res.get('agent:d3b2df53').owner, 'user');
  assert.equal(res.get('agent:d3b2df53').pid, 98316);
  assert.equal(res.get('agent:d3b2df53').displayName, "mainaccount's Place");

  assert.equal(res.get('agent:84261289').owner, 'startPage');
  assert.equal(res.get('agent:84261289').pid, 6553);
  assert.equal(res.get('agent:84261289').displayName, 'Studio Start Page');
  assert.equal(res.get('agent:84261289').agentName, 'Studio Start Page');

  assert.equal(res.get('agent:7466fdc2').owner, 'testCopy');
  assert.equal(res.get('agent:7466fdc2').pid, 35945);
  assert.equal(res.get('agent:dd34d7c7').owner, 'testCopy');
  assert.equal(res.get('agent:dd34d7c7').pid, 34875);

  const srv = res.get('agent:d0c5bdc2');
  assert.equal(srv.owner, 'playSession');
  assert.equal(srv.pid, 35153);
  assert.equal(srv.displayName, 'CarPackOnline 2-client feel (Server)');
  assert.equal(srv.playSession.role, 'server');
  assert.equal(srv.playSession.parentStudioId, 'agent:dd34d7c7');
  assert.equal(srv.playSession.parentTestCopy, 'agent:dd34d7c7');

  const p1 = res.get('agent:1aad7e16');
  assert.equal(p1.owner, 'playSession');
  assert.equal(p1.pid, 35201);
  assert.equal(p1.displayName, 'CarPackOnline 2-client feel (Player 1)');
  assert.equal(p1.playSession.playerNumber, 1);
  assert.equal(p1.playSession.parentTestCopy, 'agent:dd34d7c7');

  const p2 = res.get('agent:416442ca');
  assert.equal(p2.owner, 'playSession');
  assert.equal(p2.pid, 35208);
  assert.equal(p2.displayName, 'CarPackOnline 2-client feel (Player 2)');
  assert.equal(p2.playSession.playerNumber, 2);
  assert.equal(p2.playSession.parentTestCopy, 'agent:dd34d7c7');
});

test('a Start Page window never gets the process of a Studio started after it was listed', () => {
  const listedAt = 10_000_000;
  // A place that never opened left the first Studio on its Start Page: its command line still names the place.
  const stuck = { pid: 501, age: 36_000, placeId: 111, commandLine: 'RobloxStudio -task EditPlace -placeId 111' };
  const started = { pid: 502, age: 4, placeId: null, file: null, commandLine: 'RobloxStudio' };
  const older = { target_studio_id: 'mac:older', listedName: null, noPlaceOpen: true, firstSeenAt: listedAt - 3_600_000 };
  const newer = { target_studio_id: 'mac:newer', listedName: null, noPlaceOpen: true, firstSeenAt: listedAt - 1000 };
  const pids = (studios, procs, o = { listedAt }) => { const res = resolveStudios(studios, procs, o); return studios.map((s) => res.get(s.target_studio_id).pid); };

  assert.deepEqual(pids([older], [stuck, started]), [null], 'the new Studio is not listed yet: the older window is not it');
  assert.deepEqual(pids([older, newer], [stuck, started]), [null, 502], 'once it is, the new window is the new Studio');
  // Ages come in whole seconds, from a list that took a moment: a window listed just before its Studio seems to have started is still its.
  assert.deepEqual(pids([{ ...older, firstSeenAt: listedAt - 6000 }], [started]), [502]);
  // Two that could each be either are left unnamed, and with no time to go by one window and one process are still a pair.
  assert.deepEqual(pids([newer, { ...newer, target_studio_id: 'mac:third' }], [started, { ...started, pid: 503 }]), [null, null]);
  assert.deepEqual(pids([older], [started], {}), [502]);
});

test('an empty Studio left open does not keep the next ones from being told apart', () => {
  const listedAt = 10_000_000;
  const proc = (pid, age, extra = {}) => ({ pid, age, placeId: null, file: null, commandLine: 'RobloxStudio', ...extra });
  const win = (id, secondsAgo) => ({ target_studio_id: `mac:${id}`, listedName: null, noPlaceOpen: true, firstSeenAt: listedAt - secondsAgo * 1000 });
  const pids = (studios, procs) => { const res = resolveStudios(studios, procs, { listedAt }); return studios.map((s) => res.get(s.target_studio_id).pid); };

  // Studio updated itself and came back under a pid the gateway never started: that window can only be that process, so the new one is the other.
  assert.deepEqual(pids([win('left', 3900), win('new', 10)], [proc(501, 3942), proc(502, 20)]), [501, 502]);
  assert.deepEqual(pids([win('new', 10), win('left', 3900)], [proc(502, 20), proc(501, 3942)]), [502, 501], 'in any order');
  assert.deepEqual(pids([win('a', 900), win('b', 600), win('c', 10)], [proc(501, 910), proc(502, 610), proc(503, 20)]), [501, 502, 503], 'one after another');
  // Two older ones that could each be either stay unnamed, but those two processes are theirs: the new one is told by what is left.
  const twoOld = [proc(501, 910), proc(502, 905)];
  assert.deepEqual(pids([win('a', 600), win('b', 600), win('c', 10)], [...twoOld, proc(503, 20)]), [null, null, 503]);
  assert.deepEqual(pids([win('c', 10), win('b', 600), win('a', 600)], [proc(503, 20), ...twoOld]), [503, null, null], 'in any order');
  assert.deepEqual(pids([win('a', 600), win('b', 600), win('c', 100), win('d', 10)], [...twoOld, proc(503, 110), proc(504, 20)]), [null, null, 503, 504], 'and the next one after it');
  // Before the new one's window is listed, its process is nobody's.
  assert.deepEqual(pids([win('a', 600), win('b', 600)], [...twoOld, proc(503, 20)]), [null, null]);
  // One of the two old ones has no window (its tool link never came back): the new window may be that one.
  assert.deepEqual(pids([win('a', 600), win('c', 10)], [...twoOld, proc(503, 20)]), [null, null]);
  // More windows than processes they can be: something is not listed, so nothing is worked out from them.
  assert.deepEqual(pids([win('a', 600), win('b', 600), win('b2', 600), win('c', 10)], [...twoOld, proc(503, 20)]), [null, null, null, null]);
  // A Studio whose place never opened may be any of these windows: again no working out.
  assert.deepEqual(pids([win('a', 600), win('b', 600), win('c', 10)], [proc(500, 950, { placeId: 111 }), ...twoOld, proc(503, 20)]), [null, null, null]);
  // Two windows that could only be the same process: neither is it for sure.
  assert.deepEqual(pids([win('a', 600), win('b', 500), win('c', 10)], [proc(501, 910), proc(502, 20)]), [null, null, null]);
  // A Studio whose place never opened is on its Start Page too, and any of these windows may be it: no working out from the others.
  assert.deepEqual(pids([win('stuck', 900), win('new', 10)], [proc(500, 950, { placeId: 111 }), proc(501, 920), proc(502, 20)]), [null, null]);
});

test('resolveStudios distinguishes open_place agent windows, orphaned copy files, and truly unknown windows from user Studios', () => {
  const res = resolveStudios([
    { target_studio_id: 'mac:opened', listedName: 'Hollow Game (placeId: 111)', placeId: 111, placeName: 'Hollow Game', openedAs: { launched: true, pid: 500, placeId: 111 } },
    { target_studio_id: 'mac:orphan-copy', listedName: 'harbor-20261205-100000.v3.rbxl', unpublished: true },
    { target_studio_id: 'mac:young', listedName: null, listedForSeconds: 5 },
    { target_studio_id: 'mac:mystery', listedName: null, listedForSeconds: 120 },
  ], [
    { pid: 500, placeId: 111, age: 40 },
    { pid: 501, file: '/Users/alex/.rag/places/harbor-20261205-100000.v3.rbxl', age: 200 },
  ]);
  assert.equal(res.get('mac:opened').owner, 'agent');
  assert.equal(res.get('mac:opened').pid, 500);
  assert.equal(res.get('mac:orphan-copy').owner, 'agent', 'a test-copy file is never Alex\'s own Studio');
  assert.equal(res.get('mac:orphan-copy').pid, 501);
  assert.equal(res.get('mac:young').owner, 'unknown');
  assert.equal(res.get('mac:young').displayName, 'Opening Studio');
  assert.equal(res.get('mac:mystery').owner, 'unknown');
  assert.equal(res.get('mac:mystery').displayName, 'Unidentified Studio');
});

test("STUDIO_CLOSE_MATCH_BY_LOG: the window panel finds a Windows PC's Studio through its app (no titles, empty command lines) by its own log", async () => {
  const LATE = 100000000000001;
  const BRANCH = 100000000000002;
  const pc = fakeBackend('igloo', [{ id: 'late', name: 'its too soon for that', place: place(LATE) }, { id: 'branch', name: 'Jungle Base', place: place(BRANCH) }], { remote: true });
  const procs = [{ pid: 18420, age: 138629, title: null, placeId: null, file: null }, { pid: 40212, age: 95840, title: null, placeId: null, file: null }];
  const s = setup([pc], {
    deps: {
      listStudioProcesses: async () => procs,
      withLogPlaces: async (_machine, list) => ({ procs: list.map((p) => ({ ...p, placeId: p.pid === 18420 ? LATE : BRANCH, placeFrom: 'log' })), logProblem: null }),
    },
  });
  await s.list();
  // Let the place reads land.
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  await s.list();
  assert.deepEqual(await s.studios.processOf('igloo:late'), { pid: 18420, age: 138629, placeId: LATE, file: null });
  assert.deepEqual(await s.studios.processOf('igloo:branch'), { pid: 40212, age: 95840, placeId: BRANCH, file: null });
});

// ------------------------------------------------------------------ one whole gateway with a Mac's windows

/** Two test copies, one of them (copy2) with a multi-client test's server and players. @type {Awaited<ReturnType<typeof startGateway>>} */
let g;
/** The processes ended on the Mac. @type {number[]} */
const stopped = [];
/** How far the gateway's clock is ahead of the real one. */
let ahead = 0;
before(async () => {
  const macProcs = parseMacProcesses(MAC_PS);
  const macHost = {
    os: 'mac', remote: true,
    listStudioProcesses: async () => macProcs.filter((p) => !stopped.includes(p.pid)),
    fileExists: async () => true,
    launch: async () => ({ pid: null }),
    stopStudio: async (/** @type {number} */ pid) => { stopped.push(pid); },
    writePlace: async () => ({ path: COPY1 }),
    scanSignIn: async () => 'GATEWAY_JSON:true',
  };
  const dataDir = fs.mkdtempSync(path.join(tmpDir(), 'id-e2e-'));
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  fs.writeFileSync(path.join(dataDir, 'launches.json'), JSON.stringify({
    records: [
      { key: `agent|file:${COPY1}`, machine: 'agent', place: { file: COPY1 }, launched: true, pid: 35945, launchedAt: nowMs - 120000, outcome: 'connected', testCopy: true, outcomeAt: nowMs - 110000, targetStudioId: 'agent:copy1', name: 'jungle-base-20261205-102028.v3.rbxl' },
      { key: `agent|file:${COPY2}`, machine: 'agent', place: { file: COPY2 }, launched: true, pid: 34875, launchedAt: nowMs - 125000, outcome: 'connected', testCopy: true, outcomeAt: nowMs - 115000, targetStudioId: 'agent:copy2', name: 'jungle-base-20261205-101706.v3.rbxl' },
    ],
  }));
  fs.writeFileSync(path.join(dataDir, 'test-copies.json'), JSON.stringify({
    copies: [
      { machine: 'agent', file: COPY1, target: 'agent:copy1', pid: 35945, placeId: '100000000000002', project: 'Jungle Base', purpose: 'run_playtest Jungle Base', openedAt: nowIso, lastUsedAt: nowIso, opened: true },
      { machine: 'agent', file: COPY2, target: 'agent:copy2', pid: 34875, placeId: '100000000000002', project: 'Jungle Base', purpose: 'CarPackOnline 2-client feel', openedAt: nowIso, lastUsedAt: nowIso, opened: true },
    ],
  }));

  const macStudios = [
    { id: 'start1', noPlaceOpen: true },
    { id: 'place1', name: "mainaccount's Place (placeId: 10000000000003)" },
    { id: 'copy1', name: 'jungle-base-20261205-102028.v3.rbxl' },
    { id: 'copy2', name: 'jungle-base-20261205-101706.v3.rbxl' },
    { id: 'srv1', mode: 'Play', datamodels: ['Server'] },
    { id: 'cli1', mode: 'Play', datamodels: ['Client'] },
    { id: 'cli2', mode: 'Play', datamodels: ['Client'] },
  ];
  const macPlaces = {
    place1: { placeId: 10000000000003, universeId: 10000000011, creatorId: 10000000001, creatorType: 'User', name: 'Place1', isEdit: true },
    copy1: { placeId: 0, universeId: 0, creatorId: 0, creatorType: 'User', name: 'jungle-base-20261205-102028.v3.rbxl', isEdit: true },
    copy2: { placeId: 0, universeId: 0, creatorId: 0, creatorType: 'User', name: 'jungle-base-20261205-101706.v3.rbxl', isEdit: true },
    srv1: { placeId: 0, universeId: 0, creatorId: 0, creatorType: 'User', name: 'Server', isEdit: false, isServer: true, isClient: false, isRunning: true },
    cli1: { placeId: 0, universeId: 0, creatorId: 0, creatorType: 'User', name: 'Game', isEdit: false, isServer: false, isClient: true, isRunning: true, localPlayer: 'Player1' },
    cli2: { placeId: 0, universeId: 0, creatorId: 0, creatorType: 'User', name: 'Game', isEdit: false, isServer: false, isClient: true, isRunning: true, localPlayer: 'Player2' },
  };
  g = await startGateway([
    mockMachine('win', { MOCK_STUDIOS: '[]' }),
    appMachine('agent', { MOCK_STUDIOS: JSON.stringify(macStudios), MOCK_PLACES: JSON.stringify(macPlaces) }, { label: "Alex's MacBook", placeHost: macHost }),
  ], {
    dataDir, mode: 'full',
    values: [{ rule: 'machines.mode', scope: 'machine', target: 'agent', value: 'both' }, { rule: 'testCopies.maxPerMachine', scope: 'machine', target: 'agent', value: 4 }],
    deps: { placeHost: (m) => (m === 'agent' ? macHost : null), now: () => Date.now() + ahead },
  });
});
after(async () => { await g?.close(); });

test('end-to-end: list_roblox_studios, gateway_status and /api/devices-map identify every window and keep play-session IDs targetable', async () => {
  // 1. list_roblox_studios names every window clearly and keeps play-session IDs reachable.
  const listed = JSON.parse(textOf(await g.call('list_roblox_studios', {})));
  const byId = Object.fromEntries(listed.studios.map((s) => [s.target_studio_id, s]));
  assert.equal(byId['agent:start1'].name, 'Studio Start Page');
  assert.equal(byId['agent:start1'].startPage, true);
  assert.equal(byId['agent:start1'].identity.pid, 6553);
  assert.equal(byId['agent:srv1'].name, 'CarPackOnline 2-client feel (Server)');
  assert.deepEqual(byId['agent:srv1'].playSession, { role: 'server', parentStudioId: 'agent:copy2', parentTestCopy: 'agent:copy2', pid: 35153 });
  assert.equal(byId['agent:cli1'].name, 'CarPackOnline 2-client feel (Player 1)');
  assert.equal(byId['agent:cli1'].playSession.playerNumber, 1);
  assert.equal(byId['agent:cli2'].name, 'CarPackOnline 2-client feel (Player 2)');
  assert.equal(byId['agent:cli2'].playSession.playerNumber, 2);
  assert.equal(byId['agent:copy2'].playSessions.length, 3);

  // Agents can still target a play-session DataModel directly.
  const direct = await g.call('execute_luau', { target_studio_id: 'agent:srv1', datamodel_type: 'Server', code: 'return 1', intent: 'Inspect multiplayer server' });
  assert.equal(direct.isError ?? false, false);

  // 2. gateway_status reports the same linked playSessions on the copy.
  const status = JSON.parse(textOf(await g.call('gateway_status', {})));
  const copy2Status = status.testCopies.find((c) => c.target === 'agent:copy2');
  assert.deepEqual(copy2Status.playSessions.map((p) => [p.target_studio_id, p.name, p.pid]), [
    ['agent:srv1', 'CarPackOnline 2-client feel (Server)', 35153],
    ['agent:cli1', 'CarPackOnline 2-client feel (Player 1)', 35201],
    ['agent:cli2', 'CarPackOnline 2-client feel (Player 2)', 35208],
  ]);

  // 3. list_roblox_studios carries the exact PID of every window we own (never "Not found").
  for (const [id, pid] of [['agent:copy1', 35945], ['agent:copy2', 34875], ['agent:srv1', 35153], ['agent:cli1', 35201], ['agent:cli2', 35208], ['agent:start1', 6553], ['agent:place1', 98316]]) {
    assert.equal(byId[id].pid, pid, `${id} must resolve to pid ${pid}`);
  }

  // 4. /api/devices-map + Devices buildModel fold play-session windows into copy2, fix Place1, and show every window Idle.
  const map = (await g.api('GET', '/devices-map')).body;
  const model = D.buildModel(map, Date.now());
  const mac = model.columns.find((c) => c.id === 'agent');
  const winRows = mac.groups.find((gr) => gr.name === 'Studio windows').rows;
  const copyRows = mac.groups.find((gr) => gr.name === 'Tasks').rows;

  assert.deepEqual(winRows.map((r) => [r.name, r.status.word]), [
    ["mainaccount's Place", 'Idle'],
    ['Studio Start Page', 'Idle'],
  ], 'Server, Player 1 and Player 2 never appear under Studio windows; no window says who opened it');
  assert.equal(copyRows.filter((r) => !r.branch).length, 2);
  const carPack = copyRows.find((r) => r.id === 'agent:copy2');
  assert.equal(carPack.name, 'CarPackOnline 2-client feel');
  assert.deepEqual(copyRows.filter((r) => r.opens === 'agent:copy2').map((r) => [r.name, r.status.word]), [['Client 1', 'In Play'], ['Client 2', 'In Play']]);
  assert.equal(map.machines.find((m) => m.id === 'agent').testCopiesOpen, 4, 'the other copy, and 3 for the server and 2 clients');

  const copyFacts = D.studioFacts(map, 'agent:copy2', { now: Date.now(), from: carPack.fromWhere });
  const kv = Object.fromEntries(copyFacts.facts.map((f) => [f.k, f.v]));
  assert.equal(kv.PID, '34875');
  assert.equal(kv.Playtest, 'Server, Client 1, Client 2');
  assert.equal(kv.Place, 'Jungle Base');

  const startFacts = D.studioFacts(map, 'agent:start1', { now: Date.now() });
  assert.equal(startFacts.startPage, true);
  assert.equal(startFacts.facts.find((f) => f.k === 'PID').v, '6553');
  const startActs = D.windowActions(map, 'agent:start1', { control: true, mayPublish: true, now: Date.now() });
  assert.equal(startActs.actions.find((a) => a.key === 'save').off, 'No place is open in this window');
  assert.equal(startActs.actions.find((a) => a.key === 'stop').off, null, 'Start Page can still be closed');
});

// Last: it ends both test copies.
test('a live multi-client test is one: a call in its server or a player keeps its copy and its Play turn in use', async () => {
  const { copies } = g.gw.features.testCopies;
  const { playtests } = g.gw.features.playtests;
  const S = g.gw.features.studios.studios;
  const minutes = (/** @type {number} */ n) => { ahead += n * 60_000; };
  await g.call('list_roblox_studios', {});
  await copies.sweep();
  /** @type {string[]} the Studios whose Play turn a call kept in use */
  const turns = [];
  const { touch } = playtests;
  playtests.touch = (id) => { turns.push(id); touch(id); };

  minutes(9);
  const call = await g.call('execute_luau', { target_studio_id: 'agent:cli1', datamodel_type: 'Client', code: 'return 1', intent: 'Look at the first player' });
  assert.equal(call.isError ?? false, false);
  assert.ok(turns.includes('agent:copy2'), "the turn held on the copy is in use too (its own unused-turn end)");
  minutes(9);
  await copies.sweep();
  assert.deepEqual(stopped, [35945], "copy1 went unused; copy2's player was used 9 minutes ago");

  // A call still running in the server keeps them all, however long ago the last one began.
  minutes(9);
  let finish = () => {};
  const running = S.guardCall({ fullId: 'agent:srv1', machine: 'agent' }, 'execute_luau', 1000, () => new Promise((resolve) => { finish = () => resolve({ content: [] }); }));
  await copies.sweep();
  assert.deepEqual(stopped, [35945], 'a call is running in its server');
  finish();
  await running;

  // Nobody uses any of its Studios: unused, as any copy.
  await copies.sweep();
  assert.deepEqual(stopped, [35945, 34875]);
});
