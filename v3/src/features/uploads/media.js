// Header-level probing for every file type Roblox Open Cloud accepts, so an
// approval card can state the facts that decide whether an upload is a good
// idea: real dimensions against the 8000x8000 cap, real duration against the
// 7-minute audio / 5-minute video caps, and the byte size against the 20 MB
// multipart ceiling. Nothing here shells out or decodes a full file.
// Ported from v2 lib/assets/media.js; the limits are constants in
// src/constants/uploads.js.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  UPLOADS_LIMITS_ANIMATION_EXTENSIONS, UPLOADS_LIMITS_AUDIO_EXTENSIONS, UPLOADS_LIMITS_AUDIO_MAX_SECONDS, UPLOADS_LIMITS_IMAGE_EXTENSIONS,
  UPLOADS_LIMITS_IMAGE_MAX_PIXELS, UPLOADS_LIMITS_MAX_MB, UPLOADS_LIMITS_MODEL_EXTENSIONS, UPLOADS_LIMITS_OVER_SIZE, UPLOADS_LIMITS_UNREADABLE_HEADER,
  UPLOADS_LIMITS_VIDEO_EXTENSIONS, UPLOADS_LIMITS_VIDEO_MAX_HEIGHT, UPLOADS_LIMITS_VIDEO_MAX_SECONDS, UPLOADS_LIMITS_VIDEO_MAX_WIDTH,
} from "../../constants/uploads.js";

const MB = 1024 * 1024; // not-a-rule: bytes in a megabyte
export const ASSET_LIMITS = {
  Image: { extensions: UPLOADS_LIMITS_IMAGE_EXTENSIONS, maxBytes: UPLOADS_LIMITS_MAX_MB * MB, maxPixels: UPLOADS_LIMITS_IMAGE_MAX_PIXELS },
  Audio: { extensions: UPLOADS_LIMITS_AUDIO_EXTENSIONS, maxBytes: UPLOADS_LIMITS_MAX_MB * MB, maxSeconds: UPLOADS_LIMITS_AUDIO_MAX_SECONDS },
  Video: { extensions: UPLOADS_LIMITS_VIDEO_EXTENSIONS, maxBytes: UPLOADS_LIMITS_MAX_MB * MB, maxSeconds: UPLOADS_LIMITS_VIDEO_MAX_SECONDS, maxWidth: UPLOADS_LIMITS_VIDEO_MAX_WIDTH, maxHeight: UPLOADS_LIMITS_VIDEO_MAX_HEIGHT },
  Model: { extensions: UPLOADS_LIMITS_MODEL_EXTENSIONS, maxBytes: UPLOADS_LIMITS_MAX_MB * MB },
  Animation: { extensions: UPLOADS_LIMITS_ANIMATION_EXTENSIONS, maxBytes: UPLOADS_LIMITS_MAX_MB * MB },
};

const MIME = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".bmp": "image/bmp", ".tga": "image/x-tga",
  ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".wav": "audio/wav", ".flac": "audio/flac",
  ".mp4": "video/mp4", ".mov": "video/quicktime",
  ".fbx": "model/fbx", ".gltf": "model/gltf+json", ".glb": "model/gltf-binary",
  ".rbxm": "model/x-rbxm", ".rbxmx": "model/x-rbxmx",
};

// Types the browser can render inline in an approval card.
const PREVIEWABLE = new Set([".png", ".jpg", ".jpeg", ".bmp", ".mp3", ".ogg", ".wav", ".flac", ".mp4", ".mov"]);

export const mimeFor = (file) => MIME[path.extname(file).toLowerCase()] || "application/octet-stream";
export const canPreview = (file) => PREVIEWABLE.has(path.extname(file).toLowerCase());

export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`; // not-a-rule: file format fact
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`; // not-a-rule: file format fact
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)} MB`; // not-a-rule: file format fact
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds)) return null;
  const whole = Math.floor(seconds);
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  const fraction = seconds - whole;
  return `${minutes}:${String(rest).padStart(2, "0")}${fraction >= 0.05 ? `.${Math.round(fraction * 10)}` : ""}`; // not-a-rule: file format fact
}

export function hashFile(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

// ---------------------------------------------------------------- file reads

function readAt(fd, length, position) {
  const buffer = Buffer.alloc(length);
  const read = fs.readSync(fd, buffer, 0, length, position);
  return read === length ? buffer : buffer.subarray(0, read);
}

// ---------------------------------------------------------------- image size

function pngSize(head) {
  if (head.length < 24 || head.readUInt32BE(0) !== 0x89504e47) return null; // not-a-rule: file format fact
  if (head.toString("latin1", 12, 16) !== "IHDR") return null; // not-a-rule: file format fact
  return { width: head.readUInt32BE(16), height: head.readUInt32BE(20) }; // not-a-rule: file format fact
}

function jpegSize(fd, size) {
  const head = readAt(fd, 2, 0);
  if (head.length < 2 || head[0] !== 0xff || head[1] !== 0xd8) return null; // not-a-rule: file format fact

  let position = 2;
  while (position < size - 8) { // not-a-rule: file format fact
    const marker = readAt(fd, 4, position); // not-a-rule: file format fact
    if (marker.length < 4 || marker[0] !== 0xff) return null; // not-a-rule: file format fact
    const code = marker[1];
    // Standalone markers carry no payload length.
    if (code === 0xd8 || code === 0x01 || (code >= 0xd0 && code <= 0xd7)) { position += 2; continue; } // not-a-rule: file format fact
    const length = marker.readUInt16BE(2);
    const isStartOfFrame = (code >= 0xc0 && code <= 0xc3) || (code >= 0xc5 && code <= 0xc7) || // not-a-rule: file format fact
      (code >= 0xc9 && code <= 0xcb) || (code >= 0xcd && code <= 0xcf); // not-a-rule: file format fact
    if (isStartOfFrame) {
      const frame = readAt(fd, 9, position); // not-a-rule: file format fact
      if (frame.length < 9) return null; // not-a-rule: file format fact
      return { width: frame.readUInt16BE(7), height: frame.readUInt16BE(5) }; // not-a-rule: file format fact
    }
    if (length < 2) return null;
    position += 2 + length;
  }
  return null;
}

function bmpSize(head) {
  if (head.length < 26 || head.toString("latin1", 0, 2) !== "BM") return null; // not-a-rule: file format fact
  const headerSize = head.readUInt32LE(14); // not-a-rule: file format fact
  if (headerSize === 12) return { width: head.readUInt16LE(18), height: head.readUInt16LE(20) }; // not-a-rule: file format fact
  return { width: Math.abs(head.readInt32LE(18)), height: Math.abs(head.readInt32LE(22)) }; // not-a-rule: file format fact
}

// TGA has no magic number, so validate the fields that must be in range.
function tgaSize(head) {
  if (head.length < 18) return null; // not-a-rule: file format fact
  const imageType = head[2];
  const depth = head[16]; // not-a-rule: file format fact
  if (![0, 1, 2, 3, 9, 10, 11].includes(imageType)) return null; // not-a-rule: file format fact
  if (![8, 15, 16, 24, 32].includes(depth)) return null; // not-a-rule: file format fact
  const width = head.readUInt16LE(12); // not-a-rule: file format fact
  const height = head.readUInt16LE(14); // not-a-rule: file format fact
  return width && height ? { width, height } : null;
}

// ---------------------------------------------------------------- audio size

function wavInfo(fd, size) {
  const head = readAt(fd, 12, 0); // not-a-rule: file format fact
  if (head.length < 12 || head.toString("latin1", 0, 4) !== "RIFF" || head.toString("latin1", 8, 12) !== "WAVE") return null; // not-a-rule: file format fact

  let position = 12; // not-a-rule: file format fact
  let format = null;
  while (position + 8 <= size) { // not-a-rule: file format fact
    const header = readAt(fd, 8, position); // not-a-rule: file format fact
    if (header.length < 8) break; // not-a-rule: file format fact
    const id = header.toString("latin1", 0, 4); // not-a-rule: file format fact
    const length = header.readUInt32LE(4); // not-a-rule: file format fact
    if (id === "fmt ") {
      const chunk = readAt(fd, Math.min(length, 16), position + 8); // not-a-rule: file format fact
      if (chunk.length >= 16) { // not-a-rule: file format fact
        format = {
          channels: chunk.readUInt16LE(2),
          sampleRate: chunk.readUInt32LE(4), // not-a-rule: file format fact
          byteRate: chunk.readUInt32LE(8), // not-a-rule: file format fact
          bitsPerSample: chunk.readUInt16LE(14), // not-a-rule: file format fact
        };
      }
    } else if (id === "data" && format?.byteRate) {
      return {
        durationSeconds: length / format.byteRate,
        sampleRate: format.sampleRate,
        channels: format.channels,
        bitrateKbps: Math.round((format.byteRate * 8) / 1000), // not-a-rule: file format fact
        codec: `PCM ${format.bitsPerSample}-bit`,
      };
    }
    position += 8 + length + (length % 2); // not-a-rule: file format fact
  }
  return format ? { sampleRate: format.sampleRate, channels: format.channels, codec: "PCM" } : null;
}

function flacInfo(fd) {
  const head = readAt(fd, 42, 0); // not-a-rule: file format fact
  if (head.length < 42 || head.toString("latin1", 0, 4) !== "fLaC") return null; // not-a-rule: file format fact
  // STREAMINFO payload starts at 8: 20 bits sample rate, 3 bits channels-1,
  // 5 bits bits-per-sample-1, then 36 bits of total sample count.
  const info = head.subarray(8); // not-a-rule: file format fact
  const sampleRate = (info[10] << 12) | (info[11] << 4) | (info[12] >> 4); // not-a-rule: file format fact
  const channels = ((info[12] >> 1) & 0x07) + 1; // not-a-rule: file format fact
  const bitsPerSample = (((info[12] & 0x01) << 4) | (info[13] >> 4)) + 1; // not-a-rule: file format fact
  const totalSamples = (info[13] & 0x0f) * 2 ** 32 + info.readUInt32BE(14); // not-a-rule: file format fact
  if (!sampleRate) return null;
  return {
    durationSeconds: totalSamples ? totalSamples / sampleRate : undefined,
    sampleRate,
    channels,
    codec: `FLAC ${bitsPerSample}-bit`,
  };
}

function oggInfo(fd, size) {
  const head = readAt(fd, 64, 0); // not-a-rule: file format fact
  if (head.length < 32 || head.toString("latin1", 0, 4) !== "OggS") return null; // not-a-rule: file format fact

  const body = head.subarray(27 + head[26]); // not-a-rule: file format fact
  let sampleRate = 0;
  let channels = 0;
  let codec = "Ogg";
  if (body.toString("latin1", 1, 7) === "vorbis") { // not-a-rule: file format fact
    codec = "Vorbis";
    channels = body[11]; // not-a-rule: file format fact
    sampleRate = body.readUInt32LE(12); // not-a-rule: file format fact
  } else if (body.toString("latin1", 0, 8) === "OpusHead") { // not-a-rule: file format fact
    codec = "Opus";
    channels = body[9]; // not-a-rule: file format fact
    sampleRate = 48000; // Opus granule positions are always at 48 kHz. // not-a-rule: file format fact
  }
  if (!sampleRate) return null;

  // The last page's granule position is the total sample count.
  const tailLength = Math.min(size, 65536); // not-a-rule: file format fact
  const tail = readAt(fd, tailLength, size - tailLength);
  for (let index = tail.length - 27; index >= 0; index -= 1) { // not-a-rule: file format fact
    if (tail.toString("latin1", index, index + 4) === "OggS") { // not-a-rule: file format fact
      const granule = Number(tail.readBigUInt64LE(index + 6)); // not-a-rule: file format fact
      return { durationSeconds: granule / sampleRate, sampleRate, channels, codec };
    }
  }
  return { sampleRate, channels, codec };
}

const MP3_BITRATES = {
  1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], // not-a-rule: file format fact
  2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160], // not-a-rule: file format fact
};
const MP3_RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] }; // not-a-rule: file format fact

function mp3Info(fd, size) {
  let start = 0;
  const id3 = readAt(fd, 10, 0); // not-a-rule: file format fact
  if (id3.length === 10 && id3.toString("latin1", 0, 3) === "ID3") { // not-a-rule: file format fact
    // ID3v2 sizes are syncsafe: seven bits per byte.
    start = 10 + ((id3[6] & 0x7f) << 21 | (id3[7] & 0x7f) << 14 | (id3[8] & 0x7f) << 7 | (id3[9] & 0x7f)); // not-a-rule: file format fact
  }

  const window = readAt(fd, Math.min(65536, size - start), start); // not-a-rule: file format fact
  for (let index = 0; index + 4 <= window.length; index += 1) { // not-a-rule: file format fact
    if (window[index] !== 0xff || (window[index + 1] & 0xe0) !== 0xe0) continue; // not-a-rule: file format fact

    const versionBits = (window[index + 1] >> 3) & 0x03; // not-a-rule: file format fact
    const layerBits = (window[index + 1] >> 1) & 0x03; // not-a-rule: file format fact
    const bitrateIndex = (window[index + 2] >> 4) & 0x0f; // not-a-rule: file format fact
    const rateIndex = (window[index + 2] >> 2) & 0x03; // not-a-rule: file format fact
    if (versionBits === 1 || layerBits !== 1 || bitrateIndex === 0 || bitrateIndex === 15 || rateIndex === 3) continue; // not-a-rule: file format fact

    const isVersion1 = versionBits === 3; // not-a-rule: file format fact
    const sampleRate = MP3_RATES[versionBits][rateIndex];
    const bitrateKbps = MP3_BITRATES[isVersion1 ? 1 : 2][bitrateIndex];
    const samplesPerFrame = isVersion1 ? 1152 : 576; // not-a-rule: file format fact
    const isMono = ((window[index + 3] >> 6) & 0x03) === 3; // not-a-rule: file format fact
    const audioBytes = size - start - index;

    // A Xing/Info or VBRI header gives an exact frame count; without one a
    // constant-bitrate estimate is the best available.
    let frames = 0;
    const tagOffset = index + 4 + (isVersion1 ? (isMono ? 17 : 32) : (isMono ? 9 : 17)); // not-a-rule: file format fact
    const tag = window.toString("latin1", tagOffset, tagOffset + 4); // not-a-rule: file format fact
    if (tag === "Xing" || tag === "Info") {
      const flags = window.readUInt32BE(tagOffset + 4); // not-a-rule: file format fact
      if (flags & 0x01) frames = window.readUInt32BE(tagOffset + 8); // not-a-rule: file format fact
    } else if (window.toString("latin1", index + 36, index + 40) === "VBRI") { // not-a-rule: file format fact
      frames = window.readUInt32BE(index + 50); // not-a-rule: file format fact
    }

    const durationSeconds = frames
      ? (frames * samplesPerFrame) / sampleRate
      : (audioBytes * 8) / (bitrateKbps * 1000); // not-a-rule: file format fact

    return {
      durationSeconds,
      sampleRate,
      channels: isMono ? 1 : 2,
      bitrateKbps,
      codec: `MP3 (MPEG${isVersion1 ? 1 : 2} Layer III)`,
      estimated: !frames,
    };
  }
  return null;
}

// ---------------------------------------------------------------- video size

// Walks the ISO base media atom tree far enough to find mvhd (duration) and
// the first tkhd carrying a non-zero display size.
function mp4Info(fd, size) {
  const result = {};

  const walk = (start, end, depth) => {
    let position = start;
    while (position + 8 <= end && depth < 6) { // not-a-rule: file format fact
      const header = readAt(fd, 16, position); // not-a-rule: file format fact
      if (header.length < 8) return; // not-a-rule: file format fact
      let length = header.readUInt32BE(0);
      const type = header.toString("latin1", 4, 8); // not-a-rule: file format fact
      let payload = position + 8; // not-a-rule: file format fact
      if (length === 1) {
        if (header.length < 16) return; // not-a-rule: file format fact
        length = Number(header.readBigUInt64BE(8)); // not-a-rule: file format fact
        payload = position + 16; // not-a-rule: file format fact
      } else if (length === 0) {
        length = end - position;
      }
      if (length < 8) return; // not-a-rule: file format fact
      const finish = Math.min(position + length, end);

      if (type === "moov" || type === "trak" || type === "mdia") {
        walk(payload, finish, depth + 1);
      } else if (type === "mvhd") {
        const box = readAt(fd, 32, payload); // not-a-rule: file format fact
        if (box.length >= 32) { // not-a-rule: file format fact
          const version = box[0];
          const timescale = version === 1 ? box.readUInt32BE(20) : box.readUInt32BE(12); // not-a-rule: file format fact
          const duration = version === 1 ? Number(box.readBigUInt64BE(24)) : box.readUInt32BE(16); // not-a-rule: file format fact
          if (timescale) result.durationSeconds = duration / timescale;
        }
      } else if (type === "tkhd" && !result.width) {
        // Display width/height are the final two 16.16 fixed-point fields.
        const box = readAt(fd, finish - payload, payload);
        if (box.length >= 8) { // not-a-rule: file format fact
          const width = box.readUInt32BE(box.length - 8) / 65536; // not-a-rule: file format fact
          const height = box.readUInt32BE(box.length - 4) / 65536; // not-a-rule: file format fact
          if (width && height) { result.width = Math.round(width); result.height = Math.round(height); }
        }
      }
      position += length;
    }
  };

  walk(0, size, 0);
  return result.durationSeconds || result.width ? { ...result, codec: "ISO base media" } : null;
}

// ---------------------------------------------------------------------- probe

// Returns everything known about a file plus warnings that belong on the card.
export async function probeFile(filePath, assetType) {
  const resolved = path.resolve(filePath);
  let stat;
  try {
    stat = fs.statSync(resolved);
  } catch {
    throw new Error(`File not found: ${resolved}`);
  }
  if (!stat.isFile()) throw new Error(`Not a file: ${resolved}`);

  const extension = path.extname(resolved).toLowerCase();
  const limits = ASSET_LIMITS[assetType];
  if (limits && !limits.extensions.includes(extension)) {
    throw new Error(`${assetType} uploads accept ${limits.extensions.join(", ")} - got '${extension || "no extension"}'.`);
  }

  const info = {
    path: resolved,
    name: path.basename(resolved),
    extension,
    mimeType: mimeFor(resolved),
    bytes: stat.size,
    bytesLabel: formatBytes(stat.size),
    modified: stat.mtime.toISOString(),
    previewable: canPreview(resolved),
    warnings: [],
    // The subset of warnings that make the upload impossible rather than
    // merely questionable. These stop the request being approved at all.
    blocking: [],
  };

  const fd = fs.openSync(resolved, "r");
  try {
    const head = readAt(fd, 64, 0); // not-a-rule: file format fact
    let probed = null;
    if (extension === ".png") probed = pngSize(head);
    else if (extension === ".jpg" || extension === ".jpeg") probed = jpegSize(fd, stat.size);
    else if (extension === ".bmp") probed = bmpSize(head);
    else if (extension === ".tga") probed = tgaSize(head);
    else if (extension === ".wav") probed = wavInfo(fd, stat.size);
    else if (extension === ".flac") probed = flacInfo(fd);
    else if (extension === ".ogg") probed = oggInfo(fd, stat.size);
    else if (extension === ".mp3") probed = mp3Info(fd, stat.size);
    else if (extension === ".mp4" || extension === ".mov") probed = mp4Info(fd, stat.size);
    Object.assign(info, probed || {});
    if (!probed && ["Image", "Audio", "Video"].includes(assetType)) {
      const text = `Could not read a ${extension} header - the file may be corrupt or misnamed. Roblox will reject it if so.`;
      info.warnings.push(text);
      if (UPLOADS_LIMITS_UNREADABLE_HEADER === "block") info.blocking.push(text);
    }
  } finally {
    fs.closeSync(fd);
  }

  if (info.durationSeconds) info.durationLabel = formatDuration(info.durationSeconds);
  info.hash = await hashFile(resolved);

  // Roblox documents a 20 MB ceiling on Create Asset, but it has accepted files
  // over it in practice - a 20.87 MB audio uploaded fine. So this is a warning
  // about a documented limit, not a prediction of failure, and it does not stop
  // you approving. Say what is known and let the upload be the judge.
  if (limits?.maxBytes && stat.size > limits.maxBytes) {
    const text = `${info.bytesLabel} is over Roblox's documented ${formatBytes(limits.maxBytes)} upload limit. Slightly larger files have gone through, so this may still work - but it can be rejected.`;
    info.warnings.push(text);
    if (UPLOADS_LIMITS_OVER_SIZE === "block") info.blocking.push(text);
  }

  // These are the ones Roblox states plainly and does enforce, so approving
  // would only burn a request.
  const blocker = (text) => { info.warnings.push(text); info.blocking.push(text); };

  if (limits?.maxPixels && info.width && (info.width > limits.maxPixels || info.height > limits.maxPixels)) {
    blocker(`${info.width}x${info.height} exceeds the ${limits.maxPixels}x${limits.maxPixels} image limit.`);
  }
  if (limits?.maxSeconds && info.durationSeconds > limits.maxSeconds) {
    blocker(`${info.durationLabel} is over the ${formatDuration(limits.maxSeconds)} limit for ${assetType.toLowerCase()}.`);
  }
  if (limits?.maxWidth && info.width && (info.width > limits.maxWidth || info.height > limits.maxHeight)) {
    blocker(`${info.width}x${info.height} exceeds the ${limits.maxWidth}x${limits.maxHeight} video limit.`);
  }
  if (info.estimated) {
    info.warnings.push("Duration is estimated from the bitrate - this MP3 has no Xing/VBRI header.");
  }

  return info;
}
