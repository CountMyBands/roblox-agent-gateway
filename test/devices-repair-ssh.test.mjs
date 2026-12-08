// DEVICES_REPAIR_OVER_SSH: the hub re-pairs a Mac without the Mac ever
// reading its keychain: a new token, written with the hub's address and pin
// into the Mac's pairing.json on stdin over the machine's own SSH command,
// then the machine's other tokens revoked. A fake runner stands in for ssh;
// the secret store is in memory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAuth } from '../src/core/auth.js';
import { createPairing } from '../src/machines/pairing.js';
import { repairTarget } from '../app/shell.js';
import { MemorySecretStore } from '../src/secrets/index.js';
import { DEVICES_CLIENT_PAIRING_SECRET_NAME, DEVICES_MAC_PAIRING_FILE } from '../src/constants/devices.js';

const mac = { id: 'agent', label: 'MacBook', os: 'mac', transport: { kind: 'ssh', command: 'ssh', args: ['-T', 'me@mac.example', 'placeholder'] } };
const activity = { decide: (d) => ({ ...d, forAgent: () => d.summary }), event: () => {} };
const bearer = (token) => ({ headers: { authorization: `Bearer ${token}` } });

function setup({ answer = { code: 0, stdout: 'REPAIRtrue\n', stderr: '' }, machine = mac } = {}) {
  const secrets = new MemorySecretStore();
  const auth = createAuth({ secrets, adminToken: 'admin', machines: () => ['agent', 'win'] });
  const runs = [];
  const run = async (command, args, o) => { runs.push({ command, args, input: o?.input }); return answer; };
  const pairing = createPairing({
    auth, registry: /** @type {*} */ ({}), activity: /** @type {*} */ (activity),
    hubAddress: () => ({ kind: 'tailscale', url: 'http://hub.tail.ts.net:4760' }), hubPin: async () => 'ab'.repeat(32),
    machineOf: (id) => (id === machine.id ? machine : null), run,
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
  const pc = setup({ machine: { ...mac, os: 'windows' } });
  await assert.rejects(pc.pairing.repairOverSsh('agent'), /not a Mac/);
  await assert.rejects(pc.pairing.repairOverSsh('nope'), /No machine/);
  assert.equal(pc.runs.length, 0);
  assert.equal(repairTarget(['app.exe', '--repair-device', 'agent']), 'agent');
  assert.equal(repairTarget(['app.exe', '--repair-device', 'a;rm -rf /']), null);
  assert.equal(repairTarget(['app.exe', '--hidden']), null);
  // A second start as Chromium hands it over: its own switches land between the flag and the name.
  assert.equal(repairTarget(['app.exe', '--repair-device', '--allow-file-access-from-files', '--original-process-start-time=1', 'agent']), 'agent');
  assert.equal(repairTarget(['app.exe', '--allow-file-access-from-files', '--repair-device=agent']), 'agent');
  assert.equal(repairTarget(['app.exe', '--repair-device', '--allow-file-access-from-files']), null);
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
