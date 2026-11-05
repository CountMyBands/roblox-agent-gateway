import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { FFMPEG_BUILDS, FFMPEG_VERSION, findFfmpeg, platformKey } from "../lib/ffmpeg.js";
import { createPlaceHost, macInstallScript, macStartRecording, psEnsureFfmpeg, psWindowRecorderScript } from "../lib/place-hosts.js";
import { captureProblem, createVideoRecorder } from "../lib/video-recorder.js";
import { finishWindowVideo, markerSpan, parsePpmFrames, viewportBox } from "../lib/window-capture.js";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A PPM frame: grey, with a magenta rectangle (and a dark "button" drawn over
// its top-left corner, as Studio's top bar is).
function frame(width, height, box) {
  const data = Buffer.alloc(width * height * 3, 60);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const inBox = box && x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height;
      const onButton = box && x >= box.x + 4 && x < box.x + 20 && y >= box.y + 4 && y < box.y + 14;
      if (inBox && !onButton) { const p = (y * width + x) * 3; data[p] = 245; data[p + 1] = 12; data[p + 2] = 250; }
    }
  }
  return Buffer.concat([Buffer.from(`P6\n${width} ${height}\n255\n`, "ascii"), data]);
}

test("the viewport is the magenta rectangle, buttons drawn over it or not", () => {
  const frames = parsePpmFrames(Buffer.concat([frame(320, 200, null), frame(320, 200, { x: 81, y: 30, width: 201, height: 150 })]));
  assert.equal(frames.length, 2);
  assert.equal(viewportBox(frames[0]), null, "no marker, no box");
  assert.deepEqual(viewportBox(frames[1]), { x: 81, y: 30, width: 200, height: 150 }, "even sizes for H.264");
});

test("the marker's frames are the first run close to the most magenta frame", () => {
  assert.deepEqual(markerSpan([0, 0, 0.45, 0.46, 0.44, 0, 0.47]), [2, 4]);
  assert.deepEqual(markerSpan([0, 0.5, 0.5]), [1, 2]);
  assert.deepEqual(markerSpan([0.05, 0.05, 0.47, 0.47, 0.05, 0.06]), [2, 3], "magenta in the game itself is not the marker");
  assert.equal(markerSpan([0.05, 0.06, 0.05]), null, "no marker at all");
});

test("capture scripts only take the gateway's own ids and integers", () => {
  assert.throws(() => psWindowRecorderScript({ id: "rec_'+(evil)+'", pid: 1, maxSeconds: 5, fps: 30 }), /not a recording id/);
  const win = psWindowRecorderScript({ id: "rec_0123456789ab", pid: 4242, maxSeconds: 20, fps: 30 });
  assert.match(win, /gfxcapture=hwnd='\+\$h\+':max_framerate=30/);
  assert.match(win, /Get-Process -Id 4242/);
  assert.match(win, /StandardInput\.Write\('q'\)/, "ffmpeg is stopped cleanly");
});

// macOS attributes a process ssh started to sshd, so a Mac's recorder is
// started by the Roblox Agent Gateway app there, never over ssh.
test("a Mac recording starts in the app on the Mac, over its device connection", async () => {
  const calls = [];
  const device = { async call(method, params, options) { calls.push([method, params, options]); return { state: "recording", width: 3024, height: 1896 }; } };
  const started = await macStartRecording(device, { id: "rec_0123456789ab", pid: 42, maxSeconds: 45, fps: 30 });
  assert.equal(started.state, "recording");
  assert.deepEqual(calls, [["screen.record", { id: "rec_0123456789ab", pid: 42, maxSeconds: 45, fps: 30 }, { timeoutMs: 30_000 }]]);

  await assert.rejects(macStartRecording(device, { id: "rec_x; rm -rf ~", pid: 1, maxSeconds: 5, fps: 30 }), /not a recording id/);
  assert.equal((await macStartRecording(device, { id: "rec_0123456789ab", pid: "42; echo hi", maxSeconds: 5, fps: 30 })).code, "usage");
  assert.equal(calls.length, 1, "nothing but the gateway's own ids and integers reaches the app");

  const offline = await macStartRecording({ async call() { throw new Error("device 'agent' has no client connected."); } }, { id: "rec_0123456789ab", pid: 42, maxSeconds: 5, fps: 30 });
  assert.deepEqual([offline.state, offline.code], ["error", "app_not_connected"]);
  assert.match(offline.error, /no client connected/);
  assert.equal((await macStartRecording(null, { id: "rec_0123456789ab", pid: 42, maxSeconds: 5, fps: 30 })).code, "app_not_connected");

  // The Mac host uses it, and never runs a capture tool over ssh.
  const host = createPlaceHost({ name: "agent", os: "mac", command: "ssh", args: ["user@mac", "/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP"] }, { remote: true, device });
  assert.equal((await host.startWindowRecording({ id: "rec_0123456789ab", pid: 7, maxSeconds: 9, fps: 30 })).state, "recording");
  assert.equal(calls.at(-1)[0], "screen.record");
});

test("the machines fetch the pinned ffmpeg and check its SHA-256", () => {
  const win = psEnsureFfmpeg();
  assert.match(win, new RegExp(FFMPEG_BUILDS["win32-x64"].archives[0].sha256));
  // A decoded value passed as a cmdlet argument must be in parentheses, or
  // PowerShell reads it as text plus a stray byte array.
  assert.match(win, /-Uri \(\[Text\.Encoding\]::UTF8\.GetString\(/);
  assert.match(win, new RegExp(`'${FFMPEG_VERSION.replace(/\./g, "\\.")}'`));
  const mac = macInstallScript();
  for (const name of ["install-mac.sh", "ffmpeg.txt"]) assert.match(mac, new RegExp(`cat > "\\$S/${name.replace(/\./g, "\\.")}"`));
  assert.doesNotMatch(mac, /swiftc|clang|launchctl/, "nothing that captures is built or started over ssh");
  assert.match(mac, /RAG Screen Recorder\.app/, "the old capture host is retired");
  for (const archive of [...FFMPEG_BUILDS["darwin-arm64"].archives, ...FFMPEG_BUILDS["darwin-x64"].archives]) assert.ok(mac.includes(`${archive.url} ${archive.sha256}`), archive.url);
  for (const build of Object.values(FFMPEG_BUILDS)) for (const archive of build.archives) assert.match(archive.sha256, /^[0-9a-f]{64}$/);
});

test("a permission problem tells the user exactly what to switch on", () => {
  const text = captureProblem({ state: "error", code: "screen_recording_permission", error: "declined" }, "agent");
  assert.match(text, /System Settings > Privacy & Security > Screen & System Audio Recording > "Roblox Agent Gateway"/);
  assert.doesNotMatch(text, /RAG Screen Recorder/);
  assert.match(text, /do not record on another machine/);
  const offline = captureProblem({ state: "error", code: "app_not_connected", error: "device 'agent' has no client connected." }, "agent");
  assert.match(offline, /inside the Roblox Agent Gateway app/);
  assert.match(offline, /do not record on another machine/);
});

// The recorder's window flow against a fake machine.
function fakeWindowWorld() {
  const world = { mode: "Play", calls: [], luau: [], pid: 4242, startStatus: null, video: Buffer.alloc(4096, 1) };
  world.studio = {
    parseTargetStudioId(raw) {
      const text = String(raw || "");
      const at = text.indexOf(":");
      return at < 1 ? { problem: "no target" } : { fullId: text, machine: text.slice(0, at) };
    },
    async studioState() { return world.mode === "Play" ? { mode: "Play", available: ["Client", "Server"] } : { mode: "Edit", available: ["Edit"] }; },
    async studioProcess() { return world.pid ? { pid: world.pid } : { problem: "no Studio process on 'agent' matches it" }; },
    async runLuauReport(target, template, values, prefix, datamodel) { world.luau.push({ marker: /gateway:video-marker/.test(template), datamodel, seconds: values.SECONDS }); return { report: { shown: "CoreGui" } }; },
  };
  world.host = {
    os: "mac",
    async ensureCaptureTools() { world.calls.push("ensure"); return { ok: true, built: "" }; },
    async startWindowRecording(options) { world.calls.push(["start", options]); return world.startStatus || { state: "recording", width: 3024, height: 1896 }; },
    async windowRecordingStatus() { return { state: "recording" }; },
    async stopWindowRecording(id) { world.calls.push(["stop", id]); return { state: "done", ok: true, durationSeconds: 3 }; },
    async readWindowRecording(id) { world.calls.push(["read", id]); return world.video; },
    async removeWindowRecording(id) { world.calls.push(["remove", id]); },
  };
  return world;
}

function windowRecorder(world, dataRoot) {
  return createVideoRecorder({
    studio: world.studio,
    hostFor: () => ({ host: world.host }),
    dataRoot,
    config: { pollMs: 20, prepareAfterMs: 0 },
    finishVideo: async (input, output) => {
      fs.copyFileSync(input, output);
      return { viewport: { found: true, box: { x: 10, y: 20, width: 1858, height: 1356 } }, width: 1858, height: 1356, fps: 30, durationSeconds: 2.5 };
    },
  });
}
const call = async (recorder, name, args) => ({ ...(await recorder.handleTool(name, args)).structuredContent });

test("a window recording starts the machine's recorder, marks the viewport and hands back the cropped MP4", async () => {
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), "rag-window-rec-"));
  const world = fakeWindowWorld();
  const recorder = windowRecorder(world, dataRoot);
  try {
    const started = await call(recorder, "start_video_recording", { target_studio_id: "agent:abc", max_seconds: 15, label: "demo" });
    assert.equal(started.ok, true, started.error);
    assert.equal(started.method, "window");
    assert.equal(world.calls[0], "ensure");
    assert.deepEqual(world.calls[1], ["start", { id: started.recording_id, pid: 4242, maxSeconds: 45, fps: 30 }]);
    assert.deepEqual(world.luau, [{ marker: true, datamodel: "Client", seconds: "0.8" }]);

    const again = await call(recorder, "start_video_recording", { target_studio_id: "agent:abc" });
    assert.equal(again.ok, false, "one recording per Studio");

    const result = await call(recorder, "stop_video_recording", { recording_id: started.recording_id });
    assert.equal(result.ok, true, result.error);
    assert.deepEqual([result.width, result.height, result.fps, result.duration_seconds], [1858, 1356, 30, 2.5]);
    assert.deepEqual(result.viewport, { x: 10, y: 20, width: 1858, height: 1356 });
    assert.ok(fs.existsSync(result.path));
    assert.deepEqual(world.calls.slice(2).map((c) => c[0]), ["stop", "read", "remove"]);

    // Installed once per gateway run.
    await call(recorder, "start_video_recording", { target_studio_id: "agent:def", max_seconds: 5 });
    assert.equal(world.calls.filter((c) => c === "ensure").length, 1);
  } finally {
    recorder.shutdown();
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test("a window recording that cannot start says why, and play stopping ends one that did", async () => {
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), "rag-window-rec-"));
  const world = fakeWindowWorld();
  const recorder = windowRecorder(world, dataRoot);
  try {
    world.startStatus = { state: "error", code: "screen_recording_permission", error: "declined" };
    const denied = await call(recorder, "start_video_recording", { target_studio_id: "agent:abc" });
    assert.equal(denied.ok, false);
    assert.match(denied.error, /Screen & System Audio Recording/);
    assert.equal(world.calls.at(-1)[0], "remove", "the failed recorder's files are cleaned up");

    world.startStatus = null;
    world.pid = null;
    const nowhere = await call(recorder, "start_video_recording", { target_studio_id: "agent:abc" });
    assert.match(nowhere.error, /Could not find the Studio window/);

    world.pid = 4242;
    const started = await call(recorder, "start_video_recording", { target_studio_id: "agent:abc" });
    world.mode = "Edit";
    for (let i = 0; i < 100 && recorder.summary().active.length; i++) await sleep(20);
    const result = await call(recorder, "stop_video_recording", { recording_id: started.recording_id });
    assert.equal(result.stopped_by, "play_stopped");
    assert.equal(result.ok, true, "the window recording keeps what it has");
  } finally {
    recorder.shutdown();
    await rm(dataRoot, { recursive: true, force: true });
  }
});

// With the bundled ffmpeg (npm run prepare:ffmpeg): a synthetic "Studio
// window" with a marker over its viewport comes out cropped and trimmed.
const ffmpeg = findFfmpeg({ root: ROOT, resourcesPath: null });
test("the bundled ffmpeg crops a window recording to its viewport and cuts the marker", { skip: !ffmpeg.bundled && "no bundled ffmpeg (npm run prepare:ffmpeg)" }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rag-window-crop-"));
  try {
    const input = path.join(dir, "window.mp4");
    const graph = "color=c=0x303030:s=640x400:d=4[bg];testsrc=s=400x300:d=4[t];[bg][t]overlay=100:60[v];"
      + "color=c=0xff00ff:s=400x300:d=4[m];[v][m]overlay=100:60:enable='between(t,0.5,1.3)'[out]";
    const made = spawnSync(ffmpeg.path, ["-hide_banner", "-loglevel", "error", "-y", "-filter_complex", graph, "-map", "[out]", "-r", "30", "-c:v", "libx264", "-pix_fmt", "yuv420p", input]);
    assert.equal(made.status, 0, String(made.stderr));
    const output = path.join(dir, "final.mp4");
    const info = await finishWindowVideo(ffmpeg.path, input, output);
    assert.equal(info.viewport.found, true);
    assert.deepEqual(info.viewport.box, { x: 100, y: 60, width: 400, height: 300 });
    assert.deepEqual([info.width, info.height, info.fps], [400, 300, 30]);
    assert.ok(info.durationSeconds > 2.3 && info.durationSeconds < 2.8, `marker trimmed: ${info.durationSeconds}s`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the hub prefers its bundled ffmpeg", () => {
  const fake = fs.mkdtempSync(path.join(os.tmpdir(), "rag-ffmpeg-find-"));
  try {
    const exe = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
    assert.deepEqual(findFfmpeg({ root: fake, resourcesPath: null, configured: "C:/tools/ffmpeg.exe" }), { path: "C:/tools/ffmpeg.exe", bundled: false });
    assert.deepEqual(findFfmpeg({ root: fake, resourcesPath: null }), { path: "ffmpeg", bundled: false });
    fs.mkdirSync(path.join(fake, "bin", "ffmpeg", platformKey()), { recursive: true });
    fs.writeFileSync(path.join(fake, "bin", "ffmpeg", platformKey(), exe), "");
    assert.equal(findFfmpeg({ root: fake, resourcesPath: null, configured: "C:/tools/ffmpeg.exe" }).bundled, true);
  } finally {
    fs.rmSync(fake, { recursive: true, force: true });
  }
});
