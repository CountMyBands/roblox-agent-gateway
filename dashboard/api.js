// The dashboard's API client. The token never comes from the server: the app
// shell or the dev entry point opens the page with #admin=<token> (the hub) or
// #device=<token> (a paired device, view-only unless it may approve) in the URL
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

/** @returns {{kind: 'admin'|'device', token: string}|null} */
function session() {
  try { return JSON.parse(sessionStorage.getItem(KEY) ?? 'null'); } catch { return null; }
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
  return body;
}

export const get = (p) => api(p);
export const post = (p, body = {}) => { shared.clear(); return api(p, { method: 'POST', body }); };
export const del = (p) => { shared.clear(); return api(p, { method: 'DELETE' }); };

/**
 * How old a shared read may be. The shell (every 4 s) and the open page (every 3 s) poll the same endpoints; within this
 * window one answer, or one request still on its way, serves both. Any write (post, del) starts fresh.
 */
const SHARED_FRESH_MS = 2500;
/** @type {Map<string, {at: number, p: Promise<*>}>} */
const shared = new Map();

/** A poll's read of `p`, shared with the shell's and other views' polls of the same path (SHARED_FRESH_MS). @param {string} p */
export function getShared(p) {
  const hit = shared.get(p);
  if (hit && Date.now() - hit.at < SHARED_FRESH_MS) return hit.p;
  const entry = { at: Date.now(), p: get(p) };
  shared.set(p, entry);
  entry.p.catch(() => { if (shared.get(p) === entry) shared.delete(p); });
  return entry.p;
}

/** True when the gateway answers at all (any HTTP answer, even an error page): false while it restarts. */
export async function reachable() {
  try {
    const res = await fetch('/api/status', { headers: authHeaders(), signal: AbortSignal.timeout(REACHABLE_TIMEOUT_MS), cache: 'no-store' });
    return res.status < 500;
  } catch { return false; }
}

/** True in the hub's own window (admin token); false on a paired device. */
export const isHub = () => session()?.kind === 'admin';
/** True when the page has any token at all. */
export const signedIn = () => Boolean(session());

/** URL for a resource that needs auth but is loaded by an <img> (no headers): fetched and turned into a blob URL. */
export async function blobUrl(path) {
  const res = await fetch(`/api${path}`, { headers: authHeaders() });
  if (!res.ok) throw new ApiError(res.status, res.statusText);
  return URL.createObjectURL(await res.blob());
}
