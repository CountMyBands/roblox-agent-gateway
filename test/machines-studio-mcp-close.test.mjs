// Closing a Studio MCP link leaves nothing it started running (HEALTH_STUDIO_MCP_END_WAIT_MS). On Windows the server
// runs under cmd.exe (mcp.bat): one that had stopped answering outlived its link and kept the port every Studio there
// connects to, so no test copy connected on that machine again (2026-12-31).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { studioMcpTransport } from '../src/machines/backend.js';
import { killProcessTree, pidAlive } from '../src/core/processes.js';
import { tmpDir, waitFor } from './helpers.mjs';

const END_WAIT_MS = 300;

/**
 * A stand-in server that notes its pid; stuck: it never reads its input, so it never sees it close.
 * @param {import('node:test').TestContext} t @param {{stuck: boolean}} o
 */
function server(t, { stuck }) {
  const dir = tmpDir();
  const script = path.join(dir, 'server.mjs');
  const noted = path.join(dir, 'pid.txt');
  fs.writeFileSync(script, `import fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(noted)}, String(process.pid));\n${stuck ? '' : "process.stdin.on('end', () => process.exit(0));\nprocess.stdin.resume();\n"}setInterval(() => {}, 60_000);\n`, 'utf8');
  const pid = () => (fs.existsSync(noted) ? Number(fs.readFileSync(noted, 'utf8')) : 0);
  t.after(() => { if (pidAlive(pid())) process.kill(pid(), 'SIGKILL'); });
  return { dir, script, pid };
}

test('Windows: a stuck server under a .bat ends with its link, not only the cmd.exe around it', { skip: process.platform !== 'win32' }, async (t) => {
  const s = server(t, { stuck: true });
  fs.writeFileSync(path.join(s.dir, 'mcp.bat'), `@echo off\r\n"${process.execPath}" "${s.script}" %*\r\n`, 'utf8');
  const link = studioMcpTransport({ kind: 'local', command: 'cmd.exe', args: ['/c', `cd /d ${s.dir} && .\\mcp.bat`], env: {} }, { endWaitMs: 2_000 });
  let closed = 0;
  link.onclose = () => { closed += 1; };
  await link.start();
  await waitFor(() => s.pid() > 0, 10_000, 'the server to note its pid');
  assert.notEqual(link.pid, s.pid(), 'the server runs under cmd.exe');
  await link.close();
  await waitFor(() => !pidAlive(s.pid()), 5_000, 'the stuck server to end');
  await waitFor(() => closed === 1, 5_000, 'the link to say once that it closed');
});

test('a stuck server is killed once, by its tree, however often the link is closed', async (t) => {
  const s = server(t, { stuck: true });
  /** @type {number[]} */
  const killed = [];
  const link = studioMcpTransport({ kind: 'local', command: process.execPath, args: [s.script], env: {} },
    { endWaitMs: END_WAIT_MS, killTree: async (pid) => { killed.push(pid); await killProcessTree(pid); } });
  await link.start();
  await waitFor(() => s.pid() > 0, 10_000, 'the server to note its pid');
  await Promise.all([link.close(), link.close()]);
  await link.close();
  assert.deepEqual(killed, [s.pid()]);
  await waitFor(() => !pidAlive(s.pid()), 5_000, 'the stuck server to end');
});

test('a server that ends when its input closes is not killed', async (t) => {
  const s = server(t, { stuck: false });
  /** @type {number[]} */
  const killed = [];
  const link = studioMcpTransport({ kind: 'local', command: process.execPath, args: [s.script], env: {} }, { endWaitMs: 10_000, killTree: async (pid) => { killed.push(pid); } });
  await link.start();
  await waitFor(() => s.pid() > 0, 10_000, 'the server to note its pid');
  await link.close();
  assert.equal(pidAlive(s.pid()), false);
  assert.deepEqual(killed, []);
});

test('a kill that never ends does not hold the close up', async (t) => {
  const s = server(t, { stuck: true });
  const link = studioMcpTransport({ kind: 'local', command: process.execPath, args: [s.script], env: {} }, { endWaitMs: END_WAIT_MS, killTree: () => new Promise(() => {}) });
  await link.start();
  await waitFor(() => s.pid() > 0, 10_000, 'the server to note its pid');
  await link.close();
  await waitFor(() => !pidAlive(s.pid()), 10_000, 'the process itself to be ended the SDK\'s way');
});
