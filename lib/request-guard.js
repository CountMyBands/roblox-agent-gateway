// Who may ask the dashboard for what. The gateway's own port listens on
// loopback only, but a web page in any browser on this PC can still reach it:
// by rebinding its own name to 127.0.0.1 (the Host header then names that
// site) or by posting a form across sites (the Origin header names it). So a
// request must name this PC as its host, and a change must come from this
// PC's own page or from a program that sends no Origin at all.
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
  [CHANGES, /^\/api\/devices\/[^/]+\/(pair|unpair|routes)\/?$/i],
  // Rojo serves folders of this PC, and its plugin goes into this PC's Studio.
  [CHANGES, /^\/api\/rojo\/(projects|plugin\/install)\/?$/i],
  [/^POST$/, /^\/api\/quit\/?$/i],
];

const hostnameOf = (host) => {
  const value = String(host || "").trim().toLowerCase();
  if (value.startsWith("[")) return value.slice(0, value.indexOf("]") + 1);
  return value.replace(/:\d+$/, "");
};
export const isLoopbackHost = (host) => LOOPBACK_HOSTS.has(hostnameOf(host));

function originHost(origin) {
  try { return new URL(origin).host; } catch { return null; }
}

// Why a request from this PC (not through the device port) is refused, or null.
export function localRequestProblem({ method, headers = {} }) {
  if (!isLoopbackHost(headers.host)) return "the dashboard answers only to 127.0.0.1 or localhost";
  if (SAFE_METHODS.has(String(method).toUpperCase())) return null;
  const origin = headers.origin;
  if (origin == null) return null;
  const host = originHost(origin);
  if (!host || !isLoopbackHost(host)) return "changes are accepted only from the dashboard itself";
  return null;
}

// Why a paired device's request is refused, or null. `auth` is how its token
// came: a cookie rides along on any site's form post, so changes need the
// Authorization header the app sends.
export function deviceRequestProblem({ method, path, auth }) {
  const verb = String(method).toUpperCase();
  const route = String(path || "").split("?")[0];
  if (HUB_ONLY.some(([methods, pattern]) => methods.test(verb) && pattern.test(route))) return "only the hub PC itself can do this";
  if (!SAFE_METHODS.has(verb) && auth !== "bearer") return "changes from a device need its token in the Authorization header";
  return null;
}

// Express middleware for the dashboard app and the Rojo plugin API.
export function guardRequests(req, res, next) {
  const problem = req.ragDevice
    ? deviceRequestProblem({ method: req.method, path: req.originalUrl || req.url, auth: req.ragAuth })
    : localRequestProblem(req);
  if (!problem) return next();
  res.status(403).json({ error: `Refused: ${problem}.` });
}
