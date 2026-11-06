import assert from "node:assert/strict";
import test from "node:test";
import { assessUnsaved, createStudioCloser, LUAU_EDIT_STATE, undoStep } from "../lib/studio-closer.js";
import { claimsProcess } from "../lib/studio-identity.js";

const HOUR = 60 * 60_000;
const CLEAN = { report: { undoKnown: true, edited: false, editors: 0 } };
const EDITED = { report: { undoKnown: true, edited: true, lastChange: "Assistant 2", editors: 0 } };
const TEAM_CREATE = { report: { undoKnown: true, edited: true, lastChange: "Assistant 2", editors: 2 } };

// One machine 'agent' with Studio processes, and what the gateway knows
// about each listed Studio: who opened it, its mode, its edit state.
function world() {
  const w = {
    procs: [],
    stopped: [],
    marked: [],
    copiesClosed: [],
    launches: {}, // target -> openedAs record
    states: {}, // target -> { mode, available } | null
    edits: {}, // target -> editState answer
    holders: {}, // target -> playtest holder
    identities: {}, // target -> { placeId, file, names }
    copies: new Set(),
    calls: [],
  };
  w.host = {
    async listStudioProcesses() { w.calls.push("list"); return w.procs.map((p) => ({ ...p })); },
    async stopStudio(pid, options) { w.stopped.push({ pid, ...(options ? { options } : {}) }); w.procs = w.procs.filter((p) => p.pid !== pid); },
  };
  w.closer = createStudioCloser({
    studio: {
      parseTargetStudioId(raw) {
        const id = String(raw ?? "").trim();
        const colon = id.indexOf(":");
        if (colon <= 0) return { problem: `Invalid target_studio_id '${id}'.` };
        return { fullId: id, machine: id.slice(0, colon), studioId: id.slice(colon + 1) };
      },
      async studioState(id) { w.calls.push(`state ${id}`); return id in w.states ? w.states[id] : { mode: "Edit", available: ["Edit"] }; },
      async editState(id) { w.calls.push(`edits ${id}`); return w.edits[id] || CLEAN; },
      playtestHolder: (id) => w.holders[id] || null,
      identityOf: (id) => w.identities[id] || { target_studio_id: id, placeId: null, file: null, names: [] },
    },
    launcher: {
      openedAs: (id) => w.launches[id] || null,
      markClosed: (id) => { w.marked.push(id); return true; },
    },
    testCopies: {
      testCopyOf: (id) => w.copies.has(id) ? { machine: "agent", file: "/x/game-20261102-010101.rbxl", pid: 1 } : null,
      async closeCopy(id) { w.copiesClosed.push(id); w.marked.push(id); return { structuredContent: { ok: true, target_studio_id: id, closed: true, pid: 1 } }; },
    },
    hostFor: (machine) => machine === "agent" ? { host: w.host } : { problem: `Machine '${machine}' is not enabled in the gateway.` },
    claimsProcess,
  });
  w.close = async (args, name = "close_studio") => {
    const result = await w.closer.handleTool(name, args);
    assert.equal(result.isError, !result.structuredContent.ok);
    return result.structuredContent;
  };
  // A place the gateway launched an hour ago, still running as pid, whose
  // last undo step when it connected was baseline.
  w.launched = (id, pid, placeId, baseline = "Assistant 1") => {
    w.launches[id] = { machine: "agent", place: { place_id: placeId }, pid, testCopy: false, launched: true, launchedAt: Date.now() - HOUR, undoBaseline: baseline };
    w.procs.push({ pid, age: 3600, placeId, file: null, title: null });
  };
  return w;
}

test("close_studio is the one listed close tool; close_test_copy is an unlisted alias", () => {
  const w = world();
  assert.deepEqual(w.closer.TOOLS.map((tool) => tool.name), ["close_studio"]);
  assert.deepEqual([...w.closer.aliases], ["close_test_copy"]);
  const schema = w.closer.TOOLS[0].inputSchema;
  assert.deepEqual(Object.keys(schema.properties), ["target_studio_id", "user_studio", "discard_unsaved"]);
  assert.deepEqual(schema.required, ["target_studio_id"]);
});

test("a test copy closes through closeCopy with no further checks, by either name", async () => {
  const w = world();
  w.copies.add("agent:copy");
  w.states["agent:copy"] = { mode: "Play", available: ["Server", "Client"] };
  const closed = await w.close({ target_studio_id: "agent:copy" });
  assert.equal(closed.ok, true);
  assert.equal(closed.closed, true);
  assert.equal(closed.kind, "test_copy");
  assert.equal(closed.unsaved_work, "test_copy");
  assert.deepEqual(w.copiesClosed, ["agent:copy"]);
  assert.deepEqual(w.calls, [], "a copy is thrown away anyway: no mode or edit check");

  w.copies.add("agent:copy2");
  assert.equal((await w.close({ target_studio_id: "agent:copy2" }, "close_test_copy")).closed, true);
  // The old name still closes nothing but test copies.
  w.launched("agent:place", 500, 42);
  const refused = await w.close({ target_studio_id: "agent:place" }, "close_test_copy");
  assert.equal(refused.reason, "not_a_test_copy");
  assert.match(refused.error, /close_studio/);
  assert.deepEqual(w.stopped, []);
});

test("a place the gateway opened closes when nothing in it was edited, and its launch is marked closed", async () => {
  const w = world();
  w.launched("agent:throw", 40238, 100000000000035);
  w.procs.push({ pid: 40448, age: 60, file: "/Users/me/.rag/places/game-20261103-010601.rbxl" });
  const closed = await w.close({ target_studio_id: "agent:throw" });
  assert.equal(closed.ok, true);
  assert.equal(closed.closed, true);
  assert.equal(closed.pid, 40238);
  assert.equal(closed.opened_by_gateway, true);
  assert.equal(closed.unsaved_work, "none");
  assert.match(closed.unsaved_note, /nothing was lost/);
  assert.deepEqual(w.stopped, [{ pid: 40238 }], "only that window's process, and no file is deleted");
  assert.deepEqual(w.marked, ["agent:throw"]);
});

// Every window collects undo steps nobody made: Studio's load-time changes
// and the gateway's housekeeping. Only a step newer than the baseline counts.
test("undo history the window already had when it opened is not an edit", async () => {
  const w = world();
  w.launched("agent:fresh", 500, 42, "Assistant 1");
  w.edits["agent:fresh"] = { report: { undoKnown: true, edited: true, lastChange: "Assistant 1", editors: 0 } };
  const closed = await w.close({ target_studio_id: "agent:fresh" });
  assert.equal(closed.closed, true);
  assert.equal(closed.unsaved_work, "none");

  w.launched("agent:since", 501, 43, "Assistant 1");
  w.edits["agent:since"] = { report: { undoKnown: true, edited: true, lastChange: "Assistant 4", editors: 0 } };
  const refused = await w.close({ target_studio_id: "agent:since" });
  assert.equal(refused.unsaved_work, "edited");
  assert.match(refused.error, /since it opened \(last change: 'Assistant 4'\)/);

  // No baseline (it could not be read when the window opened): ask first.
  w.launched("agent:nobase", 502, 44, null);
  w.edits["agent:nobase"] = { report: { undoKnown: true, edited: true, lastChange: "Assistant 1", editors: 0 } };
  assert.equal((await w.close({ target_studio_id: "agent:nobase" })).unsaved_work, "unknown");
  assert.deepEqual(w.stopped, [{ pid: 500 }]);
});

test("windows the gateway did not open need user_studio", async () => {
  const w = world();
  // The user's own Studio, and one open_place only found already open.
  w.procs.push({ pid: 7, age: 99_999, placeId: 42, title: "Throw Game - Roblox Studio" });
  w.identities["win:mine"] = { target_studio_id: "win:mine", placeId: 42, file: null, names: ["Throw Game"] };
  w.identities["agent:mine"] = { target_studio_id: "agent:mine", placeId: 42, file: null, names: ["Throw Game"] };
  w.launches["agent:adopted"] = { machine: "agent", place: { place_id: 42 }, pid: 7, testCopy: false, launched: false, launchedAt: Date.now() };
  for (const id of ["win:mine", "agent:adopted"]) {
    const refused = await w.close({ target_studio_id: id, discard_unsaved: true });
    assert.equal(refused.ok, false);
    assert.equal(refused.reason, "not_opened_by_gateway");
    assert.match(refused.error, /user_studio: true only if the user asked/);
  }
  assert.deepEqual(w.calls, [], "refused before the Studio or its machine is asked anything");

  // Asked to, but it has undo history and the gateway has no baseline for
  // the user's own window: still asks before throwing anything away.
  w.edits["agent:mine"] = { report: { undoKnown: true, edited: true, lastChange: "Move", editors: 0 } };
  const unsure = await w.close({ target_studio_id: "agent:mine", user_studio: true });
  assert.equal(unsure.reason, "unsaved_changes");
  assert.equal(unsure.unsaved_work, "unknown");
  assert.match(unsure.error, /no record of its undo history from when it opened/);
  // Clean, or a Team Create session: the one process showing that place.
  w.edits["agent:mine"] = TEAM_CREATE;
  const closed = await w.close({ target_studio_id: "agent:mine", user_studio: true });
  assert.equal(closed.unsaved_work, "team_create");
  assert.equal(closed.closed, true);
  assert.equal(closed.pid, 7);
  assert.equal(closed.opened_by_gateway, false);
  assert.deepEqual(w.stopped, [{ pid: 7 }]);
});

test("a window whose process cannot be told apart is not closed", async () => {
  const w = world();
  w.identities["agent:mine"] = { target_studio_id: "agent:mine", placeId: 42, file: null, names: [] };
  w.procs.push({ pid: 7, age: 9, placeId: 42 }, { pid: 8, age: 9, placeId: 42 });
  const twice = await w.close({ target_studio_id: "agent:mine", user_studio: true });
  assert.equal(twice.ok, false);
  assert.match(twice.error, /2 Studio processes .*pids 7, 8/);
  w.procs = [];
  const none = await w.close({ target_studio_id: "agent:mine", user_studio: true });
  assert.equal(none.ok, false);
  assert.match(none.error, /no Studio process .*place 42/);
  assert.deepEqual(w.stopped, []);
});

test("a running playtest is never closed, whatever the flags", async () => {
  const w = world();
  w.launched("agent:play", 500, 42);
  w.states["agent:play"] = { mode: "Play", available: ["Server", "Client"] };
  const playing = await w.close({ target_studio_id: "agent:play", user_studio: true, discard_unsaved: true });
  assert.equal(playing.reason, "playtest_running");
  assert.match(playing.error, /Play mode/);

  w.launched("agent:turn", 501, 43);
  w.holders["agent:turn"] = { state: "granted", label: "door test" };
  const turn = await w.close({ target_studio_id: "agent:turn", discard_unsaved: true });
  assert.equal(turn.reason, "playtest_running");
  assert.match(turn.error, /door test/);
  assert.deepEqual(w.stopped, []);
  assert.deepEqual(w.marked, []);
});

test("edits outside Team Create are refused unless discard_unsaved, and the answer says they were thrown away", async () => {
  const w = world();
  w.launched("agent:edited", 500, 42);
  w.edits["agent:edited"] = EDITED;
  const refused = await w.close({ target_studio_id: "agent:edited" });
  assert.equal(refused.reason, "unsaved_changes");
  assert.equal(refused.unsaved_work, "edited");
  assert.equal(refused.last_change, "Assistant 2");
  assert.match(refused.error, /not a Team Create session.*discard_unsaved: true only if the user said/);
  assert.deepEqual(w.stopped, []);

  const discarded = await w.close({ target_studio_id: "agent:edited", discard_unsaved: true });
  assert.equal(discarded.closed, true);
  assert.equal(discarded.unsaved_work, "discarded");
  assert.match(discarded.unsaved_note, /thrown away.*Why it was risky: edits were made/);
  assert.deepEqual(w.stopped, [{ pid: 500 }]);
});

test("edits in a Team Create session close without a flag: Roblox already has them", async () => {
  const w = world();
  w.launched("agent:tc", 500, 42);
  w.edits["agent:tc"] = TEAM_CREATE;
  const closed = await w.close({ target_studio_id: "agent:tc" });
  assert.equal(closed.closed, true);
  assert.equal(closed.unsaved_work, "team_create");
  assert.match(closed.unsaved_note, /Team Create session.*lost none of them/);
});

test("a Studio that cannot be asked counts as possibly unsaved", async () => {
  const w = world();
  w.launched("agent:stuck", 500, 42);
  w.states["agent:stuck"] = null;
  const refused = await w.close({ target_studio_id: "agent:stuck" });
  assert.equal(refused.reason, "unsaved_changes");
  assert.equal(refused.unsaved_work, "unknown");
  assert.match(refused.error, /could not ask the Studio/);
  assert.ok(!w.calls.includes("edits agent:stuck"), "no edit check against a Studio whose mode could not be read");
  assert.equal((await w.close({ target_studio_id: "agent:stuck", discard_unsaved: true })).unsaved_work, "discarded");
});

test("a window already gone, or a recorded pid the OS reused, closes nothing and is marked closed", async () => {
  const w = world();
  w.launched("agent:gone", 500, 42);
  w.procs = [];
  const gone = await w.close({ target_studio_id: "agent:gone" });
  assert.equal(gone.ok, true);
  assert.equal(gone.closed, false);
  assert.match(gone.message, /already closed/);

  // pid 600 now belongs to a process younger than the launch.
  w.launches["agent:reused"] = { machine: "agent", place: { place_id: 43 }, pid: 600, testCopy: false, launched: true, launchedAt: Date.now() - HOUR };
  w.procs.push({ pid: 600, age: 5, placeId: null, file: null });
  assert.equal((await w.close({ target_studio_id: "agent:reused" })).closed, false);
  assert.deepEqual(w.stopped, []);
  assert.deepEqual(w.marked, ["agent:gone", "agent:reused"]);
});

test("a launched window whose recorded pid is gone is found by its place only while it still answers", async () => {
  const w = world();
  // Studio handed over to another process: the window answers, one process shows its place.
  w.launched("agent:moved", 500, 42);
  w.procs = [{ pid: 501, age: 3600, placeId: 42 }];
  w.identities["agent:moved"] = { target_studio_id: "agent:moved", placeId: 42, file: null, names: [] };
  const moved = await w.close({ target_studio_id: "agent:moved" });
  assert.equal(moved.closed, true);
  assert.equal(moved.pid, 501);

  // The window is gone (it no longer answers) and the user has the same place open:
  // never close theirs instead, even with every flag.
  w.launched("agent:dead", 600, 43);
  w.procs = [{ pid: 601, age: 99_999, placeId: 43 }];
  w.states["agent:dead"] = null;
  w.identities["agent:dead"] = { target_studio_id: "agent:dead", placeId: 43, file: null, names: [] };
  const dead = await w.close({ target_studio_id: "agent:dead", user_studio: true, discard_unsaved: true });
  assert.equal(dead.ok, true);
  assert.equal(dead.closed, false);
  assert.deepEqual(w.stopped, [{ pid: 501 }]);
});

test("bad targets and unreachable machines are errors, not closes", async () => {
  const w = world();
  assert.equal((await w.close({ target_studio_id: "nope" })).reason, "bad_target");
  w.launches["igloo:x"] = { machine: "igloo", place: { place_id: 1 }, pid: 1, launched: true, launchedAt: Date.now() };
  const down = await w.close({ target_studio_id: "igloo:x" });
  assert.equal(down.ok, false);
  assert.match(down.error, /not enabled/);
});

test("unsaved work is judged from undo history against the baseline, and Team Create", () => {
  assert.equal(assessUnsaved(CLEAN).unsaved, "none");
  assert.equal(assessUnsaved(CLEAN, "Assistant 1").unsaved, "none");
  assert.equal(assessUnsaved(EDITED, "").unsaved, "edited");
  assert.equal(assessUnsaved(EDITED, "Assistant 1").unsaved, "edited");
  assert.equal(assessUnsaved(EDITED, "Assistant 2").unsaved, "none");
  assert.equal(assessUnsaved(EDITED).unsaved, "unknown", "history and no baseline: cannot tell");
  assert.equal(assessUnsaved(TEAM_CREATE).unsaved, "team_create");
  assert.equal(assessUnsaved(TEAM_CREATE, "").unsaved, "team_create");
  assert.equal(undoStep(CLEAN), "");
  assert.equal(undoStep(EDITED), "Assistant 2");
  assert.equal(undoStep({ error: "x" }), null);
  assert.equal(assessUnsaved({ report: { undoKnown: false, edited: false, editors: 0 } }).unsaved, "unknown");
  assert.equal(assessUnsaved({ error: "timed out" }).unsaved, "unknown");
  assert.equal(assessUnsaved(null).unsaved, "unknown");
  // The Luau the gateway runs reads exactly these.
  for (const field of ["GetCanUndo", "undoKnown", "edited", "lastChange", "editors", "Players"]) assert.ok(LUAU_EDIT_STATE.includes(field), field);
});
