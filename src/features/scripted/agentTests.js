// @ts-check
// A multi-client test an agent starts itself with execute_luau (StudioTestService's ExecuteMultiplayerTestAsync) starts a
// server and players on its machine as run_playtest's does, so it waits its turn the same way
// (PLAYTESTS_AGENT_TESTS_TAKE_TURN): no Studio launches meanwhile, studio.launch.gapMs after the last start, and never as
// Studio's sign-in token runs out. The agent's call is sent once, as it is, and answers as soon as Studio does.

import {
  PLAYTESTS_AGENT_TESTS_API, PLAYTESTS_AGENT_TESTS_HELD_NOTE_FROM_MS, PLAYTESTS_AGENT_TESTS_HELD_TEXT, PLAYTESTS_AGENT_TESTS_LABEL_TEXT,
  PLAYTESTS_AGENT_TESTS_SETTLE_MS, PLAYTESTS_AGENT_TESTS_TAKE_TURN, PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_POLL_MS,
  PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS, PLAYTESTS_SCRIPTED_TOKEN_START_SPREAD_MS,
} from '../../constants/playtests.js';
import { fill } from '../../core/text.js';

const SECOND = 1000;
/** Luau strings (kept) and comments (dropped), so a comment that names the API starts nothing. */
const STRINGS_AND_COMMENTS = /("(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\])*`)|--\[(=*)\[[\s\S]*?\]\2\]|--[^\n]*/g;
const STARTS = new RegExp(`\\b${PLAYTESTS_AGENT_TESTS_API}\\b`);
/** The player count when the code gives it as a number: Api(2, …), or pcall(service.Api, service, 2, …). */
const PLAYERS = new RegExp(`\\b${PLAYTESTS_AGENT_TESTS_API}\\s*(?:\\(|,\\s*[\\w.]+\\s*,)\\s*(\\d+)`);

/**
 * Whether this Luau starts a multi-client test, and with how many players when it says so in a number.
 * @param {unknown} code @returns {{players: number|null}|null}
 */
export function multiClientStart(code) {
  if (typeof code !== 'string' || !code.includes(PLAYTESTS_AGENT_TESTS_API)) return null;
  const bare = code.replace(STRINGS_AND_COMMENTS, (_all, string) => string ?? ' ');
  if (!STARTS.test(bare)) return null;
  const players = PLAYERS.exec(bare)?.[1];
  return { players: players ? Number(players) : null };
}

/**
 * @typedef {import('../../core/text.js').ToolResult} ToolResult
 * @typedef {{ok: true, pids: number[]}|{ok: false, error: string}} Children
 *
 * @param {object} o
 * @param {(machine: string, label: string) => Promise<void>} o.tokenTurn  waits while Studio's sign-in token there may run out
 * @param {<T>(machine: string, task: () => Promise<T>, label: string) => Promise<T>} o.spaced  runs task in the machine's launch window, counted as a launch there
 * @param {(target: string) => Promise<Children>} o.children  the server and players a Studio started that still run
 * @param {(ms: number) => Promise<void>} o.sleep @param {() => number} o.now
 */
export function createAgentTests({ tokenTurn, spaced, children, sleep, now }) {
  /**
   * Until the test's server and players have started: all of them when their number is known, else once no new one came
   * for PLAYTESTS_AGENT_TESTS_SETTLE_MS. Code that started nothing, or a machine that cannot list them, waits
   * PLAYTESTS_SCRIPTED_TOKEN_START_SPREAD_MS; none waits past PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS.
   * @param {string} target @param {number|null} players @param {Set<number>} before @param {() => boolean} refused Studio answered with an error
   */
  async function started(target, players, before, refused) {
    const from = now();
    let count = 0;
    let changedAt = from;
    for (;;) {
      const seen = await children(target);
      const ms = now() - from;
      if (!seen.ok) { await sleep(Math.max(0, PLAYTESTS_SCRIPTED_TOKEN_START_SPREAD_MS - ms)); return; }
      const running = seen.pids.filter((pid) => !before.has(pid)).length;
      if (running !== count) { count = running; changedAt = now(); }
      if (!count && (refused() || ms >= PLAYTESTS_SCRIPTED_TOKEN_START_SPREAD_MS)) return;
      // The server alone is not the test yet: its players start seconds after it.
      if (players !== null ? count > players : count > 1 && now() - changedAt >= PLAYTESTS_AGENT_TESTS_SETTLE_MS) return;
      if (ms >= PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS * SECOND) return;
      await sleep(PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_POLL_MS);
    }
  }

  /**
   * An agent's execute_luau: sent at once, unless it starts a multi-client test; that one is sent on its turn.
   * @param {{fullId: string, machine: string, code: unknown, signal?: AbortSignal}} call @param {() => Promise<ToolResult>} send
   * @returns {Promise<ToolResult>}
   */
  function run({ fullId, machine, code, signal }, send) {
    const test = PLAYTESTS_AGENT_TESTS_TAKE_TURN ? multiClientStart(code) : null;
    if (!test) return send();
    const label = fill(PLAYTESTS_AGENT_TESTS_LABEL_TEXT, { target: fullId });
    const askedAt = now();
    return new Promise((resolve, reject) => {
      spaced(machine, async () => {
        await tokenTurn(machine, label);
        // The agent gave up while it waited: a test nobody asks for any more is not started.
        signal?.throwIfAborted();
        const seen = await children(fullId);
        const heldMs = now() - askedAt;
        let refused = false;
        const sent = send().then((result) => {
          refused = Boolean(result?.isError);
          // The same result object: whose fault a failure was is kept by it (core/faults).
          if (result && heldMs >= PLAYTESTS_AGENT_TESTS_HELD_NOTE_FROM_MS) {
            result.content = [...(result.content ?? []), { type: 'text', text: fill(PLAYTESTS_AGENT_TESTS_HELD_TEXT, { seconds: Math.round(heldMs / SECOND), machine }) }];
          }
          return result;
        });
        sent.catch(() => { refused = true; });
        // The call may answer only when the test ends, or long before its players start: it answers when Studio does,
        // and the machine's launch window stays until they have started.
        resolve(/** @type {*} */ (sent));
        await started(fullId, test.players, new Set(seen.ok ? seen.pids : []), () => refused);
      }, label).catch(reject);
    });
  }

  return { run };
}
