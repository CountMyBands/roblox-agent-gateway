// @ts-check
// "Test copies aren't connecting": copies that fail one after another on a
// machine (never listed in MCP, up on the Start Page, on the login dialog)
// mean something there stops every copy. After TEST_COPIES_NOT_CONNECTING_AFTER
// in a row, one alert names the machine and the likely cause; the next copy
// that connects clears it. Fed by the launcher's settled launches.
import { fill } from '../../core/text.js';
import { TEST_COPIES_NOT_CONNECTING_AFTER, TEST_COPIES_NOT_CONNECTING_AFTER_TEXT } from '../../constants/testCopies.js';

/**
 * @typedef {import('../../core/activity.js').Activity} Activity
 * @typedef {import('./launcher.js').LaunchRecord} LaunchRecord
 * @typedef {{machine: string, fails: number, cause: string|null, since: number|null, raised: boolean, keys: string[]}} Streak
 * @typedef {{id: string, sev: 'crit', text: string, cause: string|null, since: string|null}} MachineAlert
 */

const FAILED = new Set(['failed', 'open_without_mcp']);

/** The likely cause of one failed copy, in the user's words. @param {LaunchRecord} record */
export function causeOf(record) {
  if (record.signedOut) return 'Studio there is signed out';
  if (record.startPage) return 'Studio there opens on its Start Page instead of the copy';
  if (/closed before its MCP connection came up/.test(String(record.message ?? ''))) return 'Studio closes before it connects (a crash or a dialog)';
  return "they never show up in Studio MCP: Studio's MCP server may be off for the signed-in account, a dialog may be open there, or a stuck StudioMCP process holds its port (end it there, or restart that computer)";
}

/**
 * @param {{activity: Activity, now?: () => number, label?: (machine: string) => string, mcpProblem?: (machine: string) => string|null, onRaised?: (machine: string) => void}} o
 *   onRaised: told once as the alert goes up (the Studio link log takes a snapshot of that machine)
 *   mcpProblem: the MCP-setting watch's sentence while Studio's MCP server is off there (the likelier cause)
 */
export function createCopyStreaks({ activity, now = Date.now, label = (m) => m, mcpProblem = () => null, onRaised = () => {} }) {
  /** @type {Map<string, Streak>} */
  const streaks = new Map();

  /** @param {string} machine @param {Streak} s */
  const causeNow = (machine, s) => (mcpProblem(machine) ? "Studio's MCP server is off for the signed-in account" : s.cause);

  /** A launch settled: a test copy's outcome moves its machine's streak. @param {LaunchRecord} record */
  function settled(record) {
    if (!record?.testCopy || !record.launched) return;
    const machine = record.machine;
    const s = streaks.get(machine) ?? { machine, fails: 0, cause: null, since: null, raised: false, keys: [] };
    streaks.set(machine, s);
    if (record.outcome === 'connected') {
      if (s.raised) activity.event({ type: 'test-copy', machine, message: `Test copies on ${label(machine)} are connecting again` });
      streaks.set(machine, { machine, fails: 0, cause: null, since: null, raised: false, keys: [] });
      return;
    }
    if (!FAILED.has(record.outcome)) return;
    s.fails += 1;
    s.cause = causeOf(record);
    s.since ??= record.launchedAt || now();
    s.keys = [...s.keys, record.key].slice(-TEST_COPIES_NOT_CONNECTING_AFTER);
    if (s.fails >= TEST_COPIES_NOT_CONNECTING_AFTER && !s.raised) {
      s.raised = true;
      const text = fill(TEST_COPIES_NOT_CONNECTING_AFTER_TEXT, { machine: label(machine) });
      activity.decide({
        constant: 'testCopies.TEST_COPIES_NOT_CONNECTING_AFTER', action: 'other', machine,
        summary: `${text}: ${s.fails} in a row; likely cause: ${causeNow(machine, s)}`,
        agentText: `${text}. Likely cause: ${causeNow(machine, s)}. Do not open more copies there until a person fixes it; report the tests as untested.`,
        detail: { fails: s.fails, launches: s.keys },
      });
      onRaised(machine);
    }
  }

  /** The machine's alert while its streak is raised. @param {string} machine @returns {MachineAlert|null} */
  function alertOf(machine) {
    const s = streaks.get(machine);
    if (!s?.raised) return null;
    return {
      id: 'copiesNotConnecting', sev: 'crit',
      text: fill(TEST_COPIES_NOT_CONNECTING_AFTER_TEXT, { machine: label(machine) }),
      cause: causeNow(machine, s),
      since: s.since ? new Date(s.since).toISOString() : null,
    };
  }

  return { settled, alertOf, failsOn: (/** @type {string} */ machine) => streaks.get(machine)?.fails ?? 0 };
}
