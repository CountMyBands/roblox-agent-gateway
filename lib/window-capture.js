// Turning a recording of a whole Studio window into a video of its 3D
// viewport only. Studio's own CaptureService stopped handing back videos in
// Studio 0.745 (StartVideoCaptureAsync answers Success, writes the file, never
// calls back, then deletes it), so the gateway records the window itself
// (lib/place-hosts.js startWindowRecording) and crops it here:
//
//   1. Right after the window recording starts, the gateway covers the
//      playtest's viewport with a solid magenta overlay for under a second
//      (MARKER_LUAU, run in the Client datamodel).
//   2. Here, ffmpeg decodes the first seconds small to find when the marker
//      was up, then one full-size frame from that moment; the magenta
//      rectangle in it is exactly the viewport, wherever the user's panels
//      are and whatever the display scale.
//   3. The final MP4 starts after the marker, cropped to that rectangle:
//      H.264, yuv420p, constant 30 fps, faststart.
//
// Everything that reads pixels is a pure function over PPM frames so it can
// be tested without ffmpeg.

import { spawn } from "node:child_process";

export const MARKER_LUAU = String.raw`--[[gateway:video-marker]]
local Players = game:GetService("Players")
local gui = Instance.new("ScreenGui")
gui.Name = "RAGRecordingMarker"
gui.IgnoreGuiInset = true
gui.ResetOnSpawn = false
gui.DisplayOrder = 2147483647
pcall(function() gui.ScreenInsets = Enum.ScreenInsets.None end)
local frame = Instance.new("Frame")
frame.Size = UDim2.fromScale(1, 1)
frame.BackgroundColor3 = Color3.fromRGB(255, 0, 255)
frame.BorderSizePixel = 0
frame.Parent = gui
-- CoreGui draws above the game's own UI and the top bar; PlayerGui if not.
if not pcall(function() gui.Parent = game:GetService("CoreGui") end) then
	local player = Players.LocalPlayer
	gui.Parent = player and player:FindFirstChildOfClass("PlayerGui")
end
task.delay(__SECONDS__, function() gui:Destroy() end)
return game:GetService("HttpService"):JSONEncode({ shown = gui.Parent and gui.Parent.Name or "nowhere" })
`;
export const MARKER_SECONDS = 0.8;

// How a marker pixel looks after H.264: strongly red and blue, little green.
const isMagenta = (r, g, b) => r > 170 && b > 170 && g < 110;

// "P6\n<w> <h>\n255\n" + RGB bytes, one or more frames back to back.
export function parsePpmFrames(buffer) {
  const frames = [];
  let offset = 0;
  while (offset < buffer.length) {
    const fields = [];
    let i = offset;
    while (fields.length < 4 && i < buffer.length) {
      while (i < buffer.length && /\s/.test(String.fromCharCode(buffer[i]))) i++;
      if (buffer[i] === 0x23) { while (i < buffer.length && buffer[i] !== 0x0a) i++; continue; } // # comment
      const start = i;
      while (i < buffer.length && !/\s/.test(String.fromCharCode(buffer[i]))) i++;
      fields.push(buffer.toString("ascii", start, i));
    }
    if (fields.length < 4 || fields[0] !== "P6") break;
    const [width, height, max] = fields.slice(1).map(Number);
    if (!(width > 0 && height > 0 && max === 255)) break;
    i++; // the single whitespace byte after maxval
    const size = width * height * 3;
    if (i + size > buffer.length) break;
    frames.push({ width, height, data: buffer.subarray(i, i + size) });
    offset = i + size;
  }
  return frames;
}

export function magentaFraction(frame) {
  const { width, height, data } = frame;
  let hits = 0;
  for (let p = 0; p < width * height * 3; p += 3) if (isMagenta(data[p], data[p + 1], data[p + 2])) hits++;
  return hits / (width * height);
}

// The first run of frames with the marker up, as [startIndex, endIndex]. The
// marker covers the whole viewport, a big share of the window, so it is
// measured against the most magenta frame: a game with some magenta of its
// own does not count as the marker.
export function markerSpan(fractions, minPeak = 0.1) {
  const peak = Math.max(0, ...fractions);
  if (peak < minPeak) return null;
  const threshold = peak * 0.6;
  let start = -1;
  for (let i = 0; i < fractions.length; i++) {
    if (fractions[i] >= threshold) { if (start < 0) start = i; }
    else if (start >= 0) return [start, i - 1];
  }
  return start >= 0 ? [start, fractions.length - 1] : null;
}

// The longest stretch of indices whose count reaches minCount.
function longestRun(counts, minCount) {
  let best = null;
  let start = -1;
  for (let i = 0; i <= counts.length; i++) {
    if (i < counts.length && counts[i] >= minCount) { if (start < 0) start = i; continue; }
    if (start >= 0 && (!best || i - start > best[1] - best[0] + 1)) best = [start, i - 1];
    start = -1;
  }
  return best;
}

// The magenta rectangle in one frame: { x, y, width, height } with even
// sizes for H.264, or null. Rows and columns count as inside when at least
// half as magenta as the most magenta one, so Studio's top-bar buttons drawn
// over the marker do not cut it short.
export function viewportBox(frame) {
  const { width, height, data } = frame;
  const rows = new Array(height).fill(0);
  const cols = new Array(width).fill(0);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 3;
      if (isMagenta(data[p], data[p + 1], data[p + 2])) { rows[y]++; cols[x]++; }
    }
  }
  const maxRow = Math.max(...rows);
  const maxCol = Math.max(...cols);
  if (maxRow < 16 || maxCol < 16) return null;
  const ys = longestRun(rows, maxRow * 0.5);
  const xs = longestRun(cols, maxCol * 0.5);
  if (!ys || !xs) return null;
  const box = { x: xs[0], y: ys[0], width: (xs[1] - xs[0] + 1) & ~1, height: (ys[1] - ys[0] + 1) & ~1 };
  return box.width >= 64 && box.height >= 64 ? box : null;
}

function run(ffmpeg, args, { maxBuffer = 512 * 1024 * 1024, timeoutMs = 10 * 60_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    const chunks = [];
    let size = 0;
    let stderr = "";
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.on("data", (chunk) => { size += chunk.length; if (size <= maxBuffer) chunks.push(chunk); });
    child.stderr.on("data", (chunk) => { stderr = (stderr + chunk).slice(-8000); });
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve({ stdout: Buffer.concat(chunks), stderr });
      else reject(new Error(`ffmpeg exited with ${code}: ${stderr.trim().split(/\r?\n/).slice(-3).join(" ")}`));
    });
  });
}

const PROBE_FPS = 10;
const PROBE_SECONDS = 10;

// Find the marker in a window recording: when it was up, and where.
export async function findViewport(ffmpeg, input) {
  const probe = await run(ffmpeg, ["-hide_banner", "-loglevel", "error", "-t", String(PROBE_SECONDS), "-i", input,
    "-vf", `fps=${PROBE_FPS},scale=192:120`, "-f", "image2pipe", "-c:v", "ppm", "-"]);
  const small = parsePpmFrames(probe.stdout);
  const span = markerSpan(small.map(magentaFraction));
  if (!span) return { found: false, frames: small.length };
  const middle = ((span[0] + span[1] + 1) / 2) / PROBE_FPS;
  const full = await run(ffmpeg, ["-hide_banner", "-loglevel", "error", "-ss", middle.toFixed(3), "-i", input, "-frames:v", "1", "-f", "image2pipe", "-c:v", "ppm", "-"]);
  const [frame] = parsePpmFrames(full.stdout);
  const box = frame ? viewportBox(frame) : null;
  if (!box) return { found: false, frames: small.length };
  return {
    found: true,
    box,
    window: { width: frame.width, height: frame.height },
    markerStart: span[0] / PROBE_FPS,
    // The overlay fades out over a frame or two; start a little after.
    markerEnd: (span[1] + 1) / PROBE_FPS + 0.15,
  };
}

// The final video: from after the marker, cropped to the viewport, at most
// maxWidth wide, constant fps. Without a marker, the whole window, untrimmed.
export async function finishWindowVideo(ffmpeg, input, output, { fps = 30, maxWidth = 1920, crf = 20 } = {}) {
  const viewport = await findViewport(ffmpeg, input);
  const filters = [];
  if (viewport.found) filters.push(`crop=${viewport.box.width}:${viewport.box.height}:${viewport.box.x}:${viewport.box.y}`);
  filters.push(`scale='min(${maxWidth},iw)':-2:flags=lanczos`, `fps=${fps}`, "format=yuv420p");
  const args = ["-hide_banner", "-loglevel", "error", "-y"];
  if (viewport.found) args.push("-ss", viewport.markerEnd.toFixed(3));
  args.push("-i", input, "-vf", filters.join(","), "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", String(crf), "-movflags", "+faststart", output);
  await run(ffmpeg, args);
  const info = await videoInfo(ffmpeg, output);
  return { viewport, ...info };
}

// Width, height, fps and duration of a video, from ffmpeg's own banner.
export async function videoInfo(ffmpeg, file) {
  const result = await new Promise((resolve) => {
    const child = spawn(ffmpeg, ["-hide_banner", "-i", file], { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.once("error", () => resolve(""));
    child.once("close", () => resolve(stderr));
  });
  const size = /Video:.*?(\d{2,5})x(\d{2,5})/.exec(result);
  const rate = /(\d+(?:\.\d+)?) fps/.exec(result);
  const duration = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(result);
  return {
    width: size ? Number(size[1]) : null,
    height: size ? Number(size[2]) : null,
    fps: rate ? Number(rate[1]) : null,
    durationSeconds: duration ? Math.round((Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3])) * 100) / 100 : null,
  };
}
