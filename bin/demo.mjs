#!/usr/bin/env node
// A demo gateway for the dashboard: the full v3 gateway (src/core/gateway.js)
// on a free loopback port, in a temp data folder, with mock Studio MCP
// servers (test/mock-studio-backend.mjs) and fakes for everything else (fake
// place hosts and Studio windows, a fake Roblox, a fake screening provider,
// the in-memory keychain, fake Rojo processes with no plugin API). Nothing
// reaches a real machine, Studio, Roblox, Rojo or the network: no process
// runner (deps.run) is given, and it never listens on the live gateway's
// ports (4747/4748/4750/4760), v2's Rojo port 34871 or the v3 dev port.
//
// It is seeded to look like the user's real setup: the hub "Windows PC", "The user's
// MacBook" (playtests) and "Second PC" (signed out), each reached through its
// gateway app (the real device client, in-process, with its own mock Studio
// MCP server and fake place host), paired by a code made for that machine
// (Settings' Pair again), plus "Studio-iMac", a machine paired by code from
// Add a machine, connected over the device link on a free loopback port, with
// its own agent endpoint (an agent there has listed the Studios through it)
// and the hub's dashboard served to it on the device port. A fake Tailscale CLI says the hub is "windows-pc.your-tailnet.ts.net", so
// Add a machine > Code offers that address; the iMac's app reaches the made-up
// name on 127.0.0.1 (its fetch and connect map it), nothing resolves it.
// Studios, two test
// copies with purposes, three Rojo projects on the hub (one syncing), uploads
// waiting, Activity with gateway decisions and a couple of test runs.
//
//   node bin/demo.mjs [--machines 3|6] [--port <n>] [--observe] [--url-file <file.json>]
//
//   --machines 6  adds "Mac mini" (its app never connects), "Build PC" and "Laptop".
//   --observe     switches to observe mode once seeded (dev only; the dashboard never shows it).
//   --blender     Studio-iMac may open Blender and runs a job (a fake process: no Blender ever starts), and the MacBook's
//                 memory is full, so it shows Overloaded.
//   --stale-sign-in  with --machines 6: the Mac mini was signed out before its link dropped (its sign-in file says
//                 so), the Laptop's last Studio closed on the login dialog (no Studio open there now), and the
//                 Build PC's Studio account (read from an old log) has Studio's MCP server off in its settings file
//                 while its Studios are listed through MCP.
//   --stale-state  the "Wave 3 check" copy stops answering; with --machines 6, Build PC's app quits after its
//                 windows were listed (what Devices may still claim once a machine went away).
//   --sync-paused  hollow-game's sync into the hub's Hollow Game dropped while that window is in Play (a deploy cut its
//                 socket), so the gateway reconnects it once the window is back in Edit; a run_playtest copy of it was
//                 made since (ROJO_SYNC_REATTACH_WAIT_FOR_EDIT; grey "Resumes after Play").
//   --stale-link  MacBook's Studio updated under its link ("Client proxy is out of date"), which waits for a
//                 playtest there to end before it restarts by itself (machines.staleLinkRestart).
//   --relay-slow  the hub's Diamond Dig can't reach the copy relay over HTTP (its Assistant HTTP allow list lacks the
//                 relay's address), so copies there go the slower inline way: a grey note in its panel, never a problem
//                 (HEALTH_STATUS_RELAY_INLINE_IS_NOTE).
//   --sync-down   prairie-fort syncs into Second PC's Prairie Fort (which also has a window Studio lists with no name), then
//                 Second PC's app quits: its windows stay remembered but are never offered (HEALTH_MAP_WINDOWS_NEED_LINK), and
//                 prairie-fort's panel says its window is on a machine that is offline.
//   --route-fail  the device port also listens on a LAN address (127.0.0.2, a free port) and every app reaches the hub
//                 there; the MacBook's Tailscale route is refused (its app can't reach the tailnet name), so Devices shows
//                 its grey "Tailscale route fails" line only with --route-worked (that route carried its link before;
//                 without it, the failure is in list_devices' routes only), and Add a machine > Code lists both addresses.
//   --unscreened  the hub also has a branch place with a long name open, and a 14-image request there whose screening
//                 failed (both engines' accounts out: an unpaid subscription and a usage limit), so Uploads shows its
//                 grey "Not screened" line and the head's facts end in … instead of running into each other.
//   --url-file    also writes the URLs there as JSON (tokens only there, never printed):
//                 {base, admin, device, devicePort, imac: {dashboard, connect, mcp}}
//                 imac.dashboard: the hub's dashboard as Studio-iMac sees it (view-only), on the device port;
//                 imac.connect: the same with its Connect window open (its own agent address, imac.mcp).
//
// Without --url-file it prints the dashboard URL with the admin token
// (#admin=...) and a paired device's URL (#device=...); with it, only where the
// tokens are. Ctrl+C stops it and deletes its temp folder.
import { idFromName } from '../src/machines/machineId.js';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { createGateway } from '../src/core/gateway.js';
import WebSocket from 'ws';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startDevice } from '../src/devices/index.js';
import { MemorySecretStore } from '../src/secrets/index.js';
import { EventEmitter } from 'node:events';
import { createBlenderHost } from '../src/devices/blenderHost.js';
import { FakeClock, FakePlaceHost, FakeStudios } from '../src/machines/placeHostFake.js';
import { NETWORK_ADMIN_TOKEN_HEADER } from '../src/constants/network.js';
import { DEVICES_CLIENT_PAIRING_SECRET_NAME } from '../src/constants/devices.js';
import { DATA_DEVICE_ROUTES_FILE } from '../src/constants/data.js';
import { MOCK, testDeps, tmpDir, waitFor } from '../test/helpers.mjs';
import { fakeProvider, fakeRoblox, writePng } from '../test/uploads-fakes.mjs';

const args = process.argv.slice(2);
const opt = (/** @type {string} */ name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const SIX = Number(opt('--machines') ?? 3) >= 6;
const OBSERVE = args.includes('--observe');
const STALE_STATE = args.includes('--stale-state');
const STALE = SIX && args.includes('--stale-sign-in');
const STALE_LINK = args.includes('--stale-link');
const RELAY_SLOW = args.includes('--relay-slow');
const SYNC_DOWN = args.includes('--sync-down');
const SYNC_PAUSED = args.includes('--sync-paused');
const ROUTE_FAIL = args.includes('--route-fail');
const ROUTE_WORKED = ROUTE_FAIL && args.includes('--route-worked');
const UNSCREENED = args.includes('--unscreened');
const BLENDER = args.includes('--blender');
const URL_FILE = opt('--url-file');
const PORT = opt('--port') ? Number(opt('--port')) : 0;
/** Ports the demo must never take: the live gateway's, v2's Rojo manager and the v3 dev ports. */
const RESERVED = new Set([4747, 4748, 4750, 4760, 5747, 5760, 5761, 34871]);
if (RESERVED.has(PORT)) {
  console.error(`Port ${PORT} belongs to the live gateway or Rojo; the demo never uses it. Leave --port out for a free one.`);
  process.exit(2);
}

const MINUTE = 60 * 1000;
const MODEL = 'Claude Opus 5.5';
const PLACES = {
  harbor: { placeId: 4417301, universeId: 1600101, creatorId: 99001, creatorType: 'Group', name: 'Hollow Game' },
  dig: { placeId: 5523002, universeId: 1600202, creatorId: 99001, creatorType: 'Group', name: 'Diamond Dig' },
  orchard: { placeId: 6630003, universeId: 1600303, creatorId: 99002, creatorType: 'User', name: 'Prairie Fort' },
  arena: { placeId: 7740004, universeId: 1600404, creatorId: 99001, creatorType: 'Group', name: 'Arena Test' },
  shop: { placeId: 7740005, universeId: 1600405, creatorId: 99001, creatorType: 'Group', name: 'Shop Systems' },
  perf: { placeId: 7740006, universeId: 1600406, creatorId: 99001, creatorType: 'Group', name: 'Perf Bench' },
  obby: { placeId: 8850007, universeId: 1600507, creatorId: 99002, creatorType: 'User', name: 'Obby Rush' },
  door: { placeId: 7740008, universeId: 1600408, creatorId: 99001, creatorType: 'Group', name: 'Hollow Game Branch Close The Back Door' },
};

const dataDir = tmpDir();
const files = path.join(dataDir, 'demo-files');
fs.mkdirSync(files, { recursive: true });

// ------------------------------------------------------------ machines (mock Studio MCP servers)

/**
 * A machine and its mock Studio MCP server. The hub ('local') runs the mock itself; every other machine is reached
 * through its gateway app ({kind: 'device'}), and the app (started below, in this process) runs the mock as its
 * Studio. app: false, a machine whose app never connects.
 * @param {string} id @param {string} label
 * @param {{kind?: 'local'|'device', os?: 'windows'|'mac', studios?: {id: string, name: string, place?: keyof typeof PLACES}[], env?: Record<string, string>, app?: boolean}} o
 */
function machine(id, label, { kind = 'device', os = 'windows', studios = [], env = {}, app = true } = {}) {
  const places = Object.fromEntries(studios.filter((s) => s.place).map((s) => [s.id, PLACES[/** @type {keyof typeof PLACES} */ (s.place)]]));
  const studioMcp = {
    kind: 'local', command: process.execPath, args: [MOCK],
    env: { MOCK_NAME: id, MOCK_SAVE: '1', MOCK_STUDIOS: JSON.stringify(studios.map(({ id: sid, name }) => ({ id: sid, name }))), MOCK_PLACES: JSON.stringify(places), ...env },
  };
  return {
    entry: { id, label, enabled: true, os, transport: kind === 'local' ? studioMcp : { kind: 'device', command: '', args: [], env: {} } },
    studioMcp: kind === 'local' || !app ? null : studioMcp,
  };
}

const seeded = [
  machine('win', 'Windows PC', { kind: 'local', studios: [{ id: 'harbor', name: 'Hollow Game', place: 'harbor' }, { id: 'dig', name: 'Diamond Dig', place: 'dig' }, ...(UNSCREENED ? [{ id: 'door', name: PLACES.door.name, place: 'door' }] : [])], env: { MOCK_ROJO: '1', ...(RELAY_SLOW ? { MOCK_RELAY_ALLOWLIST: '1' } : {}) } }),
  machine('agent', "MacBook", {
    os: 'mac',
    studios: [{ id: 'harbor', name: 'Hollow Game', place: 'harbor' }, { id: 'alley', name: 'hollow-game-copy.rbxl', place: 'harbor' }, { id: 'wave3', name: 'prairie-fort-copy.rbxl', place: 'orchard' }],
    env: { MOCK_HARNESS: '1', MOCK_ROJO: '1' },
  }),
  machine('igloo', "Second PC", {
    studios: [{ id: 'orchard', name: 'Prairie Fort', place: 'orchard' }, ...(SYNC_DOWN ? [{ id: 'blank', name: '' }] : [])],
    env: SYNC_DOWN ? { MOCK_ROJO: '1' } : {},
  }),
  ...(SIX ? [
    // Its app never connects: listed, and down until it is paired.
    machine('mini', 'Mac mini', { os: 'mac', app: false }),
    machine('build', 'Build PC', { studios: [{ id: 'arena', name: 'Arena Test', place: 'arena' }, { id: 'shop', name: 'Shop Systems', place: 'shop' }, { id: 'perf', name: 'Perf Bench', place: 'perf' }] }),
    machine('laptop', 'Laptop', { studios: STALE ? [] : [{ id: 'obby', name: 'Obby Rush', place: 'obby' }] }),
  ] : []),
];
const machines = seeded.map((m) => m.entry);

// ------------------------------------------------------------ Rojo projects (fake processes; ports are only numbers here)

/** A game repo with a Rojo project file (and the PlayTest layout when tests is true). */
function repo(name, placeId, tests) {
  const root = path.join(files, 'repos', name);
  // A framework-style layout; run_playtest finds PlayTest folders anywhere under src.
  const server = path.join(root, 'src/Common/Server/Services/Core/PlayTest');
  const client = path.join(root, 'src/Common/Client/Controllers/Core/PlayTest');
  fs.mkdirSync(server, { recursive: true });
  fs.mkdirSync(client, { recursive: true });
  if (tests) {
    for (const dir of [path.join(server, 'Units'), path.join(server, 'Suites')]) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(server, 'Units', 'Combat.lua'), 'return {}');
    fs.writeFileSync(path.join(server, 'Suites', 'Alley.lua'), 'return {}');
    fs.writeFileSync(path.join(server, 'Service.lua'), 'return {}');
    fs.writeFileSync(path.join(client, 'Controller.lua'), 'return {}');
    fs.writeFileSync(path.join(client, 'Runner.lua'), 'return {}');
  }
  const file = path.join(root, 'default.project.json');
  fs.writeFileSync(file, JSON.stringify({ name, servePlaceIds: [placeId], tree: { $className: 'DataModel' } }, null, 2));
  return file;
}
fs.writeFileSync(path.join(dataDir, 'rojo-projects.json'), JSON.stringify({
  projects: [
    { id: 'hollow-game', name: 'hollow-game', projectPath: repo('hollow-game', PLACES.harbor.placeId, true), port: 34872, desiredRunning: true },
    { id: 'diamond-dig', name: 'diamond-dig', projectPath: repo('diamond-dig', PLACES.dig.placeId, false), port: 34873, desiredRunning: true },
    { id: 'prairie-fort', name: 'prairie-fort', projectPath: repo('prairie-fort', PLACES.orchard.placeId, false), port: 34874, desiredRunning: true },
  ],
}, null, 2));

// "Host a Rojo project here" (picker.js): game repos the picker finds on the hub (a made-up home folder in the
// temp data folder, never the real one).
const pickerHome = files; // the hub's made-up home: the demo's own repos (repos/) show under ~ too
for (const [repo, stems] of /** @type {[string, string[]][]} */ ([['Prairie-Fort', ['game', 'lobby']], ['Sprint-Game', ['default']], ['Hobby-Game', ['default']], ['Squash Stack', ['default']], ['Chrono-Game', ['default']]])) {
  fs.mkdirSync(path.join(pickerHome, 'Documents', 'GitHub', repo), { recursive: true });
  for (const stem of stems) fs.writeFileSync(path.join(pickerHome, 'Documents', 'GitHub', repo, `${stem}.project.json`), JSON.stringify({ name: repo, tree: { $className: 'DataModel' } }));
}

// ------------------------------------------------------------ fakes

const roblox = fakeRoblox();
roblox.routes.places = (/** @type {*} */ call) => {
  if (call.host === 'apis.roblox.com' && call.path.startsWith('/asset-delivery-api/')) {
    return new Response(JSON.stringify({ location: `https://cdn.test/place/${call.path.split('/').pop()}` }), { headers: { 'content-type': 'application/json' } });
  }
  if (call.host === 'cdn.test') return new Response(Buffer.from(`<roblox place ${call.path.split('/').pop()}: enough bytes to be a place file>`));
  return undefined;
};

// Publish (the window panel): the demo key may publish unless DEMO_KEY_NO_PUBLISH=1 (to see the disabled button's reason).
// Place Publishing answers a new version number; nothing reaches Roblox.
let demoVersion = 17;
roblox.routes.publish = (/** @type {*} */ call) => {
  if (call.host !== 'apis.roblox.com') return undefined;
  const reply = (/** @type {*} */ body) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
  // Keys the Keys tab adds (DEMO_KEYS below) answer for themselves; this one is any other key.
  if (call.path === '/api-keys/v1/introspect' && !roblox.routes.introspect) {
    return reply({ name: 'Demo key', enabled: true, expired: false, scopes: [{ name: 'asset', operations: ['read', 'write'] }, ...(process.env.DEMO_KEY_NO_PUBLISH === '1' ? [] : [{ name: 'universe-places', operations: ['write'] }])] });
  }
  if (/^\/universes\/v1\/\d+\/places\/\d+\/versions$/.test(call.path) && call.method === 'POST') {
    // DEMO_PUBLISH_BUSY=1: Roblox's busy answer (to see the panel's calm "Roblox was busy").
    if (process.env.DEMO_PUBLISH_BUSY === '1') return new Response(JSON.stringify({ errors: [{ message: 'Save failed. Server is busy and unable to process your upload request. Please try again in a couple minutes.' }] }), { status: 409, headers: { 'content-type': 'application/json' } });
    return reply({ versionNumber: ++demoVersion });
  }
  return undefined;
};

// The screening calls every image clear except those named here (a judgement call: a person decides).
const CAUTION = new Set(['skull_badge', 'blood_drop', 'knife_icon', 'bomb_icon', 'warning_sign', 'graffiti_tag', 'skull_rock', 'mine_bomb', 'rust_dagger', 'blood_spatter', 'warn_post', 'wall_tag_01', 'scope_mark', 'red_splash', 'cave_skull', 'blade_decal', 'hazard_spray', 'blast_mark']);
const REASONS = { skull: 'A skull may read as gore at small sizes', blood: 'Red splatter may trip Roblox\'s gore moderation', knife: 'A blade on its own can read as a weapon ad', bomb: 'Explosives imagery is a judgement call', tag: 'Graffiti text needs a look for hidden words' };
const reasonFor = (/** @type {string} */ label) => Object.entries(REASONS).find(([k]) => label.includes(k))?.[1] ?? 'Worth a quick look before it goes up';
// The standard each one falls under, named as Roblox's Community Standards name them (the screening's "area").
const AREAS = { skull: 'Violent Content and Gore', blood: 'Violent Content and Gore', knife: 'Weapons', bomb: 'Violent Extremism', tag: 'Spam and Misleading Content', blade: 'Weapons', blast: 'Violent Extremism', mine: 'Violent Extremism', dagger: 'Weapons' };
const areaFor = (/** @type {string} */ label) => Object.entries(AREAS).find(([k]) => label.includes(k))?.[1] ?? 'Discrimination, Slurs and Hate Speech';
const provider = fakeProvider((call) => {
  const labels = call.prompt.match(/Image \d+: (.+)/g).map((l) => l.replace(/^Image \d+: /, ''));
  // --unscreened: the door textures' screening fails as both engines' accounts can (a person decides).
  if (labels.some((l) => l.includes('door_paint'))) {
    throw new Error("Claude Code could not answer: Claude Code can't use your Claude subscription, usually because a payment is past due (exit 1); the fallback could not either: You've hit your usage limit. Try again later. (exit 1)");
  }
  const images = labels.map((label, i) => {
    const stem = label.replace(/\.[a-z]+$/i, '').split(/[\\/]/).pop();
    return CAUTION.has(stem) ? { image: i + 1, verdict: 'caution', reason: reasonFor(stem) } : { image: i + 1, verdict: 'clear', reason: '' };
  });
  const caution = images.some((x) => x.verdict === 'caution');
  const concerns = images.filter((x) => x.verdict === 'caution').map((x) => {
    const name = labels[x.image - 1].split(/[\\/]/).pop();
    return { image: `Image ${x.image}: ${name}`, area: areaFor(name.replace(/\.[a-z]+$/i, '')), severity: 'medium', detail: x.reason };
  });
  return { verdict: caution ? 'caution' : 'clear', summary: caution ? 'Most are fine; a few need a person to look' : 'All fine', worstCase: 'none found', concerns, images };
});

// Launches land in pretend Studio windows (the copies), on pretend machines.
const clock = new FakeClock(Date.now());
const windows = new FakeStudios();
const hosts = new Map(machines.map((m) => [m.id, new FakePlaceHost({ machine: m.id, os: m.os === 'mac' ? 'mac' : 'windows', remote: m.id !== 'win', clock, studios: windows, disk: m.id === 'win' })]));
// The user's own windows are running Studio processes (a PID and uptime in their Devices panel); test copies get theirs when launched.
for (const [m, place, pid, minutes] of /** @type {[string, keyof typeof PLACES, number, number][]} */ ([['win', 'harbor', 18244, 143], ['win', 'dig', 22916, 51], ['agent', 'harbor', 4183, 212], ['igloo', 'orchard', 9730, 38], ['build', 'arena', 6120, 95], ['build', 'shop', 6388, 94], ['build', 'perf', 11204, 12], ...(STALE ? [] : [['laptop', 'obby', 3356, 27]]), ...(UNSCREENED ? [['win', 'door', 15020, 9]] : [])])) {
  hosts.get(m)?.addProcess({ pid, placeId: PLACES[place].placeId, title: `${PLACES[place].name} - Roblox Studio` }, minutes * 60);
}

// The gateway's clock, shifted only while seeding the copy that "closes in 6 min".
let shift = 0;
const now = () => Date.now() + shift;

// run_playtest's copies: the run plays in the "Alley combat loop" copy and leaves it open.
const scriptedCopies = { copies: { open: async (/** @type {*} */ a) => ({ ok: true, purpose: a.purpose, opened: { ok: true, status: 'connected', target_studio_id: 'agent:alley' } }) } };

// The hub's made-up tailnet name: a fake Tailscale CLI (through the device link's runner) publishes the device port under it.
const TAILNET = 'windows-pc.your-tailnet.ts.net';
const fakeTailscale = async (/** @type {string} */ _command, /** @type {string[]} */ a) => (a[0] === 'status'
  ? { code: 0, stdout: JSON.stringify({
    Self: { DNSName: `${TAILNET}.`, UserID: 1 },
    User: { 1: { LoginName: 'alex@example.com', DisplayName: 'Alex' }, 2: { LoginName: 'kim@example.com', DisplayName: 'Kim' }, 3: { LoginName: 'sam@example.com', DisplayName: 'Sam' }, 4: { LoginName: 'tagged-devices', DisplayName: 'Tagged Devices' } },
  }), stderr: '' }
  : { code: 0, stdout: '', stderr: '' });
const LAN_AT = '127.0.0.2';
/** The iMac's app reaches the made-up name on this PC. @param {string} url */
const onThisPc = (url) => String(url).replace(TAILNET, '127.0.0.1').replace(`//${LAN_AT}:`, '//127.0.0.1:');
/** --route-fail: the made-up LAN address (a second loopback address: the apps, as loopback, reach it on 127.0.0.1) and the device port on it (a free one). */
const lanPort = ROUTE_FAIL ? await new Promise((resolve) => {
  const probe = net.createServer();
  probe.listen(0, '127.0.0.1', () => { const p = /** @type {*} */ (probe.address()).port; probe.close(() => resolve(p)); });
}) : 0;
/** --route-fail: the MacBook's app can't reach the tailnet name (its dial is refused, as a closed port refuses it). */
const refusesTailnet = (/** @type {string} */ id) => ROUTE_FAIL && id === 'agent';
const deadPort = ROUTE_FAIL ? await new Promise((resolve) => {
  const probe = net.createServer();
  probe.listen(0, '127.0.0.1', () => { const p = /** @type {*} */ (probe.address()).port; probe.close(() => resolve(p)); });
}) : 0;

// --stale-sign-in: the Mac mini's sign-in, saved while its link was still up (it is down now).
if (STALE) {
  const at = Date.now() - 2 * 60 * MINUTE;
  fs.writeFileSync(path.join(dataDir, 'sign-in.json'), JSON.stringify({ machines: { mini: { state: 'signed_out', at, since: at, log: 'Studio_old_last.log', place: null, label: 'Mac mini' } } }));
}

// --route-worked: the MacBook's Tailscale route has carried its link before (so its failing now is on its card).
if (ROUTE_WORKED) {
  fs.writeFileSync(path.join(dataDir, DATA_DEVICE_ROUTES_FILE), JSON.stringify({ machines: { agent: { tailscale: { since: new Date(Date.now() - 2 * 60 * MINUTE).toISOString() } } } }));
}

const gw = await createGateway({
  machines, dataDir, port: PORT, mode: 'full',
  // The device port on a free loopback port, for the paired "Studio-iMac" (--route-fail: one known free port, also on LAN_AT).
  devicePort: lanPort,
  deps: testDeps({
    fetch: roblox.fetch,
    now,
    devices: { run: fakeTailscale, ...(ROUTE_FAIL ? { lanAt: () => LAN_AT } : {}) },
    placeHost: (/** @type {string} */ m) => hosts.get(m) ?? null,
    features: {
      launch: { studios: windows, sleep: clock.sleep, findUniverse: async (/** @type {*} */ id) => id },
      testCopies: { gitState: async () => ({ commit: '9f3c2ab', branch: 'main', uncommittedFiles: 0 }) },
      uploads: { screeningProvider: provider, sleep: async () => {} },
      playtests: { sleep: async () => {} },
      rojo: { pickerHome, reveal: async () => {} }, // Open folder: never opens Explorer from the demo
      // What blender.org would list, so the iMac's Blender 5.2 has a newer one out (nothing is downloaded).
      ...(BLENDER ? { blender: { fetch: async (/** @type {*} */ url) => new Response(String(url).endsWith('/latest') ? JSON.stringify({ assets: [{ name: 'mcp-1.0.3.zip', browser_download_url: 'https://demo.invalid/mcp-1.0.3.zip' }] }) : '<a href="Blender5.3/"></a><a href="blender-5.3.1-macos-arm64.dmg"></a>') } } : {}),
      scripted: { testCopies: scriptedCopies, closeStudio: async () => ({ ok: true, closed: false }), git: async () => null, sleep: async () => {} },
    },
  }),
});
/** The MacBook's idle close (testCopies.idleCloseMinutes), for keeping the "Wave 3 check" copy minutes from closing. */
const idleCloseMinutes = () => Number(gw.rules.get('testCopies.idleCloseMinutes', { machine: 'agent' }));

// The paired machine's app (src/devices/index.js startDevice, as the app shell starts it), in this
// process: its token stays in memory; its agent endpoint takes a free loopback port.
const PAIRED = idFromName('Studio-iMac'); // its id, made from its host name (MACHINES_ID_FROM_NAME)
const deviceHost = new FakePlaceHost({ machine: PAIRED, os: 'mac', remote: false, clock });
deviceHost.addProcess({ pid: 2871, placeId: PLACES.obby.placeId, title: `${PLACES.obby.name} - Roblox Studio` }, 64 * 60);
const deviceSecrets = new MemorySecretStore();
/** How busy the pretend machines are (never this PC's own load). @param {string} id */
const loadOf = (id) => ({ read: async () => ({ cpuPercent: id === 'agent' ? 71 : 18, memoryPercent: BLENDER && id === 'agent' ? 97 : 46, memoryCritical: false, memoryBytes: 24 * 1024 ** 3 }) });
/** The iMac's Blender: a file that says its version, and a process that never ends until it is stopped. */
const blenderFile = path.join(files, 'blender');
fs.writeFileSync(blenderFile, '');
const blenderNewFile = path.join(files, 'blender-new');
fs.writeFileSync(blenderNewFile, '');
const blenders = /** @type {EventEmitter[]} */ ([]);
/** Its Install button: a pretend install of a few seconds (nothing is downloaded). */
const pretendInstall = { startedAt: 0, version: '5.2.0' };
const installSteps = /** @type {const} */ ([['looking', 500], ['downloading', 8000], ['unpacking', 2000], ['settingUp', 2000]]);
const installStatus = () => {
  const none = { state: 'idle', step: null, percent: null, version: null, error: null };
  if (!pretendInstall.startedAt) return none;
  let past = Date.now() - pretendInstall.startedAt;
  for (const [step, ms] of installSteps) {
    if (past < ms) return { ...none, state: 'running', step, percent: step === 'downloading' ? Math.floor((past / ms) * 100) : null };
    past -= ms;
  }
  pretendInstall.version = '5.3.1';
  return { ...none, state: 'done', version: '5.3.1' };
};
const imacBlender = BLENDER ? createBlenderHost({
  installer: /** @type {*} */ ({ can: true, status: installStatus, start: () => { pretendInstall.startedAt ||= Date.now(); return installStatus(); }, removeOld: () => { pretendInstall.old = false; return { ...installStatus(), state: 'done', kind: 'remove', removed: ['5.2.0'], version: '5.3.1' }; }, close: async () => {} }),
  // One the person there has open themselves.
  list: async () => [{ pid: 1, file: blenderFile, blend: 'Harbor props.blend', background: false, startedAt: new Date(Date.now() - 25 * 60_000).toISOString() }],
  mcp: () => (pretendInstall.version === '5.3.1' ? '1.0.3' : null),
  dataDir: path.join(dataDir, 'imac'), places: () => [...(pretendInstall.old === false ? [] : [blenderFile]), ...(pretendInstall.version === '5.3.1' ? [blenderNewFile] : [])], version: async (f) => (f === blenderFile ? '5.2.0' : '5.3.1'),
  start: () => { const child = new EventEmitter(); blenders.push(child); return /** @type {*} */ (Object.assign(child, { pid: 2 ** 30 + blenders.length })); },
  killTree: async (pid) => { blenders[pid - 2 ** 30 - 1]?.emit('close', null); },
}) : null;
const device = await startDevice({
  secrets: deviceSecrets, loadMeter: loadOf('imac'), blenderHost: imacBlender, placeHost: deviceHost, version: '3.0.0-demo', hostname: 'Studio-iMac', platform: 'darwin', agentMcpPort: 0,
  studioMcp: {
    kind: 'local', command: process.execPath, args: [MOCK],
    env: { MOCK_NAME: PAIRED, MOCK_STUDIOS: JSON.stringify([{ id: 'obby', name: 'Obby Rush' }]), MOCK_PLACES: JSON.stringify({ obby: PLACES.obby }) },
  },
  fetch: (url, o) => fetch(onThisPc(String(url)), o),
  connect: (url, o) => new WebSocket(onThisPc(url), o),
});
const deviceApp = device.client;
/** @type {Client|null} the iMac's agent, on its own endpoint */
let imacAgent = null;

// The listed machines' apps (as the iMac's, in this process): each with its mock Studio and its fake place host, paired
// below by a code made for that machine.
/** @type {Map<string, Awaited<ReturnType<typeof startDevice>>>} */
const apps = new Map();
for (const m of seeded) {
  if (!m.studioMcp) continue;
  apps.set(m.entry.id, await startDevice({
    secrets: new MemorySecretStore(), loadMeter: loadOf(m.entry.id), placeHost: hosts.get(m.entry.id) ?? null, version: '3.0.0-demo', hostname: m.entry.label,
    platform: m.entry.os === 'mac' ? 'darwin' : 'win32', agentMcpPort: 0, studioMcp: m.studioMcp,
    fetch: (url, o) => (refusesTailnet(m.entry.id) && String(url).includes(TAILNET) ? Promise.reject(new Error(`connect ECONNREFUSED ${TAILNET}`)) : fetch(onThisPc(String(url)), o)),
    connect: (url, o) => new WebSocket(refusesTailnet(m.entry.id) && url.includes(TAILNET) ? url.replace(/\/\/[^/]+/, `//127.0.0.1:${deadPort}`) : onThisPc(url), o),
  }));
}

let stopped = false;
async function stop(code = 0) {
  if (stopped) return;
  stopped = true;
  await imacAgent?.close().catch(() => {});
  await device.stop().catch(() => {});
  await Promise.all([...apps.values()].map((a) => a.stop().catch(() => {})));
  await Promise.race([gw.close().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* best effort */ }
  process.exit(code);
}
process.on('SIGINT', () => { void stop(); });
process.on('SIGTERM', () => { void stop(); });

const base = gw.url.replace(/\/mcp$/, '');
/** A dashboard API call as the hub. @param {string} method @param {string} route @param {*} [body] */
async function api(method, route, body) {
  const res = await fetch(`${base}/api${route}`, { method, headers: { 'content-type': 'application/json', [NETWORK_ADMIN_TOKEN_HEADER]: gw.adminToken() }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
  if (!res.ok) console.warn(`demo: ${method} /api${route} -> ${res.status} ${text.slice(0, 200)}`);
  return json;
}
/** The demo agent's MCP session: it shows as Claude Code in Activity and Connect. */
const DEMO_SESSION = 'demo-session';
gw.router.clients.open(DEMO_SESSION, { name: 'claude-code', version: '2.1.0' });
/** An agent's tool call through the real MCP endpoint path (the router), as an agent would make it. */
async function call(/** @type {string} */ name, /** @type {Record<string, *>} */ { expectError = false, ...a }) {
  const r = await gw.router.call(name, a, { session: DEMO_SESSION });
  if (r?.isError && !expectError) console.warn(`demo: ${name} answered an error: ${String(r.content?.[0]?.text ?? '').slice(0, 300)}`);
  return r;
}

try {
  // Each listed machine's app pairs with a code made for it (Settings' Pair again), one code at a time.
  for (const [id, app] of apps) {
    const made = await api('POST', '/devices/pairing', { attach: id });
    await app.client.pair({ hubUrl: /** @type {string} */ (gw.devices.base), code: made?.code });
  }
  const connected = [...apps.keys()];
  await waitFor(() => connected.every((id) => gw.backends.get(id)?.state === 'connected'), 30000, 'the mock machines to connect');
  gw.store.set({ by: 'demo', rule: 'machines.mode', scope: 'machine', target: 'agent', value: 'playtest' });
  // The hub is in Both by default (hubDefault); this demo's hub is someone's PC, kept for developing.
  gw.store.set({ by: 'demo', rule: 'machines.mode', scope: 'machine', target: 'win', value: 'developer' });
  gw.store.set({ by: 'demo', rule: 'testCopies.maxPerMachine', scope: 'machine', target: 'agent', value: 3 });
  // The pretend machines have no app to report what they are (machines/formFactor.js), and the hub's own probe would
  // read the PC the demo runs on: each Machine type says it.
  for (const m of machines) gw.store.set({ by: 'demo', rule: 'machines.formFactor', scope: 'machine', target: m.id, value: m.id === 'agent' || m.id === 'laptop' ? 'laptop' : 'desktop' });
  gw.store.set({ by: 'demo', rule: 'uploads.autoUpload.images', value: true });

  // Sign-in, read from each machine's (fake) Studio logs: Second PC shows the login dialog.
  for (const id of connected) hosts.get(id)?.logSignIn(id === 'igloo' || (STALE && id === 'laptop') ? 'dialog' : 'success', Date.now() - (id === 'igloo' ? 12 : 90) * MINUTE);
  await Promise.all(connected.map((id) => gw.features.signIn.watch.check(id, { maxAgeMs: 0 })));
  if (STALE) {
    const build = hosts.get('build');
    if (build) build.account = { userId: '10000000009', settings: { 10000000009: '{\n    "integrations": {\n        "integrations": []\n    }\n}' } };
    await gw.features.signIn.studioMcp.check('build', { maxAgeMs: 0 });
  }
  if (STALE_LINK) {
    // A playtest still running there holds the restart, so the note stays on screen.
    gw.features.staleLinks.busy = () => ['run_playtest Demo playtest on agent'];
    gw.features.staleLinks.note({ machine: 'agent', studio: null, tool: 'execute_luau', error: 'MCP error -32603: Client proxy is out of date, restart to update' });
    await gw.features.staleLinks.tick();
  }

  // Every Studio listed, with its place read.
  await call('list_roblox_studios', { intent: 'See which Studios are open' });
  await waitFor(() => gw.features.studios.studios.snapshot().filter((s) => s.place).length >= connected.length, 15000, 'places to be read').catch(() => {});

  // Open Cloud keys (the Keys tab), so test copies can download their place. The fake Roblox
  // answers Open Cloud's introspection by key: the second one lacks the badge permission it is used for.
  const DEMO_KEYS = {
    'KEY-DEMO': { name: 'mainaccount', authorizedUserId: 10000000001, enabled: true, expired: false, scopes: [
      { name: 'asset', operations: ['read', 'write'] }, { name: 'universe-places', operations: ['write'] }, { name: 'legacy-asset', operations: ['manage'] },
      { name: 'game-pass', operations: ['write'] }, { name: 'developer-product', operations: ['write'] }] },
    'KEY-DEMO-BADGES': { name: 'altaccount', authorizedUserId: 10000000001, enabled: true, expired: false, scopes: [
      { name: 'asset', operations: ['read', 'write'] }, { name: 'game-pass', operations: ['write'], universeIds: ['6011'] }] },
  };
  roblox.routes.introspect = (/** @type {*} */ c) => {
    if (c.host !== 'apis.roblox.com' || c.path !== '/api-keys/v1/introspect') return null;
    const known = DEMO_KEYS[/** @type {keyof typeof DEMO_KEYS} */ (JSON.parse(c.text).apiKey)];
    // DEMO_KEY_NO_PUBLISH=1: no key may publish (to see the Publish button's disabled reason).
    const body = known && process.env.DEMO_KEY_NO_PUBLISH === '1' ? { ...known, scopes: known.scopes.filter((s) => s.name !== 'universe-places') } : known;
    return new Response(JSON.stringify(body ?? { message: 'Invalid API Key' }), { status: body ? 200 : 401, headers: { 'content-type': 'application/json' } });
  };
  await api('POST', '/keys', { label: 'mainaccount', value: 'KEY-DEMO', uses: [] });
  await api('POST', '/keys', { label: 'altaccount', value: 'KEY-DEMO-BADGES', uses: ['audio', 'badge', 'gamepass'] });
  // A key lands in no slot by itself (ACCOUNTS_KEYS_PICK_ORDER): fill them as the user would, so uploads, place downloads and
  // Publish have a signer. altaccount takes Badges, the slot its missing scope flags; Video stays empty ("No key").
  const keyIds = Object.fromEntries(((await api('GET', '/keys'))?.keys ?? []).map((/** @type {*} */ k) => [k.label, k.id]));
  for (const use of ['image', 'audio', 'model', 'gamepass', 'product', 'place', 'publish']) await api('POST', `/keys/uses/${use}`, { keyId: keyIds.mainaccount });
  await api('POST', '/keys/uses/badge', { keyId: keyIds.altaccount });

  // Two test copies on the MacBook, named by purpose (the Wave 3 one opens once prairie-fort is a project, below).
  hosts.get('agent').plan.windowId = 'alley';
  await call('open_test_copy', { project: 'hollow-game', purpose: 'Alley combat loop', intent: 'Playtest the alley fight after the knockback fix' });

  // Rojo: hollow-game syncs into the hub's Hollow Game (the user's move, through the picker); diamond-dig serves, idle.
  await waitFor(() => gw.features.rojo.api.list().every((p) => p.state === 'running'), 10000, 'Rojo projects to run').catch(() => {});
  await api('POST', '/rojo/projects/hollow-game/sync', { action: 'move', target_studio_id: 'win:harbor' });
  if (SYNC_PAUSED) {
    // What the Rojo feature reports while that reconnect waits for Edit (sync.downOf), shown on the map as it is.
    const map = gw.features.rojo.api.map;
    const since = new Date(Date.now() - 4 * MINUTE).toISOString();
    gw.features.rojo.api.map = (...a) => map(...a).map((/** @type {*} */ e) => (e.project === 'hollow-game'
      ? { ...e, syncing: e.syncing ? { ...e.syncing, connected: false } : e.syncing, syncDown: { studioId: 'win:harbor', label: 'Hollow Game', machine: 'win', since, retrying: true, tries: 0, needed: true, waitingPlay: true } }
      : e));
  }

  // Agents at work, and a few refusals (gateway decisions) on the way.
  await call('execute_luau', { target_studio_id: 'win:dig', datamodel_type: 'Edit', code: 'return #workspace.Loot:GetChildren()', intent: 'Count the loot tables in Diamond Dig' });
  await call('execute_luau', { target_studio_id: 'igloo:orchard', datamodel_type: 'Edit', code: 'return workspace.Waves:GetAttribute("Count")', intent: 'Read the wave spawner settings' });
  await call('open_test_copy', { project: 'hollow-game', machine: 'win', purpose: 'Hub playtest', intent: 'Playtest on the hub', expectError: true });
  await call('rojo_connect', { target_studio_id: 'agent:alley', project: 'hollow-game', intent: 'Sync hollow-game into the copy', expectError: true });
  await call('wait_for_playtest', { target_studio_id: 'agent:alley', intent: 'Wait for my turn to playtest the alley fight' });
  await call('start_stop_play', { target_studio_id: 'agent:alley', is_start: true, intent: 'Start the alley fight' });
  await call('start_stop_play', { target_studio_id: 'agent:alley', is_start: false, intent: 'Stop play' });

  // Test runs: one passes (hollow-game has units and suites), one finds no tests.
  await call('run_playtest', { project: 'hollow-game', intent: 'Release check for Hollow Game' });
  await call('run_playtest', { project: 'diamond-dig', intent: 'Run the Diamond Dig tests', expectError: true });

  // Uploads: a 50-image request with 6 the screening wants a person to see;
  // "Biome decals": 38 clear ones uploaded at once, the 12 it flagged waiting.
  const colours = [[230, 180, 60], [90, 170, 220], [200, 90, 80], [120, 200, 120], [180, 120, 220], [220, 220, 220]];
  const icon = (/** @type {string} */ name, /** @type {number} */ i) => writePng(files, `${name}.png`, 48, 48, (x, y) => {
    const d = Math.hypot(x - 24, y - 24);
    const c = colours[i % colours.length];
    return d < 16 ? [...c, 255] : d < 19 ? [40, 40, 44, 255] : [0, 0, 0, 0];
  });
  const UI = ['coin', 'gem', 'heart', 'shield', 'sword_basic', 'boots', 'map', 'chest', 'key', 'potion', 'star', 'crown', 'bag', 'clock', 'trophy', 'flag', 'gear', 'home', 'lock', 'mail',
    'music', 'pause', 'play', 'plus', 'minus', 'question', 'refresh', 'search', 'settings', 'share', 'shop', 'speed', 'team', 'ticket', 'timer', 'tools', 'trash', 'unlock', 'vip', 'xp'];
  const uiNames = [...UI.slice(0, 44).map((n) => `ui_${n}`), 'skull_badge', 'blood_drop', 'knife_icon', 'bomb_icon', 'warning_sign', 'graffiti_tag'];
  while (uiNames.length < 50) uiNames.splice(uiNames.length - 6, 0, `ui_extra_${uiNames.length}`);
  await call('upload_images', { target_studio_id: 'win:harbor', model: MODEL, description: 'UI icon pack for the Hollow Game shop and HUD.', images: uiNames.map((n, i) => ({ file: icon(n, i) })), intent: 'Upload the UI icon pack' });

  const biomeClear = Array.from({ length: 38 }, (_, i) => `biome_decal_${String(i + 1).padStart(2, '0')}`);
  const biomeFlagged = ['skull_rock', 'mine_bomb', 'rust_dagger', 'blood_spatter', 'warn_post', 'wall_tag_01', 'scope_mark', 'red_splash', 'cave_skull', 'blade_decal', 'hazard_spray', 'blast_mark'];
  await call('upload_images', { target_studio_id: 'win:dig', model: MODEL, description: 'Biome decals', images: biomeClear.map((n, i) => ({ file: icon(n, i + 2) })), intent: 'Upload the biome decals' });
  await call('upload_images', { target_studio_id: 'win:dig', model: MODEL, description: 'Biome decals', images: biomeFlagged.map((n, i) => ({ file: icon(n, i + 3) })), intent: 'Upload the biome decals the screening held back' });
  if (UNSCREENED) {
    const door = ['Charred', 'Heavy', 'Light', 'Clean', 'Rust', 'Scuffed', 'Normal', 'Rough', 'Metal', 'Height', 'Emissive', 'Trim', 'Glass', 'Frame'].map((n) => `door_paint_${n.toLowerCase()}`);
    await call('upload_images', { target_studio_id: 'win:door', model: MODEL, description: 'Back door paint textures', images: door.map((n, i) => ({ file: icon(n, i) })), intent: 'Upload the back door paint textures' });
  }
  await gw.features.uploads.service.settled?.();

  if (SIX) {
    await call('execute_luau', { target_studio_id: 'build:shop', datamodel_type: 'Edit', code: 'return 1', intent: 'Check the shop prices' });
    await call('execute_luau', { target_studio_id: 'laptop:obby', datamodel_type: 'Edit', code: 'return 1', intent: 'Read the obby checkpoints' });
  }

  // A copy is made only from its project's places (TEST_COPIES_ONLY_PROJECT_PLACES): Wave 3 copies prairie-fort's.
  hosts.get('agent').plan.windowId = 'wave3';
  shift = -(idleCloseMinutes() - 6) * MINUTE;
  await call('open_test_copy', { project: 'prairie-fort', place_id: PLACES.orchard.placeId, purpose: 'Wave 3 check', intent: 'Check wave 3 spawns in Prairie Fort' });
  shift = 0;
  // Later launches (Restart, a copy opened from the dashboard) get windows of their own, not Wave 3's id.
  delete hosts.get('agent').plan.windowId;

  // "Agent working": an agent's call is running in the hub's Hollow Game and in the alley copy (until the demo stops).
  const forever = () => new Promise(() => {});
  for (const id of ['win:harbor', 'agent:alley', ...(SIX ? ['build:arena'] : [])]) void gw.features.studios.studios.busyWhile(id, forever);

  // A machine paired by code: Add a machine > Code makes a code, the app on
  // "Studio-iMac" sends it and connects over the device link. Its Studio is the
  // mock, its place host a fake; both answer through the link.
  const code = (await api('POST', '/devices/pairing'))?.code;
  deviceHost.logSignIn('success', Date.now() - 30 * MINUTE);
  await deviceApp.pair({ hubUrl: /** @type {string} */ (gw.devices.base), code });
  await waitFor(() => gw.backends.get(PAIRED)?.state === 'connected', 30000, 'the paired machine to connect');
  await gw.features.signIn.watch.check(PAIRED, { maxAgeMs: 0 });
  await call('list_roblox_studios', { intent: 'See which Studios are open' });
  await call('execute_luau', { target_studio_id: `${PAIRED}:obby`, datamodel_type: 'Edit', code: 'return #workspace.Checkpoints:GetChildren()', intent: 'Count the obby checkpoints on the iMac' });
  // An agent on the iMac, through its own endpoint (no token): its session is the iMac's, so its Connect window shows it.
  const imacMcp = device.agentMcp?.url;
  if (imacMcp) {
    imacAgent = new Client({ name: 'claude-code', version: '2.1.0' });
    await imacAgent.connect(new StreamableHTTPClientTransport(new URL(imacMcp)));
    await imacAgent.callTool({ name: 'list_roblox_studios', arguments: { intent: 'See which Studios are open, from the iMac' } });
    await imacAgent.callTool({ name: 'execute_luau', arguments: { target_studio_id: `${PAIRED}:obby`, datamodel_type: 'Edit', code: 'return workspace.Checkpoints:GetAttribute("Count")', intent: 'Check the obby checkpoints from the iMac' } });
    await imacAgent.callTool({ name: 'report_gateway_problem', arguments: { problem: "screen_capture answered with the picture of the window I had closed a minute before.", tool: 'screen_capture', where: PAIRED, intent: 'Say that the capture was stale' } });
  }
  // Problems with the gateway itself (Activity's Problems): one said three times is one row.
  for (let i = 0; i < 3; i++) await call('report_gateway_problem', { problem: 'open_test_copy said the copy was open, but its window never showed up in list_roblox_studios. I waited four minutes, asked again and got the same answer, so I opened a second copy to go on.', tool: 'open_test_copy', where: 'agent', intent: 'Say that the copy never showed up' });
  // And a serious failure (app.notify.failure), as the MacBook's app tells it.
  apps.get('agent')?.client.reportError('Uncaught error (logged, no dialog; the app keeps running): RangeError: Failed to allocate memory', { kind: 'memory', id: 'demo' });
} catch (e) {
  console.error(`demo: seeding failed: ${e instanceof Error ? e.stack : e}`);
  await stop(1);
}

// --blender: a job on the iMac, and the MacBook overloaded.
if (BLENDER) {
  for (const [rule, value] of /** @type {[string, *][]} */ ([['blender.allowed', true], ['machines.mode', 'both'], ['testCopies.maxPerMachine', 3]])) gw.store.set({ by: 'demo', rule, scope: 'machine', target: PAIRED, value });
  gw.store.set({ by: 'demo', rule: 'health.overload.seconds', value: 1 });
  await call('run_blender', { script: 'import bpy', purpose: 'Bake the harbor lights', intent: 'Bake the light maps', wait_seconds: 0 });
  await waitFor(() => gw.features.blender.rows()[0]?.state === 'running', 15000, 'the Blender job to run');
  await gw.features.deviceLoad.readAll();
  await new Promise((r) => setTimeout(r, 1100));
  await gw.features.deviceLoad.readAll();
  gw.features.deviceHealth.refresh();
}

// --stale-state (2026-12-07 sweep): the "Wave 3 check" copy stops answering (an execute_luau that ran long), and, with
// --machines 6, Build PC's app quits after its windows were listed (edu's reboot). Devices shows the copy grey and Build PC
// with "Can't see its Studios" (HEALTH_STATUS_COPY_NOT_ANSWERING_QUIET, HEALTH_MAP_WINDOWS_NEED_LINK).
if (STALE_STATE) {
  const stuck = () => gw.features.studios.studios.healthMonitor.timedOut('agent:wave3', { error: 'MCP error -32001: Request timed out', tool: 'execute_luau', severe: true });
  stuck();
  setInterval(stuck, 3000).unref?.();
  await apps.get('build')?.stop(); // its link drops and stays down: nothing restarts the app
}

// --relay-slow: Diamond Dig's relay check, as the background one would run it.
if (RELAY_SLOW) {
  const check = await gw.features.transfer.transferCheck('win:dig');
  if (check.mode !== 'inline') console.error(`demo: --relay-slow: the relay check answered ${JSON.stringify(check)}`);
  gw.features.deviceHealth.refresh();
}

// --route-fail: the MacBook's route list puts Tailscale first (Settings › the machine › Connection), and its app dials
// them again from the top (the tailnet it can't reach, then the LAN), so its next welcome carries the failed Tailscale
// try with its cause (route-results).
if (ROUTE_FAIL) {
  const mac = apps.get('agent');
  await waitFor(() => gw.devices.connected('agent'), 30000, 'the MacBook connected');
  gw.store.set({ by: 'demo', rule: 'devices.routes', scope: 'machine', target: 'agent', value: ['tailscale', 'lan'] });
  gw.devices.routesChanged();
  await new Promise((r) => setTimeout(r, 500));
  mac?.client.reconnect();
  await waitFor(() => (gw.devices.routeList('agent') ?? []).some((r) => r.kind === 'tailscale' && r.state === 'offline'), 30000, "the MacBook's failed Tailscale try")
    .catch((e) => { console.error(JSON.stringify({ list: gw.devices.routeList('agent'), d: gw.devices.describe('agent'), l: gw.devices.listening, r: gw.devices.routes(), t: gw.devices.tailnet })); throw e; });
}

// --sync-down: prairie-fort syncs into Second PC's window, picked on the dashboard, then Second PC's app quits.
if (SYNC_DOWN) {
  const out = await gw.features.rojo.api.pick('prairie-fort', { action: 'move', target_studio_id: 'igloo:orchard' });
  if (!out?.ok) console.error(`demo: --sync-down: the move answered ${JSON.stringify(out)}`);
  await apps.get('igloo')?.stop();
}

// Keep the "Wave 3 check" copy about 6 minutes from closing, and the Studio list fresh.
const keepAlive = setInterval(() => {
  const wave = gw.features.testCopies.copies.byTarget('agent:wave3');
  if (wave && Date.parse(wave.lastUsedAt) + (idleCloseMinutes() - 5) * MINUTE < Date.now()) {
    shift = -(idleCloseMinutes() - 6) * MINUTE;
    gw.features.testCopies.copies.touch('agent:wave3');
    shift = 0;
  }
  void gw.router.call('list_roblox_studios', {}).catch(() => {});
}, 20000);
keepAlive.unref?.();

// Settings › People: Alex uses the MacBook too, Kim the iMac; nobody in particular the test PC. Fixer is a bot, Nightly one that asks.
await api('POST', '/people', { login: 'alex@example.com', powers: ['publish', 'approve', 'studios', 'pcs', 'settings'] });
await api('POST', '/people', { login: 'kim@example.com', powers: ['approve', 'studios'] });
await api('POST', '/people/pcs/agent', { login: 'alex@example.com' });
await api('POST', `/people/pcs/${PAIRED}`, { login: 'kim@example.com' });
for (const [name, powers, why] of [['Fixer', ['look', 'fix', 'settings', 'commands', 'restart'], 'I keep the PCs running.'], ['Nightly', ['look', 'fix'], 'I run the tests at night and end what is stuck.']]) {
  await gw.router.call('agent_access', { name, powers, why, intent: 'Ask for access' });
}
await api('POST', `/agents/${(await api('GET', '/agents')).agents.find((/** @type {*} */ a) => a.name === 'Fixer').id}`, { powers: ['look', 'fix', 'settings', 'commands', 'restart'] });

const macToken = await api('POST', '/devices/agent/tokens');
const deviceSecretsValue = await deviceSecrets.get(DEVICES_CLIENT_PAIRING_SECRET_NAME).catch(() => null);
if (OBSERVE) gw.router.mode = 'observe';
// Studio-iMac's own view: the hub's dashboard on the device port, with the token its app holds (as its app shell opens it).
const imacToken = (() => { try { return JSON.parse(String(deviceSecretsValue)).token; } catch { return null; } })();
const deviceBase = gw.devices.base;
const urls = {
  base, admin: `${base}/#admin=${gw.adminToken()}`, device: macToken?.token ? `${base}/#device=${macToken.token}` : null,
  devicePort: gw.devices.listening.port,
  imac: imacToken ? { dashboard: `${deviceBase}/#device=${imacToken}`, connect: `${deviceBase}/#/connect&device=${imacToken}`, mcp: device.agentMcp?.url ?? null } : null,
};
console.log(`Demo gateway (${gw.router.mode} mode, ${gw.backends.size} machines, each through its app; '${PAIRED}' joined from Add a machine) on ${base}`);
if (URL_FILE) {
  fs.writeFileSync(path.resolve(URL_FILE), `${JSON.stringify(urls, null, 2)}\n`);
  console.log(`Dashboard:       ${base}/ (tokens in ${path.resolve(URL_FILE)})`);
  console.log(`Studio-iMac:     ${deviceBase}/ (its dashboard, view-only; token in the url file); agents there: ${device.agentMcp?.url ?? 'none'}`);
} else {
  console.log(`Dashboard: ${urls.admin}`);
  if (urls.device) console.log(`Device:    ${urls.device}`);
  console.log(`Studio-iMac: ${deviceBase}/ (give --url-file for its token); agents there: ${device.agentMcp?.url ?? 'none'}`);
}
console.log('Ctrl+C stops it.');
