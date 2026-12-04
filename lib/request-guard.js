// Who may ask the dashboard for what. The gateway's own port listens on
// loopback only, but a web page in any browser on this PC can still reach it:
// by rebinding its own name to 127.0.0.1 (the Host header then names that
// site) or by posting a form across sites (the Origin header names it). So a
// request must name this PC as its host, and a change must not come from
// another site's page.
//
// Every program on this PC reaches the port too, agents included, and a
// program sends no Origin at all. So on the dashboard's own port every change
// (approving an upload, settings, pairing...) and every read of a secret also
// needs the dashboard's per-launch token (lib/dashboard-auth.js). Only MCP
// calls and the transfer relay (which has its own token) are left to
// programs. The Rojo plugin's port keeps the Origin check alone: its Studio
// plugin is a program, and agents can do the same through MCP.
//
// Paired devices reach the same app through the device port (lib/devices.js)
// with a device token. A device runs agents and shows the dashboard, but the
// hub's secrets and the commands it runs stay with the hub PC: the routes
// below are refused to every device. Express matches routes in any case and
// with or without a trailing slash, so these patterns do too.

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const ANY = /.*/;
const CHANGES = /^(POST|PUT|PATCH|DELETE)$/;

const HUB_ONLY = [
  // Open Cloud keys and the .ROBLOSECURITY cookie, and changes to the accounts.
  [ANY, /^\/api\/assets\/accounts\/[^/]+\/(keys\/[^/]+|cookie)\/reveal\/?$/i],
  [CHANGES, /^\/api\/assets\/accounts(\/.*)?$/i],
  // Settings that name a command the hub runs (screening's review.command).
  [CHANGES, /^\/api\/assets\/config\/?$/i],
  // Adding, editing or removing a backend sets the command the hub spawns.
  [/^POST$/, /^\/api\/backends\/?$/i],
  [/^(PUT|PATCH|DELETE)$/, /^\/api\/backends\/[^/]+\/?$/i],
  // Which devices may connect, and how.
  [CHANGES, /^\/api\/devices\/settings\/?$/i],
  [CHANGES, /^\/api\/devices\/[^/]+\/(pair|unpair|routes|approvals)\/?$/i],
  // Rojo serves folders of this PC, and its plugin goes into this PC's Studio.
  [CHANGES, /^\/api\/rojo\/(projects|plugin\/install)\/?$/i],
  [/^POST$/, /^\/api\/quit\/?$/i],
];

// What a program on this PC may still change without the dashboard's token.
const PROGRAM_ROUTES = /^\/(mcp|transfer)(\/|$)/i;
// Reading a secret back (an Open Cloud key, a cookie).
const REVEAL = /\/reveal\/?$/i;

// The path as routing sees it, without the query and with runs of slashes
// collapsed, so `//api` or `/api//x` cannot slip past a pattern.
const routeOf = (url) => `/${String(url || "").split("?")[0].split("/").filter(Boolean).join("/")}`;
// Express's URL parser drops a `#...`, turns `\` into `/` and trims some
// whitespace, so `/x/reveal#` or `/api\x` would route somewhere the patterns
// above never see. No browser or client of ours sends those raw; refuse them.
const AMBIGUOUS_URL = /[^\x21-\x7e]|[#\\]/;
export const ambiguousUrl = (url) => AMBIGUOUS_URL.test(String(url || ""));

// Whether a request from this PC needs the dashboard's token.
export function needsDashboard({ method, path }) {
  const route = routeOf(path);
  if (REVEAL.test(route)) return true;
  if (SAFE_METHODS.has(String(method).toUpperCase())) return false;
  return !PROGRAM_ROUTES.test(route);
}

const hostnameOf = (host) => {
  const value = String(host || "").trim().toLowerCase();
  if (value.startsWith("[")) return value.slice(0, value.indexOf("]") + 1);
  return value.replace(/:\d+$/, "");
};
export const isLoopbackHost = (host) => LOOPBACK_HOSTS.has(hostnameOf(host));

function originHost(origin) {
  try { return new URL(origin).host; } catch { return null; }
}

// Why a request from this PC (not through the device port) is refused, or
// null. `dashboard(headers)` says whether it carries the dashboard's token;
// without it (the Rojo plugin's port) the Origin check is the whole guard.
export function localRequestProblem({ method, headers = {}, path = "/", dashboard = null }) {
  if (!isLoopbackHost(headers.host)) return "the dashboard answers only to 127.0.0.1 or localhost";
  if (!SAFE_METHODS.has(String(method).toUpperCase())) {
    const origin = headers.origin;
    if (origin != null) {
      const host = originHost(origin);
      if (!host || !isLoopbackHost(host)) return "changes are accepted only from the dashboard itself";
    }
  }
  if (dashboard && needsDashboard({ method, path }) && !dashboard(headers)) return "only the Roblox Agent Gateway window can do this";
  return null;
}

// Why a paired device's request is refused, or null. `auth` is how its token
// came: a cookie rides along on any site's form post, so changes need the
// Authorization header the app sends. `canApprove` is the device's "Can
// approve uploads" switch (lib/devices.js): without it its dashboard only
// looks, though its agents still reach MCP and the relay.
export function deviceRequestProblem({ method, path, auth, canApprove = false }) {
  const verb = String(method).toUpperCase();
  const route = routeOf(path);
  if (HUB_ONLY.some(([methods, pattern]) => methods.test(verb) && pattern.test(route))) return "only the hub PC itself can do this";
  if (!SAFE_METHODS.has(verb) && auth !== "bearer") return "changes from a device need its token in the Authorization header";
  if (!SAFE_METHODS.has(verb) && !canApprove && !PROGRAM_ROUTES.test(route)) return "this device's dashboard is view only; turn on \"Can approve uploads\" for it in the hub's own window";
  return null;
}

// Express middleware. With `dashboard` (lib/dashboard-auth.js's verify) it
// guards the dashboard app; without it, the Rojo plugin API.
export function createRequestGuard({ dashboard = null } = {}) {
  return function guardRequests(req, res, next) {
    const path = req.originalUrl || req.url;
    const problem = ambiguousUrl(path) ? "that address is not one the gateway serves"
      : req.ragDevice
      ? deviceRequestProblem({ method: req.method, path, auth: req.ragAuth, canApprove: req.ragCanApprove === true })
      : localRequestProblem({ method: req.method, headers: req.headers, path, dashboard: dashboard && ((headers) => dashboard(headers, req.method)) });
    if (!problem) return next();
    res.status(403).json({ error: `Refused: ${problem}.` });
  };
}
export const guardRequests = createRequestGuard();
