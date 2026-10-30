#!/usr/bin/env node
// RAG client: what each device runs so the RAG hub (the Roblox Agent Gateway
// on the hub PC) can reach that machine directly. One file, no dependencies.
// The desktop app in device mode imports it (startDevice); the hub runs it as
// a command for its own PC and over SSH. See docs/DEVICES.md.
//
//   rag-client.mjs --stdio --device <name>   the hub runs it (Local, SSH routes)
//   rag-client.mjs run                       dial the hub over the saved routes
//   rag-client.mjs status                    print the saved config
//
// New device tools add a handler to METHODS; its name is advertised to the
// hub in the hello, so the hub can tell what an older client supports.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CLIENT_VERSION = "0.2.0";
const PROTOCOL = 1;

let CONFIG_DIR = process.env.RAG_CLIENT_HOME || path.join(os.homedir(), ".rag");
let CONFIG_PATH = path.join(CONFIG_DIR, "client.json");
let APP = null;

let log = (...parts) => process.stderr.write(`[rag-client] ${parts.join(" ")}\n`);

function readConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8")); } catch { return {}; }
}
function writeConfig(config) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  const tmp = `${CONFIG_PATH}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, CONFIG_PATH);
}

function runtime() {
  if (typeof globalThis.Bun !== "undefined") return `bun ${globalThis.Bun.version}`;
  if (process.versions.electron) return `electron ${process.versions.electron} (node ${process.versions.node})`;
  return `node ${process.versions.node}`;
}

// ------------------------------------------------------------------ methods

const METHODS = {
  ping: async () => ({ pong: true, at: Date.now() }),
  info: async () => {
    const cpus = os.cpus() || [];
    return {
      clientVersion: CLIENT_VERSION,
      app: APP,
      runtime: runtime(),
      platform: process.platform,
      arch: process.arch,
      os: process.platform === "win32" && os.version ? `${os.version()} (${os.release()})` : `${os.type()} ${os.release()}`,
      hostname: os.hostname(),
      user: os.userInfo().username,
      uptimeSeconds: Math.round(os.uptime()),
      cpu: { model: cpus[0]?.model?.trim() || null, count: cpus.length },
      memory: { totalBytes: os.totalmem(), freeBytes: os.freemem() },
      pid: process.pid,
    };
  },
};

// The token proves a WebSocket client is the paired device. On stdio the hub
// started us itself, and only uses it to tell whether we still hold a token.
function hello(device, route, config, url = null) {
  return {
    type: "hello",
    protocol: PROTOCOL,
    device,
    route,
    ...(config.token ? { token: config.token } : {}),
    ...(url ? { url } : {}),
    client: { version: CLIENT_VERSION, platform: process.platform, arch: process.arch, hostname: os.hostname(), runtime: runtime(), ...(APP ? { app: APP } : {}) },
    capabilities: Object.keys(METHODS),
  };
}

// One connection to the hub, whatever carries it. send(obj) writes a message;
// the returned function takes each message received.
function session({ device, send, onWelcome, onReject }) {
  let welcomed = false;
  return async (message) => {
    if (!message || typeof message !== "object") return;
    switch (message.type) {
      case "welcome": {
        welcomed = true;
        const config = readConfig();
        let changed = false;
        if (message.pairing?.token) {
          config.token = message.pairing.token;
          config.pairedAt = new Date().toISOString();
          changed = true;
        }
        if (message.hub) { config.hub = message.hub; changed = true; }
        // Keep a route this client was given even if the hub does not list it.
        if (Array.isArray(message.routes)) {
          const known = new Set(message.routes.map((route) => route.url));
          config.routes = [...message.routes, ...(config.routes || []).filter((route) => route.pinned && !known.has(route.url))];
          changed = true;
        }
        if (config.device !== device) { config.device = device; changed = true; }
        if (changed) {
          try { writeConfig(config); } catch (e) { log(`could not save ${CONFIG_PATH}: ${e.message}`); }
        }
        onWelcome?.(message);
        return;
      }
      case "reject":
        onReject?.(message.reason || "rejected");
        return;
      case "ping":
        send({ type: "pong", t: message.t });
        return;
      case "pong":
        return;
      case "request": {
        if (!welcomed) return;
        const handler = Object.hasOwn(METHODS, message.method) ? METHODS[message.method] : null;
        if (!handler) return send({ type: "response", id: message.id, error: { message: `this client (${CLIENT_VERSION}) has no method '${message.method}'` } });
        try {
          send({ type: "response", id: message.id, result: await handler(message.params || {}) });
        } catch (e) {
          send({ type: "response", id: message.id, error: { message: e?.message || String(e) } });
        }
        return;
      }
      default:
        return;
    }
  };
}

// ------------------------------------------------------------------- stdio

// The hub started this process (Local or SSH route) and owns its stdin and
// stdout: one JSON message per line each way. Logs go to stderr.
function runStdio(device, route) {
  const config = readConfig();
  const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
  const receive = session({
    device,
    send,
    onReject: (reason) => { log(`hub refused: ${reason}`); process.exit(2); },
  });
  let buffer = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, index).replace(/\r$/, "").trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      let message;
      try { message = JSON.parse(line); } catch { log(`ignored a line that is not JSON`); continue; }
      void receive(message);
    }
  });
  // The hub closing our stdin (or the SSH channel dropping) ends us.
  process.stdin.on("end", () => process.exit(0));
  process.stdout.on("error", () => process.exit(0));
  send(hello(device, route, config));
}

// --------------------------------------------------------------- WebSocket


// Whether a route's hub answers at all (any HTTP status will do).
async function answers(url) {
  try {
    await fetch(url.replace(/^ws/, "http"), { signal: AbortSignal.timeout(3000) });
    return true;
  } catch {
    return false;
  }
}

// better: routes ahead of this one. While connected here, they are checked
// every two minutes; when one answers, this connection is closed so the
// next round starts from the top and takes it (the LAN when back home).
function dial(url, device, route, config, { onSocket, onWelcome, better = [] } = {}) {
  return new Promise((resolve) => {
    let socket;
    try { socket = new WebSocket(url); } catch (e) { return resolve({ ok: false, reason: e.message }); }
    onSocket?.(socket);
    let welcomed = false;
    let rejected = null;
    let lastHeard = Date.now();
    let watchdog = null;
    let upgrade = null;
    // An address that is not there (the LAN away from home) can take a long
    // time to fail on its own.
    const openTimer = setTimeout(() => { if (socket.readyState === 0) socket.close(); }, 5000);
    const send = (message) => { try { socket.send(JSON.stringify(message)); } catch {} };
    const receive = session({
      device,
      send,
      onWelcome: (message) => {
        welcomed = true;
        log(`connected to ${message.hub?.name || "the hub"} via ${route}`);
        const heartbeat = Number(message.heartbeatMs) || 15000;
        clearInterval(watchdog);
        watchdog = setInterval(() => { if (Date.now() - lastHeard > heartbeat * 3) socket.close(); }, heartbeat);
        if (better.length && !upgrade) {
          upgrade = setInterval(async () => {
            for (const candidate of better) {
              if (await answers(candidate.url)) {
                log(`${candidate.kind} answers again; switching to it from ${route}`);
                socket.close();
                return;
              }
            }
          }, 2 * 60 * 1000);
        }
        onWelcome?.(message);
      },
      onReject: (reason) => { rejected = reason; },
    });
    socket.addEventListener("open", () => send(hello(device, route, config, url)));
    socket.addEventListener("message", (event) => {
      lastHeard = Date.now();
      let message;
      try { message = JSON.parse(typeof event.data === "string" ? event.data : Buffer.from(event.data).toString("utf8")); } catch { return; }
      void receive(message);
    });
    socket.addEventListener("error", () => {});
    socket.addEventListener("close", () => {
      clearTimeout(openTimer);
      clearInterval(watchdog);
      clearInterval(upgrade);
      resolve({ ok: welcomed, rejected, reason: rejected || (welcomed ? "connection closed" : "could not connect") });
    });
  });
}

// Try the saved routes top to bottom, reconnecting through the first that
// works, until stopped. A command-line client exits when it cannot go on; the
// app keeps retrying and reports through onState.
function runSocket({ onState = () => {}, exitOnFailure = true } = {}) {
  let stopped = false;
  let socket = null;
  // Waits that stop() cuts short, so a stopped client lets its process exit.
  let wake = null;
  const pause = (ms) => new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    wake = () => { clearTimeout(timer); resolve(); };
  });
  const fail = async (code, state) => {
    onState(state);
    if (exitOnFailure) process.exit(code);
    await pause(30000);
  };
  const loop = async () => {
    if (typeof WebSocket === "undefined") {
      log(`this runtime (${runtime()}) has no built-in WebSocket; use Node 22+ or Bun.`);
      return fail(1, { state: "error", reason: "no WebSocket in this runtime" });
    }
    let backoff = 1000;
    while (!stopped) {
      const config = readConfig();
      const routes = (config.routes || []).filter((route) => /^wss?:\/\//.test(route?.url || ""));
      if (!config.device || !config.token || !routes.length) {
        log(`not paired yet: pair this device from the hub so it saves a token and routes in ${CONFIG_PATH}.`);
        await fail(1, { state: "unpaired" });
        continue;
      }
      for (const [index, route] of routes.entries()) {
        if (stopped) return;
        onState({ state: "connecting", route: route.kind, url: route.url });
        const started = Date.now();
        const result = await dial(route.url, config.device, route.kind || "manual", config, {
          onSocket: (value) => { socket = value; },
          onWelcome: (message) => onState({ state: "connected", route: route.kind, url: route.url, hub: message.hub }),
          better: routes.slice(0, index),
        });
        socket = null;
        if (stopped) return;
        if (result.rejected) {
          log(`hub refused this device: ${result.rejected}`);
          await fail(2, { state: "rejected", reason: result.rejected });
          break;
        }
        if (result.ok) {
          // A connection that lasted resets the backoff.
          if (Date.now() - started > 30000) backoff = 1000;
          log(`${route.kind} route closed; reconnecting`);
          onState({ state: "disconnected", route: route.kind, reason: result.reason });
          break;
        }
        log(`${route.kind} route ${route.url}: ${result.reason}`);
      }
      if (stopped) return;
      onState({ state: "disconnected", reason: "no route answered" });
      await pause(backoff);
      backoff = Math.min(backoff * 2, 30000);
    }
  };
  void loop();
  return { stop: () => { stopped = true; wake?.(); try { socket?.close(); } catch {} } };
}

// The desktop app in device mode: keep this device connected to the hub.
// configDir holds client.json ({ device, token, routes }); app is the app's
// version, reported to the hub.
// methods: extra handlers the app adds (e.g. update), advertised like the
// client's own.
export function startDevice({ configDir, app = null, logger = null, onState, methods = {} } = {}) {
  if (configDir) {
    CONFIG_DIR = configDir;
    CONFIG_PATH = path.join(configDir, "client.json");
  }
  if (logger) log = (...parts) => logger(parts.join(" "));
  APP = app;
  Object.assign(METHODS, methods);
  return runSocket({ onState, exitOnFailure: false });
}
export { CLIENT_VERSION };

// --------------------------------------------------------------------- CLI

function usage() {
  process.stderr.write(`RAG client ${CLIENT_VERSION}
  rag-client --stdio --device <name> [--route local|ssh]   run for the hub over stdin/stdout
  rag-client run                                          connect to the hub over the saved routes
  rag-client status                                       print the saved config
  rag-client --version
`);
}

function main(argv) {
  const flag = (name) => {
    const index = argv.indexOf(name);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  if (argv.includes("--version")) return process.stdout.write(`${CLIENT_VERSION}\n`);
  if (argv.includes("--stdio")) {
    const device = flag("--device");
    if (!device) { usage(); process.exit(1); }
    return runStdio(device, flag("--route") || "local");
  }
  if (argv[0] === "run") return void runSocket();
  if (argv[0] === "status") {
    const config = readConfig();
    if (config.token) config.token = `${config.token.slice(0, 4)}… (hidden)`;
    return process.stdout.write(`${JSON.stringify({ version: CLIENT_VERSION, runtime: runtime(), configPath: CONFIG_PATH, ...config }, null, 2)}\n`);
  }
  usage();
  process.exit(argv.length ? 1 : 0);
}

// Run as a command, not when the app imports it.
const invokedAs = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invokedAs && invokedAs === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
