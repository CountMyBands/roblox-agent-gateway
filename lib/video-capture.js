// Playtest video through Roblox's own video_capture tool (Studio 0.748 and
// later). The gateway forwards it to the Studio like any other tool; this
// module adds what an agent on the hub needs around it:
//
//   - Studio writes the video, its manifest and its frame times under its
//     tmp-capture-storage folder on the Studio's own machine (e.g.
//     ~/Library/Roblox/tmp-capture-storage/mcp/<uuid>/wob-<n>.mp4 on a Mac).
//     When a recording stops, the gateway copies those files to
//     <data>/recordings/<uuid>/ on the hub and answers with the hub's paths,
//     keeping the originals under machine_artifacts.
//   - start_stop_play { is_start: false } on a Studio that is recording stops
//     the recording first and keeps its result; the agent's own stop then
//     gets that result instead of an error from a Studio no longer playing.
//   - Copies older than keepDays are deleted.
//
// Only files under tmp-capture-storage are ever read, named by plain path
// segments (no "..", nothing a shell could read as code).

import fs from "node:fs";
import path from "node:path";

export const DEFAULT_VIDEO_CAPTURE_CONFIG = {
  // Copied recordings older than this are deleted; 0 keeps them forever.
  keepDays: 7,
};

const CAPTURE_ROOT = "tmp-capture-storage";
const SEGMENT = /^[A-Za-z0-9._-]+$/;
const SWEEP_MS = 60 * 60 * 1000;

// The part of a Studio artifact path below tmp-capture-storage, as segments,
// or null when the path is anywhere else.
export function captureRelativePath(file) {
  const parts = String(file || "").split(/[\\/]+/).filter(Boolean);
  const at = parts.lastIndexOf(CAPTURE_ROOT);
  if (at < 0) return null;
  const rest = parts.slice(at + 1);
  if (!rest.length || rest.some((part) => !SEGMENT.test(part) || part === "." || part === "..")) return null;
  return rest;
}

// video_capture's stop answer: one JSON object in the text content.
function parseStopResult(result) {
  for (const item of result?.content || []) {
    if (item?.type !== "text") continue;
    try {
      const value = JSON.parse(item.text);
      if (value && typeof value === "object" && value.artifacts && typeof value.artifacts === "object") return value;
    } catch {}
  }
  return null;
}

// hostFor(machine) -> { host: { readCapture(segments) } } or { problem }.
export function createVideoCapture({ hostFor, dataRoot, log = () => {}, config = {} }) {
  const settings = { ...DEFAULT_VIDEO_CAPTURE_CONFIG, ...config };
  const dir = path.join(dataRoot, "recordings");
  fs.mkdirSync(dir, { recursive: true });
  const recording = new Map(); // fullId -> { machine, startedAt }
  const stoppedByPlay = new Map(); // fullId -> the stop result, kept for the agent's own stop

  function started(target) {
    stoppedByPlay.delete(target.fullId);
    recording.set(target.fullId, { machine: target.machine, startedAt: Date.now() });
  }

  // Copy a stopped recording's files to the hub and answer with their paths
  // there. Anything that cannot be copied keeps its machine path and a warning.
  async function collect(target, result) {
    recording.delete(target.fullId);
    if (result?.isError) return result;
    const parsed = parseStopResult(result);
    if (!parsed) return result;
    const reach = hostFor(target.machine);
    const warnings = [];
    const local = {};
    const folderFrom = captureRelativePath(parsed.artifacts.video || Object.values(parsed.artifacts)[0]);
    const folderName = folderFrom && folderFrom.length > 1 ? folderFrom.at(-2) : String(parsed.recording_id || "").replace(/[^A-Za-z0-9._-]/g, "") || `capture-${Date.now()}`;
    const folder = path.join(dir, folderName);
    for (const [kind, file] of Object.entries(parsed.artifacts)) {
      if (typeof file !== "string" || !file) continue;
      const segments = captureRelativePath(file);
      if (!segments) { warnings.push(`${kind}: ${file} is outside Studio's capture folder, so the gateway did not copy it; it is on '${target.machine}'.`); continue; }
      if (reach.problem) { warnings.push(`${kind}: not copied to the hub (${reach.problem}); it is on '${target.machine}' at ${file}.`); continue; }
      try {
        const bytes = await reach.host.readCapture(segments);
        fs.mkdirSync(folder, { recursive: true });
        const out = path.join(folder, segments.at(-1));
        fs.writeFileSync(out, bytes);
        local[kind] = out;
      } catch (error) {
        warnings.push(`${kind}: could not be copied from '${target.machine}' (${error instanceof Error ? error.message : error}); it is there at ${file}.`);
      }
    }
    const value = {
      ...parsed,
      artifacts: { ...parsed.artifacts, ...local },
      machine: target.machine,
      machine_artifacts: parsed.artifacts,
      ...(warnings.length ? { gateway_warnings: warnings } : {}),
    };
    if (Object.keys(local).length) log({ type: "recording", backend: target.machine, targetStudioId: target.fullId, message: `video_capture ${parsed.recording_id || ""} copied to ${folder}` });
    return { ...result, content: [{ type: "text", text: JSON.stringify(value) }] };
  }

  // Before play stops: finish a running recording. stop() calls video_capture
  // { is_start: false } on that Studio.
  async function beforePlayStop(target, stop) {
    if (!recording.has(target.fullId)) return;
    let result;
    try { result = await stop(); }
    catch (error) { recording.delete(target.fullId); log({ type: "recording", backend: target.machine, targetStudioId: target.fullId, message: `could not stop video_capture before play stopped: ${error instanceof Error ? error.message : error}` }); return; }
    const collected = await collect(target, result);
    if (!collected?.isError) stoppedByPlay.set(target.fullId, collected);
  }

  // The agent's own stop after play already stopped the recording.
  function takeStoppedByPlay(fullId) {
    const kept = stoppedByPlay.get(fullId);
    if (!kept) return null;
    stoppedByPlay.delete(fullId);
    return {
      ...kept,
      content: [...(kept.content || []), { type: "text", text: "The gateway stopped this recording when start_stop_play stopped play, so nothing was lost; this is its result." }],
    };
  }

  function sweep() {
    if (!(settings.keepDays > 0)) return;
    const cutoff = Date.now() - settings.keepDays * 24 * 60 * 60 * 1000;
    let names = [];
    try { names = fs.readdirSync(dir); } catch { return; }
    for (const name of names) {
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
      active: [...recording.entries()].map(([id, rec]) => ({ target_studio_id: id, started_at: new Date(rec.startedAt).toISOString(), elapsed_seconds: Math.round((Date.now() - rec.startedAt) / 1000) })),
    };
  }

  function shutdown() { clearInterval(sweeper); }

  return { started, collect, beforePlayStop, takeStoppedByPlay, summary, sweep, shutdown, dir };
}
