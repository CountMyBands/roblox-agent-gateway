import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pngToIco from "png-to-ico";
import sharp from "sharp";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUTPUT = path.join(ROOT, "electron", "assets");
const COLORS = {
  good: "#16a34a",
  warning: "#f59e0b",
  critical: "#dc2626",
  off: "#737373",
};

// Exact mono Roblox Studio mark from theSVG, recolored per gateway state.
// Source: https://thesvg.org/icons/roblox-studio/mono.svg
function gatewaySvg(color) {
  return Buffer.from(`
    <svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="-1 -1 26 26">
      <title>Roblox Studio</title>
      <path fill="${color}" d="M 13.936 15.356 L 1.826 12.112 L 0 18.93 L 18.928 24 L 21.608 14.01 L 14.79 12.18 L 13.936 15.356 Z M 5.072 0 L 2.394 9.992 L 9.21 11.822 L 10.064 8.644 L 22.174 11.89 L 24 5.072 L 5.072 0 Z"/>
    </svg>
  `);
}

await fs.mkdir(OUTPUT, { recursive: true });

for (const [name, color] of Object.entries(COLORS)) {
  const source = gatewaySvg(color);
  await sharp(source).resize(64, 64).png().toFile(path.join(OUTPUT, `status-${name}.png`));
  if (name === "good") {
    await fs.writeFile(path.join(OUTPUT, "icon.svg"), source);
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

console.log(`Generated Studio MCP Gateway icons in ${OUTPUT}`);
