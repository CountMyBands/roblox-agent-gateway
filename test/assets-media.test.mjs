import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { encode } from "../lib/assets/png.js";
import { formatBytes, formatDuration, probeFile } from "../lib/assets/media.js";

const DIRECTORY = fs.mkdtempSync(path.join(os.tmpdir(), "rbx-media-"));
const write = (name, buffer) => {
  const file = path.join(DIRECTORY, name);
  fs.writeFileSync(file, buffer);
  return file;
};

const png = (width, height) => encode({ width, height, data: Buffer.alloc(width * height * 4, 0x80) });

function jpeg(width, height) {
  const frame = Buffer.alloc(19);
  frame.writeUInt16BE(0xffc0, 0);
  frame.writeUInt16BE(17, 2);
  frame[4] = 8;
  frame.writeUInt16BE(height, 5);
  frame.writeUInt16BE(width, 7);
  frame[9] = 3;
  return Buffer.concat([Buffer.from([0xff, 0xd8]), frame, Buffer.from([0xff, 0xd9])]);
}

function bmp(width, height) {
  const buffer = Buffer.alloc(54);
  buffer.write("BM", 0, "latin1");
  buffer.writeUInt32LE(40, 14);
  buffer.writeInt32LE(width, 18);
  buffer.writeInt32LE(-height, 22); // Top-down bitmaps store a negative height.
  return buffer;
}

function tga(width, height) {
  const buffer = Buffer.alloc(18);
  buffer[2] = 2;   // uncompressed true-colour
  buffer.writeUInt16LE(width, 12);
  buffer.writeUInt16LE(height, 14);
  buffer[16] = 24; // bits per pixel
  return buffer;
}

// One second of 8 kHz 8-bit mono PCM.
function wav() {
  const samples = 8000;
  const buffer = Buffer.alloc(44 + samples);
  buffer.write("RIFF", 0, "latin1");
  buffer.writeUInt32LE(36 + samples, 4);
  buffer.write("WAVEfmt ", 8, "latin1");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);      // PCM
  buffer.writeUInt16LE(1, 22);      // mono
  buffer.writeUInt32LE(8000, 24);   // sample rate
  buffer.writeUInt32LE(8000, 28);   // byte rate
  buffer.writeUInt16LE(1, 32);
  buffer.writeUInt16LE(8, 34);      // bits per sample
  buffer.write("data", 36, "latin1");
  buffer.writeUInt32LE(samples, 40);
  return buffer;
}

// STREAMINFO for 44.1 kHz stereo 16-bit, exactly 44100 samples.
function flac() {
  const info = Buffer.alloc(34);
  info[10] = 0x0a;
  info[11] = 0xc4;
  info[12] = 0x42; // rate low nibble | channels-1 | bps high bit
  info[13] = 0xf0; // bps low nibble | total-sample high bits
  info.writeUInt32BE(44100, 14);
  return Buffer.concat([Buffer.from("fLaC", "latin1"), Buffer.from([0x80, 0x00, 0x00, 0x22]), info]);
}

// MPEG1 Layer III, 128 kbps, 44.1 kHz stereo, with a Xing frame count.
function mp3() {
  const buffer = Buffer.alloc(1000);
  buffer[0] = 0xff;
  buffer[1] = 0xfb;
  buffer[2] = 0x90;
  buffer[3] = 0x00;
  buffer.write("Xing", 36, "latin1");
  buffer.writeUInt32BE(1, 40);   // flags: frame count present
  buffer.writeUInt32BE(38, 44);  // frames
  return buffer;
}

// ftyp + moov/mvhd with timescale 1000 and duration 2500 (2.5s).
function mp4() {
  const mvhdPayload = Buffer.alloc(100);
  mvhdPayload.writeUInt32BE(1000, 12);
  mvhdPayload.writeUInt32BE(2500, 16);
  const box = (type, payload) => {
    const header = Buffer.alloc(8);
    header.writeUInt32BE(payload.length + 8, 0);
    header.write(type, 4, "latin1");
    return Buffer.concat([header, payload]);
  };
  return Buffer.concat([box("ftyp", Buffer.alloc(16)), box("moov", box("mvhd", mvhdPayload))]);
}

test("reads dimensions from every image format Roblox accepts", async () => {
  for (const [name, buffer, width, height] of [
    ["a.png", png(64, 48), 64, 48],
    ["a.jpg", jpeg(320, 240), 320, 240],
    ["a.bmp", bmp(128, 96), 128, 96],
    ["a.tga", tga(200, 100), 200, 100],
  ]) {
    const probed = await probeFile(write(name, buffer), "Image");
    assert.equal(probed.width, width, name);
    assert.equal(probed.height, height, name);
    assert.equal(probed.hash.length, 64, `${name} should be hashed`);
  }
});

test("reads duration and codec details from audio", async () => {
  const wave = await probeFile(write("a.wav", wav()), "Audio");
  assert.equal(Math.round(wave.durationSeconds), 1);
  assert.equal(wave.sampleRate, 8000);
  assert.equal(wave.channels, 1);

  const lossless = await probeFile(write("a.flac", flac()), "Audio");
  assert.equal(Math.round(lossless.durationSeconds), 1);
  assert.equal(lossless.sampleRate, 44100);
  assert.equal(lossless.channels, 2);

  const lossy = await probeFile(write("a.mp3", mp3()), "Audio");
  assert.ok(Math.abs(lossy.durationSeconds - (38 * 1152) / 44100) < 0.01);
  assert.equal(lossy.bitrateKbps, 128);
  assert.equal(lossy.estimated, false, "a Xing header means the duration is exact, not estimated");
});

test("reads duration from an ISO base media video", async () => {
  const video = await probeFile(write("a.mp4", mp4()), "Video");
  assert.equal(video.durationSeconds, 2.5);
});

test("refuses a file whose extension the asset type does not accept", async () => {
  const file = write("wrong.png", png(8, 8));
  await assert.rejects(() => probeFile(file, "Audio"), /Audio uploads accept/);
});

test("oversized images are flagged rather than silently sent to Roblox", async () => {
  const probed = await probeFile(write("huge.bmp", bmp(9000, 9000)), "Image");
  assert.match(probed.warnings.join(" "), /exceeds the 8000x8000/);
});

test("an unreadable header produces a warning, not a crash", async () => {
  const probed = await probeFile(write("junk.png", Buffer.alloc(40, 7)), "Image");
  assert.match(probed.warnings.join(" "), /Could not read a \.png header/);
});

test("human-readable formatting", () => {
  assert.equal(formatBytes(900), "900 B");
  assert.equal(formatBytes(2048), "2.0 KB");
  assert.equal(formatBytes(5 * 1024 * 1024), "5.00 MB");
  assert.equal(formatDuration(65), "1:05");
  assert.equal(formatDuration(420), "7:00");
});
