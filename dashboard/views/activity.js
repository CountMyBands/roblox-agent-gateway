// Activity: what agents did and what the gateway decided (each decision names
// its setting or fixed constant), with Playtests underneath: per machine a
// timeline of its open test copies over the last 30 minutes and the playtest
// queue. Click a row that has more to say: it opens in place, under the row
// (the user, 2026-12-04: no side panel; no Test runs list, it repeated the lanes).
// Mock-ups: %TEMP%/rag-rebuild/gemini/r12/activity.html, activity-playtests.html.
// Problems (the filter) is a list of its own, quiet, with no count: what agents reported about the gateway itself, and
// the serious failures the app notified of (app.notify.failure).
// Data: GET /api/activity, /api/playtests, /api/devices-map, /api/settings, /api/problems (only while it is open).
import { h, render, icon, ago, showToast, localTime, localizeTimes, poll, svg, machineName, machineIconName, metaRows, listSig, segmented, setRoute } from '../ui.js';
// standalone view (no cross-view import from devices.js so a broken view never breaks Activity)
import { get, getShared, peekShared, can, del } from '../api.js';
import { studioName, copyTitle, copyGame } from '../names.js';

const POLL_MS = 3000;
const PAGE_ROWS = 10;
const MIN = 60 * 1000;
const WINDOW_PAST = 30 * MIN; // the timeline's last 30 minutes
const WINDOW_AHEAD = 8 * MIN; // room after "now" for "closes in N min"
const IDLE_GAP = 3 * MIN; // no call for this long reads as Idle (opening and warm-up never do)
const SEG_WORD_MIN = 2 * MIN; // a lane stretch shorter than this has no word (it would show cut to one letter)

// ------------------------------------------------------------------ the model (pure, tested)


/** Machine labels and each Studio's place name, from the Devices map (or /api/status). @param {*} map @param {*} [status] */
/**
 * A gateway decision's line as the user reads it: without the launch key it starts with ("<machine>|file:<path>: ",
 * "<machine>|place:<id>: "; the Where column names the machine) and with a machine's name where it says '<id>'.
 * @param {string} text @param {Map<string, string>} [machines] id → name
 */
export function plainSummary(text, machines = new Map()) {
  return String(text ?? '')
    .replace(/^[\w.-]+\|(?:file|place):.*?:\s+(?=\S)/, '')
    .replace(/'([\w.-]+)'/g, (m, id) => (machines.has(id) ? String(machines.get(id)) : m));
}

export function labelsFrom(map, status) {
  const machines = new Map();
  for (const m of status?.machines ?? []) machines.set(m.name, machineName(m.label, m.name));
  for (const m of map?.machines ?? []) machines.set(m.id, machineName(m.label, m.id));
  // Every window and copy by the one namer Devices uses (names.js); '' when all anyone knows is an id.
  const studios = new Map();
  const known = (/** @type {string} */ n) => (n === 'Unidentified Studio' ? '' : n);
  for (const s of map?.studios ?? []) studios.set(s.id, known(studioName({ target_studio_id: s.id }, s, map)));
  for (const c of map?.testCopies ?? []) if (c?.target && !studios.has(c.target)) studios.set(c.target, studioName({ target_studio_id: c.target, kind: 'testCopy' }, null, map));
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
    if (/Hours$/.test(id)) return `${value} h`;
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
const isAppError = (e) => e.kind === 'event' && e.type === 'app-error';

/**
 * Who made a tool call: the agent's name, and for an agent on a paired device
 * that device too ("Claude Code · Studio-iMac"); a hub call is the name alone.
 * @param {*} e @param {{machines: Map<string, string>}} labels
 */
export function whoCalled(e, labels) {
  const name = e.agent || e.client || 'Unnamed client';
  return e.via ? `${name} · ${labels.machines.get(e.via) ?? e.via}` : name;
}
const CHANGE_EVENTS = new Set(['setting', 'upload-approved', 'upload-declined', 'upload-images-declined', 'device', 'run-playtest', 'studio-action']);

/** Counts for the filter chips. @param {*[]} entries */
export function feedCounts(entries) {
  let failed = 0; let decisions = 0; let reads = 0;
  for (const e of entries) {
    if ((isCall(e) && e.isError) || isAppError(e)) failed += 1;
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
    if (filter === 'failed' && !((call && e.isError) || isAppError(e) || (e.kind === 'event' && e.failed))) continue;
    if (filter === 'decisions' && e.kind !== 'decision') continue;
    if (machine && e.machine !== machine) continue;
    const machineLabel = e.machine ? labels.machines.get(e.machine) ?? e.machine : '';
    const place = e.studio ? labels.studios.get(e.studio) ?? '' : '';
    const row = {
      key: `${n}:${e.at}`, n, kind: e.kind === 'decision' ? 'decision' : call ? 'call' : 'event',
      // by: 'you': a click in the dashboard (a window's Save / Restart / Stop). Who names where it came from, never
      // whether a person or an agent did it (the user 2026-12-07).
      who: e.kind === 'decision' ? 'Gateway' : call ? whoCalled(e, labels) : e.by === 'you' ? 'Dashboard' : isAppError(e) ? 'App' : 'Gateway',
      where: [machineLabel, place].filter(Boolean),
      text: e.kind === 'decision' ? e.summary : call ? (e.intent || e.tool) : e.message,
      mono: call && !e.intent,
      chip: e.kind === 'decision' ? reasonChip(e) : null,
      failed: Boolean(call && e.isError) || Boolean(e.kind === 'event' && e.failed) || isAppError(e),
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
 * calls (a failed start or stop changed nothing) and playtest events, the queue's holder, and its idle clock.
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
    if (isCall(e) && e.tool === 'start_stop_play' && !e.isError) { raw.push({ kind: mode, from, to: t }); mode = mode === 'play' ? 'edit' : 'play'; from = t; }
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

/** A test run's counts (run_playtest); skipped and known-red cases are beside the passes, never in passed or total. @param {*} run */
export function runSummary(run) {
  let passed = 0; let failed = 0; let skipped = 0; let knownRed = 0; let units = 0; let suites = 0;
  const failures = [];
  for (const g of run?.games ?? []) {
    for (const part of [g.units, g.suites]) if (part) { passed += part.passed ?? 0; failed += part.failed ?? 0; skipped += part.skipped ?? 0; knownRed += part.known_red ?? 0; }
    units += (g.units?.passed ?? 0) + (g.units?.failed ?? 0);
    suites += (g.suites?.passed ?? 0) + (g.suites?.failed ?? 0);
    for (const f of g.failures ?? []) failures.push(parseFailure(f));
    if (g.error) failures.push({ name: g.project, why: g.error });
  }
  const games = (run?.games ?? []).map((g) => g.project);
  const name = run?.project && run.project !== 'all' ? run.project : games.length === 1 ? games[0] : games.length ? `${games.length} games` : (run?.project ?? 'Test run');
  const kind = run?.report ? 'release check' : suites ? 'units + play' : 'units';
  return { name, kind, passed, failed, skipped, knownRed, total: passed + failed, units, suites, failures, state: run?.state ?? 'running', copies: (run?.copies ?? []).length, seconds: run?.seconds ?? null };
}

/** "FAIL Hud > shows timer [Client] (0.5s): expected 3" → {name: 'Hud > shows timer', why: 'expected 3'}. @param {string} line */
export function parseFailure(line) {
  const m = /^(?:FAIL\s+)?(.+?)(?:\s*\[[^\]]*\])?(?:\s*\([\d.]+s\))?:\s*(.*)$/.exec(String(line));
  return m ? { name: m[1], why: m[2] } : { name: String(line), why: '' };
}

/**
 * Activity's Problems, newest first: one row per problem, however often it was reported.
 * @param {*} problems GET /api/problems @param {{machine?: string, search?: string}} o
 * @param {{machines: Map<string, string>, studios: Map<string, string>}} labels
 */
export function problemRows(problems, { machine = '', search = '' } = {}, labels = { machines: new Map(), studios: new Map() }) {
  const q = search.trim().toLowerCase();
  const failures = (problems?.failures ?? []).map((/** @type {*} */ f) => ({
    key: f.id, id: f.id, who: 'Gateway', text: f.text, at: f.at, times: 1, machine: f.machine, machineLabel: labels.machines.get(f.machine) ?? f.machine ?? '',
    studio: null, place: '', facts: f.text.includes(f.detail) ? '' : f.detail, since: null,
  }));
  const reports = (problems?.reports ?? []).map((/** @type {*} */ r) => ({
    key: r.id, id: r.id, who: whoCalled(r, labels), text: r.text, at: r.lastAt, times: r.count,
    machine: r.machine, machineLabel: r.machine ? labels.machines.get(r.machine) ?? r.machine : '', studio: labels.studios.has(r.studio) ? r.studio : null, place: r.studio ? labels.studios.get(r.studio) ?? '' : '',
    facts: [r.tool ? `Tool: ${r.tool}` : null, `Gateway ${r.gateway}`, r.app && r.app !== r.gateway ? `app ${r.app}` : null].filter(Boolean).join(' · '),
    since: r.count > 1 && ago(r.at) !== 'now' ? r.at : null,
  }));
  return [...failures, ...reports].sort((a, b) => b.at.localeCompare(a.at)).filter((/** @type {*} */ r) => (!machine || r.machine === machine) && (!q || `${r.who} ${r.machineLabel} ${r.place} ${r.text} ${r.facts}`.toLowerCase().includes(q)));
}

/** "6 min 40 s". @param {number|null} s */
export function took(s) {
  if (s === null || s === undefined) return '';
  const total = Math.round(s);
  if (total < 60) return `${total} s`;
  const m = Math.floor(total / 60); const rest = total % 60;
  return rest ? `${m} min ${rest} s` : `${m} min`;
}

// ------------------------------------------------------------------ the view

/** The feed's filters; 'problems' shows its own list in the feed's place. */
const FILTERS = ['agents', 'needs', 'all', 'system', 'problems'];

const SYSTEM_TYPES = new Set(['device', 'pairing', 'connect', 'disconnect', 'app-error', 'app-busy']);
// A dashboard tab without a valid token (an old tab after a restart) is refused on every poll
// (NETWORK_GUARD_DASHBOARD_TOKEN): that goes under System, quietly, never Needs you (QA 2026-12-06).
export const isSystemNoise = (e) => (e.kind === 'event' && (SYSTEM_TYPES.has(e.type) || /dashboard token|pairing code|app connected|app disconnected|is down/i.test(String(e.message ?? ''))))
  || (e.kind === 'decision' && /pair code|reconnect|NETWORK_GUARD_DASHBOARD_TOKEN/i.test(String(e.constant ?? e.summary ?? '')));
/** A decision worth a row among the actions: something was refused, failed or waits. */
const isNotable = (e) => isAppError(e)
  || (e.kind === 'decision' && !isSystemNoise(e) && /signed out|unreachable|refused|blocked|failed|sync down|gave up|waiting|declined|invalid/i.test(String(e.summary ?? '')));
/** What the gateway fixes only with the user: sign in there, turn Studio's MCP server on, look at the held key, reconnect the sync. */
export const USER_FIXES = new Set([
  'signIn.SIGN_IN_REFUSE_LAUNCHES', 'signIn.SIGN_IN_STUDIO_MCP_OFF', 'signIn.SIGN_IN_STUDIO_MCP_TURN_ON_BY_HAND', 'accounts.KEYS_HOLD_MODERATED',
  'rojo.ROJO_SYNC_DOWN_ALERT_MS', 'rojo.ROJO_SYNC_REATTACH_REFUSED', 'testCopies.TEST_COPIES_NOT_CONNECTING_AFTER',
]);
/**
 * Needs you: only what the user can act on. A setting refused something (Open setting is on its row), a screening
 * setting holds an upload, or one of USER_FIXES. An agent's own mistake, a failed call or an app error is not:
 * those are under Everything. A refusal naming a machine nobody has (detail.known false) is the caller's mistake too.
 */
export const isNeedsYou = (e) => e.kind === 'decision' && (USER_FIXES.has(e.constant)
  || (Boolean(e.rule) && e.detail?.known !== false && (e.action === 'refuse' || (e.action === 'hold' && String(e.rule).startsWith('screening.')))));

/** @param {*} ctx */
export async function mount(ctx) {
  ctx.setTitle('Activity');
  render(ctx.actions());
  const root = ctx.view();

  const S = {
    entries: [],
    playtests: null,
    map: null,
    settings: null,
    filter: FILTERS.includes(ctx.query?.get('filter')) ? ctx.query.get('filter') : 'agents',
    /** @type {*} */ problems: null,
    machine: ctx.query?.get('machine') || '',
    studio: ctx.query?.get('studio') || '',
    studioLabel: ctx.query?.get('label') || '',
    agent: ctx.query?.get('agent') || '',
    search: '',
    rows: PAGE_ROWS,
    selKey: null,
    error: '',
  };
  let alive = true;
  let lastSig = '';

  const searchEl = h('input', { class: 'act-search', type: 'search', placeholder: 'Filter…', oninput: (e) => { S.search = e.target.value; drawFeed(); } });
  const machineEl = h('select', { class: 'field act-machine', 'aria-label': 'Machine', onchange: (e) => { S.machine = e.target.value; drawFeed(); } });
  const chipsEl = h('div', { class: 'act-chips' });
  const activeFiltersEl = h('div', { class: 'act-active-filters' });
  const feedEl = h('div', { class: 'card act-feed' });
  const playtestsEl = h('div');

  render(root, h('div', { class: 'act' },
    h('div', { class: 'act-main' },
      h('div', { class: 'act-tools' }, chipsEl, h('div', { class: 'act-tools-r' }, machineEl, h('label', { class: 'act-search-wrap' }, icon('search'), searchEl))),
      activeFiltersEl, feedEl, playtestsEl)));

  let memoLabelsMap = undefined;
  /** @type {ReturnType<typeof labelsFrom>} */
  let memoLabels = { machines: new Map(), studios: new Map() };
  function labels() {
    if (S.map === memoLabelsMap) return memoLabels;
    memoLabelsMap = S.map;
    memoLabels = labelsFrom(S.map);
    return memoLabels;
  }

  let memoRowsKey = '';
  let memoRowsEntries = null;
  let memoRowsMap = undefined;
  /** @type {*[]} */
  let memoRowsVal = [];

  let memoNeedsEntries = null;
  let memoNeedsCount = 0;
  function needsCount() {
    if (S.entries === memoNeedsEntries) return memoNeedsCount;
    memoNeedsEntries = S.entries;
    let n = 0;
    for (let i = 0; i < S.entries.length; i++) if (isNeedsYou(S.entries[i])) n++;
    memoNeedsCount = n;
    return n;
  }

  /** The hub's machine id, for the empty Playtests line's button (only where this dashboard may change it). */
  const hubId = () => (can('devices.canChangeSettings') ? (S.map?.machines ?? []).find((/** @type {*} */ m) => m.hub || m.roles?.includes('hub'))?.id ?? null : null);

  /** What the page draws from, to redraw only on a change: the lanes and "Closes in N min" also move with the minute. */
  const loadSig = () => JSON.stringify([
    S.problems, listSig(S.entries), S.playtests?.copies?.map((/** @type {*} */ c) => [c.target, c.machine, c.state, c.closesAt]),
    S.map?.machines?.map((/** @type {*} */ m) => [m.id, m.label, m.roles]), S.map?.studios?.map((/** @type {*} */ s) => [s.id, s.inUse, s.heldBy?.state]),
    S.error, Math.floor(Date.now() / MIN),
  ]);

  async function load() {
    const [act, pt, map, settings, problems] = await Promise.all([
      getShared('/activity').catch(() => null),
      get('/playtests?only=copies').catch(() => null),
      getShared('/devices-map').catch(() => null),
      S.settings ? Promise.resolve(S.settings) : get('/settings').catch(() => null),
      S.filter === 'problems' ? get('/problems').catch(() => null) : null,
    ]);
    S.error = act ? '' : 'Could not read Activity.';
    ctx.read?.(Boolean(act && pt && map));
    if (act) S.entries = act.entries ?? [];
    if (pt) S.playtests = pt;
    if (map) S.map = map;
    if (settings) S.settings = settings;
    if (problems) S.problems = problems;
    const sig = loadSig();
    if (alive && sig !== lastSig) { lastSig = sig; draw(); }
  }

  /** Opens the page Settings itself puts a setting on (loaded only here, so a broken Settings never breaks Activity). @param {string} ruleId @param {string|null} machine */
  async function openSetting(ruleId, machine) {
    let hash = '#/settings';
    try { hash = (await import('./settings.js')).settingRoute(ruleId, { rules: S.settings?.rules, machine }); } catch { /* Settings opens, and says itself that it can't load */ }
    if (alive) ctx.jumpTo(hash, { fromLabel: 'Activity', fromHash: location.hash });
  }

  function rows() {
    const key = `${S.filter}|${S.machine}|${S.studio}|${S.agent}|${S.search}`;
    if (S.entries === memoRowsEntries && S.map === memoRowsMap && key === memoRowsKey) return memoRowsVal;
    memoRowsEntries = S.entries;
    memoRowsMap = S.map;
    memoRowsKey = key;
    const L = labels();
    const q = S.search.trim().toLowerCase();
    const agentLower = S.agent ? S.agent.toLowerCase() : '';
    const out = [];
    for (let i = S.entries.length - 1; i >= 0; i -= 1) {
      const e = S.entries[i];
      const call = isCall(e);
      const sys = isSystemNoise(e);
      const needs = isNeedsYou(e);
      if (S.filter === 'agents') {
        if (sys) continue;
        // A report about the gateway is read under Problems, once however often it was said.
        if (call && (e.readOnly || e.tool === 'list_roblox_studios' || e.tool === 'report_gateway_problem')) continue;
        if (!call && e.by !== 'you' && !needs && !isNotable(e)) continue;
      } else if (S.filter === 'needs') {
        if (!needs) continue;
      } else if (S.filter === 'system') {
        if (!sys) continue;
      }
      if (S.machine && e.machine !== S.machine) continue;
      if (S.studio && e.studio !== S.studio) continue;
      const who = e.by === 'you' ? 'Dashboard' : call ? whoCalled(e, L) : isAppError(e) ? 'App' : 'Gateway';
      if (agentLower && (call ? e.agent || e.client || who : who).toLowerCase() !== agentLower) continue;
      const machineLabel = e.machine ? (L.machines.get(e.machine) ?? e.machine) : '';
      const place = e.studio ? (L.studios.get(e.studio) ?? '') : '';
      const text = localizeTimes(e.kind === 'decision' ? plainSummary(e.summary, L.machines) : call ? (e.intent || e.tool) : e.message, e.at);
      const chip = e.kind === 'decision' && e.rule ? (e.ruleTitle || e.rule) : null;
      if (q && !`${who} ${machineLabel} ${place} ${text} ${chip ?? ''}`.toLowerCase().includes(q)) continue;
      out.push({ key: `${i}:${e.at}`, who, machine: e.machine, machineLabel, studio: e.studio, place, text, chip, failed: Boolean(call && e.isError) || Boolean(e.kind === 'event' && e.failed) || isAppError(e), at: e.at, entry: e });
    }
    memoRowsVal = out;
    return out;
  }

  function draw() { drawTools(); drawActiveFilters(); drawFeed(); drawPlaytests(); }

  function drawTools() {
    const needsN = needsCount();
    // The same filter control as every page (ui.js segmented), not pills of its own.
    const pick = (/** @type {string} */ id) => {
      S.filter = id; S.rows = PAGE_ROWS;
      const p = new URLSearchParams(location.hash.split('?')[1] || '');
      if (id === 'agents') p.delete('filter'); else p.set('filter', id);
      const qs = p.toString();
      setRoute(qs ? `#/activity?${qs}` : '#/activity');
      drawTools(); drawFeed();
      if (id === 'problems') void load();
    };
    render(chipsEl, segmented([
      { id: 'agents', label: 'Actions' }, { id: 'needs', label: 'Needs you', count: needsN, tone: 'warn' }, { id: 'all', label: 'Everything' }, { id: 'system', label: 'Gateway' }, { id: 'problems', label: 'Problems' },
    ], S.filter, pick, { label: 'Feed filter' }));
    const L = labels();
    render(machineEl, h('option', { value: '' }, 'All machines'), [...L.machines].map(([id, label]) => h('option', { value: id, selected: id === S.machine || null }, label)));
    machineEl.value = S.machine;
  }

  function drawActiveFilters() {
    const L = labels();
    const list = [];
    if (S.studio) {
      const lbl = S.studioLabel || L.studios.get(S.studio) || 'Window';
      list.push(h('button', { class: 'act-fchip', onclick: () => { S.studio = ''; S.studioLabel = ''; drawActiveFilters(); drawFeed(); } }, `${lbl} ×`));
    }
    if (S.agent) list.push(h('button', { class: 'act-fchip', onclick: () => { S.agent = ''; drawActiveFilters(); drawFeed(); } }, `${S.agent} ×`));
    render(activeFiltersEl, list);
  }

  /** Where a row happened, as a link: the window or copy, else the machine. @param {*} r @param {Set<string>} copyIds */
  function whereLink(r, copyIds) {
    const to = r.studio ? `#/devices/${copyIds.has(r.studio) ? 'copy' : 'window'}/${encodeURIComponent(r.studio)}` : r.machine ? `#/devices/machine/${encodeURIComponent(r.machine)}` : null;
    if (!to) return h('span', { class: 'muted' }, '—');
    return h('button', {
      class: 'tcard-link', style: { fontSize: '12.5px' },
      onclick: (/** @type {*} */ e) => { e.stopPropagation(); ctx.jumpTo(to, { fromLabel: 'Activity', fromHash: location.hash }); },
    }, [r.machineLabel, r.place].filter(Boolean).join(' › '));
  }

  /** The Problems list: what went wrong, how often, and Clear for whoever may. */
  function drawProblems() {
    const all = problemRows(S.problems, S, labels());
    const shown = all.slice(0, S.rows);
    const copyIds = new Set((S.map?.testCopies ?? []).map((/** @type {*} */ c) => c.target));
    const head = h('div', { class: 'act-row act-head' }, h('span', null, 'Who'), h('span', null, 'Where'), h('span', null, 'What went wrong'), h('span', { class: 'act-ago' }, 'Time'));
    const body = shown.map((r) => {
      const on = S.selKey === r.key;
      const row = h('div', {
        class: `act-row act-problem more${on ? ' on' : ''}`, role: 'button', tabindex: 0, 'aria-expanded': String(on),
        onclick: () => { S.selKey = on ? null : r.key; drawFeed(); },
      },
      h('span', { class: 'act-who' }, h('span', { class: 'act-text-t' }, r.who)),
      h('span', { class: 'act-where' }, whereLink(r, copyIds)),
      h('span', { class: 'act-text' }, h('span', { class: 'act-text-t' }, r.text), r.times > 1 ? h('span', { class: 'act-rchip' }, `${r.times} times`) : null),
      h('span', { class: 'act-ago' }, ago(r.at)));
      if (!on) return row;
      return [row, h('div', { class: 'act-open' },
        r.facts ? h('div', { class: 'act-facts' }, [localizeTimes(r.facts, r.at), r.since ? `first reported ${ago(r.since)} ago` : null].filter(Boolean).join(' · ')) : null,
        can('devices.canManageMachines') ? h('div', null, h('button', { class: 'btn small', onclick: () => void clearProblem(r.id) }, 'Clear')) : null)];
    });
    const empty = S.error || !S.problems ? S.error || 'Loading…' : (S.search || S.machine) && (S.problems.reports?.length || S.problems.failures?.length) ? 'No matching problems.' : 'No problems.';
    render(feedEl, head, shown.length ? body : h('div', { class: 'empty' }, empty),
      all.length > shown.length ? h('div', { class: 'act-foot' }, h('button', { class: 'btn small ghost', onclick: () => { S.rows += PAGE_ROWS; drawFeed(); } }, 'Show older')) : null);
  }

  /** @param {string} id */
  async function clearProblem(id) {
    try { S.problems = await del(`/problems/${encodeURIComponent(id)}`); S.selKey = null; } catch (e) { showToast(/** @type {Error} */ (e).message); }
    if (alive) drawFeed();
  }

  function drawFeed() {
    if (S.filter === 'problems') { drawProblems(); return; }
    const all = rows();
    const shown = all.slice(0, S.rows);
    const copyIds = new Set((S.map?.testCopies ?? []).map((c) => c.target));
    const head = h('div', { class: 'act-row act-head' }, h('span', null, 'Who'), h('span', null, 'Where'), h('span', null, 'What'), h('span', { class: 'act-ago' }, 'Time'));
    const body = shown.length ? shown.map((r) => {
      const on = S.selKey === r.key;
      const whereEl = whereLink(r, copyIds);

      const e = r.entry;
      // Opens only when it has more to say: a failure, a long line, or the setting behind a decision (no Technical
      // fold: the user 2026-12-15, "remove technical stuff"; tool, client, session and timing stay in history.jsonl).
      const more = Boolean(r.failed || (r.text && (isAppError(e) || r.text.length > 52)) || e.rule);
      const row = h('div', more ? {
        class: `act-row more${on ? ' on' : ''}${r.failed ? ' failed' : ''}`, role: 'button', tabindex: 0,
        onclick: () => { S.selKey = on ? null : r.key; drawFeed(); },
      } : { class: `act-row${r.failed ? ' failed' : ''}` },
      h('span', { class: 'act-who' }, r.failed ? h('span', { class: 'dot bad' }) : null, h('span', { class: 'act-text-t' }, r.who)),
      h('span', { class: 'act-where' }, whereEl),
      h('span', { class: 'act-text' }, h('span', { class: 'act-text-t' }, r.text), r.chip ? h('span', { class: 'act-rchip' }, r.chip) : null),
      h('span', { class: 'act-ago' }, localTime(r.at)));

      if (!on || !more) return row;
      const def = e.rule ? (S.settings?.rules ?? []).find((x) => x.id === e.rule) : null;
      return [row, h('div', { class: 'act-open' },
        r.failed ? h('div', { style: { fontSize: '12.5px', color: 'var(--critical)', fontWeight: 500 } }, isAppError(e) ? 'App error — full trace saved in desktop.log.' : `Failed${e.error ? `: ${localizeTimes(e.error, e.at)}` : ' — call returned an error.'}`) : null,
        r.text && (isAppError(e) || r.text.length > 52) ? h('div', { style: { fontSize: '12.5px', color: 'var(--ink-2)', lineHeight: '1.45', maxWidth: '680px' } }, r.text) : null,
        e.rule ? h('div', { class: 'act-because' },
          h('div', { style: { fontWeight: 600, color: 'var(--ink)' } }, e.ruleTitle || e.rule),
          def?.why ? h('div', { style: { fontSize: '12.5px', color: 'var(--desc)' } }, def.why) : null,
          h('div', null, h('button', {
            class: 'btn small',
            onclick: () => void openSetting(e.rule, e.machine ?? null),
          }, 'Open setting ›'))) : null)];
    }) : h('div', { class: 'empty' }, S.error || 'No matching activity.');

    const foot = h('div', { class: 'act-foot' },
      all.length > shown.length ? h('button', { class: 'btn small ghost', onclick: () => { S.rows += PAGE_ROWS; drawFeed(); } }, 'Show older') : h('span'));
    render(feedEl, head, body, foot);
  }

  function drawPlaytests() {
    const pt = S.playtests;
    if (!pt) { render(playtestsEl); return; }
    const L = labels();
    const copies = pt?.copies ?? [];
    const studiosById = new Map((S.map?.studios ?? []).map((s) => [s.id, s]));
    const machineIds = new Set(copies.map((c) => c.machine));
    for (const m of S.map?.machines ?? []) if ((m.roles ?? []).includes('playtests')) machineIds.add(m.id);
    // Who holds each window's playtest turn (the map's heldBy), as laneOf reads the queue: a copy in Play shows Play.
    const queue = Object.fromEntries((S.map?.studios ?? []).filter((s) => s.heldBy).map((s) => [s.id, { holder: s.heldBy }]));

    render(playtestsEl,
      h('div', { class: 'act-pt-head' }, h('h2', null, 'Playtests'),
        h('span', { class: 'act-legend' }, [['play', 'Play'], ['edit', 'Working'], ['idle', 'Idle']].map(([kind, word]) => h('span', null, h('i', { class: `act-seg ${kind}` }), word)))),
      machineIds.size ? [...machineIds].map((id) => {
        const m = (S.map?.machines ?? []).find((x) => x.id === id);
        const mine = copies.filter((c) => c.machine === id);
        const now = Date.now(); const start = now - WINDOW_PAST;
        const pct = (t) => `${Math.max(0, Math.min(100, (100 * (t - start)) / WINDOW_PAST))}%`;
        return h('div', { class: 'card act-mc' },
          h('div', { class: 'act-mc-head' },
            icon(machineIconName(m)),
            // The lanes below are the copies: no link tag, no count (the user 2026-12-06).
            h('span', { class: 'act-mc-name' }, L.machines.get(id) ?? id)),
          h('div', { class: 'act-tl' },
            h('div', { class: 'act-lane act-axis' }, h('span'),
              h('span', { class: 'act-track' },
                h('span', { class: 'act-tick', style: { left: '0%' } }, '30 min ago'),
                h('span', { class: 'act-tick', style: { left: '33%' } }, '20m'),
                h('span', { class: 'act-tick', style: { left: '66%' } }, '10m'),
                h('span', { class: 'act-tick now', style: { left: '100%' } }, 'now'))),
            mine.length ? mine.map((c) => {
              const s = studiosById.get(c.target);
              // Single source of truth with Devices: inUse = active!
              const active = Boolean(s?.inUse);
              const game = copyGame(c, S.map, s);
              const stateText = active ? '' : c.closesAt ? `Closes in ${Math.max(1, Math.ceil((Date.parse(c.closesAt) - now) / MIN))} min` : '';
              // Its Edit / Play / Idle stretches (laneOf, from its calls and playtest events in Activity), not one bar.
              const lane = laneOf(c, S.entries, queue, now, pt?.idleCloseMinutes ?? 0);
              const last = lane.segs.length - 1;
              const segs = lane.segs.map((sg, i) => {
                const word = sg.to - sg.from < SEG_WORD_MIN ? '' : sg.kind === 'play' ? 'Play' : i === last && sg.kind === 'edit' && active ? 'Active' : '';
                return h('span', { class: `act-seg ${sg.kind}`, style: { left: pct(sg.from), width: `${(100 * (sg.to - sg.from)) / WINDOW_PAST}%` } }, word);
              });
              return h('div', {
                class: `act-lane${c.target ? ' click' : ''}`, role: c.target ? 'button' : null, tabindex: c.target ? 0 : null,
                onclick: c.target ? () => ctx.jumpTo(`#/devices/copy/${encodeURIComponent(c.target)}`, { fromLabel: 'Activity', fromHash: location.hash }) : null,
              },
              h('span', { class: 'act-lane-l' },
                h('span', { class: 'act-lane-n' }, icon('flask', `act-flask${active ? ' on' : ''}`), copyTitle(c, S.map, s)),
                // Its facts with their icons, as every panel's (ui.js metaRows; the user 2026-12-08).
                metaRows([game ? { kind: 'game', text: game, label: 'Game' } : null, stateText ? { kind: 'closes', text: stateText } : null])),
              h('span', { class: 'act-track' }, ...segs, h('span', { class: 'act-now', style: { left: '100%' } })));
            }) : h('div', { class: 'act-lane' }, h('span', { class: 'act-lane-l muted' }, 'No test copies open'), h('span', { class: 'act-track' }))));
      }) : h('div', { class: 'card empty sm act-pt-none' }, 'No machine takes playtests yet.',
        hubId() ? h('button', { class: 'btn small', onclick: () => void openSetting('machines.mode', hubId()) }, 'Set a playtest mode') : null));
  }

  const onSubroute = (/** @type {*} */ e) => {
    const r = e.detail;
    if (r?.tab !== 'activity') return;
    const q = r.query;
    S.filter = FILTERS.includes(q?.get('filter')) ? q.get('filter') : 'agents';
    S.machine = q?.get('machine') || '';
    S.studio = q?.get('studio') || '';
    S.studioLabel = q?.get('label') || '';
    S.agent = q?.get('agent') || '';
    S.rows = PAGE_ROWS;
    S.selKey = null;
    draw();
    if (S.filter === 'problems') void load();
  };
  window.addEventListener('rag:subroute', onSubroute);

  const cachedAct = peekShared('/activity');
  const cachedMap = peekShared('/devices-map');
  if (cachedAct) {
    S.entries = cachedAct.entries ?? [];
    if (cachedMap) S.map = cachedMap;
    lastSig = loadSig();
    draw();
  }
  const stop = poll(load, POLL_MS, { active: () => root.isConnected });
  return () => { alive = false; stop(); window.removeEventListener('rag:subroute', onSubroute); };
}
