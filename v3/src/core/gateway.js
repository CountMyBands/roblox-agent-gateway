// @ts-check
// Puts the pieces together: the rules (with the user's values from the data
// folder), the activity feed, one Backend per machine, the router, the
// feature modules (the gateway's own tools), the dashboard API and the MCP
// endpoint.
//
// Features are created in dependency order: secrets → studios → playtests →
// signIn → launch → testCopies → uploads → transfer → images. Each gets
// {rules, activity, router, machines, dataDir, now?, deps}; what one feature
// needs from another is passed in deps or filled in afterwards with
// setHooks (hooks are read at call time, so the order of wiring is free).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRegistry } from '../rules/catalog/index.js';
import { RuleStore } from '../rules/store.js';
import { Activity } from './activity.js';
import { Backend } from '../machines/backend.js';
import { Router } from './router.js';
import { startServer } from './server.js';
import { apiRouter } from './api.js';
import { createAuth, loadAdminToken } from './auth.js';
import { RojoLeases } from './rojoLease.js';
import { createSecretStore } from '../secrets/index.js';
import { undoStep } from '../features/launch/unsaved.js';
import { createFeature as createStudios } from '../features/studios/index.js';
import { createFeature as createPlaytests } from '../features/playtests/index.js';
import { createFeature as createSignIn } from '../features/signIn/index.js';
import { createFeature as createLaunch } from '../features/launch/index.js';
import { createFeature as createTestCopies } from '../features/testCopies/index.js';
import { createFeature as createUploads } from '../features/uploads/index.js';
import { createFeature as createTransfer } from '../features/transfer/index.js';
import { createFeature as createImages } from '../features/images/index.js';
import { MACHINES_NAME_PATTERN } from '../constants/machines.js';
import { SECRETS_STORE } from '../constants/accounts.js';

/**
 * @typedef {import('../machines/backend.js').Machine} Machine
 * @typedef {import('../rules/registry.js').Registry} Registry
 * @typedef {import('../secrets/index.js').SecretStore} SecretStore
 *
 * @typedef {object} GatewayDeps  injectable OS, network and Roblox adapters (tests pass fakes; all optional)
 * @property {SecretStore} [secrets]          default: SECRETS_STORE (the OS keychain, through deps.safeStorage)
 * @property {*} [safeStorage]                Electron's safeStorage, for the OS keychain
 * @property {(machine: string, backend: *) => import('../machines/placeHost.js').PlaceHost|null} [placeHost]  each machine's OS side (tests: FakePlaceHost)
 * @property {typeof fetch} [fetch]           Roblox (universe lookups, place downloads, uploads)
 * @property {(ms: number, signal?: AbortSignal) => Promise<void>} [sleep]
 * @property {() => number} [now]
 * @property {{find: (project: string) => {project: {id: string, name: string, projectPath: string}}|{error: string}}} [projects]  Rojo projects (open_test_copy)
 * @property {Partial<Record<'studios'|'playtests'|'signIn'|'launch'|'testCopies'|'uploads'|'transfer'|'images', Record<string, *>>>} [features]  per-feature deps, merged last
 */

/** Until the Rojo feature is built, open_test_copy has no projects to find. */
const NO_PROJECTS = { find: (/** @type {string} */ p) => ({ error: `No Rojo project '${p}': the gateway's Rojo projects are not wired into v3 yet.` }) };

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'package.json');
export const VERSION = (() => { try { return String(JSON.parse(fs.readFileSync(PKG, 'utf8')).version); } catch { return 'dev'; } })();

/**
 * Reads a machines file: a JSON list of machines (or {machines: [...]}) in
 * the shape the v2 import produces: {id, label?, enabled?, transport: {kind, command, args?, env?}}.
 * @param {string} file @returns {Machine[]}
 */
export function loadMachines(file) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const list = Array.isArray(data) ? data : data?.machines;
  if (!Array.isArray(list)) throw new Error(`${file}: expected a list of machines, or {"machines": [...]}`);
  return list.map((m, i) => {
    if (!m || typeof m.id !== 'string' || typeof m.transport?.command !== 'string') throw new Error(`${file}: machine ${i + 1} needs an id and transport.command`);
    return {
      id: m.id, label: typeof m.label === 'string' ? m.label : '', enabled: m.enabled !== false,
      transport: { kind: m.transport.kind === 'ssh' ? 'ssh' : 'local', command: m.transport.command, args: Array.isArray(m.transport.args) ? m.transport.args.map(String) : [], env: m.transport.env && typeof m.transport.env === 'object' ? m.transport.env : {} },
    };
  });
}

/**
 * @param {{machines: Machine[], dataDir: string, port?: number, registry?: Registry, mode?: 'observe'|'full', deps?: GatewayDeps}} o
 *   port overrides the port rules (tests pass 0); mode overrides GATEWAY_MODE (tests pass 'full'); deps: see GatewayDeps
 */
export async function createGateway({ machines, dataDir, port, registry, mode, deps = {} }) {
  const rules = registry ?? createRegistry();
  const store = new RuleStore(dataDir, rules);
  const activity = new Activity(rules);
  const cacheDir = path.join(dataDir, 'cache');

  const pattern = new RegExp(MACHINES_NAME_PATTERN);
  const seen = new Set();
  /** @type {Backend[]} */
  const backends = [];
  for (const m of machines) {
    if (seen.has(m.id)) throw new Error(`machine '${m.id}' is listed twice`);
    seen.add(m.id);
    if (!pattern.test(m.id)) {
      activity.decide({ constant: 'machines.MACHINES_NAME_PATTERN', action: 'skip', summary: `Left out machine '${m.id}': its name breaks the allowed-name pattern`, detail: { machine: m.id } });
      continue;
    }
    backends.push(new Backend(m, { rules, activity, cacheDir, clientVersion: VERSION }));
  }
  const router = new Router({ rules, activity, backends, ...(mode ? { mode } : {}) });
  const fd = deps.features ?? {};
  const ctx = { rules, activity, router, machines: router.backends, dataDir, ...(deps.now ? { now: deps.now } : {}) };
  /** @param {string} fullId */
  const machineOf = (fullId) => fullId.slice(0, Math.max(0, fullId.indexOf(':')));
  const shared = { ...(deps.fetch ? { fetch: deps.fetch } : {}), ...(deps.sleep ? { sleep: deps.sleep } : {}) };

  // 1. Where keys, cookies and tokens live.
  const secrets = deps.secrets ?? createSecretStore({ kind: SECRETS_STORE, dataDir, deps: { safeStorage: deps.safeStorage } });
  const leases = new RojoLeases({ rules });

  // 2. Studios: every open window, its health and place.
  /** @type {ReturnType<typeof createLaunch>|null} */
  let launch = null;
  const studios = createStudios({
    ...ctx,
    deps: {
      // Names untitled windows from the machine's Studio processes.
      listStudioProcesses: (/** @type {string} */ machine) => {
        const reach = launch?.hostFor(machine);
        return reach && 'host' in reach ? reach.host.listStudioProcesses() : null;
      },
      ...fd.studios,
    },
  });
  const S = studios.studios;

  // 3. Playtests: the queue, start_stop_play, get_console_output.
  const playtests = createPlaytests({ ...ctx, deps: { studios: S, forward: (n, a) => router.forward(n, a), ...fd.playtests } });

  // 4. Sign-in watch, then 5. open_place / close_studio.
  const signIn = createSignIn({ ...ctx, deps: { placeHost: deps.placeHost, ...fd.signIn } });
  launch = createLaunch({
    ...ctx,
    deps: {
      ...shared, placeHost: deps.placeHost, signIn: signIn.watch,
      placeOf: (fullId) => S.place(fullId)?.place?.placeId ?? null,
      playtestHolder: (fullId) => playtests.playtests.holderOf(fullId),
      ...fd.launch,
    },
  });
  const L = launch;

  // 6. Test copies (open_test_copy, the sweeps, the list with purposes).
  /** @type {ReturnType<typeof createUploads>|null} */
  let uploads = null;
  const testCopies = createTestCopies({
    ...ctx,
    deps: {
      ...shared, launch: L, signIn: signIn.watch, projects: deps.projects ?? NO_PROJECTS,
      // The active upload account's place key and cookie (TEST_COPIES_DOWNLOAD_ACCOUNT).
      credentials: async () => {
        const accounts = uploads?.service.accounts;
        const account = accounts?.active() ?? null;
        if (!accounts || !account) return {};
        return { apiKey: await accounts.keyFor(account, 'place'), cookie: await accounts.cookieFor(account) };
      },
      queueLength: (/** @type {string} */ machine) => Object.entries(playtests.playtests.summary())
        .filter(([fullId]) => machineOf(fullId) === machine).reduce((n, [, q]) => n + q.waiting.length, 0),
      isActive: (/** @type {string} */ fullId) => S.inUse(fullId),
      unresponsive: () => S.healthSummary().filter((h) => h.quarantined).map((h) => ({ targetStudioId: h.targetStudioId, since: h.since, quarantined: true })),
      ...fd.testCopies,
    },
  });

  // 7. Uploads, screening and accounts.
  uploads = createUploads({ ...ctx, deps: { ...shared, secrets, safeStorage: deps.safeStorage, requirePlace: (/** @type {string} */ fullId) => S.requirePlace(fullId), ...fd.uploads } });
  const U = uploads;

  // 8. copy_instance / paste_instance / insert_instance and their relay.
  const transfer = createTransfer({
    ...ctx,
    deps: {
      secrets,
      // The relay check's HttpEnabled flip is housekeeping: it moves the window's undo baseline with it.
      undo: {
        baseline: (fullId) => L.launcher.openedAs(fullId)?.undoBaseline ?? null,
        read: async (fullId) => /** @type {*} */ (undoStep(await L.studios.editState(fullId))),
        set: (fullId, step) => { L.launcher.setUndoBaseline(fullId, String(step)); },
      },
      isBusy: (fullId) => S.inUse(fullId),
      isBlocked: (fullId) => S.isQuarantined(fullId),
      isTestCopy: (fullId) => Boolean(testCopies.copies.testCopyOf(fullId)),
      ...fd.transfer,
    },
  });

  // 9. Saved images and recordings.
  const images = createImages({ ...ctx, deps: { ...fd.images } });

  // Hooks other features fill in.
  const testCopyOf = (/** @type {string} */ fullId) => testCopies.copies.testCopyOf(fullId);
  S.setHooks({
    testCopyOf,
    openedAs: (fullId) => L.launcher.openedAs(fullId),
    rojoProjectsOf: (fullId) => leases.list().filter((e) => e.holder?.studioId === fullId).map((e) => e.project),
  });
  playtests.playtests.setHooks({
    testCopyOf,
    // A recording running when Play stops is stopped first and its result kept.
    beforePlayStop: (fullId) => images.recordings.beforePlayStop({ fullId, machine: machineOf(fullId) },
      () => router.forward('video_capture', { target_studio_id: fullId, is_start: false, datamodel_type: 'Client' }, { capture: false })),
  });
  const unsubscribe = S.onGone((fullId) => { leases.onStudioGone(fullId, deps.now?.() ?? Date.now()); });

  const features = [studios, playtests, signIn, L, testCopies, U, transfer, images];
  router.use({
    tools: features.flatMap((f) => /** @type {*} */ (f.tools)),
    hooks: {
      guardCall: S.guardCall, timeoutAnswer: S.timeoutAnswer, markedText: S.markedText, noteListed: S.noteListed,
      decorateResult: playtests.playtests.decorateResult,
      touch: (id) => testCopies.copies.touch(id),
      saveImages: images.save,
      recordings: images.recordings,
    },
  });

  // The dashboard API, and who may call it.
  const adminToken = await loadAdminToken(secrets, activity);
  const auth = createAuth({ secrets, adminToken, machines: () => [...router.backends.keys()] });
  /** @type {number|null} */
  let listening = null;
  const api = apiRouter({
    rules, store, activity, router, auth, leases,
    features: { studios, playtests, signIn, testCopies, uploads: U },
    info: () => ({ version: VERSION, port: listening }),
    onRulesChanged: () => playtests.playtests.rulesChanged(),
  });

  for (const b of backends) b.start();
  /** @param {{name: string}} f @param {unknown} e */
  const failed = (f, e) => activity.event({ type: 'feature', message: `${f.name} did not start: ${e instanceof Error ? e.message : e}` });
  for (const f of features) {
    try { await /** @type {*} */ (f).start?.(); } catch (e) { failed(f, e); }
  }
  let server;
  try {
    server = await startServer({ rules, router, activity, version: VERSION, port, api });
  } catch (e) {
    await stopAll();
    throw e;
  }
  listening = server.port;

  async function stopAll() {
    unsubscribe();
    for (const f of [...features].reverse()) {
      try { await /** @type {*} */ (f).stop?.(); } catch { /* stopping anyway */ }
    }
    await Promise.all(backends.map((b) => b.stop({ disabled: true })));
  }

  return {
    rules, store, activity, router, server, secrets, leases, auth,
    features: { studios, playtests, signIn, launch: L, testCopies, uploads: U, transfer, images },
    /** The per-install admin token, for the app shell and its dashboard window only. */
    adminToken: () => adminToken,
    /** @type {Map<string, Backend>} */
    backends: router.backends,
    url: server.url,
    async close() {
      await server.close();
      await stopAll();
    },
  };
}
