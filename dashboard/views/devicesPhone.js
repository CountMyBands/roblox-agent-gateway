// Devices on a phone (up to 600px, theme.css's narrow step): the map's machines as one plain list, no canvas to pan.
// Each machine is a card: its name, one line of what is wrong or what is open, and a button that shows its Rojo
// projects, Studio windows and test copies. A tap on the card or on a row opens the same side panel the map opens.
// devices.js draws it from the map's own model (buildModel), so both always say the same.
import { h, icon, rojoMark, ago, levelIcon, problemIcon, problemWord, LEVEL_RANK } from '../ui.js';

/** @typedef {import('../ui.js').Level} Level */

/** The step where the map becomes the list: the stylesheets' phone step. */
export const PHONE_QUERY = '(max-width: 600px)';

const plural = (/** @type {number} */ n, /** @type {string} */ one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const strong = (/** @type {Level} */ level) => level === 'critical' || level === 'needs';

/**
 * What a machine's card says (pure: tested in test/dashboard-devices-phone.test.mjs).
 * level: the worst of the machine and its rows. phrase: what is wrong, in its level's colour; note: a grey line beside
 * it; summary: what is open there, left out while its lists show below; row: the row that sets the level, when the
 * machine itself is fine.
 * @param {*} c a buildModel column
 * @param {{rowProblem: (status: *) => {key: string, level: Level}|null, emptyCardText: (m: *, st: *) => string}} lib
 * @returns {{level: Level, phrase: string, note: string, summary: string, row: {key: string, level: Level}|null}}
 */
export function phoneCard(c, { rowProblem, emptyCardText }) {
  const st = c.state;
  const top = st.problems[0] ?? null;
  const bad = c.groups.flatMap((/** @type {*} */ g) => g.rows).map((/** @type {*} */ r) => rowProblem(r.status)).filter((/** @type {*} */ p) => p && strong(p.level));
  const worst = bad.reduce((/** @type {*} */ a, /** @type {*} */ b) => (!a || LEVEL_RANK[b.level] > LEVEL_RANK[a.level] ? b : a), null);
  const row = worst && LEVEL_RANK[worst.level] > LEVEL_RANK[st.level] ? worst : null;
  const summary = c.groups.map((/** @type {*} */ g) => groupSummary(g, c.machine)).filter(Boolean).join(' · ');
  if (st.level === 'offline' && !row) {
    const since = c.machine.enabled !== false && c.machine.downSince ? ago(c.machine.downSince) : null;
    return { level: 'offline', phrase: '', note: [c.machine.enabled === false ? 'Off' : 'Offline', since].filter(Boolean).join(' · '), summary: '', row: null };
  }
  if (top && strong(top.level) && !row) return { level: st.level, phrase: top.line, note: !summary && top.since ? ago(top.since) : '', summary, row: null };
  if (row) return { level: row.level, phrase: `${problemWord(row.key)}${bad.length > 1 ? ` +${bad.length - 1}` : ''}`, note: st.level === 'offline' ? 'Offline' : '', summary, row };
  const note = st.sub || top?.line || '';
  return { level: st.level, phrase: '', note: note || (summary ? '' : emptyCardText(c.machine, st)), summary, row: null };
}

/** One list in a few words: "3 Rojo projects", "2 Studio windows", "1 of 3 test copies". @param {*} g @param {*} m */
function groupSummary(g, m) {
  const n = g.rows.filter((/** @type {*} */ r) => !r.branch).length;
  if (g.key === '__projects') return plural(n, 'Rojo project');
  if (g.key === '__windows') return plural(n, 'Studio window');
  if (g.key === '__blender') return plural(n, 'Blender');
  return m.testCopiesMax > 0 ? `${g.count} test copies` : plural(n, 'test copy', 'test copies');
}

/** The machines that need the user first (red, then amber), the rest in the map's order. @param {*[]} columns @param {(c: *) => Level} levelOf */
export function phoneOrder(columns, levelOf) {
  const tier = (/** @type {*} */ c) => ({ critical: 0, needs: 1 })[/** @type {string} */ (levelOf(c))] ?? 2;
  return columns.map((c, i) => ({ c, i, t: tier(c) })).sort((a, b) => a.t - b.t || a.i - b.i).map((x) => x.c);
}

/**
 * A row's second line: the window a project syncs into, the projects a window syncs, a copy's game, or what is wrong.
 * sync: it syncs now (the Rojo mark leads the line). level: the colour of what is wrong.
 * @param {*} r a buildModel row @param {string} machine the machine it is listed under @param {(status: *) => Level} rowLevel
 * @returns {{text: string, sync?: boolean, level?: Level}|null}
 */
export function phoneRowLine(r, machine, rowLevel) {
  if (r.branch) return null;
  const level = rowLevel(r.status);
  const word = r.status?.word && r.status.word !== 'Idle' && r.status.word !== 'In use' ? r.status.word : '';
  if (r.kind === 'rojo') {
    const target = r.holderWindow ? (r.holderMachine && r.holderMachine !== machine ? `${r.holderMachine} · ${r.holderWindow}` : r.holderWindow) : r.syncDown?.label ?? '';
    if (r.state === 'error') return { text: 'Rojo failed', level };
    if (word) return { text: [word, target].filter(Boolean).join(' · '), level };
    return target ? { text: target, sync: true } : null;
  }
  if (level !== 'fine' && word) return { text: word, level };
  if (r.kind === 'copy' && !r.reference) return r.from ? { text: r.from } : null;
  if (r.syncDown) return { text: [word, r.syncDown.projectName].filter(Boolean).join(' · '), level };
  return r.holdsNames?.length ? { text: r.holdsNames.join(', '), sync: true } : null;
}

/**
 * One machine's card. The two buttons sit side by side, so neither is inside the other.
 * @param {*} c a buildModel column
 * @param {{open: boolean, sel: {kind: string, id: string}|null, lib: *, onOpen: (kind: string, id: string) => void, onToggle: () => void, rowEls: Map<string, HTMLElement>}} o
 *   open: its lists show. rowEls: filled with each row's element, by "kind:id"
 * @returns {HTMLElement}
 */
export function phoneMachine(c, { open, sel, lib, onOpen, onToggle, rowEls }) {
  const st = c.state;
  const card = phoneCard(c, lib);
  const top = st.problems[0] ?? null;
  const route = !c.hub && !st.offline ? lib.linkText(c.machine.reach) : null;
  const mark = card.row ? problemIcon(card.row.key, card.row.level)
    : top ? problemIcon(top.key, top.level)
      : card.level !== 'fine' ? levelIcon(card.level)
        : c.link?.state === 'inUse' ? h('span', { class: 'st ic', 'aria-label': 'In use' }, icon('busy', 'dv-stic')) : null;
  const rest = [card.note, open ? '' : card.summary].filter(Boolean).join(' · ');
  const isSel = sel?.kind === 'machine' && sel.id === c.id;
  return h('li', { class: `dv-mcard lv-${card.level}${isSel ? ' sel' : ''}`, 'data-machine': c.id },
    h('div', { class: 'dv-mcard-h' },
      h('button', { class: 'dv-mcard-main', onclick: () => onOpen('machine', c.id) },
        h('span', { class: 'dv-mcard-r1' },
          icon(c.laptop ? 'laptop' : 'monitor'),
          h('span', { class: 'nm' }, c.label),
          c.hub ? h('span', { class: 'tag' }, 'Hub') : null,
          h('span', { class: 'r' }, route, mark)),
        card.phrase || rest ? h('span', { class: 'dv-mcard-r2' },
          card.phrase ? h('b', { class: card.level }, card.phrase) : null,
          card.phrase && rest ? ' · ' : null, rest) : null),
      c.groups.length ? h('button', {
        class: `dv-mcard-tog${open ? ' open' : ''}`, 'aria-expanded': String(open), 'aria-label': `${open ? 'Hide' : 'Show'} what is on ${c.label}`, onclick: onToggle,
      }, icon('down')) : null),
    open && c.groups.length ? h('div', { class: 'dv-mbody' }, c.groups.map((/** @type {*} */ g) => h('div', { class: 'dv-group' },
      h('div', { class: 'dv-ghead' }, h('span', null, g.name), g.count ? h('span', { class: 'dv-gcount' }, g.count) : null),
      g.rows.map((/** @type {*} */ r) => phoneRow(r, c, { sel, lib, onOpen, rowEls }))))) : null);
}

/** @param {*} r @param {*} c @param {{sel: *, lib: *, onOpen: (kind: string, id: string) => void, rowEls: Map<string, HTMLElement>}} o */
function phoneRow(r, c, { sel, lib, onOpen, rowEls }) {
  const level = lib.rowLevel(r.status);
  const copy = r.kind === 'copy' && !r.reference;
  const line = phoneRowLine(r, c.label, lib.rowLevel);
  const syncs = r.kind === 'rojo' ? r.holder && !r.syncDown : r.holds?.length && !r.syncDown;
  const cls = strong(level) ? level : r.status?.tone === 'use' && r.kind !== 'rojo' ? 'use' : syncs ? 'sync' : r.status?.tone === 'idle' || r.kind === 'rojo' ? 'idle' : '';
  const isSel = sel?.kind === r.kind && sel?.id === r.id;
  // How long until an unused copy closes, beside its timer; a client whose slot is only kept has no icon, so it says so.
  const min = r.status?.state === 'closesIn' ? lib.minutesLeft(r.copy?.closesAt, Date.now()) : null;
  const words = min !== null ? `${min} min` : r.branch && r.status?.state === 'reserved' ? 'Reserved' : null;
  const marks = r.kind === 'rojo' ? (level === 'fine' ? [lib.statusBadge(r.status)] : [problemIcon(lib.rowProblem(r.status).key, level)]) : lib.rightMarks(r.studio, r.status);
  const right = [words, ...marks].filter(Boolean);
  const btn = h('button', {
    class: `dv-row ${cls}${copy ? ' copy' : ''}${isSel ? ' sel' : ''}`, 'data-sel-kind': r.kind, 'data-sel-id': r.id,
    onclick: () => onOpen(r.kind, r.opens ?? r.id),
  },
  icon(r.kind === 'rojo' ? 'folder' : r.branch ? 'user' : copy ? (r.blender ? 'blender' : 'flask') : 'studio'),
  h('span', { class: 'nm2' },
    h('span', { class: 'nm' }, r.name),
    line ? h('span', { class: `from${line.level && strong(line.level) ? ` ${line.level}` : ''}` }, line.sync ? rojoMark(11) : null, line.sync && r.kind === 'rojo' ? '→ ' : null, line.text) : null),
  right.length ? h('span', { class: 'r' }, right) : null);
  rowEls.set(`${r.kind}:${r.id}`, btn);
  return h('div', { class: `dv-row-wrap${r.branch ? ' dv-kid' : ''}` }, btn);
}
