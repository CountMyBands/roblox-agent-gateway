// @ts-check
// The Rojo plugin API: the gateway's plugin in Studio reads its project list
// here (POST /api/plugin/projects, and every report), reports what it syncs
// and asks for syncs: POST /api/plugin/report, /connect, /disconnect
// (pluginApi.js). v2's routes stay (GET /api/projects, start, stop...), the
// same answers as v2's manager port.
//
// Every request must carry a machine's plugin secret in
// ROJO_PLUGIN_SECRET_HEADER (ROJO_PLUGIN_API_REQUIRES_SECRET, while
// ROJO_PLUGIN_MANAGED): the secret names the machine, and the plugin's
// requests are pinned to it, whatever machine or window they name.
//
// It answers only to a loopback Host (NETWORK_GUARD_LOOPBACK_HOST) and takes
// changes only without an Origin or from a loopback one
// (NETWORK_GUARD_SAME_ORIGIN): a web page may read the list
// (ROJO_PLUGIN_CORS_ORIGINS) but not change it. If another program holds the
// port, it retries every ROJO_MANAGER_RETRY_MS.
// v2: lib/rojo-projects.js router; server.js:3296-3324 (listenRojoManager);
// lib/request-guard.js localRequestProblem without the dashboard token.
import http from 'node:http';
import express from 'express';
import {
  ROJO_MANAGER_RETRY_MS, ROJO_PLUGIN_API_REQUIRES_SECRET, ROJO_PLUGIN_CORS_ORIGINS, ROJO_PLUGIN_MANAGED, ROJO_PLUGIN_SECRET_HEADER,
} from '../../constants/rojo.js';

// HTTP status codes (protocol, not policy).
const OK = 200; // not-a-rule: HTTP status
const CREATED = 201; // not-a-rule: HTTP status
const NO_CONTENT = 204; // not-a-rule: HTTP status
const BAD = 400; // not-a-rule: HTTP status
const UNAUTHORIZED = 401; // not-a-rule: HTTP status
const FORBIDDEN = 403; // not-a-rule: HTTP status
const NOT_FOUND = 404; // not-a-rule: HTTP status
const FAILED = 500; // not-a-rule: HTTP status
const LOOPBACK_NAMES = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** @param {string|undefined} value */
function hostName(value) {
  const h = String(value ?? '').trim().toLowerCase();
  if (h.startsWith('[')) return h.slice(0, h.indexOf(']') + 1);
  return h.replace(/:\d+$/, '');
}

/** @param {string|undefined} origin */
function originHost(origin) {
  try { return new URL(String(origin)).host; } catch { return null; }
}

/** An answer's HTTP status: errors carry their own (not found for an unknown project), else bad request. @param {*} body @param {number} [ok] */
export function statusOf(body, ok = OK) {
  if (!body?.error) return ok;
  return body.status ?? (body.notFound ? NOT_FOUND : body.refused ? FORBIDDEN : BAD);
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
 * @property {{report: (body: *) => *, connect: (body: *) => Promise<*>, disconnect: (body: *) => *, projects: (body: *) => *}} [plugin]  the gateway's own plugin (pluginApi.js)
 * @property {{machineOf: (secret: unknown) => Promise<string|null>}} [pluginSecrets]  the machines' plugin secrets (pluginSecrets.js)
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
    const origin = req.headers.origin;
    if (!SAFE_METHODS.has(req.method) && origin != null) {
      const from = originHost(origin);
      if (!from || !LOOPBACK_NAMES.has(hostName(from))) {
        const d = activity.decide({ constant: 'network.NETWORK_GUARD_SAME_ORIGIN', action: 'refuse', summary: `Refused ${req.method} ${req.path} on the Rojo plugin port from origin ${origin}`, detail: { origin, path: req.path } });
        return res.status(FORBIDDEN).json({ error: d.forAgent() });
      }
    }
    const allow = ROJO_PLUGIN_CORS_ORIGINS.includes('*') ? '*' : (origin && ROJO_PLUGIN_CORS_ORIGINS.includes(String(origin)) ? String(origin) : null);
    if (allow) res.set('Access-Control-Allow-Origin', allow);
    res.set('Cache-Control', 'no-store');
    next();
  });
  // The machine secret (ROJO_PLUGIN_API_REQUIRES_SECRET): which machine asks.
  router.use(async (req, res, next) => {
    const secrets = api.pluginSecrets;
    if (req.method === 'OPTIONS' || !secrets || !ROJO_PLUGIN_MANAGED || !ROJO_PLUGIN_API_REQUIRES_SECRET) return next();
    let machine = null;
    try { machine = await secrets.machineOf(req.headers[ROJO_PLUGIN_SECRET_HEADER]); } catch { machine = null; }
    if (machine) {
      /** @type {*} */ (req).pluginMachine = machine;
      return next();
    }
    const kind = `${req.method} ${req.path.split('/').slice(0, 3).join('/')}`;
    const summary = `Refused ${kind} on the Rojo plugin port: no valid machine secret (a plugin the gateway did not install, or one from before it was reinstalled)`;
    if (!refusedKinds.has(kind)) {
      refusedKinds.add(kind);
      activity.decide({ constant: 'rojo.ROJO_PLUGIN_API_REQUIRES_SECRET', action: 'refuse', summary, detail: { request: kind } });
    }
    res.status(UNAUTHORIZED).json({ error: "This plugin is not one the gateway installed on this machine. Install the gateway's plugin from its Projects page, then restart Studio." });
  });
  router.options(/.*/, (_req, res) => { res.set('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS').set('Access-Control-Allow-Headers', 'content-type').sendStatus(NO_CONTENT); });
  router.get('/projects', (_req, res) => { res.json({ version: 1, projects: api.list() }); });
  router.get('/status', (_req, res) => { res.json({ ok: true, projects: api.list() }); });
  router.post('/projects', express.json(), async (req, res) => {
    try {
      // The plugin adds projects on this PC only: a project on another machine is added from the dashboard.
      const out = await api.add({ projectPath: req.body?.projectPath, start: req.body?.start === true });
      res.status(statusOf(out, out.existing ? OK : CREATED)).json(clean(out));
    } catch (e) {
      res.status(FAILED).json({ error: e instanceof Error ? e.message : String(e) });
    }
  });
  // The gateway's own plugin: what it syncs, and its Connect and Disconnect.
  for (const action of /** @type {const} */ (['projects', 'report', 'connect', 'disconnect'])) {
    router.post(`/plugin/${action}`, express.json(), async (req, res) => {
      if (!api.plugin) { res.status(NOT_FOUND).json({ error: 'Not found' }); return; }
      try {
        // The secret's machine, whatever machine the body names.
        const pinned = /** @type {*} */ (req).pluginMachine;
        const out = await api.plugin[action]({ ...(req.body ?? {}), ...(pinned ? { machine: pinned, pinned: true } : {}) });
        res.status(statusOf(out)).json(clean(out));
      } catch (e) {
        res.status(FAILED).json({ error: e instanceof Error ? e.message : String(e) });
      }
    });
  }
  router.post('/plugin/install', async (_req, res) => {
    try {
      const out = await api.installPlugin();
      res.status(out.error ? FAILED : OK).json(clean(out));
    } catch (e) {
      res.status(FAILED).json({ error: e instanceof Error ? e.message : String(e) });
    }
  });
  router.all('/projects/:id/:action?', async (req, res) => {
    const { id, action } = /** @type {{id: string, action?: string}} */ (req.params);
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
      res.status(FAILED).json({ error: e instanceof Error ? e.message : String(e) });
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
