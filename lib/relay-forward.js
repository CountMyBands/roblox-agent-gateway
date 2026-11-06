// Forwards a remote machine's 127.0.0.1:<port> back to this PC's
// 127.0.0.1:<port> (the transfer relay, behind the doorway), so a Studio
// there reaches the relay at the same address as a Studio on the hub, and one
// HTTP allow-list entry serves a place on every machine.
//
// It is its own `ssh -N -R` process, using the backend's ssh arguments minus
// the remote command, apart from the connection that carries the machine's
// MCP: a forward that fails (the port still held by an ssh that has not quite
// exited, say) is retried on its own, without touching MCP.
//
// state(): "starting" until ssh reports the forward ("remote forward
// success", which ssh prints at -v), then "up"; "down" between attempts;
// "stopped" after stop(). error(): ssh's last word on a failed attempt.
import { spawn as spawnProcess } from "node:child_process";

const MIN_BACKOFF_MS = 2000;
const MAX_BACKOFF_MS = 60_000;
// An attempt that stayed up this long resets the backoff.
const STEADY_MS = 60_000;

export function relayForwardArgs(sshArgs, port) {
  const spec = `127.0.0.1:${port}:127.0.0.1:${port}`;
  return ["-v", "-N", "-o", "ExitOnForwardFailure=yes", "-R", spec, ...sshArgs.slice(0, -1)];
}

export function createRelayForward({ name, command, args, port, env = process.env, log = () => {}, spawn = spawnProcess }) {
  let child = null;
  let state = "down";
  let error = null;
  let timer = null;
  let backoff = MIN_BACKOFF_MS;
  let stopped = false;
  let startedAt = 0;

  function attempt() {
    timer = null;
    if (stopped) return;
    state = "starting";
    startedAt = Date.now();
    let lastLine = "";
    let proc;
    try {
      proc = spawn(command, relayForwardArgs(args, port), { env, windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    } catch (e) {
      error = e.message;
      return retry();
    }
    child = proc;
    proc.stderr?.setEncoding?.("utf8");
    proc.stderr?.on("data", (chunk) => {
      for (const line of String(chunk).split(/\r?\n/)) {
        if (!line.trim()) continue;
        if (/remote forward success/i.test(line)) {
          if (state !== "up") log(`relay forward up: ${name}'s 127.0.0.1:${port} reaches this PC's relay`);
          state = "up";
          error = null;
        } else if (/remote port forwarding failed|forwarding failed|permission denied|could not resolve|connection (refused|timed out)|connect to host/i.test(line)) {
          lastLine = line.replace(/^debug\d:\s*/, "").trim();
        }
      }
    });
    proc.on("error", (e) => { lastLine = e.message; });
    proc.on("exit", (code) => {
      if (child === proc) child = null;
      if (stopped) return;
      const wasUp = state === "up";
      error = lastLine || `ssh exited with code ${code}`;
      state = "down";
      log(wasUp ? `relay forward to ${name} dropped (${error}); reconnecting` : `relay forward to ${name} failed: ${error}`);
      if (Date.now() - startedAt >= STEADY_MS) backoff = MIN_BACKOFF_MS;
      retry();
    });
  }

  function retry() {
    if (stopped || timer) return;
    state = "down";
    const delay = backoff;
    backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
    timer = setTimeout(attempt, delay);
    timer.unref?.();
  }

  return {
    start() { stopped = false; if (!child && !timer) attempt(); },
    stop() {
      stopped = true;
      state = "stopped";
      if (timer) { clearTimeout(timer); timer = null; }
      if (child) { try { child.kill(); } catch {} child = null; }
    },
    state: () => state,
    error: () => error,
    summary: () => ({ state, port, ...(error && state !== "up" ? { error } : {}) }),
  };
}
