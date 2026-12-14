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
import { createPublishBuild } from './publishBuild.js';
import { createPlaceMerge } from './placeMerge.js';
import { reply } from '../launch/index.js';
import { createModeGuard } from '../launch/observe.js';
import { TEST_COPIES_FIRST_SWEEP_MS, TEST_COPIES_ROOM_WAIT_MS, TEST_COPIES_SWEEP_MS } from '../../constants/testCopies.js';

const SECOND = 1000; // not-a-rule: unit

/**
 * @typedef {import('./copies.js').TestCopiesDeps & {
 *   launch: {launcher: import('../launch/launcher.js').Launcher, hostFor: *, studios: import('../launch/studios.js').StudioAccess, attach: (o: {testCopies: *}) => void, guard?: import('../launch/observe.js').ModeGuard, windowClosed?: (targetStudioId: string) => void,
 *     publisher?: import('../launch/publish.js').Publisher|null, findUniverse?: (placeId: number) => Promise<number|null>},
 *   exportBuild?: typeof import('./buildSource.js').exportBuild,
 *   placeMerge?: import('./placeMerge.js').PlaceMerge, readTree?: typeof import('./placeMerge.js').readTree,
 *   toolRun?: import('./placeMerge.js').Run,
 *   rojoServers?: (import('./publishBuild.js').BuildServers & {rojoCommand?: () => string})|null,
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
  // publish_place: a pushed commit built with Rojo, merged into the place's current version with Lune on the hub, and
  // published to a place on Places agents can publish.
  const publishing = createPublishBuild({
    rules, activity, dataDir, copies,
    // The Rojo feature's project store (rojo.servers): deps.projects is only its find/list view, with no build servers.
    servers: () => deps.rojoServers ?? null,
    merger: deps.placeMerge ?? createPlaceMerge({ rojo: () => deps.rojoServers?.rojoCommand?.() ?? 'rojo', ...(deps.toolRun ? { run: deps.toolRun } : {}) }),
    publisher: () => launch.publisher ?? null,
    universeOf: async (placeId) => (launch.findUniverse ? launch.findUniverse(placeId) : null),
    ...(deps.exportBuild ? { exportBuild: deps.exportBuild } : {}),
    ...(deps.readTree ? { readTree: deps.readTree } : {}),
    ...(ctx.now ? { now: ctx.now } : {}),
  });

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
          project: { type: 'string', description: 'Rojo project id, name or folder/name label, from rojo_projects.' },
          purpose: { type: 'string', description: 'What this copy is for, in a few words (e.g. "Edge cleanup verify"); names the copy for the user. Default: your intent.' },
          machine: { type: 'string', description: 'Machine to playtest on. Default: one the user allows playtests on (see the server instructions). Leave it out.' },
          place_id: { type: 'integer', minimum: 1, description: "Published place to snapshot. Default: the project's servePlaceIds, if it names one." },
          place_file: { type: 'string', description: "Instead of downloading: absolute .rbxl/.rbxlx path on the hub PC. A file that isn't one of the project's own places opens as a reference copy, named after the file." },
          open: { type: 'boolean', description: 'Open it in Studio. Default true.' },
          wait_seconds: { type: 'number', description: `Seconds to wait for the window to connect, as open_place. With ticket: seconds to wait for that copy (default ${TEST_COPIES_ROOM_WAIT_MS / SECOND}).` },
          ticket: { type: 'string', description: 'Instead of a new copy: the ticket an earlier call answered while every machine was full. Waits for that copy and answers it, or its place in line.' },
          release: { type: 'boolean', description: 'With ticket: give up its place in line.' },
          harness: { type: 'boolean', description: "Also write the game's PlayTest harness (Server, Client, Runner) and its units and suites from the repo on disk into the copy, as run_playtest does, for a playtest you drive by hand. Default false." },
        },
        required: ['project'],
        additionalProperties: false,
      },
      readOnly: false,
      /** @param {Record<string, *>} args @param {{intent?: string, rawArgs?: Record<string, *>}} [callCtx] */
      async handler(args, callCtx) { return reply(await copies.openForAgent(args ?? {}, callCtx ?? {})); },
    }, {
      name: 'sync_test_copy',
      description: "Only for your own test copy (from open_test_copy or run_playtest): syncs its game's Rojo project into it again from the repo files on disk now, the same as a Rojo sync (every instance the project maps, changes and removals), with no live Rojo connection and no lease. Use it after you change code, instead of opening a new copy. It refuses every other Studio, the user's own included even with the same place open, and a copy of a place its project does not serve. Answers the repo's commit, its uncommitted-file count and the seconds taken. Like a Rojo sync it removes what the project's folders no longer have, so a harness written by hand may need writing again.",
      inputSchema: {
        type: 'object',
        properties: {
          target_studio_id: { type: 'string', description: 'Your test copy: opened.target_studio_id from open_test_copy, or a run_playtest copy.' },
        },
        required: ['target_studio_id'],
        additionalProperties: false,
      },
      readOnly: false,
      /** @param {Record<string, *>} args */
      async handler(args) { return reply(await copies.syncCopy(args ?? {})); },
    }, {
      name: 'publish_place',
      description: "Publishes one pushed commit of a game as its place's live version, so people can play that build on Roblox. Only for a place the user listed in Settings › Uploads & screening › Places agents can publish (no approval card: the list is the approval); any other place is refused. It builds exactly that commit, never the folder on disk: the commit must be on the repo's default branch (pushed), symlinks into other repos come from the pushed tip of the branch each of those repos has checked out (or linked_commits), and git-ignored folders the project names (Packages) come from the project's folder and are listed. On the hub, with no Studio: the place's current version is downloaded, the commit is built with Rojo and merged into it with Lune the way a Rojo sync would (only the Rojo-managed trees change; maps, terrain, lighting and everything else stay), and the merged file is posted with the Publish key. It refuses, naming what, when the place's code differs from the commit publish_place last published there (someone published outside git), or when the merge would remove more than the commit removes (the answer's unexplained_removals). Where Lune can't write part of the place (newer terrain content data, a custom AcousticAbsorption), it publishes anyway and the answer's lost names exactly what, on which instances; a dry run lists the same, and History records it. Answers the change list (scripts added, changed and removed by path), the drift check, the bytes, the version before and after, and timings. Roblox takes no version notes, so build_label and the commits go in History. Publishes to one place run one at a time; a failure is reported, never retried. dry_run: true builds everything and stops right before the post.",
      inputSchema: {
        type: 'object',
        properties: {
          project: { type: 'string', description: 'Rojo project id, name or folder/name label, from rojo_projects.' },
          commit: { type: 'string', description: "The pushed commit's sha to publish." },
          build_label: { type: 'string', description: 'A short name for the build, such as its build number; shown in History and the answer.' },
          place_id: { type: 'integer', minimum: 1, description: "The place to publish to. Default: the project's servePlaceIds, if it names one." },
          linked_commits: { type: 'object', additionalProperties: { type: 'string' }, description: "Pin a linked repo (one the game's symlinks lead into) to a commit, by its path beside the game's repo or its folder name, e.g. { \"SharedLib\": \"<sha>\" }. Default: the pushed tip of the branch that repo has checked out." },
          dry_run: { type: 'boolean', description: 'Do everything up to the post (download, build, merge, every check), then stop: answers the change list, drift check, file size, commit and target. Default false.' },
          accept_removals: { type: 'array', items: { type: 'string' }, description: "Only a list the user approved after seeing a refused dry run: that dry run's unexplained_removals, exactly (each entry as often as listed, nothing added or left out, no wildcard). The publish then deletes those instances from the place; if this build's unexplained removals differ in any way, it refuses and names the difference. The answer and History say what was accepted. Default: none (any removal no earlier publish explains is refused)." },
        },
        required: ['project', 'commit'],
        additionalProperties: false,
      },
      readOnly: false,
      /** @param {Record<string, *>} args @param {{session?: string}} [callCtx] */
      async handler(args, callCtx) { return reply(await publishing.publish(args ?? {}, { session: callCtx?.session })); },
    }],
    copies,
    publishing,
    /** One sweep now (the timer's work). */
    sweep,
    start() {
      if (timer) return;
      stopping = false;
      // GATEWAY_MODE: no sweep timers while the gateway only watches (each sweep would refuse anyway).
      if (guard.blocked('sweep', { summary: 'Did not start the test-copy sweeps (idle, unresponsive or stray Studios are left open and their files kept): observe mode' })) return;
      timer = setInterval(() => { void sweep(); }, TEST_COPIES_SWEEP_MS);
      timer.unref?.();
      first = setTimeout(() => { void sweep(); }, TEST_COPIES_FIRST_SWEEP_MS);
      first.unref?.();
    },
    stop() {
      stopping = true;
      if (timer) clearInterval(timer);
      if (first) clearTimeout(first);
      timer = null;
      first = null;
    },
  };
}
