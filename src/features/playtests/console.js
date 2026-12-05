// @ts-check
// get_console_output with errors_only / warnings / since / tail. errors_only
// and since read each running datamodel's LogService, which keeps each
// line's type and time; tail alone trims Studio's own output. Back in Edit
// mode the Play datamodels and their logs are gone, but Studio's own console
// still has their lines, untyped: errors are picked out by their wording.
// v2: server.js toolConsoleCompact() 2060-2098, tools() 2576-2584;
// lib/scripted-playtests.js logLuau() 195-206.
import { fill, textOf, textResult } from '../../core/text.js';
import {
  PLAYTESTS_CONSOLE_ERROR_PATTERN, PLAYTESTS_CONSOLE_LINE_LIMIT, PLAYTESTS_CONSOLE_MESSAGE_MAX_CHARS, PLAYTESTS_CONSOLE_READ_ERROR_MAX_CHARS,
  PLAYTESTS_CONSOLE_WARNING_PATTERN,
} from '../../constants/playtests.js';

/**
 * @typedef {import('../../rules/registry.js').Registry} Registry
 * @typedef {import('../../core/activity.js').Activity} Activity
 * @typedef {import('../../core/text.js').ToolResult} ToolResult
 * @typedef {import('../studios/index.js').Studios} Studios
 * @typedef {import('./play.js').Forward} Forward
 */

const TOOL = 'get_console_output';
const FILTERS = ['errors_only', 'warnings', 'since', 'tail'];
const ERRORS = new RegExp(PLAYTESTS_CONSOLE_ERROR_PATTERN, 'i');
const ERRORS_OR_WARNINGS = new RegExp(PLAYTESTS_CONSOLE_WARNING_PATTERN, 'i');
const TIME_OF_DAY = [11, 19]; // not-a-rule: HH:MM:SS slice of an ISO time

/** The properties the gateway adds to Studio's get_console_output. */
export const CONSOLE_FILTER_PROPERTIES = Object.freeze({
  errors_only: { type: 'boolean', description: 'Only errors, from every running datamodel.' },
  warnings: { type: 'boolean', description: 'With errors_only: warnings too.' },
  since: { type: 'string', description: 'Only lines after this ISO time or Unix seconds.' },
  tail: { type: 'integer', minimum: 1, description: 'Only the last N lines.' },
});

/**
 * One datamodel's LogService lines since a Unix time, as JSON: types
 * "errors", "warnings" (errors and warnings) or "all". k is E, W, I or O.
 * @param {{types?: 'errors'|'warnings'|'all', since?: number, limit?: number}} [o]
 */
export const logLuau = ({ types = 'errors', since = 0, limit = PLAYTESTS_CONSOLE_LINE_LIMIT } = {}) => `local HttpService = game:GetService("HttpService")
local KINDS = { [Enum.MessageType.MessageError] = "E", [Enum.MessageType.MessageWarning] = "W", [Enum.MessageType.MessageInfo] = "I", [Enum.MessageType.MessageOutput] = "O" }
local WANTED = ${types === 'all' ? '{ E = true, W = true, I = true, O = true }' : types === 'warnings' ? '{ E = true, W = true }' : '{ E = true }'}
local out = {}
for _, entry in game:GetService("LogService"):GetLogHistory() do
	local kind = KINDS[entry.messageType] or "O"
	if entry.timestamp >= ${Number(since) || 0} and WANTED[kind] then
		table.insert(out, { t = entry.timestamp, k = kind, m = string.sub(entry.message, 1, ${PLAYTESTS_CONSOLE_MESSAGE_MAX_CHARS}) })
	end
end
while #out > ${Number(limit) || PLAYTESTS_CONSOLE_LINE_LIMIT} do table.remove(out, 1) end
return HttpService:JSONEncode(out)`;

/** Whether a call needs the gateway's filtering at all (v2 forwards it untouched otherwise). @param {Record<string, *>} args */
export const wantsFilter = (args) => args?.errors_only === true || args?.since != null || args?.tail != null;

/**
 * @param {{rules: Registry, activity: Activity, studios: Studios, router: {mode: string}}} o
 */
export function createConsole({ rules, activity, studios, router }) {
  /**
   * @param {Record<string, *>} args @param {Forward} forward @returns {Promise<ToolResult>}
   */
  async function getConsoleOutput(args, forward) {
    /** @type {Record<string, *>} */
    const rest = Object.fromEntries(Object.entries(args).filter(([k]) => !FILTERS.includes(k)));
    if (!wantsFilter(args)) return forward(TOOL, rest);
    const t = studios.parse(args.target_studio_id);
    if ('problem' in t) return textResult(`get_console_output needs a target_studio_id. ${t.problem}`, true);
    const tail = Number(args.tail) > 0 ? Math.floor(Number(args.tail)) : null;
    let since = 0;
    if (args.since != null && String(args.since).trim()) {
      const raw = String(args.since).trim();
      since = /^\d+(\.\d+)?$/.test(raw) ? Number(raw) : Date.parse(raw) / 1000;
      if (!Number.isFinite(since)) return textResult(`since must be an ISO time or Unix seconds, not '${raw}'.`, true);
    }
    if (args.errors_only !== true && !since) {
      const full = await forward(TOOL, rest);
      if (full.isError || !tail) return full;
      return textResult(textOf(full).split(/\r?\n/).slice(-tail).join('\n'));
    }
    // Typed lines come from a read-only execute_luau, which observe mode does not send.
    if (router.mode !== 'full') {
      const d = activity.decide({ constant: 'tools.GATEWAY_MODE', action: 'refuse', machine: t.machine, studio: t.fullId, summary: `Refused get_console_output errors_only/since on ${t.fullId}: it needs execute_luau, which observe mode does not send`, detail: { tool: 'execute_luau' } });
      return textResult(d.forAgent(), true);
    }
    const state = await studios.studioState(t.fullId);
    const datamodels = state?.available?.length ? state.available : ['Edit'];
    const types = args.errors_only === true ? (args.warnings === true ? 'warnings' : 'errors') : 'all';
    const limit = tail || PLAYTESTS_CONSOLE_LINE_LIMIT;
    const timeoutMs = /** @type {number} */ (rules.get('health.callTimeoutMs', { machine: t.machine }));
    /** @type {{t: number, text: string}[]} */
    const lines = [];
    for (const datamodel of datamodels) {
      const read = await studios.callStudio(t.fullId, 'execute_luau', { datamodel_type: datamodel, code: logLuau({ types, since, limit }) }, timeoutMs);
      if ('error' in read) { lines.push({ t: 0, text: `[${datamodel}] could not read its log: ${read.error.slice(0, PLAYTESTS_CONSOLE_READ_ERROR_MAX_CHARS)}` }); continue; }
      try {
        for (const e of JSON.parse(read.text)) lines.push({ t: e.t, text: `[${datamodel} ${e.k} ${new Date(e.t * 1000).toISOString().slice(...TIME_OF_DAY)}] ${e.m}` });
      } catch { /* not JSON: nothing to add */ }
    }
    lines.sort((a, b) => a.t - b.t);
    if (args.errors_only === true && !since && datamodels.length === 1 && datamodels[0] === 'Edit') {
      const full = await forward(TOOL, rest);
      if (!full.isError) {
        const pattern = args.warnings === true ? ERRORS_OR_WARNINGS : ERRORS;
        for (const line of textOf(full).split(/\r?\n/)) if (pattern.test(line)) lines.push({ t: Infinity, text: `[Console] ${line}` });
      }
    }
    const shown = lines.slice(-limit).map((l) => l.text);
    return textResult(shown.length ? shown.join('\n') : fill('No {what} in {where}{since}.', { what: types === 'all' ? 'output' : types, where: datamodels.join(', '), since: since ? ` since ${new Date(since * 1000).toISOString()}` : '' }));
  }

  return { getConsoleOutput };
}
