// @ts-check
// A project's Rojo log in the app (#/rojo-log/<id>): the Projects drawer's Log button. Two tabs, Server (its rojo
// serve log, logs/rojo/<id>.log) and Sync (its lines in logs/rojo-sync.jsonl); grey mono lines with the time faint,
// newest at the bottom, the file paths under Technical. Follow docs/DESIGN.md.
import { h, render, icon, poll } from '../ui.js';
import { get } from '../api.js';

const POLL_MS = 3000;
/** How close to the bottom (px) still counts as "at the bottom", so new lines keep it scrolled down. */
const STICK_PX = 24;

/** "14:03:22" in this PC's time from an ISO time; '' when there is none. @param {string|null|undefined} iso */
export function logTime(iso) {
  const t = Date.parse(String(iso ?? ''));
  if (!Number.isFinite(t)) return '';
  const d = new Date(t);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
}

/** A server log line "[2026-…Z] text" as {time, text}. @param {string} line */
export function serverLine(line) {
  const m = /^\[([^\]]+)\]\s?(.*)$/.exec(String(line));
  return m && Number.isFinite(Date.parse(m[1])) ? { time: logTime(m[1]), text: m[2] } : { time: '', text: String(line) };
}

/** The window's rows for a tab. @param {*} data @param {'server'|'sync'} tab @returns {{time: string, text: string}[]} */
export function logRows(data, tab) {
  if (tab === 'sync') return (data?.sync ?? []).map((/** @type {*} */ e) => ({ time: logTime(e.at), text: String(e.text ?? '') }));
  return (data?.lines ?? []).map(serverLine);
}

/** @param {*} ctx */
export async function mount(ctx) {
  const id = decodeURIComponent(ctx.rest?.[0] ?? '');
  const root = ctx.overlay();
  /** @type {'server'|'sync'} */ let tab = ctx.rest?.[1] === 'sync' ? 'sync' : 'server';
  /** @type {*} */ let data = null;
  /** @type {string|null} */ let error = null;
  let alive = true;
  let lastSig = '';
  const back = `#/projects/${encodeURIComponent(id)}`;
  const close = () => { location.hash = back; };

  /** @type {HTMLElement|null} */ let box = null;
  const atBottom = () => !box || box.scrollHeight - box.scrollTop - box.clientHeight < STICK_PX;

  function draw() {
    const rows = logRows(data, tab);
    const sig = JSON.stringify([tab, error, rows.length, rows.at(-1), data?.project?.name]);
    if (sig === lastSig) return;
    lastSig = sig;
    const stick = atBottom();
    const name = data?.project?.name ?? 'Project';
    const paths = [data?.logPath, data?.syncLogPath].filter(Boolean);
    box = h('div', { class: 'rl-lines mono', role: 'log', 'aria-live': 'off' },
      !data && !error ? h('div', { class: 'rl-empty' }, 'Loading…')
        : error ? h('div', { class: 'rl-empty' }, error)
          : rows.length ? rows.map((r) => h('div', { class: 'rl-line' }, h('span', { class: 'rl-t' }, r.time), h('span', { class: 'rl-x' }, r.text)))
            : h('div', { class: 'rl-empty' }, tab === 'sync' ? 'No syncs logged yet.' : 'Nothing logged yet.'));
    render(root, h('div', { class: 'scrim', onclick: (/** @type {*} */ e) => { if (e.target === e.currentTarget) close(); } },
      h('div', { class: 'window dlg wdlg rl', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'rl-t' },
        h('div', { class: 'wdlg-h' }, h('h2', { id: 'rl-t' }, `${name} log`),
          h('button', { type: 'button', class: 'wdlg-x', 'aria-label': 'Close', onclick: close }, icon('close'))),
        h('div', { class: 'tabs', role: 'tablist' }, [['server', 'Server'], ['sync', 'Sync']].map(([k, label]) => h('button', {
          type: 'button', role: 'tab', 'aria-selected': String(tab === k), class: tab === k ? 'on' : null,
          onclick: () => { tab = /** @type {'server'|'sync'} */ (k); box = null; history.replaceState(null, '', `#/rojo-log/${encodeURIComponent(id)}${k === 'sync' ? '/sync' : ''}`); draw(); },
        }, label))),
        h('div', { class: 'wdlg-b rl-b' }, box),
        h('div', { class: 'wdlg-f' },
          paths.length ? h('details', { class: 'tech-fold' }, h('summary', null, 'Technical ▸'), paths.map((p) => h('p', { class: 'mono' }, p))) : null,
          h('div', { class: 'r' }, h('button', { type: 'button', class: 'btn', onclick: close }, 'Close'))))));
    if (stick && box) box.scrollTop = box.scrollHeight;
  }

  async function refresh() {
    try { data = await get(`/rojo/projects/${encodeURIComponent(id)}/logs`); error = null; }
    catch (e) { error = /** @type {*} */ (e)?.status === 404 ? 'This project is gone.' : 'Could not read the log.'; }
    if (alive) draw();
  }

  draw();
  const stop = poll(refresh, POLL_MS);
  return () => { alive = false; stop(); };
}
