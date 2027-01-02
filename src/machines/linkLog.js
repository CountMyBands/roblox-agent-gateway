// @ts-check
// The Studio link log (DATA_LOGS_STUDIO_LINK_FILE): what happened to each machine's Studio MCP server, kept on the hub
// across restarts, so a freeze can be explained afterwards. It has two kinds of line:
//   - the Activity lines about it (isLinkEntry): connected, down, restarted and why, how many tools, what the server wrote,
//     machines taken out of the playtests and put back, and Studio's MCP switch there: the account signed in, turned on,
//     off and why, could not be read;
//   - a snapshot of the machine (kind 'snapshot', linkSnapshot.js) when its server crashed, before each restart of its
//     link, and when its test copies stop connecting, with its processor and memory over the last minutes.
// Passive: the gateway never reads it back, and nothing here ever fails a caller.
import { createActivityLog } from '../core/activityLog.js';
import { errorText } from '../core/text.js';
import { DATA_LOGS_STUDIO_LINK_FILE, DATA_LOGS_STUDIO_LINK_MAX_BYTES } from '../constants/data.js';
import { HEALTH_SNAPSHOT_TIMEOUT_MS, HEALTH_SNAPSHOT_WAIT_MS } from '../constants/health.js';

/** The device-link method an app answers with its snapshot (one from before this has none). */
export const SNAPSHOT_METHOD = 'studioMcp.snapshot';

const EVENTS = new Set(['machine', 'stderr', 'health', 'sign-in']);
const DECISIONS = ['health.', 'machines.', 'testCopies.TEST_COPIES_NOT_CONNECTING_AFTER', 'playtests.takeOutFailingMachines', 'signIn.SIGN_IN_STUDIO_MCP_'];

/** Whether an Activity entry is about a machine's Studio MCP server. @param {Record<string, *>} entry */
export function isLinkEntry(entry) {
  if (entry.kind === 'event') return EVENTS.has(entry.type);
  return entry.kind === 'decision' && DECISIONS.some((name) => String(entry.constant ?? entry.rule ?? '').startsWith(name));
}

/**
 * @typedef {{id: string, remote: boolean}} Of  the machine
 * @typedef {(of: Of, why: string, lines?: string[]) => Promise<void>} TakeSnapshot
 *   lines: what its server wrote last, when the hub itself reads it. Resolves once it is taken, or after HEALTH_SNAPSHOT_WAIT_MS
 */

/**
 * @param {{
 *   dataDir: string|null, now?: () => number, waitMs?: number,
 *   local?: (() => Promise<import('./linkSnapshot.js').Snapshot>)|null,
 *   devices?: () => Pick<import('./deviceLink.js').DeviceLink, 'call'|'offers'>|null,
 *   loads?: (machine: string) => *[],
 * }} o  local: the hub's own snapshot; devices: the paired machines' link; loads: how busy a machine was lately
 */
export function createLinkLog({ dataDir, now = Date.now, waitMs = HEALTH_SNAPSHOT_WAIT_MS, local = null, devices = () => null, loads = () => [] }) {
  const log = createActivityLog({ dataDir, file: DATA_LOGS_STUDIO_LINK_FILE, match: isLinkEntry, maxBytes: DATA_LOGS_STUDIO_LINK_MAX_BYTES });
  /** @type {Map<string, Promise<void>>} a machine's snapshot being taken: a second reason meanwhile waits for the same one */
  const taking = new Map();

  /** @param {Of} of @param {string[]} lines @returns {Promise<import('./linkSnapshot.js').Snapshot>} */
  async function read({ id, remote }, lines) {
    if (!remote) return local ? { ...await local(), lines } : { lines, problem: 'the hub has nothing to take one with' };
    const link = devices();
    const offered = link?.offers(id, SNAPSHOT_METHOD);
    if (!link || !offered?.ok) return { problem: offered?.problem || 'its app is not connected' };
    return link.call(id, SNAPSHOT_METHOD, {}, { timeoutMs: HEALTH_SNAPSHOT_TIMEOUT_MS, quiet: true });
  }

  /** @type {TakeSnapshot} */
  async function snapshot(of, why, lines = []) {
    if (!log.file) return;
    let one = taking.get(of.id);
    if (!one) {
      const began = now();
      one = read(of, lines).catch((e) => /** @type {import('./linkSnapshot.js').Snapshot} */ ({ problem: errorText(e) })).then((said) => {
        // tookMs: past HEALTH_SNAPSHOT_WAIT_MS the link was restarted meanwhile, so it may show the new server.
        log.append({ kind: 'snapshot', at: new Date(began).toISOString(), machine: of.id, why, tookMs: now() - began, ...said, loads: loads(of.id) });
      }).catch(() => {}).finally(() => { taking.delete(of.id); });
      taking.set(of.id, one);
    }
    /** @type {NodeJS.Timeout|undefined} */
    let timer;
    await Promise.race([one, new Promise((resolve) => { timer = setTimeout(resolve, waitMs); })]);
    clearTimeout(timer);
  }

  return { file: log.file, record: log.record, flush: log.flush, snapshot };
}

/** @typedef {ReturnType<typeof createLinkLog>} LinkLog */
