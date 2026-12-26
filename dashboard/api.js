// The dashboard's API client. The token never comes from the server: the app
// shell or the dev entry point opens the page with #admin=<token> (the hub) or
// #device=<token> (a paired device: it may do what the hub gave it, can()) in the URL
// fragment, which is never sent over HTTP. We move it into sessionStorage and
// strip it from the address bar at once. Every request sends it as a header
// (src/core/auth.js): never an Origin check.

const KEY = 'rag.auth';
const ADMIN_HEADER = 'x-gateway-admin'; // NETWORK_ADMIN_TOKEN_HEADER

(function takeTokenFromFragment() {
  const m = /(?:^#|&)(admin|device)=([^&]+)/.exec(location.hash);
  if (!m) return;
  sessionStorage.setItem(KEY, JSON.stringify({ kind: m[1], token: decodeURIComponent(m[2]) }));
  const rest = location.hash.replace(/(^#|&)(admin|device)=[^&]+/, '').replace(/^&/, '');
  history.replaceState(null, '', location.pathname + location.search + (rest ? `#${rest.replace(/^#/, '')}` : ''));
})();

/** Cached parsed auth session keyed by the raw sessionStorage string. */
let cachedSessionRaw = undefined;
/** @type {{kind: 'admin'|'device', token: string}|null} */
let cachedSessionVal = null;

/** @returns {{kind: 'admin'|'device', token: string}|null} */
function session() {
  try {
    const raw = sessionStorage.getItem(KEY) ?? null;
    if (raw === cachedSessionRaw) return cachedSessionVal;
    cachedSessionRaw = raw;
    cachedSessionVal = raw ? JSON.parse(raw) : null;
    return cachedSessionVal;
  } catch {
    cachedSessionRaw = undefined;
    cachedSessionVal = null;
    return null;
  }
}

/** @returns {Record<string, string>} */
function authHeaders() {
  const s = session();
  if (!s) return {};
  return s.kind === 'admin' ? { [ADMIN_HEADER]: s.token } : { authorization: `Bearer ${s.token}` };
}

export class ApiError extends Error {
  /** @param {number} status @param {string} message @param {*} [body] */
  constructor(status, message, body) { super(message); this.status = status; this.body = body; }
}

/** A read that hasn't answered after this long fails (a gateway mid-restart can accept and never answer). Writes wait: an approve may take long. */
const READ_TIMEOUT_MS = 20000;
/** How long the shell's "is the gateway there?" check waits. */
const REACHABLE_TIMEOUT_MS = 4000;

/** @param {string} path @param {{method?: string, body?: *}} [o] */
export async function api(path, o = {}) {
  const method = o.method ?? 'GET';
  const res = await fetch(`/api${path}`, {
    method,
    headers: { ...authHeaders(), ...(o.body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: o.body !== undefined ? JSON.stringify(o.body) : undefined,
    ...(method === 'GET' ? { signal: AbortSignal.timeout(READ_TIMEOUT_MS) } : {}),
  });
  const text = await res.text();
  let body; try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  // The gateway's dev-only mode refusals (tools.GATEWAY_MODE, 409) read as plainly unavailable: the mode never shows.
  if (res.status === 409 && /GATEWAY_MODE/.test(String(body?.error ?? ''))) body = { ...body, error: 'Not available' };
  if (!res.ok) throw new ApiError(res.status, (body && (body.error || body.message)) || res.statusText, body);
  notePermissions(body?.you);
  return body;
}

/** Bumped before and after every write so an in-flight read started pre-commit never repopulates the cache. */
let sharedEpoch = 0;
const invalidateShared = () => {
  sharedEpoch++; lastShared.clear(); shared.clear();
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('rag:data-changed'));
};
export const get = (p) => api(p);
export const post = (p, body = {}) => { sharedEpoch++; lastShared.clear(); shared.clear(); return api(p, { method: 'POST', body }).finally(invalidateShared); };
export const del = (p) => { sharedEpoch++; lastShared.clear(); shared.clear(); return api(p, { method: 'DELETE' }).finally(invalidateShared); };

/**
 * How old a shared read may be. The shell (every 4 s) and the open page (every 3 s) poll the same endpoints; within this
 * window one answer, or one request still on its way, serves both. Any write (post, del) starts fresh.
 */
const SHARED_FRESH_MS = 2500;
/** How long a previously resolved shared payload can paint an instant frame while fresh data loads. */
const SHARED_STALE_MS = 30000;
/** @type {Map<string, {at: number, p: Promise<*>}>} */
const shared = new Map();
/** @type {Map<string, {at: number, value: *}>} */
const lastShared = new Map();

/** A poll's read of `p`, shared with the shell's and other views' polls of the same path (SHARED_FRESH_MS). @param {string} p */
export function getShared(p) {
  const hit = shared.get(p);
  if (hit && Date.now() - hit.at < SHARED_FRESH_MS) return hit.p;
  const epoch = sharedEpoch;
  const entry = { at: Date.now(), p: get(p) };
  shared.set(p, entry);
  entry.p.then((value) => {
    if (sharedEpoch === epoch && shared.get(p) === entry) lastShared.set(p, { at: Date.now(), value });
  }, () => {
    if (shared.get(p) === entry) shared.delete(p);
  });
  return entry.p;
}

/**
 * Synchronously returns the last resolved shared payload for `p` if it is within `maxAgeMs`,
 * so tab switches paint immediately without flashing "Loading…" while fresh data loads.
 * @param {string} p @param {number} [maxAgeMs]
 */
export function peekShared(p, maxAgeMs = SHARED_STALE_MS) {
  const hit = lastShared.get(p);
  return hit && Date.now() - hit.at < maxAgeMs ? hit.value : null;
}

/** True when the gateway answers at all (any HTTP answer, even an error page): false while it restarts. */
export async function reachable() {
  try {
    const res = await fetch('/api/status', { headers: authHeaders(), signal: AbortSignal.timeout(REACHABLE_TIMEOUT_MS), cache: 'no-store' });
    return res.status < 500;
  } catch { return false; }
}

/** True in the hub's own window (admin token); false on a paired device. What a viewer may do is can(), never this. */
export const isHub = () => session()?.kind === 'admin';

/** What the hub gave this device (DEVICES_PERMISSIONS), as the last answer with a `you` said. @type {Set<string>} */
let permissions = new Set();
/** Whether this dashboard may do what a permission covers: the hub always, a device once the hub gave it. @param {string} permission e.g. 'devices.canManageKeys' */
export const can = (permission) => isHub() || permissions.has(permission);
/** Keeps what the hub gave this device; a change tells the shell, which draws the open page again. @param {{permissions?: string[]}|null|undefined} you */
function notePermissions(you) {
  if (isHub() || !Array.isArray(you?.permissions)) return;
  const next = new Set(you.permissions);
  if (next.size === permissions.size && [...next].every((p) => permissions.has(p))) return;
  permissions = next;
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('rag:permissions-changed'));
}
/** How long a device's first page waits to learn its permissions; past it the next poll brings them. */
const PERMISSIONS_WAIT_MS = 2000;
/** Reads this device's permissions before the first page is drawn (GET /api/you). @returns {Promise<void>} */
export async function loadPermissions() {
  if (isHub() || !signedIn()) return;
  await Promise.race([api('/you').then(() => {}, () => {}), new Promise((r) => { setTimeout(r, PERMISSIONS_WAIT_MS); })]);
}
/**
 * True when a paired device's dashboard may change this setting on this machine: on its own machine the settings the hub
 * lists for it (DEVICES_OWN_MACHINE_SETTINGS), on another device only what the hub permits it
 * (DEVICES_OTHER_MACHINE_SETTINGS), or every setting on every machine with devices.canChangeSettings; never a permission
 * itself (fromHub). All of it comes as `you` in GET /api/settings and /api/devices-map.
 * @param {{hub?: boolean, device?: string|null, permissions?: string[], fromHub?: string[], mayChange?: string[]|null, mayChangeOthers?: Record<string, string[]>|null}|null|undefined} you @param {string} rule @param {string|null|undefined} machine
 */
export const deviceMayChange = (you, rule, machine) => {
  if (!you || you.hub || !you.device || !machine) return false;
  if (you.permissions?.includes('devices.canChangeSettings')) return !you.fromHub?.includes(rule);
  const may = machine === you.device ? you.mayChange : you.mayChangeOthers?.[machine];
  return Array.isArray(may) && may.includes(rule);
};
/** True when the page has any token at all. */
export const signedIn = () => Boolean(session());

/** URL for a resource that needs auth but is loaded by an <img> (no headers): fetched and turned into a blob URL. */
export async function blobUrl(path) {
  const res = await fetch(`/api${path}`, { headers: authHeaders() });
  if (!res.ok) throw new ApiError(res.status, res.statusText);
  return URL.createObjectURL(await res.blob());
}
