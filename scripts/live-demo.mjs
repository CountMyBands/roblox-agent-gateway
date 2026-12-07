#!/usr/bin/env node
// A live demo of the dashboard that follows a branch: the demo gateway (bin/demo.mjs: fake data, mock Studios, no real
// machine, Roblox, Rojo or network) runs from its own git worktree, behind a small proxy on one fixed port. Every
// minute it fetches; when the branch's head moves, it checks the new head out and restarts the demo, and every open
// page reloads by itself (a script the proxy adds to the page asks /__live/state every few seconds).
//
//   node scripts/live-demo.mjs start  [--ref origin/main] [--port 4790] [--dir <worktree>] [--tailnet]
//   node scripts/live-demo.mjs stop   [--port 4790]
//   node scripts/live-demo.mjs status [--port 4790]
//
//   --ref      what to follow (default origin/main); a second copy can follow a worker's branch on another port
//   --port     the proxy's port (default 4790); the demo itself listens on loopback at port + 1
//   --dir      the worktree it runs from (default: a "live-demo-<port>" worktree beside this repo)
//   --tailnet  also listen on this PC's Tailscale address (fake data only), so a phone on the tailnet can open it
//
// Open http://127.0.0.1:<port>/ (or the tailnet name on the same port): the proxy hands the page the demo's own fake
// admin token. It never touches the live gateway, its data folder or its ports (bin/demo.mjs refuses them too).
// `start` runs a detached copy of this script from a folder in %LOCALAPPDATA% (or ~/.cache), so it keeps running after
// the terminal closes; `stop` ends it and its demo. After a reboot, run `start` again.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const LIVE_PORTS = new Set([4747, 4748, 4750, 4760, 34871]); // the live gateway's and Rojo's; never used here
const CHECK_EVERY_MS = 60_000;
const PAGE_POLL_MS = 4000;
const DEMO_READY_MS = 90_000;

const args = process.argv.slice(2);
const cmd = args[0] ?? 'status';
const opt = (name, dflt = null) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : dflt; };
const flag = (name) => args.includes(name);
const PORT = Number(opt('--port', '4790'));
const DEMO_PORT = PORT + 1;
const REF = opt('--ref', 'origin/main');
const TAILNET = flag('--tailnet');
if (!Number.isInteger(PORT) || PORT < 1024 || LIVE_PORTS.has(PORT) || LIVE_PORTS.has(DEMO_PORT)) {
  console.error(`Port ${PORT} (and ${DEMO_PORT}) must be free of the live gateway's ports (${[...LIVE_PORTS].join(', ')}).`);
  process.exit(2);
}
const stateRoot = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.cache'), 'rag-live-demo');
const stateDir = path.join(stateRoot, String(PORT));
const pidFile = path.join(stateDir, 'supervisor.pid');
const logFile = path.join(stateDir, 'live-demo.log');
const urlFile = path.join(stateDir, 'demo-urls.json');
const here = path.dirname(fileURLToPath(import.meta.url));

const git = (/** @type {string} */ cwd, /** @type {string[]} */ a) => {
  const r = spawnSync('git', a, { cwd, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${(r.stderr || r.stdout || '').trim()}`);
  return r.stdout.trim();
};
const alive = (/** @type {number} */ pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const readPid = () => { try { return Number(fs.readFileSync(pidFile, 'utf8')) || null; } catch { return null; } };
const killTree = (/** @type {number} */ pid) => {
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  else { try { process.kill(-pid, 'SIGTERM'); } catch { try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ } } }
};
const tailnetAddress = () => {
  const r = spawnSync('tailscale', ['ip', '-4'], { encoding: 'utf8', windowsHide: true });
  const ip = r.status === 0 ? r.stdout.trim().split(/\s+/)[0] : '';
  return /^100\.\d+\.\d+\.\d+$/.test(ip) ? ip : null;
};
const tailnetName = () => {
  const r = spawnSync('tailscale', ['status', '--json'], { encoding: 'utf8', windowsHide: true });
  try { return String(JSON.parse(r.stdout).Self.DNSName || '').replace(/\.$/, '') || null; } catch { return null; }
};

if (cmd === 'stop') {
  const pid = readPid();
  if (pid && alive(pid)) { killTree(pid); console.log(`Stopped the live demo on port ${PORT} (pid ${pid}).`); } else console.log(`No live demo running on port ${PORT}.`);
  try { fs.rmSync(pidFile); } catch { /* none */ }
  process.exit(0);
}

if (cmd === 'status') {
  const pid = readPid();
  console.log(pid && alive(pid) ? `Running on port ${PORT} (pid ${pid}); log: ${logFile}` : `Not running on port ${PORT}.`);
  process.exit(0);
}

if (cmd === 'start') {
  const pid = readPid();
  if (pid && alive(pid)) { console.log(`Already running on port ${PORT} (pid ${pid}). Stop it first to restart.`); process.exit(0); }
  const repo = git(here, ['rev-parse', '--show-toplevel']);
  const dir = path.resolve(opt('--dir', path.join(path.dirname(repo), `live-demo-${PORT}`)));
  if (!fs.existsSync(path.join(dir, '.git'))) {
    git(repo, ['fetch', '--quiet', 'origin']);
    git(repo, ['worktree', 'add', '--detach', dir, REF]);
  }
  // Its node_modules: the main checkout's (the worktree has none of its own).
  const mods = path.join(dir, 'node_modules');
  if (!fs.existsSync(mods)) {
    const common = path.resolve(repo, git(repo, ['rev-parse', '--git-common-dir']), '..', 'node_modules');
    const from = fs.existsSync(common) ? common : path.join(repo, 'node_modules');
    fs.symlinkSync(from, mods, 'junction');
  }
  fs.mkdirSync(stateDir, { recursive: true });
  // Run a copy from the state folder, so the worktree can change under it.
  const self = path.join(stateDir, 'live-demo.mjs');
  fs.copyFileSync(fileURLToPath(import.meta.url), self);
  const out = fs.openSync(logFile, 'a');
  const child = spawn(process.execPath, [self, 'supervise', '--port', String(PORT), '--ref', REF, '--dir', dir, ...(TAILNET ? ['--tailnet'] : [])], {
    detached: true, stdio: ['ignore', out, out], windowsHide: true, cwd: dir,
  });
  child.unref();
  fs.writeFileSync(pidFile, String(child.pid));
  const ts = TAILNET ? tailnetName() : null;
  console.log(`Live demo starting (pid ${child.pid}), following ${REF} from ${dir}.`);
  console.log(`Open: http://127.0.0.1:${PORT}/${ts ? `  or  http://${ts}:${PORT}/` : ''}`);
  console.log(`Stop: node scripts/live-demo.mjs stop --port ${PORT}   Log: ${logFile}`);
  process.exit(0);
}

if (cmd !== 'supervise') { console.error(`Unknown command '${cmd}': start, stop or status.`); process.exit(2); }

// ---- supervise: the detached process ----
const DIR = path.resolve(opt('--dir', '.'));
const log = (/** @type {string} */ m) => console.log(`${new Date().toISOString()} ${m}`);
/** @type {{rev: string, instance: string, admin: string|null, ready: boolean}} */
const state = { rev: '', instance: '', admin: null, ready: false };
/** @type {import('node:child_process').ChildProcess|null} */
let demo = null;
let stopping = false;

function stopDemo() {
  const d = demo;
  demo = null;
  state.ready = false;
  if (d?.pid) killTree(d.pid);
}

async function startDemo() {
  try { fs.rmSync(urlFile); } catch { /* none */ }
  const out = fs.openSync(logFile, 'a');
  const d = spawn(process.execPath, ['bin/demo.mjs', '--machines', '6', '--stale-sign-in', '--stale-state', '--port', String(DEMO_PORT), '--url-file', urlFile], {
    cwd: DIR, stdio: ['ignore', out, out], windowsHide: true, detached: process.platform !== 'win32',
  });
  demo = d;
  d.on('exit', (code) => {
    if (demo !== d || stopping) return;
    log(`demo exited (${code}); starting it again in 5 s`);
    demo = null; state.ready = false;
    setTimeout(() => { if (!demo && !stopping) void startDemo(); }, 5000);
  });
  const until = Date.now() + DEMO_READY_MS;
  while (Date.now() < until && demo === d) {
    try {
      const urls = JSON.parse(fs.readFileSync(urlFile, 'utf8'));
      const m = /#admin=[^&]+/.exec(String(urls.admin ?? ''));
      if (m) {
        state.admin = m[0];
        state.instance = `${Date.now().toString(36)}`;
        state.ready = true;
        log(`demo ready at ${state.rev.slice(0, 7)} (instance ${state.instance})`);
        return;
      }
    } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  if (demo === d) log('demo did not come up in time; it keeps trying');
}

async function follow() {
  try {
    git(DIR, ['fetch', '--quiet', 'origin']);
    const want = git(DIR, ['rev-parse', REF]);
    if (want !== state.rev) {
      log(`${REF} is now ${want.slice(0, 7)}; restarting the demo`);
      stopDemo();
      git(DIR, ['checkout', '--quiet', '--detach', '--force', want]);
      state.rev = want;
      await startDemo();
    }
  } catch (e) { log(`follow: ${e instanceof Error ? e.message : String(e)}`); }
}

const RELOAD_JS = `(() => {
  const KEY = 'rag-live-demo-instance';
  async function tick() {
    let s; try { s = await (await fetch('/__live/state', { cache: 'no-store' })).json(); } catch { return; }
    if (!s.ready || !s.admin) return;
    if (sessionStorage.getItem(KEY) === s.instance) return;
    sessionStorage.setItem(KEY, s.instance);
    const route = location.hash.replace(/^#/, '').replace(/^admin=[^&]*&?/, '');
    location.replace('/?live=' + s.instance + s.admin + (route ? '&' + route : ''));
  }
  void tick(); setInterval(tick, ${PAGE_POLL_MS});
})();`;

const WAIT_PAGE = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="refresh" content="3">'
  + '<title>Live demo</title><body style="background:#1b1c1f;color:#9a9ca3;font:15px system-ui;display:grid;place-items:center;height:100vh;margin:0">Updating the demo…</body>';

/** @param {http.IncomingMessage} req @param {http.ServerResponse} res */
function handle(req, res) {
  const url = req.url ?? '/';
  if (url.startsWith('/__live/state')) {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ ready: state.ready, rev: state.rev.slice(0, 7), instance: state.instance, admin: state.ready ? state.admin : null, ref: REF }));
    return;
  }
  if (url.startsWith('/__live/reload.js')) {
    res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' });
    res.end(RELOAD_JS);
    return;
  }
  if (!state.ready) { res.writeHead(503, { 'content-type': 'text/html; charset=utf-8' }); res.end(WAIT_PAGE); return; }
  const headers = { ...req.headers, host: `127.0.0.1:${DEMO_PORT}` };
  delete headers['accept-encoding'];
  delete headers.origin;
  delete headers.referer;
  const up = http.request({ host: '127.0.0.1', port: DEMO_PORT, method: req.method, path: url, headers }, (r) => {
    const type = String(r.headers['content-type'] ?? '');
    if (!type.includes('text/html')) { res.writeHead(r.statusCode ?? 502, r.headers); r.pipe(res); return; }
    /** @type {Buffer[]} */
    const parts = [];
    r.on('data', (c) => parts.push(c));
    r.on('end', () => {
      const html = Buffer.concat(parts).toString('utf8');
      const tag = '<script src="/__live/reload.js"></script>';
      const body = html.includes('</body>') ? html.replace('</body>', `${tag}</body>`) : html + tag;
      const h = { ...r.headers, 'cache-control': 'no-store' };
      delete h['content-length'];
      res.writeHead(r.statusCode ?? 200, h);
      res.end(body);
    });
  });
  up.on('error', () => { if (!res.headersSent) { res.writeHead(503, { 'content-type': 'text/html; charset=utf-8' }); res.end(WAIT_PAGE); } });
  req.pipe(up);
}

/** WebSocket and other upgrades: piped through to the demo with its own Host. */
function upgrade(/** @type {http.IncomingMessage} */ req, /** @type {import('node:stream').Duplex} */ sock, /** @type {Buffer} */ head) {
  if (!state.ready) { sock.destroy(); return; }
  const up = net.connect(DEMO_PORT, '127.0.0.1', () => {
    const lines = [`${req.method} ${req.url} HTTP/1.1`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const k = req.rawHeaders[i]; const v = req.rawHeaders[i + 1];
      if (/^host$/i.test(k)) lines.push(`Host: 127.0.0.1:${DEMO_PORT}`);
      else if (!/^origin$/i.test(k)) lines.push(`${k}: ${v}`);
    }
    up.write(`${lines.join('\r\n')}\r\n\r\n`);
    if (head?.length) up.write(head);
    up.pipe(sock); sock.pipe(up);
  });
  up.on('error', () => sock.destroy());
  sock.on('error', () => up.destroy());
}

const hosts = ['127.0.0.1'];
if (TAILNET) { const ip = tailnetAddress(); if (ip) hosts.push(ip); else log('no Tailscale address; loopback only'); }
for (const host of hosts) {
  const srv = http.createServer(handle);
  srv.on('upgrade', upgrade);
  srv.on('error', (e) => { log(`listen ${host}:${PORT}: ${e.message}`); if (host === '127.0.0.1') process.exit(1); });
  srv.listen(PORT, host, () => log(`proxy on http://${host}:${PORT}/ (demo on 127.0.0.1:${DEMO_PORT}, following ${REF})`));
}
const quit = () => { stopping = true; stopDemo(); process.exit(0); };
process.on('SIGINT', quit);
process.on('SIGTERM', quit);
await follow();
setInterval(() => { void follow(); }, CHECK_EVERY_MS);
