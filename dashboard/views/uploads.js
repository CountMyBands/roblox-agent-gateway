// Uploads: the approval queue (Waiting) and what was decided (History).
// Mock-ups: %TEMP%/rag-rebuild/gemini/r16/uploads-grid.html, uploads-partial.html,
// history-grid.html. Data: GET /api/uploads (API.md), images through blobUrl().
//
// One request is one decision on the server: approve {declineImages} or
// decline. Per-image choices made here are staged in this window until every
// image left has one, then sent as that one decision. A staged or
// screened-out image leaves the grid, so a request half decided shows only
// what still waits ("partial").
import { h, render, icon, ago, poll, svg } from '../ui.js';
import { get, post, blobUrl, isHub } from '../api.js';

const POLL_MS = 3000;
const FILE_PREFIX = '/api'; // batch[].url is '/api/uploads/...'; blobUrl() adds /api itself

// ------------------------------------------------------------------ the model (pure, tested)

/** The file index a card row stands for. @param {*} row */
export const fileOf = (row) => row.fileIndex ?? row.index ?? -1;

/**
 * The screening's verdict on one file: 'violation' | 'caution' | 'clear', or
 * null while there is none (not screened, still running, failed).
 * @param {*} request @param {number} i
 */
export function verdictOf(request, i) {
  const review = request?.review;
  if (review?.state !== 'done') return null;
  const own = Array.isArray(review.images) ? review.images.find((e) => e.index === i) : null;
  if (own) return own.verdict;
  // No per-image verdicts: a clear request is clear everywhere; otherwise each image carries the request's worry.
  return review.verdict === 'clear' ? 'clear' : (review.verdict ?? null);
}

/** What the screening said about one file, for the detail panel. @param {*} request @param {number} i */
export function noteOf(request, i) {
  const review = request?.review;
  if (!review) return '';
  if (review.state === 'running') return 'The screening is still looking at this one.';
  if (review.state !== 'done') return 'The screening could not look at this one, so it is yours to judge.';
  const own = Array.isArray(review.images) ? review.images.find((e) => e.index === i) : null;
  if (own?.reason) return own.reason;
  if (verdictOf(request, i) === 'clear') return '';
  return review.summary || '';
}

/** Every image row on a card, with its verdict. @param {*} request */
export function rowsOf(request) {
  const rows = Array.isArray(request?.batch) ? request.batch.filter(Boolean) : [];
  return rows.map((row, pos) => {
    const i = fileOf(row);
    return {
      i, pos, name: row.name || row.fileName || `File ${pos + 1}`, fileName: row.fileName || row.name || '',
      kind: row.kind || 'file', mimeType: row.mimeType || '', dimensions: row.dimensions || '', bytes: row.bytesLabel || '',
      url: row.url || null, verdict: i >= 0 ? verdictOf(request, i) : null,
    };
  });
}

const isFlagged = (v) => v === 'violation' || v === 'caution';

/** Where a verdict sorts: flagged (red) first, then caution (amber), then the rest (the user, 2026-12-04). @param {string|null} v */
export const flagRank = (v) => (v === 'violation' ? 0 : v === 'caution' ? 1 : 2);

/**
 * The rows still waiting on a person: not left out by the screening, not
 * staged here; flagged first, then caution, then the rest, each in request order.
 * @param {*} request @param {Map<number, 'approve'|'decline'>} [staged]
 */
export function waitingRows(request, staged = new Map()) {
  const out = new Set((request?.screenedOut ?? []).map((e) => e.index));
  const early = earlyOf(request);
  return rowsOf(request).filter((r) => !out.has(r.i) && !early.has(r.i) && !staged.has(r.i)).sort((a, b) => flagRank(a.verdict) - flagRank(b.verdict) || a.pos - b.pos);
}

/**
 * The files that already went up on their own while the rest waits (partial
 * upload: the screening called them clear), by file index: each the upload's
 * entry ({ok, id} or {ok: false, error}). They never wait for a person.
 * @param {*} request @returns {Map<number, *>}
 */
export function earlyOf(request) {
  return new Map(Object.entries(request?.partial?.byIndex ?? {}).map(([i, entry]) => [Number(i), entry]));
}

/**
 * The screening's concerns about one file, as v2's detail listed them: severity,
 * the standard it falls under (area), the image's label and the reason. When the
 * screening gave no concern of its own for the file, one line from its verdict and reason.
 * @param {*} request @param {number} i @returns {{severity: string, area: string, image: string, detail: string}[]}
 */
export function concernsOf(request, i) {
  const review = request?.review;
  if (review?.state !== 'done') return [];
  const own = (Array.isArray(review.concerns) ? review.concerns : []).filter((c) => c && c.index === i);
  if (own.length) return own.map((c) => ({ severity: String(c.severity || ''), area: String(c.area || ''), image: String(c.image || ''), detail: String(c.detail || '') }));
  const v = verdictOf(request, i);
  if (!isFlagged(v)) return [];
  const label = (Array.isArray(review.images) ? review.images.find((e) => e.index === i) : null)?.label ?? '';
  return [{ severity: v === 'violation' ? 'violation' : 'caution', area: '', image: String(label), detail: noteOf(request, i) }];
}

/** Counts for the list, the header and the filter chips. @param {*} request @param {Map<number, string>} [staged] */
export function countsOf(request, staged = new Map()) {
  const all = rowsOf(request);
  const waiting = waitingRows(request, staged);
  const flagged = waiting.filter((r) => isFlagged(r.verdict)).length;
  const leftOut = (request?.screenedOut ?? []).length;
  const early = earlyOf(request);
  // What went up on its own is off the card: total and decided count only what a person sees.
  const total = all.length - early.size;
  return {
    total, waiting: waiting.length, flagged, clear: waiting.length - flagged,
    leftOut, staged: staged.size, decided: total - waiting.length,
    uploaded: [...early.values()].filter((e) => e?.ok).length,
    screening: request?.review?.state === 'running',
  };
}

/**
 * What to send once nothing waits: null while rows still wait; otherwise
 * decline (nothing approved) or approve with the declined file indexes.
 * @param {*} request @param {Map<number, 'approve'|'decline'>} staged
 * @returns {null | {kind: 'decline'} | {kind: 'approve', declineImages: number[]}}
 */
export function decisionOf(request, staged) {
  if (waitingRows(request, staged).length) return null;
  const approved = [...staged.values()].filter((d) => d === 'approve').length;
  if (!approved) return { kind: 'decline' };
  return { kind: 'approve', declineImages: [...staged].filter(([, d]) => d === 'decline').map(([i]) => i).sort((a, b) => a - b) };
}

/** "Upload 50 images" in "Hollow Game". @param {*} request */
export const gameOf = (request) => request?.project?.name || request?.project?.game?.name || '';

/** Who decided, for a person. @param {*} request @param {*} [out] the item's screenedOut entry */
export function deciderOf(request, out) {
  const person = (who) => (!who || who === 'hub' ? 'You' : `From ${who}`);
  if (out) return out.by === 'user' ? person(request.approvedBy) : 'Screening (flagged)';
  if (request.state === 'expired') return 'Nobody: it timed out';
  if (request.state === 'cancelled') return 'The agent withdrew it';
  if (request.decidedBy === 'screening') return request.state === 'denied' ? 'Screening (flagged)' : 'Screening (clear)';
  if (request.decidedBy === 'no-images') return 'Automatic (nothing to screen)';
  return person(request.state === 'denied' ? request.declinedBy : request.approvedBy);
}

/**
 * The decided requests as one item per file, newest first.
 * @param {*[]} history
 * @returns {{key: string, id: *, i: number, name: string, kind: string, game: string, url: string|null, decision: string, bad: boolean, by: string, at: string|null, assetId: string|null}[]}
 */
export function historyItems(history) {
  const items = [];
  for (const request of history ?? []) {
    const outs = new Map((request.screenedOut ?? []).map((e) => [e.index, e]));
    const early = earlyOf(request);
    for (const row of rowsOf(request)) {
      const out = outs.get(row.i);
      const first = early.get(row.i);
      const res = first ?? resultOf(request, row);
      let decision;
      // Went up on its own before the rest was decided: uploaded, whatever happened to the rest.
      if (first) decision = first.ok ? 'Approved' : 'Failed';
      else if (out) decision = 'Declined';
      else if (request.state === 'completed') decision = res && res.ok === false ? 'Failed' : 'Approved';
      else if (request.state === 'failed') decision = 'Failed';
      else if (request.state === 'denied') decision = 'Declined';
      else if (request.state === 'expired') decision = 'Expired';
      else if (request.state === 'cancelled') decision = 'Cancelled';
      else decision = 'Uploading';
      items.push({
        key: `${request.id}:${row.i}`, id: request.id, i: row.i, name: row.fileName || row.name, kind: row.kind, game: gameOf(request), url: row.url,
        decision, bad: decision === 'Declined' || decision === 'Failed', by: first ? 'Screening (clear)' : deciderOf(request, out),
        at: request.decidedAt || request.finishedAt || request.createdAt || null,
        assetId: res?.ok && res.id ? String(res.id) : null,
      });
    }
  }
  return items;
}

/** A finished request's result entry for one row: by its file index, else by position. @param {*} request @param {*} row */
function resultOf(request, row) {
  const results = Array.isArray(request?.result?.items) ? request.result.items : [];
  return results.find((e) => e?.index === row.i) ?? (results.some((e) => e?.index !== undefined) ? undefined : results[row.pos]);
}

/**
 * Everything that went up to Roblox, newest first: the files uploaded early on
 * requests still waiting, and the uploaded files of decided ones.
 * @param {{pending?: *[], history?: *[]}|null} list
 * @returns {{key: string, id: *, i: number, name: string, kind: string, game: string, url: string|null, assetId: string, at: string|null, by: string}[]}
 */
export function uploadedItems(list) {
  const items = [];
  for (const request of [...(list?.pending ?? []), ...(list?.history ?? [])]) {
    const early = earlyOf(request);
    for (const row of rowsOf(request)) {
      const first = early.get(row.i);
      const res = first ?? (request.state === 'completed' || request.state === 'failed' ? resultOf(request, row) : undefined);
      if (!res?.ok || !res.id) continue;
      items.push({
        key: `${request.id}:${row.i}`, id: request.id, i: row.i, name: row.fileName || row.name, kind: row.kind, game: gameOf(request), url: row.url,
        assetId: String(res.id), at: (first ? request.partial?.at : null) || request.finishedAt || request.decidedAt || request.createdAt || null, by: request.model || '',
      });
    }
  }
  return items.sort((a, b) => (Date.parse(b.at ?? '') || 0) - (Date.parse(a.at ?? '') || 0));
}

// ------------------------------------------------------------------ the view

/** @param {*} ctx */
export async function mount(ctx) {
  const root = ctx.view();
  const rest = ctx.rest ?? [];
  const S = {
    tab: rest[0] === 'history' || rest[0] === 'uploaded' ? rest[0] : 'waiting',
    list: /** @type {*} */ (null),
    error: '',
    sel: rest[1] ? { id: rest[1], i: rest[2] !== undefined ? Number(rest[2]) : null } : null,
    histSel: (rest[0] === 'history' || rest[0] === 'uploaded') && rest[1] ? `${rest[1]}:${rest[2] ?? 0}` : null,
    filter: 'all', histFilter: 'all', search: '',
    /** @type {Map<string, Map<number, 'approve'|'decline'>>} */ staged: new Map(),
    /** @type {Map<string, string>} */ busy: new Map(),
    /** @type {Map<string, string>} */ failures: new Map(),
    viewOnly: false, where: '',
    scrollSel: rest[2] !== undefined,
  };
  /** @type {Map<string, Promise<string>>} */
  const blobs = new Map();
  /** @type {Map<string, string>} machine id → its label, for the detail panel */
  const machineLabels = new Map();
  let lastJson = '';
  let alive = true;

  ctx.setTitle('Uploads');
  const stagedOf = (id) => { const k = String(id); if (!S.staged.has(k)) S.staged.set(k, new Map()); return /** @type {Map<number, any>} */ (S.staged.get(k)); };
  const pending = () => (S.list?.pending ?? []);
  const current = () => pending().find((r) => String(r.id) === String(S.sel?.id)) ?? null;

  /** An <img> whose src arrives through blobUrl (the file needs the auth header). @param {string|null} url @param {string} kind @param {string} [cls] */
  function thumb(url, kind, cls = 'up-art') {
    if (!url || kind !== 'image') return glyph(kind, cls);
    const img = /** @type {HTMLImageElement} */ (h('img', { class: cls, alt: '', draggable: 'false' }));
    const path = url.startsWith(FILE_PREFIX) ? url.slice(FILE_PREFIX.length) : url;
    if (!blobs.has(path)) blobs.set(path, blobUrl(path));
    blobs.get(path)?.then((u) => { img.src = u; }, () => { img.replaceWith(glyph(kind, cls)); });
    return img;
  }

  // ------------------------------------------------------------ data

  async function load() {
    try {
      const list = await get('/uploads');
      S.error = '';
      if (list?.you && list.you.canApprove === false) S.viewOnly = true;
      if (list?.you?.canApprove === true && !isHub()) S.viewOnly = false;
      const json = JSON.stringify(list);
      if (json === lastJson) return;
      lastJson = json;
      S.list = list;
      // Staged choices for requests that are gone, or images no longer on them, are dropped.
      for (const k of [...S.staged.keys()]) if (!pending().some((r) => String(r.id) === k)) S.staged.delete(k);
    } catch (e) {
      S.error = e?.status === 401 ? 'This page has no valid token. Open it from the app or a paired device.' : 'Could not read the upload queue.';
      lastJson = '';
    }
    if (alive) draw();
  }

  async function whereLabel() {
    try {
      const st = await get('/status');
      const hub = (st?.machines ?? []).find((m) => m.name === st.hub);
      S.where = hub?.label || st?.hub || '';
      for (const m of st?.machines ?? []) machineLabels.set(m.name, m.label || m.name);
    } catch { /* the label is optional */ }
  }

  // ------------------------------------------------------------ decisions

  /** Sends the request's one decision once nothing on it waits. @param {*} request */
  async function maybeSend(request) {
    const staged = stagedOf(request.id);
    const decision = decisionOf(request, staged);
    if (!decision) { draw(); return; }
    await send(request, decision);
  }

  /** @param {*} request @param {{kind: 'decline'} | {kind: 'approve', declineImages: number[]}} decision */
  async function send(request, decision) {
    const k = String(request.id);
    S.busy.set(k, decision.kind === 'decline' ? 'Declining…' : 'Uploading…');
    S.failures.delete(k);
    draw();
    try {
      if (decision.kind === 'decline') await post(`/uploads/requests/${request.id}/decline`, {});
      else await post(`/uploads/requests/${request.id}/approve`, { declineImages: decision.declineImages });
      S.staged.delete(k);
      if (String(S.sel?.id) === k) S.sel = null;
    } catch (e) {
      if (e?.status === 403 && (e.body?.reason === 'devices.canApprove' || !isHub())) S.viewOnly = true;
      else S.failures.set(k, e?.message || 'The decision did not go through.');
    } finally {
      S.busy.delete(k);
      lastJson = '';
      await load();
    }
  }

  /** Stages one image and moves to the next one left. @param {*} request @param {number} i @param {'approve'|'decline'} d */
  function decideOne(request, i, d) {
    const list = visibleRows(request);
    const at = list.findIndex((r) => r.i === i);
    stagedOf(request.id).set(i, d);
    const after = visibleRows(request);
    const next = after[Math.min(Math.max(at, 0), after.length - 1)] ?? waitingRows(request, stagedOf(request.id))[0];
    S.sel = { id: request.id, i: next ? next.i : null };
    maybeSend(request);
  }

  /** Stages the images the filter shows (the user: "Approve all 6" on Flagged) the same way. @param {*} request @param {'approve'|'decline'} d @param {*[]} rows */
  function decideAll(request, d, rows) {
    const staged = stagedOf(request.id);
    const everything = rows.length === waitingRows(request, staged).length;
    const fresh = staged.size === 0 && !(request.screenedOut ?? []).length;
    if (d === 'decline' && fresh && everything) { send(request, { kind: 'decline' }); return; }
    for (const r of rows) staged.set(r.i, d);
    S.sel = { id: request.id, i: null };
    if (!visibleRows(request).length) S.filter = 'all';
    maybeSend(request);
  }

  // ------------------------------------------------------------ drawing

  function visibleRows(request) {
    const rows = waitingRows(request, stagedOf(request.id));
    if (S.filter === 'flagged') return rows.filter((r) => isFlagged(r.verdict));
    if (S.filter === 'clear') return rows.filter((r) => !isFlagged(r.verdict));
    return rows;
  }

  function drawActions() {
    const n = S.list?.needsYou ?? pending().length;
    render(ctx.actions(),
      S.tab !== 'waiting' ? h('input', {
        class: 'field up-search', type: 'search', placeholder: S.tab === 'uploaded' ? 'Search uploaded…' : 'Search history…', value: S.search, 'aria-label': 'Search',
        oninput: (e) => { S.search = e.target.value; drawBody(); },
      }) : whereBadge(),
      h('div', { class: 'seg up-tabs', role: 'tablist' },
        [['waiting', 'Waiting'], ['uploaded', 'Uploaded'], ['history', 'History']].map(([id, label]) => h('button', {
          class: S.tab === id ? 'on' : null, role: 'tab', 'aria-selected': String(S.tab === id), onclick: () => { if (S.tab !== id) S.histSel = null; S.tab = id; draw(); },
        }, label, id === 'waiting' && n ? h('span', { class: 'up-cnt' }, String(n)) : null))));
  }

  function whereBadge() {
    if (S.viewOnly) return null;
    if (!S.where || !isHub()) return null;
    return h('span', { class: 'up-where' }, icon('monitor'), 'Approving on ', h('b', null, S.where));
  }

  function draw() {
    drawActions();
    drawBody();
  }

  function drawBody() {
    const scroller = root.querySelector('.up-grid-wrap');
    const top = scroller ? scroller.scrollTop : 0;
    if (S.error && !S.list) render(root, h('div', { class: 'empty' }, S.error));
    else if (!S.list) render(root, h('div', { class: 'empty' }, ' '));
    else render(root, S.tab === 'history' ? historyView() : S.tab === 'uploaded' ? uploadedView() : waitingView());
    const again = root.querySelector('.up-grid-wrap');
    if (again) again.scrollTop = top;
    if (S.scrollSel && S.sel?.i !== null && S.sel?.i !== undefined && root.querySelector('.up-tile.sel')) { S.scrollSel = false; root.querySelector('.up-tile.sel')?.scrollIntoView({ block: 'center' }); }
  }

  function waitingView() {
    const reqs = pending();
    if (!reqs.length) {
      return h('div', { class: 'up up-none' }, h('div', { class: 'empty' }, icon('uploads', 'up-none-ic'), h('div', null, 'Nothing is waiting for you.')));
    }
    if (!current()) S.sel = { id: reqs[0].id, i: null };
    const request = /** @type {*} */ (current());
    return h('div', { class: 'up' }, rail(reqs, request), workspace(request));
  }

  function rail(reqs, sel) {
    return h('aside', { class: 'up-rail', 'aria-label': 'Waiting requests' },
      h('div', { class: 'up-rail-head' }, h('span', null, 'Waiting requests'), h('span', { class: 'mono' }, String(reqs.length))),
      h('div', { class: 'up-rail-list' }, reqs.map((r) => {
        const c = countsOf(r, stagedOf(r.id));
        const busy = S.busy.get(String(r.id));
        const partial = c.decided > 0;
        const sub = busy ? [busy]
          : c.screening ? [`${c.total} ${c.total === 1 ? 'item' : 'items'} · screening…`]
            : partial ? [h('span', { class: 'dot warn' }), `${c.decided} decided · ${c.waiting} waiting for you`]
              : c.uploaded ? [h('span', { class: 'dot warn' }), `${c.waiting} waiting · ${c.uploaded} uploaded · ${ago(r.createdAt)}`]
                : [h('span', { class: 'dot warn' }), `${c.total} ${c.total === 1 ? 'item' : 'items'}${c.flagged ? ` · ${c.flagged} flagged` : ''} · ${ago(r.createdAt)}`];
        const firsts = waitingRows(r).slice(0, 4);
        return h('button', {
          class: `up-q${String(r.id) === String(sel.id) ? ' on' : ''}`, onclick: () => { S.sel = { id: r.id, i: null }; S.filter = 'all'; draw(); },
          'aria-current': String(r.id) === String(sel.id) ? 'true' : null,
        },
        h('span', { class: 'up-q-thumb' }, firsts.map((row) => h('i', { class: row.verdict === 'violation' ? 'c' : row.verdict === 'caution' ? 'w' : null }, thumb(row.url, row.kind, 'up-q-img')))),
        h('span', { class: 'up-q-meta' },
          h('span', { class: 'up-q-t' }, [gameOf(r), r.title].filter(Boolean).join(' · ')),
          h('span', { class: 'up-q-s' }, sub)));
      })));
  }

  function workspace(request) {
    const staged = stagedOf(request.id);
    const c = countsOf(request, staged);
    const busy = S.busy.get(String(request.id));
    const failure = S.failures.get(String(request.id));
    const partial = c.decided > 0;
    const canDecide = !S.viewOnly && !busy && !request.blocked;
    const rows = visibleRows(request);
    if (S.sel && S.sel.i !== null && !waitingRows(request, staged).some((r) => r.i === S.sel?.i)) S.sel.i = null;
    const selRow = S.sel?.i !== null && S.sel?.i !== undefined ? waitingRows(request, staged).find((r) => r.i === S.sel?.i) : null;

    const head = h('div', { class: 'up-head' },
      h('div', { class: 'up-head-l' },
        h('div', { class: 'up-head-t' },
          h('h2', null, request.title || `Request ${request.id}`),
          partial ? h('span', { class: 'tag warn' }, `${c.decided} decided · ${c.waiting} waiting for you`)
            : c.uploaded ? [h('span', { class: 'tag warn' }, `${c.waiting} waiting`), h('span', { class: 'tag' }, `${c.uploaded} uploaded`)]
              : [h('span', { class: 'tag' }, `${c.total} ${c.total === 1 ? 'item' : 'items'}`), c.flagged ? h('span', { class: 'tag warn' }, `${c.flagged} flagged`) : null]),
        h('div', { class: 'up-head-sub' }, [gameOf(request), request.model, ago(request.createdAt) === 'now' ? 'just now' : `${ago(request.createdAt)} ago`, partial ? `${c.total} originally requested` : null].filter(Boolean).join(' · '))),
      S.viewOnly ? h('div', { class: 'up-viewonly', 'data-tip': 'Turn on "Can approve uploads" for this device in Settings on the hub' }, icon('eye'), 'View only on this device')
        : h('div', { class: 'up-head-acts' },
          busy ? h('span', { class: 'muted' }, busy) : null,
          // One pair that follows the filter: its count is what the grid shows (the user: "Approve all 6"); none when it shows nothing.
          rows.length ? [
            h('button', { class: 'btn', disabled: !canDecide || null, onclick: () => decideAll(request, 'decline', rows) }, `Decline all ${rows.length}`),
            h('button', { class: 'btn primary', disabled: !canDecide || null, onclick: () => decideAll(request, 'approve', rows) }, `Approve all ${rows.length}`),
          ] : null));

    const notes = [
      request.blocked ? h('div', { class: 'up-note bad' }, h('span', { class: 'dot bad' }), h('b', null, 'Blocked'), request.blockedReason || 'This request cannot be uploaded.') : null,
      failure ? h('div', { class: 'up-note bad' }, h('span', { class: 'dot bad' }), h('b', null, 'Failed'), failure) : null,
    ];

    const bar = partial
      ? h('div', { class: 'up-bar' },
        h('span', { class: 'up-pbar', 'aria-hidden': 'true' },
          h('i', { class: 'done', style: { width: `${(100 * c.decided) / Math.max(1, c.total)}%` } }),
          h('i', { class: 'wait', style: { width: `${(100 * c.waiting) / Math.max(1, c.total)}%` } })),
        h('span', { class: 'up-ptxt' }, h('b', null, `${c.decided} decided · ${c.waiting} waiting for you`),
          c.leftOut ? ` · the screening left ${c.leftOut} out` : '', ' · nothing uploads until the last one is decided'),
        staged.size && !S.viewOnly ? h('button', { class: 'btn small up-bar-r', onclick: () => { staged.clear(); S.sel = { id: request.id, i: null }; draw(); } }, 'Undo my choices') : null)
      : h('div', { class: 'up-bar' },
        h('div', { class: 'seg up-filter', role: 'group', 'aria-label': 'Show' },
          [['all', `All (${c.waiting})`], ['flagged', `Flagged (${c.flagged})`], ['clear', `Clear (${c.clear})`]].map(([id, label]) => h('button', { class: S.filter === id ? 'on' : null, onclick: () => { S.filter = id; drawBody(); } }, label))),
        h('span', { class: 'up-bar-r muted' }, S.viewOnly ? 'Click an image to inspect it' : 'Click an image to inspect or decide it on its own'));

    const grid = h('div', { class: 'up-grid-wrap' },
      rows.length ? h('div', { class: 'up-grid' }, rows.map((r) => tile(r, request, selRow?.i === r.i, () => { S.sel = { id: request.id, i: r.i }; drawBody(); })))
        : h('div', { class: 'empty' }, S.filter === 'all' ? 'Nothing left on this request.' : 'None here.'));

    return h('section', { class: 'up-ws' }, head, notes, bar, grid, selRow ? detail(request, selRow, canDecide) : null);
  }

  /** @param {*} r @param {*} request @param {boolean} on @param {() => void} pick */
  /** A flagged tile: its stroke turns amber (caution) or red (flagged) and one icon sits in the corner, no word. @param {*} r @param {*} request @param {boolean} on @param {() => void} pick */
  function tile(r, request, on, pick) {
    const flag = flagOf(r.verdict);
    return h('button', { class: `up-tile${on ? ' sel' : ''}`, onclick: pick, 'aria-pressed': String(on), 'data-i': r.i, title: flag ? `${r.fileName} · ${flag.word}` : r.fileName },
      h('span', { class: `up-tile-box${flag ? ` ${flag.cls}` : ''}` }, thumb(r.url, r.kind), flag ? h('span', { class: 'up-vic', 'aria-label': flag.word }, warnIcon()) : null),
      h('span', { class: 'up-tile-name' }, stripExt(r.fileName || r.name)));
  }

  /** The request's facts, for the detail panel: where it goes, who asked, when. @param {*} request */
  function requestFacts(request) {
    const field = (label) => (request.fields ?? []).find((f) => f.label === label)?.value ?? '';
    const machine = request.project?.machine ? machineLabels.get(request.project.machine) ?? request.project.machine : '';
    return [
      ['Game', [gameOf(request), machine].filter(Boolean).join(' · ')],
      ['Uploads to', String(field('Creator')).replace(/ · from the place$/, '')],
      ['Account', field('Uploads as') || request.account || ''],
      ['Asked by', request.model || ''],
      ['Asked', request.createdAt ? when(request.createdAt) : ''],
    ].filter(([, v]) => v);
  }

  function detail(request, r, canDecide) {
    const all = waitingRows(request, stagedOf(request.id));
    const pos = all.findIndex((x) => x.i === r.i);
    const flaggedAfter = [...all.slice(pos + 1), ...all.slice(0, pos)].find((x) => isFlagged(x.verdict));
    const prev = all[(pos - 1 + all.length) % all.length];
    const note = noteOf(request, r.i);
    const concerns = concernsOf(request, r.i);
    const flag = flagOf(r.verdict);
    const partial = countsOf(request, stagedOf(request.id)).decided > 0;
    const go = (x) => { if (x) { S.sel = { id: request.id, i: x.i }; drawBody(); scrollToTile(x.i); } };
    return h('div', { class: `up-detail${flag ? ` ${flag.cls}` : ''}`, role: 'region', 'aria-label': 'Selected image' },
      h('button', { class: `up-detail-prev${flag ? ` ${flag.cls}` : ''}`, title: 'Show it full size', onclick: () => lightbox(r) }, thumb(r.url, r.kind, 'up-big')),
      h('div', { class: 'up-detail-info' },
        h('div', { class: 'up-detail-t' }, h('h3', null, r.fileName || r.name)),
        h('div', { class: 'up-detail-meta' }, [r.dimensions.replace(' x ', ' × '), typeWord(r), r.bytes, `${partial ? 'Waiting image' : 'Image'} ${pos + 1} of ${all.length}`].filter(Boolean).join(' · ')),
        // v2's flag text (public/assets.js screeningHtml): severity, category, image label; the reason under it.
        concerns.length ? h('ul', { class: 'rv-list' }, concerns.map((c) => h('li', null,
          h('span', { class: `vd ${c.severity}` }, c.severity), c.area ? h('span', { class: 'area' }, c.area) : null, c.image ? h('span', { class: 'img' }, c.image) : null,
          c.detail ? h('div', { class: 'rv-text' }, c.detail) : null)))
          : note ? h('div', { class: 'rv-text' }, note) : null,
        h('dl', { class: 'up-facts' }, requestFacts(request).map(([k, v]) => h('div', null, h('dt', null, k), h('dd', { title: v }, v)))),
        h('div', { class: 'up-detail-nav' },
          h('button', { class: 'btn small', disabled: all.length < 2 || null, onclick: () => go(prev) }, '← Prev'),
          flaggedAfter ? h('button', { class: 'btn small', onclick: () => go(flaggedAfter) }, 'Next flagged →')
            : h('button', { class: 'btn small', disabled: all.length < 2 || null, onclick: () => go(all[(pos + 1) % all.length]) }, 'Next →'))),
      S.viewOnly ? null : h('div', { class: 'up-detail-acts' },
        h('span', { class: 'muted' }, `This image (${pos + 1} / ${all.length})`),
        h('button', { class: 'btn primary', disabled: !canDecide || null, onclick: () => decideOne(request, r.i, 'approve') }, 'Approve image'),
        h('button', { class: 'btn', disabled: !canDecide || null, onclick: () => decideOne(request, r.i, 'decline') }, 'Decline image')));
  }

  /** The image full size over the page; a click or Escape closes it. @param {{url: string|null, kind: string, fileName?: string, name: string, dimensions?: string}} r */
  function lightbox(r) {
    const close = () => { box.remove(); document.removeEventListener('keydown', onKey, true); };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); close(); } };
    const box = h('div', { class: 'up-lightbox', role: 'dialog', 'aria-label': r.fileName || r.name, onclick: close },
      thumb(r.url, r.kind, 'up-lb-img'),
      h('div', { class: 'up-lb-cap' }, [r.fileName || r.name, (r.dimensions ?? '').replace(' x ', ' × ')].filter(Boolean).join(' · ')));
    document.addEventListener('keydown', onKey, true);
    document.body.append(box);
  }

  function scrollToTile(i) {
    root.querySelector(`.up-tile[data-i="${i}"]`)?.scrollIntoView({ block: 'nearest' });
  }

  function historyView() {
    const all = historyItems(S.list?.history ?? []);
    const q = S.search.trim().toLowerCase();
    const shown = all.filter((x) => (S.histFilter === 'all' || (S.histFilter === 'approved' ? x.decision === 'Approved' : x.decision === 'Declined'))
      && (!q || `${x.name} ${x.game}`.toLowerCase().includes(q)));
    const sel = shown.find((x) => x.key === S.histSel) ?? null;
    return h('div', { class: 'up up-hist' },
      h('section', { class: 'up-ws' },
        h('div', { class: 'up-bar' },
          h('div', { class: 'seg up-filter', role: 'group', 'aria-label': 'Show' },
            [['all', 'All'], ['approved', 'Approved'], ['declined', 'Declined']].map(([id, label]) => h('button', { class: S.histFilter === id ? 'on' : null, onclick: () => { S.histFilter = id; drawBody(); } }, label))),
          h('span', { class: 'up-bar-r muted' }, `${all.length} past ${all.length === 1 ? 'item' : 'items'}`)),
        h('div', { class: 'up-grid-wrap' },
          shown.length ? h('div', { class: 'up-grid big' }, shown.map((x) => {
            const tag = x.bad ? h('span', { class: 'up-vtag bad' }, x.decision) : null;
            return h('button', { class: `up-tile${sel?.key === x.key ? ' sel' : ''}`, 'aria-pressed': String(sel?.key === x.key), title: x.name, onclick: () => { S.histSel = x.key; drawBody(); } },
              h('span', { class: `up-tile-box${tag ? ' has-tag' : ''}` }, thumb(x.url, x.kind), tag),
              h('span', { class: 'up-tile-name' }, stripExt(x.name)));
          })) : h('div', { class: 'empty' }, all.length ? 'Nothing matches.' : 'Nothing decided yet.')),
        sel ? histDetail(sel) : null));
  }

  function histDetail(x) {
    const cell = (label, value, cls) => h('div', { class: 'up-hd-cell' }, h('div', { class: 'up-hd-l' }, label), h('div', { class: `up-hd-v ${cls ?? ''}` }, value));
    return h('div', { class: 'up-detail up-hd', role: 'region', 'aria-label': 'Selected item' },
      h('div', { class: 'up-detail-prev small' }, thumb(x.url, x.kind, 'up-big')),
      h('div', { class: 'up-hd-cell wide' }, h('div', { class: 'up-hd-l' }, 'Item'), h('div', { class: 'up-hd-v' }, x.name), h('div', { class: 'up-hd-s' }, [kindWord(x.kind), x.game].filter(Boolean).join(' · '))),
      cell('Decision', x.bad ? h('span', { class: 'up-bad' }, h('span', { class: 'dot bad' }), x.decision) : x.decision),
      cell('Decided by', x.by),
      cell('When', x.at ? when(x.at) : '—'),
      cell('Asset ID', x.assetId ? `rbxassetid://${x.assetId}` : '—', 'mono'),
      x.assetId ? h('button', { class: 'btn small', onclick: (e) => { navigator.clipboard?.writeText(`rbxassetid://${x.assetId}`); e.target.textContent = 'Copied'; } }, 'Copy ID') : null);
  }

  /** Uploaded: what went up to Roblox, as tiles; one opens its asset id, when and who asked. */
  function uploadedView() {
    const all = uploadedItems(S.list);
    const q = S.search.trim().toLowerCase();
    const shown = all.filter((x) => !q || `${x.name} ${x.game} ${x.assetId}`.toLowerCase().includes(q));
    const sel = shown.find((x) => x.key === S.histSel) ?? null;
    return h('div', { class: 'up up-hist' },
      h('section', { class: 'up-ws' },
        h('div', { class: 'up-bar' }, h('span', { class: 'muted up-bar-l' }, `${all.length} uploaded`)),
        h('div', { class: 'up-grid-wrap' },
          shown.length ? h('div', { class: 'up-grid big' }, shown.map((x) => h('button', {
            class: `up-tile${sel?.key === x.key ? ' sel' : ''}`, 'aria-pressed': String(sel?.key === x.key), title: `${x.name} · rbxassetid://${x.assetId}`, onclick: () => { S.histSel = x.key; drawBody(); },
          },
          h('span', { class: 'up-tile-box' }, thumb(x.url, x.kind)),
          h('span', { class: 'up-tile-name' }, stripExt(x.name)),
          h('span', { class: 'up-tile-sub' }, [x.at ? ago(x.at) : '', x.by].filter(Boolean).join(' · ')))))
            : h('div', { class: 'empty' }, all.length ? 'Nothing matches.' : 'Nothing uploaded yet.')),
        sel ? uploadedDetail(sel) : null));
  }

  function uploadedDetail(x) {
    const cell = (label, value, cls) => h('div', { class: 'up-hd-cell' }, h('div', { class: 'up-hd-l' }, label), h('div', { class: `up-hd-v ${cls ?? ''}` }, value));
    return h('div', { class: 'up-detail up-hd', role: 'region', 'aria-label': 'Selected upload' },
      h('div', { class: 'up-detail-prev small' }, thumb(x.url, x.kind, 'up-big')),
      h('div', { class: 'up-hd-cell wide' }, h('div', { class: 'up-hd-l' }, 'Item'), h('div', { class: 'up-hd-v' }, x.name), h('div', { class: 'up-hd-s' }, [kindWord(x.kind), x.game].filter(Boolean).join(' · '))),
      cell('Asset ID', `rbxassetid://${x.assetId}`, 'mono'),
      cell('Uploaded', x.at ? when(x.at) : '—'),
      cell('Asked by', x.by || '—'),
      h('button', { class: 'btn small', onclick: (e) => { navigator.clipboard?.writeText(`rbxassetid://${x.assetId}`); e.target.textContent = 'Copied'; } }, 'Copy ID'));
  }

  // ------------------------------------------------------------ start

  await whereLabel();
  await load();
  const stop = poll(load, POLL_MS);
  return () => {
    alive = false;
    stop();
    for (const p of blobs.values()) p.then((u) => URL.revokeObjectURL(u), () => {});
  };
}

// ------------------------------------------------------------------ small helpers

/** How a flagged image looks: amber (caution) or red (flagged) stroke and v2's warning triangle. @param {string|null} v */
export const flagOf = (v) => (v === 'violation' ? { cls: 'flag-bad', word: 'Flagged' } : v === 'caution' ? { cls: 'flag-warn', word: 'Caution' } : null);
/** The old (v2) gateway's warning triangle, as its banners drew it. @param {string} [cls] */
const warnIcon = (cls = '') => svg('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, class: cls, 'aria-hidden': 'true' },
  svg('path', { d: 'M12 9v4m0 4h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z' }));
const stripExt = (name) => String(name).replace(/\.[a-z0-9]{2,5}$/i, '');
const kindWord = (kind) => ({ image: 'Image', audio: 'Audio', video: 'Video' }[kind] ?? 'File');
/** "PNG" from image/png. @param {*} r */
const typeWord = (r) => (r.mimeType ? r.mimeType.split('/')[1]?.toUpperCase().replace('JPEG', 'JPG') ?? '' : '');

/** "Today, 11:02" / "3 Dec, 11:02". @param {string} t */
function when(t) {
  const d = new Date(t);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return `Today, ${time}`;
  const y = new Date(today); y.setDate(today.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `Yesterday, ${time}`;
  return `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${time}`;
}

/** A line glyph standing in for a file that is not an image (or would not load). @param {string} kind @param {string} cls */
function glyph(kind, cls) {
  const d = {
    audio: 'M2 8h1M4.5 6v4M7 3.5v9M9.5 5.5v5M12 7v2M14 8h0',
    video: 'M2.5 4h8v8h-8zM10.5 7l3-2v6l-3-2',
    image: 'M2.5 2.5h11v11h-11zM2.5 11l3.5-3.5 3 3 2-2 2.5 2.5M10.5 5.5h0',
  }[kind] ?? 'M8 1.8l5.5 3.1v6.2L8 14.2l-5.5-3.1V4.9zM2.5 4.9 8 8l5.5-3.1M8 8v6.2';
  return svg('svg', { viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', class: `${cls} up-glyph`, 'aria-hidden': 'true' }, svg('path', { d }));
}
