import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pngToIco from "png-to-ico";
import sharp from "sharp";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUTPUT = path.join(ROOT, "electron", "assets");
// Each gateway state colours the mark with a light-to-base gradient.
const COLORS = {
  good: ["#7dffb0", "#18a84f"],
  warning: ["#ffd36b", "#e08a00"],
  critical: ["#ff8a8a", "#c81e1e"],
  off: ["#b5b5b5", "#5f5f5f"],
};

// The Roblox Studio mark, traced from the 256px icon in RobloxStudioBeta.exe:
// two L blocks forming an S, tilted 15 degrees, on the dark RAG tile.
function gatewaySvg([light, base]) {
  return Buffer.from(`
    <svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 128 128">
      <title>RAG - Roblox Agent Gateway</title>
      <defs>
        <linearGradient id="tile" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#26282f"/><stop offset="1" stop-color="#121215"/></linearGradient>
        <linearGradient id="mark" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${light}"/><stop offset="1" stop-color="${base}"/></linearGradient>
      </defs>
      <rect width="128" height="128" rx="22" fill="url(#tile)"/>
      <rect x=".75" y=".75" width="126.5" height="126.5" rx="21.5" fill="none" stroke="#ffffff" stroke-opacity=".12" stroke-width="1.5"/>
      <g fill="url(#mark)" transform="translate(64 64) rotate(15)">
        <path d="M-32.5 -32.5 H32.5 V-9.25 H-9.25 V1.75 H-32.5 Z"/>
        <path d="M32.5 32.5 H-32.5 V9.25 H9.25 V-1.75 H32.5 Z"/>
      </g>
    </svg>
  `);
}

await fs.mkdir(OUTPUT, { recursive: true });

for (const [name, color] of Object.entries(COLORS)) {
  const source = gatewaySvg(color);
  await sharp(source).resize(64, 64).png().toFile(path.join(OUTPUT, `status-${name}.png`));
  if (name === "good") {
    await fs.writeFile(path.join(OUTPUT, "icon.svg"), source);
    // The dashboard header and favicon load the same mark.
    await fs.writeFile(path.join(ROOT, "public", "app-icon.svg"), source);
    await sharp(source).resize(256, 256).png().toFile(path.join(OUTPUT, "icon.png"));
  }
}

const icoSizes = [16, 24, 32, 48, 64, 128, 256];
const icoPngs = [];
for (const size of icoSizes) {
  const destination = path.join(OUTPUT, `icon-${size}.png`);
  await sharp(gatewaySvg(COLORS.good)).resize(size, size).png().toFile(destination);
  icoPngs.push(destination);
}
await fs.writeFile(path.join(OUTPUT, "icon.ico"), await pngToIco(icoPngs));

// The macOS app icon (electron-builder makes the .icns from it). The SVG is
// drawn at 256px, so it is rendered at 4x density rather than scaled up.
await sharp(Buffer.from(gatewaySvg(COLORS.good)), { density: 288 }).resize(1024, 1024).png().toFile(path.join(OUTPUT, "icon-1024.png"));

// Badges: the app icon's "needs you" marks (electron/main.cjs pickBadge).
// Each is a red disc with a white symbol, drawn in a 32-unit box; a white rim
// keeps the disc apart from the dark tile and from light or dark taskbars.
const BADGES = {
  // An upload waiting for approval: a bold up arrow.
  approval: `<path fill="#fff" d="M16 5.5 L26 16 H19.75 V25.5 H12.25 V16 H6 Z"/>`,
  // Studio signed out on a machine: a bold exclamation mark.
  signin: `<rect fill="#fff" x="12.5" y="5" width="7" height="13.5" rx="2"/><circle fill="#fff" cx="16" cy="23.75" r="3.6"/>`,
};
const badgeSvg = (symbol, size) => Buffer.from(`
  <svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 32 32">
    <circle cx="16" cy="16" r="15.25" fill="#fff"/>
    <circle cx="16" cy="16" r="13.5" fill="#e0241b"/>
    ${symbol}
  </svg>
`);
// Each file is drawn at its own pixel size, not scaled, so the symbol stays
// sharp. Electron loads name@1.25x.png and the rest for high-DPI displays.
const SCALES = [[1, ""], [1.25, "@1.25x"], [1.5, "@1.5x"], [2, "@2x"]];
for (const [name, symbol] of Object.entries(BADGES)) {
  for (const [scale, suffix] of SCALES) {
    const size = Math.round(16 * scale);
    // The taskbar overlay: Windows draws it over the button's corner.
    await sharp(badgeSvg(symbol, size)).png().toFile(path.join(OUTPUT, `badge-${name}${suffix}.png`));
    // The tray has no overlay, so its icon carries the badge in its corner.
    const badge = Math.round(size * 0.75);
    for (const [state, color] of Object.entries(COLORS)) {
      const base = await sharp(gatewaySvg(color)).resize(size, size).png().toBuffer();
      await sharp(base)
        .composite([{ input: await sharp(badgeSvg(symbol, badge)).png().toBuffer(), left: size - badge, top: size - badge }])
        .png()
        .toFile(path.join(OUTPUT, `status-${state}-${name}${suffix}.png`));
    }
  }
}

console.log(`Generated RAG icons in ${OUTPUT}`);
