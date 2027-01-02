// @ts-check
// Playtest video through Studio's own video_capture tool. The gateway
// forwards the tool like any other; this adds what an agent on the hub needs
// around it:
//   - Studio writes the video, its manifest and frame times under its
//     tmp-capture-storage folder on the Studio's own machine. When a
//     recording stops, the files are copied to <data>/recordings/<id>/ on the
//     hub and the answer gives the hub's paths, keeping the originals under
//     machine_artifacts (RECORDINGS_COPY_TO_HUB).
//   - start_stop_play stopping play on a Studio that is recording stops the
//     recording first and keeps its result; the agent's own stop then gets
//     that result instead of an error from a Studio no longer playing.
//   - Copies older than data.recordings.keepDays are deleted.
// Only files below tmp-capture-storage are read, named by plain path segments
// (RECORDINGS_ONLY_FROM_CAPTURE_FOLDER).
// v2: lib/video-capture.js.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { errorText } from '../../machines/backend.js';
import { isInside } from '../transfer/insert.js';
import { made } from '../../core/callAtWork.js';
import { DATA_RECORDINGS_SWEEP_MS } from '../../constants/data.js';
import { sleep as realSleep } from '../../core/sleep.js';
import {
  RECORDINGS_CAPTURE_FOLDER_MAC, RECORDINGS_CAPTURE_FOLDER_WINDOWS, RECORDINGS_CAPTURE_ROOT, RECORDINGS_COPY_TO_HUB, RECORDINGS_FOLDER,
  RECORDINGS_ONLY_FROM_CAPTURE_FOLDER, RECORDINGS_SEGMENT_PATTERN, RECORDINGS_STOPPED_BY_PLAY_TEXT,
  RECORDINGS_HOLD_ACTIVE_MAX_MS, RECORDINGS_HOLD_MAX_MS, RECORDINGS_HOLD_PLAY_STARTS, RECORDINGS_HOLD_POLL_MS, RECORDINGS_PLAY_START_SETTLE_MS, RECORDINGS_WIPED_TEXT,
} from '../../constants/capture.js';

/**
 * @typedef {import('../../rules/registry.js').Registry} Registry
 * @typedef {import('../../core/activity.js').Activity} Activity
 * @typedef {import('../../core/text.js').ToolResult} ToolResult
 * @typedef {{fullId: string, machine: string}} Target
 * @typedef {{readCapture: (segments: string[]) => Promise<Buffer>|Buffer}} CaptureHost
 * @typedef {(machine: string) => {host: CaptureHost, problem?: undefined} | {problem: string, host?: undefined}} HostFor
 */

const SEGMENT = new RegExp(RECORDINGS_SEGMENT_PATTERN);
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The part of a Studio artifact path below the capture folder, as segments,
 * or null when the path is anywhere else.
 * @param {*} file @returns {string[]|null}
 */
export function captureRelativePath(file) {
  const parts = String(file ?? '').split(/[\\/]+/).filter(Boolean);
  const at = parts.lastIndexOf(RECORDINGS_CAPTURE_ROOT);
  if (at < 0) return null;
  const rest = parts.slice(at + 1);
  if (!rest.length || rest.some((part) => !SEGMENT.test(part) || part === '.' || part === '..')) return null;
  return rest;
}

/**
 * Reads captures from this PC's own capture folder (for the hub's Studios).
 * @returns {CaptureHost}
 */
export function localCaptureHost() {
  const root = process.platform === 'win32'
    ? RECORDINGS_CAPTURE_FOLDER_WINDOWS.replace('%LOCALAPPDATA%', process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'))
    : RECORDINGS_CAPTURE_FOLDER_MAC.replace(/^~/, os.homedir());
  return { readCapture: (segments) => fs.promises.readFile(path.join(root, ...segments)) };
}

/**
 * video_capture's stop answer: one JSON object in the text content, alone or
 * after a few words ("stopped {...}"), as run_playtest has always read it.
 * @param {*} result
 */
export function parseStopResult(result) {
  for (const item of result?.content ?? []) {
    if (item?.type !== 'text') continue;
    const text = String(item.text ?? '');
    for (const candidate of [text, text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)]) {
      try {
        const value = JSON.parse(candidate);
        if (value && typeof value === 'object' && value.artifacts && typeof value.artifacts === 'object') return value;
      } catch { /* not the stop answer */ }
    }
  }
  return null;
}

/**
 * Whether agents may record on a machine is its video_capture tool switch, checked by the router before this.
 * @param {{rules: Registry, activity: Activity, dataDir: string, hostFor: HostFor, now?: () => number, sleep?: (ms: number) => Promise<void>}} o
 */
export function createRecordings({ rules, activity, dataDir, hostFor, now = Date.now, sleep = realSleep }) {
  const dir = path.join(dataDir, RECORDINGS_FOLDER);
  /** @type {Map<string, {machine: string, startedAt: number}>} */
  const recording = new Map();
  /** @type {Map<string, ToolResult>} the stop result kept for the agent's own stop */
  const stoppedByPlay = new Map();
  /** @type {NodeJS.Timeout|null} */
  let sweeper = null;
  /** Studios whose Play is starting now, by full id (RECORDINGS_HOLD_PLAY_STARTS). @type {Map<string, string>} */
  const playStarting = new Map();
  /** When Play last finished starting on each machine (ms). @type {Map<string, number>} */
  const playStartedAt = new Map();
  const seconds = (/** @type {number} */ ms) => Math.ceil(ms / 1000); // not-a-rule: ms to s

  /** Whether a recording runs on a machine now, in a Studio other than `except`. @param {string} machine @param {string} [except] */
  function activeOn(machine, except) {
    for (const [fullId, r] of recording) if (fullId !== except && r.machine === machine && now() - r.startedAt < RECORDINGS_HOLD_ACTIVE_MAX_MS) return true;
    return false;
  }

  /** Whether Play is starting in another Studio on the machine, or finished starting there under RECORDINGS_PLAY_START_SETTLE_MS ago. @param {Target} target */
  function playStartingNear(target) {
    for (const [fullId, machine] of playStarting) if (fullId !== target.fullId && machine === target.machine) return true;
    return now() - (playStartedAt.get(target.machine) ?? -Infinity) < RECORDINGS_PLAY_START_SETTLE_MS;
  }

  /**
   * Waits while `busy()` holds, up to RECORDINGS_HOLD_MAX_MS, each wait and a give-up a Decision.
   * @param {Target} target @param {() => boolean} busy @param {string} what @returns {Promise<void>}
   */
  async function holdWhile(target, busy, what) {
    if (!RECORDINGS_HOLD_PLAY_STARTS || !busy()) return;
    const until = now() + RECORDINGS_HOLD_MAX_MS;
    activity.decide({ constant: 'capture.RECORDINGS_HOLD_PLAY_STARTS', action: 'hold', machine: target.machine, studio: target.fullId, summary: `${target.fullId}: ${what}`, detail: { maxSeconds: seconds(RECORDINGS_HOLD_MAX_MS) } });
    while (busy() && now() < until) await sleep(RECORDINGS_HOLD_POLL_MS);
    if (busy()) activity.decide({ constant: 'capture.RECORDINGS_HOLD_PLAY_STARTS', action: 'other', machine: target.machine, studio: target.fullId, summary: `${target.fullId}: went ahead after ${seconds(RECORDINGS_HOLD_MAX_MS)} s of waiting; a recording on '${target.machine}' may be lost`, detail: {} });
  }

  /**
   * Before Play starts in a Studio: Play starting empties the machine's capture folder, so wait for the recordings in
   * the machine's other Studios to stop. Then the Studio counts as starting until playStartDone. @param {Target} target
   */
  async function holdPlayStart(target) {
    await holdWhile(target, () => activeOn(target.machine, target.fullId), `Play waits for a recording in another Studio on '${target.machine}' to stop (starting Play there would delete it)`);
    playStarting.set(target.fullId, target.machine);
  }

  /** Play has started in a Studio (or failed to). @param {Target} target */
  function playStartDone(target) {
    if (playStarting.delete(target.fullId)) playStartedAt.set(target.machine, now());
  }

  /**
   * Before video_capture starts: wait while Play is starting in another Studio on the machine (it empties the capture
   * folder). Then the recording counts as running at once, so a Play start from here on waits for it. @param {Target} target
   */
  async function beforeStart(target) {
    await holdWhile(target, () => playStartingNear(target), `the recording waits for Play to finish starting in another Studio on '${target.machine}' (it empties the capture folder)`);
    stoppedByPlay.delete(target.fullId);
    recording.set(target.fullId, { machine: target.machine, startedAt: now() });
  }

  /** video_capture did not start after beforeStart. @param {Target} target */
  function startFailed(target) { recording.delete(target.fullId); }

  /** After video_capture started. @param {Target} target */
  function started(target) {
    stoppedByPlay.delete(target.fullId);
    recording.set(target.fullId, { machine: target.machine, startedAt: now() });
  }

  /**
   * After video_capture stopped: copy the recording's files to the hub and
   * answer with their paths there. Anything that cannot be copied keeps its
   * machine path and a warning.
   * @param {Target} target @param {ToolResult} result @returns {Promise<ToolResult>}
   */
  async function collect(target, result) {
    recording.delete(target.fullId);
    if (result?.isError || !RECORDINGS_COPY_TO_HUB) return result;
    const parsed = parseStopResult(result);
    if (!parsed) {
      activity.event({ type: 'recording', machine: target.machine, studio: target.fullId, message: 'video_capture stopped, but its answer named no files, so nothing was copied to the hub' });
      return result;
    }
    const reach = hostFor(target.machine);
    /** @type {string[]} */
    const warnings = [];
    /** @type {Record<string, string>} */
    const local = {};
    const folderFrom = captureRelativePath(parsed.artifacts.video || Object.values(parsed.artifacts)[0]);
    // The recording's own folder (the segment above the file), else its id.
    // A name that is only dots ('.', '..') would leave the recordings folder (bug hunt G16).
    const fromId = String(parsed.recording_id ?? '').replace(/[^\w.-]/g, '');
    const folderName = folderFrom && folderFrom.length > 1 ? folderFrom[folderFrom.length - 2] : (/^\.*$/.test(fromId) ? '' : fromId) || `capture-${now()}`;
    const folder = path.join(dir, folderName);
    if (!isInside(dir, folder)) return { ...result, content: [{ type: 'text', text: JSON.stringify({ ...parsed, gateway_warnings: [`not copied to the hub: the recording's folder name '${folderName}' is not a plain name; the files are on '${target.machine}'.`] }) }] };
    for (const [kind, file] of Object.entries(parsed.artifacts)) {
      if (typeof file !== 'string' || !file) continue;
      const segments = RECORDINGS_ONLY_FROM_CAPTURE_FOLDER ? captureRelativePath(file) : null;
      if (!segments) { warnings.push(`${kind}: ${file} is outside Studio's capture folder, so the gateway did not copy it; it is on '${target.machine}'.`); continue; }
      if (reach.problem !== undefined) { warnings.push(`${kind}: not copied to the hub (${reach.problem}); it is on '${target.machine}' at ${file}.`); continue; }
      try {
        const bytes = await reach.host.readCapture(segments);
        fs.mkdirSync(folder, { recursive: true });
        const out = path.join(folder, /** @type {string} */ (segments.at(-1)));
        fs.writeFileSync(made(out), bytes);
        local[kind] = out;
      } catch (e) {
        const gone = /ENOENT|No such file/i.test(errorText(e));
        warnings.push(gone ? `${kind}: ${file} is gone from '${target.machine}'. ${RECORDINGS_WIPED_TEXT}` : `${kind}: could not be copied from '${target.machine}' (${errorText(e)}); it is there at ${file}.`);
      }
    }
    const value = {
      ...parsed,
      artifacts: { ...parsed.artifacts, ...local },
      machine: target.machine,
      machine_artifacts: parsed.artifacts,
      ...(warnings.length ? { gateway_warnings: warnings } : {}),
    };
    if (Object.keys(local).length) activity.event({ type: 'recording', machine: target.machine, studio: target.fullId, message: `video_capture ${parsed.recording_id || ''} copied to ${folder}` });
    if (warnings.length) activity.event({ type: 'recording', machine: target.machine, studio: target.fullId, message: `video_capture ${parsed.recording_id || ''}: ${warnings.join(' ')}` });
    return { ...result, content: [{ type: 'text', text: JSON.stringify(value) }] };
  }

  /**
   * Before play stops: finish a running recording. stop() calls
   * video_capture { is_start: false } on that Studio.
   * @param {Target} target @param {() => Promise<ToolResult>} stop
   */
  async function beforePlayStop(target, stop) {
    if (!recording.has(target.fullId)) return;
    let result;
    try { result = await stop(); } catch (e) {
      recording.delete(target.fullId);
      activity.event({ type: 'recording', machine: target.machine, studio: target.fullId, message: `could not stop video_capture before play stopped: ${errorText(e)}` });
      return;
    }
    const collected = await collect(target, result);
    if (!collected?.isError) {
      stoppedByPlay.set(target.fullId, collected);
      activity.decide({ constant: 'capture.RECORDINGS_COPY_TO_HUB', action: 'other', machine: target.machine, studio: target.fullId, summary: `Stopped the recording on ${target.fullId} before play stopped, and kept its result`, agentText: RECORDINGS_STOPPED_BY_PLAY_TEXT });
    }
  }

  /** The agent's own stop after play already stopped the recording, or null. @param {string} fullId @returns {ToolResult|null} */
  function takeStoppedByPlay(fullId) {
    const kept = stoppedByPlay.get(fullId);
    if (!kept) return null;
    stoppedByPlay.delete(fullId);
    return { ...kept, content: [...(kept.content ?? []), { type: 'text', text: RECORDINGS_STOPPED_BY_PLAY_TEXT }] };
  }

  /** Deletes copies older than data.recordings.keepDays (0 keeps them forever). */
  function sweep() {
    const keepDays = /** @type {number} */ (rules.get('data.recordings.keepDays'));
    if (!(keepDays > 0)) return [];
    const cutoff = now() - keepDays * DAY_MS;
    /** @type {string[]} */
    const gone = [];
    let names = [];
    try { names = fs.readdirSync(dir); } catch { return gone; }
    for (const name of names) {
      const file = path.join(dir, name);
      try { if (fs.statSync(file).mtimeMs < cutoff) { fs.rmSync(file, { recursive: true, force: true }); gone.push(file); } } catch { /* gone already */ }
    }
    if (gone.length) activity.decide({ rule: 'data.recordings.keepDays', action: 'other', summary: `Deleted ${gone.length} recording${gone.length === 1 ? '' : 's'} older than ${keepDays} days`, detail: { count: gone.length, keepDays } });
    return gone;
  }

  function start() {
    fs.mkdirSync(dir, { recursive: true });
    sweep();
    if (sweeper) return;
    sweeper = setInterval(sweep, DATA_RECORDINGS_SWEEP_MS);
    sweeper.unref?.();
  }

  function stop() {
    if (sweeper) clearInterval(sweeper);
    sweeper = null;
  }

  function summary() {
    return {
      dir,
      active: [...recording.entries()].map(([id, rec]) => ({ target_studio_id: id, started_at: new Date(rec.startedAt).toISOString(), elapsed_seconds: Math.round((now() - rec.startedAt) / 1000) })),
    };
  }

  return {
    dir, started, collect, beforePlayStop, takeStoppedByPlay, sweep, start, stop, summary, activeOn, beforeStart, startFailed, holdPlayStart, playStartDone,
  };
}
