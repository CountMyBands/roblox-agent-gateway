// The doorway: a tiny, long-lived front door that owns the ports agents and
// remote Studios connect to, and forwards every request to the gateway behind
// it. When the gateway is restarting or being updated, the doorway does not
// refuse anyone - it holds each request and delivers it the moment the gateway
// is back, so a restart looks like one slow call instead of an outage.
//
// It deliberately depends on nothing but Node's own modules: the desktop app
// copies this file out of the package and runs it on plain `node`, so that an
// update can replace the whole package while the doorway keeps the door open.
//
// What it will and will not replay:
//   - A request the gateway never received (connection refused, or answered
//     with x-gateway-draining) is held and retried until the hold runs out.
//   - A request the gateway received and then lost (the process died mid-call)
//     is NOT replayed unless it is a GET or HEAD: an upload or a tool call may
//     already have happened, and running it twice is worse than an error.

import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import { fileURLToPath, pathToFileURL } from "node:url";

export const DOORWAY_PATH = "/__doorway";
export const DRAINING_HEADER = "x-gateway-draining";
const TOKEN_HEADER = "x-doorway-token";

const DEFAULTS = {
  host: "127.0.0.1",
  holdMs: 120_000,     // how long a request may wait for the gateway to come back
  warmMs: 30_000,      // after a restart, how long /mcp waits for machines to reconnect
  orphanExitMs: 30 * 60_000, // gateway gone this long with nobody waiting: leave
  maxBodyBytes: 300 * 1024 * 1024, // above the relay's 256 MB transfer limit
  retryMs: 250,
};

// Hop-by-hop headers belong to one connection, never to the next one.
const HOP = new Set(["connection", "keep-alive", "proxy-connection", "transfer-encoding", "upgrade", "te", "trailer"]);
const strip = (headers) => Object.fromEntries(Object.entries(headers).filter(([key]) => !HOP.has(key.toLowerCase())));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function sourceVersion(file = fileURLToPath(import.meta.url)) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex").slice(0, 12);
}

// routes: [{ name, listenPort, upstreamPort, gated? }]. The first route is the
// gateway's own (it answers /__doorway and reports readiness); a gated route
// holds POST /mcp after a restart until no machine is still connecting.
export function createDoorway(options) {
  const settings = { ...DEFAULTS, ...options };
  const { routes, token, host } = settings;
  if (!Array.isArray(routes) || !routes.length) throw new Error("doorway needs at least one route");
  const log = settings.log || ((message) => process.stdout.write(`[${new Date().toISOString()}] ${message}\n`));
  const version = settings.version || sourceVersion();
  const primary = routes[0];

  // What the doorway believes about the gateway behind it. "unknown" until the
  // first answer, "down" while it cannot be reached, "up" otherwise.
  let state = "unknown";
  let downSince = Date.now();
  let warming = null; // promise resolved once machines have settled after a restart
  let held = 0;
  let inflight = 0;
  let stopping = false;
  const servers = [];

  function markDown(why) {
    if (state === "down") return;
    state = "down";
    downSince = Date.now();
    warming = null;
    log(`gateway unreachable (${why}); holding requests for up to ${Math.round(settings.holdMs / 1000)}s each`);
  }

  function markUp() {
    if (state === "up") return;
    const was = state;
    state = "up";
    if (was === "down") log(`gateway back after ${Math.round((Date.now() - downSince) / 1000)}s`);
    warming = warmUp();
  }

  // The gateway answers HTTP a few seconds before its machines reconnect. A
  // tool call in that window would fail for want of a machine, so /mcp waits
  // until none is still "connecting" - or warmMs, whichever comes first.
  async function warmUp() {
    const deadline = Date.now() + settings.warmMs;
    while (Date.now() < deadline && !stopping) {
      try {
        const status = await fetchJson(primary.upstreamPort, "/api/status", 2000);
        const enabled = (status?.backends || []).filter((backend) => backend.enabled !== false);
        if (!enabled.some((backend) => backend.state === "connecting")) return;
      } catch { /* not answering yet; keep trying until the deadline */ }
      await sleep(250);
    }
  }

  function fetchJson(port, pathname, timeoutMs) {
    return new Promise((resolve, reject) => {
      const request = http.get({ host, port, path: pathname, agent: false, timeout: timeoutMs }, (response) => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => { text += chunk; });
        response.on("end", () => { try { resolve(JSON.parse(text)); } catch (error) { reject(error); } });
      });
      request.on("timeout", () => request.destroy(new Error("timeout")));
      request.on("error", reject);
    });
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on("data", (chunk) => {
        size += chunk.length;
        if (size > settings.maxBodyBytes) { reject(Object.assign(new Error("body too large"), { status: 413 })); req.destroy(); return; }
        chunks.push(chunk);
      });
      req.on("end", () => resolve(Buffer.concat(chunks)));
      req.on("error", reject);
    });
  }

  function reply(res, status, message, body) {
    if (res.headersSent || res.destroyed) { res.destroy(); return; }
    // A JSON-RPC call gets a JSON-RPC error, so an MCP client shows the
    // message rather than a bare status code.
    let id = null;
    try { id = JSON.parse(body?.toString("utf8") || "null")?.id ?? null; } catch {}
    const payload = id !== null
      ? { jsonrpc: "2.0", id, error: { code: -32000, message } }
      : { error: message };
    res.writeHead(status, { "content-type": "application/json", connection: "close" });
    res.end(JSON.stringify(payload));
  }

  // One attempt at the gateway. Resolves to "sent" when a response has been
  // piped to the client, or to a reason the caller can act on.
  function attempt(route, req, res, body) {
    return new Promise((resolve) => {
      let connected = false;
      let settled = false;
      // Only a failed attempt removes its listener: a sent one still needs it
      // to cut the gateway off if the agent hangs up mid-response.
      const clientGone = () => { if (!settled) { upstream.destroy(); finish({ gone: true }); } };
      const finish = (outcome) => {
        if (settled) return;
        settled = true;
        if (!outcome.sent) res.off("close", clientGone);
        resolve(outcome);
      };
      const headers = { ...strip(req.headers), connection: "close", "content-length": String(body.length), "x-forwarded-for": req.socket.remoteAddress || "" };
      const upstream = http.request({ host, port: route.upstreamPort, method: req.method, path: req.url, headers, agent: false });

      upstream.on("socket", (socket) => socket.once("connect", () => { connected = true; }));
      upstream.on("response", (response) => {
        if (response.headers[DRAINING_HEADER]) {
          // The old process is on its way out and did not touch the request.
          response.resume();
          return finish({ retry: true, why: "gateway draining" });
        }
        res.writeHead(response.statusCode || 502, strip(response.headers));
        response.pipe(res);
        response.on("error", () => res.destroy());
        res.once("close", () => { if (!res.writableFinished) upstream.destroy(); });
        finish({ sent: true });
      });
      upstream.on("error", (error) => {
        if (!connected) return finish({ retry: true, why: error.code || error.message });
        finish({ lost: true, why: error.code || error.message });
      });
      res.once("close", clientGone);
      upstream.end(body);
    });
  }

  async function forward(route, req, res) {
    let body;
    try { body = await readBody(req); }
    catch (error) { return reply(res, error.status || 400, `Could not read the request: ${error.message}`); }

    const deadline = Date.now() + settings.holdMs;
    const gate = route.gated && req.method === "POST" && req.url.split("?")[0] === "/mcp";
    let gone = false;
    res.on("close", () => { if (!res.writableFinished) gone = true; });
    let counted = false;
    const hold = () => { if (!counted) { counted = true; held++; } };

    try {
      while (true) {
        if (gone) return;
        if (stopping) return reply(res, 503, "The Roblox Agent Gateway doorway is shutting down.", body);
        if (gate && warming) {
          hold();
          await Promise.race([warming, sleep(Math.max(0, deadline - Date.now()))]);
          if (gone) return;
        }
        const outcome = await attempt(route, req, res, body);
        if (outcome.sent) { if (route === primary) markUp(); return; }
        if (outcome.gone) return;
        if (outcome.lost) {
          if (route === primary) markDown(outcome.why);
          if (req.method !== "GET" && req.method !== "HEAD") {
            return reply(res, 502, `The gateway stopped while handling this request (${outcome.why}); it may or may not have run. Check the result before retrying.`, body);
          }
        } else if (route === primary) {
          markDown(outcome.why);
        }
        if (Date.now() >= deadline) {
          return reply(res, 503, `Roblox Agent Gateway did not come back within ${Math.round(settings.holdMs / 1000)}s. Is the desktop app running?`, body);
        }
        hold();
        await sleep(Math.min(settings.retryMs, Math.max(0, deadline - Date.now())));
      }
    } finally {
      if (counted) held--;
    }
  }

  function control(req, res) {
    const sub = req.url.split("?")[0].slice(DOORWAY_PATH.length) || "/";
    if (req.method === "GET" && sub === "/") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({
        doorway: true, version, pid: process.pid, state, held, inflight,
        routes: routes.map(({ name, listenPort, upstreamPort }) => ({ name, listenPort, upstreamPort })),
      }));
    }
    if (req.method === "POST" && sub === "/stop") {
      if (!token || req.headers[TOKEN_HEADER] !== token) { res.writeHead(401); return res.end(); }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      void stop("asked to stop").then(() => settings.onStopped?.());
      return;
    }
    res.writeHead(404); res.end();
  }

  function handler(route) {
    return (req, res) => {
      if (route === primary && req.url.startsWith(DOORWAY_PATH)) return control(req, res);
      inflight++;
      res.on("close", () => { inflight--; });
      forward(route, req, res).catch((error) => reply(res, 502, `Doorway error: ${error.message}`));
    };
  }

  async function listen() {
    for (const route of routes) {
      const server = http.createServer(handler(route));
      server.keepAliveTimeout = 5000;
      // A held request may sit here for the whole hold window.
      server.requestTimeout = 0;
      server.headersTimeout = 60_000;
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(route.listenPort, host, () => { server.off("error", reject); resolve(); });
      });
      servers.push(server);
      log(`listening on ${host}:${route.listenPort} -> ${route.upstreamPort} (${route.name})`);
    }
    if (settings.orphanExitMs > 0) {
      const timer = setInterval(() => {
        if (state !== "up" && held === 0 && inflight === 0 && Date.now() - downSince > settings.orphanExitMs) {
          clearInterval(timer);
          void stop(`gateway gone for ${Math.round(settings.orphanExitMs / 60000)} minutes`).then(() => settings.onStopped?.());
        }
      }, 30_000);
      timer.unref();
      servers.orphanTimer = timer;
    }
    return api;
  }

  async function stop(why = "stopped") {
    if (stopping) return;
    stopping = true;
    clearInterval(servers.orphanTimer);
    log(`stopping: ${why}`);
    await Promise.all(servers.map((server) => new Promise((resolve) => server.close(() => resolve()))));
  }

  const api = {
    listen,
    stop,
    version,
    get state() { return state; },
    get held() { return held; },
    get ports() { return servers.map((server) => server.address().port); },
  };
  return api;
}

// ---------------------------------------------------------------- as a program
//
//   node doorway.mjs --config <doorway.json>
//
// doorway.json: { routes, token, holdMs?, warmMs?, orphanExitMs? }

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const index = process.argv.indexOf("--config");
  if (index < 0 || !process.argv[index + 1]) {
    console.error("usage: node doorway.mjs --config <doorway.json>");
    process.exit(2);
  }
  const config = JSON.parse(fs.readFileSync(process.argv[index + 1], "utf8"));
  const doorway = createDoorway({ ...config, onStopped: () => process.exit(0) });
  doorway.listen().catch((error) => {
    console.error(`[${new Date().toISOString()}] could not listen: ${error.message}`);
    process.exit(1);
  });
}
