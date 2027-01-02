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

/**
 * @typedef {object} SignInDeps
 * @property {(machine: string) => import('../../machines/placeHost.js').Reach|import('../../machines/placeHost.js').NoReach} [hostFor]
 *   the machines' place hosts; default: placeHostResolver over the router (with deps.placeHost as its maker)
 * @property {(machine: string, backend: *) => import('../../machines/placeHost.js').PlaceHost|null} [placeHost]
 * @property {(change: import('./watch.js').Change) => void} [onSignInChange]
 * @property {{machine: string, state: string, since?: *, at?: *}[]} [signInSeed]  the v2 import's sign-in records
 * @property {Pick<import('../studios/index.js').Studios, 'connectedListed'|'connectedNow'>} [studios]  which Studios are connected to each machine's
 *   Studio MCP (studioMcp.js); without it nobody can tell, so no switch is turned on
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
    // A Studio on Studio MCP's own list is connected to it, so its switch is on. Its tools don't say so: it lists them with no Studio connected.
    studioListed: (machine) => deps.studios?.connectedListed(machine) === true,
    studioConnected: async (machine) => deps.studios?.connectedNow(machine) ?? { connected: null, why: 'its Studios are not watched' },
  });
  // One timer and one read of each machine per round, for both watches.
  const reader = new StudioLogReader({ hostFor, watches: [watch, studioMcp] });
  return {
    name: 'signIn',
    tools: [],
    watch,
    studioMcp,
    reader,
    start() { reader.start(); },
    stop() { reader.stop(); watch.stop(); studioMcp.stop(); },
  };
}
