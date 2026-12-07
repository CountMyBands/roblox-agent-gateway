#!/usr/bin/env node
// A fresh install, as a stranger's first start of the app: the full gateway
// (src/core/gateway.js) in a new temp data folder on a free loopback port,
// with only what the app's first run writes (this PC as the one machine,
// app/shell.js thisPc) and nothing else: no projects, keys, uploads, other
// machines or history. This PC's Studio MCP server is the mock
// (test/mock-studio-backend.mjs) with no Studio open, unless --studio.
// Nothing reaches a real machine, Studio, Roblox, Rojo or the network, the
// same fakes as bin/demo.mjs (Add a machine > SSH answers from a fake ssh:
// see demo.mjs). For the onboarding audit and first-run screens.
//
//   node bin/fresh.mjs [--port <n>] [--studio] [--url-file <file.json>]
//
//   --studio    one Studio is open on this PC (an untitled place).
//   --url-file  writes {base, admin, mcp} there (the admin token only there, never printed).
//
// Ctrl+C stops it and deletes its temp folder.
import fs from 'node:fs';
import path from 'node:path';
import { createGateway } from '../src/core/gateway.js';
import { FakeClock, FakePlaceHost, FakeStudios } from '../src/machines/placeHostFake.js';
import { MOCK, testDeps, tmpDir } from '../test/helpers.mjs';

const args = process.argv.slice(2);
const opt = (/** @type {string} */ name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const URL_FILE = opt('--url-file');
const PORT = opt('--port') ? Number(opt('--port')) : 0;
const STUDIO = args.includes('--studio');
/** Ports a fresh run must never take: the live gateway's, v2's Rojo manager and the v3 dev ports. */
const RESERVED = new Set([4747, 4748, 4750, 4760, 5747, 5760, 5761, 34871]);
if (RESERVED.has(PORT)) {
  console.error(`Port ${PORT} belongs to the live gateway or Rojo; leave --port out for a free one.`);
  process.exit(2);
}

const dataDir = tmpDir();
const studios = STUDIO ? [{ id: 'untitled', name: 'Place1' }] : [];
// The first run's machine (app/shell.js thisPc), with the mock in place of Studio's mcp.bat.
const machines = [{
  id: process.platform === 'darwin' ? 'mac' : 'win', label: process.platform === 'darwin' ? 'This Mac' : 'This PC', enabled: true,
  transport: { kind: 'local', command: process.execPath, args: [MOCK], env: { MOCK_NAME: 'this-pc', MOCK_STUDIOS: JSON.stringify(studios), MOCK_PLACES: '{}' } },
}];
const machinesFile = path.join(dataDir, 'machines.json');
fs.writeFileSync(machinesFile, JSON.stringify({ machines }, null, 2));

const clock = new FakeClock(Date.now());
const host = new FakePlaceHost({ machine: machines[0].id, os: process.platform === 'darwin' ? 'mac' : 'windows', remote: false, clock, studios: new FakeStudios(), disk: true });

const gw = await createGateway({
  machines, machinesFile, dataDir, port: PORT, mode: 'full', devicePort: 0,
  deps: testDeps({
    devices: { run: async () => ({ code: 1, stdout: '', stderr: 'no tailscale here' }) },
    placeHost: (/** @type {string} */ m) => (m === machines[0].id ? host : null),
    // Add a machine > SSH: the same fake ssh as the demo (an address with "pc" or "win" is a Windows PC, else a Mac).
    addMachines: {
      start: () => {},
      run: async (/** @type {string} */ _command, /** @type {string[]} */ a) => {
        const target = String(a.at(-2) ?? '');
        if (/far/i.test(target)) return { code: 255, stdout: '', stderr: `ssh: connect to host ${target} port 22: Connection timed out` };
        if (/pc|win/i.test(target)) return String(a.at(-1)).startsWith('uname') ? { code: 1, stdout: '', stderr: "'uname' is not recognized" } : { code: 0, stdout: 'GATEWAY_JSON:{"os":"windows","studio":true}\n', stderr: '' };
        return { code: 0, stdout: 'Darwin\nGATEWAY_JSON:{"studio":true}\n', stderr: '' };
      },
    },
    features: { rojo: { pickerHome: path.join(dataDir, 'home'), reveal: async () => {} } },
  }),
});

const base = gw.url.replace(/\/mcp$/, '');
const urls = { base, admin: `${base}/#admin=${gw.adminToken()}`, mcp: gw.url, dataDir };
if (URL_FILE) {
  fs.writeFileSync(path.resolve(URL_FILE), `${JSON.stringify(urls, null, 2)}\n`);
  console.log(`Fresh install: ${base}/ (token in ${path.resolve(URL_FILE)}); agents: ${gw.url}`);
} else {
  console.log(`Fresh install: ${urls.admin}`);
  console.log(`Agents: ${gw.url}`);
}

let stopped = false;
async function stop() {
  if (stopped) return;
  stopped = true;
  await Promise.race([gw.close().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* best effort */ }
  process.exit(0);
}
process.on('SIGINT', () => { void stop(); });
process.on('SIGTERM', () => { void stop(); });
