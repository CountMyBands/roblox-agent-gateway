import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { decode, encode, whiteout } from "../lib/assets/png.js";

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

test("a non-PNG is rejected with a clear message", () => {
  assert.throws(() => decode(Buffer.from("not a png at all")), /Not a PNG file/);
});
