// npm run prepare:rojo - copy the Rojo server and the Rojo Multiplex Studio
// plugin the gateway bundles into bin/rojo/. They come from the rojo-multiplex
// repo (RAG_ROJO_REPO, default ../../GitHub/rojo-multiplex next to this one):
//   rojo.exe            target/release/rojo.exe, else multiplex/bin/rojo.exe
//   RojoMultiplex.rbxm  build/RojoMultiplex.rbxm
// Build them there first:
//   cargo build --release --locked
//   target\release\rojo.exe build plugin.project.json --output build\RojoMultiplex.rbxm
// Without that repo, Rojo itself is stock Rojo (scripts/fetch-rojo.mjs, pinned and
// checked) and RojoMultiplex.rbxm is left out: it is only the fallback plugin
// when the gateway's own (ROJO_PLUGIN_MANAGED) is off.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fetchRojo } from "./fetch-rojo.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const REPO = path.resolve(process.env.RAG_ROJO_REPO || path.join(ROOT, "..", "..", "GitHub", "rojo-multiplex"));
const OUT = path.join(ROOT, "bin", "rojo");
const exe = process.platform === "win32" ? "rojo.exe" : "rojo";

const pick = (...candidates) => candidates.find((file) => fs.existsSync(file));
const sources = {
  [exe]: pick(path.join(REPO, "target", "release", exe), path.join(REPO, "multiplex", "bin", exe)),
  "RojoMultiplex.rbxm": pick(path.join(REPO, "build", "RojoMultiplex.rbxm")),
};

fs.mkdirSync(OUT, { recursive: true });
let missing = false;
for (const [name, source] of Object.entries(sources)) {
  const destination = path.join(OUT, name);
  if (!source) {
    if (fs.existsSync(destination)) console.log(`[prepare:rojo] keeping bin/rojo/${name}: nothing newer in ${REPO}`);
    else if (name === exe) {
      try { await fetchRojo({ out: OUT, log: (l) => console.log(`[prepare:rojo] ${l.replace(/^\[rojo\] /, "")}`) }); } catch (e) { console.error(`[prepare:rojo] no ${name} in ${REPO}, and stock Rojo: ${e.message}`); missing = true; }
    } else console.log(`[prepare:rojo] no ${name} in ${REPO}; left out (only the fallback plugin)`);
    continue;
  }
  fs.copyFileSync(source, destination);
  console.log(`[prepare:rojo] ${path.relative(ROOT, destination)} <- ${source}`);
}
if (missing) process.exit(1);
