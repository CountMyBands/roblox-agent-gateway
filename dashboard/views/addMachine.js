// Add a machine (#/add-machine[/code|ssh]): one window, Code | SSH tabs.
// Code: the hub makes a pairing code (POST /api/devices/pairing), shows it
// once and watches GET /api/devices/pairing until the other machine's app
// pairs with it, or the code expires. Beside step 2 sits the hub address the
// app dials (the tailnet first, then the LAN), grey; none while the device
// port is open on this PC only. The other machine's app shows its pairing
// window on a first start (app/pairing.html): that address and the code. SSH: user@host and an optional name; a
// dry check of the input (POST /api/machines/ssh/check), then the test and
// add (POST /api/machines/ssh), which reaches the machine and so is refused
// while the gateway only watches. Every result is one line; a new machine's
// Open button goes to its Settings page, which loads the new list. After an
// add the checks show the host key trusted on first contact as one grey line
// (the full SHA256 fingerprint on hover), and a machine without Studio is
// added with its Studio row in amber and one line on what to do.
import { h, render, icon, poll, humanError } from '../ui.js';
import { get, post, del, isHub } from '../api.js';

export const TABS = [{ id: 'code', label: 'Code' }, { id: 'ssh', label: 'SSH' }];
const WATCH_MS = 2000;
const MINUTE = 60_000;
const KEY_SHOWN = 8;

/** "9 min left" for an ISO time, or ''. @param {string|null} at @param {number} [now] */
export function minutesLeft(at, now = Date.now()) {
  if (!at) return '';
  const min = Math.max(1, Math.ceil((Date.parse(at) - now) / MINUTE));
  return `${min} min left`;
}

/**
 * The SSH checks' marks from a result: each 'wait' (not run), 'ok', 'warn'
 * (added, but Studio wasn't found) or 'bad'.
 * @param {{step?: string|null, added?: *, warnings?: {step: string}[]|null}} s @returns {{reach: string, os: string, studio: string}}
 */
export function sshMarks(s) {
  if (s.added) return { reach: 'ok', os: 'ok', studio: (s.warnings ?? []).some((w) => w.step === 'studio') ? 'warn' : 'ok' };
  const order = ['reach', 'os', 'studio'];
  const at = order.indexOf(s.step ?? '');
  /** @type {*} */
  const out = {};
  order.forEach((k, i) => { out[k] = at < 0 ? 'wait' : i < at ? 'ok' : i === at ? 'bad' : 'wait'; });
  return out;
}

/** A SHA256 fingerprint cut for the quiet key line ("SHA256:ab12cd34…"); the full one goes on hover. @param {string|null|undefined} fp */
export function shortKey(fp) {
  if (!fp) return '';
  const [algo, hash = ''] = String(fp).split(':');
  return hash.length > KEY_SHOWN ? `${algo}:${hash.slice(0, KEY_SHOWN)}…` : String(fp);
}

/** The hub address as the app takes it: host:port, without the scheme. @param {{kind: string, url: string}|null|undefined} hub */
export function hubShown(hub) {
  return hub?.url ? String(hub.url).replace(/^https?:\/\//, '').replace(/\/$/, '') : '';
}

/**
 * Cancel on the Code tab: a code still waiting is dropped on the hub (DELETE /api/devices/pairing), so it
 * pairs nothing after the user said Cancel. A failed drop still closes; the code then runs out on its own.
 * @param {{state: string, value: string|null}} code @param {() => Promise<*>} drop
 */
export async function dropWaitingCode(code, drop) {
  if (code.state !== 'waiting' || !code.value) return false;
  try { await drop(); } catch { return false; }
  code.state = 'none'; code.value = null;
  return true;
}

/** @param {{rest: string[], overlay: () => HTMLElement, closeOverlay: () => void, navigate: (hash: string) => void}} ctx */
export function mount(ctx) {
  const root = ctx.overlay();
  let tab = TABS.find((t) => t.id === ctx.rest?.[0]) ?? TABS[0];
  const hub = isHub();
  let alive = true;

  /** The pairing code: shown only from the answer that made it. */
  const code = { value: /** @type {string|null} */ (null), state: 'none', expiresAt: /** @type {string|null} */ (null), machine: /** @type {*} */ (null), busy: false, error: /** @type {string|null} */ (null), copied: false,
    hub: /** @type {{kind: string, url: string}|null} */ (null) };
  /** The SSH form and its last result. */
  const ssh = { address: '', name: '', busy: false, error: /** @type {string|null} */ (null), field: /** @type {string|null} */ (null), step: /** @type {string|null} */ (null), added: /** @type {*} */ (null),
    hostKey: /** @type {{type: string, fingerprint: string}|null} */ (null), warnings: /** @type {{step: string, text: string}[]} */ ([]) };

  const open = (/** @type {string} */ id) => ctx.navigate(`#/settings/machine/${encodeURIComponent(id)}`);

  // For: a new machine, or a machine already reached over SSH whose app joins it under its own name and settings
  // (DEVICES_PAIR_ATTACH_TO_SSH). #/add-machine/code/<machine> picks one.
  let attach = ctx.rest?.[1] ? decodeURIComponent(ctx.rest[1]) : '';
  /** @type {{id: string, label: string}[]} */
  let sshMachines = [];
  if (hub) {
    get('/devices-map').then((m) => {
      sshMachines = (m?.machines ?? []).filter((x) => x?.reach?.kind === 'ssh').map((x) => ({ id: String(x.id), label: String(x.label || x.id) }));
      if (alive && tab.id === 'code') draw();
    }, () => {});
  }

  /** @param {string} id */
  function pickFor(id) {
    attach = id;
    history.replaceState(null, '', `#/add-machine/code${id ? `/${encodeURIComponent(id)}` : ''}`);
    newCode();
  }

  // -------------------------------------------------------------- Code

  async function newCode() {
    if (!hub || code.busy) return;
    code.busy = true; code.error = null; code.copied = false; draw();
    try {
      const r = await post('/devices/pairing', attach ? { attach } : {});
      Object.assign(code, { value: r.code, state: 'waiting', expiresAt: r.expiresAt, machine: null, hub: r.hub ?? null });
    } catch (e) { code.error = humanError(e, 'Could not create a pairing code.'); }
    code.busy = false;
    if (alive) draw();
  }

  async function watch() {
    if (!alive || !hub || tab.id !== 'code' || code.state !== 'waiting') return;
    const s = await get('/devices/pairing');
    const was = `${code.state} ${minutesLeft(code.expiresAt)} ${hubShown(code.hub)}`;
    Object.assign(code, { state: s.state, expiresAt: s.expiresAt ?? code.expiresAt, machine: s.machine ?? null, hub: s.hub ?? null });
    if (code.state !== 'waiting') code.value = null;
    // Redraw only when something shown changed (the state, or the minutes left).
    if (alive && tab.id === 'code' && was !== `${code.state} ${minutesLeft(code.expiresAt)} ${hubShown(code.hub)}`) draw();
  }

  async function copy() {
    if (!code.value) return;
    try { await navigator.clipboard.writeText(code.value); code.copied = true; } catch { code.copied = false; }
    draw();
  }

  /** The one line under the Code tab, and its buttons. */
  function codeFoot() {
    // Cancel drops a code still waiting, so it can no longer pair anything (QA 2026-12-06); Close (after pairing) only closes.
    const close = (label = 'Cancel') => h('button', { type: 'button', class: 'btn', 'data-autofocus': '', onclick: async () => { if (label === 'Cancel') await dropWaitingCode(code, () => del('/devices/pairing')); ctx.closeOverlay(); } }, label);
    if (!hub) return [h('div', { class: 'addm-line' }, 'Only the hub can pair machines'), h('div', { class: 'r' }, close('Close'))];
    if (code.error) return [h('div', { class: 'addm-line', role: 'alert', title: code.error }, h('span', { class: 'dot bad' }), h('span', { class: 't' }, code.error)), h('div', { class: 'r' }, close(), h('button', { type: 'button', class: 'btn primary', onclick: newCode }, 'New code'))];
    if (code.busy) return [h('div', { class: 'addm-line' }, h('span', { class: 'ring' }), 'Making a code…'), h('div', { class: 'r' }, close())];
    if (code.state === 'paired' && code.machine) {
      return [h('div', { class: 'addm-line', role: 'status' }, h('span', { class: 'dot done' }), 'Paired ', h('b', null, code.machine.label)),
        h('div', { class: 'r' }, close('Close'), h('button', { type: 'button', class: 'btn primary', onclick: () => open(code.machine.id) }, 'Open'))];
    }
    if (code.state === 'waiting') {
      return [h('div', { class: 'addm-line', role: 'status', 'data-tip': 'The code works once' }, h('span', { class: 'ring' }), `Waiting · ${minutesLeft(code.expiresAt)}`),
        h('div', { class: 'r' }, close(), h('button', { type: 'button', class: 'btn', onclick: newCode }, 'New code'))];
    }
    const line = code.state === 'expired' ? 'Code expired' : code.state === 'locked' ? 'Too many wrong codes' : '';
    return [h('div', { class: 'addm-line' }, line), h('div', { class: 'r' }, close(), h('button', { type: 'button', class: 'btn primary', onclick: newCode }, 'New code'))];
  }

  const codeTab = () => {
    const digits = code.state === 'waiting' && code.value ? code.value.split('') : null;
    const half = digits ? Math.ceil(digits.length / 2) : 3;
    const cell = (/** @type {string} */ d) => h('span', { class: `digit${digits ? ' on' : ''}`, 'aria-hidden': 'true' }, d);
    const shown = digits ?? ['–', '–', '–', '–', '–', '–'];
    // Shown only while there is an SSH machine to pick; the list keeps a picked name it doesn't know yet, so the code is never for a hidden choice.
    const forIds = sshMachines.map((m) => m.id);
    const forRow = sshMachines.length || attach
      ? h('label', { class: 'addm-for' }, 'For',
        h('select', { class: 'field', 'aria-label': 'Pair the app for', onchange: (/** @type {*} */ e) => pickFor(e.target.value) },
          h('option', { value: '', selected: !attach }, 'New machine'),
          sshMachines.map((m) => h('option', { value: m.id, selected: m.id === attach }, `${m.label} · SSH`)),
          attach && !forIds.includes(attach) ? h('option', { value: attach, selected: true }, attach) : null))
      : null;
    return [
      h('div', { class: 'wdlg-b' },
        forRow,
        h('div', { class: 'code-box', 'aria-label': digits ? `Pairing code ${code.value}` : 'No pairing code' },
          shown.slice(0, half).map(cell), h('span', { class: 'gap' }), shown.slice(half).map(cell),
          h('button', { type: 'button', class: 'btn', disabled: !digits, onclick: copy, 'data-tip': code.copied ? 'Copied' : null }, code.copied ? 'Copied' : 'Copy')),
        h('ol', { class: 'steps' },
          h('li', null, h('span', { class: 'num' }, '1'), 'Install the app on the other machine'),
          h('li', null, h('span', { class: 'num' }, '2'), code.hub ? 'Open it, enter this address and the code' : 'Open it and enter this code',
            code.hub ? h('span', { class: 'addr mono', 'data-tip': code.hub.kind === 'tailscale' ? 'The hub on your tailnet' : 'The hub on this network' }, hubShown(code.hub)) : null))),
      h('div', { class: 'wdlg-f' }, codeFoot()),
    ];
  };

  // -------------------------------------------------------------- SSH

  async function addSsh() {
    if (!hub || ssh.busy) return;
    if (ssh.added) { open(ssh.added.id); return; }
    Object.assign(ssh, { busy: true, error: null, field: null, step: null });
    draw();
    const body = { address: ssh.address, ...(ssh.name.trim() ? { name: ssh.name } : {}) };
    try {
      await post('/machines/ssh/check', body);
      const r = await post('/machines/ssh', body);
      Object.assign(ssh, { added: r.machine, hostKey: r.hostKey ?? null, warnings: r.warnings ?? [] });
    } catch (e) {
      const b = /** @type {*} */ (e)?.body ?? {};
      ssh.field = b.field ?? null;
      ssh.step = b.step ?? null;
      ssh.error = humanError(e, 'Could not add this machine.');
    }
    ssh.busy = false;
    if (alive) { draw(); /** @type {HTMLElement|null} */ (root.querySelector(ssh.field ? `[data-field="${ssh.field}"]` : '.wdlg-f .primary'))?.focus(); }
  }

  const sshTab = () => {
    const marks = sshMarks(ssh);
    const osWord = ssh.added ? (ssh.added.os === 'mac' ? 'Mac' : 'Windows PC') : 'Mac or Windows PC';
    const row = (/** @type {string} */ mark, /** @type {string} */ text) => h('div', { class: mark === 'wait' ? null : mark },
      mark === 'wait' ? h('span', { class: 'ring', 'aria-hidden': 'true' }) : h('span', { class: `dot ${mark === 'bad' ? 'bad' : mark === 'warn' ? 'warn' : 'done'}`, 'aria-hidden': 'true' }), text);
    // Quiet lines under a row: the host key (full fingerprint on hover) and what to do about a warning.
    const sub = (/** @type {string} */ text, /** @type {string|null} */ tip = null) => h('p', { class: 'sub', 'data-tip': tip }, text);
    const studioWarning = ssh.warnings.find((w) => w.step === 'studio');
    const input = (/** @type {'address'|'name'} */ key, /** @type {Record<string, *>} */ attrs) => h('input', {
      ...attrs, 'data-field': key, value: ssh[key], disabled: !hub || ssh.busy || Boolean(ssh.added),
      class: `field${key === 'address' ? ' mono' : ''}${ssh.field === key ? ' bad' : ''}`, 'aria-invalid': ssh.field === key ? 'true' : null,
      oninput: (/** @type {*} */ e) => { ssh[key] = e.target.value; },
      onkeydown: (/** @type {KeyboardEvent} */ e) => { if (e.key === 'Enter') { e.preventDefault(); addSsh(); } },
    });
    const line = !hub ? h('div', { class: 'addm-line' }, 'Only the hub can add machines')
      : ssh.busy ? h('div', { class: 'addm-line', role: 'status' }, h('span', { class: 'ring' }), 'Checking…')
        : ssh.added ? h('div', { class: 'addm-line', role: 'status' }, h('span', { class: 'dot done' }), 'Added ', h('b', null, ssh.added.label))
          : ssh.error ? h('div', { class: 'addm-line', role: 'alert', title: ssh.error }, h('span', { class: 'dot bad' }), h('span', { class: 't' }, ssh.error))
            : h('div', { class: 'addm-line' });
    return [
      h('div', { class: 'wdlg-b' },
        h('div', { class: 'form-row' },
          h('label', null, 'Address', input('address', { type: 'text', placeholder: 'you@macbook.tailnet.ts.net', autocomplete: 'off', spellcheck: 'false', 'data-autofocus': '' })),
          h('label', null, 'Name', input('name', { type: 'text', placeholder: 'MacBook', autocomplete: 'off' }))),
        h('div', { class: 'keyline', 'data-tip': "Uses this PC's SSH setup" }, 'SSH key:', h('b', null, 'Automatic')),
        h('div', { class: 'checks', 'aria-label': 'Checks before adding' },
          row(marks.reach, 'Reached address'),
          ssh.added && ssh.hostKey ? sub(`Key ${shortKey(ssh.hostKey.fingerprint)}`, `${ssh.hostKey.type} ${ssh.hostKey.fingerprint}`) : null,
          row(marks.os, osWord), row(marks.studio, marks.studio === 'warn' ? 'Roblox Studio not found' : 'Roblox Studio found'),
          studioWarning ? sub(studioWarning.text) : null)),
      h('div', { class: 'wdlg-f' }, line,
        h('div', { class: 'r' },
          h('button', { type: 'button', class: 'btn', onclick: () => ctx.closeOverlay() }, ssh.added ? 'Close' : 'Cancel'),
          h('button', { type: 'button', class: 'btn primary', disabled: !hub || ssh.busy, onclick: addSsh }, ssh.added ? 'Open' : ssh.busy ? 'Checking…' : 'Add machine'))),
    ];
  };

  // -------------------------------------------------------------- frame

  const draw = () => {
    render(root, h('div', { class: 'scrim', onclick: (e) => { if (e.target === e.currentTarget) ctx.closeOverlay(); } },
      h('div', { class: 'window dlg wdlg narrow', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'addm-t' },
        h('div', { class: 'wdlg-h' }, h('h2', { id: 'addm-t' }, 'Add a machine'),
          h('button', { type: 'button', class: 'wdlg-x', 'aria-label': 'Close', onclick: () => ctx.closeOverlay() }, icon('close'))),
        h('div', { class: 'tabs', role: 'tablist' }, TABS.map((t) => h('button', {
          type: 'button', role: 'tab', 'aria-selected': t === tab ? 'true' : 'false', class: t === tab ? 'on' : null,
          onclick: () => { tab = t; history.replaceState(null, '', `#/add-machine/${t.id}`); draw(); root.querySelector('.tabs .on')?.focus(); if (t.id === 'code' && code.state !== 'waiting' && !code.value) newCode(); },
        }, t.label))),
        tab.id === 'code' ? codeTab() : sshTab())));
  };

  draw();
  /** @type {HTMLElement|null} */ (root.querySelector('[data-autofocus]'))?.focus();
  // Opening the Code tab makes a code at once: nothing to click first.
  if (tab.id === 'code') newCode();
  const stop = poll(watch, WATCH_MS);
  return () => { alive = false; stop(); };
}
