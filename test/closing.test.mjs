// closing.mjs: a test that fails before its own clean-up still ends its file. A small test file that opens a gateway, a
// server and an app, then fails, runs in a process of its own; before closing.mjs that process never ended.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const url = (/** @type {string} */ file) => JSON.stringify(new URL(file, import.meta.url).href);

test('a test that fails with a gateway, an app and a server open fails its file, and the file ends', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'closing-'));
  const file = path.join(dir, 'fails.test.mjs');
  fs.writeFileSync(file, `
import test from 'node:test';
import net from 'node:net';
import { closing, createDeviceClient, createGateway } from ${url('./closing.mjs')};
import { MOCK, mockMachine, testDeps, tmpDir, waitFor } from ${url('./helpers.mjs')};
import { MemorySecretStore } from ${url('../src/secrets/index.js')};
test('fails before its clean-up', async () => {
  const gw = await createGateway({ machines: [mockMachine('win')], dataDir: tmpDir(), port: 0, devicePort: 0, mode: 'full', deps: testDeps({ addMachines: { randomCode: () => '424242' } }) });
  await waitFor(() => gw.backends.get('win')?.state === 'connected', 150_000, 'the hub machine');
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  closing(server);
  const app = createDeviceClient({ secrets: new MemorySecretStore(), version: '3.0.0-test', hostname: 'laptop', platform: 'win32', studioMcp: { kind: 'local', command: process.execPath, args: [MOCK], env: {} } });
  app.start();
  throw new Error('fails on purpose');
});
test('the next test runs', () => {});
`);
  // NODE_TEST_CONTEXT: node --test inside a test file would otherwise run nothing.
  const r = spawnSync(process.execPath, ['--test', file], { cwd: path.dirname(dir), env: { ...process.env, NODE_TEST_CONTEXT: undefined }, encoding: 'utf8', windowsHide: true, timeout: 360_000 });
  const said = `${r.stdout}${r.stderr}`;
  assert.equal(r.signal, null, `the file never ended:\n${said}`);
  assert.equal(r.status, 1, said);
  assert.match(said, /fails on purpose/);
  assert.match(said, /pass 1\b/, 'the next test still ran');
});
