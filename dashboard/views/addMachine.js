// Add a machine (#/add-machine[/code]): the hub makes a pairing code (POST /api/devices/pairing), shows it
// once and watches GET /api/devices/pairing until the other machine's app joins with it, or the code expires.
// Under step 2 sit the hub addresses the app may dial, each named (Tailscale, Home network) from what the hub has
// open now, and the person enters the one that machine reaches (the user 2026-12-12 "2. A"); none while the device
// port is open on this PC only. The other machine's app shows its set-up window on a first start
// (app/pairing.html), where Join a network takes that address and the code. Every machine joins this way: the
// app link is the only way in, so there is no second tab.
import { h, render, poll, humanError, closeButton, copyText } from '../ui.js';
import { get, post, del, can } from '../api.js';

const WATCH_MS = 2000;
const MINUTE = 60_000;

/** "9 min left" for an ISO time, or ''. @param {string|null} at @param {number} [now] */
export function minutesLeft(at, now = Date.now()) {
  if (!at) return '';
  const min = Math.max(1, Math.ceil((Date.parse(at) - now) / MINUTE));
  return `${min} min left`;
}

/** The hub address as the app takes it: host:port, without the scheme. @param {{kind: string, url: string}|null|undefined} hub */
export function hubShown(hub) {
  return hub?.url ? String(hub.url).replace(/^https?:\/\//, '').replace(/\/$/, '') : '';
}

/** What each address is called in the Code window. */
const ADDRESS_WORDS = Object.freeze({ tailscale: 'Tailscale', lan: 'Home network' });

/**
 * The addresses step 2 lists, each {label, address}: the hub's list (hubs, the tailnet first, then the LAN), else its
 * one address (hub: a hub from before the list). @param {{hub?: {kind: string, url: string}|null, hubs?: {kind: string, url: string}[]|null}} code
 */
export function hubChoices(code) {
  const list = Array.isArray(code?.hubs) ? code.hubs : code?.hub ? [code.hub] : [];
  const out = list.filter((x) => x?.url).map((x) => ({ label: ADDRESS_WORDS[/** @type {'lan'|'tailscale'} */ (x.kind)] ?? '', address: hubShown(x) }));
  return out.filter((x, i) => out.findIndex((y) => y.address === x.address) === i);
}

/**
 * Closing the window: a code still waiting is dropped on the hub (DELETE /api/devices/pairing), so it
 * pairs nothing after the user closed it. A failed drop still closes; the code then runs out on its own.
 * @param {{state: string, value: string|null}} code @param {() => Promise<*>} drop
 */
export async function dropWaitingCode(code, drop) {
  if (code.state !== 'waiting' || !code.value) return false;
  try { await drop(); } catch { return false; }
  code.state = 'none'; code.value = null;
  return true;
}

/** The code of the window opened last: a window that closed drops its code only while no newer window made its own. */
let latestCode = /** @type {*} */ (null);

/** @param {{rest: string[], overlay: () => HTMLElement, closeOverlay: () => void, navigate: (hash: string) => void}} ctx */
export function mount(ctx) {
  const root = ctx.overlay();
  const hub = can('devices.canManageMachines'); // the hub, or a device it gave this
  let alive = true;

  /** The pairing code: shown only from the answer that made it. */
  const code = { value: /** @type {string|null} */ (null), state: 'none', expiresAt: /** @type {string|null} */ (null), machine: /** @type {*} */ (null), busy: false, error: /** @type {string|null} */ (null), copied: false,
    hub: /** @type {{kind: string, url: string}|null} */ (null), hubs: /** @type {{kind: string, url: string}[]} */ ([]) };

  latestCode = code;
  /** However the window closed (Cancel, the X, Escape, a click outside), its waiting code goes with it. */
  const dropCode = () => { if (latestCode === code) void dropWaitingCode(code, () => del('/devices/pairing')); };

  const open = (/** @type {string} */ id) => ctx.navigate(`#/settings/machine/${encodeURIComponent(id)}`);

  // For: a new machine, or a machine already listed whose app joins it under its own name and settings
  // (DEVICES_PAIR_FOR_MACHINE): its app lost its pairing, or it was moved to its app's link. #/add-machine/code/<machine> picks one.
  let attach = ctx.rest?.[1] ? decodeURIComponent(ctx.rest[1]) : '';
  /** @type {{id: string, label: string}[]} */
  let listedMachines = [];
  if (hub) {
    get('/devices-map').then((m) => {
      listedMachines = (m?.machines ?? []).filter((x) => x?.reach?.kind === 'device').map((x) => ({ id: String(x.id), label: String(x.label || x.id) }));
      if (alive) draw();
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
      Object.assign(code, { value: r.code, state: 'waiting', expiresAt: r.expiresAt, machine: null, hub: r.hub ?? null, hubs: r.hubs ?? [] });
    } catch (e) { code.error = humanError(e, 'Could not create a pairing code.'); }
    code.busy = false;
    if (alive) draw(); else dropCode(); // closed before its code arrived
  }

  async function watch() {
    if (!alive || !hub || code.state !== 'waiting') return;
    const s = await get('/devices/pairing');
    const shownNow = () => `${code.state} ${minutesLeft(code.expiresAt)} ${JSON.stringify(hubChoices(code))}`;
    const was = shownNow();
    Object.assign(code, { state: s.state, expiresAt: s.expiresAt ?? code.expiresAt, machine: s.machine ?? null, hub: s.hub ?? null, hubs: s.hubs ?? [] });
    if (code.state !== 'waiting') code.value = null;
    // Redraw only when something shown changed (the state, or the minutes left).
    if (alive && was !== shownNow()) draw();
  }

  async function copy() {
    if (!code.value) return;
    code.copied = await copyText(code.value, 'Copied the code');
    if (alive) draw();
  }

  /** The one line at the foot, and its buttons. */
  function codeFoot() {
    const close = (label = 'Cancel') => h('button', { type: 'button', class: 'btn', 'data-autofocus': '', onclick: () => ctx.closeOverlay() }, label);
    if (!hub) return [h('div', { class: 'addm-line' }, 'This device can’t pair machines. The hub can allow it in Settings.'), h('div', { class: 'r' }, close('Close'))];
    if (code.error) return [h('div', { class: 'addm-line', role: 'alert' }, h('span', { class: 'dot bad' }), h('span', { class: 't' }, code.error)), h('div', { class: 'r' }, close(), h('button', { type: 'button', class: 'btn primary', onclick: newCode }, 'New code'))];
    if (code.busy) return [h('div', { class: 'addm-line' }, h('span', { class: 'ring' }), 'Making a code…'), h('div', { class: 'r' }, close())];
    if (code.state === 'paired' && code.machine) {
      return [h('div', { class: 'addm-line', role: 'status' }, h('span', { class: 'dot done' }), 'Paired ', h('b', null, code.machine.label)),
        h('div', { class: 'r' }, close('Close'), h('button', { type: 'button', class: 'btn primary', onclick: () => open(code.machine.id) }, 'Open'))];
    }
    if (code.state === 'waiting') {
      return [h('div', { class: 'addm-line', role: 'status' }, h('span', { class: 'ring' }), `Waiting · ${minutesLeft(code.expiresAt)}`),
        h('div', { class: 'r' }, close(), h('button', { type: 'button', class: 'btn', onclick: newCode }, 'New code'))];
    }
    const line = code.state === 'expired' ? 'Code expired' : code.state === 'locked' ? 'Too many wrong codes' : '';
    return [h('div', { class: 'addm-line' }, line), h('div', { class: 'r' }, close(), h('button', { type: 'button', class: 'btn primary', onclick: newCode }, 'New code'))];
  }

  /** Step 2's words for the addresses listed. @param {{label: string, address: string}[]} choices */
  const stepTwo = (choices) => (choices.length > 1 ? 'Open it, pick Join a network, enter one of these addresses and the code'
    : choices.length ? 'Open it, pick Join a network, enter this address and the code' : 'Open it, pick Join a network, enter this code');

  const codeTab = () => {
    const choices = hubChoices(code);
    const digits = code.state === 'waiting' && code.value ? code.value.split('') : null;
    const half = digits ? Math.ceil(digits.length / 2) : 3;
    const cell = (/** @type {string} */ d) => h('span', { class: `digit${digits ? ' on' : ''}`, 'aria-hidden': 'true' }, d);
    const shown = digits ?? ['–', '–', '–', '–', '–', '–'];
    // Shown only while there is a listed machine to pick; the list keeps a picked name it doesn't know yet, so the code is never for a hidden choice.
    const forIds = listedMachines.map((m) => m.id);
    const forRow = listedMachines.length || attach
      ? h('label', { class: 'addm-for' }, 'For',
        h('select', { class: 'field', 'aria-label': 'Pair the app for', onchange: (/** @type {*} */ e) => pickFor(e.target.value) },
          h('option', { value: '', selected: !attach }, 'New machine'),
          listedMachines.map((m) => h('option', { value: m.id, selected: m.id === attach }, m.label)),
          attach && !forIds.includes(attach) ? h('option', { value: attach, selected: true }, attach) : null))
      : null;
    return [
      h('div', { class: 'wdlg-b' },
        forRow,
        h('div', { class: 'code-box', 'aria-label': digits ? `Pairing code ${code.value}` : 'No pairing code' },
          shown.slice(0, half).map(cell), h('span', { class: 'gap' }), shown.slice(half).map(cell),
          h('button', { type: 'button', class: 'btn', disabled: !digits, onclick: copy }, code.copied ? 'Copied' : 'Copy')),
        h('ol', { class: 'steps' },
          h('li', null, h('span', { class: 'num' }, '1'), 'Install the app on the other machine'),
          h('li', null, h('span', { class: 'num' }, '2'), h('span', { class: 'step-t' }, stepTwo(choices)),
            choices.length ? h('span', { class: 'addrs' }, choices.map((c) => h('span', { class: 'addr-row' },
              h('span', { class: 'addr-k' }, c.label), h('span', { class: 'addr mono' }, c.address)))) : null))),
      h('div', { class: 'wdlg-f' }, codeFoot()),
    ];
  };

  // -------------------------------------------------------------- frame

  const draw = () => {
    render(root, h('div', { class: 'scrim', onclick: (e) => { if (e.target === e.currentTarget) ctx.closeOverlay(); } },
      h('div', { class: 'window dlg wdlg narrow', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'addm-t' },
        h('div', { class: 'wdlg-h' }, h('h2', { id: 'addm-t' }, 'Add a machine'),
          closeButton(() => ctx.closeOverlay())),
        codeTab())));
  };

  draw();
  /** @type {HTMLElement|null} */ (root.querySelector('[data-autofocus]'))?.focus();
  // Opening the window makes a code at once: nothing to click first.
  newCode();
  const stop = poll(watch, WATCH_MS);
  return () => { alive = false; stop(); dropCode(); };
}
