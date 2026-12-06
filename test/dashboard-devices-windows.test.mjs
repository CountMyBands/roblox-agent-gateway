// Browser test for Devices window identification (modeled on test/dashboard-resilience.test.mjs):
// verifies in real headless Chrome that a test copy's multi-client Server and
// player windows never show under "Studio windows", never read as raw
// agent:<uuid> ids, never get tagged "Yours", fold into the copy row as
// "+2 players", "Place1" reads as the real place name, Start Page gets a plain
// readable name with its PID, and every owned window's side panel shows its PID.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openBrowser, chromePath } from './browser.mjs';
import { startDashboardServer } from './dashboard-server.mjs';
import { MOCK, startGateway, tmpDir } from './helpers.mjs';
import { parseMacProcesses } from '../src/machines/hosts/mac.js';

const NO_CHROME = chromePath() ? false : 'Chrome is not installed (set RAG_TEST_CHROME)';
const COPY1 = '/Users/macuser/.rag/places/jungle-base-20261205-102028.v3.rbxl';
const COPY2 = '/Users/macuser/.rag/places/jungle-base-20261205-101706.v3.rbxl';

const MAC_PS = [
  ' 6553 01-06:24:32 /Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio -userid 10000000001 -parentPid 98316 -parentSessionGuid 01257cc7-e4fe-46a3-bdde-961fccff7ee4 -baseUrl https://www.roblox.com/ -channel production',
  '98316 01-07:11:33 /Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio -protocolString roblox-studio:1+launchmode:edit+task:EditPlace+placeId:10000000000003+universeId:10000000011 -protocolHandlerLaunch',
  `35945       02:04 /Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio -task EditFile -localPlaceFile ${COPY1}`,
  `34875       02:07 /Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio -task EditFile -localPlaceFile ${COPY2}`,
  `35153       01:38 /Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio -task StartServer -editpid 34875 -numTestServerPlayersUponStartup 2 -port 0 -universeId 0 -creatorId 0 -placeId 0 -studiotestservicemode -localProjectFile ${COPY2} -userid 10000000001 -parentPid 34875 -instanceId StudioServer -playTestSessionGuid 0c7515c5-f00e-4130-83af-231cc6f00e79`,
  `35201       01:27 /Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio -numTestServerPlayersUponStartup 2 -editpid 34875 -task StartClient -port 62264 -placeId 0 -universeId 0 -studiotestservicemode -localProjectFile ${COPY2} -userid 10000000001 -parentPid 35153 -instanceId StudioPlayer_0 -playTestSessionGuid 0c7515c5-f00e-4130-83af-231cc6f00e79`,
  `35208       01:26 /Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio -numTestServerPlayersUponStartup 2 -editpid 34875 -task StartClient -port 62264 -placeId 0 -universeId 0 -studiotestservicemode -localProjectFile ${COPY2} -userid 10000000001 -parentPid 35153 -instanceId StudioPlayer_1 -playTestSessionGuid 0c7515c5-f00e-4130-83af-231cc6f00e79`,
].join('\n');

/** @type {Awaited<ReturnType<typeof openBrowser>>} */ let b = null;
/** @type {Awaited<ReturnType<typeof startDashboardServer>>} */ let srv;
/** @type {Awaited<ReturnType<typeof startGateway>>} */ let gw;
let dataDir = '';

before(async () => {
  if (NO_CHROME) return;
  dataDir = fs.mkdtempSync(path.join(tmpDir(), 'dv-win-browser-'));
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  fs.writeFileSync(path.join(dataDir, 'launches.json'), JSON.stringify({
    records: [
      { key: `agent|file:${COPY1}`, machine: 'agent', place: { file: COPY1 }, launched: true, pid: 35945, launchedAt: nowMs - 124000, outcome: 'connected', testCopy: true, outcomeAt: nowMs - 110000, targetStudioId: 'agent:7466fdc2-c4a7-4836-bf02-1f24383c82f2', name: 'jungle-base-20261205-102028.v3.rbxl' },
      { key: `agent|file:${COPY2}`, machine: 'agent', place: { file: COPY2 }, launched: true, pid: 34875, launchedAt: nowMs - 127000, outcome: 'connected', testCopy: true, outcomeAt: nowMs - 112000, targetStudioId: 'agent:dd34d7c7-b487-4575-aae5-f73825d58f65', name: 'jungle-base-20261205-101706.v3.rbxl' },
    ],
  }));
  fs.writeFileSync(path.join(dataDir, 'test-copies.json'), JSON.stringify({
    copies: [
      { machine: 'agent', file: COPY1, target: 'agent:7466fdc2-c4a7-4836-bf02-1f24383c82f2', pid: 35945, placeId: '100000000000002', project: 'Jungle Base', purpose: 'run_playtest Jungle Base', openedAt: nowIso, lastUsedAt: nowIso, opened: true },
      { machine: 'agent', file: COPY2, target: 'agent:dd34d7c7-b487-4575-aae5-f73825d58f65', pid: 34875, placeId: '100000000000002', project: 'Jungle Base', purpose: 'CarPackOnline 2-client feel', openedAt: nowIso, lastUsedAt: nowIso, opened: true },
    ],
  }));
  const macProcs = parseMacProcesses(MAC_PS);
  const macHost = {
    os: 'mac', remote: true,
    listStudioProcesses: async () => macProcs,
    fileExists: async () => true,
    launch: async () => ({ pid: null }),
    stopStudio: async () => {},
    writePlace: async () => ({ path: COPY1 }),
    scanSignIn: async () => 'GATEWAY_JSON:true',
  };
  const macStudios = [
    { id: '84261289-fca0-4b02-a8f3-be5cc0b5eca7', noPlaceOpen: true },
    { id: 'd3b2df53-5db1-4ef4-899e-08e632a96a99', name: "mainaccount's Place (placeId: 10000000000003)" },
    { id: '7466fdc2-c4a7-4836-bf02-1f24383c82f2', name: 'jungle-base-20261205-102028.v3.rbxl' },
    { id: 'dd34d7c7-b487-4575-aae5-f73825d58f65', name: 'jungle-base-20261205-101706.v3.rbxl' },
    { id: 'd0c5bdc2-50bc-4c05-9f02-649a27ec9475', mode: 'Play', datamodels: ['Server'] },
    { id: '1aad7e16-17a1-485e-9e49-473df4e6eeb2', mode: 'Play', datamodels: ['Client'] },
    { id: '416442ca-b11a-42ae-9a9b-bf97b33d0931', mode: 'Play', datamodels: ['Client'] },
  ];
  const macPlaces = {
    'd3b2df53-5db1-4ef4-899e-08e632a96a99': { placeId: 10000000000003, universeId: 10000000011, creatorId: 10000000001, creatorType: 'User', name: 'Place1', isEdit: true },
    '7466fdc2-c4a7-4836-bf02-1f24383c82f2': { placeId: 0, universeId: 0, creatorId: 0, creatorType: 'User', name: 'jungle-base-20261205-102028.v3.rbxl', isEdit: true },
    'dd34d7c7-b487-4575-aae5-f73825d58f65': { placeId: 0, universeId: 0, creatorId: 0, creatorType: 'User', name: 'jungle-base-20261205-101706.v3.rbxl', isEdit: true },
    'd0c5bdc2-50bc-4c05-9f02-649a27ec9475': { placeId: 0, universeId: 0, creatorId: 0, creatorType: 'User', name: 'Server', isEdit: false, isServer: true, isClient: false, isRunning: true },
    '1aad7e16-17a1-485e-9e49-473df4e6eeb2': { placeId: 0, universeId: 0, creatorId: 0, creatorType: 'User', name: 'Game', isEdit: false, isServer: false, isClient: true, isRunning: true, localPlayer: 'Player1' },
    '416442ca-b11a-42ae-9a9b-bf97b33d0931': { placeId: 0, universeId: 0, creatorId: 0, creatorType: 'User', name: 'Game', isEdit: false, isServer: false, isClient: true, isRunning: true, localPlayer: 'Player2' },
  };
  gw = await startGateway([
    { id: 'win', label: 'Windows PC (local)', enabled: true, transport: { kind: 'local', command: process.execPath, args: [MOCK], env: { MOCK_NAME: 'win', MOCK_STUDIOS: '[{"id":"jb","name":"Jungle Base (placeId: 100000000000002)"}]', MOCK_PLACES: JSON.stringify({ jb: { placeId: 100000000000002, universeId: 10000000013, creatorId: 900000001, creatorType: 'Group', name: 'Jungle Base', isEdit: true } }) } } },
    { id: 'agent', label: "MacBook (SSH)", enabled: true, transport: { kind: 'ssh', command: process.execPath, args: [MOCK, 'mac.tail1234.ts.net'], env: { MOCK_NAME: 'agent', MOCK_STUDIOS: JSON.stringify(macStudios), MOCK_PLACES: JSON.stringify(macPlaces) } } },
  ], {
    dataDir, mode: 'full',
    values: [{ rule: 'playtests.allowed', scope: 'machine', target: 'agent', value: true }, { rule: 'testCopies.maxPerMachine', scope: 'machine', target: 'agent', value: 4 }],
    deps: { placeHost: (m) => (m === 'agent' ? macHost : null) },
  });
  await gw.call('list_roblox_studios', {});
  srv = await startDashboardServer({ upstream: { base: gw.base, token: gw.gw.adminToken() } });
  b = await openBrowser({ width: 1440, height: 900 });
});

after(async () => {
  await b?.close();
  await srv?.close();
  await gw?.close();
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

test('Devices Mac card folds multi-client Server and player windows into their test copy, never shows raw agent:<uuid> or bogus Yours, and shows real PIDs in the side panel', { skip: NO_CHROME }, async () => {
  const page = /** @type {NonNullable<typeof b>} */ (b);
  await page.goto(`${srv.base}/#/devices&admin=test`);
  await page.waitFor(`document.querySelector('[data-machine="agent"] .dv-group') !== null`, 15000, 'Mac card to render');

  const card = await page.eval(`(() => {
    const col = document.querySelector('[data-machine="agent"]');
    return [...col.querySelectorAll('.dv-group')].map((g) => ({
      heading: g.querySelector('.dv-ghead span')?.textContent.trim(),
      count: g.querySelector('.dv-gcount')?.textContent.trim() ?? null,
      rows: [...g.querySelectorAll('.dv-row')].map((r) => ({
        id: r.getAttribute('data-row'),
        name: r.querySelector('.nm')?.textContent.trim(),
        from: r.querySelector('.from')?.textContent.trim() ?? null,
        status: r.querySelector('.st')?.textContent.trim() ?? null,
      })),
    }));
  })()`);

  const winGroup = card.find((g) => g.heading === 'Studio windows');
  const copyGroup = card.find((g) => g.heading === 'Test copies');
  assert.deepEqual(winGroup.rows.map((r) => [r.name, r.status]), [
    ["mainaccount's Place", null],
    ['Studio Start Page', null],
  ], 'only the user\'s real place and the Start Page appear under Studio windows; never Server, Player 1/2, Place1, or raw agent:<uuid>');
  const cardText = await page.eval(`document.querySelector('[data-machine="agent"]').innerText`);
  assert.ok(!cardText.includes('agent:1aad7e16') && !cardText.includes('agent:416442ca') && !cardText.includes('agent:84261289') && !cardText.includes('agent:d0c5bdc2'), 'no raw studio ids anywhere in visible Mac card text');
  assert.equal(copyGroup.rows.length, 2);
  assert.equal(copyGroup.count, '2 of 4', 'the Test copies box says how many of the limit are in use (the user 2026-12-06)');
  const carPack = copyGroup.rows.find((r) => r.name === 'CarPackOnline 2-client feel');
  assert.match(carPack.from, /Jungle Base.*\+2 players/, 'multi-client playtest folds quietly into the copy row');

  // Side panel on the 2-client test copy: Playtest summary at top, real PID on the line under the title (no Technical fold, the user 2026-12-06), never "Not found".
  await page.eval(`document.querySelector('[data-row="studio:agent:dd34d7c7-b487-4575-aae5-f73825d58f65"]').click()`);
  await page.waitFor(`document.querySelector('.dv-panel')?.innerText.includes('Server, Player 1, Player 2')`, 10000, 'copy panel Playtest summary');
  await page.waitFor(`document.querySelector('.dv-panel .dv-facts')?.textContent.includes('34875')`, 10000, 'copy panel PID');
  assert.equal(await page.eval(`document.querySelector('.dv-panel .tech-fold') === null`), true, 'no Technical fold when nothing failed');
  const copyPanel = await page.eval(`document.querySelector('.dv-panel').innerText`);
  assert.match(copyPanel, /Playtest\s+Server, Player 1, Player 2/);
  assert.match(copyPanel, /\b34875\b/);
  assert.doesNotMatch(copyPanel, /PID/, 'an icon, not the word (the user 2026-12-06)');
  assert.doesNotMatch(copyPanel, /Not found/);

  // Side panel on the Start Page: "No place open", exact PID 6553 under the title, never "Not found".
  await page.eval(`document.querySelector('[data-row="studio:agent:84261289-fca0-4b02-a8f3-be5cc0b5eca7"]').click()`);
  await page.waitFor(`document.querySelector('.dv-panel')?.innerText.includes('Studio Start Page')`, 10000, 'start page panel');
  await page.waitFor(`document.querySelector('.dv-panel .dv-facts')?.textContent.includes('6553')`, 10000, 'start page PID');
  const startPanel = await page.eval(`document.querySelector('.dv-panel').innerText`);
  assert.match(startPanel, /Studio Start Page/);
  assert.match(startPanel, /No place open/);
  assert.match(startPanel, /\b6553\b/);
  assert.doesNotMatch(startPanel, /Not found/);

  // A jump to plain #/devices (the sidebar) while a panel is open closes it: the URL and the panel agree (QA 2026-12-06).
  assert.equal(await page.eval(`document.querySelector('.dv').classList.contains('panel-open')`), true);
  await page.eval(`location.hash = '#/devices'`);
  await page.waitFor(`!document.querySelector('.dv').classList.contains('panel-open')`, 5000, 'panel closes on #/devices');

  // Devices is Map-only (List view removed per the user's final pick).
  const hasListToggle = await page.eval(`[...document.querySelectorAll('.seg button')].some((x) => x.textContent.trim() === 'List')`);
  assert.equal(hasListToggle, false, 'Devices has no List view toggle');
  assert.deepEqual(page.errors, [], 'no uncaught page errors');
  assert.deepEqual(page.consoleErrors, [], 'no console errors');
});
