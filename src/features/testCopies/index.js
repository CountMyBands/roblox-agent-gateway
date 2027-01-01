// @ts-check
// The test-copies feature: open_test_copy, the sweeps that close copies
// agents left behind, and the list of copies (each with its purpose) that the
// Devices map draws. See README.md for the list's interface.
//
// Needs the launch feature (deps.launch): copies are opened through its
// launcher, and close_studio closes copies through this feature, so creating
// it attaches itself to the launch feature.
// v2: lib/test-copies.js; server.js:2830-2878, 2896-2933, 3037-3047.
import { createTestCopies } from './copies.js';
import { reply } from '../launch/index.js';
import { refSchema } from '../scripted/gitRefs.js';
import { createModeGuard } from '../launch/observe.js';
import { TEST_COPIES_FIRST_SWEEP_MS, TEST_COPIES_ROOM_WAIT_MS, TEST_COPIES_SWEEP_MS } from '../../constants/testCopies.js';

const SECOND = 1000; // not-a-rule: unit

/**
 * @typedef {import('./copies.js').TestCopiesDeps & {
 *   launch: {launcher: import('../launch/launcher.js').Launcher, hostFor: *, studios: import('../launch/studios.js').StudioAccess, attach: (o: {testCopies: *}) => void, guard?: import('../launch/observe.js').ModeGuard, windowClosed?: (targetStudioId: string) => void},
 *   signIn?: import('../signIn/watch.js').SignInWatch|null,
 * }} Deps
 */

/**
 * @param {{rules: import('../../rules/registry.js').Registry, activity: import('../../core/activity.js').Activity, router: *, dataDir: string, now?: () => number, deps: Deps}} ctx
 */
export function createFeature(ctx) {
  const { rules, activity, router, dataDir, deps } = ctx;
  const { launch } = deps;
  // GATEWAY_MODE: the launch feature's guard (one Decision per kind of skip across both features).
  const guard = launch.guard ?? createModeGuard({ router, activity });
  const copies = createTestCopies({
    rules, activity, router, dataDir, launcher: launch.launcher, hostFor: launch.hostFor, studios: launch.studios, guard,
    signIn: deps.signIn ?? null, now: ctx.now, deps, onClosed: (id) => launch.windowClosed?.(id),
  });
  launch.attach({ testCopies: copies });

  /** @type {NodeJS.Timeout|null} */
  let timer = null;
  /** @type {NodeJS.Timeout|null} */
  let first = null;
  let sweeping = false;
  // Set by stop(): a sweep due while the gateway shuts down asks stopped backends, which would start them again (v2: draining).
  let stopping = false;
  const sweep = async () => {
    if (sweeping || stopping) return;
    sweeping = true;
    try { await copies.sweep(); } catch (e) {
      activity.event({ type: 'test-copy', message: `closing unused test copies failed: ${e instanceof Error ? e.message : e}` });
    } finally { sweeping = false; }
  };

  return {
    name: 'testCopies',
    tools: [{
      name: 'open_test_copy',
      description: "For playtests (Play, run_playtest), and for a reference place file you need in Play (place_file; it opens as a reference copy): to view, read, capture or export a place without Play, use open_place. Opens your own Studio copy of the game to playtest in: the place's latest saved version, opened on machine via open_place. The gateway first saves the hub Studios that have the place open, so the copy holds the code Rojo has synced into the place. Keep your code in the main repo checkout that Rojo serves, and let the sync reach Studio before you open a copy. Playtest it as usual with opened.target_studio_id. To test changed code, sync it into the copy with sync_test_copy (or close it and open a new one). It is a local file (PlaceId 0): edits reach neither the place nor the repo, and DataStores, teleports and asset uploads fail. Close it with close_studio as soon as you are done. Machines cap open copies: on a full machine it waits up to a minute, then answers a ticket that keeps your place in line; collect it with open_test_copy { ticket }.",
      inputSchema: {
        type: 'object',
        properties: {
          project: { type: 'string', description: 'Rojo project id, name or folder/name label, from rojo_projects. Leave it out for a place_file that belongs to no project: never name an unrelated one.' },
          purpose: { type: 'string', description: 'What this copy is for, in a few words (e.g. "Edge cleanup verify"); names the copy for the user. Default: your intent.' },
          machine: { type: 'string', description: 'Machine to playtest on. Default: one the user allows playtests on (see the server instructions). Leave it out.' },
          place_id: { type: 'integer', minimum: 1, description: "Published place to snapshot. Default: the project's servePlaceIds, if it names one." },
          place_file: { type: 'string', description: "Instead of downloading: full .rbxl/.rbxlx path on the PC you run on. A file that isn't one of the project's own places opens as a reference copy, named after the file; so does any file when project is left out." },
          open: { type: 'boolean', description: 'Open it in Studio. Default true.' },
          wait_seconds: { type: 'number', description: `Seconds to wait for the window to connect, as open_place. With ticket: seconds to wait for that copy (default ${TEST_COPIES_ROOM_WAIT_MS / SECOND}).` },
          ticket: { type: 'string', description: 'Instead of a new copy: the ticket an earlier call answered while every machine was full. Waits for that copy and answers it, or its place in line.' },
          release: { type: 'boolean', description: 'With ticket: give up its place in line.' },
          ...refSchema("Put a branch, pull request or commit of the project in the copy instead of the project folder's code."),
          harness: { type: 'boolean', description: "Also write the game's PlayTest harness (Server, Client, Runner) and its units and suites from the repo on disk into the copy, as run_playtest does, for a playtest you drive by hand. Default false." },
        },
        additionalProperties: false,
      },
      readOnly: false,
      /** @param {Record<string, *>} args @param {{intent?: string, rawArgs?: Record<string, *>, files?: import('../../core/callerFiles.js').CallFiles}} [callCtx] */
      async handler(args, callCtx) { return reply(await copies.openForAgent(copies.withProject(args ?? {}, callCtx?.files?.device ?? null), callCtx ?? {})); },
    }, {
      name: 'sync_test_copy',
      description: "Only for your own test copy (from open_test_copy or run_playtest): syncs its game's Rojo project into it again from the repo files on disk now, the same as a Rojo sync (every instance the project maps, changes and removals), with no live Rojo connection and no lease. Use it after you change code, instead of opening a new copy. It refuses every other Studio, the user's own included even with the same place open, and a copy of a place its project does not serve. Answers the repo's commit, its uncommitted-file count and the seconds taken. Like a Rojo sync it removes what the project's folders no longer have, so a harness written by hand may need writing again.",
      inputSchema: {
        type: 'object',
        properties: {
          target_studio_id: { type: 'string', description: 'Your test copy: opened.target_studio_id from open_test_copy, or a run_playtest copy.' },
          ...refSchema('Sync a branch, pull request or commit of the project in instead of the repo files on disk.'),
        },
        required: ['target_studio_id'],
        additionalProperties: false,
      },
      readOnly: false,
      /** @param {Record<string, *>} args @param {{files?: import('../../core/callerFiles.js').CallFiles}} [callCtx] */
      async handler(args, callCtx) { return reply(await copies.syncCopy(args ?? {}, callCtx ?? {})); },
    }],
    copies,
    /** One sweep now (the timer's work). */
    sweep,
    start() {
      if (timer) return;
      stopping = false;
      // GATEWAY_MODE: no sweep timers while the gateway only watches (each sweep would refuse anyway).
      if (guard.blocked('sweep', { summary: 'Did not start the test-copy sweeps (idle, unresponsive or stray Studios are left open and their files kept): observe mode' })) return;
      // Before the server listens: a ticket from before the restart is known when its agent asks, and keeps its place.
      copies.carryOnTickets();
      timer = setInterval(() => { void sweep(); }, TEST_COPIES_SWEEP_MS);
      timer.unref?.();
      first = setTimeout(() => { void sweep(); }, TEST_COPIES_FIRST_SWEEP_MS);
      first.unref?.();
    },
    stop() {
      stopping = true;
      copies.stopTickets();
      if (timer) clearInterval(timer);
      if (first) clearTimeout(first);
      timer = null;
      first = null;
    },
  };
}
