// Video recordings of a playtest. Two methods ("recording.method" in
// config.json):
//
// "window" (the default): the Studio window is recorded on its own machine,
// in the user's session (lib/place-hosts.js startWindowRecording), copied to
// the hub and cropped there to the 3D viewport with the bundled ffmpeg
// (lib/window-capture.js): the game view with its UI, no Studio panels. A
// magenta overlay shown for under a second at the start marks where the
// viewport is, and is trimmed off.
//
// "capture_service": Roblox's own CaptureService, below. Studio 0.745
// (seen 2026-10-29 to 11-02 on Windows and macOS) broke it:
// StartVideoCaptureAsync answers Success and writes the file, but never calls
// back, then deletes the file, so every recording came back "No video was
// captured." Kept for when Roblox fixes it.
//
// CaptureService records inside the Studio's Client datamodel: real 30 fps
// H.264 MP4, the 3D world only (no UI - StartVideoCaptureAsync ignores
// UICaptureMode). Measured on Studio 0.742 (2026-10-09):
//
//   - One capture stops itself at 30 s (TimeLimitReached). A longer recording
//     is a chain of captures, each started from the previous one's callback,
//     and the gaps between them are a millisecond or two.
//   - Luau cannot read VideoCapture.FilePath (it needs RobloxScript), but each
//     capture is a complete MP4 in Studio's tmp-capture-storage folder on that
//     machine, last written the moment the capture ends. A file is matched to
//     its capture by that time, as told by the same machine's clock.
//   - Studio deletes the file once nothing holds the VideoCapture, and always
//     when play stops. So the Luau side holds every capture until the gateway
//     has copied it, the gateway copies each one as soon as it is done, and
//     start_stop_play { is_start: false } finishes a recording before play
//     stops.
//
// The Luau state lives in `shared` in the Client datamodel, which outlives
// any one execute_luau call. If the gateway goes away mid-recording, Studio
// stops by itself shortly after the recording's limit.

import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fillLuau, luauString } from "./luau.js";
import { MARKER_LUAU, MARKER_SECONDS, finishWindowVideo } from "./window-capture.js";

export const DEFAULT_RECORDING_CONFIG = {
  // "window" (record the Studio window, crop to the viewport) or
  // "capture_service" (Roblox's CaptureService; broken since Studio 0.745).
  method: "window",
  // How long a recording runs unless stopped sooner, and the most an agent may ask for.
  defaultSeconds: 120,
  maxSeconds: 600,
  // How often a running recording collects its finished captures (or, for a
  // window recording, checks that play is still running).
  pollMs: 5_000,
  // Finished recordings older than this are deleted; 0 keeps them forever.
  keepDays: 7,
  // Window recordings: frame rate, widest output, and x264 quality.
  fps: 30,
  maxWidth: 1920,
  crf: 20,
  // Install the capture tools on every machine this long after start, so the
  // first recording there does not wait for a download. 0 turns it off.
  prepareAfterMs: 60_000,
  ffmpeg: "ffmpeg",
};

// What the user has to do when a machine cannot record its screen yet.
export function captureProblem(status, machine) {
  if (status?.code === "screen_recording_permission") {
    return `macOS has not allowed screen recording for the Roblox Agent Gateway app on '${machine}' yet. The user (not an agent) must switch on System Settings > Privacy & Security > Screen & System Audio Recording > "Roblox Agent Gateway" on that Mac; the app's Permissions window (now open there, or in its menu-bar menu) has a button that goes straight to it. Tell the user; do not record on another machine instead.`;
  }
  if (status?.code === "app_not_connected") {
    return `Recordings on '${machine}' run inside the Roblox Agent Gateway app there, and the hub cannot ask it (${status.error}). The user must open (or update) Roblox Agent Gateway on that Mac. Tell the user; do not record on another machine instead.`;
  }
  if (status?.code === "minimized" || status?.code === "no_window" || status?.code === "no_frames") {
    return `The Studio window on '${machine}' cannot be recorded: ${status.error}. It must be open and not minimized (it may be covered by other windows).`;
  }
  return `The window recorder on '${machine}' failed${status?.code ? ` (${status.code})` : ""}: ${status?.error || `it reported ${JSON.stringify(status)}`}`;
}

const ERROR_PREFIX = "RECORDING_ERROR:";
// A capture's file is last written just before its callback runs.
const FILE_MATCH_MS = 5_000;
// Polls that find a finished capture's file missing before it is given up.
const FILE_ATTEMPTS = 3;
// Consecutive failed polls (Studio busy, not answering) before a recording is ended.
const POLL_FAILURES = 6;
const MP4_SIGNATURE = Buffer.from("ftyp", "ascii");
const RECORDING_ID = /^rec_[a-f0-9]{12}$/;
const SWEEP_MS = 60 * 60 * 1000;

const LUAU_HEADER = String.raw`
local CaptureService = game:GetService("CaptureService")
local HttpService = game:GetService("HttpService")
local all = shared.__StudioGatewayRecordings
if not all then all = {}; shared.__StudioGatewayRecordings = all end
local function report(rec, since)
	local segments = {}
	for index, segment in ipairs(rec.segments) do
		if index > since then
			table.insert(segments, { index = index, result = segment.result, startedAt = segment.startedAt, endedAt = segment.endedAt, length = segment.length })
		end
	end
	return HttpService:JSONEncode({ active = rec.active, finished = rec.finished, error = rec.error, count = #rec.segments, segments = segments })
end
`;

const LUAU_START = String.raw`--[[gateway:video-start]]` + LUAU_HEADER + String.raw`
local ID = __ID__
local LIMIT = __SECONDS__
for otherId, other in pairs(all) do
	if not other.finished then
		return "${ERROR_PREFIX} this Studio is already recording (" .. otherId .. "). Stop that recording first."
	end
end
local rec = { segments = {}, active = false, stopping = false, finished = false, error = nil }
local deadline = os.clock() + LIMIT
local function begin()
	if rec.stopping or os.clock() >= deadline then rec.finished = true; return end
	local startedAt = DateTime.now().UnixTimestampMillis
	local ok, started = pcall(function()
		return CaptureService:StartVideoCaptureAsync(function(result, capture)
			rec.active = false
			table.insert(rec.segments, {
				result = result.Name, startedAt = startedAt, endedAt = DateTime.now().UnixTimestampMillis,
				length = capture and capture.TimeLength or 0, capture = capture,
			})
			if result == Enum.VideoCaptureResult.TimeLimitReached and not rec.stopping and os.clock() < deadline then
				task.defer(begin)
			else
				rec.finished = true
			end
		end, {})
	end)
	if not ok then
		rec.finished = true; rec.error = "StartVideoCaptureAsync failed: " .. tostring(started)
	elseif started ~= Enum.VideoCaptureStartedResult.Success then
		rec.finished = true; rec.error = "StartVideoCaptureAsync answered " .. started.Name
	else
		rec.active = true
	end
end
begin()
if rec.error and #rec.segments == 0 then
	return "${ERROR_PREFIX} " .. rec.error
end
all[ID] = rec
-- Backstop: stop on our own if the gateway never comes back for it.
task.delay(LIMIT + 15, function()
	if not rec.finished then rec.stopping = true; pcall(function() CaptureService:StopVideoCapture() end) end
end)
return report(rec, 0)
`;

// Report captures after SINCE; drop the captures in RELEASE (copied, so
// Studio may delete their files). STOP ends the recording first; FORGET drops
// it entirely.
const LUAU_STATUS = String.raw`--[[gateway:video-status]]` + LUAU_HEADER + String.raw`
local ID = __ID__
local SINCE = __SINCE__
local RELEASE = __RELEASE__
local STOP = __STOP__
local FORGET = __FORGET__
local rec = all[ID]
if not rec then return "${ERROR_PREFIX} recording " .. ID .. " is not known in this Studio (play was restarted?)." end
for _, index in ipairs(RELEASE) do
	if rec.segments[index] then rec.segments[index].capture = nil end
end
if STOP and not rec.finished then
	rec.stopping = true
	if rec.active then pcall(function() CaptureService:StopVideoCapture() end) end
	local waited = os.clock()
	while rec.active and os.clock() - waited < 15 do task.wait(0.05) end
	rec.finished = true
end
local out = report(rec, SINCE)
if FORGET then all[ID] = nil end
return out
`;

const luauNumbers = (values) => "{" + values.map((v) => String(Number(v))).join(", ") + "}";
const seconds = (ms) => Math.round(ms / 100) / 10;

function runFile(command, args) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { windowsHide: true, timeout: 5 * 60_000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(new Error(String(stderr || "").trim().split(/\r?\n/).slice(-3).join(" ") || error.message));
      else resolve(String(stdout || ""));
    });
  });
}

// Join MP4 segments without re-encoding: every capture of one recording has
// the same codec, size and frame rate.
export function ffmpegConcat(ffmpeg) {
  return async (inputs, output) => {
    const list = `${output}.txt`;
    fs.writeFileSync(list, inputs.map((file) => `file '${file.split(path.sep).join("/").replace(/'/g, "'\\''")}'`).join("\n") + "\n");
    try {
      await runFile(ffmpeg, ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", "-movflags", "+faststart", output]);
    } finally {
      fs.rmSync(list, { force: true });
    }
  };
}

// studio: the gateway - parseTargetStudioId, studioState(fullId) and
// runLuauReport. hostFor(machine) -> { host } | { problem }, the host having
// listCaptures() and readCapture(name) (lib/place-hosts.js).
// Window recordings also need studio.studioProcess(fullId) -> { pid } |
// { problem }, hosts with the window-recording methods, and machines() for
// installing the capture tools ahead of time. finishVideo(input, output)
// replaces the ffmpeg crop in tests.
export function createVideoRecorder({ studio, hostFor, dataRoot, log = () => {}, config = {}, concat, machines = () => [], finishVideo }) {
  const settings = { ...DEFAULT_RECORDING_CONFIG, ...config };
  const dir = path.join(dataRoot, "recordings");
  fs.mkdirSync(dir, { recursive: true });
  const join = concat || ffmpegConcat(settings.ffmpeg);
  const finishWindow = finishVideo || ((input, output) => finishWindowVideo(settings.ffmpeg, input, output, { fps: settings.fps, maxWidth: settings.maxWidth, crf: settings.crf }));
  const recordings = new Map(); // id -> recording, until the process ends
  const claimed = new Set(); // machine/file names already taken by a capture
  const toolsReady = new Map(); // machine -> Promise of its capture tools' install

  // Install (or confirm) a machine's capture tools once per gateway run; a
  // failure is forgotten so the next recording tries again.
  function ensureTools(machine, host) {
    if (!toolsReady.has(machine)) {
      const pending = host.ensureCaptureTools().then((result) => {
        if (result?.built) log({ type: "recording", backend: machine, message: `capture tools on ${machine}: installed ${result.built}${result.ffmpeg ? ` (ffmpeg ${result.ffmpeg})` : ""}` });
        return result;
      });
      pending.catch(() => toolsReady.delete(machine));
      toolsReady.set(machine, pending);
    }
    return toolsReady.get(machine);
  }
  if (settings.method === "window" && settings.prepareAfterMs > 0) {
    const prepare = setTimeout(() => {
      for (const machine of machines()) {
        const reach = hostFor(machine);
        if (reach.host?.ensureCaptureTools) ensureTools(machine, reach.host).catch((error) => log({ type: "recording", backend: machine, message: `capture tools on ${machine} could not be installed: ${error instanceof Error ? error.message : error}` }));
      }
    }, settings.prepareAfterMs);
    prepare.unref?.();
  }

  const json = (value, isError = false) => ({ content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value, isError });
  const resultPath = (id) => path.join(dir, `${id}.json`);

  async function luau(rec, template, values, { quiet = true } = {}) {
    const target = studio.parseTargetStudioId(rec.target);
    if (target.problem) return { error: target.problem };
    return studio.runLuauReport(target, template, { ID: luauString(rec.id), ...values }, ERROR_PREFIX, "Client", { quiet });
  }

  // Copy one finished capture's file off its machine into the recording's folder.
  async function fetchSegment(rec, segment) {
    const { host } = hostFor(rec.machine);
    if (!host) throw new Error(`machine '${rec.machine}' cannot be reached for its capture files`);
    const files = await host.listCaptures();
    const candidates = files
      .filter((file) => file.size > 0 && !claimed.has(`${rec.machine}/${file.name}`) && Math.abs(file.mtimeMs - segment.endedAt) <= FILE_MATCH_MS)
      .sort((a, b) => Math.abs(a.mtimeMs - segment.endedAt) - Math.abs(b.mtimeMs - segment.endedAt));
    for (const file of candidates) {
      const bytes = await host.readCapture(file.name);
      if (bytes.length < 12 || !bytes.subarray(4, 8).equals(MP4_SIGNATURE)) continue; // a screenshot, not a video
      claimed.add(`${rec.machine}/${file.name}`);
      const out = path.join(rec.folder, `segment-${String(segment.index).padStart(3, "0")}.mp4`);
      fs.writeFileSync(out, bytes);
      return { file: out, bytes: bytes.length, source: file.name };
    }
    return null;
  }

  // Take in whatever the Studio reported: copy each finished capture, and
  // remember which ones Studio may now let go of.
  async function absorb(rec, report) {
    for (const segment of report.segments || []) {
      if (!Number.isInteger(segment.index) || segment.index <= rec.received) continue;
      rec.received = segment.index;
      if (!(segment.length > 0)) {
        rec.warnings.push(`capture ${segment.index} produced no video (${segment.result}).`);
        rec.release.push(segment.index);
        continue;
      }
      rec.pending.push({ ...segment, attempts: 0 });
    }
    for (const segment of [...rec.pending]) {
      segment.attempts++;
      let copied = null;
      try { copied = await fetchSegment(rec, segment); }
      catch (error) { if (segment.attempts >= FILE_ATTEMPTS) rec.warnings.push(`capture ${segment.index} (${seconds(segment.length * 1000)}s) could not be copied: ${error instanceof Error ? error.message : error}`); }
      if (copied) {
        rec.segments.push({ index: segment.index, length: segment.length, result: segment.result, ...copied });
      } else if (segment.attempts < FILE_ATTEMPTS) {
        continue;
      } else if (!rec.warnings.some((w) => w.startsWith(`capture ${segment.index} `))) {
        rec.warnings.push(`capture ${segment.index} (${seconds(segment.length * 1000)}s) was not found in Studio's capture folder on '${rec.machine}'.`);
      }
      rec.pending = rec.pending.filter((entry) => entry !== segment);
      rec.release.push(segment.index);
    }
  }

  // A window recording keeps going whatever Studio does; it only has to end
  // when play stops (or the recorder on the machine gave up).
  async function pollWindow(rec) {
    const state = await studio.studioState(rec.target).catch(() => null);
    if (rec.state !== "recording") return;
    if (state && state.mode !== "Play") { void finish(rec, "play_stopped"); return; }
    const { host } = hostFor(rec.machine);
    const status = await host?.windowRecordingStatus?.(rec.id).catch(() => null);
    if (rec.state === "recording" && (status?.state === "error" || status?.state === "done")) void finish(rec, status.state === "error" ? "capture_failed" : "studio_limit");
  }

  async function poll(rec) {
    if (rec.state !== "recording" || rec.polling) return;
    rec.polling = true;
    if (rec.method === "window") {
      try { await pollWindow(rec); } finally { rec.polling = false; }
      return;
    }
    try {
      const release = rec.release.splice(0);
      const run = await luau(rec, LUAU_STATUS, { SINCE: String(rec.received), RELEASE: luauNumbers(release), STOP: "false", FORGET: "false" });
      if (run.error) {
        rec.release.unshift(...release);
        rec.failures++;
        const state = await studio.studioState(rec.target).catch(() => null);
        if (state && state.mode !== "Play") { void finish(rec, "play_stopped", { studioGone: true }); return; }
        if (rec.failures >= POLL_FAILURES) { void finish(rec, "studio_not_answering", { studioGone: true, why: run.error }); return; }
        return;
      }
      rec.failures = 0;
      await absorb(rec, run.report);
      // Studio ended it on its own: a capture failed to start, or the backstop.
      if (run.report.finished && !run.report.active && rec.state === "recording") void finish(rec, run.report.error ? "capture_failed" : "studio_limit", { why: run.report.error });
    } finally {
      rec.polling = false;
    }
  }

  function finish(rec, reason, options = {}) {
    if (!rec.finishing) rec.finishing = finalize(rec, reason, options).catch((error) => {
      rec.result = { ok: false, recording_id: rec.id, target_studio_id: rec.target, error: `could not finish the recording: ${error instanceof Error ? error.message : error}` };
      return rec.result;
    });
    return rec.finishing;
  }

  // Stop the machine's recorder, copy its video here, crop it to the viewport.
  async function finalizeWindow(rec, reason) {
    const { host } = hostFor(rec.machine);
    let status = null;
    let bytes = null;
    if (!host) rec.warnings.push(`machine '${rec.machine}' could not be reached to stop the recording.`);
    else {
      try { status = await host.stopWindowRecording(rec.id); }
      catch (error) { rec.warnings.push(`could not stop the window recorder cleanly: ${error instanceof Error ? error.message : error}`); }
      if (status?.state === "error") rec.warnings.push(captureProblem(status, rec.machine));
      if (status?.warning) rec.warnings.push(status.warning);
      try { bytes = await host.readWindowRecording(rec.id); }
      catch (error) { rec.warnings.push(`could not copy the video off '${rec.machine}': ${error instanceof Error ? error.message : error}`); }
      void host.removeWindowRecording(rec.id).catch(() => {});
    }
    const base = {
      recording_id: rec.id, target_studio_id: rec.target, label: rec.label || undefined, method: "window",
      started_at: new Date(rec.startedAt).toISOString(), ended_at: new Date().toISOString(), stopped_by: reason,
    };
    if (!bytes || bytes.length < 1024) return { ok: false, ...base, segments: 0, duration_seconds: 0, error: "No video was captured.", warnings: rec.warnings };
    const raw = path.join(rec.folder, "window.mp4");
    fs.writeFileSync(raw, bytes);
    const output = path.join(dir, `${rec.id}.mp4`);
    let info;
    try { info = await finishWindow(raw, output); }
    catch (error) {
      // The whole window is still a good video; hand it over rather than nothing.
      const kept = path.join(dir, `${rec.id}-window.mp4`);
      fs.renameSync(raw, kept);
      fs.rmSync(rec.folder, { recursive: true, force: true });
      return { ok: true, ...base, path: kept, bytes: bytes.length, segments: 1, duration_seconds: status?.durationSeconds ?? null, viewport: null, warnings: [...rec.warnings, `Could not crop the video to the viewport (${error instanceof Error ? error.message : error}); this is the whole Studio window.`] };
    }
    fs.rmSync(rec.folder, { recursive: true, force: true });
    if (!info.viewport?.found) rec.warnings.push("The viewport marker was not found in the video, so it is the whole Studio window, uncropped and untrimmed.");
    return {
      ok: true, ...base, path: output, bytes: fs.statSync(output).size, segments: 1,
      duration_seconds: info.durationSeconds, width: info.width, height: info.height, fps: info.fps,
      viewport: info.viewport?.found ? info.viewport.box : null,
      ...(rec.warnings.length ? { warnings: rec.warnings } : {}),
    };
  }

  async function finalize(rec, reason, { studioGone = false, why = null } = {}) {
    rec.state = "stopping";
    clearInterval(rec.timer);
    clearTimeout(rec.limitTimer);
    while (rec.polling) await new Promise((resolve) => setTimeout(resolve, 50));
    if (rec.method === "window") {
      const result = await finalizeWindow(rec, reason);
      for (const key of Object.keys(result)) if (result[key] === undefined) delete result[key];
      rec.state = "done";
      rec.result = result;
      try { fs.writeFileSync(resultPath(rec.id), JSON.stringify(result, null, 2)); } catch {}
      log({ type: "recording", targetStudioId: rec.target, message: `recording ${rec.id} ${result.ok ? `saved: ${result.duration_seconds}s${result.viewport ? `, viewport ${result.width}x${result.height}` : ", whole window"}` : "failed"} (${reason})${rec.warnings.length ? `; ${rec.warnings.length} warning(s)` : ""}` });
      return result;
    }
    if (!studioGone) {
      const run = await luau(rec, LUAU_STATUS, { SINCE: String(rec.received), RELEASE: luauNumbers(rec.release.splice(0)), STOP: "true", FORGET: "false" });
      if (run.error) rec.warnings.push(`could not stop the capture cleanly: ${run.error}`);
      else await absorb(rec, run.report);
      // A file can lag its callback by a moment; give stragglers their tries.
      for (let attempt = 0; rec.pending.length && attempt < FILE_ATTEMPTS; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        await absorb(rec, { segments: [] });
      }
      await luau(rec, LUAU_STATUS, { SINCE: String(rec.received), RELEASE: luauNumbers(rec.release.splice(0)), STOP: "true", FORGET: "true" });
    } else {
      for (const segment of rec.pending) rec.warnings.push(`capture ${segment.index} (${seconds(segment.length * 1000)}s) was lost: play stopped before it was copied.`);
      rec.pending = [];
      rec.warnings.push(reason === "play_stopped"
        ? "Play stopped before the recording was stopped, so the capture in progress was lost. Stop the recording (or stop play with start_stop_play, which finishes it first) to keep the end."
        : `The Studio stopped answering, so the recording was ended${why ? ` (${why})` : ""}.`);
    }
    if (why && !studioGone) rec.warnings.push(why);

    const segments = rec.segments.sort((a, b) => a.index - b.index);
    const base = {
      recording_id: rec.id, target_studio_id: rec.target, label: rec.label || undefined,
      started_at: new Date(rec.startedAt).toISOString(), ended_at: new Date().toISOString(), stopped_by: reason,
      segments: segments.length,
      duration_seconds: Math.round(segments.reduce((sum, s) => sum + s.length, 0) * 100) / 100,
    };
    let result;
    if (!segments.length) {
      result = { ok: false, ...base, error: "No video was captured.", warnings: rec.warnings };
    } else {
      const output = path.join(dir, `${rec.id}.mp4`);
      try {
        if (segments.length === 1) fs.renameSync(segments[0].file, output);
        else await join(segments.map((s) => s.file), output);
        fs.rmSync(rec.folder, { recursive: true, force: true });
        result = { ok: true, ...base, path: output, bytes: fs.statSync(output).size, ...(rec.warnings.length ? { warnings: rec.warnings } : {}) };
      } catch (error) {
        // The pieces are still good video; hand them over rather than nothing.
        result = { ok: true, ...base, path: null, segment_paths: segments.map((s) => s.file), bytes: segments.reduce((sum, s) => sum + s.bytes, 0), warnings: [...rec.warnings, `The ${segments.length} segments could not be joined into one file (${error instanceof Error ? error.message : error}); each is a playable MP4.`] };
      }
    }
    for (const key of Object.keys(result)) if (result[key] === undefined) delete result[key];
    rec.state = "done";
    rec.result = result;
    try { fs.writeFileSync(resultPath(rec.id), JSON.stringify(result, null, 2)); } catch {}
    log({ type: "recording", targetStudioId: rec.target, message: `recording ${rec.id} ${result.ok ? `saved: ${base.duration_seconds}s in ${base.segments} segment(s)` : "failed"} (${reason})${rec.warnings.length ? `; ${rec.warnings.length} warning(s)` : ""}` });
    return result;
  }

  async function toolStart(args = {}) {
    const target = studio.parseTargetStudioId(args.target_studio_id);
    if (target.problem) return json({ ok: false, error: `start_video_recording needs a target_studio_id. ${target.problem}` }, true);
    // No agent playtest can run where Play is off for agents.
    const refusal = studio.playRefusal?.(target.fullId);
    if (refusal) return json(refusal, true);
    const running = [...recordings.values()].find((rec) => rec.target === target.fullId && rec.state !== "done");
    if (running) return json({ ok: false, error: `'${target.fullId}' is already being recorded (${running.id}). Stop it with stop_video_recording first.`, recording_id: running.id }, true);
    const reach = hostFor(target.machine);
    if (reach.problem) return json({ ok: false, error: `Recordings on '${target.machine}' need the gateway to read Studio's capture folder there: ${reach.problem}` }, true);
    const state = await studio.studioState(target.fullId);
    if (!state || state.mode !== "Play" || !state.available.includes("Client")) {
      return json({ ok: false, error: `start_video_recording records a running playtest (CaptureService only works in the Client datamodel), but '${target.fullId}' is ${state ? `in ${state.mode} mode (datamodels: ${state.available.join(", ") || "none"})` : "not answering"}. Queue with wait_for_playtest, start play with start_stop_play, then start recording.` }, true);
    }
    const requested = Number(args.max_seconds);
    const limit = Math.max(1, Math.round(Number.isFinite(requested) && requested > 0 ? Math.min(requested, settings.maxSeconds) : settings.defaultSeconds));
    if (settings.method === "window") return startWindow(target, reach.host, limit, args);
    const id = `rec_${crypto.randomBytes(6).toString("hex")}`;
    const rec = {
      id, target: target.fullId, machine: target.machine, label: String(args.label ?? "").trim().slice(0, 120),
      startedAt: Date.now(), limitSeconds: limit, folder: path.join(dir, id),
      state: "recording", received: 0, pending: [], release: [], segments: [], warnings: [], failures: 0,
      polling: false, finishing: null, result: null, timer: null, limitTimer: null,
    };
    fs.mkdirSync(rec.folder, { recursive: true });
    const run = await luau(rec, LUAU_START, { SECONDS: String(limit) }, { quiet: false });
    if (run.error) {
      fs.rmSync(rec.folder, { recursive: true, force: true });
      return json({ ok: false, error: `Could not start recording '${target.fullId}': ${run.error}` }, true);
    }
    recordings.set(id, rec);
    rec.timer = setInterval(() => { void poll(rec).catch(() => {}); }, settings.pollMs);
    rec.timer.unref?.();
    rec.limitTimer = setTimeout(() => { void finish(rec, "max_seconds"); }, limit * 1000);
    rec.limitTimer.unref?.();
    log({ type: "recording", targetStudioId: rec.target, message: `recording ${id} started (up to ${limit}s)${rec.label ? ` - ${rec.label}` : ""}` });
    return json({
      ok: true, recording_id: id, target_studio_id: rec.target, started_at: new Date(rec.startedAt).toISOString(), max_seconds: limit,
      next: `RECORDING: carry on with the playtest. Call stop_video_recording { recording_id: '${id}' } when you are done; it returns the MP4's path. The recording stops by itself after ${limit}s, and stopping play with start_stop_play finishes it first, so nothing is lost either way.`,
    });
  }

  async function startWindow(target, host, limit, args) {
    if (!host.startWindowRecording) return json({ ok: false, error: `Machine '${target.machine}' cannot record windows.` }, true);
    const proc = await studio.studioProcess?.(target.fullId);
    if (!proc?.pid) return json({ ok: false, error: `Could not find the Studio window to record for '${target.fullId}': ${proc?.problem || "the gateway cannot look up Studio processes"}.` }, true);
    try { await ensureTools(target.machine, host); }
    catch (error) { return json({ ok: false, error: `Could not install the capture tools on '${target.machine}': ${error instanceof Error ? error.message : error}` }, true); }
    const id = `rec_${crypto.randomBytes(6).toString("hex")}`;
    const rec = {
      id, target: target.fullId, machine: target.machine, label: String(args.label ?? "").trim().slice(0, 120), method: "window", pid: proc.pid,
      startedAt: Date.now(), limitSeconds: limit, folder: path.join(dir, id),
      state: "recording", received: 0, pending: [], release: [], segments: [], warnings: [], failures: 0,
      polling: false, finishing: null, result: null, timer: null, limitTimer: null,
    };
    fs.mkdirSync(rec.folder, { recursive: true });
    let status;
    // The machine's recorder outlives the limit a little, as a backstop if
    // the gateway never comes back to stop it.
    try { status = await host.startWindowRecording({ id, pid: proc.pid, maxSeconds: limit + 30, fps: settings.fps }); }
    catch (error) { status = { state: "error", error: error instanceof Error ? error.message : String(error) }; }
    if (status?.state !== "recording") {
      fs.rmSync(rec.folder, { recursive: true, force: true });
      void host.removeWindowRecording(id).catch(() => {});
      return json({ ok: false, error: `Could not start recording '${target.fullId}': ${captureProblem(status, target.machine)}` }, true);
    }
    recordings.set(id, rec);
    // Mark the viewport for the crop (lib/window-capture.js).
    const marker = await studio.runLuauReport(target, MARKER_LUAU, { SECONDS: String(MARKER_SECONDS) }, ERROR_PREFIX, "Client", { quiet: true }).catch((error) => ({ error: error.message }));
    if (marker?.error) rec.warnings.push(`The viewport marker could not be shown (${marker.error}), so the video may be the whole Studio window.`);
    rec.timer = setInterval(() => { void poll(rec).catch(() => {}); }, settings.pollMs);
    rec.timer.unref?.();
    rec.limitTimer = setTimeout(() => { void finish(rec, "max_seconds"); }, limit * 1000);
    rec.limitTimer.unref?.();
    log({ type: "recording", targetStudioId: rec.target, message: `recording ${id} started: window of pid ${proc.pid} on ${target.machine}, up to ${limit}s${rec.label ? ` - ${rec.label}` : ""}` });
    return json({
      ok: true, recording_id: id, target_studio_id: rec.target, method: "window", started_at: new Date(rec.startedAt).toISOString(), max_seconds: limit,
      next: `RECORDING the Studio viewport (game view and its UI, no Studio panels). Carry on with the playtest; the magenta flash at the start marks the viewport and is cut from the video. Call stop_video_recording { recording_id: '${id}' } when you are done; it returns the MP4's path. It stops by itself after ${limit}s or when play stops, and keeps what it recorded. Keep the Studio window open and not minimized; other windows covering it are fine.`,
    });
  }

  async function toolStop(args = {}) {
    let id = String(args.recording_id ?? "").trim();
    if (!id && args.target_studio_id) {
      const target = studio.parseTargetStudioId(args.target_studio_id);
      if (target.problem) return json({ ok: false, error: target.problem }, true);
      const latest = [...recordings.values()].filter((rec) => rec.target === target.fullId).at(-1);
      if (!latest) return json({ ok: false, error: `No recording of '${target.fullId}' is known to this gateway.` }, true);
      id = latest.id;
    }
    if (!id) return json({ ok: false, error: "stop_video_recording needs the recording_id from start_video_recording (or the target_studio_id it records)." }, true);
    const rec = recordings.get(id);
    if (rec) return json(await finish(rec, "agent"));
    // Finished before a gateway restart: its result was kept beside the video.
    if (RECORDING_ID.test(id)) {
      try { return json(JSON.parse(fs.readFileSync(resultPath(id), "utf8"))); } catch {}
    }
    const active = [...recordings.values()].filter((r) => r.state !== "done").map((r) => ({ recording_id: r.id, target_studio_id: r.target }));
    return json({ ok: false, error: `No recording '${id}' is known to this gateway.`, active }, true);
  }

  // start_stop_play { is_start: false } on a Studio being recorded: keep the
  // capture in progress by finishing the recording while play is still up.
  async function beforePlayStop(fullId) {
    const running = [...recordings.values()].filter((rec) => rec.target === fullId && rec.state !== "done");
    await Promise.all(running.map((rec) => finish(rec, "play_stopping")));
  }

  // Delete finished recordings past keepDays. Folders of running recordings
  // are never touched.
  function sweep() {
    if (!(settings.keepDays > 0)) return;
    const cutoff = Date.now() - settings.keepDays * 24 * 60 * 60 * 1000;
    let names = [];
    try { names = fs.readdirSync(dir); } catch { return; }
    for (const name of names) {
      const id = name.replace(/\.(mp4|json)$/, "");
      if (recordings.get(id)?.state && recordings.get(id).state !== "done") continue;
      const file = path.join(dir, name);
      try { if (fs.statSync(file).mtimeMs < cutoff) fs.rmSync(file, { recursive: true, force: true }); } catch {}
    }
  }
  sweep();
  const sweeper = setInterval(sweep, SWEEP_MS);
  sweeper.unref?.();

  function summary() {
    return {
      dir,
      active: [...recordings.values()].filter((rec) => rec.state !== "done").map((rec) => ({
        recording_id: rec.id, target_studio_id: rec.target, label: rec.label || null, state: rec.state,
        started_at: new Date(rec.startedAt).toISOString(), elapsed_seconds: Math.round((Date.now() - rec.startedAt) / 1000),
        max_seconds: rec.limitSeconds, segments: rec.segments.length,
      })),
    };
  }

  const TOOLS = [
    {
      name: "start_video_recording",
      description: settings.method === "window"
        ? `Record a Studio's running playtest as a ${settings.fps} fps MP4 of its viewport only (the game view with the game's UI; no Studio panels), recorded on the Studio's own machine; start play first. Returns a recording_id at once and records in the background; finish with stop_video_recording. Stops by itself after max_seconds or when play stops. One recording per Studio. 'refused', reason 'play_disabled' (agentPlay: false) is final.`
        : `Record a Studio's running playtest as a 30 fps MP4 of the 3D world (no UI - use screen_capture for UI); start play first. Returns a recording_id at once and records in the background; finish with stop_video_recording. Stops by itself after max_seconds or when play stops. One recording per Studio. 'refused', reason 'play_disabled' (agentPlay: false) is final.`,
      inputSchema: {
        type: "object",
        properties: {
          target_studio_id: { type: "string", description: "Machine-prefixed Studio id; must be in Play mode." },
          max_seconds: { type: "number", description: `Default ${settings.defaultSeconds}, at most ${settings.maxSeconds}.` },
          label: { type: "string", description: "Note kept with the recording." },
        },
        required: ["target_studio_id"],
        additionalProperties: false,
      },
    },
    {
      name: "stop_video_recording",
      description: "Stop a start_video_recording recording (or collect one that stopped by itself) and return the MP4's absolute path on the gateway machine, duration_seconds, bytes, segments, stopped_by and warnings if any part was lost.",
      inputSchema: {
        type: "object",
        properties: {
          recording_id: { type: "string", description: "From start_video_recording." },
          target_studio_id: { type: "string", description: "Instead of recording_id: stop that Studio's latest recording." },
        },
        additionalProperties: false,
      },
    },
  ];
  const toolNames = new Set(TOOLS.map((tool) => tool.name));

  async function handleTool(name, args) {
    if (name === "start_video_recording") return toolStart(args);
    if (name === "stop_video_recording") return toolStop(args);
    throw new Error(`Unknown recording tool '${name}'.`);
  }

  // Before a restart: finish every running recording so its video is saved.
  function drain() {
    return Promise.all([...recordings.values()].filter((rec) => rec.state !== "done").map((rec) => finish(rec, "gateway_restart")));
  }

  function shutdown() {
    clearInterval(sweeper);
    for (const rec of recordings.values()) { clearInterval(rec.timer); clearTimeout(rec.limitTimer); }
  }

  return { TOOLS, toolNames, handleTool, beforePlayStop, summary, drain, shutdown, poll, sweep };
}
