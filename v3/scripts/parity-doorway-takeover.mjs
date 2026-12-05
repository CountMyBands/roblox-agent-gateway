#!/usr/bin/env node
// Parity N4 check (2026-12-05): v2's real lib/doorway.mjs against v3's doorway control as separate
// processes on spare loopback ports (46747/46750; never the live 4747/4750 or v2's real doorway).
// Checks: no takeover without v2's token; takeover with it (v2 exits, routes identical); rollback
// (v3 stops, port frees, v2's doorway starts again).
//   node v3/scripts/parity-doorway-takeover.mjs <repo root> <empty work dir>
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const [repo, work] = process.argv.slice(2);
const v3 = await import(pathToFileURL(path.join(repo, 'v3', 'app', 'doorwayControl.js')).href);
const ports = { public: 46747, gateway: 46748, relay: 46750, relayUpstream: 46751 };
const v2Dir = path.join(work, 'v2data');
const v3Dir = path.join(work, 'v3data');
fs.mkdirSync(path.join(v2Dir, 'doorway'), { recursive: true });
fs.mkdirSync(v3Dir, { recursive: true });
const v2State = path.join(v2Dir, 'doorway', 'doorway.json');
fs.writeFileSync(v2State, JSON.stringify({
  routes: [
    { name: 'gateway', listenPort: ports.public, upstreamPort: ports.gateway, gated: true },
    { name: 'relay', listenPort: ports.relay, upstreamPort: ports.relayUpstream },
  ],
  token: 'n4-v2-token', holdMs: 120000,
}));

const health = async () => { try { const r = await v3.oneShotFetch(`http://127.0.0.1:${ports.public}/__doorway`); return r.ok ? await r.json() : null; } catch { return null; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const startV2 = () => {
  const p = spawn(process.execPath, [path.join(repo, 'lib', 'doorway.mjs'), '--config', v2State], { stdio: 'ignore', windowsHide: true });
  const exited = new Promise((r) => p.on('exit', (code) => r(code)));
  return { p, exited };
};
const until = async (f, ms) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await f(); if (v) return v; await sleep(100); } return null; };
const out = [];
const check = (name, ok, extra = '') => out.push(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ` (${extra})` : ''}`);

let v2 = startV2();
let control;
try {
  const h0 = await until(health, 5000);
  check('v2 doorway up on spare port', Boolean(h0), h0 && `pid ${h0.pid} version ${h0.version}`);

  // Without v2's token: nothing moves.
  const blind = v3.createDoorwayControl({ dataDir: path.join(work, 'blind'), ports, spawn, log: () => {} });
  const blindResult = await blind.ensure();
  const h1 = await health();
  check('without v2 token: ensure false, v2 still holds port', blindResult === false && h1?.pid === h0?.pid);

  // Cut-over: with v2's token.
  const lines = [];
  control = v3.createDoorwayControl({ dataDir: v3Dir, ports, spawn, log: (l) => lines.push(l), otherStateFiles: [v2State] });
  const t = Date.now();
  const took = await control.ensure();
  const code = await Promise.race([v2.exited, sleep(5000).then(() => 'still running')]);
  const h2 = await health();
  check('cut-over: ensure true', took === true, `${Date.now() - t} ms; ${lines.join(' | ')}`);
  check("cut-over: v2's process exited", code !== 'still running', `exit ${code}`);
  check("cut-over: v3's doorway answers on the port", Boolean(h2) && h2.version !== h0?.version && h2.pid !== h0?.pid, h2 && `pid ${h2.pid} version ${h2.version}`);
  const routesSame = JSON.stringify(h2?.routes) === JSON.stringify(h0?.routes);
  check('routes identical to v2', routesSame, JSON.stringify(h2?.routes));

  // Rollback: v3 stops its doorway, v2's comes back.
  const stopped = await control.stop();
  const gone = !(await health());
  check('rollback: v3 stop true and port free', stopped === true && gone);
  v2 = startV2();
  const h3 = await until(health, 5000);
  check("rollback: v2's doorway starts again", Boolean(h3) && h3.version === h0?.version, h3 && `pid ${h3.pid}`);
} finally {
  if (control) { try { await control.stop(); } catch {} }
  try { await v3.oneShotFetch(`http://127.0.0.1:${ports.public}/__doorway/stop`, { method: 'POST', headers: { 'x-doorway-token': 'n4-v2-token' } }); } catch {}
  await sleep(500);
  try { v2.p.kill(); } catch {}
  console.log(out.join('\n'));
  console.log('final health:', JSON.stringify(await health()));
}
