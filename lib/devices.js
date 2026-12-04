// Devices: every machine the gateway knows (a backend, keyed by its name) is
// also a device. This PC runs the RAG client (client/rag-client.mjs) as a
// child of the hub; every other machine runs the desktop app in device mode,
// which connects its client here over the network and shows this hub's
// dashboard, so tools, machines and approvals can be handled from any of
// them. See docs/DEVICES.md.
//
// Routes, in priority order:
//   local     the hub runs the client itself (this PC) over stdin/stdout
//   tailscale the app dials ws://<hub>.ts.net:<port>/devices
//   lan       the app dials ws://<LAN address>:<port>/devices (off until allowed)
//   manual    a ws:// or wss:// URL added on the Devices page
// The network routes, and the dashboard on the same port, need a device
// token. A device is paired by `npm run install:device` (POST
// /api/devices/<name>/pair); the hub keeps only token hashes.
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import express from "express";
import { WebSocketServer } from "ws";

export const PROTOCOL = 1;
export const DEFAULT_DEVICES_CONFIG = {
  port: 4760,
  heartbeatMs: 15000,
  requestTimeoutMs: 30000,
  restartMinMs: 2000,
  restartMaxMs: 60000,
  maxLogLines: 300,
  // Whether devices may connect over the LAN until the user changes it.
  allowLan: true,
};

const NAME_PATTERN = /^[A-Za-z0-9-]+$/;
const MAX_TOKENS = 8;
const hashToken = (token) => crypto.createHash("sha256").update(String(token)).digest("hex");
const sameHash = (a, b) => typeof a === "string" && typeof b === "string" && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function clientVersionOf(source) {
  return /const CLIENT_VERSION = "([^"]+)"/.exec(String(source || ""))?.[1] || null;
}

// The address other machines on the LAN reach this PC at: a private IPv4 on
// a real adapter (not Tailscale's 100.64/10, WSL or a VM switch).
export function lanAddress(interfaces = os.networkInterfaces()) {
  const isPrivate = (ip) => /^10\./.test(ip) || /^192\.168\./.test(ip) || /^172\.(1[6-9]|2\d|3[01])\./.test(ip);
  const candidates = [];
  for (const [name, entries] of Object.entries(interfaces || {})) {
    if (/vEthernet|VirtualBox|VMware|WSL|Hyper-V|Tailscale|Loopback|docker|utun|bridge/i.test(name)) continue;
    for (const entry of entries || []) {
      if (entry.internal || (entry.family !== "IPv4" && entry.family !== 4)) continue;
      if (isPrivate(entry.address)) candidates.push({ name, address: entry.address });
    }
  }
  // Wired and Wi-Fi adapters first.
  candidates.sort((a, b) => Number(/Ethernet|Wi-?Fi|en\d/i.test(b.name)) - Number(/Ethernet|Wi-?Fi|en\d/i.test(a.name)));
  return candidates[0]?.address || null;
}

export function findNode() {
  const exe = process.platform === "win32" ? "node.exe" : "node";
  const candidates = [];
  if (process.env.STUDIO_GATEWAY_NODE) candidates.push(process.env.STUDIO_GATEWAY_NODE);
  if (!process.versions.electron) candidates.push(process.execPath);
  for (const dir of (process.env.PATH || "").split(path.delimiter)) if (dir) candidates.push(path.join(dir, exe));
  if (process.platform === "win32") candidates.push(path.join(process.env.ProgramFiles || "C:\\Program Files", "nodejs", "node.exe"));
  else candidates.push("/usr/local/bin/node", "/opt/homebrew/bin/node", "/usr/bin/node");
  return candidates.find((file) => { try { return fs.statSync(file).isFile(); } catch { return false; } }) || null;
}

// options:
//   dataRoot         where devices.json, logs/devices and the client copy live
//   clientFile       client/rag-client.mjs in the app
//   machines()       [{ name, label, remote, os }]
//   network()        async -> { tailscaleHost } (the hub's MagicDNS name, or null)
//   publish(port)    async -> "published" | "failed: ..."  (tailscale serve)
//   unpublish(port)
//   clientHome       RAG_CLIENT_HOME for the local client (tests)
export function createDevices({
  dataRoot,
  clientFile,
  machines = () => [],
  network = async () => ({ tailscaleHost: null }),
  publish = async () => "disabled",
  unpublish = () => {},
  log = () => {},
  config = {},
  port: portOverride = null,
  hub = { name: "RAG", version: "0" },
  clientHome = null,
  autoStart = true,
  spawnProcess = spawn,
  nodeCommand = findNode,
} = {}) {
  const settings = { ...DEFAULT_DEVICES_CONFIG, ...config };
  const port = portOverride ?? settings.port;
  const statePath = path.join(dataRoot, "devices.json");
  const logDir = path.join(dataRoot, "logs", "devices");
  const clientCopy = path.join(dataRoot, "client", "rag-client.mjs");

  let state = { allowLan: Boolean(settings.allowLan), devices: {} };
  try { state = { ...state, ...JSON.parse(fs.readFileSync(statePath, "utf8")) }; } catch {}
  state.devices ||= {};
  const save = () => {
    fs.mkdirSync(dataRoot, { recursive: true });
    fs.writeFileSync(`${statePath}.tmp`, `${JSON.stringify(state, null, 2)}\n`);
    fs.renameSync(`${statePath}.tmp`, statePath);
  };
  const record = (name) => (state.devices[name] ||= { enabled: true, manualRoutes: [], tokens: [], canApprove: false });
  // Whether a device's dashboard may approve and decline uploads (any upload,
  // not only its own agents') and make the other changes a device may make;
  // without it, its dashboard only looks. Only the hub's own window changes
  // it. Devices paired before the switch existed keep approving, as they did;
  // new ones start with it off.
  {
    let migrated = false;
    for (const rec of Object.values(state.devices)) {
      if (rec && typeof rec.canApprove !== "boolean") { rec.canApprove = Array.isArray(rec.tokens) && rec.tokens.length > 0; migrated = true; }
    }
    if (migrated) { try { save(); } catch {} }
  }
  const canApprove = (name) => record(name).canApprove === true;

  // Live state per device: { session, child, info, lastError, logs, restartTimer, backoff }.
  const live = new Map();
  const liveFor = (name) => {
    if (!live.has(name)) live.set(name, { session: null, child: null, info: null, lastError: null, logs: [], restartTimer: null, backoff: settings.restartMinMs });
    return live.get(name);
  };

  let shuttingDown = false;
  let localServer = null;
  let lanServer = null;
  let listenRetry = null;
  const listening = { local: null, lan: null };
  const tailscale = { state: "pending", host: null };
  let heartbeat = null;
  let nextRequestId = 1;
  let httpHandler = null;

  // ------------------------------------------------------------------ logs

  function deviceLog(name, line) {
    const entry = liveFor(name);
    const stamped = `[${new Date().toISOString()}] ${line}`;
    entry.logs.push(stamped);
    if (entry.logs.length > settings.maxLogLines) entry.logs.splice(0, entry.logs.length - settings.maxLogLines);
    try {
      fs.mkdirSync(logDir, { recursive: true });
      const file = path.join(logDir, `${name}.log`);
      fs.appendFileSync(file, `${stamped}\n`);
      if (fs.statSync(file).size > 512 * 1024) fs.writeFileSync(file, `${entry.logs.join("\n")}\n`);
    } catch {}
  }

  // ---------------------------------------------------------------- tokens

  // A device may hold several tokens (the app on it, a client run by hand);
  // each label keeps its newest one.
  const tokensOf = (name) => (record(name).tokens ||= []);
  const tokenValid = (name, token) => Boolean(token) && tokensOf(name).some((entry) => sameHash(hashToken(token), entry.hash));
  function issueToken(name, label) {
    const rec = record(name);
    const token = crypto.randomBytes(24).toString("base64url");
    rec.tokens = [...tokensOf(name).filter((entry) => entry.label !== label), { hash: hashToken(token), label, at: new Date().toISOString() }].slice(-MAX_TOKENS);
    rec.pairedAt = new Date().toISOString();
    save();
    deviceLog(name, `paired: issued a device token for the ${label}`);
    return token;
  }
  // The device a request's token belongs to (Authorization: Bearer, or the
  // rag_token cookie), or null.
  function deviceForToken(token) {
    if (!token) return null;
    const hash = hashToken(token);
    for (const name of Object.keys(state.devices)) {
      if (tokensOf(name).some((entry) => sameHash(hash, entry.hash))) return name;
    }
    return null;
  }

  // ------------------------------------------------------------ client file

  const clientSource = () => { try { return fs.readFileSync(clientFile, "utf8"); } catch { return null; } };
  const bundledVersion = () => clientVersionOf(clientSource());

  // Run the client from a copy in the data folder: the app's own copy may be
  // inside app.asar, which a plain node cannot read.
  function preparedClient() {
    const source = clientSource();
    if (!source) throw new Error(`the client file is missing (${clientFile}).`);
    let current = null;
    try { current = fs.readFileSync(clientCopy, "utf8"); } catch {}
    if (current !== source) {
      fs.mkdirSync(path.dirname(clientCopy), { recursive: true });
      fs.writeFileSync(`${clientCopy}.tmp`, source);
      fs.renameSync(`${clientCopy}.tmp`, clientCopy);
    }
    return clientCopy;
  }

  // ---------------------------------------------------------------- devices

  const machineList = () => machines().filter((machine) => machine && NAME_PATTERN.test(machine.name || ""));
  const machineNamed = (name) => machineList().find((machine) => machine.name === name) || null;
  // Only one machine is this PC: the first one that is not reached over SSH.
  const isLocal = (name) => machineList().find((machine) => !machine.remote)?.name === name;

  // ws:// routes a device's app may dial, best first: the LAN is the
  // shortest path when the device is at home, Tailscale works from anywhere.
  function networkRoutes(name) {
    const routes = [];
    if (state.allowLan && listening.lan) routes.push({ kind: "lan", url: `ws://${listening.lan}:${port}/devices` });
    if (tailscale.state === "published" && tailscale.host && listening.local) routes.push({ kind: "tailscale", url: `ws://${tailscale.host}:${port}/devices` });
    for (const url of record(name).manualRoutes || []) routes.push({ kind: "manual", url });
    return routes;
  }

  // Where the app on another device opens this hub when nothing better
  // answers: the Tailscale name works from anywhere. The app tries the
  // routes' own addresses first (LAN before Tailscale).
  function hubUrl() {
    if (tailscale.state === "published" && tailscale.host) return `http://${tailscale.host}:${port}`;
    if (state.allowLan && listening.lan) return `http://${listening.lan}:${port}`;
    return null;
  }

  function describe(name) {
    const machine = machineNamed(name);
    const rec = record(name);
    const entry = liveFor(name);
    const session = entry.session;
    const local = isLocal(name);
    const hasApp = tokensOf(name).some((token) => token.label === "app");
    const routes = [];
    if (local) routes.push({ kind: "local", label: "This PC", detail: "Run by the hub", available: true });
    if (!state.allowLan) routes.push({ kind: "lan", label: "LAN", detail: "LAN is off on the hub", available: false });
    for (const route of networkRoutes(name)) routes.push({ ...route, label: route.kind === "tailscale" ? "Tailscale" : route.kind === "lan" ? "LAN" : "Manual", detail: route.url, available: true });
    for (const route of routes) route.inUse = Boolean(session && session.route === route.kind && (route.kind !== "manual" || session.url === route.url));
    const latest = bundledVersion();
    return {
      name,
      label: machine?.label || name,
      local,
      remote: Boolean(machine?.remote),
      os: machine?.os || null,
      enabled: rec.enabled !== false,
      state: session ? "connected"
        : rec.enabled === false ? "off"
        : local ? (entry.child ? "connecting" : entry.lastError ? "error" : "disconnected")
        : hasApp ? "disconnected" : "not_installed",
      route: session?.route || null,
      connectedAt: session ? new Date(session.connectedAt).toISOString() : null,
      lastSeen: rec.lastSeen || null,
      client: session?.client || null,
      app: session?.client?.app || null,
      capabilities: session?.capabilities || [],
      updateAvailable: Boolean(session?.client?.version && latest && session.client.version !== latest),
      paired: tokensOf(name).length > 0,
      pairedAt: rec.pairedAt || null,
      canApprove: !local && rec.canApprove === true,
      info: entry.info,
      lastError: entry.lastError,
      routes,
    };
  }

  const list = () => machineList().map((machine) => describe(machine.name));

  function summary() {
    const devices = list();
    return {
      port,
      listening,
      allowLan: Boolean(state.allowLan),
      lanAddress: lanAddress(),
      tailscale,
      hubUrl: hubUrl(),
      clientVersion: bundledVersion(),
      connected: devices.filter((device) => device.state === "connected").length,
      total: devices.length,
    };
  }

  // ---------------------------------------------------------------- sessions

  function openSession(name, { route, url = null, send, close, hello }) {
    const entry = liveFor(name);
    const previous = entry.session;
    const session = {
      route, url, send, close,
      client: hello.client || null,
      capabilities: Array.isArray(hello.capabilities) ? hello.capabilities.map(String) : [],
      connectedAt: Date.now(),
      lastHeard: Date.now(),
      pending: new Map(),
    };
    entry.session = session;
    entry.lastError = null;
    record(name).lastSeen = new Date().toISOString();
    save();
    if (previous) {
      // One connection per device: the newest wins.
      failPending(previous, "the device reconnected");
      deviceLog(name, `replaced the ${previous.route} connection with ${route}`);
      if (previous.route === "local") stopChild(name, { superseded: true });
      else previous.close();
    }
    const app = session.client?.app ? `, app ${session.client.app}` : "";
    deviceLog(name, `connected via ${route}${url ? ` (${url})` : ""}: client ${session.client?.version || "?"}${app} on ${session.client?.platform || "?"}`);
    log({ type: "devices", message: `${name} connected via ${route}` });
    void call(name, "info", {}, { timeoutMs: 10000 }).then((info) => { entry.info = { ...info, at: new Date().toISOString() }; }).catch(() => {});
    return session;
  }

  function failPending(session, reason) {
    for (const pending of session.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(reason));
    }
    session.pending.clear();
  }

  function closeSession(name, session, reason) {
    const entry = liveFor(name);
    if (entry.session !== session) return;
    entry.session = null;
    failPending(session, `the device disconnected (${reason})`);
    deviceLog(name, `disconnected: ${reason}`);
    log({ type: "devices", message: `${name} disconnected: ${reason}` });
    scheduleChild(name);
  }

  function receive(name, session, message) {
    session.lastHeard = Date.now();
    if (!message || typeof message !== "object") return;
    if (message.type === "response") {
      const pending = session.pending.get(message.id);
      if (!pending) return;
      session.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) pending.reject(new Error(message.error.message || "the device reported an error"));
      else pending.resolve(message.result);
    } else if (message.type === "ping") {
      session.send({ type: "pong", t: message.t });
    } else if (message.type === "request") {
      // v1 has no client-to-hub methods.
      session.send({ type: "response", id: message.id, error: { message: `the hub has no method '${message.method}'` } });
    }
  }

  const welcome = (name, extra = {}) => ({ type: "welcome", protocol: PROTOCOL, hub, heartbeatMs: settings.heartbeatMs, routes: networkRoutes(name), ...extra });

  function call(name, method, params = {}, { timeoutMs = settings.requestTimeoutMs } = {}) {
    if (!machineNamed(name)) return Promise.reject(new Error(`no device named '${name}'.`));
    const session = liveFor(name).session;
    if (!session) return Promise.reject(new Error(`device '${name}' has no client connected.`));
    if (!session.capabilities.includes(method)) return Promise.reject(new Error(`device '${name}' runs client ${session.client?.version || "?"}, which has no '${method}'; update the app there.`));
    const id = nextRequestId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        session.pending.delete(id);
        reject(new Error(`device '${name}' did not answer '${method}' within ${Math.round(timeoutMs / 1000)}s.`));
      }, timeoutMs);
      session.pending.set(id, { resolve, reject, timer });
      session.send({ type: "request", id, method, params });
    });
  }

  function helloProblem(message, name) {
    if (message?.type !== "hello") return "expected a hello first";
    if (Number(message.protocol) !== PROTOCOL) return `protocol ${message.protocol} is not supported (the hub speaks ${PROTOCOL}); update the app`;
    if (name && message.device !== name) return `this connection is for device '${name}', not '${message.device}'`;
    return null;
  }

  // ------------------------------------------------- local client (this PC)

  function startChild(name) {
    const entry = liveFor(name);
    clearTimeout(entry.restartTimer);
    entry.restartTimer = null;
    if (shuttingDown || !isLocal(name) || entry.child || entry.session || record(name).enabled === false) return false;
    const node = typeof nodeCommand === "function" ? nodeCommand() : nodeCommand;
    if (!node) { entry.lastError = "Node.js was not found on this PC; install it or set STUDIO_GATEWAY_NODE."; return false; }
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.NODE_OPTIONS;
    if (clientHome) env.RAG_CLIENT_HOME = clientHome;
    let child;
    try {
      child = spawnProcess(node, [preparedClient(), "--stdio", "--device", name, "--route", "local"], { env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    } catch (e) {
      entry.lastError = `could not start the client: ${e.message}`;
      scheduleChild(name);
      return false;
    }
    const startedAt = Date.now();
    const handle = { process: child, superseded: false, session: null };
    entry.child = handle;
    deviceLog(name, "starting the local client");
    const send = (message) => { try { child.stdin.write(`${JSON.stringify(message)}\n`); } catch {} };
    let buffer = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      if (buffer.length > 8 * 1024 * 1024) { deviceLog(name, "the client sent an oversized line; stopping it"); child.kill(); return; }
      let index;
      while ((index = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, index).replace(/\r$/, "").trim();
        buffer = buffer.slice(index + 1);
        if (!line) continue;
        let message;
        try { message = JSON.parse(line); } catch { deviceLog(name, `stdout: ${line.slice(0, 300)}`); continue; }
        if (!handle.session) {
          const problem = helloProblem(message, name);
          if (problem) {
            send({ type: "reject", reason: problem });
            entry.lastError = problem;
            deviceLog(name, `refused the client: ${problem}`);
            child.stdin.end();
            continue;
          }
          // The hub started it, so it is trusted; it gets a token when it has
          // none the hub knows.
          send(welcome(name, tokenValid(name, message.token) ? {} : { pairing: { token: issueToken(name, "local client") } }));
          handle.session = openSession(name, { route: "local", send, close: () => child.kill(), hello: message });
          continue;
        }
        receive(name, handle.session, message);
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      for (const line of String(chunk).split(/\r?\n/)) if (line.trim()) deviceLog(name, line.trimEnd());
    });
    child.stdin.on("error", () => {});
    const finish = (reason) => {
      if (entry.child !== handle) return;
      entry.child = null;
      if (Date.now() - startedAt > 60000) entry.backoff = settings.restartMinMs;
      if (!handle.superseded && !handle.session && !entry.lastError) entry.lastError = `the client exited before connecting (${reason})`;
      if (handle.session) closeSession(name, handle.session, reason);
      if (!handle.superseded) scheduleChild(name);
    };
    child.once("error", (e) => { entry.lastError = `could not start the client: ${e.message}`; finish(e.message); });
    child.once("exit", (code, signal) => finish(signal ? `stopped (${signal})` : `exited with code ${code}`));
    return true;
  }

  function stopChild(name, { superseded = false } = {}) {
    const entry = liveFor(name);
    const handle = entry.child;
    if (!handle) return;
    handle.superseded = superseded;
    entry.child = null;
    try { handle.process.stdin.end(); } catch {}
    const proc = handle.process;
    setTimeout(() => { try { if (proc.exitCode == null) proc.kill(); } catch {} }, 1500).unref?.();
    if (handle.session && entry.session === handle.session) {
      entry.session = null;
      failPending(handle.session, "the client was stopped");
    }
  }

  // Restart the local client after it drops, backing off.
  function scheduleChild(name) {
    const entry = liveFor(name);
    if (shuttingDown || !autoStart || !isLocal(name) || entry.child || entry.session || entry.restartTimer) return;
    if (record(name).enabled === false) return;
    const delay = entry.backoff;
    entry.backoff = Math.min(entry.backoff * 2, settings.restartMaxMs);
    entry.restartTimer = setTimeout(() => { entry.restartTimer = null; startChild(name); }, delay);
    entry.restartTimer.unref?.();
  }

  // ------------------------------------------------------ WebSocket transport

  const wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024 });
  wss.on("connection", (socket, request, routeKind) => {
    let session = null;
    let name = null;
    const send = (message) => { try { socket.send(JSON.stringify(message)); } catch {} };
    const helloTimer = setTimeout(() => socket.close(1008, "no hello"), 10000);
    socket.on("message", (data) => {
      let message;
      try { message = JSON.parse(String(data)); } catch { return; }
      if (session) return receive(name, session, message);
      clearTimeout(helloTimer);
      const problem = helloProblem(message, null)
        || (!machineNamed(message.device) ? `no device named '${message.device}' on this hub` : null)
        || (!tokenValid(message.device, message.token) ? "the device token is not valid; pair this device again from the hub (npm run install:device)" : null)
        || (record(message.device).enabled === false ? "this device is turned off on the hub" : null);
      if (problem) {
        send({ type: "reject", reason: problem });
        if (machineNamed(message?.device)) deviceLog(message.device, `refused a ${routeKind} connection from ${request.socket.remoteAddress}: ${problem}`);
        socket.close(1008, "rejected");
        return;
      }
      name = message.device;
      // The client says which of its routes it dialled; it is only shown.
      const kind = ["tailscale", "lan", "manual"].includes(message.route) ? message.route : routeKind;
      send(welcome(name));
      session = openSession(name, { route: kind, url: typeof message.url === "string" ? message.url : null, send, close: () => socket.close(1000, "replaced"), hello: message });
    });
    socket.on("close", () => {
      clearTimeout(helloTimer);
      if (session) closeSession(name, session, "connection closed");
    });
    socket.on("error", () => {});
  });

  // Paired devices use the whole hub through this port: the app on another
  // machine shows the dashboard from here. Every request carries a device
  // token (requests arrive through Tailscale serve and the LAN, so the
  // address proves nothing). What a device may do there is lib/request-guard.js.
  const requestToken = (req) => {
    const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || "")?.[1];
    if (bearer) return { token: bearer, auth: "bearer" };
    return { token: /(?:^|;\s*)rag_token=([^;]+)/.exec(req.headers.cookie || "")?.[1] || null, auth: "cookie" };
  };
  function handleRequest(req, res) {
    const { token, auth } = requestToken(req);
    const device = deviceForToken(token);
    if (!device) {
      res.writeHead(401, { "content-type": "text/plain", "cache-control": "no-store" });
      res.end("RAG hub: this address needs a paired device. Open it from the Roblox Agent Gateway app on that device.\n");
      return;
    }
    // This PC's own client keeps its token in a plain file (~/.rag) that any
    // program here can read; this PC uses its own window, not this port.
    if (isLocal(device)) {
      res.writeHead(403, { "content-type": "text/plain", "cache-control": "no-store" });
      res.end("RAG hub: this PC's own client token does not open the dashboard. Use the Roblox Agent Gateway window on this PC.\n");
      return;
    }
    if (!httpHandler) {
      res.writeHead(503, { "content-type": "text/plain" });
      res.end("RAG hub is starting.\n");
      return;
    }
    req.ragDevice = device;
    req.ragAuth = auth;
    req.ragCanApprove = canApprove(device);
    httpHandler(req, res);
  }
  function handleUpgrade(routeKind) {
    return (request, socket, head) => {
      if (new URL(request.url, "http://x").pathname !== "/devices") return socket.destroy();
      wss.handleUpgrade(request, socket, head, (ws) => wss.emit("connection", ws, request, routeKind));
    };
  }

  function listen(host, routeKind) {
    return new Promise((resolve) => {
      const server = http.createServer(handleRequest);
      server.on("upgrade", handleUpgrade(routeKind));
      server.once("error", (e) => resolve({ server: null, error: e }));
      server.listen(port, host, () => resolve({ server, error: null }));
    });
  }

  async function listenAll() {
    clearTimeout(listenRetry);
    if (shuttingDown) return;
    let retry = false;
    if (!localServer) {
      const { server, error } = await listen("127.0.0.1", "manual");
      if (server) {
        localServer = server;
        listening.local = `127.0.0.1:${server.address().port}`;
        log({ type: "devices", message: `device endpoint on http://${listening.local}` });
      } else {
        retry = true;
        log({ type: "devices", level: "warn", message: `device port ${port} is busy (${error.code || error.message}); retrying` });
      }
    }
    const wantLan = state.allowLan ? lanAddress() : null;
    if (lanServer && (!wantLan || listening.lan !== wantLan)) { lanServer.close(); lanServer = null; listening.lan = null; }
    if (wantLan && !lanServer && port > 0) {
      const { server, error } = await listen(wantLan, "lan");
      if (server) {
        lanServer = server;
        listening.lan = wantLan;
        log({ type: "devices", message: `device endpoint open to the LAN on http://${wantLan}:${port}` });
      } else {
        retry = true;
        log({ type: "devices", level: "warn", message: `could not listen on the LAN (${wantLan}:${port}): ${error.code || error.message}` });
      }
    }
    if (retry && !shuttingDown) {
      listenRetry = setTimeout(() => void listenAll(), 5000);
      listenRetry.unref?.();
    }
  }

  // ---------------------------------------------------------------- actions

  // A token for the app on a device, and where it reaches this hub. The
  // token is only ever shown here, to the installer.
  function pair(name) {
    if (!machineNamed(name)) throw new Error(`no device named '${name}'.`);
    if (isLocal(name)) throw new Error(`'${name}' is this PC; it runs the hub itself.`);
    const routes = networkRoutes(name);
    if (!routes.length) throw new Error("devices cannot reach this hub yet: Tailscale is not publishing the device port and LAN connections are off.");
    // A new app token is a new device as far as approvals go: view only,
    // until the hub's window turns it on again.
    record(name).canApprove = false;
    return { device: name, token: issueToken(name, "app"), hubUrl: hubUrl(), routes };
  }

  // Forget every token of a device: its app is refused until paired again.
  function unpair(name) {
    if (!machineNamed(name)) throw new Error(`no device named '${name}'.`);
    record(name).tokens = [];
    // Paired again, it starts over as a new device: view only.
    record(name).canApprove = false;
    save();
    deviceLog(name, "unpaired: all of its device tokens were revoked");
    const entry = liveFor(name);
    if (entry.session && entry.session.route !== "local") { const session = entry.session; session.close(); closeSession(name, session, "unpaired"); }
    return describe(name);
  }

  // The local client is restarted; an app is asked to dial in again.
  function reconnect(name) {
    if (!machineNamed(name)) throw new Error(`no device named '${name}'.`);
    const entry = liveFor(name);
    entry.backoff = settings.restartMinMs;
    entry.lastError = null;
    stopChild(name, { superseded: true });
    if (entry.session) {
      const session = entry.session;
      session.close();
      closeSession(name, session, "reconnect requested");
    }
    clearTimeout(entry.restartTimer);
    entry.restartTimer = null;
    startChild(name);
    return describe(name);
  }

  function setCanApprove(name, allow) {
    if (!machineNamed(name)) throw new Error(`no device named '${name}'.`);
    if (isLocal(name)) throw new Error(`'${name}' is this PC; its own window always can.`);
    if (typeof allow !== "boolean") throw new Error("say allow: true or false.");
    record(name).canApprove = allow;
    save();
    deviceLog(name, allow ? "may approve uploads from its dashboard" : "its dashboard is view only");
    return describe(name);
  }

  function setEnabled(name, enabled) {
    if (!machineNamed(name)) throw new Error(`no device named '${name}'.`);
    record(name).enabled = Boolean(enabled);
    save();
    const entry = liveFor(name);
    if (!enabled) {
      clearTimeout(entry.restartTimer);
      entry.restartTimer = null;
      stopChild(name, { superseded: true });
      if (entry.session) { const session = entry.session; session.close(); closeSession(name, session, "turned off"); }
    } else {
      entry.backoff = settings.restartMinMs;
      startChild(name);
    }
    return describe(name);
  }

  function addRoute(name, url) {
    if (!machineNamed(name)) throw new Error(`no device named '${name}'.`);
    let parsed;
    try { parsed = new URL(String(url || "").trim()); } catch { throw new Error("enter a ws:// or wss:// URL."); }
    if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") throw new Error("enter a ws:// or wss:// URL.");
    if (parsed.pathname === "/") parsed.pathname = "/devices";
    const rec = record(name);
    rec.manualRoutes ||= [];
    if (!rec.manualRoutes.includes(parsed.href)) rec.manualRoutes.push(parsed.href);
    save();
    pushRoutes(name);
    return describe(name);
  }

  function removeRoute(name, url) {
    const rec = record(name);
    rec.manualRoutes = (rec.manualRoutes || []).filter((entry) => entry !== url);
    save();
    pushRoutes(name);
    return describe(name);
  }

  // A connected client keeps the routes it may dial later; tell it of changes.
  function pushRoutes(name) {
    liveFor(name).session?.send(welcome(name));
  }

  async function setAllowLan(allow) {
    state.allowLan = Boolean(allow);
    save();
    await listenAll();
    for (const machine of machineList()) pushRoutes(machine.name);
    return summary();
  }

  // ------------------------------------------------------------- lifecycle

  async function start() {
    await listenAll();
    if (port > 0 && localServer) {
      try {
        const net = await network();
        tailscale.host = net?.tailscaleHost || null;
        tailscale.state = tailscale.host ? await publish(port) : "unavailable";
      } catch (e) {
        tailscale.state = `failed: ${e.message}`;
      }
    } else {
      tailscale.state = "disabled";
    }
    heartbeat = setInterval(() => {
      const now = Date.now();
      for (const [name, entry] of live) {
        const session = entry.session;
        if (!session) continue;
        if (now - session.lastHeard > settings.heartbeatMs * 3) {
          session.close();
          closeSession(name, session, "stopped answering");
          continue;
        }
        session.send({ type: "ping", t: now });
      }
    }, settings.heartbeatMs);
    heartbeat.unref?.();
    if (autoStart) for (const machine of machineList()) startChild(machine.name);
  }

  async function shutdown({ quit = true } = {}) {
    shuttingDown = true;
    clearInterval(heartbeat);
    clearTimeout(listenRetry);
    for (const [name, entry] of live) {
      clearTimeout(entry.restartTimer);
      stopChild(name, { superseded: true });
      if (entry.session) { entry.session.close(); failPending(entry.session, "the hub is shutting down"); entry.session = null; }
    }
    for (const client of wss.clients) client.terminate();
    localServer?.close();
    lanServer?.close();
    if (quit && tailscale.state === "published") { try { unpublish(port); } catch {} }
  }

  // ------------------------------------------------------------ agent tool

  const reply = (value, isError = false) => ({ content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value, isError });
  const TOOLS = [{
    name: "list_devices",
    description: "List the gateway's machines (the target Studio ID prefixes) with each one's RAG client state: connected, route, client and app version, platform, capabilities and last system info. Read-only.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  }];
  const toolNames = new Set(TOOLS.map((tool) => tool.name));
  async function handleTool(name) {
    if (name === "list_devices") {
      return reply({
        ...summary(),
        devices: list().map(({ name: device, label, state: deviceState, route, client, app, capabilities, info, lastError, lastSeen, updateAvailable }) => ({ name: device, label, state: deviceState, route, client, app, capabilities, info, lastError, lastSeen, updateAvailable })),
      });
    }
    return reply({ error: `unknown tool ${name}` }, true);
  }

  // --------------------------------------------------------------- router

  const router = express.Router();
  router.use((req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
  const wrap = (fn) => async (req, res) => {
    try { res.json(await fn(req)); }
    catch (e) { res.status(400).json({ error: e.message }); }
  };
  // Which device is looking (null on this PC's own window).
  router.get("/", wrap((req) => ({ ...summary(), viewer: req.ragDevice || null, devices: list() })));
  router.post("/settings", express.json(), wrap((req) => setAllowLan(req.body?.allowLan)));
  router.get("/:name/logs", wrap((req) => ({ name: req.params.name, lines: liveFor(req.params.name).logs, logPath: path.join(logDir, `${req.params.name}.log`) })));
  router.post("/:name/routes", express.json(), wrap((req) => addRoute(req.params.name, req.body?.url)));
  router.delete("/:name/routes", wrap((req) => removeRoute(req.params.name, String(req.query.url || ""))));
  router.post("/:name/:action", express.json(), wrap(async (req) => {
    const { name, action } = req.params;
    // Pairing hands out a token, so only this PC may ask for one.
    if (action === "pair") {
      if (req.ragDevice) throw new Error("pair a device from the hub PC itself (npm run install:device).");
      return pair(name);
    }
    if (action === "unpair") return unpair(name);
    // Only the hub's own window: request-guard refuses it to every device.
    if (action === "approvals") {
      if (req.ragDevice) throw new Error("only the hub PC's own window can change this.");
      return setCanApprove(name, req.body?.allow);
    }
    if (action === "reconnect") return reconnect(name);
    if (action === "enable") return setEnabled(name, true);
    if (action === "disable") return setEnabled(name, false);
    // The app checks the hub for a newer release now (and installs it).
    if (action === "update") return { name, result: await call(name, "update", {}, { timeoutMs: 15000 }) };
    if (action === "ping" || action === "info") {
      const started = Date.now();
      const result = await call(name, action, {}, { timeoutMs: 15000 });
      if (action === "info") liveFor(name).info = { ...result, at: new Date().toISOString() };
      return { name, ms: Date.now() - started, result };
    }
    throw new Error(`unknown action '${action}'`);
  }));

  return {
    router, start, shutdown, list, describe, summary, call, pair, unpair, reconnect, setEnabled, setCanApprove, canApprove, addRoute, removeRoute, setAllowLan,
    setHttpHandler: (handler) => { httpHandler = handler; },
    TOOLS, toolNames, handleTool, settings,
    get port() { return localServer?.address()?.port ?? null; },
  };
}
