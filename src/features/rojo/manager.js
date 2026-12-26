// @ts-check
// The Rojo plugin API: the gateway's plugin in Studio reads its project list
// here (POST /api/plugin/projects, and every report), reports what it syncs
// and asks for syncs: POST /api/plugin/report, /connect, /disconnect
// (pluginApi.js). v2's routes stay (GET /api/projects, start, stop...), the
// same answers as v2's manager port.
//
// Every request must carry a machine's plugin secret in
// ROJO_PLUGIN_SECRET_HEADER (ROJO_PLUGIN_API_REQUIRES_SECRET): the secret
// names the machine, and the plugin's
// requests are pinned to it, whatever machine or window they name. Another
// machine (its plugin reaches this port through its app's tunnel) gets only the
// panel's routes: the list, report, Sync, Disconnect, and starting a project
// its own window holds (ROJO_PLUGIN_API_OTHER_MACHINES_PANEL_ONLY); adding,
// stopping and removing projects and installing plugins stay with the hub.
// Starting, stopping or removing a server and the install are refused while
// the gateway only watches (GATEWAY_MODE, 409), as on the dashboard.
//
// It answers only to a loopback Host (NETWORK_GUARD_LOOPBACK_HOST) and only
// to Studio (ROJO_PLUGIN_API_STUDIO_ONLY): no CORS headers, no preflight, and
// any request with an Origin header (every browser fetch from another origin
// has one; Studio's HttpService never sends one) is refused, so a web page
// can neither read nor change anything here. If another program holds the
// port, it retries every ROJO_MANAGER_RETRY_MS.
// v2: lib/rojo-projects.js router; server.js:3296-3324 (listenRojoManager);
// lib/request-guard.js localRequestProblem without the dashboard token.
import http from 'node:http';
import express from 'express';
import {
  ROJO_MANAGER_RETRY_MS, ROJO_PLUGIN_API_OTHER_MACHINES_PANEL_ONLY, ROJO_PLUGIN_API_REQUIRES_SECRET, ROJO_PLUGIN_API_STUDIO_ONLY,
  ROJO_PLUGIN_API_STUDIO_ONLY_TEXT, ROJO_PLUGIN_OLD_WINDOW_SEEN_MS_TEXT, ROJO_PLUGIN_SECRET_HEADER,
} from '../../constants/rojo.js';
import { errorText } from '../../core/text.js';

// HTTP status codes (protocol, not policy).
const OK = 200; // not-a-rule: HTTP status
const CREATED = 201; // not-a-rule: HTTP status
const BAD = 400; // not-a-rule: HTTP status
const UNAUTHORIZED = 401; // not-a-rule: HTTP status
const FORBIDDEN = 403; // not-a-rule: HTTP status
const NOT_FOUND = 404; // not-a-rule: HTTP status
const CONFLICT = 409; // not-a-rule: HTTP status
const FAILED = 500; // not-a-rule: HTTP status
const ASKER_CHARS = 100; // not-a-rule: how much of a refused request's own place or machine name its log line quotes
const LOOPBACK_NAMES = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

/** @param {string|undefined} value */
function hostName(value) {
  const h = String(value ?? '').trim().toLowerCase();
  if (h.startsWith('[')) return h.slice(0, h.indexOf(']') + 1);
  return h.replace(/:\d+$/, '');
}

/** An answer's HTTP status: errors carry their own (not found for an unknown project), else bad request. @param {*} body @param {number} [ok] */
export function statusOf(body, ok = OK) {
  if (!body?.error) return ok;
  return body.status ?? (body.notFound ? NOT_FOUND : body.refused ? FORBIDDEN : BAD);
}

const PANEL_ROUTES = new Set(['GET /projects', 'HEAD /projects', 'GET /status', 'HEAD /status', 'POST /plugin/projects', 'POST /plugin/report', 'POST /plugin/connect', 'POST /plugin/disconnect', 'POST /plugin/restart', 'POST /plugin/code']);
const START_ROUTE = /^\/projects\/([^/]+)\/start$/;

/**
 * A route another machine's plugin may use: the panel's list, report, Sync
 * and Disconnect, and starting a project its own window holds the lease on
 * (rojo_connect's start = true).
 * @param {import('express').Request} req @param {string} machine
 * @param {{holderMachine?: (id: string) => string|null}} api
 */
/** The one row an older panel shows for a refused plugin (it has no banner): what is wrong, and the fix. */
const REFUSED_PLUGIN_ROW = Object.freeze({
  id: 'rag-plugin-refused', name: "RAG can't use this plugin", hostLabel: 'Install it from the dashboard, then restart Studio',
  machine: '', state: 'running', action: 'none', why: "Install the gateway's plugin from its Projects page, then restart Studio", placeIds: [], placeMatches: false, holder: null,
});

function panelRoute(req, machine, api) {
  if (PANEL_ROUTES.has(`${req.method} ${req.path}`)) return true;
  const start = req.method === 'POST' ? START_ROUTE.exec(req.path) : null;
  if (!start) return false;
  let id = start[1];
  try { id = decodeURIComponent(id); } catch { return false; }
  return api.holderMachine?.(id) === machine;
}

/** @param {*} body */
const clean = (body) => {
  if (!body || typeof body !== 'object') return body;
  const { status: _s, notFound: _n, refused: _r, ...rest } = body;
  return rest;
};

/**
 * @typedef {object} ProjectApi  the Rojo feature's project functions (index.js api)
 * @property {() => *[]} list
 * @property {(o: {projectPath?: *, start?: boolean}) => *} add
 * @property {(id: string, action: 'start'|'stop'|'restart') => Promise<*>} act
 * @property {(id: string) => Promise<*>} remove
 * @property {(id: string) => *} logs
 * @property {(id: string) => *} clearLogs
 * @property {(o?: {machine?: *}) => Promise<*>} installPlugin  this PC's plugins folder, or another machine's (o.machine)
 * @property {(machine: string|null) => Promise<{model: string}|{error: string, notFound?: boolean}>} [pluginCode]  the build a running plugin swaps in (swapModel)
 * @property {{report: (body: *) => *, connect: (body: *) => Promise<*>, disconnect: (body: *) => *, projects: (body: *) => *, restart: (body: *) => Promise<*>}} [plugin]  the gateway's own plugin (pluginApi.js)
 * @property {{machineOf: (secret: unknown, window?: unknown) => Promise<string|null>}} [pluginSecrets]  the machines' plugin secrets (pluginSecrets.js)
 * @property {() => string|null} [hub]                 the hub's machine id: other machines' plugins get the panel's routes only
 * @property {(id: string) => string|null} [holderMachine]  the machine whose window holds a project's lease
 * @property {() => string} [mode]                     GATEWAY_MODE: 'observe' refuses starting, stopping and removing servers (conflict)
 * @property {(id: string) => boolean} [serving]       a project's server runs or is wanted
 * @property {(id: string) => string|null} [remoteHost] the machine a project's server runs on when not this PC
 */

/**
 * The plugin API routes (also what v2 mounted under /api/rojo on its dashboard).
 * @param {{api: ProjectApi, activity: import('../../core/activity.js').Activity}} o
 */
export function pluginRouter({ api, activity }) {
  const router = express.Router();
  /** Kinds of request already refused for a missing or wrong secret (one Decision each, not one per poll). @type {Set<string>} */
  const refusedKinds = new Set();
  router.use((req, res, next) => {
    const host = hostName(req.headers.host);
    if (!LOOPBACK_NAMES.has(host)) {
      const d = activity.decide({ constant: 'network.NETWORK_GUARD_LOOPBACK_HOST', action: 'refuse', summary: `Refused ${req.method} ${req.path} on the Rojo plugin port for host ${host || '(none)'}`, detail: { host, path: req.path } });
      return res.status(FORBIDDEN).json({ error: d.forAgent() });
    }
    // ROJO_PLUGIN_API_STUDIO_ONLY: a browser's request carries Origin (a preflight too); Studio's never does.
    const origin = req.headers.origin;
    if (ROJO_PLUGIN_API_STUDIO_ONLY && origin !== undefined) {
      // A page that keeps polling is recorded once per method, not once per request.
      const kind = `origin ${req.method}`;
      if (!refusedKinds.has(kind)) {
        refusedKinds.add(kind);
        activity.decide({ constant: 'rojo.ROJO_PLUGIN_API_STUDIO_ONLY', action: 'refuse', summary: `Refused ${req.method} ${req.path} on the Rojo plugin port from a web page (${String(origin)})`, detail: { origin: String(origin), path: req.path } });
      }
      return res.status(FORBIDDEN).json({ error: ROJO_PLUGIN_API_STUDIO_ONLY_TEXT });
    }
    res.set('Cache-Control', 'no-store');
    next();
  });
  // The machine secret (ROJO_PLUGIN_API_REQUIRES_SECRET): which machine asks. The body is read first so a refusal
  // can name the window that sent it (ROJO_PLUGIN_OLD_WINDOW_SEEN_MS).
  router.use(express.json());
  router.use(async (req, res, next) => {
    const secrets = api.pluginSecrets;
    if (!secrets || !ROJO_PLUGIN_API_REQUIRES_SECRET) return next();
    let machine = null;
    // The window's stamp too: an older secret stays valid while a window still uses it (pluginSecrets.js).
    try { machine = await secrets.machineOf(req.headers[ROJO_PLUGIN_SECRET_HEADER], req.body?.studioId); } catch { machine = null; }
    if (machine) {
      /** @type {*} */ (req).pluginMachine = machine;
      api.pluginAccepted?.(req.body?.studioId);
      return next();
    }
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const window = api.pluginRefused?.({ ...(req.query ?? {}), ...body }) ?? null;
    const kind = `${req.method} ${req.path.split('/').slice(0, 3).join('/')}`;
    // Who asked, as the request says (unproven: the secret is what failed): its window, else its place and the machine
    // it names. One Decision per window (else place) and kind, so each window refused is in Activity, not only the
    // run's first (ROJO_PLUGIN_API_REQUIRES_SECRET says when).
    const place = typeof body.place === 'string' && body.place ? body.place.slice(0, ASKER_CHARS) : null;
    const claimed = typeof body.machine === 'string' && body.machine ? body.machine.slice(0, ASKER_CHARS) : null;
    const placeId = Number(body.placeId) || 0;
    const asker = window ?? [place ?? (placeId ? `place ${placeId}` : null), claimed ? `says '${claimed}'` : null].filter(Boolean).join(', ');
    const secretSent = typeof req.headers[ROJO_PLUGIN_SECRET_HEADER] === 'string' && req.headers[ROJO_PLUGIN_SECRET_HEADER] !== '';
    const summary = `Refused ${kind} on the Rojo plugin port${asker ? ` from ${asker}` : ''}: ${secretSent ? 'its machine secret is not one the gateway issued' : 'it sent no machine secret'} (a plugin the gateway did not install, or one from before it was reinstalled)`;
    const refusedKey = `${kind}|${window ?? placeId}`;
    if (!refusedKinds.has(refusedKey)) {
      refusedKinds.add(refusedKey);
      activity.decide({
        constant: 'rojo.ROJO_PLUGIN_API_REQUIRES_SECRET', action: 'refuse', summary,
        ...(window ? { studio: window, machine: window.slice(0, Math.max(0, window.indexOf(':'))) } : {}),
        detail: { request: kind, secretSent, ...(window ? { studio: window } : {}), ...(place ? { place } : {}), ...(placeId ? { placeId } : {}), ...(claimed ? { claimedMachine: claimed } : {}) },
      });
    }
    // ROJO_PLUGIN_OLD_WINDOW_SEEN_MS: a reason the plugin and the dashboard can act on (Restart), with the plain sentence.
    res.status(UNAUTHORIZED).json({
      error: "This plugin is not one the gateway installed on this machine. Install the gateway's plugin from its Projects page, then restart Studio.",
      reason: 'oldPlugin', text: ROJO_PLUGIN_OLD_WINDOW_SEEN_MS_TEXT, ...(window ? { studioId: window } : {}),
      // A panel from before the banner shows this answer only as "Can't reach the gateway": one row it does show says
      // what to do (the user 2026-12-06: "I didn't even know ... that I needed to install the plugin").
      ...(req.body?.banner === true ? {} : { projects: [REFUSED_PLUGIN_ROW] }),
    });
  });
  // Another machine's plugin reaches this port only through its app's tunnel: it gets the panel's routes, nothing that
  // adds, stops or removes projects or installs plugins (ROJO_PLUGIN_API_OTHER_MACHINES_PANEL_ONLY), unless the hub gave
  // that machine devices.canManageRojo.
  router.use((req, res, next) => {
    const machine = /** @type {*} */ (req).pluginMachine;
    const hub = api.hub?.() ?? null;
    if (!machine || !hub || machine === hub || !ROJO_PLUGIN_API_OTHER_MACHINES_PANEL_ONLY || api.mayManage?.(machine) === true || panelRoute(req, machine, api)) return next();
    const kind = `${machine} ${req.method} ${req.path.split('/').slice(0, 2).join('/')}`;
    if (!refusedKinds.has(kind)) {
      refusedKinds.add(kind);
      activity.decide({
        constant: 'rojo.ROJO_PLUGIN_API_OTHER_MACHINES_PANEL_ONLY', action: 'refuse', machine,
        summary: `Refused ${req.method} ${req.path} on the Rojo plugin port from '${machine}': another machine's plugin may only list, sync and report`,
        detail: { machine, request: `${req.method} ${req.path}` },
      });
    }
    res.status(FORBIDDEN).json({ error: "This machine may not manage Rojo projects. Turn on 'Can manage Rojo projects' for it in Settings on the hub." });
  });
  /**
   * Starting, stopping or removing a server, or installing the plugin, while
   * the gateway only watches (GATEWAY_MODE): refused with CONFLICT, as on the dashboard.
   * @param {import('express').Request} req @param {import('express').Response} res @param {string} what @returns {boolean} refused
   */
  const watching = (req, res, what) => {
    if ((api.mode?.() ?? 'full') === 'full') return false;
    const d = activity.decide({ constant: 'tools.GATEWAY_MODE', action: 'refuse', summary: `Refused ${req.method} ${req.path} on the Rojo plugin port: watching only, so it may not ${what}`, detail: { path: req.path } });
    res.status(CONFLICT).json({ error: d.forAgent() });
    return true;
  };
  router.get('/projects', (_req, res) => { res.json({ version: 1, projects: api.list() }); });
  router.get('/status', (_req, res) => { res.json({ ok: true, projects: api.list() }); });
  router.post('/projects', express.json(), async (req, res) => {
    if (req.body?.start === true && watching(req, res, 'start a Rojo server')) return;
    try {
      // The plugin adds projects on this PC only: a project on another machine is added from the dashboard.
      const out = await api.add({ projectPath: req.body?.projectPath, start: req.body?.start === true });
      res.status(statusOf(out, out.existing ? OK : CREATED)).json(clean(out));
    } catch (e) {
      res.status(FAILED).json({ error: errorText(e) });
    }
  });
  // The gateway's own plugin: what it syncs, and its Connect and Disconnect.
  for (const action of /** @type {const} */ (['projects', 'report', 'connect', 'disconnect', 'restart'])) {
    router.post(`/plugin/${action}`, express.json(), async (req, res) => {
      if (!api.plugin) { res.status(NOT_FOUND).json({ error: 'Not found' }); return; }
      try {
        // The secret's machine, whatever machine the body names; claimed: the one the plugin says (an old id after a
        // rename, MACHINES_RENAME_REINSTALLS_PLUGIN).
        const pinned = /** @type {*} */ (req).pluginMachine;
        const claimed = typeof req.body?.machine === 'string' ? req.body.machine : undefined;
        const out = await api.plugin[action]({ ...(req.body ?? {}), ...(pinned ? { machine: pinned, pinned: true, claimed } : {}) });
        res.status(statusOf(out)).json(clean(out));
      } catch (e) {
        res.status(FAILED).json({ error: errorText(e) });
      }
    });
  }
  // The gateway's build for a running plugin to swap in without a restart (ROJO_GATEWAY_PLUGIN_SWAP): written for the
  // machine its secret names, with no secret (the plugin keeps its own).
  router.post('/plugin/code', async (req, res) => {
    if (!api.pluginCode) { res.status(NOT_FOUND).json({ error: 'Not found' }); return; }
    try {
      const out = await api.pluginCode(/** @type {*} */ (req).pluginMachine ?? api.hub?.() ?? null);
      if ('error' in out) { res.status(statusOf(out)).json(clean(out)); return; }
      res.type('application/xml').send(out.model);
    } catch (e) {
      res.status(FAILED).json({ error: errorText(e) });
    }
  });
  router.post('/plugin/install', async (req, res) => {
    if (watching(req, res, 'install the Rojo plugin')) return;
    try {
      const out = await api.installPlugin();
      res.status(out.error ? FAILED : OK).json(clean(out));
    } catch (e) {
      res.status(FAILED).json({ error: errorText(e) });
    }
  });
  router.all('/projects/:id/:action?', async (req, res) => {
    const { id, action } = /** @type {{id: string, action?: string}} */ (req.params);
    const serverAction = req.method === 'POST' && (action === 'start' || action === 'stop' || action === 'restart');
    const removing = req.method === 'DELETE' && !action && (api.serving?.(id) || Boolean(api.remoteHost?.(id)));
    if ((serverAction || removing) && watching(req, res, serverAction ? `${action} a Rojo server` : 'remove a running Rojo project')) return;
    try {
      /** @type {*} */
      let out = null;
      if (req.method === 'GET' && action === 'logs') out = api.logs(id);
      else if (req.method === 'DELETE' && action === 'logs') out = api.clearLogs(id);
      else if (req.method === 'POST' && (action === 'start' || action === 'stop' || action === 'restart')) out = await api.act(id, action);
      else if (req.method === 'DELETE' && !action) out = await api.remove(id);
      else out = { error: 'Not found', notFound: true };
      res.status(statusOf(out)).json(clean(out));
    } catch (e) {
      res.status(FAILED).json({ error: errorText(e) });
    }
  });
  return router;
}

/**
 * Serves the plugin API on the loopback port, retrying while the port is busy.
 * Port 0 picks a free port (tests).
 * @param {{api: ProjectApi, activity: import('../../core/activity.js').Activity, port: number}} o
 */
export function createManager({ api, activity, port }) {
  const app = express();
  app.disable('x-powered-by');
  app.use('/api', pluginRouter({ api, activity }));
  /** @type {http.Server|null} */
  let server = null;
  /** @type {NodeJS.Timeout|null} */
  let retry = null;
  let warned = false;
  let closed = false;
  /** @type {number|null} */
  let listening = null;

  /** @returns {Promise<number|null>} the port once listening; null while it waits for a busy port */
  function listen() {
    closed = false;
    return new Promise((resolve) => {
      if (closed) return resolve(null);
      const s = http.createServer(app);
      s.once('listening', () => {
        server = s;
        const address = s.address();
        listening = typeof address === 'object' && address ? address.port : port;
        activity.event({ type: 'rojo', message: `Rojo plugin API on http://127.0.0.1:${listening}` });
        resolve(listening);
      });
      s.once('error', (e) => {
        if (!warned) {
          activity.decide({ constant: 'rojo.ROJO_MANAGER_RETRY_MS', action: 'retry', summary: `Rojo plugin port ${port} is busy (${/** @type {*} */ (e).code || e.message}); is the old Rojo Multiplex app or v2 still running? Retrying every ${Math.round(ROJO_MANAGER_RETRY_MS / 1000)} s`, detail: { port, error: /** @type {*} */ (e).code || e.message } });
        }
        warned = true;
        if (closed) return resolve(null);
        retry = setTimeout(() => { void listen(); }, ROJO_MANAGER_RETRY_MS);
        retry.unref?.();
        resolve(null);
      });
      s.listen(port, '127.0.0.1');
    });
  }

  return {
    app,
    listen,
    /** The port it listens on, or null. */
    port: () => listening,
    close: () => new Promise((resolve) => {
      closed = true;
      if (retry) clearTimeout(retry);
      retry = null;
      const s = server;
      server = null;
      listening = null;
      if (!s) return resolve(undefined);
      s.closeAllConnections?.();
      s.close(() => resolve(undefined));
    }),
  };
}
