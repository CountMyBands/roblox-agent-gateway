// @ts-check
// Whether a copy holds exactly the run's code (scriptList.js has the list, luau/check-sources.luau looks):
//
//   beforePlay  in Edit, once the code, the run's overrides and its tests are in and no sync is connected: what the live
//               project folder had put in the place and the run's code has not is taken out, then every script is compared. One that is missing, different or extra stops the copy, and so does one only the place has
//               that is not on the project's list of those (placeScripts.js).
//   inPlay      once a solo Play has booted: the copy's server and its client each compare the scripts they have.
//   gate        the same in a multi-client test, whose server waits for it before the suites (multi-server.luau): its
//               server and every client, each in its own Studio.
//
// In Play a side is asked only about what it has. Server-only code never reaches a client, and a game may remove scripts
// as it boots: those are counted by service in the answer, never passed over. The mark the Edit check left on the copy
// must be there too: it says this Play came from the copy that was checked.
//
// A copy that does not hold the run's code is a delivery fault (deliveryFault on the error): the share gets a fresh copy.
// A script the project's list does not have is not: it is saved in the place, so every copy has it, and it is the caller's.
import {
  PLAYTESTS_SCRIPTED_BOOT_TIMEOUT_MS, PLAYTESTS_SCRIPTED_LIVE_FOLDER_UNREAD_TEXT, PLAYTESTS_SCRIPTED_MULTI_CLIENT_EXIT_POLL_MS, PLAYTESTS_SCRIPTED_PLACE_SCRIPTS_UNLISTED_TEXT, PLAYTESTS_SCRIPTED_POLL_TIMEOUT_MS, PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES,
  PLAYTESTS_SCRIPTED_POLL_TRANSIENT_WAIT_MS, PLAYTESTS_SCRIPTED_QUOTE_CHARS, PLAYTESTS_SCRIPTED_SEND_TIMEOUT_MS, PLAYTESTS_SCRIPTED_SOURCES_TIMEOUT_MS,
  PLAYTESTS_SCRIPTED_SOURCES_WAIT_SECONDS, PLAYTESTS_SCRIPTED_SOURCES_WRONG_IN_PLAY_TEXT, PLAYTESTS_SCRIPTED_SOURCES_WRONG_TEXT, PLAYTESTS_TRANSIENT_ERROR_PATTERN,
} from '../../constants/playtests.js';
import { fill } from '../../core/text.js';
import { checkSourcesLuau, codeStateLuau } from './harness.js';
import { sourceError } from './layers.js';
import { listPath, namesText, shownScript } from './scriptList.js';

/**
 * @typedef {import('./scriptList.js').ScriptList} ScriptList
 * @typedef {import('./scriptList.js').Checked} Checked
 * @typedef {{text: string, isError: boolean, fault?: string}} Answer
 * @typedef {{list: ScriptList, stamp: string, placeFile: string, live?: () => Promise<{scripts: Iterable<string>, problem: string|null}>, settings?: ((target: string, side: string, datamodel: 'Edit'|'Server'|'Client') => Promise<void>)|null}} Wanted
 *   the copy's list, the mark a copy that holds it gets, the name of the project's list of place-only scripts, the scripts the live project folder has had since the run began (scriptList.js eachScript) or why they are not all known, and what throws when the settings the run set do not hold on a side
 * @typedef {{label: string, halt: () => void}} Who     the run, and what throws once it is cancelled
 * @typedef {{confirmed: number, not_there?: Record<string, number>, seconds: number}} Side
 *   confirmed: scripts this side has, each the run's; not_there: listed scripts it does not have, by service
 */

const SECOND = 1000;
const TRANSIENT_ERROR = new RegExp(PLAYTESTS_TRANSIENT_ERROR_PATTERN, 'i');

/** An error saying a copy did not get the run's code. @param {string} message @param {string} [fault] */
export const deliveryError = (message, fault = 'gateway') => Object.assign(new Error(message), { fault, deliveryFault: true });

/** What is wrong with a side's scripts, or null. @param {ScriptList} list @param {Checked} c @param {string|null} stamp the mark it must carry (in Play) */
export function wrongWith(list, c, stamp) {
  const some = /** @type {const} */ ([['different', c.Different], ['unreadable', c.Unreadable], ...(stamp === null ? [['missing', c.Missing], ['extra', c.Extra]] : [])]);
  const what = some.filter(([, s]) => s.Count > 0).map(([word, s]) => `${s.Count} ${word}: ${list.named(s)}`);
  if (stamp !== null && c.Stamp !== stamp) what.push('it does not come from the copy that was checked');
  return what.length ? what.join('; ') : c.Ok || c.Unlisted.Count > 0 ? null : 'its scripts could not be compared';
}

/** @param {Checked} c @returns {Side} */
const sideOf = (c) => ({ confirmed: c.Matched, ...(Object.keys(c.Away ?? {}).length ? { not_there: c.Away } : {}), seconds: c.Seconds });

/**
 * @param {{
 *   luau: (target: string, code: string, datamodel: 'Edit'|'Server'|'Client', timeoutMs: number) => Promise<Answer>, callFault: (r: Answer) => string|null, lostError: (r: Answer) => Error|null,
 *   activity: import('../../core/activity.js').Activity, now: () => number, sleep: (ms: number) => Promise<void>,
 *   listStudios: () => (() => Promise<{studios: {target_studio_id: string, playSessions?: {target_studio_id: string, role: string}[]}[]}>)|undefined,
 * }} o  lostError: the error of a copy that stopped answering in Play, or null when it still answers
 */
export function createCodeCheck({ luau, callFault, lostError, activity, now, sleep, listStudios }) {
  /**
   * One side's comparison. A call Studio could not answer just now is made again, as the run's other calls are.
   * @param {string} target @param {'Edit'|'Server'|'Client'} datamodel @param {Wanted} wanted @param {Who} who @param {string} [liveOnly] list.liveOnly()
   * @returns {Promise<Checked>}
   */
  async function look(target, datamodel, { list, stamp }, { label, halt }, liveOnly) {
    const { Server = [], Client = [] } = list.harness();
    const code = checkSourcesLuau({ play: datamodel !== 'Edit', list: list.encoded(), harness: { Server: listPath(Server), Client: listPath(Client) }, stamp, placeScripts: list.placeScripts(), liveOnly });
    for (let hiccups = 0; ; hiccups++) {
      halt();
      const r = await luau(target, code, datamodel, PLAYTESTS_SCRIPTED_SOURCES_TIMEOUT_MS);
      const said = r.text.split('\n')[0].slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS);
      if (r.isError && TRANSIENT_ERROR.test(r.text) && hiccups < PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES) {
        activity.decide({
          constant: 'playtests.PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES', action: 'other', machine: target.slice(0, Math.max(0, target.indexOf(':'))), studio: target,
          summary: `${label}: ${target} did not answer the code check (${said}); asking again in ${Math.round(PLAYTESTS_SCRIPTED_POLL_TRANSIENT_WAIT_MS / SECOND)} s (${hiccups + 1} of at most ${PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES})`,
          detail: { step: 'code check', datamodel, hiccups: hiccups + 1 },
        });
        await sleep(PLAYTESTS_SCRIPTED_POLL_TRANSIENT_WAIT_MS);
        continue;
      }
      // Before Play nothing has run yet: a copy lost then never got as far as holding the run's code, a delivery fault too.
      if (r.isError) throw (datamodel === 'Edit' ? null : lostError(r)) ?? deliveryError(`${datamodel === 'Edit' ? 'the copy' : `the ${datamodel.toLowerCase()}`} could not say which code it has: ${said}`, callFault(r) ?? 'gateway');
      try { return JSON.parse(r.text); } catch { throw deliveryError(`the code check's answer could not be read: ${said}`); }
    }
  }

  /** @param {string} target @param {string} side for people @param {'Server'|'Client'} datamodel @param {Wanted} wanted @param {Who} who @returns {Promise<Side>} */
  async function confirm(target, side, datamodel, wanted, who) {
    const c = await look(target, datamodel, wanted, who);
    const what = wrongWith(wanted.list, c, wanted.stamp);
    if (what) throw deliveryError(fill(PLAYTESTS_SCRIPTED_SOURCES_WRONG_IN_PLAY_TEXT, { side, what }));
    await wanted.settings?.(target, side, datamodel);
    return sideOf(c);
  }

  return {
    /** @param {string} target @param {Wanted} wanted @param {Who} who @returns {Promise<Checked>} */
    async beforePlay(target, wanted, who) {
      const live = await wanted.live?.();
      const c = await look(target, 'Edit', wanted, who, live && wanted.list.liveOnly(live.scripts));
      const what = wrongWith(wanted.list, c, null);
      if (what) throw deliveryError(fill(PLAYTESTS_SCRIPTED_SOURCES_WRONG_TEXT, { what }));
      const { Count, Names } = c.Unlisted;
      if (Count > 0) throw sourceError(fill(PLAYTESTS_SCRIPTED_PLACE_SCRIPTS_UNLISTED_TEXT, { count: `${Count} script${Count === 1 ? '' : 's'}`, file: wanted.placeFile, names: namesText(Names.map(shownScript), Count), live: live?.problem ? fill(PLAYTESTS_SCRIPTED_LIVE_FOLDER_UNREAD_TEXT, { why: live.problem }) : '' }), 'yours');
      await wanted.settings?.(target, 'the copy', 'Edit');
      return c;
    },
    /** @param {string} target @param {Wanted} wanted @param {Who} who @returns {Promise<{server: Side, clients: Side[]}>} */
    async inPlay(target, wanted, who) {
      const [server, client] = await Promise.all([confirm(target, 'the server', 'Server', wanted, who), confirm(target, 'the client', 'Client', wanted, who)]);
      return { server, clients: [client] };
    },
    /**
     * A multi-client test's check, beside the wait for its report: finds its Studios, waits until its server is ready,
     * compares every side, then lets the suites start or ends the test. Answers null when the test ended before that (it
     * never booted: its report says why, and no suite ran).
     * @param {{target: string, clients: number, wanted: Wanted, who: Who, ended: () => boolean}} o
     * @returns {Promise<{server: Side, clients: Side[]}|{error: Error}|null>}
     */
    async gate({ target, clients, wanted, who, ended }) {
      const list = listStudios();
      if (!list) return { error: deliveryError("the test's code could not be checked: the gateway has no Studio list to find its server and clients in") };
      const by = now() + PLAYTESTS_SCRIPTED_BOOT_TIMEOUT_MS + PLAYTESTS_SCRIPTED_SOURCES_WAIT_SECONDS * SECOND;
      while (!ended() && now() < by) {
        const beside = (await list().catch(() => ({ studios: [] }))).studios.find((s) => s.target_studio_id === target)?.playSessions ?? [];
        const server = beside.find((k) => k.role === 'server')?.target_studio_id;
        const players = beside.filter((k) => k.role === 'client').map((k) => k.target_studio_id);
        if (!server || players.length < clients || (await luau(server, codeStateLuau({ want: 'ready' }), 'Server', PLAYTESTS_SCRIPTED_POLL_TIMEOUT_MS)).text !== 'ready') {
          await sleep(PLAYTESTS_SCRIPTED_MULTI_CLIENT_EXIT_POLL_MS);
          continue;
        }
        /** @type {{server: Side, clients: Side[]}|{error: Error}} */
        let found;
        try {
          const [first, ...rest] = await Promise.all([confirm(server, 'the server', 'Server', wanted, who), ...players.map((p, i) => confirm(p, `client ${i + 1}`, 'Client', wanted, who))]);
          found = { server: first, clients: rest };
        } catch (e) { found = { error: /** @type {Error} */ (e) }; }
        await luau(server, codeStateLuau({ set: 'error' in found ? 'stop' : 'go' }), 'Server', PLAYTESTS_SCRIPTED_SEND_TIMEOUT_MS);
        return found;
      }
      return ended() ? null : { error: deliveryError(`the test's code could not be checked: its server and ${clients} clients were not all ready in the gateway's list in time`) };
    },
  };
}
