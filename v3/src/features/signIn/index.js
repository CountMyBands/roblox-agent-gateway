// @ts-check
// The sign-in feature: watches whether Studio is signed in on each machine
// (signIn.enabled), so open_place and open_test_copy can refuse launches into
// a signed-out machine (signIn.refuseLaunches, applied by those features) and
// the app can raise its "Sign in needed" alert. It adds no agent tools: the
// state shows in gateway_status and the dashboard through watch.summary().
// v2: lib/studio-signin.js; server.js:803-815, 2938-2942.
import path from 'node:path';
import { SignInWatch, watchedMachines } from './watch.js';
import { placeHostResolver } from '../../machines/placeHost.js';

/**
 * @typedef {object} SignInDeps
 * @property {(machine: string) => import('../../machines/placeHost.js').Reach|import('../../machines/placeHost.js').NoReach} [hostFor]
 *   the machines' place hosts; default: placeHostResolver over the router (with deps.placeHost as its maker)
 * @property {(machine: string, backend: *) => import('../../machines/placeHost.js').PlaceHost|null} [placeHost]
 * @property {(change: import('./watch.js').Change) => void} [onSignInChange]
 * @property {{machine: string, state: string, since?: *, at?: *}[]} [signInSeed]  the v2 import's sign-in records
 */

/**
 * @param {{rules: import('../../rules/registry.js').Registry, activity: import('../../core/activity.js').Activity, router: *, dataDir: string, now?: () => number, deps?: SignInDeps}} ctx
 */
export function createFeature(ctx) {
  const { rules, activity, router, dataDir, deps = {} } = ctx;
  const enabled = rules.get('signIn.enabled') === true;
  const hostFor = deps.hostFor ?? placeHostResolver({ router, rules, make: deps.placeHost });
  /** null while signIn.enabled is off (it applies at app restart): nothing is watched and no launch is refused for sign-in. */
  const watch = enabled
    ? new SignInWatch({ hostFor, machines: watchedMachines(router), activity, file: path.join(dataDir, 'sign-in.json'), now: ctx.now, onChange: deps.onSignInChange, seed: deps.signInSeed })
    : null;
  return {
    name: 'signIn',
    tools: [],
    watch,
    start() { watch?.start(); },
    stop() { watch?.stop(); },
  };
}
