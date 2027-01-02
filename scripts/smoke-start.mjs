// Starts a packed build's gateway beside the live one and asks it for /api/status and the dashboard, so
// npm run update never swaps in a build that cannot start (2026-12-06: a pack missing
// most of its modules stopped on an error box at start and the gateway was down 3 minutes).
//
//   "<new build>\Roblox Agent Gateway.exe" scripts/smoke-start.mjs "<new build>\resources\app.asar" [<live rules.json>]
//   (with ELECTRON_RUN_AS_NODE=1: the new build's own Electron runs this as Node)
//
// The gateway comes from inside the app.asar, with the modules packed there, in observe
// mode (it never launches, edits or uploads), with no machines, a fresh data folder holding
// a copy of the live rules.json when one is given (a settings migration that throws on the
// live values is caught here), and ports the OS picks (never the live 4747/4748/4750/4760/34871). Its Electron must also
// unpack zstd, which saved places are packed with (zstd-check.mjs). Prints one line:
// "SMOKE OK <version>" and exits 0, or "SMOKE FAILED <why>" and exits 1.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import { dashboardProblem } from './dashboard-check.mjs';
import { zstdProblem } from './zstd-check.mjs';

const asar = process.argv[2];
const liveRules = process.argv[3];
const fail = (why) => { console.log(`SMOKE FAILED ${String(why).split('\n')[0]}`); process.exit(1); };
if (!asar || !fs.existsSync(asar)) fail(`no app.asar at ${asar}`);
const noZstd = await zstdProblem(zlib);
if (noZstd) fail(`this build can't read saved places: ${noZstd}`);

/** A port the OS has free right now. @returns {Promise<number>} */
const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => { const { port } = /** @type {net.AddressInfo} */ (server.address()); server.close(() => resolve(port)); });
});

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-smoke-'));
if (liveRules && fs.existsSync(liveRules)) fs.copyFileSync(liveRules, path.join(dataDir, 'rules.json'));
let gateway = null;
try {
  const from = (file) => pathToFileURL(path.join(asar, file)).href;
  const { createGateway } = await import(from('src/core/gateway.js'));
  const version = JSON.parse(fs.readFileSync(path.join(asar, 'package.json'), 'utf8')).version;
  const [port, devicePort, managerPort, relayPort] = [await freePort(), await freePort(), await freePort(), await freePort()];
  gateway = await createGateway({
    machines: [], dataDir, port, devicePort, mode: 'observe',
    deps: { features: { rojo: { managerPort }, transfer: { relayPort } } },
  });
  const res = await fetch(`http://127.0.0.1:${port}/api/status`);
  if (!res.ok) fail(`/api/status answered ${res.status}`);
  const status = await res.json();
  if (status?.mode !== 'observe') fail(`/api/status gave no gateway status (${JSON.stringify(status).slice(0, 120)})`);
  const noDashboard = await dashboardProblem(`http://127.0.0.1:${port}`);
  if (noDashboard) fail(`the dashboard does not load: ${noDashboard}`);
  console.log(`SMOKE OK ${version}`);
} catch (error) {
  fail(error instanceof Error ? `${error.code ? `${error.code}: ` : ''}${error.message}` : error);
} finally {
  try { await gateway?.close?.(); } catch { /* exiting anyway */ }
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* a temp folder */ }
}
process.exit(0);
