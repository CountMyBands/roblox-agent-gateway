// Host a Rojo project here (#/host-rojo/<machine>): the small dialog behind
// the button in a machine's side panel on Devices. One text box (the path of a
// .project.json on that machine), one primary button, and the result as one
// line. It posts {machine, projectPath, start: true} to /api/rojo/projects:
// the project is added on that machine and its Rojo server started there (the
// hub from its own disk; another machine over its SSH link, features/rojo/
// remote.js). Starting serves files, so in observe mode the gateway refuses it
// (409) and the line says "Watching only". The new project shows in that
// machine's column on the next Devices poll. Only the hub adds projects.
import { h, render, icon, rojoMark } from '../ui.js';
import { get, post, isHub } from '../api.js';

const CONFLICT = 409; // not-a-rule: HTTP status the gateway answers in observe mode (GATEWAY_MODE)

/** What the dialog posts. @param {string} machine @param {string} projectPath */
export function hostBody(machine, projectPath) {
  return { machine, projectPath: String(projectPath ?? '').trim(), start: true };
}

/**
 * Adds the project; never throws. @param {{machine: string, projectPath: string, post: (path: string, body: *) => Promise<*>}} o
 * @returns {Promise<{ok: true, project: *, existing: boolean}|{ok: false, status: number|null, error: string}>}
 */
export async function addProject({ machine, projectPath, post: send }) {
  try {
    const r = await send('/rojo/projects', hostBody(machine, projectPath));
    return { ok: true, project: r?.project ?? null, existing: r?.existing === true };
  } catch (e) {
    const err = /** @type {*} */ (e);
    return { ok: false, status: Number.isInteger(err?.status) ? err.status : null, error: String(err?.body?.error ?? err?.message ?? err) };
  }
}

/**
 * The one result line: grey when it worked or the gateway only watches, a red
 * dot only for something to fix (a wrong path, a machine that can't host).
 * @param {Awaited<ReturnType<typeof addProject>>} out
 * @returns {{text: string, name: string|null, tip: string|null, tone: 'done'|'calm'|'bad'}}
 */
export function resultLine(out) {
  if (out.ok) {
    const name = out.project?.name ?? null;
    return { text: out.existing ? 'Already here' : 'Added', name, tip: out.project?.projectPath ?? null, tone: 'done' };
  }
  if (out.status === CONFLICT) return { text: 'Watching only: projects start once this gateway takes over', name: null, tip: out.error, tone: 'calm' };
  return { text: out.error, name: null, tip: out.error, tone: 'bad' };
}

/** @param {{rest: string[], overlay: () => HTMLElement, closeOverlay: () => void}} ctx */
export async function mount(ctx) {
  const root = ctx.overlay();
  const machineId = decodeURIComponent(ctx.rest?.[0] ?? '');
  const hub = isHub();
  let alive = true;
  /** @type {*} */ let machine = null;
  let hubId = '';
  let projectPath = '';
  let busy = false;
  /** @type {ReturnType<typeof resultLine>|null} */ let result = null;

  try {
    const map = await get('/devices-map');
    hubId = map?.hub ?? '';
    machine = (map?.machines ?? []).find((/** @type {*} */ m) => m.id === machineId) ?? null;
  } catch { /* the line below says so */ }
  const label = machine?.label || machineId;
  const mayHost = Boolean(machine?.roles?.includes('rojoHost'));

  async function add() {
    if (busy || !hub || !mayHost) return;
    if (result?.tone === 'done') { ctx.closeOverlay(); return; }
    if (!projectPath.trim()) { /** @type {HTMLElement|null} */ (root.querySelector('.hr-field'))?.focus(); return; }
    busy = true; result = null; draw();
    result = resultLine(await addProject({ machine: machineId, projectPath, post }));
    busy = false;
    if (alive) { draw(); /** @type {HTMLElement|null} */ (root.querySelector('.wdlg-f .primary'))?.focus(); }
  }

  /** The one line in the footer. */
  function line() {
    if (!hub) return h('div', { class: 'addm-line' }, 'Only the hub can add projects');
    if (!machine) return h('div', { class: 'addm-line' }, `No machine '${machineId}'`);
    if (!mayHost) return h('div', { class: 'addm-line', 'data-tip': `Settings › ${label} › Machine may host Rojo projects` }, `${label} may not host projects`);
    if (busy) return h('div', { class: 'addm-line', role: 'status' }, h('span', { class: 'ring' }), 'Adding…');
    if (!result) return h('div', { class: 'addm-line' });
    const dot = result.tone === 'bad' ? h('span', { class: 'dot bad' }) : result.tone === 'done' ? h('span', { class: 'dot done' }) : null;
    return h('div', { class: 'addm-line', role: result.tone === 'bad' ? 'alert' : 'status', title: result.tip },
      dot, h('span', { class: 't' }, result.text, result.name ? ' ' : null, result.name ? h('b', null, result.name) : null));
  }

  const draw = () => {
    const finished = result?.tone === 'done';
    const can = hub && mayHost && Boolean(machine);
    render(root, h('div', { class: 'scrim', onclick: (/** @type {*} */ e) => { if (e.target === e.currentTarget) ctx.closeOverlay(); } },
      h('div', { class: 'window dlg wdlg narrow', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'hr-t' },
        h('div', { class: 'wdlg-h' }, h('h2', { id: 'hr-t', class: 'hr-title' }, rojoMark(16), 'Host a Rojo project'),
          h('button', { type: 'button', class: 'wdlg-x', 'aria-label': 'Close', onclick: () => ctx.closeOverlay() }, icon('close'))),
        h('div', { class: 'wdlg-b' },
          h('label', { class: 'hr-label' }, `Project file on ${label}`,
            h('input', {
              type: 'text', class: 'field mono hr-field', value: projectPath, autocomplete: 'off', spellcheck: 'false', 'data-autofocus': '',
              placeholder: machineId === hubId ? 'C:\\…\\default.project.json' : '/Users/…/default.project.json',
              disabled: !can || busy || finished,
              oninput: (/** @type {*} */ e) => { projectPath = e.target.value; },
              onkeydown: (/** @type {KeyboardEvent} */ e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } },
            }))),
        h('div', { class: 'wdlg-f' }, line(),
          h('div', { class: 'r' },
            h('button', { type: 'button', class: 'btn primary', disabled: !can || busy, onclick: add }, finished ? 'Done' : busy ? 'Adding…' : 'Add'))))));
  };

  draw();
  /** @type {HTMLElement|null} */ (root.querySelector('[data-autofocus]:not([disabled])'))?.focus();
  return () => { alive = false; };
}
