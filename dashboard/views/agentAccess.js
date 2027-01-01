// Settings › Agent access (#/settings/access): the agents that may do more than the rest (src/core/agentAccess.js). One
// that asks shows first, with what it asked for already on: Allow gives exactly what the switches say. Below, each agent
// with its powers, the machines they count on, a pause and Remove, then what they did, newest first. Only the hub changes
// anything here; a device that may change settings looks. settings.js owns the window and gives this what it draws with.
import { h, agoText, humanError, problemIcon } from '../ui.js';
import { get, post, del } from '../api.js';

/** The agents, or null when this dashboard may not see them or the gateway is an older one. */
export const loadAgents = () => get('/agents').catch(() => null);
/** How many wait for an answer, for the mark in the window's list. @param {*} data */
export const waiting = (data) => (data?.agents ?? []).filter((/** @type {*} */ a) => a.ask).length;

/** The machines after one was clicked: every one is 'all', and the last one stays. @param {'all'|string[]} now @param {string} id @param {string[]} every @returns {'all'|string[]} */
export function toggleMachine(now, id, every) {
  const on = new Set(now === 'all' ? every : now);
  if (on.has(id)) { if (on.size > 1) on.delete(id); } else on.add(id);
  return every.every((m) => on.has(m)) ? 'all' : every.filter((m) => on.has(m));
}

/**
 * @param {{data: () => *, take: (data: *) => void, redraw: () => void, machines: () => {id: string, name: string}[], nameOf: (id: string) => string, hub: boolean,
 *   sw: (on: boolean, set: (v: boolean) => void, label: string, fk: string, off?: boolean) => HTMLElement, section: (title: string, note: *, rows: *[], o?: {right?: *}) => *}} o
 *   take: a new answer of /agents; redraw: this page again, for what is only on it (a draft, an error)
 */
export function agentAccessPage({ data, take, redraw, machines, nameOf, hub, sw, section }) {
  /** What the switches of an ask say until it is answered. @type {Map<string, {at: string, powers: string[], machines: 'all'|string[]}>} */
  const drafts = new Map();
  /** @type {Map<string, string>} */
  const errors = new Map();
  let removing = '';

  /** @param {string} id @param {() => Promise<*>} send */
  async function write(id, send) {
    errors.delete(id);
    removing = '';
    try { take(await send()); } catch (e) { errors.set(id, humanError(e, 'Could not save this.')); redraw(); }
  }
  /** @param {*} a @param {*} change */
  const update = (a, change) => write(a.id, () => post(`/agents/${encodeURIComponent(a.id)}`, change));
  /** @param {string} id */
  const errRow = (id) => (errors.has(id) ? h('div', { class: 'set-row' }, h('div', { class: 'set-err', role: 'alert' }, problemIcon('actionFailed'), errors.get(id))) : null);

  /** One row per power. @param {string} key @param {string[]} on @param {(powers: string[]) => void} set */
  const powerRows = (key, on, set) => data().powers.map((/** @type {*} */ p) => h('div', { class: 'set-row' },
    h('div', { class: 'set-txt' }, h('div', { class: 'set-name' }, p.title), h('div', { class: 'set-desc' }, p.line)),
    h('div', { class: 'set-ctl' }, sw(on.includes(p.id), (v) => set(v ? [...on, p.id] : on.filter((x) => x !== p.id)), p.title, `${key}:${p.id}`, !hub))));

  /** @param {string} key @param {'all'|string[]} on @param {(machines: 'all'|string[]) => void} set */
  const machineRow = (key, on, set) => {
    const every = machines().map((m) => m.id);
    return h('div', { class: 'set-row acc-machines' },
      h('div', { class: 'set-txt' }, h('div', { class: 'set-name' }, 'Machines')),
      h('div', { class: 'acc-chips', role: 'group', 'aria-label': 'Machines' }, machines().map((m) => {
        const is = on === 'all' || on.includes(m.id);
        return h('button', { type: 'button', class: `acc-chip${is ? ' on' : ''}`, 'aria-pressed': is ? 'true' : 'false', 'data-fk': `${key}:m:${m.id}`, disabled: !hub, onclick: () => set(toggleMachine(on, m.id, every)) }, m.name);
      })));
  };

  /** @param {*} a */
  function askCard(a) {
    if (drafts.get(a.id)?.at !== a.ask.at) drafts.set(a.id, { at: a.ask.at, powers: [...a.ask.powers], machines: a.ask.machines });
    const d = /** @type {{at: string, powers: string[], machines: 'all'|string[]}} */ (drafts.get(a.id));
    const set = (/** @type {*} */ change) => { Object.assign(d, change); redraw(); };
    return section(a.name, null, [
      h('div', { class: 'set-row' }, h('div', { class: 'set-txt' }, h('div', { class: 'acc-why' }, a.ask.why))),
      powerRows(`ask-${a.id}`, d.powers, (powers) => set({ powers })),
      machineRow(`ask-${a.id}`, d.machines, (m) => set({ machines: m })),
      h('div', { class: 'set-row acc-answer' },
        h('button', { type: 'button', class: 'btn', disabled: !hub, 'data-fk': `no-${a.id}`, onclick: () => write(a.id, () => post(`/agents/${encodeURIComponent(a.id)}/decline`, {})) }, 'No'),
        h('button', { type: 'button', class: 'btn primary', disabled: !hub || !d.powers.length, 'data-fk': `yes-${a.id}`, onclick: () => update(a, { powers: d.powers, machines: d.machines }) }, 'Allow')),
      errRow(a.id),
    ], { right: h('div', { class: 'set-sec-r' }, h('span', { class: 'tag warn' }, 'Asks for access'), agoText(a.ask.at)) });
  }

  /** @param {*} a */
  function agentCard(a) {
    const state = a.paused ? h('span', { class: 'tag warn' }, 'Paused') : h('span', null, a.lastUsedAt ? `Used ${agoText(a.lastUsedAt)}` : 'Not used yet');
    const sure = removing === a.id;
    return section(a.name, null, [
      powerRows(a.id, a.powers, (powers) => update(a, { powers })),
      machineRow(a.id, a.machines, (m) => update(a, { machines: m })),
      h('div', { class: 'set-row acc-answer' },
        h('button', { type: 'button', class: `btn${sure ? ' danger' : ''}`, disabled: !hub, 'data-fk': `remove-${a.id}`, onclick: () => { if (sure) void write(a.id, () => del(`/agents/${encodeURIComponent(a.id)}`)); else { removing = a.id; redraw(); } } }, sure ? `Remove ${a.name}?` : 'Remove'),
        h('button', { type: 'button', class: `btn${a.paused ? ' primary' : ''}`, disabled: !hub, 'data-fk': `pause-${a.id}`, onclick: () => update(a, { paused: !a.paused }) }, a.paused ? 'Resume' : 'Pause')),
      errRow(a.id),
    ], { right: h('div', { class: 'set-sec-r' }, state) });
  }

  /** @param {*} d */
  const doneRow = (d) => h('div', { class: 'set-row' },
    h('div', { class: 'set-txt' },
      h('div', { class: 'set-name acc-what', title: d.what }, d.what),
      h('div', { class: 'set-desc' }, [d.agent, d.machine ? nameOf(d.machine) : null, d.why, agoText(d.at)].filter(Boolean).join(' · ')),
      d.ok ? null : h('div', { class: 'set-err' }, problemIcon('actionFailed'), d.result)));

  return () => {
    const d = data();
    if (!d) return [h('div', { class: 'empty' }, 'Only the hub, or a device that can change all settings, sees this.')];
    const asks = d.agents.filter((/** @type {*} */ a) => a.ask);
    const have = d.agents.filter((/** @type {*} */ a) => a.powers.length || !a.ask);
    return [
      d.problem ? h('div', { class: 'set-alert-banner', role: 'alert' }, problemIcon('actionFailed'), h('div', null, h('b', null, 'The list could not be read'), h('span', { class: 'muted' }, d.problem))) : null,
      asks.map(askCard), have.map(agentCard),
      !d.agents.length ? h('div', { class: 'empty' }, 'No agent has asked for access.') : null,
      section('What they did', null, d.done.map(doneRow)),
    ].flat().filter(Boolean);
  };
}
