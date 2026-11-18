// Every tool call an agent makes through the gateway, with the intent it gave
// for it, the machine and place it ran against, and how it ended - what the
// dashboard's History page shows. Calls the gateway makes on its own (place
// probes, transfer chunks, playtest polling) are not agent calls and are not
// recorded here; the activity log has those.
//
// Finished calls are appended to a JSON-lines file and the newest are read
// back at startup, so the history survives a restart. Calls still running are
// kept in memory only, and are written once they finish.

import fs from "node:fs";

export const DEFAULT_HISTORY_CONFIG = {
  // Finished calls kept in memory (and read back from the file at startup).
  limit: 2000,
  // The file is rotated to .old (one generation) at startup past this size.
  maxFileBytes: 5 * 1024 * 1024,
};

// What is kept of a call's arguments and result: enough to see what it did,
// never a whole script or payload.
const MAX_STRING = 400;
const MAX_ITEMS = 20;
const MAX_DEPTH = 3;
const PREVIEW_CHARS = 300;
const ERROR_CHARS = 1500;
const MAX_INTENT = 500;

const textOf = (result) => (result?.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
const clip = (text, max) => text.length > max ? `${text.slice(0, max)}… (${text.length} chars)` : text;

export function sanitizeArgs(value, depth = 0) {
  if (typeof value === "string") return clip(value, MAX_STRING);
  if (value === null || typeof value !== "object") return value;
  if (depth >= MAX_DEPTH) return Array.isArray(value) ? `[${value.length} items]` : "{…}";
  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_ITEMS).map((item) => sanitizeArgs(item, depth + 1));
    if (value.length > MAX_ITEMS) items.push(`… ${value.length - MAX_ITEMS} more`);
    return items;
  }
  const out = {};
  for (const [key, entry] of Object.entries(value)) out[key] = sanitizeArgs(entry, depth + 1);
  return out;
}

export function normalizeIntent(value) {
  if (typeof value !== "string") return null;
  const text = value.replace(/\s+/g, " ").trim();
  return text ? text.slice(0, MAX_INTENT) : null;
}

// describe(tool, args) -> { machine, machineLabel, targetStudioId, studioName, place }
// says where a call ran, from what the gateway knows without asking a Studio.
// isRead(tool) marks calls that only look, so the page can hide them.
export function createCallHistory({ file, describe = () => ({}), isRead = () => false, config = {} }) {
  const settings = { ...DEFAULT_HISTORY_CONFIG, ...config };
  const running = new Map(); // id -> entry
  let recent = load();
  let nextId = (recent.at(-1)?.id || 0) + 1;
  // Calls finished so far (recent's order), so a reader can ask for only the
  // ones it has not seen. epoch changes when the gateway restarts.
  const epoch = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  let finishedCount = recent.length;

  function load() {
    if (!file) return [];
    try {
      if (fs.statSync(file).size > settings.maxFileBytes) fs.renameSync(file, `${file}.old`);
    } catch {}
    let text = "";
    try { text = fs.readFileSync(file, "utf8"); } catch { return []; }
    const entries = [];
    for (const line of text.split(/\r?\n/).slice(-settings.limit - 1)) {
      if (!line.trim()) continue;
      try { entries.push(JSON.parse(line)); } catch {}
    }
    return entries.slice(-settings.limit);
  }

  function where(tool, args) {
    try { return describe(tool, args) || {}; } catch { return {}; }
  }

  // args: what the agent sent, intent already taken out.
  function start(tool, args = {}, intent = null) {
    const startedAt = Date.now();
    const entry = {
      id: nextId++,
      tool,
      ...(isRead(tool) ? { read: true } : {}),
      intent: normalizeIntent(intent),
      ...where(tool, args),
      args: sanitizeArgs(Object.fromEntries(Object.entries(args || {}).filter(([key]) => key !== "target_studio_id"))),
      status: "running",
      startedAt: new Date(startedAt).toISOString(),
    };
    running.set(entry.id, { entry, startedAt, rawArgs: args });
    return entry.id;
  }

  // result: the MCP tool result, or an Error when the call threw.
  function finish(id, result) {
    const call = running.get(id);
    if (!call) return null;
    running.delete(id);
    const { entry } = call;
    // A place that was not known yet when the call began may be by now.
    if (!entry.place) Object.assign(entry, where(entry.tool, call.rawArgs));
    entry.finishedAt = new Date().toISOString();
    entry.durationMs = Date.now() - call.startedAt;
    if (result instanceof Error) {
      entry.status = "error";
      entry.error = clip(result.message, ERROR_CHARS);
    } else {
      const text = textOf(result);
      entry.status = result?.isError ? "error" : "ok";
      if (result?.isError) entry.error = clip(text, ERROR_CHARS);
      else if (text) entry.preview = clip(text, PREVIEW_CHARS);
    }
    recent.push(entry);
    finishedCount += 1;
    if (recent.length > settings.limit) recent = recent.slice(-settings.limit);
    if (file) append(JSON.stringify(entry) + "\n");
    return entry;
  }

  // One append at a time, so the file keeps the order calls finished in
  // (concurrent appendFile calls may land in any order).
  let appending = Promise.resolve();
  function append(line) {
    appending = appending.then(() => fs.promises.appendFile(file, line)).catch(() => {});
  }

  // Newest first: calls still running, then finished ones.
  function list({ limit = 500 } = {}) {
    const live = [...running.values()].map(({ entry, startedAt }) => ({ ...entry, durationMs: Date.now() - startedAt }));
    return [...live.reverse(), ...recent.slice().reverse()].slice(0, Math.max(1, Math.min(limit, settings.limit)));
  }

  // What changed since a reader's last look: every running call, plus the calls
  // finished after its count `after` (newest first). delta is false, and the
  // list complete, when the reader is new, from before a restart, or too far
  // behind; it then replaces what it had.
  function since({ after, epoch: readerEpoch, limit = 500 } = {}) {
    const seen = Number(after);
    const fresh = finishedCount - seen;
    const delta = readerEpoch === epoch && Number.isInteger(seen) && fresh >= 0 && fresh <= recent.length;
    const live = [...running.values()].map(({ entry, startedAt }) => ({ ...entry, durationMs: Date.now() - startedAt })).reverse();
    const entries = delta ? [...live, ...(fresh ? recent.slice(-fresh) : []).reverse()] : list({ limit });
    return { epoch, finished: finishedCount, delta, entries, running: running.size };
  }

  return { start, finish, list, since, settings, get runningCount() { return running.size; } };
}
