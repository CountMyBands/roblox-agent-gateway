// @ts-check
// What v3 records about a test copy. Test copies themselves are not built
// yet; this fixes the record now so the Devices map and Activity can name
// each copy by its purpose (the user, 2026-12-04) instead of "Test copy".
// Note: the router strips intent from the arguments it forwards, so
// open_test_copy must take the purpose from the raw call (router.call's
// rawArgs) before that.
import { TEST_COPIES_PURPOSE_MAX_CHARS } from '../constants/testCopies.js';

/**
 * @typedef {object} TestCopy
 * @property {string} target       target_studio_id once its Studio is listed, e.g. 'agent:1a2b'
 * @property {string} machine      where it runs (see playtestPick.js)
 * @property {string} file         the copy's place file on that machine
 * @property {number} [pid]        the Studio process, for closing exactly this copy
 * @property {string} [placeId]    the game it copies, when known
 * @property {string} [project]    the Rojo project merged into it, if any
 * @property {string|null} purpose what it is for: the agent's purpose/label, else the call's intent; null if neither was given
 * @property {'test'|'reference'} [kind] 'reference' for a copy of a place file that isn't its project's (TEST_COPIES_REFERENCE_COPIES)
 * @property {string|null} [reference] a reference copy's name, from its place file
 * @property {string} [run]        the run_playtest run it is for (its id), when a run opened it
 * @property {string} openedAt     ISO time
 * @property {string} lastUsedAt   ISO time of the last call on it (TEST_COPIES_TOUCH_ON_EVERY_CALL)
 */

/**
 * @typedef {object} PlaySession  one window of a multi-client test running now, its server or a client
 * @property {string} machine
 * @property {string} role          'server', 'client' or 'unknown'
 * @property {string|null} parent   the window the test was started from: a test copy, or any other Studio
 * @property {string|null} [parentName]
 */

/**
 * The server and client windows among the studios feature's rows (snapshot()), as heldRows and the test copies count them.
 * @param {{machine: string, playSession?: *}[]} rows @returns {PlaySession[]}
 */
export const playSessionsOf = (rows) => rows.filter((s) => s.playSession).map((s) => ({
  machine: s.machine, role: s.playSession.role, parent: s.playSession.parentTestCopy || s.playSession.parentStudioId || null, parentName: s.playSession.parentName ?? null,
}));

/**
 * A copy's purpose: an explicit `purpose` (or run_playtest's `label`)
 * argument, else the call's `intent`, on one line and cut to
 * TEST_COPIES_PURPOSE_MAX_CHARS. Null when the call gave none of them.
 * @param {Record<string, *>|null|undefined} args the tool call's arguments, intent included
 * @param {number} [max] longest purpose kept, in characters
 * @returns {string|null}
 */
export function purposeFrom(args, max = TEST_COPIES_PURPOSE_MAX_CHARS) {
  for (const key of ['purpose', 'label', 'intent']) {
    const v = args?.[key];
    if (typeof v !== 'string') continue;
    const text = v.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
  }
  return null;
}

/**
 * The slots a multiplayer test takes beside its copy's own (TEST_COPIES_COUNT_PLAY_PROCESSES): a test takes one per Studio
 * that plays, its server and each client, and its copy's Edit window, idle meanwhile, is not one more. So with the copy's
 * own slot a server and two clients are three. held: room kept for Studios that have not started yet (Room.weight less one).
 * @param {number} studios its server and clients running now @param {number} [held]
 */
export const testExtraSlots = (studios, held = 0) => Math.max(0, held, studios - 1);

/**
 * What holds a machine's test-copy room, in words for agents and the activity list: "N open, N starting, N more for a
 * multiplayer test's server and players". Copies still starting and a multi-client test's server and players take room
 * under testCopies.maxPerMachine as open copies do, so a "full" answer names them (the user saw Devices count fewer than
 * agents were told were in use).
 * @param {{open: number, starting: number, players: number, other?: number, waiting?: number, blender?: number}} held other: test-copy Studios with no copy of the gateway's;
 *   waiting: run_playtest shares the test copies' room has not taken yet (no Studio); blender: slots Blender jobs take (blender.slots)
 */
export function inUseText({ open, starting, players, other = 0, waiting = 0, blender = 0 }) {
  return [
    open > 0 && `${open} open`,
    starting > 0 && `${starting} starting`,
    waiting > 0 && `${waiting} waiting for room`,
    // "more": the copy the test runs in is counted under open or starting already.
    players > 0 && `${players}${open + starting > 0 ? ' more' : ''} for a multiplayer test's server and players`,
    other > 0 && `${other} left open with no copy of the gateway's`,
    blender > 0 && `${blender} for Blender`,
  ].filter(Boolean).join(', ');
}

/** What holds a machine's slots behind its count, or nothing when that is not known. @param {string} text inUseText's */
export const inBrackets = (text) => (text ? ` (${text})` : '');

/**
 * Devices rows for run_playtest's copy shares (its holds): a share still starting before the test copies list it
 * ("Starting", one slot), and the room a multi-client copy keeps for its server and players ("players", weight - 1
 * slots), so a machine's "N of M" and its rows count what agents are told is in use. A share's copy already listed
 * (being made or open, with the share's run on its machine) is not listed again. A share still waiting for the test copies'
 * room (not claimed) holds no Studio and no room there yet: it is in the queue, never a row or in the count.
 * A test running now that no share holds room for (an agent started it in its copy, or a Studio that is no test copy did)
 * has its "players" row too, from its windows (sessions).
 * @param {{id: string, machine: string|null, run: string, project: string, purpose: string, target: string|null, weight: number, clients?: number, since: string, claimed?: boolean}[]} holds
 * @param {{target?: string, machine: string, run?: string, kind?: string, project?: string, purpose?: string|null, openedAt?: string, lastUsedAt?: string}[]} copies the test copies listed now (open and being made)
 * @param {PlaySession[]} [sessions] the server and client windows of tests running now
 * @returns {Record<string, *>[]} rows shaped as test copies, each with slots: the room it takes; a "players" row's players:
 *   the test's clients; copyOf: the window it runs from (ofRun: its run, while its copy has no window yet)
 */
export function heldRows(holds, copies, sessions = []) {
  /** @type {Map<string, PlaySession[]>} the window a test was started from -> its server and clients */
  const tests = new Map();
  for (const s of sessions) if (s.parent) tests.set(s.parent, [...(tests.get(s.parent) ?? []), s]);
  const clientsOf = (/** @type {PlaySession[]} */ list) => list.filter((s) => s.role !== 'server').length;
  const targets = new Set(holds.map((h) => h.target).filter(Boolean));
  /** @type {Map<string, number>} machine|run -> that run's copies listed there with no share of theirs told yet */
  const spare = new Map();
  for (const c of copies) {
    if (!c.run || c.kind === 'reference' || (c.target && targets.has(c.target))) continue;
    const key = `${c.machine}|${c.run}`;
    spare.set(key, (spare.get(key) ?? 0) + 1);
  }
  /** @type {Record<string, *>[]} */
  const out = [];
  for (const h of holds) {
    if (!h.machine || (!h.target && !h.claimed)) continue;
    const base = { target: '', machine: h.machine, file: '', project: h.project, purpose: h.purpose, kind: 'test', openedAt: h.since, lastUsedAt: h.since };
    if (!h.target) {
      const key = `${h.machine}|${h.run}`;
      const n = spare.get(key) ?? 0;
      if (n > 0) spare.set(key, n - 1);
      else out.push({ ...base, heldId: `${h.id}:copy`, state: 'starting', slots: 1, ...(h.run ? { run: h.run } : {}) });
    }
    const running = (h.target && tests.get(h.target)) || [];
    if (h.target) tests.delete(h.target);
    const slots = testExtraSlots(running.length, h.weight - 1);
    if (slots > 0) out.push({ ...base, heldId: `${h.id}:players`, state: 'players', players: Math.max(clientsOf(running), h.clients ?? h.weight - 1), slots, ...(h.target ? { copyOf: h.target } : { ofRun: h.run }) });
  }
  for (const [parent, running] of tests) {
    const copy = copies.find((c) => c.target === parent);
    // A Studio that is no test copy has no slot of its own: its test takes one for every Studio.
    const slots = copy ? testExtraSlots(running.length) : running.length;
    if (slots < 1) continue;
    out.push({
      target: '', machine: running[0].machine, file: '', project: copy?.project, purpose: copy ? copy.purpose ?? null : running[0].parentName ?? null, kind: 'test',
      openedAt: copy?.openedAt ?? '', lastUsedAt: copy?.lastUsedAt ?? '', heldId: `${parent}:players`, state: 'players', players: clientsOf(running), slots, copyOf: parent,
    });
  }
  return out;
}
