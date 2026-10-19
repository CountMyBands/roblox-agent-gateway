import assert from "node:assert/strict";
import test from "node:test";
import { createTargetHealth } from "../lib/target-health.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (condition, ms = 2000) => {
  const deadline = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await sleep(10);
  }
};

// A health monitor whose re-checks answer from a script: each call takes the
// next scripted answer, repeating the last one.
function monitor(answers, config = {}) {
  const calls = [];
  const events = { quarantined: [], rejoined: [] };
  let index = 0;
  const health = createTargetHealth({
    recheck: async (fullId) => { calls.push(fullId); const answer = answers[Math.min(index++, answers.length - 1)]; return typeof answer === "function" ? answer() : answer; },
    config: { quarantineMs: 40, maxQuarantineMs: 120, probeTimeoutMs: 50, ...config },
    onQuarantine: (fullId) => events.quarantined.push(fullId),
    onRejoin: (fullId, info) => events.rejoined.push({ fullId, ...info }),
  });
  return { health, calls, events };
}

test("one timeout marks a Studio unresponsive and an immediate re-check that answers clears it", async () => {
  const { health, calls, events } = monitor(["ok"]);
  try {
    health.timedOut("m:a", { error: "Request timed out", tool: "execute_luau" });
    assert.equal(health.state("m:a").state, "unresponsive");
    assert.equal(health.blocked("m:a"), null, "a single short timeout must not fail calls fast yet");
    await until(() => health.state("m:a").state === "ok");
    assert.deepEqual(calls, ["m:a"]);
    assert.deepEqual(events.quarantined, []);
    assert.equal(events.rejoined[0].wasQuarantined, false);
  } finally { health.shutdown(); }
});

test("two timeouts quarantine; calls fail fast with an actionable message; backoff doubles up to the cap", async () => {
  const { health, calls, events } = monitor(["timeout"]);
  try {
    health.timedOut("m:a", { error: "Request timed out", tool: "execute_luau" });
    // The confirmation re-check also times out: quarantined.
    await until(() => health.blocked("m:a"));
    assert.deepEqual(events.quarantined, ["m:a"]);
    const message = health.message("m:a");
    assert.match(message, /Studio m:a is not responding: likely loading, a modal dialog, or a busy main thread/);
    assert.match(message, /Quarantined until \d{4}-\d\d-\d\dT/);
    assert.match(message, /rejoins by itself/);
    const state = health.state("m:a");
    assert.equal(state.quarantined, true);
    assert.ok(Date.parse(state.since) <= Date.now());
    // Re-checks keep failing and the delay grows: 40 -> 80 -> 120 (cap) -> 120.
    const startCalls = calls.length;
    await sleep(400);
    const made = calls.length - startCalls;
    assert.ok(made >= 2 && made <= 5, `re-checks should back off (made ${made})`);
    assert.equal(events.quarantined.length, 1, "a quarantined Studio is not re-quarantined");
  } finally { health.shutdown(); }
});

test("a full-length call timeout quarantines at once, and the Studio rejoins when a re-check answers", async () => {
  const { health, events } = monitor(["timeout", "ok"]);
  try {
    health.timedOut("m:a", { error: "Request timed out", tool: "execute_luau", severe: true });
    assert.ok(health.blocked("m:a"), "a 90 s timeout is evidence enough on its own");
    await until(() => health.state("m:a").state === "ok", 1000);
    assert.equal(events.rejoined.length, 1);
    assert.equal(events.rejoined[0].wasQuarantined, true);
  } finally { health.shutdown(); }
});

test("any successful call lifts the quarantine immediately", () => {
  const { health } = monitor(["timeout"], { quarantineMs: 60_000 });
  try {
    health.timedOut("m:a", { severe: true });
    assert.ok(health.blocked("m:a"));
    health.succeeded("m:a");
    assert.equal(health.blocked("m:a"), null);
    assert.equal(health.state("m:a").state, "ok");
  } finally { health.shutdown(); }
});

test("a skipped re-check (machine down, Studio busy) is not counted against the Studio", async () => {
  const { health, calls } = monitor(["skipped"]);
  try {
    health.timedOut("m:a", { error: "timed out" });
    await until(() => calls.length >= 2, 1000);
    assert.equal(health.blocked("m:a"), null, "skipped re-checks never quarantine");
    assert.equal(health.state("m:a").strikes, 1);
  } finally { health.shutdown(); }
});

test("forget drops a closed Studio and its timers; summary lists only unresponsive Studios", async () => {
  const { health, calls } = monitor(["timeout"], { quarantineMs: 30 });
  try {
    health.timedOut("m:a", { severe: true, tool: "get_studio_state" });
    health.timedOut("m:b", { severe: true });
    assert.deepEqual(health.summary().map((entry) => entry.targetStudioId).sort(), ["m:a", "m:b"]);
    assert.equal(health.summary().find((e) => e.targetStudioId === "m:a").lastTool, "get_studio_state");
    health.forget("m:a");
    const before = calls.filter((id) => id === "m:a").length;
    await sleep(120);
    assert.equal(calls.filter((id) => id === "m:a").length, before, "a forgotten Studio is not re-checked");
    assert.deepEqual(health.summary().map((entry) => entry.targetStudioId), ["m:b"]);
  } finally { health.shutdown(); }
});
