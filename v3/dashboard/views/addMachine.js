// Add a machine (#/add-machine[/code|ssh]): one window, Code | SSH tabs.
// Neither backend exists yet (pairing over the device link and adding an SSH
// machine, API.md "Not here yet"), so the window shows what each will look
// like with its actions turned off and a calm "Coming soon"; it never shows a
// made-up code or a passed check.
import { h, render, icon } from '../ui.js';

export const TABS = [{ id: 'code', label: 'Code' }, { id: 'ssh', label: 'SSH' }];
const SOON = 'Coming soon';

/** A disabled button with a hover tip (the tip sits on a wrapper: disabled buttons get no hover). @param {string} label @param {string} [cls] */
const soonBtn = (label, cls = 'btn') => h('span', { 'data-tip': SOON }, h('button', { type: 'button', class: cls, disabled: true }, label));

/** @param {{rest: string[], overlay: () => HTMLElement, closeOverlay: () => void}} ctx */
export function mount(ctx) {
  const root = ctx.overlay();
  let tab = TABS.find((t) => t.id === ctx.rest?.[0]) ?? TABS[0];

  const codeTab = () => [
    h('div', { class: 'wdlg-b' },
      h('div', { class: 'code-box', 'aria-label': 'Pairing code (not available yet)' },
        [0, 1, 2].map(() => h('span', { class: 'digit', 'aria-hidden': 'true' }, '–')), h('span', { class: 'gap' }),
        [0, 1, 2].map(() => h('span', { class: 'digit', 'aria-hidden': 'true' }, '–')),
        soonBtn('Copy')),
      h('ol', { class: 'steps' },
        h('li', null, h('span', { class: 'num' }, '1'), 'Install the companion app on the other machine', soonBtn('Get link')),
        h('li', null, h('span', { class: 'num' }, '2'), 'Open it and enter this code'))),
    h('div', { class: 'wdlg-f' },
      h('div', { class: 'soon' }, h('span', { class: 'dot' }), 'Pairing by code is coming soon'),
      h('div', { class: 'r' }, soonBtn('New code'), h('button', { type: 'button', class: 'btn', 'data-autofocus': '', onclick: () => ctx.closeOverlay() }, 'Cancel'))),
  ];

  const sshTab = () => [
    h('div', { class: 'wdlg-b' },
      h('div', { class: 'form-row' },
        h('label', null, 'Address', h('input', { class: 'field mono', type: 'text', placeholder: 'macbook.tailnet.ts.net', disabled: true })),
        h('label', null, 'Name', h('input', { class: 'field', type: 'text', placeholder: 'MacBook', disabled: true }))),
      h('div', { class: 'keyline' }, 'SSH key:', h('b', null, 'Automatic')),
      h('div', { class: 'checks', 'aria-label': 'Checks that will run before adding' },
        ['Reached address', 'Roblox Studio found · Signed in', 'File transfers ready'].map((t) => h('div', null, h('span', { class: 'ring', 'aria-hidden': 'true' }), t)))),
    h('div', { class: 'wdlg-f' },
      h('div', { class: 'soon' }, h('span', { class: 'dot' }), 'Adding over SSH is coming soon'),
      h('div', { class: 'r' }, h('button', { type: 'button', class: 'btn', 'data-autofocus': '', onclick: () => ctx.closeOverlay() }, 'Cancel'), soonBtn('Add machine', 'btn primary'))),
  ];

  const draw = () => {
    render(root, h('div', { class: 'scrim', onclick: (e) => { if (e.target === e.currentTarget) ctx.closeOverlay(); } },
      h('div', { class: 'window dlg wdlg narrow', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'addm-t' },
        h('div', { class: 'wdlg-h' }, h('h2', { id: 'addm-t' }, 'Add a machine'),
          h('button', { type: 'button', class: 'wdlg-x', 'aria-label': 'Close', onclick: () => ctx.closeOverlay() }, icon('close'))),
        h('div', { class: 'tabs', role: 'tablist' }, TABS.map((t) => h('button', {
          type: 'button', role: 'tab', 'aria-selected': t === tab ? 'true' : 'false', class: t === tab ? 'on' : null,
          onclick: () => { tab = t; history.replaceState(null, '', `#/add-machine/${t.id}`); draw(); root.querySelector('.tabs .on')?.focus(); },
        }, t.label))),
        tab.id === 'code' ? codeTab() : sshTab())));
  };

  draw();
  /** @type {HTMLElement|null} */ (root.querySelector('[data-autofocus]'))?.focus();
}
