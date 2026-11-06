import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test, { mock } from "node:test";
import { createRelayForward, relayForwardArgs } from "../lib/relay-forward.js";

const SSH_ARGS = ["-T", "-i", "key", "-o", "BatchMode=yes", "user@host", "StudioMCP"];

// A fake ssh: records how it was started; the test speaks for it.
function fakeSpawn() {
  const runs = [];
  const spawn = (command, args) => {
    const proc = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.stderr.setEncoding = () => {};
    proc.killed = false;
    proc.kill = () => { proc.killed = true; proc.emit("exit", null); };
    runs.push({ command, args, proc });
    return proc;
  };
  return { spawn, runs };
}

test("the forward reuses the backend's ssh arguments without its remote command", () => {
  assert.deepEqual(relayForwardArgs(SSH_ARGS, 4750), ["-v", "-N", "-o", "ExitOnForwardFailure=yes", "-R", "127.0.0.1:4750:127.0.0.1:4750", "-T", "-i", "key", "-o", "BatchMode=yes", "user@host"]);
});

test("the forward is up only once ssh says so, and a failed one retries with backoff", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { spawn, runs } = fakeSpawn();
    const lines = [];
    const forward = createRelayForward({ name: "mac", command: "ssh", args: SSH_ARGS, port: 4750, spawn, log: (line) => lines.push(line) });
    forward.start();
    assert.equal(runs.length, 1);
    assert.equal(forward.state(), "starting");

    // The port is still held there: ssh says so and exits.
    runs[0].proc.stderr.emit("data", "Error: remote port forwarding failed for listen port 4750\n");
    runs[0].proc.emit("exit", 255);
    assert.equal(forward.state(), "down");
    assert.match(forward.error(), /remote port forwarding failed/);
    assert.ok(lines.some((line) => /failed/.test(line)));
    mock.timers.tick(1999);
    assert.equal(runs.length, 1);
    mock.timers.tick(1);
    assert.equal(runs.length, 2, "retried after 2 s");

    runs[1].proc.stderr.emit("data", "debug1: Authentication succeeded (publickey).\ndebug1: remote forward success for: listen 127.0.0.1:4750, connect 127.0.0.1:4750\n");
    assert.equal(forward.state(), "up");
    assert.equal(forward.summary().error, undefined);

    // A drop goes back to down and retries, the backoff doubled.
    runs[1].proc.emit("exit", 255);
    assert.equal(forward.state(), "down");
    mock.timers.tick(3999);
    assert.equal(runs.length, 2);
    mock.timers.tick(1);
    assert.equal(runs.length, 3, "retried after 4 s");

    // Stopping kills ssh and never retries.
    forward.stop();
    assert.equal(runs[2].proc.killed, true);
    assert.equal(forward.state(), "stopped");
    mock.timers.tick(120_000);
    assert.equal(runs.length, 3);
  } finally {
    mock.timers.reset();
  }
});
