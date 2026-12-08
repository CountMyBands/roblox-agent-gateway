// The doorway's watchdog (app/doorwayWatchdog.js), with fakes only.
// v2: test/doorway-watchdog.test.mjs (ported as is), plus the defaults from src/constants/network.js.
import assert from "node:assert/strict";
import test from "node:test";
import { createDoorwayWatchdog, defaultIsAlive } from "../app/doorwayWatchdog.js";
import { NETWORK_DOORWAY_WATCHDOG_BACKOFF_MS, NETWORK_DOORWAY_WATCHDOG_SILENT_CHECKS } from "../src/constants/network.js";

// A doorway stand-in: health() answers while `up`, isAlive() reports `alive`
// for its pid, respawn() runs `onRespawn` (default: comes back as a new pid).
function harness(overrides = {}) {
  const world = { up: true, alive: true, pid: 100, respawns: 0, clock: 0, logs: [], changes: [] };
  world.onRespawn = overrides.onRespawn || (async () => { world.pid += 1; world.up = true; world.alive = true; return true; });
  const watch = createDoorwayWatchdog({
    pid: world.pid,
    health: async () => (world.up ? { doorway: true, pid: world.pid } : null),
    isAlive: (pid) => world.alive && pid === world.pid,
    respawn: async () => { world.respawns++; return world.onRespawn(); },
    log: (line) => world.logs.push(line),
    onChange: (snapshot) => world.changes.push(snapshot.state),
    now: () => world.clock,
    backoffMs: [5000, 15000],
    ...overrides.options,
  });
  return { world, watch };
}

test("a healthy doorway is left alone", async () => {
  const { world, watch } = harness();
  for (let i = 0; i < 5; i++) assert.equal((await watch.check()).state, "up");
  assert.equal(world.respawns, 0);
  assert.deepEqual(world.logs, []);
  assert.deepEqual(world.changes, []);
});

test("a dead doorway is respawned on the first check, and both are logged", async () => {
  const { world, watch } = harness();
  world.up = false; world.alive = false;
  const result = await watch.check();
  assert.equal(world.respawns, 1);
  assert.equal(result.state, "up");
  assert.equal(result.pid, 101);
  assert.equal(result.deaths, 1);
  assert.equal(result.respawns, 1);
  assert.deepEqual(world.changes, ["down", "respawning", "up"]);
  assert.match(world.logs[0], /Doorway died \(pid 100 has exited\)/);
  assert.match(world.logs[1], /Doorway respawned in \d+ ms \(pid 101\)/);
});

test("overlapping checks share one respawn", async () => {
  let release;
  const { world, watch } = harness({ onRespawn: () => new Promise((resolve) => { release = () => { world.pid = 200; world.up = true; world.alive = true; resolve(true); }; }) });
  world.up = false; world.alive = false;
  const first = watch.check();
  const second = watch.check();
  assert.equal(first, second);
  await new Promise((resolve) => setImmediate(resolve));
  const third = watch.check();
  assert.equal(third, first);
  release();
  await Promise.all([first, second, third]);
  assert.equal(world.respawns, 1);
  assert.equal(watch.snapshot().pid, 200);
  // The next check after it finished is a fresh one, and finds it healthy.
  assert.equal((await watch.check()).state, "up");
  assert.equal(world.respawns, 1);
});

test("a live process that misses a check is given time before a respawn", async () => {
  const { world, watch } = harness({ options: { silentChecks: 3 } });
  world.up = false; // pid still alive: hung, or busy
  assert.equal((await watch.check()).state, "up");
  assert.equal((await watch.check()).state, "up");
  assert.equal(world.respawns, 0);
  assert.equal(world.logs.length, 1, "the first miss is logged once");
  // Answers again: the miss count resets.
  world.up = true;
  await watch.check();
  world.up = false;
  await watch.check();
  await watch.check();
  assert.equal(world.respawns, 0);
  // A third miss in a row: treated as gone, without killing anything.
  const result = await watch.check();
  assert.equal(world.respawns, 1);
  assert.equal(result.state, "up");
  assert.ok(world.logs.some((line) => /has not answered for 3 checks/.test(line)));
});

test("failed respawns back off, then recover", async () => {
  const { world, watch } = harness({ onRespawn: async () => false });
  world.up = false; world.alive = false;

  let result = await watch.check();
  assert.equal(result.state, "failed");
  assert.equal(result.failures, 1);
  assert.equal(result.nextAttemptAt, 5000);
  assert.equal(world.respawns, 1);
  assert.match(world.logs.at(-1), /respawn failed \(attempt 1\); trying again in 5 s/);

  // Within the backoff: no new attempt.
  world.clock = 4999;
  result = await watch.check();
  assert.equal(world.respawns, 1);
  assert.equal(result.state, "failed");

  world.clock = 5000;
  result = await watch.check();
  assert.equal(world.respawns, 2);
  assert.equal(result.failures, 2);
  assert.equal(result.nextAttemptAt, 20000, "second wait is 15 s");

  // The last backoff repeats.
  world.clock = 20000;
  result = await watch.check();
  assert.equal(result.nextAttemptAt, 35000);
  assert.equal(world.respawns, 3);

  // Now it works.
  world.onRespawn = async () => { world.pid = 300; world.up = true; world.alive = true; return true; };
  world.clock = 35000;
  result = await watch.check();
  assert.equal(result.state, "up");
  assert.equal(result.failures, 0);
  assert.equal(result.pid, 300);
  assert.equal(result.nextAttemptAt, null);
  assert.equal(world.changes.at(-1), "up");
});

test("a respawn that throws counts as a failure with its reason", async () => {
  const { world, watch } = harness({ onRespawn: async () => { throw new Error("spawn ENOENT"); } });
  world.up = false; world.alive = false;
  const result = await watch.check();
  assert.equal(result.state, "failed");
  assert.equal(result.lastError, "spawn ENOENT");
  assert.match(world.logs.at(-1), /attempt 1: spawn ENOENT/);
});

test("a doorway brought back by someone else clears the failure", async () => {
  const { world, watch } = harness({ onRespawn: async () => false });
  world.up = false; world.alive = false;
  assert.equal((await watch.check()).state, "failed");
  world.up = true; world.alive = true; world.pid = 400;
  const result = await watch.check();
  assert.equal(result.state, "up");
  assert.equal(result.pid, 400);
  assert.equal(result.failures, 0);
  assert.match(world.logs.at(-1), /answering again \(pid 400\) without a respawn/);
});

test("a replaced doorway's new pid is noted", async () => {
  const { world, watch } = harness();
  world.pid = 555;
  const result = await watch.check();
  assert.equal(result.pid, 555);
  assert.match(world.logs.at(-1), /now pid 555 \(was 100\)/);
});

test("a health check that throws counts as a miss", async () => {
  let calls = 0;
  const watch = createDoorwayWatchdog({
    pid: 1,
    health: async () => { calls++; if (calls === 1) throw new Error("boom"); return { pid: 2 }; },
    isAlive: () => false,
    respawn: async () => true,
  });
  const result = await watch.check();
  assert.equal(result.state, "up");
  assert.equal(result.pid, 2);
  assert.equal(result.respawns, 1);
});

test("the default liveness check knows this process from a dead pid", () => {
  assert.equal(defaultIsAlive(process.pid), true);
  assert.equal(defaultIsAlive(0), false);
  assert.equal(defaultIsAlive(null), false);
  assert.equal(defaultIsAlive(2 ** 30), false);
});

test("the defaults are the documented constants: 5, 15, 30, then every 60 s; 3 silent checks", async () => {
  assert.deepEqual([...NETWORK_DOORWAY_WATCHDOG_BACKOFF_MS], [5000, 15000, 30000, 60000]);
  assert.equal(NETWORK_DOORWAY_WATCHDOG_SILENT_CHECKS, 3);
  let clock = 0;
  const watch = createDoorwayWatchdog({ pid: 1, health: async () => null, isAlive: () => false, respawn: async () => false, now: () => clock });
  const waits = [];
  for (let i = 0; i < 5; i++) {
    const s = await watch.check();
    waits.push(s.nextAttemptAt - clock);
    clock = s.nextAttemptAt;
  }
  assert.deepEqual(waits, [5000, 15000, 30000, 60000, 60000]);
});

// 2026-12-08 00:03Z: the hub ran out of ephemeral ports (Tcpip 4231); the check could not even connect, and a healthy
// doorway was taken for hung (NETWORK_LOCAL_PORTS_GONE_CODES).
test("a check that could not open a connection (no free ports) is not a miss: nothing is stopped or replaced, logged once", async () => {
  let code = null;
  const noPorts = [];
  const stopped = [];
  const { world, watch } = harness({ options: { noFreePorts: () => code, onNoPorts: (c) => noPorts.push(c), stopSilent: async (pid) => { stopped.push(pid); return true; } } });
  world.up = false; code = "ENOBUFS";
  for (let i = 0; i < 6; i++) assert.equal((await watch.check()).state, "up");
  assert.equal(world.respawns, 0);
  assert.deepEqual(stopped, []);
  assert.deepEqual(noPorts, ["ENOBUFS"]);
  assert.equal(world.logs.filter((l) => /no free network ports \(ENOBUFS\)/.test(l)).length, 1);
  assert.deepEqual(world.changes, [], "no alert");
  // Ports free up and it answers: a later stretch is logged again.
  world.up = true; code = null;
  await watch.check();
  world.up = false; code = "EADDRINUSE";
  await watch.check();
  assert.deepEqual(noPorts, ["ENOBUFS", "EADDRINUSE"]);
});

// 3.0.198: the new doorway hit EADDRINUSE because the silent one still held the port (NETWORK_DOORWAY_WATCHDOG_STOPS_SILENT).
test("a silent doorway still running is stopped before a new one starts", async () => {
  const order = [];
  const { world, watch } = harness({
    onRespawn: async () => { order.push("respawn"); world.pid = 200; world.up = true; world.alive = true; return true; },
    options: { stopSilent: async (pid) => { order.push(`stop ${pid}`); world.alive = false; return true; } },
  });
  world.up = false;
  for (let i = 0; i < NETWORK_DOORWAY_WATCHDOG_SILENT_CHECKS; i++) await watch.check();
  assert.deepEqual(order, ["stop 100", "respawn"]);
  assert.equal(watch.snapshot().pid, 200);
  assert.ok(world.logs.includes("Doorway respawned in 0 ms (pid 200)."));
});

test("a dead doorway is not stopped (nothing to stop); a respawn whose next check fails says so instead of 'pid ?'", async () => {
  const stopped = [];
  let answers = 0;
  const { world, watch } = harness({
    onRespawn: async () => { world.pid = 300; world.alive = true; return true; },
    options: { stopSilent: async (pid) => { stopped.push(pid); return true; }, health: async () => (world.up && ++answers ? { doorway: true, pid: world.pid } : null) },
  });
  world.up = false; world.alive = false;
  await watch.check();
  assert.deepEqual(stopped, []);
  assert.ok(world.logs.some((l) => /answered its start but not the next check/.test(l)));
  assert.ok(world.logs.includes("Doorway respawned in 0 ms."));
  assert.ok(!world.logs.some((l) => l.includes("pid ?")));
});
