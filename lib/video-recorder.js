// Video recordings of a playtest, made by Roblox's own CaptureService inside
// the Studio's Client datamodel: real 30 fps H.264 MP4, the 3D world only (no
// UI - StartVideoCaptureAsync ignores UICaptureMode). Measured on Studio
// 0.742 (2026-10-09):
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

export const DEFAULT_RECORDING_CONFIG = {
  // How long a recording runs unless stopped sooner, and the most an agent may ask for.
  defaultSeconds: 120,
  maxSeconds: 600,
  // How often a running recording collects its finished captures.
  pollMs: 5_000,
  // Finished recordings older than this are deleted; 0 keeps them forever.
  keepDays: 7,
  ffmpeg: "ffmpeg",
};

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
export function createVideoRecorder({ studio, hostFor, dataRoot, log = () => {}, config = {}, concat }) {
  const settings = { ...DEFAULT_RECORDING_CONFIG, ...config };
  const dir = path.join(dataRoot, "recordings");
  fs.mkdirSync(dir, { recursive: true });
  const join = concat || ffmpegConcat(settings.ffmpeg);
  const recordings = new Map(); // id -> recording, until the process ends
  const claimed = new Set(); // machine/file names already taken by a capture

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

  async function poll(rec) {
    if (rec.state !== "recording" || rec.polling) return;
    rec.polling = true;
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

  async function finalize(rec, reason, { studioGone = false, why = null } = {}) {
    rec.state = "stopping";
    clearInterval(rec.timer);
    clearTimeout(rec.limitTimer);
    while (rec.polling) await new Promise((resolve) => setTimeout(resolve, 50));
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
      description: `Start recording video of a running playtest in a Studio, with Roblox's CaptureService: smooth 30 fps H.264 MP4 of the 3D world (Roblox records no UI/GUI in video captures; use screen_capture to see UI). The Studio must be in Play mode - queue with wait_for_playtest and start play first. Returns at once with a recording_id while the recording runs in the background, so you can keep driving the playtest (character_navigation, user_keyboard_input, user_mouse_input, execute_luau). Finish with stop_video_recording, which returns the MP4's path on the gateway machine. Stops by itself after max_seconds, and stopping play with start_stop_play finishes the recording first. One recording per Studio at a time. Refused at once (status 'refused', reason 'play_disabled') on a Studio listed with agentPlay: false.`,
      inputSchema: {
        type: "object",
        properties: {
          target_studio_id: { type: "string", description: "The Studio to record, machine-prefixed, from list_roblox_studios (e.g. 'win:<id>'). It must be in Play mode." },
          max_seconds: { type: "number", description: `Stop by itself after this many seconds. Default ${settings.defaultSeconds}, at most ${settings.maxSeconds}.` },
          label: { type: "string", description: "Short note on what is being recorded, kept with the recording." },
        },
        required: ["target_studio_id"],
        additionalProperties: false,
      },
    },
    {
      name: "stop_video_recording",
      description: "Stop a recording made with start_video_recording (or collect one that already stopped by itself) and get the finished MP4: its absolute path on the gateway machine, duration_seconds, bytes, segments and stopped_by. warnings says if any part was lost. The video itself never enters your context.",
      inputSchema: {
        type: "object",
        properties: {
          recording_id: { type: "string", description: "The recording_id from start_video_recording." },
          target_studio_id: { type: "string", description: "Instead of recording_id: the Studio being recorded; stops its latest recording." },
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
