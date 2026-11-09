// The approval queue. A request is created the moment an agent asks for
// something, sits in `pending` until a human decides, and only then runs. The
// MCP call that created it waits on the same object, so approve/deny in the UI
// is what unblocks the agent.

import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { Snapshots } from "./snapshots.js";

// cancelled: the agent withdrew it before anyone decided. Distinct from
// denied, which is a human (or the screening) saying no.
const TERMINAL = new Set(["completed", "failed", "denied", "expired", "cancelled"]);

export const isTerminal = (state) => TERMINAL.has(state);

export class RequestQueue extends EventEmitter {
  constructor({ dataDir, maxHistory = 200, ttlHours = 24 }) {
    super();
    this.dataDir = dataDir;
    this.snapshots = new Snapshots(dataDir);
    this.maxHistory = maxHistory;
    this.ttlHours = ttlHours;
    this.file = path.join(dataDir, "requests.json");
    this.items = [];
    this.runners = new Map();
    this.waiters = new Map();
    this.nextId = 1;
    this.load();
    this.sweepTimer = setInterval(() => this.sweep(), 60_000);
    this.sweepTimer.unref?.();
  }

  load() {
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, "utf8"));
      this.items = Array.isArray(saved.items) ? saved.items : [];
      this.nextId = Number(saved.nextId) || this.items.length + 1;
    } catch {
      this.items = [];
    }
    // A request that was mid-flight when the process died has no runner left.
    for (const item of this.items) {
      if (item.state === "approved" || item.state === "running") {
        item.state = "failed";
        item.error = "The gateway restarted while this was uploading - check Roblox before retrying.";
        item.finishedAt = new Date().toISOString();
      }
    }
  }

  save() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      const items = this.items.slice(-this.maxHistory);
      fs.writeFile(this.file, JSON.stringify({ nextId: this.nextId, items }, null, 2), () => {});
    }, 120);
    this.saveTimer.unref?.();
  }

  get(id) {
    return this.items.find((item) => String(item.id) === String(id)) || null;
  }

  pending() {
    return this.items.filter((item) => item.state === "pending");
  }

  history() {
    return this.items.filter((item) => item.state !== "pending").slice().reverse();
  }

  create(record, runner) {
    const media = this.snapshots.capture(record.files || [], record.fileHashes || []);
    const request = {
      id: this.nextId++,
      state: "pending",
      createdAt: new Date().toISOString(),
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
    this.emit("created", request);
    this.emit("changed");
    return request;
  }

  update(request, patch) {
    Object.assign(request, patch);
    this.save();
    this.emit("changed", request);
    if (isTerminal(request.state)) this.settle(request);
  }

  settle(request) {
    const waiters = this.waiters.get(request.id);
    if (!waiters) return;
    this.waiters.delete(request.id);
    for (const waiter of waiters) {
      clearTimeout(waiter.timer);
      waiter.resolve(request);
    }
  }

  // Resolves when the request reaches a terminal state, or on timeout with the
  // request still pending - the caller decides what to tell the agent.
  wait(id, timeoutMs) {
    const request = this.get(id);
    if (!request) return Promise.resolve(null);
    if (isTerminal(request.state)) return Promise.resolve(request);
    // A restarting gateway answers at once; the request is on disk, and the
    // agent's next poll reaches the new process.
    if (this.draining) return Promise.resolve(request);

    return new Promise((resolve) => {
      const waiter = {
        resolve,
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

  // Before a restart: every long-poll returns now with the request as it
  // stands, and no new one starts.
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

  // Uploads under way. A restart in the middle of one marks it failed, so a
  // draining gateway waits for these to finish.
  busy() {
    return this.items.filter((item) => item.state === "approved" || item.state === "running").length;
  }

  async approve(id, edits = {}) {
    const request = this.get(id);
    if (!request) throw new Error(`No request ${id}.`);
    if (request.state !== "pending") throw new Error(`Request ${id} is already ${request.state}.`);
    // Checked here rather than only in the UI, so no path - a button, the REST
    // API, or an automatic decision - can approve something the gateway has
    // already established Roblox will refuse.
    if (request.blocked) {
      throw new Error(request.blockedReason || "This request cannot be approved: it breaks a limit Roblox enforces.");
    }

    // Only fields the request declared editable can be changed at approval time.
    const accepted = {};
    for (const key of Object.keys(request.editable || {})) {
      if (edits[key] !== undefined && edits[key] !== null && edits[key] !== "") accepted[key] = edits[key];
    }

    this.update(request, {
      state: "approved",
      decidedAt: new Date().toISOString(),
      edits: accepted,
      editable: { ...(request.editable || {}), ...accepted },
    });

    const runner = this.runners.get(request.id);
    if (!runner) {
      this.update(request, { state: "failed", error: "Nothing left to run - the gateway restarted after this request was made.", finishedAt: new Date().toISOString() });
      return request;
    }

    this.update(request, { state: "running" });
    try {
      // A hard stop the runner cannot get past, checked at the last moment
      // before anything leaves the machine.
      this.beforeRun?.(request);
      const media = this.snapshots.read(request);
      const result = await runner(request, (progress) => this.update(request, { progress }), media);
      this.update(request, { state: "completed", result, progress: null, finishedAt: new Date().toISOString() });
    } catch (error) {
      // A batch that failed entry by entry still owes the caller each error.
      this.update(request, { state: "failed", error: error?.message || String(error), result: Array.isArray(error?.items) ? { items: error.items } : null, progress: null, finishedAt: new Date().toISOString() });
    } finally {
      this.runners.delete(request.id);
    }
    return request;
  }

  deny(id, reason = "") {
    const request = this.get(id);
    if (!request) throw new Error(`No request ${id}.`);
    if (request.state !== "pending") throw new Error(`Request ${id} is already ${request.state}.`);
    this.runners.delete(request.id);
    this.update(request, {
      state: "denied",
      denyReason: String(reason || "").trim(),
      decidedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
    });
    return request;
  }

  // An agent withdrawing its own request. Only a pending one: once approved,
  // part of it may already be on Roblox, and a finished one is history.
  // Requests carry no caller identity (MCP calls are stateless), so the queue
  // does not check who asks; the caller logs it and the record says by whom.
  cancel(id, { reason = "", by = "agent", model = null } = {}) {
    const request = this.get(id);
    if (!request) throw new Error(`No request ${id}.`);
    if (request.state !== "pending") throw new Error(cancelRefusal(request));
    this.runners.delete(request.id);
    const now = new Date().toISOString();
    this.update(request, {
      state: "cancelled",
      cancelReason: String(reason || "").trim(),
      cancelledBy: { by, model: model ? String(model).trim() || null : null },
      decidedBy: by,
      decidedAt: now,
      finishedAt: now,
    });
    return request;
  }

  sweep() {
    const cutoff = Date.now() - this.ttlHours * 3600_000;
    for (const request of this.pending()) {
      if (new Date(request.createdAt).getTime() < cutoff) {
        this.runners.delete(request.id);
        this.update(request, {
          state: "expired",
          finishedAt: new Date().toISOString(),
          error: `Nobody decided within ${this.ttlHours}h, so this expired untouched.`,
        });
      }
    }
  }
}

// Why a request that is not pending cannot be cancelled, said so the agent
// knows what to do instead.
export function cancelRefusal(request) {
  const id = request.id;
  switch (request.state) {
    case "approved":
    case "running":
      return `Request ${id} is already approved and uploading, so it cannot be cancelled: part of it may already be on Roblox. Wait for the result with asset_request_status.`;
    case "completed":
      return `Request ${id} already finished uploading; its uploads are permanent, so there is nothing to cancel.`;
    case "failed":
      return `Request ${id} already ran and failed, so there is nothing to cancel. Part of it may have gone through - check Roblox before retrying.`;
    case "denied":
      return `Request ${id} was already declined; nothing was sent to Roblox.`;
    case "expired":
      return `Request ${id} already expired undecided; nothing was sent to Roblox.`;
    case "cancelled":
      return `Request ${id} is already cancelled; nothing was sent to Roblox.`;
    default:
      return `Request ${id} is ${request.state}, not pending, so it cannot be cancelled.`;
  }
}

// Remembers which file hashes already became assets, so a repeat upload is
// flagged on the card with the id that already exists.
export class Ledger {
  constructor(dataDir) {
    this.file = path.join(dataDir, "ledger.json");
    try {
      this.entries = JSON.parse(fs.readFileSync(this.file, "utf8"));
    } catch {
      this.entries = {};
    }
  }

  lookup(hash) {
    return this.entries[hash] || null;
  }

  record(hash, entry) {
    if (!hash) return;
    this.entries[hash] = { ...entry, at: new Date().toISOString() };
    fs.writeFile(this.file, JSON.stringify(this.entries, null, 2), () => {});
  }
}
