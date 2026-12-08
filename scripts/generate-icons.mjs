// npm run icons - every app icon from the one logo, app/assets/icon.svg (the user, 2026-12-05: the green hub
// mark is RAG's only logo). Writes, in app/assets: icon.png and icon-<16..1024>.png, icon.ico, the tray's
// state icons status-<state>.png (the mark's green ring in that state's colour), the taskbar badges
// badge-<kind>[@scale].png and the tray icons carrying a badge status-<state>-<kind>[@scale].png; and
// dashboard/app-icon.svg (favicon and sidebar). The Mac Permissions window loads icon.svg at runtime, and the
// Mac .icns is made by electron-builder from icon-1024.png at pack time.
//
// No image libraries: Chrome draws each PNG from SVG at its exact pixel size (headless --screenshot, on a
// transparent background), and the .ico is written here (PNG frames, which Windows reads since Vista).
//
//   node scripts/generate-icons.mjs [--chrome <path>]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const ASSETS = path.join(ROOT, 'app', 'assets');
const SOURCE = path.join(ASSETS, 'icon.svg');
const argChrome = process.argv.indexOf('--chrome');
const CHROME = argChrome > 0 ? process.argv[argChrome + 1] : 'C:/Program Files/Google/Chrome/Application/chrome.exe';

// The mark's ring is drawn in RING; each tray state recolours it (good is the logo itself).
const RING = '#34d399';
const STATES = { good: RING, warning: '#f5b83d', critical: '#f05252', off: '#9a9ca3' };
const ICON_SIZES = [16, 24, 32, 48, 64, 128, 256];
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];
const STATUS_SIZE = 64;
// Badges: the app icon's "needs you" marks (app/badge.js). A red disc with a white symbol in a 32-unit box,
// with a white rim that keeps it apart from the dark tile and from light or dark taskbars.
const BADGES = {
  approval: '<path fill="#fff" d="M16 5.5 L26 16 H19.75 V25.5 H12.25 V16 H6 Z"/>',
  signin: '<rect fill="#fff" x="12.5" y="5" width="7" height="13.5" rx="2"/><circle fill="#fff" cx="16" cy="23.75" r="3.6"/>',
};
const BADGE_SCALES = [[1, ''], [1.25, '@1.25x'], [1.5, '@1.5x'], [2, '@2x']];
const BADGE_BASE = 16;
const BADGE_SHARE = 0.75; // of a tray icon's side, in its lower-right corner

const source = fs.readFileSync(SOURCE, 'utf8').trim();
if (!source.includes(RING)) throw new Error(`${SOURCE} has no ring in ${RING} to recolour per state`);
const inner = source.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');
const viewBox = /viewBox="([^"]+)"/.exec(source)?.[1] ?? '0 0 128 128';

/** The mark at size px, its ring in colour, with an optional badge symbol in its corner. */
function markSvg(size, colour = RING, badge = null) {
  const body = colour === RING ? inner : inner.split(RING).join(colour);
  const corner = badge ? Math.round(size * BADGE_SHARE) : 0;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">` +
    `<svg width="${size}" height="${size}" viewBox="${viewBox}">${body}</svg>` +
    (badge ? `<svg x="${size - corner}" y="${size - corner}" width="${corner}" height="${corner}" viewBox="0 0 32 32">${badgeBody(badge)}</svg>` : '') +
    '</svg>';
}
const badgeBody = (symbol) => `<circle cx="16" cy="16" r="15.25" fill="#fff"/><circle cx="16" cy="16" r="13.5" fill="#e0241b"/>${symbol}`;
const badgeSvg = (symbol, size) => `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 32 32">${badgeBody(symbol)}</svg>`;

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-icons-'));
const profile = path.join(work, 'chrome-profile');
/** Draws svg at size px into out with headless Chrome, on a transparent background. */
function render(svg, size, out) {
  const page = path.join(work, 'page.html');
  fs.writeFileSync(page, `<!doctype html><html><head><style>html,body{margin:0;background:transparent;overflow:hidden}svg{display:block}</style></head><body>${svg}</body></html>`);
  // Chrome's window can't be narrower than about 500 px, so the page is shot large and cropped to size below.
  const shot = path.join(work, 'shot.png');
  execFileSync(CHROME, ['--headless=new', '--disable-gpu', '--hide-scrollbars', `--user-data-dir=${profile}`, '--force-device-scale-factor=1',
    '--default-background-color=00000000', `--window-size=${Math.max(size, 600)},${Math.max(size, 600)}`, `--screenshot=${shot}`, `file:///${page.replace(/\\/g, '/')}`], { stdio: 'ignore', windowsHide: true, timeout: 60_000 });
  fs.writeFileSync(out, cropPng(fs.readFileSync(shot), size));
}

// ------------------------------------------------------------ PNG crop and ICO, with node:zlib only

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** The top-left size x size pixels of an 8-bit RGBA PNG (what Chrome writes), as a new PNG. */
function cropPng(png, size) {
  let pos = 8; let width = 0; let colourType = 0; let depth = 0; const idat = [];
  while (pos < png.length) {
    const len = png.readUInt32BE(pos); const type = png.toString('ascii', pos + 4, pos + 8); const data = png.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') { width = data.readUInt32BE(0); depth = data[8]; colourType = data[9]; }
    if (type === 'IDAT') idat.push(data);
    pos += 12 + len;
  }
  if (depth !== 8 || colourType !== 6) throw new Error(`expected an 8-bit RGBA PNG from Chrome, got depth ${depth} colour type ${colourType}`);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * 4; const rows = [];
  let prev = Buffer.alloc(stride);
  for (let y = 0, at = 0; y < size; y++, at += stride + 1) {
    const filter = raw[at]; const line = Buffer.from(raw.subarray(at + 1, at + 1 + stride));
    for (let x = 0; x < stride; x++) {
      const a = x >= 4 ? line[x - 4] : 0; const b = prev[x]; const c = x >= 4 ? prev[x - 4] : 0;
      const p = a + b - c; const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c);
      line[x] = (line[x] + [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter]) & 0xff;
    }
    rows.push(Buffer.concat([Buffer.from([0]), line.subarray(0, size * 4)]));
    prev = line;
  }
  const chunk = (type, data) => {
    const head = Buffer.alloc(8); head.writeUInt32BE(data.length, 0); head.write(type, 4, 'ascii');
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(Buffer.concat([head.subarray(4), data])), 0);
    return Buffer.concat([head, data, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([PNG_SIG, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows), { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

/** An .ico of PNG frames. @param {{size: number, png: Buffer}[]} frames */
function ico(frames) {
  const head = Buffer.alloc(6 + 16 * frames.length);
  head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(frames.length, 4);
  let offset = head.length;
  frames.forEach(({ size, png }, i) => {
    const e = 6 + 16 * i;
    head[e] = size >= 256 ? 0 : size; head[e + 1] = size >= 256 ? 0 : size; head[e + 2] = 0; head[e + 3] = 0;
    head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6); head.writeUInt32LE(png.length, e + 8); head.writeUInt32LE(offset, e + 12);
    offset += png.length;
  });
  return Buffer.concat([head, ...frames.map((f) => f.png)]);
}

// ------------------------------------------------------------ write everything

const out = (name) => path.join(ASSETS, name);
for (const size of [...ICON_SIZES, 1024]) render(markSvg(size), size, out(`icon-${size}.png`));
fs.copyFileSync(out('icon-256.png'), out('icon.png'));
fs.writeFileSync(out('icon.ico'), ico(ICO_SIZES.map((size) => ({ size, png: fs.readFileSync(out(`icon-${size}.png`)) }))));
for (const [state, colour] of Object.entries(STATES)) render(markSvg(STATUS_SIZE, colour), STATUS_SIZE, out(`status-${state}.png`));
for (const [kind, symbol] of Object.entries(BADGES)) {
  for (const [scale, suffix] of BADGE_SCALES) {
    const size = Math.round(BADGE_BASE * scale);
    render(badgeSvg(symbol, size), size, out(`badge-${kind}${suffix}.png`));
    for (const [state, colour] of Object.entries(STATES)) render(markSvg(size, colour, symbol), size, out(`status-${state}-${kind}${suffix}.png`));
  }
}

// The dashboard's favicon and sidebar mark: the source itself. (The Mac Permissions window loads icon.svg at runtime.)
fs.writeFileSync(path.join(ROOT, 'dashboard', 'app-icon.svg'), `${source}\n`);
fs.rmSync(work, { recursive: true, force: true });
console.log(`Generated every RAG icon from ${path.relative(ROOT, SOURCE)} into ${path.relative(ROOT, ASSETS)} and dashboard/app-icon.svg`);
