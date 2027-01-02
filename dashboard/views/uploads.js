// Uploads: the approval queue (Waiting) and what was decided (History).
// Mock-ups: %TEMP%/rag-rebuild/gemini/r16/uploads-grid.html, uploads-partial.html,
// history-grid.html. Data: GET /api/uploads (API.md), images through blobUrl().
//
// One request is one decision on the server: approve {declineImages} or
// decline. Per-image choices made here are staged in this window until every
// image left has one, then sent as that one decision. A staged or
// screened-out image leaves the grid, so a request half decided shows only
// what still waits ("partial").
import { h, render, icon, ago, poll, svg, copyText, humanError, notifyShell, showToast, machineName, metaRows, segmented, problemIcon, agoText, closeButton, localDateTime } from '../ui.js';
import { get, getShared, peekShared, post, blobUrl, isHub, can } from '../api.js';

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

/**
 * A failed screening's cause in a few plain words, from its raw error (the engines' own messages): "subscription
 * unpaid", "usage limit reached", both, or "it could not run". The raw error stays under Details.
 * @param {*} error
 */
export function screeningCause(error) {
  const t = String(error ?? '');
  const out = [
    /subscription|billing|payment|past due/i.test(t) ? 'subscription unpaid' : null,
    /usage limit|more credits|out of credits|quota|rate limit/i.test(t) ? 'usage limit reached' : null,
    /not installed|ENOENT|command not found/i.test(t) ? 'not installed' : null,
    /No screening prompt|Could not read (?:the default )?screening prompt|Screening prompt (?:file|path)|No screening instructions/i.test(t) ? 'prompt unreadable' : null,
    /timed? ?out/i.test(t) ? 'timed out' : null,
  ].filter(Boolean);
  return out.length ? out.join(', ') : 'it could not run';
}

/**
 * Whether anybody screened a request (the user 2026-12-14: "it didnt scan", while the page read Flagged (0) Clear (14)):
 * screened, still screening, or not screened (failed, or never asked) with the line that says so.
 * @param {*} request @returns {{screened: boolean, line: string|null}}
 */
export function screeningOf(request) {
  const review = request?.review;
  if (review?.state === 'done') return { screened: true, line: null };
  if (review?.state === 'running') return { screened: false, line: 'Screening…' };
  if (review?.state === 'error') return { screened: false, line: `Not screened: ${screeningCause(review.error)}` };
  return { screened: false, line: 'Not screened' };
}

/** Whether "Screen again" shows: a waiting request whose screening failed or never ran, with nothing of it uploading. @param {*} request */
export function canRescreen(request) {
  const state = request?.review?.state;
  return request?.state === 'pending' && state !== 'running' && state !== 'done' && !request.partRunning;
}

/** What the screening said about one file, for the detail panel. @param {*} request @param {number} i */
export function noteOf(request, i) {
  const review = request?.review;
  if (!review) return '';
  if (review.state === 'running') return 'The screening is still looking at this one.';
  if (review.state !== 'done') return 'The screening could not look at this one, so it is yours to judge.';
  const own = Array.isArray(review.images) ? review.images.find((e) => e.index === i) : null;
  if (own?.reason) return own.reason;
  const ownFlag = Array.isArray(request?.ownerReview?.flagged) ? request.ownerReview.flagged.find((e) => e.index === i) : null;
  if (ownFlag?.reason) return ownFlag.reason;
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
 * The rows no person decides any more: uploaded on their own (the screening called them clear) or left out by the
 * screening, each with its word ('Uploaded', 'Failed', 'Left out'). The waiting grid's All shows them after the rest, in
 * grey, so its count is the request's (the user 2026-12-08: "why does it say upload 3 images when theres only one").
 * @param {*} request @returns {(ReturnType<typeof rowsOf>[number] & {done: string})[]}
 */
export function doneRows(request) {
  const out = new Set((request?.screenedOut ?? []).map((e) => e.index));
  const early = earlyOf(request);
  return rowsOf(request).filter((r) => out.has(r.i) || early.has(r.i))
    .map((r) => ({ ...r, done: out.has(r.i) ? 'Left out' : early.get(r.i)?.ok ? 'Uploaded' : 'Failed' }));
}

/** A request type's word for one and for several. */
const NOUNS = /** @type {Record<string, [string, string]>} */ ({
  Images: ['image', 'images'], Audios: ['audio file', 'audio files'], Models: ['model', 'models'], Meshes: ['mesh', 'meshes'], Animations: ['animation', 'animations'],
});
/** @param {*} request @param {number} n */
export const nounOf = (request, n) => (NOUNS[request?.type] ?? ['item', 'items'])[n === 1 ? 0 : 1];

/**
 * A request's name in its head and its list row: what needs the user first ("1 image waiting") once some of it is done
 * without them (uploaded on its own, or left out); its own title ("Upload 3 images") otherwise.
 * @param {*} request @param {ReturnType<typeof countsOf>} [c]
 */
export function leadTitle(request, c = countsOf(request)) {
  if (!c.done || !c.waiting) return request?.title || `Request ${request?.id}`;
  return `${c.waiting} ${nounOf(request, c.waiting)} waiting`;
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
  const isClear = (/** @type {{verdict: *}} */ r) => r.verdict === 'clear';
  const leftOut = (request?.screenedOut ?? []).length;
  const early = earlyOf(request);
  // What went up on its own is off the card: total and decided count only what a person sees.
  const total = all.length - early.size;
  // The filter chips once some rows are done: All is every row, Flagged and Clear what the screening said of them.
  // Clear is only what the screening cleared: never an image nobody screened.
  const flaggedAll = all.filter((r) => isFlagged(r.verdict)).length;
  return {
    total, waiting: waiting.length, flagged, clear: waiting.filter(isClear).length,
    count: all.length, done: early.size + leftOut, flaggedAll, clearAll: all.filter(isClear).length,
    leftOut, staged: staged.size, decided: total - waiting.length,
    uploaded: [...early.values()].filter((e) => e?.ok).length,
    screening: request?.review?.state === 'running',
    screened: screeningOf(request).screened,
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
  if (request.state === 'cancelled') return 'Withdrawn';
  if (request.decidedBy === 'screening') return request.state === 'denied' ? 'Screening (flagged)' : 'Screening (clear)';
  if (request.decidedBy === 'no-images') return 'Automatic (nothing to screen)';
  return person(request.state === 'denied' ? request.declinedBy : request.approvedBy);
}

/**
 * History (the user, 2026-12-05: Uploaded folded in): one item per decided file,
 * newest first. The decided requests' files, plus the files of requests still
 * waiting that went up on their own (clear, uploaded early).
 * @param {*[]} history @param {*[]} [pending]
 * Each says plainly what happened (the user): decision is the outcome word,
 * how the short why under it: "On its own" or "You approved" for an upload,
 * the reason for a decline, cancel or failure.
 * @returns {{key: string, id: *, i: number, name: string, kind: string, game: string, url: string|null, decision: string, how: string, bad: boolean, by: string, asked: string, at: string|null, assetId: string|null, reviewable: boolean}[]}
 */
export function historyItems(history, pending = []) {
  const items = [];
  const push = (request, row, decision, by, at, res, out) => items.push({
    key: `${request.id}:${row.i}`, id: request.id, i: row.i, name: row.fileName || row.name, kind: row.kind, game: gameOf(request), url: row.url,
    decision, how: howOf(request, decision, by, res, out), bad: decision === 'Declined' || decision === 'Failed', by, asked: request.model || '', at,
    // Only what went up was uploaded as anyone (QA 2026-12-06: a Cancelled item said "Uploaded as Someone").
    // The record's own note comes first: the key may have been swapped between the request and its upload.
    uploadedAs: decision === 'Uploaded' || decision === 'Uploading' ? (request.uploadedAs?.name || request.uploadedAs?.keyLabel || request.signer?.label || request.account || '') : '',
    grant: grantLine(request.grant),
    assetId: res?.ok && res.id ? String(res.id) : null,
    // The screening declined the whole request: the hub may reopen it to decide itself (UPLOADS_OWNER_REVIEW).
    reviewable: Boolean(request.ownerReviewable),
  });
  for (const request of pending ?? []) {
    const early = earlyOf(request);
    for (const row of rowsOf(request)) {
      const first = early.get(row.i);
      if (first) push(request, row, first.ok ? 'Uploaded' : 'Failed', 'Screening (clear)', stampOf(request.partial?.at, request.createdAt), first);
    }
  }
  for (const request of history ?? []) {
    const outs = new Map((request.screenedOut ?? []).map((e) => [e.index, e]));
    const early = earlyOf(request);
    // The record's own time: when it was decided, else when it finished, else
    // when it was asked; never the time the data was loaded. An expired request
    // was never decided, and its finishedAt may be the moment it was carried
    // over (a v2 import marks unfinished ones expired then), so it reads the
    // time it was asked.
    const at = stampOf(request.decidedAt, request.state === 'expired' ? null : request.finishedAt, request.createdAt);
    for (const row of rowsOf(request)) {
      const out = outs.get(row.i);
      const first = early.get(row.i);
      const res = first ?? resultOf(request, row);
      let decision;
      // Went up on its own before the rest was decided: uploaded, whatever happened to the rest.
      if (first) decision = first.ok ? 'Uploaded' : 'Failed';
      else if (out) decision = 'Declined';
      else if (request.state === 'completed') decision = res && res.ok === false ? 'Failed' : 'Uploaded';
      else if (request.state === 'failed') decision = 'Failed';
      else if (request.state === 'denied') decision = 'Declined';
      else if (request.state === 'expired') decision = 'Expired';
      else if (request.state === 'cancelled') decision = 'Cancelled';
      else decision = 'Uploading';
      push(request, row, decision, first ? 'Screening (clear)' : deciderOf(request, out), (first ? stampOf(request.partial?.at) : null) || at, res, out);
    }
  }
  // Newest first; the sort is stable, so one request's files keep their order.
  return items.sort((a, b) => (Date.parse(b.at ?? '') || 0) - (Date.parse(a.at ?? '') || 0));
}

/**
 * A finished upload's game grant in words; '' when none was tried (a waiting request's grant is only the plan).
 * @param {{ok?: boolean, error?: string}|null|undefined} grant
 */
export function grantLine(grant) {
  if (typeof grant?.ok !== 'boolean') return '';
  return grant.ok ? 'The game can use it' : `The game can't use it yet${grant.error ? `: ${grant.error}` : ''}`;
}

/** The first of these that is a real timestamp, else null (shown as "—", never as now). @param {...*} candidates */
function stampOf(...candidates) {
  return candidates.find((t) => typeof t === 'string' && Number.isFinite(Date.parse(t))) ?? null;
}

/**
 * The short why under an outcome: who let an upload through, or why a file
 * did not go up. @param {*} request @param {string} decision @param {string} by @param {*} res @param {*} [out]
 */
function howOf(request, decision, by, res, out) {
  const clean = (t) => String(t ?? '').replace(/^(declined|screened out|screening):\s*/i, '').trim();
  if (decision === 'Uploaded' || decision === 'Uploading') {
    if (by.startsWith('Screening') || by.startsWith('Automatic')) return 'On its own';
    return by === 'You' ? 'You approved' : `Approved ${by.toLowerCase()}`;
  }
  if (decision === 'Declined') return clean(out?.reason) || clean(request.denyReason) || (by === 'You' ? 'You declined' : by);
  if (decision === 'Cancelled') return clean(request.cancelReason) || 'Withdrawn';
  if (decision === 'Expired') return 'Nobody decided in time';
  if (decision === 'Failed') return clean(res?.error) || 'Roblox refused it';
  return '';
}

/** A finished request's result entry for one row: by its file index, else by position. @param {*} request @param {*} row */
function resultOf(request, row) {
  const results = Array.isArray(request?.result?.items) ? request.result.items : [];
  return results.find((e) => e?.index === row.i) ?? (results.some((e) => e?.index !== undefined) ? undefined : results[row.pos]);
}

// ------------------------------------------------------------------ the view

/** A link's first word → its tab. */
const ROUTE_TABS = /** @type {Record<string, 'waiting'|'all'|'uploaded'|'declined'>} */ ({ waiting: 'waiting', history: 'all', all: 'all', uploaded: 'uploaded', declined: 'declined' });

/** @param {*} ctx */
export async function mount(ctx) {
  const root = ctx.view();
  const rest = ctx.rest ?? [];
  // One tab list on the page (the user 2026-12-06: "just put these tabs in this tab list"): Waiting · All · Uploaded ·
  // Declined. Old links keep working: #/uploads/history is All.
  const routeTab = ROUTE_TABS[rest[0]] ?? null;
  const S = {
    tab: routeTab && routeTab !== 'waiting' ? 'history' : 'waiting',
    /** a tab came from the link or a click; else the first answer picks Waiting when something waits, All when not */
    tabPicked: Boolean(routeTab),
    list: /** @type {*} */ (null),
    error: '',
    sel: rest[1] ? { id: rest[1], i: rest[2] !== undefined ? Number(rest[2]) : null } : null,
    histSel: routeTab && routeTab !== 'waiting' && rest[1] ? `${rest[1]}:${rest[2] ?? 0}` : null,
    filter: 'waiting', histFilter: routeTab && routeTab !== 'waiting' ? routeTab : 'all', search: '',
    /** @type {Map<string, Map<number, 'approve'|'decline'>>} */ staged: new Map(),
    /** @type {Map<string, string>} */ busy: new Map(),
    /** @type {Map<string, string>} */ failures: new Map(),
    viewOnly: false, where: '',
    reviewError: '',
    /** @type {*} the request whose "Screen again" is being sent */ rescreening: null,
    /** @type {null|{id: *, decision: *}} the one confirm before approving over the screening (UPLOADS_OWNER_REVIEW) */ ask: null,
    scrollSel: rest[2] !== undefined,
  };
  /** @type {Map<string, Promise<string>>} */
  const blobs = new Map();
  /** Synchronously readable resolved blob URLs so redraws set img.src immediately without blinking. @type {Map<string, string>} */
  const blobUrls = new Map();
  /** @type {Map<string, string>} machine id → its label, for the detail panel */
  const machineLabels = new Map();
  let lastJson = '';
  let alive = true;
  /** Memoized historyItems() per S.list reference. */
  let memoHistListRef = null;
  /** @type {ReturnType<typeof historyItems>} */
  let memoHistAll = [];
  /** Persistent history split references for instant tile selection without rebuilding the grid. */
  /** @type {HTMLElement|null} */ let histSplitEl = null;
  /** @type {HTMLElement|null} */ let histInspSlotEl = null;
  /** @type {string|null} */ let lastHistSelKey = null;
  /** O(1) lookup of History tile buttons by key so selection skips querySelector. @type {Map<string, HTMLElement>} */
  const histTileByKey = new Map();
  /** Lazy thumbnail loader so off-screen History tiles defer blobUrl() fetches until near the viewport. */
  /** @type {WeakMap<HTMLImageElement, {path: string, kind: string, cls: string}>} */
  const lazyImgMeta = new WeakMap();
  const imgObserver = typeof IntersectionObserver !== 'undefined'
    ? new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const img = /** @type {HTMLImageElement} */ (entry.target);
        imgObserver.unobserve(img);
        const meta = lazyImgMeta.get(img);
        if (meta) { lazyImgMeta.delete(img); loadThumbInto(img, meta.path, meta.kind, meta.cls); }
      }
    }, { rootMargin: '200px' })
    : null;

  ctx.setTitle('Uploads');
  const stagedOf = (id) => { const k = String(id); if (!S.staged.has(k)) S.staged.set(k, new Map()); return /** @type {Map<number, any>} */ (S.staged.get(k)); };
  const pending = () => (S.list?.pending ?? []);
  const current = () => pending().find((r) => String(r.id) === String(S.sel?.id)) ?? null;

  function loadThumbInto(img, path, kind, cls) {
    const ready = blobUrls.get(path);
    if (ready) { img.src = ready; return; }
    let p = blobs.get(path);
    if (!p) {
      p = blobUrl(path).then((u) => { blobUrls.set(path, u); return u; });
      p.catch(() => { if (blobs.get(path) === p) blobs.delete(path); });
      blobs.set(path, p);
    }
    p.then((u) => { if (alive) img.src = u; }, () => { if (alive && img.isConnected) img.replaceWith(glyph(kind, cls)); });
  }

  /** An <img> whose src arrives through blobUrl (the file needs the auth header). @param {string|null} url @param {string} kind @param {string} [cls] */
  function thumb(url, kind, cls = 'up-art') {
    if (!url || kind !== 'image') return glyph(kind, cls);
    const path = url.startsWith(FILE_PREFIX) ? url.slice(FILE_PREFIX.length) : url;
    const ready = blobUrls.get(path);
    const lazy = cls === 'up-art' || cls === 'up-q-img';
    const img = /** @type {HTMLImageElement} */ (h('img', {
      class: cls, alt: '', draggable: 'false', decoding: 'async',
      src: ready || null,
    }));
    if (ready) return img;
    if (lazy && imgObserver) {
      lazyImgMeta.set(img, { path, kind, cls });
      imgObserver.observe(img);
    } else {
      loadThumbInto(img, path, kind, cls);
    }
    return img;
  }

  // ------------------------------------------------------------ data

  /** Lightweight structural signature for /api/uploads so 3s polls avoid JSON.stringify on 100KB+ history arrays: every
   * request's own changing fields, and the minute, as each says how long ago it was. */
  function uploadsSig(list) {
    if (!list) return '';
    const p = list.pending ?? [];
    const hList = list.history ?? [];
    let s = `${Math.floor(Date.now() / 60000)}|${list.needsYou ?? 0}|${list.locked ? 1 : 0}|${list.you?.canApprove ?? ''}|${p.length}|${hList.length}`;
    for (let i = 0; i < p.length; i++) {
      const r = p[i];
      s += `|${r.id}:${r.state}:${r.review?.state ?? ''}:${r.review?.verdict ?? ''}:${r.blocked ? 1 : 0}:${r.blockedReason ?? ''}:${r.partRunning ? 1 : 0}:${Object.keys(r.partial?.byIndex ?? {}).length}:${r.signer?.label ?? ''}`;
    }
    for (const r of hList) {
      s += `|h:${r.id}:${r.state}:${r.decidedAt ?? ''}:${r.finishedAt ?? ''}:${r.ownerReviewable ? 1 : 0}:${Object.keys(r.partial?.byIndex ?? {}).length}:${r.result?.items?.length ?? ''}:${r.uploadedAs?.name ?? ''}:${r.uploadedAs?.keyLabel ?? ''}:${r.grant?.ok ?? ''}`;
    }
    return s;
  }

  function applyList(list, { fromCache = false } = {}) {
    S.error = '';
    if (list?.you && list.you.canApprove === false) S.viewOnly = true;
    if (list?.you?.canApprove === true && !isHub()) S.viewOnly = false;
    const sig = uploadsSig(list);
    if (sig === lastJson && fromCache === false && S.tabPicked) return false;
    lastJson = sig;
    S.list = list;
    if (!S.tabPicked) {
      S.tab = pending().length ? 'waiting' : 'history';
      if (!fromCache) S.tabPicked = true;
    }
    // Staged choices for requests that are gone, or images no longer on them, are dropped.
    for (const k of [...S.staged.keys()]) if (!pending().some((r) => String(r.id) === k)) S.staged.delete(k);
    return true;
  }

  async function load() {
    try {
      const list = await getShared('/uploads');
      ctx.read?.(true);
      if (!applyList(list)) return;
    } catch (e) {
      ctx.read?.(false);
      S.error = e?.status === 401 ? 'This page has no valid token. Open it from the app or a paired device.' : 'Could not read the upload queue.';
      lastJson = '';
    }
    if (alive) draw();
  }

  async function whereLabel() {
    try {
      const st = await getShared('/status');
      const hub = (st?.machines ?? []).find((m) => m.name === st.hub);
      S.where = machineName(hub?.label, st?.hub || '');
      for (const m of st?.machines ?? []) machineLabels.set(m.name, machineName(m.label, m.name));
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
  async function send(request, decision, { confirmed = false } = {}) {
    const k = String(request.id);
    // Reopened over the screening: one confirm before it goes up (UPLOADS_OWNER_REVIEW).
    if (decision.kind === 'approve' && request.ownerReview && !confirmed) { S.ask = { id: request.id, decision }; draw(); return; }
    S.ask = null;
    S.busy.set(k, decision.kind === 'decline' ? 'Declining…' : 'Uploading…');
    S.failures.delete(k);
    draw();
    try {
      if (decision.kind === 'decline') await post(`/uploads/requests/${request.id}/decline`, {});
      else await post(`/uploads/requests/${request.id}/approve`, { declineImages: decision.declineImages, ...(request.ownerReview ? { confirmOverride: true } : {}) });
      S.staged.delete(k);
      if (String(S.sel?.id) === k) S.sel = null;
      notifyShell();
    } catch (e) {
      if (e?.status === 403 && (e.body?.reason === 'devices.canApprove' || (!isHub() && e.body?.reason !== 'devices.canReviewDeclined'))) S.viewOnly = true;
      else S.failures.set(k, humanError(e, 'The decision did not go through.'));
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
    if (!visibleRows(request).length) S.filter = 'waiting';
    maybeSend(request);
  }

  // ------------------------------------------------------------ drawing

  /**
   * The rows the filter shows that wait on a person (what Approve all, the stepper and the keys work on); withDone adds
   * the request's done rows after them, in grey (the grid), except under Waiting.
   * @param {*} request @param {{withDone?: boolean}} [o]
   */
  function visibleRows(request, { withDone = false } = {}) {
    const waiting = waitingRows(request, stagedOf(request.id));
    const rows = withDone && S.filter !== 'waiting' ? [...waiting, ...doneRows(request)] : waiting;
    // Not screened: no Flagged or Clear to pick, so every row shows.
    if (!screeningOf(request).screened) return rows;
    if (S.filter === 'flagged') return rows.filter((r) => isFlagged(r.verdict));
    if (S.filter === 'clear') return rows.filter((r) => r.verdict === 'clear');
    return rows;
  }

  function drawActions() {
    // The top bar keeps only History's search. The box that is there stays: a new one would lose the typing.
    if (S.tab !== 'waiting' && ctx.actions().querySelector('.up-search')) return;
    render(ctx.actions(),
      S.tab !== 'waiting' ? h('input', {
        class: 'field up-search', type: 'search', placeholder: 'Search history…', value: S.search, 'aria-label': 'Search',
        oninput: (e) => { S.search = e.target.value; drawBody(); },
      }) : whereBadge());
  }

  /** The page's one tab list: Waiting (its count only when something waits) · All · Uploaded · Declined. Cancelled and Expired sit in All. */
  function tabStrip() {
    const n = S.list?.needsYou ?? pending().length;
    const cur = S.tab === 'waiting' ? 'waiting' : S.histFilter;
    return h('div', { class: 'up-strip' },
      segmented([
        { id: 'waiting', label: 'Waiting', count: n, tone: S.viewOnly ? undefined : 'warn' }, { id: 'all', label: 'All' }, { id: 'uploaded', label: 'Uploaded' }, { id: 'declined', label: 'Declined' },
      ], cur, (id) => pickTab(/** @type {*} */ (id)), { label: 'Uploads', cls: 'up-filter up-tabs', tabs: true }));
  }

  /** @param {'waiting'|'all'|'uploaded'|'declined'} id */
  function pickTab(id) {
    S.tabPicked = true;
    if (id === 'waiting') { if (S.tab !== 'waiting') S.histSel = null; S.tab = 'waiting'; } else {
      if (S.tab !== 'history' || S.histFilter !== id) S.histSel = null;
      S.tab = 'history'; S.histFilter = id;
    }
    draw();
  }

  // It only ever showed on the hub, naming the hub: nothing the user didn't know (2026-12-06).
  function whereBadge() {
    return null;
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
    else render(root, h('div', { class: 'up-page' }, tabStrip(), S.tab === 'history' ? historyView() : waitingView()));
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
      h('div', { class: 'up-rail-head' }, h('span', null, 'Waiting requests')),
      h('div', { class: 'up-rail-list' }, reqs.map((r) => {
        const c = countsOf(r, stagedOf(r.id));
        const busy = S.busy.get(String(r.id));
        const askHere = Boolean(S.ask && String(S.ask.id) === String(r.id));
        const ready = askHere || (c.decided > 0 && c.waiting === 0);
        const partial = c.decided > 0;
        const sub = busy ? [busy]
          : c.screening ? [`${c.total} ${c.total === 1 ? 'item' : 'items'} · screening…`]
            : ready ? [h('span', { class: 'dot warn' }), 'Ready to upload']
              : partial ? [h('span', { class: 'dot warn' }), `${c.decided} decided · ${c.waiting} waiting for you`]
                // How many are flagged, never what already went up (the head's grey tag) nor the waiting count the title already says
                // (the user 2026-12-20: "remove six waiting and just have six flagged"); the waiting count only when none is flagged.
                : [h('span', { class: 'dot warn' }), `${c.flagged ? `${c.flagged} flagged` : `${c.waiting} waiting`}${c.screened ? '' : ' · not screened'} · ${ago(r.createdAt)}`];
        const firsts = waitingRows(r).slice(0, 4);
        return h('button', {
          class: `up-q${String(r.id) === String(sel.id) ? ' on' : ''}`, onclick: () => { S.sel = { id: r.id, i: null }; S.filter = 'waiting'; draw(); },
          'aria-current': String(r.id) === String(sel.id) ? 'true' : null,
        },
        h('span', { class: 'up-q-thumb' }, firsts.map((row) => h('i', { class: row.verdict === 'violation' ? 'c' : row.verdict === 'caution' ? 'w' : null }, thumb(row.url, row.kind, 'up-q-img')))),
        h('span', { class: 'up-q-meta' },
          h('span', { class: 'up-q-t' }, [gameOf(r), leadTitle(r, c)].filter(Boolean).join(' · ')),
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
    const ask = S.ask && String(S.ask.id) === String(request.id) ? S.ask : null;
    const allDecided = c.decided > 0 && c.waiting === 0;
    const approvedCount = [...staged.values()].filter((v) => v === 'approve').length;
    const readyToUpload = Boolean(ask || allDecided);
    const showStagedGrid = Boolean(ask || busy || allDecided);
    const gridRows = showStagedGrid ? waitingRows(request) : visibleRows(request, { withDone: true });
    if (S.sel && S.sel.i !== null && !waitingRows(request, staged).some((r) => r.i === S.sel?.i)) S.sel.i = null;
    const selRow = !showStagedGrid && S.sel?.i !== null && S.sel?.i !== undefined ? waitingRows(request, staged).find((r) => r.i === S.sel?.i) : null;

    const headTag = busy ? h('span', { class: 'tag' }, busy)
      : readyToUpload ? h('span', { class: 'tag' }, approvedCount ? 'Ready to upload' : 'Ready to decline')
        : partial ? h('span', { class: 'tag warn' }, `${c.decided} decided · ${c.waiting} waiting for you`)
          // Some went up on their own: the title says what waits, a grey tag what is done.
          : c.uploaded ? h('span', { class: 'tag' }, `${c.uploaded} uploaded`)
            // Untouched: the title and the All / Flagged / Clear counts already say it.
            : null;

    const head = h('div', { class: 'up-head' },
      h('div', { class: 'up-in up-head-in' },
        h('div', { class: 'up-head-l' },
          h('div', { class: 'up-head-t' },
            h('h2', null, leadTitle(request, c)),
            headTag),
          // The facts are the same for every image, so they live here once; the full set behind Details (the user's pick, Gemini's design).
          h('div', { class: 'up-head-sub' },
            // Each fact with its icon, as every panel's (ui.js metaRows; the user 2026-12-08), side by side in this wide header.
            metaRows([
              gameOf(request) ? { kind: 'game', text: gameOf(request), label: 'Game' } : null,
              creatorOf(request) ? { kind: 'account', text: creatorOf(request), label: 'Uploads to' } : null,
              request.model ? { kind: 'askedBy', text: request.model, label: 'Asked by' } : null,
              request.createdAt ? { kind: 'age', text: agoText(request.createdAt), label: 'Asked' } : null,
            ], { inline: true }),
            h('details', { class: 'up-disc' },
              h('summary', null, 'Details', svg('svg', { viewBox: '0 0 12 12', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5, 'stroke-linecap': 'round', 'aria-hidden': 'true' }, svg('path', { d: 'M3 4.5 6 7.5 9 4.5' }))),
              h('dl', { class: 'up-disc-pop' }, requestFacts(request).flatMap(([k, v]) => [h('dt', null, k), h('dd', null, v)]))))),
        S.viewOnly ? h('div', { class: 'up-viewonly' }, icon('eye'), 'View only on this device')
          : h('div', { class: 'up-head-acts' },
            busy || ask ? null
              // One pair that follows the filter: its count is what the grid shows (the user: "Approve all 6"); none when it shows nothing.
              : rows.length ? [
                h('button', { class: 'btn', disabled: !canDecide || null, onclick: () => decideAll(request, 'decline', rows) }, `Decline all ${rows.length}`),
                h('button', { class: 'btn primary', disabled: !canDecide || null, onclick: () => decideAll(request, 'approve', rows) }, `Approve all ${rows.length}`),
              ] : null)));

    const or = request.ownerReview;
    const orTone = or?.verdict === 'caution' ? 'warn' : 'bad';
    const strips = [
      // Screening verdict strip: colour on icon & verdict word only, the whole summary in normal text, never cut off (UPLOADS_OWNER_REVIEW; the user 2026-12-20: "I want to see the whole thing").
      or ? h('div', { class: 'up-strip up-strip-scr', role: 'status' },
        h('div', { class: 'up-in up-strip-in' },
          h('span', { class: 'up-scr-lead' },
            h('span', { class: `up-scr-ic ${orTone}`, 'aria-hidden': 'true' }, warnIcon()),
            h('span', { class: 'up-scr-lbl' }, 'Screening: ', h('span', { class: `up-scr-v ${orTone}` }, or.verdict || 'flagged'))),
          or.reason ? h('span', { class: 'up-scr-sep', 'aria-hidden': 'true' }, '·') : null,
          or.reason ? h('span', { class: 'up-scr-sum' }, or.reason) : null)) : null,
      // An alt's key: approving also grants the game Use of it, which can't be undone (UPLOADS_ALT_KEY_TEXT.granted).
      request.grant?.auto && request.grant.text ? h('div', { class: 'up-strip up-strip-note' },
        h('div', { class: 'up-in up-strip-in' }, h('span', { class: 'up-note-msg' }, request.grant.text))) : null,
      request.blocked ? h('div', { class: 'up-strip up-strip-err' },
        h('div', { class: 'up-in up-strip-in' }, problemIcon('uploadBlocked'), h('b', null, 'Blocked'), h('span', { class: 'up-note-msg' }, request.blockedReason || 'This request cannot be uploaded.'))) : null,
      failure ? h('div', { class: 'up-strip up-strip-err' },
        h('div', { class: 'up-in up-strip-in' }, problemIcon('uploadFailed'), h('b', null, 'Failed'), h('span', { class: 'up-note-msg' }, failure))) : null,
    ];

    const uploadN = approvedCount || c.total;
    const barInner = busy
      ? [
        h('span', { class: 'up-pbar', 'aria-hidden': 'true' }, h('i', { class: 'done', style: { width: '100%' } })),
        h('span', { class: 'up-ptxt' }, h('b', null, busy === 'Uploading…' ? `Uploading ${uploadN} ${uploadN === 1 ? 'image' : 'images'}…` : busy)),
      ]
      : ask
        ? [
          h('span', { class: 'up-pbar', 'aria-hidden': 'true' }, h('i', { class: 'done', style: { width: '100%' } })),
          h('span', { class: 'up-ptxt' }, h('b', null, `Confirm to upload ${uploadN} ${uploadN === 1 ? 'image' : 'images'}`)),
        ]
        : partial
          ? [
            h('span', { class: 'up-pbar', 'aria-hidden': 'true' },
              h('i', { class: 'done', style: { width: `${(100 * c.decided) / Math.max(1, c.total)}%` } }),
              h('i', { class: 'wait', style: { width: `${(100 * c.waiting) / Math.max(1, c.total)}%` } })),
            h('span', { class: 'up-ptxt' }, h('b', null, `${c.decided} decided · ${c.waiting} waiting for you`),
              c.leftOut ? ` · the screening left ${c.leftOut} out` : ''),
            staged.size && !S.viewOnly ? h('button', { class: 'btn small up-bar-r', onclick: () => { staged.clear(); S.sel = { id: request.id, i: null }; draw(); } }, 'Undo my choices') : null,
          ]
          : c.screened ? [
            h('div', { class: 'seg up-filter', role: 'group', 'aria-label': 'Show' },
              // Some done without the user: what waits for them first, every row under All.
              (c.done
                ? [['waiting', `Waiting (${c.waiting})`], ['flagged', `Flagged (${c.flaggedAll})`], ['clear', `Clear (${c.clearAll})`], ['all', `All (${c.count})`]]
                : [['waiting', `All (${c.waiting})`], ['flagged', `Flagged (${c.flagged})`], ['clear', `Clear (${c.clear})`]]).map(([id, label]) => h('button', { class: S.filter === id ? 'on' : null, onclick: () => { S.filter = id; if (S.sel && !visibleRows(request).some((x) => x.i === S.sel?.i)) S.sel.i = null; drawBody(); } }, label))),
          ]
            // Nobody screened it (failed, never asked) or it is still screening: one grey line, no Flagged or Clear
            // (the user 2026-12-14: "it didnt scan"); the raw error is under Details.
            // A failed or never-run screening can run again (the user 2026-12-18: "add a rescan button"), e.g. once its usage is back
            // or a custom endpoint is set; it runs with today's settings.
            : [h('span', { class: 'up-unscreened', role: 'status' }, screeningOf(request).line),
              canRescreen(request) && !S.viewOnly ? h('button', { class: 'btn small up-bar-r', disabled: S.rescreening === request.id, onclick: () => rescreen(request.id) }, S.rescreening === request.id ? 'Starting…' : 'Screen again') : null];
    const bar = h('div', { class: 'up-bar' }, h('div', { class: 'up-in up-bar-in' }, barInner));

    const grid = h('div', { class: 'up-grid-wrap' },
      gridRows.length ? h('div', { class: `up-in up-grid up-wait-grid${gridRows.length === 1 ? ' solo' : ''}` }, gridRows.map((r) => tile(
        r, request, selRow?.i === r.i,
        () => { if (!showStagedGrid) { S.sel = { id: request.id, i: r.i }; drawBody(); } },
        { choice: showStagedGrid ? (staged.get(r.i) ?? null) : null, locked: showStagedGrid },
      )))
        : h('div', { class: 'empty' }, S.filter === 'all' || S.filter === 'waiting' ? 'Nothing left on this request.' : 'None here.'));

    return h('section', { class: 'up-ws up-wait-ws' }, head, strips,
      h('div', { class: `up-split${selRow ? ' has-insp' : ''}` },
        h('div', { class: 'up-grid-pane' }, bar, grid),
        selRow ? inspector(request, selRow, canDecide) : null),
      ask ? confirmDialog(request, ask, uploadN) : null);
  }

  /** Centred confirm dialog when uploading over a screening verdict (UPLOADS_OWNER_REVIEW). */
  function confirmDialog(request, ask, count) {
    const or = request.ownerReview;
    const tone = or?.verdict === 'caution' ? 'warn' : 'bad';
    const cancel = () => { S.ask = null; stagedOf(request.id).clear(); draw(); };
    return h('div', { class: 'scrim up-confirm-scrim', onclick: (e) => { if (e.target === e.currentTarget) cancel(); } },
      h('div', { class: 'window dlg wdlg narrow up-confirm-dlg', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'up-confirm-t' },
        h('div', { class: 'wdlg-h' },
          h('h2', { id: 'up-confirm-t' }, `Upload ${count} ${count === 1 ? 'image' : 'images'} anyway?`),
          closeButton(cancel, { label: 'Cancel' })),
        h('div', { class: 'wdlg-b up-confirm-b' },
          h('div', { class: 'up-scr-h' },
            h('span', { class: `up-scr-ic ${tone}`, 'aria-hidden': 'true' }, warnIcon()),
            h('span', { class: 'up-scr-lbl' }, 'Screening: ', h('span', { class: `up-scr-v ${tone}` }, or?.verdict || 'flagged'))),
          or?.reason ? h('p', { class: 'up-confirm-p' }, or.reason) : null,
          request.grant?.auto && request.grant.text ? h('p', { class: 'up-confirm-note' }, request.grant.text) : null),
        h('div', { class: 'wdlg-f' },
          h('span'),
          h('div', { class: 'r' },
            h('button', { type: 'button', class: 'btn', onclick: cancel }, 'Cancel'),
            h('button', { type: 'button', class: 'btn primary', onclick: () => send(request, ask.decision, { confirmed: true }) }, 'Upload anyway')))));
  }

  /** A waiting media card: square preview + filename + per-image screening reason right on the tile; while confirming/uploading, approved/declined tiles stay visible dimmed with a calm corner mark. */
  function tile(r, request, on, pick, { choice = null, locked = false } = {}) {
    if (r.done) return doneTile(r);
    const flag = flagOf(r.verdict);
    const reason = flag ? (request?.ownerReview?.flagged?.find((f) => f.index === r.i)?.reason || noteOf(request, r.i)) : '';
    const tip = choice === 'approve'
      ? `${r.fileName} · Approved (waiting to upload)`
      : choice === 'decline'
        ? `${r.fileName} · Declined`
        : flag ? [r.fileName, flag.word, reason].filter(Boolean).join(' · ') : r.fileName;
    const cls = `up-tile up-card-tile${on ? ' sel' : ''}${!choice && flag ? ` ${flag.cls}` : ''}${choice === 'approve' ? ' staged-ok' : choice === 'decline' ? ' staged-no' : ''}`;
    const badge = choice === 'approve'
      ? h('span', { class: 'up-staged-ic', 'aria-label': 'Approved' }, checkIcon())
      : choice === 'decline'
        ? h('span', { class: 'up-staged-ic no', 'aria-label': 'Declined' }, closeIcon())
        : flag ? h('span', { class: 'up-vic', 'aria-label': flag.word }, warnIcon()) : null;
    const sub = choice === 'approve'
      ? h('span', { class: 'up-tile-why staged' }, 'Approved')
      : choice === 'decline'
        ? h('span', { class: 'up-tile-why staged' }, 'Declined')
        : reason ? h('span', { class: 'up-tile-why' }, reason) : null;
    return h('button', { class: cls, onclick: pick, disabled: locked || null, 'aria-pressed': String(on), 'data-i': r.i },
      h('span', { class: 'up-tile-box' }, thumb(r.url, r.kind), badge),
      h('span', { class: 'up-tile-meta' },
        h('span', { class: 'up-tile-name' }, stripExt(r.fileName || r.name)),
        sub));
  }

  /** A row done without the user (uploaded on its own, or left out): grey, its word under its name, not a button to press. @param {*} r */
  function doneTile(r) {
    const ok = r.done === 'Uploaded';
    return h('button', { class: `up-tile up-card-tile up-done ${ok ? 'staged-ok' : 'staged-no'}`, disabled: true, 'data-i': r.i, title: `${r.fileName} · ${r.done}` },
      h('span', { class: 'up-tile-box' }, thumb(r.url, r.kind), h('span', { class: `up-staged-ic${ok ? '' : ' no'}`, 'aria-label': r.done }, ok ? checkIcon() : closeIcon())),
      h('span', { class: 'up-tile-meta' },
        h('span', { class: 'up-tile-name' }, stripExt(r.fileName || r.name)),
        h('span', { class: 'up-tile-why staged' }, r.done)));
  }

  const fieldOf = (request, label) => (request.fields ?? []).find((f) => f.label === label)?.value ?? '';
  /** Who the upload is created under, short ("Fake Group"). @param {*} request */
  const creatorOf = (request) => String(fieldOf(request, 'Creator')).replace(/ · from the place$/, '').replace(/\s*\((group|user) \d+\)$/i, '');

  /**
   * The request's facts, behind the header's Details: where it goes, who asked, when. A failed screening's own words are
   * asset_request_status' screening_error, never shown (the user 2026-12-15: "remove technical stuff"). @param {*} request
   */
  function requestFacts(request) {
    const machine = request.project?.machine ? machineLabels.get(request.project.machine) ?? request.project.machine : '';
    return [
      ['Game', [gameOf(request), machine].filter(Boolean).join(' · ')],
      ['Uploads to', String(fieldOf(request, 'Creator')).replace(/ · from the place$/, '')],
      ['Account', fieldOf(request, 'Uploads as') || request.account || ''],
      ['Asked by', request.model || ''],
      ['Asked', request.createdAt ? when(request.createdAt) : ''],
    ].filter(([, v]) => v);
  }

  /** Moves the selection to another waiting image and keeps its tile in view. @param {*} request @param {*} row */
  function pick(request, row) {
    if (!row) return;
    S.sel = { id: request.id, i: row.i };
    drawBody();
    scrollToTile(row.i);
  }

  /** The next flagged image after this one, among all that wait (any filter). @param {*} request @param {number} i */
  function nextFlagged(request, i) {
    const all = waitingRows(request, stagedOf(request.id));
    const at = all.findIndex((x) => x.i === i);
    return [...all.slice(at + 1), ...all.slice(0, Math.max(at, 0))].find((x) => isFlagged(x.verdict) && x.i !== i) ?? null;
  }

  /**
   * The selected image, in a panel on the right (the user picked Gemini's design,
   * 2026-12-05): the image big, one name, the verdict said once (the reason is
   * the headline), Decline / Approve in a spot that never moves, Next flagged.
   * One position, counted in the filter on screen; keys on the controls.
   */
  function inspector(request, r, canDecide) {
    const list = visibleRows(request);
    const pos = list.findIndex((x) => x.i === r.i);
    const step = (by) => list.length && pick(request, list[(Math.max(pos, 0) + by + list.length) % list.length]);
    const flag = flagOf(r.verdict);
    const nextFlag = nextFlagged(request, r.i);
    const close = () => { S.sel = { id: request.id, i: null }; drawBody(); };
    return h('aside', { class: 'up-insp', role: 'region', 'aria-label': 'Selected image' },
      h('div', { class: 'up-insp-bar' },
        h('div', { class: 'up-stepper' },
          h('button', { class: 'up-step-btn', 'aria-label': 'Previous image', disabled: list.length < 2 || null, onclick: () => step(-1) }, '←'),
          h('span', { class: 'up-pos' }, h('b', null, String(pos + 1)), ` of ${list.length}`),
          h('button', { class: 'up-step-btn', 'aria-label': 'Next image', disabled: list.length < 2 || null, onclick: () => step(1) }, '→')),
        h('button', { class: 'up-close-btn', 'aria-label': 'Close', onclick: close }, h('kbd', { class: 'kbd' }, 'Esc'), closeIcon())),
      h('div', { class: 'up-insp-body' },
        h('button', { class: `up-stage${flag ? ` ${flag.cls}` : ''}`, onclick: () => lightbox(r) },
          thumb(r.url, r.kind, 'up-stage-img'),
          h('span', { class: 'up-zoom-chip' }, zoomIcon(), 'Expand')),
        h('div', { class: 'up-ident' },
          h('h3', { class: 'up-fname' }, r.fileName || r.name),
          h('span', { class: 'up-fspec' }, [r.dimensions.replace(' x ', ' × '), typeWord(r), r.bytes].filter(Boolean).join(' · '))),
        verdictCard(request, r, flag),
        S.viewOnly ? h('div', { class: 'up-insp-viewonly' }, icon('eye'), 'View only on this device')
          : h('div', { class: 'up-decide' },
            h('button', { class: 'up-act-btn', disabled: !canDecide || null, onclick: () => decideOne(request, r.i, 'decline') }, 'Decline', h('kbd', { class: 'kbd' }, 'D')),
            h('button', { class: 'up-act-btn primary', disabled: !canDecide || null, onclick: () => decideOne(request, r.i, 'approve') }, 'Approve', h('kbd', { class: 'kbd' }, 'A'))),
        nextFlag ? h('div', { class: 'up-skip-row' }, h('button', { class: 'up-skip-btn', onclick: () => pick(request, nextFlag) }, 'Next flagged', h('kbd', { class: 'kbd' }, 'F'))) : null));
  }

  /** What the screening said, once: severity and category small, the reason as the headline; a calm grey card when clear. */
  function verdictCard(request, r, flag) {
    if (flag) {
      const concerns = concernsOf(request, r.i).sort((a, b) => severityRank(b.severity) - severityRank(a.severity));
      const top = concerns[0] ?? { severity: '', area: '', detail: noteOf(request, r.i) };
      const sev = top.severity && top.severity !== 'caution' && top.severity !== 'violation' ? top.severity : flag.word;
      const more = concerns.slice(1);
      return h('div', { class: `up-verdict ${flag.cls}` },
        h('div', { class: 'up-v-head' }, warnIcon(),
          h('span', { class: 'up-v-sev' }, sev.charAt(0).toUpperCase() + sev.slice(1)),
          top.area ? [h('span', { class: 'up-v-dot' }, '·'), h('span', { class: 'up-v-cat' }, top.area)] : null),
        h('p', { class: 'up-v-reason' }, top.detail || noteOf(request, r.i) || 'Flagged by the screening'),
        more.length ? h('ul', { class: 'up-v-more-list' }, more.map((c) => h('li', { class: 'up-v-more-item' },
          c.area ? [h('span', { class: 'up-v-more-area' }, c.area), ': '] : null,
          c.detail || ''))) : null);
    }
    const state = request.review?.state;
    const [title, note] = r.verdict === 'clear' ? ['Clear', 'No issues found by screening.']
      : state === 'running' ? ['Screening…', 'Still looking at this one.']
        : ['Not screened', 'The screening could not look at it; yours to judge.'];
    return h('div', { class: 'up-verdict' },
      h('div', { class: 'up-v-head' }, r.verdict === 'clear' ? checkIcon() : null, h('span', { class: 'up-v-sev' }, title)),
      h('p', { class: 'up-v-reason clear-note' }, note));
  }

  /** The keys on the panel's controls: ←/→, A, D, F, Space, Esc (and ←/→/Space/Esc on History). @param {KeyboardEvent} e */
  function onKey(e) {
    if (!alive || !root.isConnected || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
    const target = /** @type {*} */ (e.target);
    if (target?.closest?.('input, textarea, select, [contenteditable="true"]') || document.querySelector('.up-lightbox')) return;
    if (S.tab === 'history') {
      const shown = historyFiltered();
      const at = S.histSel ? shown.findIndex((x) => x.key === S.histSel) : -1;
      const sel = at >= 0 ? shown[at] : null;
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        if (!shown.length) return;
        e.preventDefault();
        const by = e.key === 'ArrowRight' ? 1 : -1;
        S.histSel = shown[at < 0 ? (by > 0 ? 0 : shown.length - 1) : (at + by + shown.length) % shown.length].key;
        updateHistorySelection(shown, { scroll: true });
        return;
      }
      if (!sel) return;
      if (e.key === ' ') { e.preventDefault(); lightbox(sel); }
      else if (e.key === 'Escape') { e.preventDefault(); S.histSel = null; updateHistorySelection(shown); }
      return;
    }
    if (S.tab !== 'waiting') return;
    if (S.ask) {
      if (e.key === 'Escape') { e.preventDefault(); stagedOf(S.ask.id).clear(); S.ask = null; draw(); }
      return;
    }
    const request = current();
    if (!request) return;
    const list = visibleRows(request);
    const sel = S.sel?.i !== null && S.sel?.i !== undefined ? waitingRows(request, stagedOf(request.id)).find((x) => x.i === S.sel?.i) ?? null : null;
    const at = sel ? list.findIndex((x) => x.i === sel.i) : -1;
    const canDecide = !S.viewOnly && !S.busy.get(String(request.id)) && !request.blocked;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      if (!list.length) return;
      e.preventDefault();
      const by = e.key === 'ArrowRight' ? 1 : -1;
      pick(request, list[at < 0 ? (by > 0 ? 0 : list.length - 1) : (at + by + list.length) % list.length]);
      return;
    }
    if (!sel) return;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (key === 'a' && canDecide) { e.preventDefault(); decideOne(request, sel.i, 'approve'); }
    else if (key === 'd' && canDecide) { e.preventDefault(); decideOne(request, sel.i, 'decline'); }
    else if (key === 'f') { e.preventDefault(); pick(request, nextFlagged(request, sel.i)); }
    else if (key === ' ') { e.preventDefault(); lightbox(sel); }
    else if (key === 'Escape') { e.preventDefault(); S.sel = { id: request.id, i: null }; drawBody(); }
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

  function allHistoryItems() {
    if (S.list === memoHistListRef) return memoHistAll;
    memoHistListRef = S.list;
    memoHistAll = historyItems(S.list?.history ?? [], pending());
    return memoHistAll;
  }

  function historyFiltered() {
    const all = allHistoryItems();
    const q = S.search.trim().toLowerCase();
    return all.filter((x) => (S.histFilter === 'all' || (S.histFilter === 'uploaded' ? x.decision === 'Uploaded' : x.decision === 'Declined'))
      && (!q || `${x.name} ${x.game} ${x.assetId ?? ''} ${x.asked}`.toLowerCase().includes(q)));
  }

  /** Updates only previous/current tile .sel and the History inspector in O(1) — zero grid rebuilds or querySelector scans. */
  function updateHistorySelection(shown = historyFiltered(), { scroll = false } = {}) {
    if (!histSplitEl?.isConnected || !histInspSlotEl?.isConnected) { drawBody(); return; }
    const sel = shown.find((x) => x.key === S.histSel) ?? null;
    histSplitEl.classList.toggle('has-insp', Boolean(sel));
    if (lastHistSelKey && lastHistSelKey !== sel?.key) {
      const prevEl = histTileByKey.get(lastHistSelKey);
      if (prevEl) { prevEl.classList.remove('sel'); prevEl.setAttribute('aria-pressed', 'false'); }
    }
    lastHistSelKey = sel?.key ?? null;
    if (sel) {
      const curEl = histTileByKey.get(sel.key);
      if (curEl) {
        curEl.classList.add('sel');
        curEl.setAttribute('aria-pressed', 'true');
        if (scroll) curEl.scrollIntoView?.({ block: 'nearest' });
      }
    }
    render(histInspSlotEl, sel ? histInspector(shown, sel) : null);
  }

  /** History: everything decided, as tiles; opening one uses the exact same 384px right side panel as Waiting. */
  function historyView() {
    const all = allHistoryItems();
    const shown = historyFiltered();
    const sel = shown.find((x) => x.key === S.histSel) ?? null;
    lastHistSelKey = sel?.key ?? null;
    histTileByKey.clear();
    histInspSlotEl = h('div', { style: { display: 'contents' } }, sel ? histInspector(shown, sel) : null);
    histSplitEl = h('div', { class: `up-split${sel ? ' has-insp' : ''}` },
      h('div', { class: 'up-grid-pane' },
        h('div', { class: 'up-grid-wrap' },
          shown.length ? h('div', { class: 'up-grid big' }, shown.map((x) => {
            // Every tile names its outcome (the user); grey unless it did not go up for a reason (muted red).
            const tag = h('span', { class: `up-vtag ${x.bad ? 'bad' : 'quiet'}` }, x.decision);
            const tileBtn = h('button', {
              class: `up-tile${sel?.key === x.key ? ' sel' : ''}`, 'data-hkey': x.key, 'aria-pressed': String(sel?.key === x.key),
              onclick: () => { S.histSel = x.key; updateHistorySelection(); },
            },
            h('span', { class: 'up-tile-box has-tag' }, thumb(x.url, x.kind), tag),
            h('span', { class: 'up-tile-name' }, stripExt(x.name)),
            h('span', { class: 'up-tile-sub' }, [x.how, x.at ? ago(x.at) : ''].filter(Boolean).join(' · ')));
            histTileByKey.set(x.key, tileBtn);
            return tileBtn;
          })) : h('div', { class: 'empty' }, all.length ? 'Nothing matches.' : 'Nothing yet. Agents’ uploads wait here for you to approve.'))),
      histInspSlotEl);
    return h('div', { class: 'up up-hist' }, h('section', { class: 'up-ws' }, histSplitEl));
  }

  /** Same 384px right side panel as Waiting: stepper, Space lightbox, outcome card, details, Copy Asset ID / Review it myself. */
  function histInspector(list, x) {
    const pos = list.findIndex((item) => item.key === x.key);
    const step = (by) => {
      if (!list.length) return;
      S.histSel = list[(Math.max(pos, 0) + by + list.length) % list.length].key;
      updateHistorySelection(list, { scroll: true });
    };
    const close = () => { S.histSel = null; updateHistorySelection(list); };
    return h('aside', { class: 'up-insp', role: 'region', 'aria-label': 'Selected item' },
      h('div', { class: 'up-insp-bar' },
        h('div', { class: 'up-stepper' },
          h('button', { class: 'up-step-btn', 'aria-label': 'Previous item', disabled: list.length < 2 || null, onclick: () => step(-1) }, '←'),
          h('span', { class: 'up-pos' }, h('b', null, String(pos + 1)), ` of ${list.length}`),
          h('button', { class: 'up-step-btn', 'aria-label': 'Next item', disabled: list.length < 2 || null, onclick: () => step(1) }, '→')),
        h('button', { class: 'up-close-btn', 'aria-label': 'Close', onclick: close }, h('kbd', { class: 'kbd' }, 'Esc'), closeIcon())),
      h('div', { class: 'up-insp-body' },
        h('button', { class: `up-stage${x.bad ? ' flag-bad' : ''}`, onclick: () => lightbox(x) },
          thumb(x.url, x.kind, 'up-stage-img'),
          h('span', { class: 'up-zoom-chip' }, zoomIcon(), 'Expand')),
        h('div', { class: 'up-ident' },
          h('h3', { class: 'up-fname' }, x.name),
          h('span', { class: 'up-fspec' }, [kindWord(x.kind), x.game].filter(Boolean).join(' · '))),
        h('div', { class: `up-verdict${x.bad ? ' flag-bad' : ''}` },
          // A tick only for what went up; Cancelled and Expired are plain words.
          h('div', { class: 'up-v-head' }, x.bad ? warnIcon() : x.decision === 'Uploaded' ? checkIcon() : null,
            h('span', { class: 'up-v-sev' }, x.decision)),
          h('p', { class: `up-v-reason${x.bad ? '' : ' clear-note'}` }, x.how || '—')),
        h('dl', { class: 'tech-kv up-hist-meta' },
          x.uploadedAs ? [h('dt', null, 'Uploaded as'), h('dd', null, x.uploadedAs)] : null,
          x.grant ? [h('dt', null, 'Game grant'), h('dd', null, x.grant)] : null,
          h('dt', null, 'When'), h('dd', null, x.at ? when(x.at) : '—'),
          h('dt', null, 'Asked by'), h('dd', null, x.asked || '—'),
          x.assetId ? [h('dt', null, 'Asset ID'), h('dd', { class: 'mono' }, `rbxassetid://${x.assetId}`)] : null),
        h('div', { class: 'up-hist-acts' },
          x.assetId ? h('button', {
            class: 'btn primary',
            onclick: async (e) => {
              // currentTarget is null once the click event is over, so keep the button before awaiting.
              const btn = /** @type {HTMLElement} */ (e.currentTarget);
              const ok = await copyText(`rbxassetid://${x.assetId}`, 'Copied Asset ID');
              if (ok) { btn.textContent = 'Copied'; window.setTimeout(() => { if (alive) drawBody(); }, 1500); }
            },
          }, icon('copy'), 'Copy Asset ID') : null,
          x.reviewable && can('devices.canReviewDeclined') ? h('button', { class: 'btn', onclick: () => reviewMyself(x.id) }, 'Review it myself') : null),
        S.reviewError ? h('div', { class: 'up-note bad', style: { margin: '10px 0 0' } }, problemIcon('actionFailed'), S.reviewError) : null));
  }

  /** "Screen again": runs the screening again on a waiting request it never answered for. @param {*} id */
  async function rescreen(id) {
    S.rescreening = id; draw();
    try {
      await post(`/uploads/requests/${id}/rescreen`, {});
    } catch (e) {
      showToast(humanError(e, 'It could not be screened again.'));
    }
    S.rescreening = null;
    lastJson = '';
    await load();
    draw();
  }

  /** "Review it myself" (UPLOADS_OWNER_REVIEW): reopens the declined request in Waiting, the same files, nothing re-filed. @param {*} id */
  async function reviewMyself(id) {
    S.reviewError = '';
    try {
      await post(`/uploads/requests/${id}/review-myself`, {});
      S.tab = 'waiting'; S.histSel = null; S.sel = { id, i: null }; S.filter = 'all';
      stagedOf(id).clear();
      notifyShell();
    } catch (e) {
      S.reviewError = humanError(e, 'It could not be reopened.');
    }
    lastJson = '';
    await load();
    draw();
  }

  // ------------------------------------------------------------ start

  const cachedUploads = peekShared('/uploads');
  if (cachedUploads) { applyList(cachedUploads, { fromCache: true }); draw(); }
  await Promise.all([whereLabel(), cachedUploads ? Promise.resolve() : load()]);
  const stop = poll(load, POLL_MS, { active: () => root.isConnected });
  document.addEventListener('keydown', onKey);
  // A link to another tab while Uploads is open (#/uploads/history → All).
  const onSubroute = (/** @type {*} */ e) => {
    const r = e.detail;
    const t = r?.tab === 'uploads' ? ROUTE_TABS[r.rest?.[0]] : null;
    if (t) pickTab(t);
  };
  window.addEventListener('rag:subroute', onSubroute);
  return () => {
    alive = false;
    stop();
    imgObserver?.disconnect();
    document.removeEventListener('keydown', onKey);
    window.removeEventListener('rag:subroute', onSubroute);
    for (const p of blobs.values()) p.then((u) => URL.revokeObjectURL(u), () => {});
  };
}

// ------------------------------------------------------------------ small helpers

/** How a flagged image looks: amber (caution) or red (flagged) stroke and v2's warning triangle. @param {string|null} v */
export const flagOf = (v) => (v === 'violation' ? { cls: 'flag-bad', word: 'Flagged' } : v === 'caution' ? { cls: 'flag-warn', word: 'Caution' } : null);
/** The old (v2) gateway's warning triangle, as its banners drew it. @param {string} [cls] */
const warnIcon = (cls = '') => svg('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, class: cls, 'aria-hidden': 'true' },
  svg('path', { d: 'M12 9v4m0 4h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z' }));
/** Concern severities, worst first in a sort. @param {string} s */
const severityRank = (s) => ({ high: 3, violation: 3, medium: 2, caution: 2, low: 1 }[s] ?? 0);
const checkIcon = () => svg('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, svg('path', { d: 'M5 12.5l4.5 4.5L19 7.5' }));
const closeIcon = () => svg('svg', { viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5, 'stroke-linecap': 'round', 'aria-hidden': 'true' }, svg('path', { d: 'M4 4l8 8M12 4l-8 8' }));
const zoomIcon = () => svg('svg', { viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, svg('path', { d: 'M3 6V3h3M10 3h3v3M13 10v3h-3M6 13H3v-3' }));
const stripExt = (name) => String(name).replace(/\.[a-z0-9]{2,5}$/i, '');
const kindWord = (kind) => ({ image: 'Image', audio: 'Audio', video: 'Video' }[kind] ?? 'File');
/** "PNG" from image/png. @param {*} r */
const typeWord = (r) => (r.mimeType ? r.mimeType.split('/')[1]?.toUpperCase().replace('JPEG', 'JPG') ?? '' : '');

/** "Today, 11:02 AM" / "Yesterday, …" / "Dec 3, …" (ui.js localDateTime). @param {string} t */
const when = (t) => localDateTime(t);

/** A line glyph standing in for a file that is not an image (or would not load). @param {string} kind @param {string} cls */
function glyph(kind, cls) {
  const d = {
    audio: 'M2 8h1M4.5 6v4M7 3.5v9M9.5 5.5v5M12 7v2M14 8h0',
    video: 'M2.5 4h8v8h-8zM10.5 7l3-2v6l-3-2',
    image: 'M2.5 2.5h11v11h-11zM2.5 11l3.5-3.5 3 3 2-2 2.5 2.5M10.5 5.5h0',
  }[kind] ?? 'M8 1.8l5.5 3.1v6.2L8 14.2l-5.5-3.1V4.9zM2.5 4.9 8 8l5.5-3.1M8 8v6.2';
  return svg('svg', { viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', class: `${cls} up-glyph`, 'aria-hidden': 'true' }, svg('path', { d }));
}
