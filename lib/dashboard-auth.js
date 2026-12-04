// Proof that a request comes from the dashboard window, not from some other
// program on this PC. The gateway's port answers every local program, and
// agents are local programs: a request with no Origin header could be any of
// them. So approving an upload, reading or editing a key or cookie, pairing a
// device and every other change through /api need this token too.
//
// The token is new on every launch and lives only in memory. The desktop app
// adds it as a header to the requests its own window makes
// (electron/main.cjs), so the page's scripts never see it and no other
// browser sends it. A gateway run without the app (`npm run server`) prints a
// one-time link instead; opening it sets the token as an HttpOnly,
// SameSite=Strict cookie on that browser.
//
// STUDIO_GATEWAY_DASHBOARD_TOKEN fixes the token (tests). It is read once and
// removed from the environment, so the programs the gateway starts never
// inherit it.

import crypto from "node:crypto";

export const DASHBOARD_HEADER = "x-rag-dashboard";
export const DASHBOARD_COOKIE = "rag_dashboard";
export const DASHBOARD_LOGIN_PATH = "/dashboard-login";
const ENV_NAME = "STUDIO_GATEWAY_DASHBOARD_TOKEN";

const cookieValue = (header, name) => {
  for (const part of String(header || "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return null;
};

export function createDashboardAuth({ token = null, env = process.env } = {}) {
  const fromEnv = env[ENV_NAME];
  delete env[ENV_NAME];
  const secret = token || fromEnv || crypto.randomBytes(32).toString("hex");
  const expected = Buffer.from(secret);
  const matches = (value) => {
    if (typeof value !== "string" || !value) return false;
    const given = Buffer.from(value);
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
  };
  // One-time codes for the printed link; each opens one browser, once.
  const codes = new Set();

  return {
    get token() { return secret; },
    // Whether this request carries the token: the header, or the cookie. A
    // cookie also reaches every other port of 127.0.0.1, and SameSite counts
    // those as the same site, so with the cookie a change must come from this
    // very origin (port included); a read cannot be seen by another origin.
    verify(headers = {}, method = "GET") {
      if (matches(headers[DASHBOARD_HEADER])) return true;
      if (!matches(cookieValue(headers.cookie, DASHBOARD_COOKIE))) return false;
      if (["GET", "HEAD", "OPTIONS"].includes(String(method).toUpperCase())) return true;
      return Boolean(headers.host) && headers.origin === `http://${headers.host}`;
    },
    loginUrl(origin) {
      const code = crypto.randomBytes(18).toString("hex");
      codes.add(code);
      return `${origin}${DASHBOARD_LOGIN_PATH}?code=${code}`;
    },
    // GET /dashboard-login?code=...: trade a one-time code for the cookie.
    login(req, res) {
      const code = String(req.query?.code || "");
      if (!codes.has(code)) return res.status(403).type("text/plain").send("This dashboard link was already used or is not valid. Restart the gateway for a new one.\n");
      codes.delete(code);
      res.set("Cache-Control", "no-store");
      res.cookie(DASHBOARD_COOKIE, secret, { httpOnly: true, sameSite: "strict", path: "/" });
      res.redirect(302, "/");
    },
  };
}
