#!/usr/bin/env node
// Read-only preview of this checkout's dashboard (public/) against the live
// gateway's data. It never runs a gateway: GET /api/* is proxied to the real
// one (default http://127.0.0.1:4747), and every other method is refused here,
// so nothing in the preview can approve, restart, save or delete anything.
//
//   node scripts/ui-preview.mjs                 # http://127.0.0.1:4790
//   node scripts/ui-preview.mjs --port 4791 --demo
//
// --demo layers fake states on top of the live data, to look at screens that
// can't be reached safely: uploads waiting for approval, a signed-out Studio,
// a machine that is down, a failing Rojo project and an update available.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const flag = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const PORT = Number(flag("--port", 4790));
const UPSTREAM = flag("--upstream", "http://127.0.0.1:4747");
const DEMO = args.includes("--demo");
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8", ".png": "image/png" };

const minutesAgo = (m) => new Date(Date.now() - m * 60_000).toISOString();

// Fake states, applied to the live JSON.
const DEMO_PATCH = {
  "/api/status": (j) => {
    j.signIn = { ...(j.signIn || {}), igloo: { state: "signed_out", since: minutesAgo(12), fix: "Open Roblox Studio on Second PC and sign in." } };
    const agent = j.backends?.find((b) => b.name === "agent");
    if (agent) Object.assign(agent, { state: "down", lastError: "ssh: connect to host macbook.tail0a1b2c.ts.net port 22: Connection timed out", uptimeMs: null });
    const igloo = j.devices?.devices?.find((d) => d.name === "igloo");
    if (igloo && j.updates?.latest) igloo.app = "2.0.20";
    if (j.assets) { j.assets.pending = 2; j.assets.needsYou = 2; }
    return j;
  },
  "/api/studios": (j) => {
    j.studios = (j.studios || []).filter((s) => s.machine !== "agent");
    return j;
  },
  "/api/rojo/projects": (j) => {
    const p = j.projects?.find((x) => x.state === "stopped");
    if (p) Object.assign(p, { state: "error", detail: "rojo exited with code 1: Couldn't find project file", desiredRunning: true });
    return j;
  },
  "/api/assets/state": (j) => {
    const source = (j.history || []).filter((r) => r.preview && r.batch?.length);
    const make = (r, id, extra) => ({ ...r, id, state: "pending", createdAt: minutesAgo(id === 9001 ? 2 : 6), decidedAt: null, finishedAt: null, result: null, error: null, ...extra });
    const pending = [];
    if (source[0]) pending.push(make(source[0], 9001, { review: { state: "done", verdict: "clear", summary: "Plain material textures. Nothing of concern.", model: "gpt-5.6-luna", effort: "xhigh" } }));
    if (source[1]) pending.push(make(source[1], 9002, { review: { state: "done", verdict: "caution", summary: "One image shows a brand-like logo; check it is original.", model: "gpt-5.6-luna", effort: "xhigh", concerns: [{ severity: "caution", area: "Branding", detail: "Logo resembles a real store chain." }] } }));
    j.pending = pending;
    return j;
  },
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (url.pathname.startsWith("/api/")) {
    if (req.method !== "GET") {
      res.writeHead(403, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Preview is read-only: nothing was changed." }));
      return;
    }
    try {
      const upstream = await fetch(UPSTREAM + url.pathname + url.search, { signal: AbortSignal.timeout(30_000) });
      const type = upstream.headers.get("content-type") || "";
      const patch = DEMO && DEMO_PATCH[url.pathname];
      if (patch && type.includes("json")) {
        const body = JSON.stringify(patch(await upstream.json()));
        res.writeHead(upstream.status, { "content-type": "application/json" });
        res.end(body);
        return;
      }
      res.writeHead(upstream.status, { "content-type": type || "application/octet-stream" });
      res.end(Buffer.from(await upstream.arrayBuffer()));
    } catch (e) {
      res.writeHead(502, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: `Preview proxy: ${e.message}` }));
    }
    return;
  }
  const rel = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname);
  const file = path.normalize(path.join(ROOT, rel));
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end("Not found"); return; }
  res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream", "cache-control": "no-store" });
  fs.createReadStream(file).pipe(res);
});
server.listen(PORT, "127.0.0.1", () => console.log(`Dashboard preview${DEMO ? " (demo states)" : ""}: http://127.0.0.1:${PORT}/  (GET /api/* -> ${UPSTREAM}, all else refused)`));
