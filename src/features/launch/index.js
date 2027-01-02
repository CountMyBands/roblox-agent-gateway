// @ts-check
// Launching and closing Studio: open_place (launcher.js) and close_studio
// (closer.js). Other features use the
// same launcher (open_test_copy opens its copies through it) and the undo
// baselines (keepingUndoBaseline, for housekeeping that leaves undo steps).
//
// Wiring (the integrator): create the sign-in feature first and pass its
// watch as deps.signIn; create test copies with this feature's launcher, then
// call attach({testCopies}) so close_studio closes copies through it.
//
// Observe mode (GATEWAY_MODE): every place host this feature hands out is
// guarded (observe.js), so nothing launches, ends a Studio or writes a place
// file while the gateway only watches; open_place and close_studio refuse first.
// v2: lib/place-launcher.js, lib/studio-closer.js; server.js:819-826, 2455-2461, 2880-2887.
import { createCopyStreaks } from './copyStreaks.js';
import { createLauncher, realSleep, universeLookup } from './launcher.js';
import { createCloser } from './closer.js';
import { createOpenPlace } from './openPlace.js';
import { createRestarter } from './restart.js';
import { createUserActions } from './userActions.js';
import { createPublisher } from './publish.js';
import { SAVED, createBaselines } from './unsaved.js';
import { createStudioAccess, saveStatus } from './studios.js';
import { createModeGuard } from './observe.js';
import { placeHostResolver } from '../../machines/placeHost.js';
import { STUDIO_LAUNCH_CONNECT_TIMEOUT_MS, STUDIO_LAUNCH_MAX_WAIT_MS, STUDIO_LAUNCH_WAIT_MS, STUDIO_UNDO_BASELINE_WAIT_MS } from '../../constants/launches.js';

/**
 * @typedef {import('../../rules/registry.js').Registry} Registry
 * @typedef {import('../../core/activity.js').Activity} Activity
 * @typedef {import('../../core/text.js').ToolResult} ToolResult
 *
 * @typedef {object} LaunchDeps
 * @property {(machine: string, backend: *) => import('../../machines/placeHost.js').PlaceHost|null} [placeHost]  supplies a machine's place host (tests: the fake)
 * @property {(machine: string) => import('../../machines/placeHost.js').Reach|import('../../machines/placeHost.js').NoReach} [hostFor]
 * @property {import('./studios.js').StudioAccess} [studios]       default: over the router's backends
 * @property {(fullId: string) => Promise<number|null>|number|null} [placeOf]  the studios feature's probed place per window
 * @property {(fullId: string) => Promise<{pid: number}|{problem: string}>} [processOf]  the studios feature's process for a window
 *   (Close's last resort for a window that shows no place)
 * @property {(fullId: string) => Promise<{placeId: number|null, file: string|null}|null>} [processPlaceOf]  the place or file the
 *   window's Studio process shows (command line or its own log): Restart's last resort
 * @property {import('../signIn/watch.js').SignInWatch|null} [signIn]  the sign-in feature's watch (null: none, e.g. in tests)
 * @property {(placeId: number) => Promise<number|null>} [findUniverse]
 * @property {typeof fetch} [fetch]
 * @property {(ms: number, signal?: AbortSignal) => Promise<void>} [sleep]
 * @property {(fullId: string) => {state: string, label?: string}|null} [playtestHolder]  the playtests feature
 * @property {<T>(fullId: string, work: () => Promise<T>) => Promise<T>} [fromRun]  the scripted feature: work on a copy once its run_playtest run has let go of it
 * @property {(fullId: string) => Promise<{ok: boolean, error?: string}>} [stopPlay]  the playtests feature: stops Play there and waits for Edit mode
 * @property {(machine: string, since: number, pid: number) => Promise<string|null>} [startPageOf]  the studios feature: that Studio process's window, first listed after `since`, when it sits on the Start Page
 * @property {(machine: string, pid: number) => Promise<string|null>} [startPageWindowOf]  the studios feature: that Studio process's window when it sits on its Start Page
 * @property {(machine: string) => import('./openPlace.js').MachineNow} [machineNow]  who uses a machine and how much room it has
 * @property {(fullId: string) => boolean} [stillOpen]  the studios feature: that window is still open, as far as its machine's list says
 * @property {(machine: string) => string|null} [mcpCause]  why copies there can't connect, when Studio's MCP switch is the reason (signIn.studioMcp.causeOf)
 * @property {(record: import('./launcher.js').LaunchRecord) => void} [onLaunchSettled]  every launch that settled (copies-not-connecting alert, MCP-setting check)
 * @property {(fullId: string) => string|null} [windowName]  the studios feature's place name for a window (the window buttons' answers)
 * @property {(fullId: string) => {placeId?: number|null, universeId?: number|null}|null} [placeInfo]  the studios feature's place for a window (Publish)
 * @property {() => Promise<string|{apiKey: string, why?: string}>} [publishKey]  the Keys tab's Publish key, '' when none (Publish)
 * @property {import('./publish.js').Publisher|null} [publisher]  replaces the Open Cloud publisher (tests)
 * @property {(fullId: string) => {project: string, by: string}[]} [rojoSyncsOf]  the Rojo syncs a window holds (the Restart button carries them: ROJO_CONNECT_CARRY_ON_RESTART)
 * @property {(fromId: string, toId: string, held: {project: string, by: string}[]) => Promise<*>} [carrySyncs]  the Rojo feature connects them into the reopened window
 *
 * @typedef {{name: string, description: string, inputSchema: *, readOnly: boolean, hidden?: boolean, handler: (args: Record<string, *>, callCtx?: *) => Promise<ToolResult>}} FeatureTool
 */

const SECOND = 1000;

/** v2's reply: the value as JSON text and structured content. @param {Record<string, *>} value @returns {ToolResult} */
export const reply = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value, isError: !value.ok });

/**
 * @param {{rules: Registry, activity: Activity, router: *, dataDir: string, now?: () => number, deps?: LaunchDeps}} ctx
 */
export function createFeature(ctx) {
  const { rules, activity, router, dataDir, deps = {} } = ctx;
  const now = ctx.now ?? Date.now;
  const sleep = deps.sleep ?? realSleep;
  // One guard for the launch and test-copies features (GATEWAY_MODE): every host handed out refuses changes while observing.
  const guard = createModeGuard({ router, activity });
  // The machine v2's refusals name as an example ("e.g. 'win'"): this install's hub, else its first machine (P28).
  const exampleMachine = () => String(router.hubName?.() ?? router.hub?.() ?? 'machine');
  const hostFor = guard.guardHostFor(deps.hostFor ?? placeHostResolver({ router, rules, make: deps.placeHost }));
  const studios = deps.studios ?? createStudioAccess({ router, rules, placeOf: deps.placeOf });
  /** @type {import('./closer.js').TestCopiesForClose|null} */
  let testCopies = null;
  /** Who hears that a window the gateway closed is gone (the studios feature drops it from the list at once). @type {Set<(fullId: string) => void>} */
  const closedListeners = new Set();
  /** @param {string} fullId */
  const windowClosed = (fullId) => { for (const fn of closedListeners) { try { fn(fullId); } catch { /* a listener's problem is its own */ } } };

  /** @type {ReturnType<typeof createBaselines>|null} */
  let baselines = null;
  /**
   * Restarts whose window held Rojo syncs (ROJO_CONNECT_CARRY_ON_RESTART), by machine and place, until the reopened
   * window connects: then the Rojo feature connects the same projects there. Kept at most STUDIO_LAUNCH_CONNECT_TIMEOUT_MS.
   * @type {Map<string, {fromId: string, held: {project: string, by: string}[], at: number}>}
   */
  const carries = new Map();
  /** @param {string} machine @param {*} place */
  const carryKey = (machine, place) => (place?.file ? `${machine}|file:${place.file}` : `${machine}|place:${place?.place_id}`);
  /** @param {string} fromId @param {string} toId @param {{project: string, by: string}[]} held */
  const carry = (fromId, toId, held) => { void Promise.resolve(deps.carrySyncs?.(fromId, toId, held)).catch(() => {}); };
  /** A window the gateway launched connected: a restart waiting on it gets its syncs. @param {string} fullId */
  function carryTo(fullId) {
    const opened = launcher.openedAs(fullId);
    if (!opened || !carries.size) return;
    const key = carryKey(opened.machine, opened.place);
    const c = carries.get(key);
    carries.delete(key);
    if (c && now() - c.at <= STUDIO_LAUNCH_CONNECT_TIMEOUT_MS) carry(c.fromId, fullId, c.held);
  }
  const findUniverse = deps.findUniverse ?? universeLookup(deps.fetch ?? fetch);
  // TEST_COPIES_NOT_CONNECTING_AFTER: copies failing one after another on a machine raise one alert.
  const copyStreaks = createCopyStreaks({
    activity, now,
    label: (machine) => router.enabled?.().find((/** @type {*} */ b) => b.id === machine)?.label || machine,
    mcpCause: (machine) => deps.mcpCause?.(machine) ?? null,
    onRaised: (machine) => deps.onCopiesNotConnecting?.(machine),
  });
  const machineNow = deps.machineNow ?? ((machine) => ({ connected: router.backends?.get(machine)?.state === 'connected', person: false, freeBytes: null, taken: 0 }));
  const launcher = createLauncher({
    rules, activity, hostFor, studios, guard, signIn: deps.signIn ?? null, dataDir, now, sleep,
    findUniverse,
    onConnected: (fullId) => {
      void baselines?.capture(fullId);
      carryTo(fullId);
      // A restart that reopened this place is done: Devices drops its "Restarting…" row.
      const opened = launcher.openedAs(fullId);
      if (opened) userActions.reopened(opened.machine, opened.place);
    },
    startPageOf: (machine, since, pid) => deps.startPageOf?.(machine, since, pid) ?? Promise.resolve(null),
    startPageWindowOf: (machine, pid) => deps.startPageWindowOf?.(machine, pid) ?? Promise.resolve(null),
    onSettled: (record) => { copyStreaks.settled(record); userActions.launchEnded(record); deps.onLaunchSettled?.(record); },
    exampleMachine,
    processOf: deps.processOf ?? null,
    personAt: (machine) => machineNow(machine).person,
    ...(deps.stillOpen ? { stillOpen: deps.stillOpen } : {}),
  });
  baselines = createBaselines({ studios, launcher, activity });
  const openPlace = createOpenPlace({ rules, activity, router, launcher, hostFor, machineNow, now, sleep });
  const closer = createCloser({ rules, activity, studios, launcher, hostFor, guard, testCopies: () => testCopies, playtestHolder: deps.playtestHolder, now, exampleMachine, processOf: deps.processOf ?? null, onClosed: windowClosed });
  // Restarting a window the gateway opened (restart.js): the person's Restart (userActions.js).
  const restarter = createRestarter({ activity, studios, launcher, hostFor, guard, testCopies: () => testCopies, playtestHolder: deps.playtestHolder, now });
  // The user's own Save / Restart / Stop buttons on a window (userActions.js, POST /api/studio-action).
  // Publish (publish.js): the active upload account's place key, and the test copies' download of a place's latest saved version.
  const publisher = deps.publisher !== undefined ? deps.publisher : deps.publishKey ? createPublisher({
    fetch: deps.fetch ?? fetch, key: deps.publishKey,
    download: async (placeId) => {
      if (!testCopies?.downloadPlace) throw new Error('the test copies feature is not running');
      return testCopies.downloadPlace(placeId);
    },
  }) : null;
  const userActions = createUserActions({
    activity, studios, launcher, closer, restarter, testCopies: () => testCopies, windowName: deps.windowName, now, sleep,
    placeInfo: deps.placeInfo, findUniverse, publisher, processPlaceOf: deps.processPlaceOf,
    fromRun: deps.fromRun, stopPlay: deps.stopPlay,
    syncsOf: (id) => deps.rojoSyncsOf?.(id) ?? [],
    carryOnReopen: ({ fromId, machine, place, held, targetStudioId }) => {
      if (targetStudioId) carry(fromId, targetStudioId, held);
      else carries.set(carryKey(machine, place), { fromId, held, at: now() });
    },
  });

  /** @type {FeatureTool[]} */
  const tools = [
    {
      name: 'open_place',
      get description() {
        // The relaunch cooldown as All machines sets it (studio.launch.relaunchCooldownMinutes; a machine may differ).
        const minutes = Number(rules.get('studio.launch.relaunchCooldownMinutes'));
        const cooldown = minutes > 0 ? ` A launch that never connected is not retried for ${minutes} min.` : '';
        return `Open a place in Studio and wait until it connects; never open Studio any other way. Leave out machine: it picks one nobody is using, and a place that is already open is handed back. 'connected': use target_studio_id. 'starting': still loading - call again with the same arguments. 'busy': no machine is free now - try again in a few minutes. 'open_without_mcp': open but not connected (MCP off or stuck on a dialog) - stop, ask the user, never call again for that place. 'refused'/'failed': final - tell the user the message.${cooldown}`;
      },
      inputSchema: {
        type: 'object',
        properties: {
          machine: { type: 'string', description: 'Leave out. Only when the user asked for one machine: its name from list_roblox_studios.' },
          place_id: { type: 'integer', minimum: 1, description: 'Published place to open. Give this or file.' },
          universe_id: { type: 'integer', minimum: 1, description: 'Universe of place_id; looked up if omitted.' },
          file: { type: 'string', description: 'Absolute .rbxl/.rbxlx path on this PC (with machine: on that one). It opens as a copy when another machine is picked. Give this or place_id.' },
          user_asked: { type: 'string', description: "The user's own words asking for this on that machine. Needed for a PC someone is using or that does not take agents' places; never your own reason." },
          wait_seconds: { type: 'number', description: `Seconds to wait for it to connect, 0-${Math.round(STUDIO_LAUNCH_MAX_WAIT_MS / SECOND)}. Default ${Math.round(STUDIO_LAUNCH_WAIT_MS / SECOND)}.` },
        },
        additionalProperties: false,
      },
      readOnly: false,
      async handler(args, callCtx) {
        const opened = await openPlace(args ?? {}, callCtx ?? {});
        // A window that just connected is not handed over before its undo
        // baseline is taken, so an agent's first edit is never part of it.
        const id = opened.status === 'connected' ? opened.target_studio_id : null;
        const pending = id ? baselines?.pending(id) : null;
        if (pending) {
          const done = new AbortController();
          await Promise.race([pending, sleep(STUDIO_UNDO_BASELINE_WAIT_MS, done.signal)]);
          done.abort();
        }
        return reply(opened);
      },
    },
    {
      name: 'close_studio',
      description: 'Close a Studio window on any machine: your test copy as soon as you are done with it (everything done in it is thrown away), or a place you opened with open_place once you no longer need it. Closing ends the Studio process; nothing is saved. Refused while a playtest runs there, for windows the gateway did not open (the user\'s own) unless user_studio: true, and when the window has edits that may not be saved unless discard_unsaved: true. Pass either flag only when the user asked for it. unsaved_work in the answer says what was lost, if anything.',
      inputSchema: {
        type: 'object',
        properties: {
          target_studio_id: { type: 'string', description: "The window's target_studio_id, from open_test_copy, open_place or list_roblox_studios." },
          user_studio: { type: 'boolean', description: "Allow closing a window the gateway did not open (the user's own Studio). Only when the user asked you to close it." },
          discard_unsaved: { type: 'boolean', description: 'Close even if the window may have unsaved edits, throwing them away. Only when the user said to.' },
        },
        required: ['target_studio_id'],
        additionalProperties: false,
      },
      readOnly: false,
      async handler(args) { return reply(await closer.close(args ?? {})); },
    },
  ];

  return {
    name: 'launch',
    tools,
    launcher,
    copyStreaks,
    closer,
    userActions,
    baselines,
    studios,
    hostFor,
    /** GATEWAY_MODE: the test-copies feature checks the same guard, so each kind of skip is recorded once. */
    guard,
    /** A window the gateway closed (close_studio, the dashboard's Close, a test copy's close) is gone: tells every listener. */
    windowClosed,
    /** Hears every window the gateway closes (the studios feature drops it from the list at once). @param {(fullId: string) => void} fn */
    onWindowClosed(fn) { closedListeners.add(fn); return () => { closedListeners.delete(fn); }; },
    /** Lets close_studio close test copies through the test-copies feature. @param {{testCopies: import('./closer.js').TestCopiesForClose}} o */
    attach(o) { testCopies = o.testCopies; },
    /** Ends a window the gateway opened and opens the same place or copy again (restart.js), for the person's Restart; never the user's own or an unsaved one. @param {string} fullId @param {{why?: string, discardUnsaved?: boolean, userClick?: boolean}} [o] */
    restart(fullId, o) { return restarter.restart(fullId, o); },
    /** An agent's save_place answered: close_studio takes the window for saved until something changes in it. @param {string} fullId @param {ToolResult} result */
    async placeSaved(fullId, result) { if (SAVED.has(saveStatus(result))) await baselines?.saved(fullId); },
    /** For other features: run housekeeping in a window without it counting as the user's edits. @template T @param {string} fullId @param {() => Promise<T>} task */
    keepingUndoBaseline(fullId, task) { return /** @type {ReturnType<typeof createBaselines>} */ (baselines).keeping(fullId, task); },
    stop() { launcher.shutdown(); },
  };
}
