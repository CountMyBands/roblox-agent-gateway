import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { decode, encode, flatten, hasTransparency, visibleLuminance, whiteout } from "../lib/assets/png.js";

const DIRECTORY = fs.mkdtempSync(path.join(os.tmpdir(), "rbx-png-"));

function gradient(width, height) {
  const data = Buffer.alloc(width * height * 4);
  for (let index = 0; index < width * height; index += 1) {
    data[index * 4] = index % 256;
    data[index * 4 + 1] = 40;
    data[index * 4 + 2] = 200;
    data[index * 4 + 3] = index % 2 ? 255 : 90; // Two alpha levels to preserve.
  }
  return { width, height, data };
}

test("encode and decode round-trip pixel-exactly", () => {
  const original = gradient(17, 9);
  const decoded = decode(encode(original));
  assert.equal(decoded.width, 17);
  assert.equal(decoded.height, 9);
  assert.ok(decoded.data.equals(original.data));
});

test("whiteout forces RGB white and preserves alpha", () => {
  const input = path.join(DIRECTORY, "icon.png");
  const output = path.join(DIRECTORY, "icon-white.png");
  const original = gradient(12, 12);
  fs.writeFileSync(input, encode(original));

  const size = whiteout(input, output);
  assert.deepEqual(size, { width: 12, height: 12 });

  const decoded = decode(fs.readFileSync(output));
  for (let index = 0; index < decoded.data.length; index += 4) {
    assert.equal(decoded.data[index], 255);
    assert.equal(decoded.data[index + 1], 255);
    assert.equal(decoded.data[index + 2], 255);
    assert.equal(decoded.data[index + 3], original.data[index + 3], "alpha must survive");
  }
});

test("flatten composites over a backdrop, opaque, and leaves the input alone", () => {
  const data = Buffer.from([
    255, 255, 255, 255,  // opaque white stays white
    255, 255, 255, 0,    // fully transparent becomes the backdrop
    255, 255, 255, 128,  // half-transparent white blends halfway
    10, 20, 30, 255,
  ]);
  const original = { width: 2, height: 2, data: Buffer.from(data) };
  const flat = flatten(original, [80, 80, 80]);
  assert.deepEqual([...flat.data], [
    255, 255, 255, 255,
    80, 80, 80, 255,
    168, 168, 168, 255,
    10, 20, 30, 255,
  ]);
  assert.ok(original.data.equals(data), "the input must not change");
  assert.equal(hasTransparency(original), true);
  assert.equal(hasTransparency(flat), false);
});

test("visible luminance weighs only what is drawn", () => {
  const image = (pixels) => ({ width: pixels.length, height: 1, data: Buffer.from(pixels.flat()) });
  assert.equal(visibleLuminance(image([[255, 255, 255, 255], [0, 0, 0, 0]])), 255, "a transparent black pixel does not darken white art");
  assert.equal(visibleLuminance(image([[0, 0, 0, 255], [255, 255, 255, 0]])), 0);
  assert.equal(visibleLuminance(image([[255, 255, 255, 0]])), null, "nothing drawn");
});

test("a lower deflate level still round-trips", () => {
  const original = gradient(33, 21);
  assert.ok(decode(encode(original, { level: 1 })).data.equals(original.data));
});

test("a non-PNG is rejected with a clear message", () => {
  assert.throws(() => decode(Buffer.from("not a png at all")), /Not a PNG file/);
});
