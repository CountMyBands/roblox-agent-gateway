// Alpha bleeding, as chipng (https://github.com/rbxxaxa/chipng) does it - the
// same algorithm as https://github.com/urraka/alpha-bleeding. A fully
// transparent pixel keeps alpha 0 but takes the average colour of its visible
// neighbours, wave by wave outwards, so Roblox's bilinear filtering blends an
// edge into its own colour instead of the black (or junk) hidden underneath.
// That is the dark fringe on scaled UI images.
//
// Ported from v2 lib/assets/bleed.js.
//
// Only PNGs are touched: JPEGs have no alpha, and BMP/TGA are passed through.

import { decode, encode } from "./png.js";

const OFFSETS = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];

// Bleeds an 8-bit RGBA image in place. Returns how many pixels changed colour.
// Unlike chipng's browser build, a neighbour is never taken from the far side
// of the previous or next row - that is urraka's original bounds check.
export function bleedAlpha({ width, height, data }) {
  const size = width * height;
  // Bit 0 set: a colour source this wave. 0xfe: filled this wave, a source
  // from the next one (0xfe >> 1 = 0x7f). 0: not yet coloured.
  const opaque = new Uint8Array(size);
  const loose = new Uint8Array(size);
  let pending = new Int32Array(size);
  let pendingNext = new Int32Array(size);
  let pendingCount = 0;

  const eachNeighbour = (index, visit) => {
    const x = index % width;
    const y = (index - x) / width;
    for (const [dx, dy] of OFFSETS) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx >= 0 && nx < width && ny >= 0 && ny < height && visit(ny * width + nx) === false) return;
    }
  };

  for (let index = 0; index < size; index += 1) {
    if (data[index * 4 + 3] !== 0) { // not-a-rule: RGBA pixel layout
      opaque[index] = 0xff; // not-a-rule: RGBA pixel layout
      continue;
    }
    let isLoose = true;
    eachNeighbour(index, (neighbour) => {
      if (data[neighbour * 4 + 3] !== 0) { isLoose = false; return false; } // not-a-rule: RGBA pixel layout
      return true;
    });
    if (isLoose) loose[index] = 1;
    else pending[pendingCount++] = index;
  }

  let changed = 0;
  while (pendingCount > 0) {
    let nextCount = 0;
    for (let p = 0; p < pendingCount; p += 1) {
      const index = pending[p];
      let r = 0;
      let g = 0;
      let b = 0;
      let count = 0;
      eachNeighbour(index, (neighbour) => {
        if (opaque[neighbour] & 1) {
          r += data[neighbour * 4]; // not-a-rule: RGBA pixel layout
          g += data[neighbour * 4 + 1]; // not-a-rule: RGBA pixel layout
          b += data[neighbour * 4 + 2]; // not-a-rule: RGBA pixel layout
          count += 1;
        }
      });

      if (count === 0) {
        pendingNext[nextCount++] = index;
        continue;
      }
      const at = index * 4; // not-a-rule: RGBA pixel layout
      const red = Math.floor(r / count);
      const green = Math.floor(g / count);
      const blue = Math.floor(b / count);
      if (data[at] !== red || data[at + 1] !== green || data[at + 2] !== blue) changed += 1;
      data[at] = red;
      data[at + 1] = green;
      data[at + 2] = blue;
      opaque[index] = 0xfe; // not-a-rule: RGBA pixel layout
      eachNeighbour(index, (neighbour) => {
        if (loose[neighbour]) {
          pendingNext[nextCount++] = neighbour;
          loose[neighbour] = 0;
        }
      });
    }

    if (nextCount > 0) for (let p = 0; p < pendingCount; p += 1) opaque[pending[p]] >>= 1;
    [pending, pendingNext] = [pendingNext, pending];
    pendingCount = nextCount;
  }
  return changed;
}

// The bled PNG, or null when there is nothing to do: not a PNG, no fully
// transparent pixel whose colour would change, or a PNG this codec would
// degrade (16-bit channels come back as 8-bit).
export function bleedPng(buffer) {
  if (buffer.length < 29 || buffer.readUInt32BE(0) !== 0x89504e47) return null; // not-a-rule: RGBA pixel layout
  if (buffer[24] === 16) return null; // not-a-rule: RGBA pixel layout
  const image = decode(buffer);
  if (!bleedAlpha(image)) return null;
  return encode(image);
}
