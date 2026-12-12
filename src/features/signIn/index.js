// @ts-check
// The sign-in feature: always watches whether Studio is signed in on each
// machine (SIGN_IN_ENABLED), so open_place and open_test_copy can refuse launches into
// a signed-out machine (SIGN_IN_REFUSE_LAUNCHES, applied by those features) and
// the app can raise its "Sign in needed" alert. It adds no agent tools: the
// state shows in gateway_status and the dashboard through watch.summary().
// Both watches (sign-in, Studio's MCP switch) are fed by one Studio-log reader
// with one timer (logReader.js): each round reads a machine once for both.
// v2: lib/studio-signin.js; server.js:803-815, 2938-2942.
import path from 'node:path';
import { SignInWatch, watchedMachines } from './watch.js';
import { StudioMcpWatch } from './studioMcp.js';
import { StudioLogReader } from './logReader.js';
import { placeHostResolver } from '../../machines/placeHost.js';
import { SIGN_IN_REUSE_MS } from '../../constants/signIn.js';

/**
 * Whether Studio's account is the one set for a machine's playtests (playtests.robloxAccount): a user id, or a name
 * with or without its @, any case. @param {string} expected @param {string} userId @param {string|null} account its
 * name as studioMcp.js words it ("@name", "Display (@name)", or "user <id>")
 */
export function sameAccount(expected, userId, account) {
  const want = expected.trim().replace(/^@/, '').toLowerCase();
  if (!want) return true;
  if (/^\d+$/.test(want)) return want === String(userId);
  const name = /@(\w+)/.exec(String(account ?? ''))?.[1]?.toLowerCase() ?? null;
  return name === want;
}

/**
 * @typedef {object} SignInDeps
 * @property {(machine: string) => import('../../machines/placeHost.js').Reach|import('../../machines/placeHost.js').NoReach} [hostFor]
 *   the machines' place hosts; default: placeHostResolver over the router (with deps.placeHost as its maker)
 * @property {(machine: string, backend: *) => import('../../machines/placeHost.js').PlaceHost|null} [placeHost]
 * @property {(change: import('./watch.js').Change) => void} [onSignInChange]
 * @property {{machine: string, state: string, since?: *, at?: *}[]} [signInSeed]  the v2 import's sign-in records
 * @property {typeof fetch|null} [fetch]  the account-name lookup (studioMcp.js); null names accounts by id
 */

/**
 * @param {{rules: import('../../rules/registry.js').Registry, activity: import('../../core/activity.js').Activity, router: *, dataDir: string, now?: () => number, deps?: SignInDeps}} ctx
 */
export function createFeature(ctx) {
  const { rules, activity, router, dataDir, deps = {} } = ctx;
  const hostFor = deps.hostFor ?? placeHostResolver({ router, rules, make: deps.placeHost });
  // Always watched (SIGN_IN_ENABLED).
  const watch = new SignInWatch({ hostFor, machines: watchedMachines(router), activity, file: path.join(dataDir, 'sign-in.json'), now: ctx.now, onChange: deps.onSignInChange, seed: deps.signInSeed });
  // Studio's MCP server switch for the signed-in account (studioMcp.js): turned on on playtest machines, an alert elsewhere.
  const studioMcp = new StudioMcpWatch({
    hostFor, machines: watchedMachines(router), activity, file: path.join(dataDir, 'studio-mcp.json'), now: ctx.now,
    playtestMachine: (machine) => (router.playtestMachines?.() ?? []).includes(machine),
    fetch: deps.fetch !== undefined ? deps.fetch : fetch,
    // Studio MCP lists its tools only while a Studio is connected to it: a live list with tools means the switch is on.
    mcpWorks: (machine) => {
      const b = router.backends.get(machine);
      return Boolean(b && b.state === 'connected' && b.toolsFrom === 'live' && b.tools.length > 0);
    },
  });
  /**
   * playtests.robloxAccount: the account Studio runs as on a machine, against the one set for its playtests. wrong()
   * answers from the last read (sign-in rounds, SIGN_IN_STUDIO_MCP_CHECK_EVERY_MS); wrongNow() reads it first when that
   * read is older than SIGN_IN_REUSE_MS. Both answer null with no account set or none read yet.
   */
  const account = {
    /** @param {string} machine */
    expected: (machine) => String(rules.get('playtests.robloxAccount', { machine }) ?? '').trim(),
    /** @param {string} machine @returns {{account: string, expected: string, userId: string}|null} */
    wrong(machine) {
      const expected = account.expected(machine);
      const s = expected ? studioMcp.states.get(machine) : null;
      if (!s?.userId || sameAccount(expected, s.userId, s.account)) return null;
      return { account: s.account || `user ${s.userId}`, expected, userId: s.userId };
    },
    /** @param {string} machine @param {{fresh?: boolean}} [o] fresh: read now (a copy that just opened: its own log) */
    async wrongNow(machine, { fresh = false } = {}) {
      if (!account.expected(machine)) return null;
      await studioMcp.check(machine, { maxAgeMs: fresh ? 0 : SIGN_IN_REUSE_MS }).catch(() => null);
      return account.wrong(machine);
    },
  };
  // Before each launch (problemNow): the account read fresh, so a pick never trusts a read minutes old.
  watch.wrongAccountNow = (machine, o) => account.wrongNow(machine, o);
  // One timer and one read of each machine per round, for both watches.
  const reader = new StudioLogReader({ hostFor, watches: [watch, studioMcp] });
  return {
    name: 'signIn',
    tools: [],
    watch,
    studioMcp,
    account,
    reader,
    start() { reader.start(); },
    stop() { reader.stop(); watch.stop(); studioMcp.stop(); },
  };
}
