#!/usr/bin/env node
// Screenshots a dashboard page with headless Chrome at 1280×800 (device
// scale 1), over the Chrome DevTools Protocol, so a shot can click, hover or
// run a line of JS first. For the demo gateway (bin/demo.mjs) only: it opens
// whatever URL it is given in a throwaway Chrome profile and touches nothing else.
//
//   node scripts/shoot.mjs <url> <out.png> [--wait ms] [--click <css>]... [--hover <css>] [--eval <js>] [--after ms]
//       [--width 1280] [--height 800] [--chrome <path>]
//
//   --wait   ms to wait after the page loads (default 2500)
//   --click  click the first element matching <css> (repeatable, in order; each waits --after ms, default 900)
//   --hover  move the mouse over the first element matching <css> (tooltips)
//   --eval   run JS in the page before the shot (after the clicks)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const argv = process.argv.slice(2);
const positional = [];
/** @type {{click: string[], hover: string|null, evalJs: string|null, wait: number, after: number, width: number, height: number, chrome: string}} */
const o = { click: [], hover: null, evalJs: null, wait: 2500, after: 900, width: 1280, height: 800, chrome: 'C:/Program Files/Google/Chrome/Application/chrome.exe' };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const next = () => argv[++i];
  if (a === '--click') o.click.push(next());
  else if (a === '--hover') o.hover = next();
  else if (a === '--eval') o.evalJs = next();
  else if (a === '--wait') o.wait = Number(next());
  else if (a === '--after') o.after = Number(next());
  else if (a === '--width') o.width = Number(next());
  else if (a === '--height') o.height = Number(next());
  else if (a === '--chrome') o.chrome = next();
  else positional.push(a);
}
const [url, out] = positional;
if (!url || !out) {
  console.error('Usage: node scripts/shoot.mjs <url> <out.png> [--wait ms] [--click <css>]... [--hover <css>] [--eval <js>]');
  process.exit(2);
}
if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(url)) {
  console.error('shoot.mjs only opens loopback URLs (the demo gateway).');
  process.exit(2);
}
const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-shoot-'));
const chrome = spawn(o.chrome, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--hide-scrollbars',
  '--remote-debugging-port=0', `--user-data-dir=${profile}`, `--window-size=${o.width},${o.height}`, '--force-device-scale-factor=1', 'about:blank',
], { stdio: 'ignore', windowsHide: true });

async function cleanup() {
  try { chrome.kill(); } catch { /* gone */ }
  await sleep(300);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* Chrome may still hold a file */ }
}

try {
  // Chrome writes its debugging port into the profile.
  let port = 0;
  for (let i = 0; i < 100 && !port; i++) {
    try { port = Number(fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]); } catch { await sleep(100); }
  }
  if (!port) throw new Error('Chrome did not start');
  /** @type {*} */
  let page = null;
  for (let i = 0; i < 50 && !page; i++) {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json().catch(() => []);
    page = list.find((t) => t.type === 'page');
    if (!page) await sleep(100);
  }
  if (!page) throw new Error('no page target');

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let seq = 0;
  /** @type {Map<number, {resolve: (v: *) => void, reject: (e: Error) => void}>} */
  const pending = new Map();
  /** @type {((m: *) => void)[]} */
  const listeners = [];
  ws.onmessage = (ev) => {
    const m = JSON.parse(String(ev.data));
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id); pending.delete(m.id);
      if (m.error) p.reject(new Error(m.error.message)); else p.resolve(m.result);
    } else for (const fn of listeners) fn(m);
  };
  const send = (/** @type {string} */ method, /** @type {*} */ params = {}) => new Promise((resolve, reject) => {
    const id = ++seq; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (/** @type {string} */ expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`page error: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result?.value;
  };

  await send('Emulation.setDeviceMetricsOverride', { width: o.width, height: o.height, deviceScaleFactor: 1, mobile: false });
  await send('Page.enable');
  await send('Runtime.enable');
  const loaded = new Promise((resolve) => listeners.push((m) => { if (m.method === 'Page.loadEventFired') resolve(null); }));
  listeners.push((m) => { if (m.method === 'Runtime.exceptionThrown') console.warn(`page: ${m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text}`); });
  await send('Page.navigate', { url });
  await Promise.race([loaded, sleep(15000)]);
  await sleep(o.wait);

  for (const sel of o.click) {
    const ok = await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.click(); return true; })()`);
    if (!ok) console.warn(`shoot: nothing matches --click ${sel}`);
    await sleep(o.after);
  }
  if (o.hover) {
    const box = await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(o.hover)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    if (box) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y }); await sleep(400); } else console.warn(`shoot: nothing matches --hover ${o.hover}`);
  }
  if (o.evalJs) { await evaluate(o.evalJs); await sleep(o.after); }

  const shot = await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: o.width, height: o.height, scale: 1 } });
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, Buffer.from(shot.data, 'base64'));
  ws.close();
  console.log(`Saved ${path.resolve(out)}`);
  await cleanup();
} catch (e) {
  console.error(`shoot: ${e instanceof Error ? e.message : e}`);
  await cleanup();
  process.exit(1);
}
