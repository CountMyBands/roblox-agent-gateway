import assert from "node:assert/strict";
import test from "node:test";

import { bleedAlpha, bleedPng } from "../lib/assets/bleed.js";
import { decode, encode } from "../lib/assets/png.js";

// Pixels as [r, g, b, a], row-major; null is fully transparent black.
function image(width, height, pixels) {
  const data = Buffer.alloc(width * height * 4);
  pixels.forEach((pixel, index) => { if (pixel) data.set(pixel, index * 4); });
  return { width, height, data };
}
const pixel = ({ width, data }, x, y) => [...data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)];

test("transparent pixels take their visible neighbours' colour and stay transparent", () => {
  const red = [255, 0, 0, 255];
  const input = image(3, 3, [null, null, null, null, red, null, null, null, null]);
  assert.equal(bleedAlpha(input), 8);
  for (let y = 0; y < 3; y += 1) {
    for (let x = 0; x < 3; x += 1) {
      assert.deepEqual(pixel(input, x, y), x === 1 && y === 1 ? red : [255, 0, 0, 0]);
    }
  }
});

test("colour spreads wave by wave to pixels far from any edge", () => {
  const input = image(6, 1, [[100, 200, 50, 255], null, null, null, null, null]);
  bleedAlpha(input);
  for (let x = 1; x < 6; x += 1) assert.deepEqual(pixel(input, x, 0), [100, 200, 50, 0]);
});

test("semi-transparent pixels are colour sources, and averages truncate like the original", () => {
  const input = image(3, 1, [[10, 0, 0, 1], null, [21, 0, 0, 128]]);
  bleedAlpha(input);
  assert.deepEqual(pixel(input, 1, 0), [15, 0, 0, 0]);
  assert.deepEqual(pixel(input, 0, 0), [10, 0, 0, 1], "visible pixels are never touched");
});

test("a neighbour is never taken from the other end of the adjacent row", () => {
  // (0,1) touches blue at (0,0). In a flat index, red at (2,0) sits right
  // before it - chipng's browser build would average the two.
  const blue = [0, 0, 255, 255];
  const red = [255, 0, 0, 255];
  const input = image(3, 2, [blue, null, red, null, null, null]);
  bleedAlpha(input);
  assert.deepEqual(pixel(input, 0, 1), [0, 0, 255, 0]);
  assert.deepEqual(pixel(input, 2, 1), [255, 0, 0, 0]);
});

test("an image with nothing visible, or nothing transparent, is left alone", () => {
  const empty = image(2, 2, [null, null, null, null]);
  assert.equal(bleedAlpha(empty), 0);
  assert.ok(empty.data.equals(Buffer.alloc(16)));
  const solid = image(2, 1, [[1, 2, 3, 255], [4, 5, 6, 255]]);
  assert.equal(bleedAlpha(solid), 0);
});

test("bleedPng returns a bled PNG, or null when there is nothing to change", () => {
  const green = [0, 255, 0, 255];
  const bled = bleedPng(encode(image(2, 1, [green, null])));
  assert.ok(bled);
  assert.deepEqual(pixel(decode(bled), 1, 0), [0, 255, 0, 0]);

  assert.equal(bleedPng(encode(image(2, 1, [green, green]))), null, "no transparent pixel");
  assert.equal(bleedPng(bled), null, "already bled");
  assert.equal(bleedPng(Buffer.from("definitely not a png, just some bytes")), null);
  const sixteenBit = encode(image(2, 1, [green, null]));
  sixteenBit[24] = 16;
  assert.equal(bleedPng(sixteenBit), null, "16-bit would lose precision through this codec");
});
