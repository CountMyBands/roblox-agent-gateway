import assert from "node:assert/strict";
import test from "node:test";
import { createCallHistory } from "../lib/call-history.js";

const ok = { content: [{ type: "text", text: "done" }] };

test("a reader that has seen the history gets only running calls and newly finished ones", () => {
  const history = createCallHistory({});
  const first = history.since({ epoch: "" });
  assert.equal(first.delta, false, "a new reader gets the whole list");
  assert.deepEqual(first.entries, []);

  const slow = history.start("execute_luau", {}, "a long call");
  const quick = history.start("list_roblox_studios", {}, "a short call");
  history.finish(quick, ok);
  const second = history.since({ epoch: first.epoch, after: first.finished });
  assert.equal(second.delta, true);
  assert.deepEqual(second.entries.map((e) => [e.id, e.status]), [[slow, "running"], [quick, "ok"]]);
  assert.equal(second.running, 1);

  // The slow call, started first, finishes after: it is still reported.
  history.finish(slow, ok);
  const third = history.since({ epoch: second.epoch, after: second.finished });
  assert.deepEqual(third.entries.map((e) => [e.id, e.status]), [[slow, "ok"]]);

  const idle = history.since({ epoch: third.epoch, after: third.finished });
  assert.equal(idle.delta, true);
  assert.deepEqual(idle.entries, [], "nothing new, nothing sent");
});

test("a reader from before a restart, or too far behind, gets the whole list again", () => {
  const history = createCallHistory({ config: { limit: 3 } });
  for (let i = 0; i < 5; i += 1) history.finish(history.start("get_console_output", {}, "read"), ok);
  const { epoch, finished } = history.since({ epoch: "" });
  assert.equal(finished, 5);

  const stale = history.since({ epoch: "some-earlier-run", after: finished });
  assert.equal(stale.delta, false);
  assert.equal(stale.entries.length, 3);

  const behind = history.since({ epoch, after: 1 });
  assert.equal(behind.delta, false, "4 new calls but only 3 kept: send them all");
  assert.equal(behind.entries.length, 3);
});
