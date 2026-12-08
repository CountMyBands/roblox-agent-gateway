// DEVICES_REPAIR_OVER_SSH: the hub re-pairs a Mac without the Mac ever
// reading its keychain: a new token, written with the hub's address and pin
// into the Mac's pairing.json on stdin over the machine's own SSH command,
// then the machine's other tokens revoked. A fake runner stands in for ssh;
// the secret store is in memory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAuth } from '../src/core/auth.js';
import { createPairing } from '../src/machines/pairing.js';
import { pairFileOf, repairTarget } from '../app/shell.js';
import { MemorySecretStore } from '../src/secrets/index.js';
import { MARK, decodePowerShell } from '../src/machines/hosts/common.js';
import { DEVICES_CLIENT_PAIRING_SECRET_NAME, DEVICES_MAC_PAIRING_FILE } from '../src/constants/devices.js';

const mac = { id: 'agent', label: 'MacBook', os: 'mac', transport: { kind: 'ssh', command: 'ssh', args: ['-T', 'me@mac.example', 'placeholder'] } };
const activity = { decide: (d) => ({ ...d, forAgent: () => d.summary }), event: () => {} };
const bearer = (token) => ({ headers: { authorization: `Bearer ${token}` } });

function setup({ answer = { code: 0, stdout: 'REPAIRtrue\n', stderr: '' }, answers = null, machine = mac, hubRoutes = () => [], minAppVersion = undefined } = {}) {
  const secrets = new MemorySecretStore();
  const auth = createAuth({ secrets, adminToken: 'admin', machines: () => ['agent', 'win'] });
  const runs = [];
  const run = async (command, args, o) => { runs.push({ command, args, input: o?.input }); return answers ? answers.shift() : answer; };
  const pairing = createPairing({
    auth, registry: /** @type {*} */ ({}), activity: /** @type {*} */ (activity),
    hubAddress: () => ({ kind: 'tailscale', url: 'http://hub.tail.ts.net:4760' }), hubPin: async () => 'ab'.repeat(32),
    machineOf: (id) => (id === machine.id ? machine : null), run, hubRoutes, minAppVersion,
  });
  return { auth, pairing, runs };
}

test('re-pair over SSH: a fresh token goes into the Mac\'s pairing file on stdin, and only then are the old tokens revoked', async () => {
  const s = setup();
  const old = await s.auth.issueDeviceToken('agent');
  assert.deepEqual(await s.auth.callerOf(bearer(old)), { device: 'agent' });

  const done = await s.pairing.repairOverSsh('agent');
  assert.equal(done.revoked, 1);
  assert.match(done.file, new RegExp(`${DEVICES_MAC_PAIRING_FILE}$`));
  assert.equal(s.runs.length, 1);
  const [{ command, args, input }] = s.runs;
  assert.equal(command, 'ssh');
  assert.deepEqual(args.slice(0, 2), ['-T', 'me@mac.example'], "the machine's own ssh, its remote command swapped");
  const script = args.at(-1);
  assert.match(script, /umask 077/);
  assert.match(script, /chmod 600/);
  assert.match(script, /Library\/Application Support\/agent-gateway-v3/);
  assert.doesNotMatch(script, /[0-9a-f]{40}/, 'the token is never on the command line');

  const written = JSON.parse(input.toString('utf8'));
  const p = JSON.parse(written[DEVICES_CLIENT_PAIRING_SECRET_NAME].value);
  assert.equal(p.machine, 'agent');
  assert.equal(p.hubUrl, 'http://hub.tail.ts.net:4760');
  assert.equal(p.hubPin, 'ab'.repeat(32));
  assert.equal(p.hubTls, undefined, 'the pin alone means TLS on the LAN');
  assert.deepEqual(await s.auth.callerOf(bearer(p.token)), { device: 'agent' }, 'the new token works');
  assert.equal(await s.auth.callerOf(bearer(old)), null, 'the old one is revoked');
});

test('one token per machine: pairing again replaces the old token at once (the user, 2026-12-08)', async () => {
  const s = setup();
  const first = await s.auth.issueDeviceToken('agent');
  const second = await s.auth.issueDeviceToken('agent');
  assert.equal(await s.auth.callerOf(bearer(first)), null, 'the old token stops working');
  assert.deepEqual(await s.auth.callerOf(bearer(second)), { device: 'agent' }, 'the newest works');
  // Held while a re-pair writes the new one (keepOthers), then revoked by the caller.
  const third = await s.auth.issueDeviceToken('agent', { keepOthers: true });
  assert.deepEqual(await s.auth.callerOf(bearer(second)), { device: 'agent' });
  assert.equal(await s.auth.revokeDeviceTokens('agent', { keep: third }), 1);
  assert.equal(await s.auth.callerOf(bearer(second)), null);
});

test('re-pair over SSH: a write that fails revokes only the new token and keeps the old one', async () => {
  const s = setup({ answer: { code: 255, stdout: '', stderr: 'Connection refused' } });
  const old = await s.auth.issueDeviceToken('agent');
  await assert.rejects(s.pairing.repairOverSsh('agent'), /Connection refused/);
  const p = JSON.parse(JSON.parse(s.runs[0].input.toString('utf8'))[DEVICES_CLIENT_PAIRING_SECRET_NAME].value);
  assert.equal(await s.auth.callerOf(bearer(p.token)), null, 'the unused new token is gone');
  assert.deepEqual(await s.auth.callerOf(bearer(old)), { device: 'agent' }, 'the Mac keeps working on its old token');
});

test('re-pair over SSH refuses what is not a Mac reached over SSH, and the flag parses safely', async () => {
  const pc = setup({ machine: { ...mac, os: 'linux' } });
  await assert.rejects(pc.pairing.repairOverSsh('agent'), /neither a Mac nor a Windows PC/);
  await assert.rejects(pc.pairing.repairOverSsh('nope'), /No machine/);
  assert.equal(pc.runs.length, 0);
  assert.equal(repairTarget(['app.exe', '--repair-device', 'agent']), 'agent');
  assert.equal(repairTarget(['app.exe', '--repair-device', 'a;rm -rf /']), null);
  assert.equal(repairTarget(['app.exe', '--hidden']), null);
  // A second start as Chromium hands it over: its own switches land between the flag and the name.
  assert.equal(repairTarget(['app.exe', '--repair-device', '--allow-file-access-from-files', '--original-process-start-time=1', 'agent']), 'agent');
  assert.equal(repairTarget(['app.exe', '--allow-file-access-from-files', '--repair-device=agent']), 'agent');
  assert.equal(repairTarget(['app.exe', '--repair-device', '--allow-file-access-from-files']), null);
  // --pair-file reads the same way (a Windows PC's re-pair request).
  const FILE = 'C:\\Users\\me\\AppData\\Roaming\\data\\pair-request.json';
  assert.equal(pairFileOf(['app.exe', '--hidden', '--pair-file', FILE]), FILE);
  assert.equal(pairFileOf(['app.exe', '--hidden', '--pair-file', '--allow-file-access-from-files', '--original-process-start-time=1', FILE]), FILE);
  assert.equal(pairFileOf(['app.exe', `--pair-file=${FILE}`]), FILE);
  assert.equal(pairFileOf(['app.exe', '--pair-file', '--hidden']), null);
  assert.equal(pairFileOf(['app.exe', '--hidden']), null);
});

// ------------------------------------------------------------------ a Windows PC: a one-time code its app uses itself

const pc = { id: 'agent', label: 'Spare PC', os: 'windows', transport: { kind: 'ssh', command: 'ssh', args: ['-T', 'me@pc.example', 'placeholder'] } };
const ROUTES = () => [{ kind: 'lan', url: 'ws://192.0.2.10:4760/devices' }, { kind: 'tailscale', url: 'ws://hub.tail.ts.net:4760/devices' }];
const found = (o) => ({ code: 0, stdout: `${MARK}${JSON.stringify({ exe: 'C:\\Users\\me\\AppData\\Local\\Programs\\Roblox Agent Gateway\\Roblox Agent Gateway.exe', version: '3.0.205', session: true, ...o })}\n`, stderr: '' });
const scriptOf = (r) => decodePowerShell(r.args.at(-1).split(' ').at(-1));

test("re-pair a Windows PC over SSH: a one-time code for that machine goes with the hub's addresses (the LAN first) on stdin, and its app, started with --pair-file in the user's session, gets a token with it", async () => {
  const s = setup({ machine: pc, hubRoutes: ROUTES, answers: [found(), { code: 0, stdout: `${MARK}{"ok":true}\n`, stderr: '' }] });
  const old = await s.auth.issueDeviceToken('agent');
  const done = await s.pairing.repairOverSsh('agent');
  assert.equal(done.machine, 'agent');
  assert.equal(done.version, '3.0.205');
  assert.deepEqual(done.hubs, ['http://192.0.2.10:4760', 'http://hub.tail.ts.net:4760']);
  assert.equal(s.runs.length, 2, 'one read (the app, its version, a session), one request');
  const request = JSON.parse(s.runs[1].input.toString('utf8'));
  assert.deepEqual(request.hubs, done.hubs);
  assert.match(request.code, /^\d+$/);
  assert.equal(s.pairing.status().state, 'waiting');
  assert.equal(s.pairing.status().attach, 'agent', 'the code is for this machine');
  const script = scriptOf(s.runs[1]);
  assert.match(script, /--hidden --pair-file/);
  assert.match(script, /LogonType Interactive/);
  assert.match(script, /\$input/, 'the request comes on stdin');
  // A decoded name passed bare to Join-Path reaches it as a byte array and a stray argument (2026-12-08, live on a PC).
  assert.match(script, /\$f=Join-Path \(Join-Path \$env:APPDATA \(\[Text\.Encoding\]::UTF8\.GetString\([^\n]*\)\)\) \(\[Text\.Encoding\]::UTF8\.GetString\(/);
  for (const r of s.runs) assert.ok(!r.args.join(' ').includes(request.code) && !scriptOf(r).includes(request.code), 'the code is never on a command line');
  assert.deepEqual(await s.auth.callerOf(bearer(old)), { device: 'agent' }, 'the old token works until the app uses the code');
  // The app exchanges the code as any pairing does (POST /api/pair): a token for the same machine, the old one revoked.
  const paired = await s.pairing.exchange({ code: request.code, hostname: 'SPARE-PC', os: 'win32' });
  assert.equal(paired.machine, 'agent');
  assert.equal(paired.hubCert.sha256, 'ab'.repeat(32), 'with the pin: the LAN over TLS from now on');
  assert.deepEqual(await s.auth.callerOf(bearer(paired.token)), { device: 'agent' });
  assert.equal(await s.auth.callerOf(bearer(old)), null);
});

test('re-pair a Windows PC over SSH: an app too old to read the request, no one logged on or no app is refused before any code; a request that fails cancels its code', async () => {
  const older = setup({ machine: pc, hubRoutes: ROUTES, answers: [found({ version: '3.0.201' })] });
  await assert.rejects(older.pairing.repairOverSsh('agent'), /has app 3\.0\.201, older than 3\.0\.204, the first that reads a re-pair request \(DEVICES_REPAIR_MIN_APP_VERSION\): update it first/);
  assert.equal(older.runs.length, 1);
  assert.equal(older.pairing.status().state, 'none', 'no code was made');
  const nobody = setup({ machine: pc, hubRoutes: ROUTES, answers: [found({ session: false })] });
  await assert.rejects(nobody.pairing.repairOverSsh('agent'), /No one is logged on to 'agent'/);
  const none = setup({ machine: pc, hubRoutes: ROUTES, answers: [found({ exe: '' })] });
  await assert.rejects(none.pairing.repairOverSsh('agent'), /not installed/);
  const failed = setup({ machine: pc, hubRoutes: ROUTES, answers: [found(), { code: 0, stdout: `${MARK}{"error":"Access is denied."}\n`, stderr: '' }] });
  await assert.rejects(failed.pairing.repairOverSsh('agent'), /Access is denied/);
  assert.equal(failed.pairing.status().state, 'none', 'the code is cancelled');
  // An app behind the hub but new enough to read the request is asked (3.0.204 under a 3.0.205 hub, 2026-12-08).
  const behind = setup({ machine: pc, hubRoutes: ROUTES, answers: [found({ version: '3.0.204' }), { code: 0, stdout: `${MARK}{"ok":true}\n`, stderr: '' }] });
  assert.equal((await behind.pairing.repairOverSsh('agent')).version, '3.0.204');
  const later = setup({ machine: pc, hubRoutes: ROUTES, minAppVersion: '3.1.0', answers: [found({ version: '3.0.205' })] });
  await assert.rejects(later.pairing.repairOverSsh('agent'), /older than 3\.1\.0/);
});

test('re-pair over SSH through the gateway: an SSH machine whose Studio MCP is a Mac app counts as a Mac with no os in its config', async () => {
  const { createGateway } = await import('../src/core/gateway.js');
  const { testDeps, tmpDir } = await import('./helpers.mjs');
  const fs = await import('node:fs');
  const dataDir = tmpDir();
  const runs = [];
  const run = async (command, args, o) => { runs.push({ command, args, input: o?.input }); return { code: 0, stdout: 'REPAIRtrue\n', stderr: '' }; };
  const machine = { id: 'agent', label: "Alex's MacBook (SSH)", enabled: false, transport: { kind: 'ssh', command: 'ssh', args: ['-T', 'me@mac.example', '/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP'], env: {} } };
  const gw = await createGateway({ machines: [machine], dataDir, port: 0, deps: testDeps({ addMachines: { run } }) });
  try {
    // No device address is open in a test, so it stops there: past the Mac check, before any token or ssh.
    await assert.rejects(gw.adding.pairing.repairOverSsh('agent'), /no address a device can dial/);
    assert.equal(runs.length, 0);
  } finally {
    await gw.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
