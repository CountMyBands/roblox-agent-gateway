// Activity: what agents did and what the gateway decided (each decision names
// its setting or fixed constant), with Playtests underneath: per machine a
// timeline of its open test copies over the last 30 minutes and the playtest
// queue. Click a row that has more to say: it opens in place, under the row
// (the user, 2026-12-04: no side panel; no Test runs list, it repeated the lanes).
// Mock-ups: %TEMP%/rag-rebuild/gemini/r12/activity.html, activity-playtests.html.
// Data: GET /api/activity, /api/playtests, /api/devices-map, /api/settings.
import { h, render, icon, ago, poll, svg } from '../ui.js';
import { get } from '../api.js';

const POLL_MS = 3000;
const SETTINGS_EVERY = 10; // re-read /api/settings every 10th poll
const PAGE_ROWS = 10;
const MIN = 60 * 1000;
const WINDOW_PAST = 30 * MIN; // the timeline's last 30 minutes
const WINDOW_AHEAD = 8 * MIN; // room after "now" for "closes in N min"
const IDLE_GAP = 3 * MIN; // no call for this long reads as Idle (opening and warm-up never do)

// ------------------------------------------------------------------ the model (pure, tested)

const PLACE_ID_SUFFIX = /\s*\(placeId:\s*\d+\)\s*$/i;
const RAW_STUDIO_ID = /^[a-z0-9_.-]+:[0-9a-f]{6,}(?:-[0-9a-f]+)*$/i;

/** Machine labels and each Studio's place name, from the Devices map (or /api/status). @param {*} map @param {*} [status] */
export function labelsFrom(map, status) {
  const machines = new Map();
  for (const m of status?.machines ?? []) machines.set(m.name, m.label || m.name);
  for (const m of map?.machines ?? []) machines.set(m.id, m.label || m.id);
  const studios = new Map();
  for (const s of map?.studios ?? []) {
    let label = '';
    for (const raw of [s.place?.name, s.name]) {
      if (typeof raw !== 'string') continue;
      const clean = raw.trim().replace(PLACE_ID_SUFFIX, '').trim();
      if (clean && clean !== s.id && !RAW_STUDIO_ID.test(clean)) { label = clean; break; }
    }
    studios.set(s.id, label);
  }
  return { machines, studios };
}

/** "15 s" for a rule's value, by its id's unit. @param {*} value @param {string} [id] */
export function formatValue(value, id = '') {
  if (typeof value === 'boolean') return value ? 'On' : 'Off';
  if (Array.isArray(value)) return value.length ? `${value.length}` : 'None';
  if (typeof value === 'number') {
    if (/Ms$/.test(id)) return `${Math.round(value / 100) / 10} s`;
    if (/Seconds$/.test(id)) return `${value} s`;
    if (/Minutes$/.test(id)) return `${value} min`;
    if (/Days$/.test(id)) return `${value} d`;
    return String(value);
  }
  if (value === null || value === undefined) return '';
  return String(value);
}

/** The short name a decision's reason goes by on its chip. @param {*} e */
export function reasonChip(e) {
  if (e.rule) return { text: e.ruleTitle || e.rule, value: formatValue(e.value, e.rule), fixed: false };
  if (e.constant) return { text: String(e.constant).split('.').pop()?.toLowerCase().replace(/_/g, ' ') ?? '', value: '', fixed: true };
  return null;
}

const isCall = (e) => e.kind === 'event' && e.type === 'call';

/**
 * Who made a tool call: the agent's name, and for an agent on a paired device
 * that device too ("Claude Code · Studio-iMac"); a hub call is the name alone.
 * @param {*} e @param {{machines: Map<string, string>}} labels
 */
export function whoCalled(e, labels) {
  const name = e.agent || e.client || 'Agent';
  return e.via ? `${name} · ${labels.machines.get(e.via) ?? e.via}` : name;
}
/**
 * The Who cell: an agent on a paired device reads on two lines, the agent's name
 * over a quiet device name, so neither is cut off in the narrow column.
 */
function whoCell(r) {
  const [name, device] = r.kind === 'decision' ? [r.who] : r.who.split(' · ');
  return h('span', { class: `act-who${device ? ' via' : ''}`, title: r.who },
    r.kind === 'decision' ? shield(`act-shield${r.refused ? ' refused' : ''}`) : null,
    device ? [h('span', { class: 'act-who-n' }, name), h('span', { class: 'act-who-d' }, device)] : name);
}
const CHANGE_EVENTS = new Set(['setting', 'upload-approved', 'upload-declined', 'upload-images-declined', 'device', 'run-playtest', 'studio-action']);

/** Counts for the filter chips. @param {*[]} entries */
export function feedCounts(entries) {
  let failed = 0; let decisions = 0; let reads = 0;
  for (const e of entries) {
    if (isCall(e) && e.isError) failed += 1;
    if (e.kind === 'decision') decisions += 1;
    if (isCall(e) && e.readOnly) reads += 1;
  }
  return { failed, decisions, reads };
}

/**
 * The feed's rows, newest first.
 * @param {*[]} entries Activity, newest last
 * @param {{filter?: 'changes'|'all'|'failed'|'decisions', machine?: string, search?: string}} o
 * @param {{machines: Map<string, string>, studios: Map<string, string>}} labels
 */
export function feedRows(entries, { filter = 'changes', machine = '', search = '' } = {}, labels = { machines: new Map(), studios: new Map() }) {
  const q = search.trim().toLowerCase();
  const rows = [];
  for (let n = entries.length - 1; n >= 0; n -= 1) {
    const e = entries[n];
    const call = isCall(e);
    if (filter === 'changes' && !(e.kind === 'decision' || (call && !e.readOnly) || (e.kind === 'event' && CHANGE_EVENTS.has(e.type)))) continue;
    if (filter === 'failed' && !(call && e.isError)) continue;
    if (filter === 'decisions' && e.kind !== 'decision') continue;
    if (machine && e.machine !== machine) continue;
    const machineLabel = e.machine ? labels.machines.get(e.machine) ?? e.machine : '';
    const place = e.studio ? labels.studios.get(e.studio) ?? '' : '';
    const row = {
      key: `${n}:${e.at}`, n, kind: e.kind === 'decision' ? 'decision' : call ? 'call' : 'event',
      // by: 'you': the user's own click in the dashboard (a window's Save / Restart / Stop).
      who: e.kind === 'decision' ? 'Gateway' : call ? whoCalled(e, labels) : e.by === 'you' ? 'You' : 'Gateway',
      where: [machineLabel, place].filter(Boolean),
      text: e.kind === 'decision' ? e.summary : call ? (e.intent || e.tool) : e.message,
      mono: call && !e.intent,
      chip: e.kind === 'decision' ? reasonChip(e) : null,
      failed: Boolean(call && e.isError) || Boolean(e.kind === 'event' && e.failed),
      refused: e.kind === 'decision' && e.action === 'refuse',
      at: e.at, entry: e,
    };
    if (q && !`${row.who} ${row.where.join(' ')} ${row.text} ${row.chip?.text ?? ''} ${e.tool ?? ''}`.toLowerCase().includes(q)) continue;
    rows.push(row);
  }
  return rows;
}

/**
 * One test copy's lane: Edit / Play / Idle segments over the window, from its
 * calls and playtest events, the queue's holder, and its idle clock.
 * @param {*} copy ListedCopy @param {*[]} timeline playtest Activity @param {*} queue playtests summary
 * @param {number} now @param {number} [idleCloseMinutes]
 * @returns {{segs: {kind: 'edit'|'play'|'idle', from: number, to: number}[], mode: 'edit'|'play'|'idle', since: number, closesAt: number|null}}
 */
export function laneOf(copy, timeline, queue, now, idleCloseMinutes = 0) {
  const start = now - WINDOW_PAST;
  const opened = Date.parse(copy.openedAt) || start;
  const events = (timeline ?? []).filter((e) => copy.target && e.studio === copy.target).map((e) => ({ e, t: Date.parse(e.at) })).filter((x) => x.t >= opened).sort((a, b) => a.t - b.t);
  /** @type {{kind: 'edit'|'play'|'idle', from: number, to: number}[]} */
  const raw = [];
  let mode = /** @type {'edit'|'play'} */ ('edit');
  let from = opened; let last = opened; let seen = false;
  for (const { e, t } of events) {
    if (mode === 'edit' && seen && t - last > IDLE_GAP) { raw.push({ kind: 'edit', from, to: last }, { kind: 'idle', from: last, to: t }); from = t; }
    if (isCall(e) && e.tool === 'start_stop_play') { raw.push({ kind: mode, from, to: t }); mode = mode === 'play' ? 'edit' : 'play'; from = t; }
    else if (e.type === 'playtest' && / ended: /.test(String(e.message)) && mode === 'play') { raw.push({ kind: 'play', from, to: t }); mode = 'edit'; from = t; }
    last = t; seen = true;
  }
  const holder = queue?.[copy.target]?.holder;
  if (holder?.state === 'playing' && mode !== 'play') {
    const since = Math.max(from, Date.parse(holder.since) || now);
    raw.push({ kind: mode, from, to: since }); mode = 'play'; from = since;
  }
  const used = Math.max(last, Date.parse(copy.lastUsedAt) || 0);
  let closesAt = null; let current = /** @type {'edit'|'play'|'idle'} */ (mode); let since = from;
  if (mode === 'edit' && now - used > IDLE_GAP) {
    raw.push({ kind: 'edit', from, to: used }, { kind: 'idle', from: used, to: now });
    current = 'idle'; since = used;
    if (idleCloseMinutes > 0) closesAt = used + idleCloseMinutes * MIN;
  } else raw.push({ kind: mode, from, to: now });
  // Clip to the window, drop empty pieces, merge neighbours of one kind.
  const segs = [];
  for (const s of raw) {
    const a = Math.max(s.from, start); const b = Math.min(s.to, now);
    if (b <= a) continue;
    const prev = segs[segs.length - 1];
    if (prev && prev.kind === s.kind && prev.to >= a) prev.to = b;
    else segs.push({ kind: s.kind, from: a, to: b });
  }
  return { segs, mode: current, since, closesAt };
}

/**
 * The agent that opened a test copy (its first call there), for the lane's
 * "from" line. @param {*} copy @param {*[]} timeline
 */
export function openerOf(copy, timeline) {
  const first = (timeline ?? []).find((e) => isCall(e) && copy.target && e.studio === copy.target);
  return first ? (first.agent || first.client || '') : '';
}

/** What a row adds when opened, beyond what the row already shows; null when nothing. @param {*} row */
export function hasMore(row) {
  const e = row.entry ?? {};
  if (row.kind === 'decision') return Boolean(e.rule || e.constant || (e.agentText && e.agentText !== e.summary));
  if (row.kind === 'call') return Boolean(e.tool);
  return String(row.text ?? '').length > 90;
}

/** A test run's counts (run_playtest). @param {*} run */
export function runSummary(run) {
  let passed = 0; let failed = 0; let units = 0; let suites = 0;
  const failures = [];
  for (const g of run?.games ?? []) {
    for (const part of [g.units, g.suites]) if (part) { passed += part.passed ?? 0; failed += part.failed ?? 0; }
    units += (g.units?.passed ?? 0) + (g.units?.failed ?? 0);
    suites += (g.suites?.passed ?? 0) + (g.suites?.failed ?? 0);
    for (const f of g.failures ?? []) failures.push(parseFailure(f));
    if (g.error) failures.push({ name: g.project, why: g.error });
  }
  const games = (run?.games ?? []).map((g) => g.project);
  const name = run?.project && run.project !== 'all' ? run.project : games.length === 1 ? games[0] : games.length ? `${games.length} games` : (run?.project ?? 'Test run');
  const kind = run?.report ? 'release check' : suites ? 'units + play' : 'units';
  return { name, kind, passed, failed, total: passed + failed, units, suites, failures, state: run?.state ?? 'running', copies: (run?.copies ?? []).length, seconds: run?.seconds ?? null };
}

/** "FAIL Hud > shows timer [Client] (0.5s): expected 3" → {name: 'Hud > shows timer', why: 'expected 3'}. @param {string} line */
export function parseFailure(line) {
  const m = /^(?:FAIL\s+)?(.+?)(?:\s*\[[^\]]*\])?(?:\s*\([\d.]+s\))?:\s*(.*)$/.exec(String(line));
  return m ? { name: m[1], why: m[2] } : { name: String(line), why: '' };
}

/** "6 min 40 s". @param {number|null} s */
export function took(s) {
  if (s === null || s === undefined) return '';
  const total = Math.round(s);
  if (total < 60) return `${total} s`;
  const m = Math.floor(total / 60); const rest = total % 60;
  return rest ? `${m} min ${rest} s` : `${m} min`;
}

/** A playtest machine's link tag, as the Devices map words it: SSH, App (paired by code) or This PC. @param {{kind?: string}|undefined} reach */
export const reachTag = (reach) => (reach?.kind === 'ssh' ? 'SSH' : reach?.kind === 'device' ? 'App' : 'This PC');

// ------------------------------------------------------------------ the view

/** @param {*} ctx */
export async function mount(ctx) {
  const root = ctx.view();
  const rest = ctx.rest ?? [];
  const S = {
    entries: /** @type {*[]} */ ([]), playtests: /** @type {*} */ (null), map: /** @type {*} */ (null), status: /** @type {*} */ (null), settings: /** @type {*} */ (null),
    filter: /** @type {'changes'|'all'|'failed'|'decisions'} */ ('changes'), machine: '', search: '', rows: PAGE_ROWS,
    /** @type {null | {type: 'row', key: string}} */ sel: null,
    error: '',
  };
  let ticks = 0; let alive = true; let lastJson = '';
  /** @type {Record<string, *>} */
  let settingsPages = {};

  ctx.setTitle('Activity');
  render(ctx.actions());

  // A skeleton drawn once, so the search box keeps its focus while the parts redraw.
  const search = /** @type {HTMLInputElement} */ (h('input', { class: 'field act-search', type: 'search', placeholder: 'Filter…', 'aria-label': 'Filter the feed', oninput: () => { S.search = search.value; drawFeed(); } }));
  const machineSel = /** @type {HTMLSelectElement} */ (h('select', { class: 'field act-machine', 'aria-label': 'Machine', onchange: () => { S.machine = machineSel.value; drawFeed(); } }));
  const chips = h('div', { class: 'act-chips', role: 'group', 'aria-label': 'Show' });
  const feed = h('div', { class: 'card act-feed' });
  const playtests = h('div', { class: 'act-pt' });
  const main = h('div', { class: 'act-main' },
    h('div', { class: 'act-tools' }, chips, h('div', { class: 'act-tools-r' }, machineSel, h('label', { class: 'act-search-wrap' }, icon('search'), search))),
    feed, playtests);
  render(root, h('div', { class: 'act' }, main));

  const labels = () => labelsFrom(S.map, S.status);

  // ------------------------------------------------------------ data

  async function load() {
    const [activity, pt, map] = await Promise.all([
      get('/activity').catch(() => null), get('/playtests').catch(() => null), get('/devices-map').catch(() => null),
    ]);
    if (!map && !S.status) S.status = await get('/status').catch(() => null);
    if (ticks % SETTINGS_EVERY === 0) S.settings = await get('/settings').catch(() => S.settings);
    ticks += 1;
    S.error = activity ? '' : 'Could not read Activity.';
    const json = JSON.stringify([activity, pt, map, S.settings]);
    // Times on screen ("3 min") move even when the data does not.
    if (json === lastJson && ticks % 5 !== 1) return;
    lastJson = json;
    if (activity) S.entries = activity.entries ?? [];
    if (pt) S.playtests = pt;
    if (map) S.map = map;
    if (alive) draw();
  }

  // ------------------------------------------------------------ drawing

  function draw() {
    drawTools();
    drawFeed();
    drawPlaytests();
  }

  function drawTools() {
    const c = feedCounts(S.entries);
    const chip = (id, label, extra) => h('button', { class: `act-chip${S.filter === id ? ' on' : ''}`, 'aria-pressed': String(S.filter === id), onclick: () => { S.filter = id; S.rows = PAGE_ROWS; drawTools(); drawFeed(); } }, extra, label);
    render(chips,
      chip('changes', 'Changes'),
      chip('all', 'Everything'),
      chip('failed', ['Failed', c.failed ? h('span', { class: 'act-n' }, String(c.failed)) : null], c.failed ? h('span', { class: 'dot bad' }) : null),
      chip('decisions', ['Gateway decisions', c.decisions ? h('span', { class: 'act-n' }, String(c.decisions)) : null], shield('act-shield')));
    const ms = [...labels().machines];
    const want = S.machine;
    render(machineSel, h('option', { value: '' }, 'All machines'), ms.map(([id, label]) => h('option', { value: id, selected: id === want || null }, label)));
    machineSel.value = want;
  }

  function drawFeed() {
    const all = feedRows(S.entries, { filter: S.filter, machine: S.machine, search: S.search }, labels());
    const rows = all.slice(0, S.rows);
    const c = feedCounts(S.entries);
    const head = h('div', { class: 'act-row act-head' }, h('span', null, 'Who'), h('span', null, 'Where'), h('span', null, 'Intent or decision'), h('span', { class: 'act-ago' }, 'Ago'));
    const L = labels();
    const body = rows.length ? rows.map((r) => {
      const more = hasMore(r);
      const on = more && S.sel?.type === 'row' && S.sel.key === r.key;
      const row = h(more ? 'button' : 'div', { class: `act-row${more ? ' more' : ''}${on ? ' on' : ''}${r.failed ? ' failed' : ''}`, 'aria-expanded': more ? String(on) : null, onclick: more ? () => { S.sel = on ? null : { type: 'row', key: r.key }; drawFeed(); } : null },
        whoCell(r),
        h('span', { class: 'act-where' }, r.where.length ? r.where.map((w, i) => [i ? h('span', { class: 'act-sep' }, '›') : null, w]) : h('span', { class: 'muted' }, '—')),
        h('span', { class: 'act-text' },
          h('span', { class: `act-text-t${r.mono ? ' mono' : ''}${r.kind === 'decision' ? ' ink' : ''}` }, r.text),
          r.failed ? h('span', { class: 'act-fail' }, h('span', { class: 'dot bad' }), 'Failed') : null,
          r.chip ? h('span', { class: `act-rchip${r.chip.fixed ? ' fixed' : ''}` }, r.chip.text, r.chip.value ? h('b', null, ` · ${r.chip.value}`) : null) : null),
        h('span', { class: 'act-ago' }, ago(r.at)));
      return on ? [row, h('div', { class: `act-open${r.failed ? ' failed' : ''}` }, rowDetail(r, L))] : row;
    }) : h('div', { class: 'empty act-empty' }, S.error || (S.entries.length ? 'Nothing matches.' : 'Nothing has happened yet.'));
    const foot = h('div', { class: 'act-foot' },
      all.length > rows.length ? h('button', { class: 'act-more', onclick: () => { S.rows += PAGE_ROWS; drawFeed(); } }, '▾ Show older') : h('span'),
      S.filter === 'changes' && c.reads ? h('span', { class: 'muted' }, `${c.reads} read-only ${c.reads === 1 ? 'call' : 'calls'} hidden`) : null);
    render(feed, head, body, foot);
  }

  function drawPlaytests() {
    const pt = S.playtests;
    const now = Date.now();
    const L = labels();
    const copies = pt?.copies ?? [];
    const queue = pt?.queue ?? {};
    const machineIds = new Set(copies.map((c) => c.machine));
    for (const m of S.map?.machines ?? []) if ((m.roles ?? []).includes('playtests')) machineIds.add(m.id);
    for (const id of Object.keys(queue)) if ((queue[id]?.waiting ?? []).length) machineIds.add(id.split(':')[0]);
    render(playtests,
      h('div', { class: 'act-pt-head', id: 'playtests' }, h('h2', null, 'Playtests'), h('span', { class: 'act-pt-range' }, 'Last 30 min')),
      machineIds.size ? [...machineIds].map((id) => machineCard(id, copies.filter((c) => c.machine === id), queue, now, L, pt?.idleCloseMinutes ?? 0))
        : h('div', { class: 'card act-none' }, 'No machine takes playtests yet.'));
    if ((rest[0] === 'playtests' || rest[0] === 'run') && !scrolled) { scrolled = true; playtests.scrollIntoView({ block: 'start' }); }
  }
  let scrolled = false;

  function machineCard(id, copies, queue, now, L, idleClose) {
    const m = (S.map?.machines ?? []).find((x) => x.id === id);
    const max = Number(ruleValue('testCopies.maxPerMachine', id)) || copies.length;
    const warm = ruleValue('playtests.warmupSeconds', id);
    const waiting = Object.entries(queue).filter(([sid]) => sid.split(':')[0] === id).flatMap(([sid, q]) => (q?.waiting ?? []).map((w) => ({ ...w, studio: sid })));
    const start = now - WINDOW_PAST; const end = now + WINDOW_AHEAD;
    const pct = (t) => `${(100 * (t - start)) / (end - start)}%`;
    const width = (a, b) => `${(100 * (b - a)) / (end - start)}%`;
    const open = copies.filter((c) => c.state === 'open').length;
    return h('div', { class: 'card act-mc' },
      h('div', { class: 'act-mc-head' },
        icon(m?.remote ? 'laptop' : 'monitor', 'act-mc-ic'),
        h('span', { class: 'act-mc-name' }, L.machines.get(id) ?? id),
        m ? h('span', { class: 'tag' }, reachTag(m.reach)) : null,
        h('span', { class: 'act-mc-r' },
          h('span', { class: 'act-slots', 'aria-hidden': 'true' }, Array.from({ length: Math.max(max, copies.length) }, (_, i) => h('i', { class: i < copies.length ? 'on' : null }))),
          h('span', null, h('b', null, `${copies.length} / ${max}`), ' test copies'),
          waiting.length ? [h('span', { class: 'act-dotsep' }, '·'), h('span', null, h('b', null, String(waiting.length)), ' waiting')] : null)),
      h('div', { class: 'act-tl' },
        h('div', { class: 'act-lane act-axis' }, h('span'),
          h('span', { class: 'act-track' },
            [[WINDOW_PAST, '30 min ago'], [20 * MIN, '20'], [10 * MIN, '10']].map(([back, label]) => h('span', { class: 'act-tick', style: { left: pct(now - Number(back)) } }, label)),
            h('span', { class: 'act-tick now', style: { left: pct(now) } }, 'now'))),
        copies.length ? copies.map((c) => {
          const lane = laneOf(c, S.playtests?.timeline ?? [], queue, now, idleClose);
          const place = L.studios.get(c.target) || placeName(c);
          const word = { edit: 'Edit', play: 'Play', idle: 'idle' }[lane.mode];
          const by = openerOf(c, S.playtests?.timeline ?? []);
          const mins = Math.max(0, Math.round((now - lane.since) / MIN));
          return h('div', { class: 'act-lane' },
            h('span', { class: 'act-lane-l' }, h('span', { class: 'act-lane-n', title: c.purpose || '' }, icon('flask', `act-flask${c.state !== 'starting' && lane.mode !== 'idle' ? ' on' : ''}`), c.purpose || 'Unnamed copy'),
              h('span', { class: 'act-lane-s' }, [place, by, c.state === 'starting' ? 'starting' : `${word} ${mins}m`].filter(Boolean).join(' · '))),
            h('span', { class: 'act-track' },
              lane.segs.map((s) => h('span', { class: `act-seg ${s.kind}`, style: { left: pct(s.from), width: width(s.from, s.to) }, 'data-tip': `${{ edit: 'Edit', play: 'Play', idle: 'Idle' }[s.kind]} · ${Math.max(1, Math.round((s.to - s.from) / MIN))} min` },
                (s.to - s.from) > 3 * MIN ? { edit: 'Edit', play: 'Play', idle: 'Idle' }[s.kind] : '')),
              lane.closesAt && lane.closesAt > now ? h('span', { class: 'act-seg ghost', style: { left: pct(now), width: width(now, Math.min(lane.closesAt, end)) } }, `closes in ${Math.max(1, Math.round((lane.closesAt - now) / MIN))} min`) : null,
              h('span', { class: 'act-now', style: { left: pct(now) } })));
        }) : h('div', { class: 'act-lane' }, h('span', { class: 'act-lane-l muted' }, 'No test copies open'), h('span', { class: 'act-track' }, h('span', { class: 'act-now', style: { left: pct(now) } }))),
        h('div', { class: 'act-lane act-wait' },
          h('span', { class: 'act-lane-l' }, h('span', { class: 'act-lane-n' }, 'Waiting')),
          h('span', { class: 'act-track' },
            waiting.length ? h('span', { class: 'act-wait-t', style: { right: `${100 - parseFloat(pct(now))}%` } },
              waiting.map((w) => `${w.label || 'An agent'} · ${ago(w.since)}`).join('   ')) : h('span', { class: 'act-wait-none' }, open ? 'Nobody' : ''),
            waiting.length ? h('span', { class: 'act-wait-hatch', style: { left: `calc(${pct(now)} - 14px)` } }) : null,
            h('span', { class: 'act-now', style: { left: pct(now) } })))),
      h('div', { class: 'act-mc-foot' },
        h('span', { class: 'act-legend' }, h('i', { class: 'edit' }), 'Edit', h('i', { class: 'play' }), 'Play', h('i', { class: 'idle' }), 'Idle'),
        h('span', { class: 'act-mc-facts' },
          h('span', null, `${max} at once`),
          warm !== undefined && warm !== null ? h('span', null, `Warm-up ${warm} s`) : null,
          idleClose ? h('span', null, `Idle close ${idleClose} min`) : null)));
  }

  // ------------------------------------------------------------ an opened row

  const section = (title, ...kids) => h('section', { class: 'act-sec' }, h('div', { class: 'act-sec-t' }, title), kids);
  const facts = (pairs) => h('dl', { class: 'act-facts' }, pairs.filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [h('dt', null, k), h('dd', null, v)]));

  /** Only what the row does not already say: the setting and why, what the agent was told, the call's tool and result. */
  function rowDetail(row, L) {
    const e = row.entry;
    // A long line wraps in the opened row itself (CSS), so its text is never repeated here.
    const full = null;
    const told = e.agentText && String(e.agentText).trim() !== String(e.summary ?? '').trim() ? e.agentText : '';
    if (row.kind === 'decision') {
      const def = e.rule ? (S.settings?.rules ?? []).find((r) => r.id === e.rule) : null;
      const scope = { machine: `Set for ${L.machines.get(e.machine) ?? e.machine ?? 'this machine'}`, default: 'Default', preset: 'Default', user: 'Set by you · every machine', place: 'Set for this place' }[e.valueFrom] ?? '';
      const href = e.rule ? settingHref(e.rule, e.machine) : null;
      return [full,
        h('div', { class: 'act-open-grid' },
          e.rule ? section('Because of',
            h('div', { class: 'act-because' },
              h('div', { class: 'act-because-t' }, shield('act-shield'), h('span', null, e.ruleTitle || e.rule), formatValue(e.value, e.rule) ? h('span', { class: 'act-val' }, formatValue(e.value, e.rule)) : null),
              scope ? h('div', { class: 'act-because-s' }, scope) : null,
              def?.why ? h('p', { class: 'act-why' }, def.why) : null,
              href ? h('a', { class: 'btn small act-open-set', href }, 'Open setting') : null))
            : e.constant ? section('Because of',
              h('div', { class: 'act-because' },
                h('div', { class: 'act-because-t' }, shield('act-shield'), h('span', { class: 'mono' }, e.constant), e.value !== undefined && typeof e.value !== 'object' ? h('span', { class: 'act-val' }, String(e.value)) : null),
                h('div', { class: 'act-because-s' }, 'Fixed: the same on every install, not a setting'))) : null,
          told ? section('The agent was told', h('div', { class: 'act-told mono' }, told)) : null)];
    }
    if (row.kind === 'call') {
      return [full, facts([
        ['Tool', h('span', { class: 'mono' }, e.tool)],
        ['Took', typeof e.ms === 'number' ? took(e.ms / 1000) || `${e.ms} ms` : null],
        ['Result', e.isError ? h('span', { class: 'act-bad' }, h('span', { class: 'dot bad' }), 'Failed') : 'OK'],
        ['Studio', e.studio ? h('span', { class: 'mono' }, e.studio) : null],
      ])];
    }
    return full;
  }

  // ------------------------------------------------------------ helpers that need state

  function ruleValue(id, machine) {
    const r = (S.settings?.rules ?? []).find((x) => x.id === id);
    if (!r) return undefined;
    return r.machines?.[machine]?.value ?? r.global?.value ?? r.default;
  }

  function settingHref(rule, machine) {
    for (const [page, def] of Object.entries(settingsPages)) {
      if ((def?.sections ?? []).some((sec) => (sec.rows ?? []).includes(rule))) return `#/settings/${page}`;
    }
    if (machine) return `#/settings/machine/${encodeURIComponent(machine)}`;
    return '#/settings';
  }

  // ------------------------------------------------------------ start

  settingsPages = await import('./settings.js').then((m) => m.PAGES ?? {}, () => ({}));
  await load();
  if (rest[0] === 'decision' && !S.sel) {
    const d = feedRows(S.entries, { filter: 'decisions' }, labels())[0];
    if (d) { S.sel = { type: 'row', key: d.key }; draw(); }
  }
  let first = true; // poll() runs at once; the first load already ran
  const stop = poll(async () => { if (first) { first = false; return; } await load(); }, POLL_MS);
  return () => { alive = false; stop(); };
}

// ------------------------------------------------------------------ small helpers

/** The shield that marks a gateway decision. @param {string} cls */
function shield(cls) {
  return svg('svg', { viewBox: '0 0 16 16', class: cls, 'aria-hidden': 'true' }, svg('path', { d: 'M8 1.5 13.5 3.5v4.2c0 3.1-2.3 5.6-5.5 6.8-3.2-1.2-5.5-3.7-5.5-6.8V3.5z', fill: 'currentColor' }));
}
const capital = (s) => (s ? String(s)[0].toUpperCase() + String(s).slice(1) : '');
const humanKey = (k) => capital(String(k).replace(/[-_]/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase());
const placeName = (c) => (c.project ? String(c.project) : c.placeId ? `Place ${c.placeId}` : '');
