// A real headless Chrome for dashboard tests, over the Chrome DevTools Protocol
// (the same way scripts/shoot.mjs drives it; no Playwright dependency). It
// opens loopback pages only, in a throwaway profile, and collects the page's
// uncaught exceptions and console errors so a test can assert on them.
//
//   const b = await openBrowser();            // null when Chrome is not installed
//   await b.goto(url); await b.waitFor('document.querySelector("#view").childElementCount > 0');
//   await b.eval('document.title'); await b.shot('out.png'); b.errors; await b.close();
import './temp.mjs';
import { BUSY_PC_MS } from './helpers.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

/** Where Chrome usually lives on the hub (Windows) and on a Mac. */
const CHROMES = [
  process.env.RAG_TEST_CHROME,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);

const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

/** @returns {string|null} */
export function chromePath() {
  return CHROMES.find((p) => { try { return fs.statSync(/** @type {string} */ (p)).isFile(); } catch { return false; } }) ?? null;
}

/**
 * @param {{width?: number, height?: number}} [o]
 * @returns {Promise<null|{goto: (url: string) => Promise<void>, eval: (js: string) => Promise<*>, waitFor: (js: string, ms?: number, what?: string) => Promise<*>, resize: (w: number, h: number) => Promise<void>, shot: (file: string) => Promise<void>, errors: string[], consoleErrors: string[], close: () => Promise<void>}>}
 */
export async function openBrowser({ width = 1280, height = 800 } = {}) {
  const exe = chromePath();
  if (!exe) return null;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-browser-'));
  const chrome = spawn(exe, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--hide-scrollbars',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    '--remote-debugging-port=0', `--user-data-dir=${profile}`, `--window-size=${width},${height}`, '--force-device-scale-factor=1', 'about:blank',
  ], { stdio: 'ignore', windowsHide: true });
  const ended = new Promise((resolve) => { chrome.once('exit', resolve); chrome.once('error', resolve); });
  const close = async () => {
    try { ws?.close(); } catch { /* closed */ }
    try { chrome.kill(); } catch { /* gone */ }
    await Promise.race([ended, sleep(5000)]);
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* Chrome may still hold a file */ }
  };
  /** @type {WebSocket|null} */
  let ws = null;
  try {
    let port = 0;
    for (const until = Date.now() + BUSY_PC_MS; !port && Date.now() < until;) {
      try { port = Number(fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]); } catch { await sleep(100); }
    }
    if (!port) throw new Error('Chrome did not start');
    /** @type {*} */
    let page = null;
    for (const until = Date.now() + BUSY_PC_MS; !page && Date.now() < until;) {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json().catch(() => []);
      page = list.find((/** @type {*} */ t) => t.type === 'page');
      if (!page) await sleep(100);
    }
    if (!page) throw new Error('no page target');
    const sock = new WebSocket(page.webSocketDebuggerUrl);
    ws = sock;
    await new Promise((resolve, reject) => { sock.onopen = resolve; sock.onerror = reject; });
    let seq = 0;
    /** @type {Map<number, {resolve: (v: *) => void, reject: (e: Error) => void}>} */
    const pending = new Map();
    /** @type {string[]} */ const errors = [];
    /** @type {string[]} */ const consoleErrors = [];
    /** @type {(() => void)|null} */ let onLoad = null;
    sock.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.id && pending.has(m.id)) {
        const p = /** @type {*} */ (pending.get(m.id)); pending.delete(m.id);
        if (m.error) p.reject(new Error(m.error.message)); else p.resolve(m.result);
      } else if (m.method === 'Runtime.exceptionThrown') errors.push(String(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text));
      else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') consoleErrors.push(m.params.args.map((/** @type {*} */ a) => a.value ?? a.description ?? '').join(' '));
      else if (m.method === 'Page.loadEventFired') onLoad?.();
    };
    const send = (/** @type {string} */ method, /** @type {*} */ params = {}) => new Promise((resolve, reject) => {
      const id = ++seq; pending.set(id, { resolve, reject }); sock.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async (/** @type {string} */ expression) => {
      const r = /** @type {*} */ (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }));
      if (r.exceptionDetails) throw new Error(`page error: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
      return r.result?.value;
    };
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await send('Page.enable');
    await send('Runtime.enable');
    return {
      errors, consoleErrors, close,
      eval: evaluate,
      /** The page at another size, as a turned phone or a dragged window. @param {number} w @param {number} h */
      async resize(w, h) { width = w; height = h; await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }); },
      async goto(url) {
        if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(url)) throw new Error('the test browser opens loopback pages only');
        const loaded = new Promise((resolve) => { onLoad = () => resolve(null); });
        await send('Page.navigate', { url });
        // Cleared once loaded: a timer left running kept every browser test file open 15 s after its last test.
        /** @type {NodeJS.Timeout|undefined} */ let timer;
        await Promise.race([loaded, new Promise((resolve) => { timer = setTimeout(resolve, 15000); })]);
        clearTimeout(timer);
      },
      async waitFor(js, ms = BUSY_PC_MS, what = js) {
        const until = Date.now() + Math.max(ms, BUSY_PC_MS);
        let last;
        while (Date.now() < until) {
          try { last = await evaluate(js); if (last) return last; } catch { /* the page may be between documents */ }
          await sleep(100);
        }
        throw new Error(`timed out waiting for ${what}`);
      },
      async shot(file) {
        const r = /** @type {*} */ (await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width, height, scale: 1 } }));
        fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
        fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
      },
    };
  } catch (e) {
    await close();
    throw e;
  }
}
