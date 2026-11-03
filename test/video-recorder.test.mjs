import assert from "node:assert/strict";
import fs from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { parseMacCaptures, parseWindowsCaptures } from "../lib/place-hosts.js";
import { createVideoRecorder } from "../lib/video-recorder.js";

const MP4 = (tag) => Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from("ftypisom"), Buffer.from(tag)]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(check, what, ms = 3000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) { if (check()) return; await sleep(10); }
  throw new Error(`timed out waiting for ${what}`);
}
const parseList = (text) => (text.match(/-?\d+/g) || []).map(Number);

// One Studio in a playtest, as the recorder's Luau sees it, plus the files
// CaptureService and screen_capture leave in its machine's capture folder.
function fakeWorld() {
  const world = {
    mode: "Play",
    recording: null, // { segments: [{ result, startedAt, endedAt, length }], active, finished, released: Set }
    files: [], // { name, size, mtimeMs, bytes }
    luauCalls: [],
    nextFile: 100,
    clock: 1_000_000,
  };
  world.addFile = (bytes, mtimeMs) => {
    const name = `wob-${world.nextFile++}`;
    world.files.unshift({ name, size: bytes.length, mtimeMs, bytes });
    return name;
  };
  // A capture finishes: Studio writes its file, then runs the callback.
  world.finishCapture = (length, result = "TimeLimitReached") => {
    const startedAt = world.clock;
    world.clock += Math.round(length * 1000);
    world.addFile(MP4(`segment-${world.recording.segments.length + 1}`), world.clock - 4);
    world.recording.segments.push({ result, startedAt, endedAt: world.clock, length });
  };
  world.studio = {
    parseTargetStudioId(raw) {
      const text = String(raw || "");
      const at = text.indexOf(":");
      if (at < 1) return { problem: "no target" };
      return { fullId: text, machine: text.slice(0, at), studioId: text.slice(at + 1) };
    },
    async studioState() { return world.mode === "Play" ? { mode: "Play", available: ["Client", "Server"] } : { mode: "Edit", available: ["Edit"] }; },
    async runLuauReport(target, template, values, prefix, datamodel, options) {
      world.luauCalls.push({ template: /gateway:(video-\w+)/.exec(template)[1], values, datamodel, quiet: options?.quiet });
      if (world.mode !== "Play") return { error: "datamodel is not available" };
      if (template.includes("gateway:video-start")) {
        world.recording = { segments: [], active: true, finished: false, released: new Set(), seconds: Number(values.SECONDS) };
        return { report: { active: true, finished: false, count: 0, segments: [] } };
      }
      const rec = world.recording;
      for (const index of parseList(values.RELEASE)) rec.released.add(index);
      if (values.STOP === "true" && !rec.finished) {
        if (rec.active) world.finishCapture(3.5, "Success");
        rec.active = false;
        rec.finished = true;
      }
      const since = Number(values.SINCE);
      const report = { active: rec.active, finished: rec.finished, count: rec.segments.length, segments: rec.segments.map((s, i) => ({ index: i + 1, ...s })).filter((s) => s.index > since) };
      if (values.FORGET === "true") rec.forgotten = true;
      return { report };
    },
  };
  world.host = {
    async listCaptures() { return world.files.map(({ name, size, mtimeMs }) => ({ name, size, mtimeMs })); },
    async readCapture(name) { return world.files.find((f) => f.name === name).bytes; },
  };
  return world;
}

function recorderFor(world, dataRoot, config = {}) {
  const joins = [];
  const recorder = createVideoRecorder({
    studio: world.studio,
    hostFor: () => ({ host: world.host }),
    dataRoot,
    config: { method: "capture_service", pollMs: 20, ...config },
    concat: async (inputs, output) => {
      joins.push(inputs.map((file) => path.basename(file)));
      fs.writeFileSync(output, Buffer.concat(inputs.map((file) => fs.readFileSync(file))));
    },
  });
  return { recorder, joins };
}

const call = async (recorder, name, args) => {
  const result = await recorder.handleTool(name, args);
  return { ...result.structuredContent, isError: result.isError };
};

test("a recording collects each finished capture as it lands and joins them into one MP4 on stop", async () => {
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), "studio-gateway-rec-"));
  const world = fakeWorld();
  const { recorder, joins } = recorderFor(world, dataRoot);
  try {
    const started = await call(recorder, "start_video_recording", { target_studio_id: "win:abc", max_seconds: 90, label: "jump test" });
    assert.equal(started.ok, true);
    assert.match(started.recording_id, /^rec_[a-f0-9]{12}$/);
    assert.equal(started.max_seconds, 90);
    assert.equal(world.recording.seconds, 90);
    assert.equal(world.luauCalls[0].datamodel, "Client");

    // A screenshot lands in the same folder at almost the same moment: never taken.
    world.addFile(PNG, world.clock + 30_020);
    world.finishCapture(30.02);
    await waitFor(() => world.recording.released.has(1), "capture 1 to be copied and released");
    assert.ok(world.luauCalls.slice(1).every((c) => c.quiet === true), "background polls stay out of the activity log");

    world.finishCapture(30.01);
    await waitFor(() => world.recording.released.has(2), "capture 2 to be copied and released");

    const again = await call(recorder, "start_video_recording", { target_studio_id: "win:abc" });
    assert.equal(again.isError, true);
    assert.match(again.error, /already being recorded/);

    const stopped = await call(recorder, "stop_video_recording", { recording_id: started.recording_id });
    assert.equal(stopped.ok, true, JSON.stringify(stopped));
    assert.equal(stopped.stopped_by, "agent");
    assert.equal(stopped.segments, 3);
    assert.equal(stopped.duration_seconds, 63.53);
    assert.equal(stopped.label, "jump test");
    assert.equal(stopped.warnings, undefined);
    assert.deepEqual(joins, [["segment-001.mp4", "segment-002.mp4", "segment-003.mp4"]]);
    assert.equal(stopped.path, path.join(dataRoot, "recordings", `${started.recording_id}.mp4`));
    assert.deepEqual(fs.readFileSync(stopped.path), Buffer.concat([MP4("segment-1"), MP4("segment-2"), MP4("segment-3")]));
    assert.equal(stopped.bytes, fs.statSync(stopped.path).size);
    assert.equal(fs.existsSync(path.join(dataRoot, "recordings", started.recording_id)), false, "segment folder removed");
    assert.ok(world.recording.forgotten, "Studio lets go of the recording");
    assert.deepEqual([...world.recording.released].sort(), [1, 2, 3]);

    // Asking twice, or by Studio, gets the same answer; so does a restarted gateway.
    assert.deepEqual(await call(recorder, "stop_video_recording", { target_studio_id: "win:abc" }), stopped);
    recorder.shutdown();
    const { recorder: restarted } = recorderFor(world, dataRoot);
    try {
      const { isError, ...fromDisk } = await call(restarted, "stop_video_recording", { recording_id: started.recording_id });
      assert.equal(isError, false);
      assert.deepEqual({ ...fromDisk, isError }, stopped);
    } finally { restarted.shutdown(); }
  } finally {
    recorder.shutdown();
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test("recording refuses a Studio that is not playtesting and needs a known recording to stop", async () => {
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), "studio-gateway-rec-"));
  const world = fakeWorld();
  world.mode = "Edit";
  const { recorder } = recorderFor(world, dataRoot);
  try {
    const refused = await call(recorder, "start_video_recording", { target_studio_id: "win:abc" });
    assert.equal(refused.isError, true);
    assert.match(refused.error, /Play mode|in Edit mode/);
    assert.match(refused.error, /wait_for_playtest/);
    assert.equal(world.luauCalls.length, 0);
    const unknown = await call(recorder, "stop_video_recording", { recording_id: "rec_000000000000" });
    assert.equal(unknown.isError, true);
    assert.match(unknown.error, /No recording/);
  } finally {
    recorder.shutdown();
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test("stopping play finishes the recording first, and play stopped underneath one keeps what was copied", async () => {
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), "studio-gateway-rec-"));
  const world = fakeWorld();
  const { recorder } = recorderFor(world, dataRoot);
  try {
    // start_stop_play { is_start: false } goes through beforePlayStop.
    const first = await call(recorder, "start_video_recording", { target_studio_id: "win:abc" });
    await recorder.beforePlayStop("win:abc");
    const kept = await call(recorder, "stop_video_recording", { recording_id: first.recording_id });
    assert.equal(kept.ok, true);
    assert.equal(kept.stopped_by, "play_stopping");
    assert.equal(kept.segments, 1);
    assert.equal(kept.duration_seconds, 3.5);

    // The user clicks Stop: the capture in progress is gone with the playtest.
    const second = await call(recorder, "start_video_recording", { target_studio_id: "win:abc" });
    world.finishCapture(30);
    await waitFor(() => world.recording.released.has(1), "capture 1 to be copied");
    world.mode = "Edit";
    await waitFor(() => !recorder.summary().active.length, "the recording to end on its own");
    const partial = await call(recorder, "stop_video_recording", { recording_id: second.recording_id });
    assert.equal(partial.ok, true);
    assert.equal(partial.stopped_by, "play_stopped");
    assert.equal(partial.segments, 1);
    assert.match(partial.warnings.join(" "), /Play stopped before the recording was stopped/);
  } finally {
    recorder.shutdown();
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test("a recording stops by itself at max_seconds", async () => {
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), "studio-gateway-rec-"));
  const world = fakeWorld();
  const { recorder } = recorderFor(world, dataRoot);
  try {
    const started = await call(recorder, "start_video_recording", { target_studio_id: "win:abc", max_seconds: 0.2 });
    assert.equal(started.max_seconds, 1, "at least a second");
    await waitFor(() => !recorder.summary().active.length, "the limit", 3000);
    const result = await call(recorder, "stop_video_recording", { recording_id: started.recording_id });
    assert.equal(result.stopped_by, "max_seconds");
    assert.equal(result.ok, true);
  } finally {
    recorder.shutdown();
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test("capture folder listings parse on both OSes and ignore names that are not Studio's", () => {
  assert.deepEqual(parseWindowsCaptures(`noise\r\nGATEWAY_JSON:${JSON.stringify([{ name: "wob-1", size: 10, mtimeMs: 1791579870748 }, { name: "..\\evil", size: 1, mtimeMs: 1 }])}\r\n`), [{ name: "wob-1", size: 10, mtimeMs: 1791579870748 }]);
  assert.deepEqual(parseWindowsCaptures(`GATEWAY_JSON:${JSON.stringify({ name: "wob-2", size: 5, mtimeMs: 7 })}`), [{ name: "wob-2", size: 5, mtimeMs: 7 }]);
  assert.deepEqual(parseWindowsCaptures("GATEWAY_JSON:[]"), []);
  assert.deepEqual(parseMacCaptures("wob-88520001387 488168 1791577990.572226415\nwob-x 12 99\ngarbage line here\n"), [
    { name: "wob-88520001387", size: 488168, mtimeMs: 1791577990572 },
    { name: "wob-x", size: 12, mtimeMs: 99000 },
  ]);
});
