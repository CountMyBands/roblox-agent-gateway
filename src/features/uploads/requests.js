// @ts-check
// The approval queue. A request is created the moment an agent asks for
// something, sits in `pending` until a person (or an auto-decide rule)
// decides, and only then runs. The MCP call that created it waits on the same
// object, so approving on the dashboard is what unblocks the agent.
// v2: lib/assets/requests.js (RequestQueue, cancelRefusal, Ledger).
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { Snapshots } from './snapshots.js';
import {
  UPLOADS_APPROVAL_EDITABLE_FIELDS_ONLY, UPLOADS_BLOCKED_NEVER_APPROVE, UPLOADS_CANCEL_PENDING_ONLY, UPLOADS_HISTORY_MAX_ITEMS,
  UPLOADS_LEDGER_MAX_ENTRIES, UPLOADS_RESTART_FAIL_IN_FLIGHT, UPLOADS_RESTART_FAIL_IN_FLIGHT_TEXT,
} from '../../constants/uploads.js';
import { isJsonObject, readStore, writeFileAtomic } from '../../core/files.js';

/**
 * @typedef {'pending'|'approved'|'running'|'completed'|'failed'|'denied'|'expired'|'cancelled'} RequestState
 * @typedef {Record<string, *> & {id: number, state: RequestState, createdAt: string, files: string[], fileHashes: string[], fileLabels?: string[]}} UploadRequest
 * @typedef {(request: UploadRequest, progress: (text: string) => void, media: Buffer[]) => Promise<*>} Runner
 */

// cancelled: the agent withdrew it before anyone decided. Distinct from
// denied, which is a person (or the screening) saying no.
const TERMINAL = new Set(['completed', 'failed', 'denied', 'expired', 'cancelled']);
const HOUR_MS = 60 * 60 * 1000;

/** @param {string} state */
export const isTerminal = (state) => TERMINAL.has(state);

export class RequestQueue extends EventEmitter {
  /**
   * @param {{dir: string, now?: () => number, ttlHours: () => number, maxHistory?: number}} o
   *   ttlHours is read at every sweep, so a changed rule applies at once
   */
  constructor({ dir, now = Date.now, ttlHours, maxHistory = UPLOADS_HISTORY_MAX_ITEMS }) {
    super();
    fs.mkdirSync(dir, { recursive: true });
    this.dir = dir;
    this.now = now;
    this.ttlHours = ttlHours;
    this.maxHistory = maxHistory;
    this.snapshots = new Snapshots(path.join(dir, 'snapshots'));
    this.file = path.join(dir, 'requests.json');
    /** @type {UploadRequest[]} */
    this.items = [];
    /** @type {Map<number, Runner>} */
    this.runners = new Map();
    /** @type {Set<number>} Results returned to the agent but not yet saved in the history. */
    this.unsavedResults = new Set();
    /** @type {Map<number, {resolve: (r: UploadRequest|null) => void, timer: NodeJS.Timeout, until?: ((r: UploadRequest) => boolean)|null}[]>} */
    this.waiters = new Map();
    /** @type {Map<number, Promise<void>>} partial runs under way (runPart) */
    this.parts = new Map();
    this.nextId = 1;
    this.draining = false;
    /** @type {((request: UploadRequest) => void)|null} a hard stop checked at the last moment before anything leaves (the upload lock) */
    this.beforeRun = null;
    this.load();
  }

  iso() { return new Date(this.now()).toISOString(); }

  load() {
    const { data: saved, error } = readStore(this.file, (s) => Array.isArray(s.items) && s.items.every(isJsonObject));
    this.loadError = error;
    this.items = saved?.items ?? [];
    this.nextId = Number(saved?.nextId) || this.items.length + 1;
    // A request that was mid-flight when the process died has no runner left,
    // and may already have reached Roblox: it is never run a second time.
    if (UPLOADS_RESTART_FAIL_IN_FLIGHT) {
      for (const item of this.items) {
        if (item.state === 'approved' || item.state === 'running' || item.partRunning) {
          item.state = 'failed';
          item.partRunning = false;
          item.progress = null;
          item.error = UPLOADS_RESTART_FAIL_IN_FLIGHT_TEXT;
          item.finishedAt = this.iso();
        }
        if (item.review?.state === 'running') {
          item.review = { state: 'error', error: 'The gateway restarted during screening. Review the files or choose Screen again.' };
        }
      }
    }
  }

  save() {
    if (this.loadError) throw this.loadError;
    // The history limit must never evict work still waiting for a decision or a result.
    const items = this.items.filter((item, i) => !isTerminal(item.state) || i >= this.items.length - this.maxHistory);
    writeFileAtomic(this.file, JSON.stringify({ nextId: this.nextId, items }, null, 2));
    this.unsavedResults.clear();
  }

  /** @param {*} id @returns {UploadRequest|null} */
  get(id) {
    return this.items.find((item) => String(item.id) === String(id)) || null;
  }

  pending() {
    return this.items.filter((item) => item.state === 'pending');
  }

  /** Decided requests, newest first. */
  history() {
    return this.items.filter((item) => item.state !== 'pending').slice().reverse();
  }

  /**
   * @param {Record<string, *>} record @param {Runner} [runner]
   * @returns {UploadRequest}
   */
  create(record, runner) {
    if (this.loadError) throw this.loadError;
    const media = this.snapshots.capture(record.files || [], record.fileHashes || [], record.fileLabels || []);
    /** @type {UploadRequest} */
    const request = {
      id: this.nextId++,
      state: 'pending',
      createdAt: this.iso(),
      decidedAt: null,
      finishedAt: null,
      progress: null,
      result: null,
      error: null,
      denyReason: null,
      edits: {},
      ...record,
      ...media,
    };
    this.items.push(request);
    if (runner) this.runners.set(request.id, runner);
    this.save();
    this.emit('created', request);
    this.emit('changed', request);
    return request;
  }

  /** @param {UploadRequest} request @param {Record<string, *>} patch */
  update(request, patch) {
    Object.assign(request, patch);
    // Polling progress is live only. A restart ends the upload, so there is no progress to resume.
    try {
      if (!Object.keys(patch).every((key) => key === 'progress')) this.save();
    } catch (error) {
      // The running marker must reach disk before sending anything. Once Roblox has answered,
      // a history failure must never turn success into failure or strand the waiting agent.
      if (patch.state !== 'completed' && !patch.partial && !(patch.settledAt && request.partial)) throw error;
      if (!this.unsavedResults.has(request.id)) {
        this.unsavedResults.add(request.id);
        this.emit('saveFailed', request, error);
      }
    }
    this.emit('changed', request);
    if (isTerminal(request.state)) this.settle(request);
    else this.wakeEarly(request);
  }

  /** Answers the waiters whose own condition (wait's until) now holds, before the request is decided. @param {UploadRequest} request */
  wakeEarly(request) {
    const waiters = this.waiters.get(request.id);
    if (!waiters?.some((waiter) => waiter.until?.(request))) return;
    const keep = [];
    for (const waiter of waiters) {
      if (waiter.until?.(request)) { clearTimeout(waiter.timer); waiter.resolve(request); } else keep.push(waiter);
    }
    if (keep.length) this.waiters.set(request.id, keep);
    else this.waiters.delete(request.id);
  }

  /** @param {UploadRequest} request */
  settle(request) {
    const waiters = this.waiters.get(request.id);
    if (!waiters) return;
    this.waiters.delete(request.id);
    for (const waiter of waiters) {
      clearTimeout(waiter.timer);
      waiter.resolve(request);
    }
  }

  /**
   * Resolves when the request reaches a terminal state, or after timeoutMs
   * with the request as it stands; the caller decides what to tell the agent.
   * until, when given, also answers early the moment it holds for the
   * request (e.g. the screening has spoken and the clear images are up).
   * @param {*} id @param {number} timeoutMs @param {((r: UploadRequest) => boolean)|null} [until]
   * @returns {Promise<UploadRequest|null>}
   */
  wait(id, timeoutMs, until = null) {
    const request = this.get(id);
    if (!request) return Promise.resolve(null);
    if (isTerminal(request.state)) return Promise.resolve(request);
    if (until?.(request)) return Promise.resolve(request);
    // A restarting gateway answers at once; the request is on disk, and the
    // agent's next poll reaches the new process.
    if (this.draining) return Promise.resolve(request);
    return new Promise((resolve) => {
      /** @type {{resolve: (r: UploadRequest|null) => void, timer: NodeJS.Timeout}} */
      const waiter = {
        resolve,
        until,
        timer: setTimeout(() => {
          const list = this.waiters.get(request.id) || [];
          this.waiters.set(request.id, list.filter((entry) => entry !== waiter));
          resolve(this.get(id));
        }, timeoutMs),
      };
      waiter.timer.unref?.();
      const list = this.waiters.get(request.id) || [];
      list.push(waiter);
      this.waiters.set(request.id, list);
    });
  }

  /** Before a restart: every long-poll returns now, and no new one starts. */
  drain() {
    this.draining = true;
    for (const [id, waiters] of this.waiters) {
      this.waiters.delete(id);
      for (const waiter of waiters) {
        clearTimeout(waiter.timer);
        waiter.resolve(this.get(id));
      }
    }
  }

  /** Uploads under way; a draining gateway waits for these. */
  busy() {
    return this.items.filter((item) => item.state === 'approved' || item.state === 'running' || item.partRunning).length;
  }

  /**
   * Uploads some files of a request that is still pending (the ones the
   * screening called clear) while the rest wait for a person. The runner gets
   * the request with runOnly = those file indexes; what each one did is kept
   * in request.partial.byIndex, and the runner hands those entries back
   * unchanged when the rest are approved later, so nothing uploads twice.
   * Resolves once that part is done; null when it could not start.
   * @param {*} id @param {number[]} indexes @param {Record<string, *>} [extra]
   */
  async runPart(id, indexes, extra = {}) {
    const request = this.get(id);
    if (!request || request.state !== 'pending' || request.blocked || request.partRunning || !indexes.length) return null;
    const runner = this.runners.get(request.id);
    if (!runner) return null;
    const work = (async () => {
      this.update(request, { partRunning: true });
      /** @type {Record<string, *>} */
      const byIndex = { ...(request.partial?.byIndex || {}) };
      let error = null;
      try {
        this.beforeRun?.(request);
        const media = this.snapshots.read(request);
        const result = await runner({ ...request, runOnly: indexes }, (progress) => this.update(request, { progress }), media);
        for (const entry of result?.items || []) if (Number.isInteger(entry?.index)) byIndex[entry.index] = entry;
      } catch (e) {
        const err = /** @type {*} */ (e);
        // A batch that failed entry by entry still tried each one; a refusal before any (the lock, no key) tried none.
        for (const entry of Array.isArray(err?.items) ? err.items : []) if (Number.isInteger(entry?.index)) byIndex[entry.index] = entry;
        error = err?.message || String(err);
      }
      this.update(request, {
        ...extra,
        partRunning: false,
        progress: null,
        partial: { byIndex, at: this.iso(), ...(error ? { error } : {}) },
      });
    })();
    this.parts.set(request.id, work);
    try { await work; } finally { this.parts.delete(request.id); }
    return request;
  }

  /** Resolves once a partial run on this request (if any) is done. @param {*} id */
  async partDone(id) {
    const request = this.get(id);
    const work = request ? this.parts.get(request.id) : null;
    if (work) await work.catch(() => {});
  }

  /**
   * Approves and runs a request. Callers check who may approve; this checks
   * only what no caller may get past: the state, a blocked request, and the
   * fields the card declared editable.
   * @param {*} id @param {Record<string, *>} [edits] @param {Record<string, *>} [extra] fields recorded with the decision (decidedBy, approvedBy)
   */
  async approve(id, edits = {}, extra = {}) {
    // Clear images still uploading on their own: the rest goes after them, so none is sent twice.
    await this.partDone(id);
    const request = this.get(id);
    if (!request) throw new Error(`No request ${id}.`);
    if (request.state !== 'pending') throw new Error(`Request ${id} is already ${request.state}.`);
    // Checked here rather than only in the UI, so no path - a button, the
    // API, or an automatic decision - can approve what Roblox would refuse.
    if (UPLOADS_BLOCKED_NEVER_APPROVE && request.blocked) {
      throw new Error(request.blockedReason || 'This request cannot be approved: it breaks a limit Roblox enforces.');
    }
    /** @type {Record<string, *>} */
    const accepted = {};
    const allowed = UPLOADS_APPROVAL_EDITABLE_FIELDS_ONLY ? Object.keys(request.editable || {}) : Object.keys(edits || {});
    for (const key of allowed) {
      if (edits?.[key] !== undefined && edits[key] !== null && edits[key] !== '') accepted[key] = edits[key];
    }
    this.update(request, { ...extra, state: 'approved', decidedAt: this.iso(), edits: accepted, editable: { ...(request.editable || {}), ...accepted } });

    const runner = this.runners.get(request.id);
    if (!runner) {
      this.update(request, { state: 'failed', error: 'Nothing left to run - the gateway restarted after this request was made.', finishedAt: this.iso() });
      return request;
    }
    this.update(request, { state: 'running' });
    try {
      this.beforeRun?.(request);
      const media = this.snapshots.read(request);
      const result = await runner(request, (progress) => this.update(request, { progress }), media);
      this.update(request, { state: 'completed', result, progress: null, finishedAt: this.iso() });
    } catch (error) {
      // A batch that failed entry by entry still owes the caller each error.
      const e = /** @type {*} */ (error);
      this.update(request, { state: 'failed', error: e?.message || String(e), result: Array.isArray(e?.items) ? { items: e.items } : null, progress: null, finishedAt: this.iso() });
    } finally {
      this.runners.delete(request.id);
    }
    return request;
  }

  /** @param {*} id @param {string} [reason] @param {Record<string, *>} [extra] */
  deny(id, reason = '', extra = {}) {
    const request = this.get(id);
    if (!request) throw new Error(`No request ${id}.`);
    if (request.state !== 'pending') throw new Error(`Request ${id} is already ${request.state}.`);
    this.runners.delete(request.id);
    this.update(request, { ...extra, state: 'denied', denyReason: String(reason || '').trim(), decidedAt: this.iso(), finishedAt: this.iso() });
    return request;
  }

  /**
   * An agent withdrawing a request. Only a pending one: once approved, part of
   * it may already be on Roblox. Requests carry no caller identity (MCP calls
   * are stateless), so the queue does not check who asks.
   * @param {*} id @param {{reason?: string, by?: string, model?: string|null}} [o]
   */
  cancel(id, { reason = '', by = 'agent', model = null } = {}) {
    const request = this.get(id);
    if (!request) throw new Error(`No request ${id}.`);
    if (UPLOADS_CANCEL_PENDING_ONLY && request.state !== 'pending') throw new Error(cancelRefusal(request));
    this.runners.delete(request.id);
    const now = this.iso();
    this.update(request, {
      state: 'cancelled',
      cancelReason: String(reason || '').trim(),
      cancelledBy: { by, model: model ? String(model).trim() || null : null },
      decidedBy: by,
      decidedAt: now,
      finishedAt: now,
    });
    return request;
  }

  /**
   * Back to pending, with a runner again: the owner reviewing a request the screening declined
   * (UPLOADS_OWNER_REVIEW). Its TTL counts from now (reopenedAt).
   * @param {*} id @param {Runner} runner @param {Record<string, *>} [patch]
   */
  reopen(id, runner, patch = {}) {
    const request = this.get(id);
    if (!request) throw new Error(`No request ${id}.`);
    if (request.state !== 'denied') throw new Error(`Request ${id} is ${request.state}, not declined.`);
    this.runners.set(request.id, runner);
    this.update(request, { ...patch, state: 'pending', decidedAt: null, finishedAt: null, denyReason: null, decidedBy: null, reopenedAt: this.iso() });
    return request;
  }

  /** Expires pending requests older than the TTL. Returns the ones it expired. */
  sweep() {
    const hours = this.ttlHours();
    const cutoff = this.now() - hours * HOUR_MS;
    const expired = [];
    for (const request of this.pending()) {
      if (!request.partRunning && Date.parse(request.reopenedAt || request.createdAt) < cutoff) {
        this.runners.delete(request.id);
        this.update(request, { state: 'expired', finishedAt: this.iso(), error: `Nobody decided within ${hours}h, so the remaining request expired.${alreadyUploaded(request)}` });
        expired.push(request);
      }
    }
    return expired;
  }
}

/** Permanent results of an earlier partial run. @param {*} request */
export function alreadyUploaded(request) {
  const sent = Object.values(request.partial?.byIndex ?? {}).filter((entry) => entry?.ok);
  return sent.length ? ` Already uploaded: ${sent.map((entry) => `${entry.name} (${entry.id})`).join(', ')}.` : '';
}

/**
 * Why a request that is not pending cannot be cancelled, said so the agent
 * knows what to do instead.
 * @param {{id: *, state: string, resend?: boolean, error?: string}} request
 */
export function cancelRefusal(request) {
  const id = request.id;
  const sent = alreadyUploaded(request) || ' Nothing was sent to Roblox.';
  switch (request.state) {
    case 'approved':
    case 'running':
      return `Request ${id} is already approved and uploading, so it cannot be cancelled: part of it may already be on Roblox. Wait for the result with asset_request_status.`;
    case 'completed':
      return `Request ${id} already finished uploading; its uploads are permanent, so there is nothing to cancel.`;
    case 'failed':
      if (request.resend) return `Request ${id} is no longer waiting. ${request.error}`;
      return `Request ${id} already ran and failed, so there is nothing to cancel. Part of it may have gone through - check Roblox before retrying.`;
    case 'denied':
      return `Request ${id} was already declined.${sent}`;
    case 'expired':
      return `Request ${id} already expired undecided.${sent}`;
    case 'cancelled':
      return `Request ${id} is already cancelled.${sent}`;
    default:
      return `Request ${id} is ${request.state}, not pending, so it cannot be cancelled.`;
  }
}

/**
 * Remembers which file hashes already became assets, so a repeat upload is
 * flagged on the card with the id that already exists
 * (UPLOADS_LEDGER_DUPLICATE_CONTENT).
 */
export class Ledger {
  /** @param {string} dir @param {{now?: () => number}} [o] */
  constructor(dir, { now = Date.now } = {}) {
    this.file = path.join(dir, 'ledger.json');
    this.now = now;
    const { data, error } = readStore(this.file, (s) => Object.values(s).every(isJsonObject));
    /** @type {Record<string, Record<string, *>>} */
    this.entries = data ?? {};
    this.loadError = error;
  }

  /** @param {string} hash */
  lookup(hash) {
    return this.entries[hash] || null;
  }

  /** @param {string} hash @param {Record<string, *>} entry */
  record(hash, entry) {
    if (!hash) return;
    if (this.loadError) throw this.loadError;
    this.entries[hash] = { ...entry, at: new Date(this.now()).toISOString() };
    const max = UPLOADS_LEDGER_MAX_ENTRIES;
    if (max !== null) {
      const keys = Object.keys(this.entries);
      for (const key of keys.slice(0, Math.max(0, keys.length - max))) delete this.entries[key];
    }
    writeFileAtomic(this.file, JSON.stringify(this.entries, null, 2));
  }
}
