// A small PNG codec, here so the whiteout utility (and the generated tray
// icons) need no native image dependency. Decoding normalises everything to
// 8-bit RGBA; encoding always writes 8-bit RGBA with no filtering.

import fs from "node:fs";
import zlib from "node:zlib";

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[index] = value;
  }
  return table;
})();

function crc32(buffer) {
  let crc = -1;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ -1) >>> 0;
}

const paeth = (a, b, c) => {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

function unfilter(raw, { width, height, bitDepth, channels }) {
  const bitsPerPixel = bitDepth * channels;
  const stride = Math.ceil((width * bitsPerPixel) / 8);
  const step = Math.max(1, Math.ceil(bitsPerPixel / 8));
  const out = Buffer.alloc(stride * height);

  let position = 0;
  for (let y = 0; y < height; y += 1) {
    const type = raw[position++];
    const row = out.subarray(y * stride, (y + 1) * stride);
    const previous = y ? out.subarray((y - 1) * stride, y * stride) : null;

    for (let index = 0; index < stride; index += 1) {
      const value = raw[position + index];
      const left = index >= step ? row[index - step] : 0;
      const up = previous ? previous[index] : 0;
      const upLeft = previous && index >= step ? previous[index - step] : 0;
      row[index] = (
        type === 0 ? value :
        type === 1 ? value + left :
        type === 2 ? value + up :
        type === 3 ? value + ((left + up) >> 1) :
        type === 4 ? value + paeth(left, up, upLeft) :
        value
      ) & 0xff;
    }
    position += stride;
  }
  return { rows: out, stride };
}

function sampleReader(row, bitDepth) {
  if (bitDepth === 8) return (index) => row[index];
  if (bitDepth === 16) return (index) => row[index * 2]; // High byte is close enough for 8-bit output.
  const perByte = 8 / bitDepth;
  const mask = (1 << bitDepth) - 1;
  return (index) => (row[Math.floor(index / perByte)] >> ((perByte - 1 - (index % perByte)) * bitDepth)) & mask;
}

export function decode(buffer) {
  if (!buffer.subarray(0, 8).equals(SIGNATURE)) throw new Error("Not a PNG file.");

  let header = null;
  let palette = null;
  let transparency = null;
  const data = [];

  let position = 8;
  while (position + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(position);
    const type = buffer.toString("latin1", position + 4, position + 8);
    const payload = buffer.subarray(position + 8, position + 8 + length);

    if (type === "IHDR") {
      header = {
        width: payload.readUInt32BE(0),
        height: payload.readUInt32BE(4),
        bitDepth: payload[8],
        colorType: payload[9],
        interlace: payload[12],
      };
    } else if (type === "PLTE") palette = Buffer.from(payload);
    else if (type === "tRNS") transparency = Buffer.from(payload);
    else if (type === "IDAT") data.push(Buffer.from(payload));
    else if (type === "IEND") break;

    position += 12 + length;
  }

  if (!header) throw new Error("PNG has no IHDR chunk.");
  if (header.interlace) throw new Error("Interlaced PNGs are not supported - re-save without Adam7 interlacing.");
  const channels = CHANNELS[header.colorType];
  if (!channels) throw new Error(`Unsupported PNG colour type ${header.colorType}.`);
  if (header.colorType === 3 && !palette) throw new Error("Indexed PNG has no palette.");

  const { rows, stride } = unfilter(zlib.inflateSync(Buffer.concat(data)), { ...header, channels });
  const { width, height, bitDepth, colorType } = header;
  const rgba = Buffer.alloc(width * height * 4);

  for (let y = 0; y < height; y += 1) {
    const row = rows.subarray(y * stride, (y + 1) * stride);
    const sample = sampleReader(row, bitDepth);
    const scale = bitDepth < 8 ? 255 / ((1 << bitDepth) - 1) : 1;

    for (let x = 0; x < width; x += 1) {
      const target = (y * width + x) * 4;
      if (colorType === 3) {
        const index = sample(x);
        rgba[target] = palette[index * 3];
        rgba[target + 1] = palette[index * 3 + 1];
        rgba[target + 2] = palette[index * 3 + 2];
        rgba[target + 3] = transparency && index < transparency.length ? transparency[index] : 255;
      } else if (colorType === 0 || colorType === 4) {
        const grey = Math.round(sample(x * channels) * scale);
        rgba[target] = grey;
        rgba[target + 1] = grey;
        rgba[target + 2] = grey;
        rgba[target + 3] = colorType === 4 ? sample(x * channels + 1) : 255;
      } else {
        rgba[target] = sample(x * channels);
        rgba[target + 1] = sample(x * channels + 1);
        rgba[target + 2] = sample(x * channels + 2);
        rgba[target + 3] = colorType === 6 ? sample(x * channels + 3) : 255;
      }
    }
  }

  return { width, height, data: rgba };
}

// level is the deflate level: 9 (the default) for files that are kept, lower
// for throwaway copies where speed matters more than size.
export function encode({ width, height, data }, { level = 9 } = {}) {
  const raw = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y += 1) {
    raw[y * (width * 4 + 1)] = 0; // Filter type 0: none.
    data.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }

  const chunk = (type, payload) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), payload]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(payload.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };

  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;  // bit depth
  header[9] = 6;  // RGBA
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", header),
    chunk("IDAT", zlib.deflateSync(raw, { level })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

export function hasTransparency({ data }) {
  for (let index = 3; index < data.length; index += 4) if (data[index] < 255) return true;
  return false;
}

// The alpha-weighted mean brightness (0-255) of what is actually drawn, or
// null when nothing is: tells light artwork from dark.
export function visibleLuminance({ data }) {
  let sum = 0;
  let weight = 0;
  for (let index = 0; index < data.length; index += 4) {
    const alpha = data[index + 3];
    if (!alpha) continue;
    sum += alpha * (0.299 * data[index] + 0.587 * data[index + 1] + 0.114 * data[index + 2]);
    weight += alpha;
  }
  return weight ? sum / weight : null;
}

// The image composited over a solid colour, fully opaque: what it looks like
// on that background. The input is left untouched.
export function flatten({ width, height, data }, [red, green, blue]) {
  const out = Buffer.alloc(data.length);
  const backdrop = [red, green, blue];
  for (let index = 0; index < data.length; index += 4) {
    const alpha = data[index + 3];
    for (let channel = 0; channel < 3; channel += 1) {
      out[index + channel] = Math.round((data[index + channel] * alpha + backdrop[channel] * (255 - alpha)) / 255);
    }
    out[index + 3] = 255;
  }
  return { width, height, data: out };
}

// Forces every RGB channel to white while preserving alpha - the all-white
// icon variant the UI recolour workflow needs.
export function whiteout(inputPath, outputPath) {
  const image = decode(fs.readFileSync(inputPath));
  for (let index = 0; index < image.data.length; index += 4) {
    image.data[index] = 255;
    image.data[index + 1] = 255;
    image.data[index + 2] = 255;
  }
  fs.writeFileSync(outputPath, encode(image));
  return { width: image.width, height: image.height };
}
