// npm run prepare:ffmpeg - fetch the pinned ffmpeg build for this machine into
// bin/ffmpeg/<platform>/ (see lib/ffmpeg.js), checking every archive's
// SHA-256. The packed app carries that folder as resources/ffmpeg. Nothing
// is downloaded when the folder already holds this version.
//
//   npm run prepare:ffmpeg                 this machine's platform
//   npm run prepare:ffmpeg -- win32-x64    another one

import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FFMPEG_BUILDS, FFMPEG_VERSION, platformKey } from "../lib/ffmpeg.js";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const key = process.argv[2] || platformKey();
const build = FFMPEG_BUILDS[key];
const say = (message) => console.log(`[prepare:ffmpeg] ${message}`);
if (!build) {
  console.error(`[prepare:ffmpeg] no pinned ffmpeg build for ${key}; known: ${Object.keys(FFMPEG_BUILDS).join(", ")}`);
  process.exit(1);
}

const out = path.join(ROOT, "bin", "ffmpeg", key);
const stamp = path.join(out, "VERSION");
const wanted = Object.values(build.archives).flatMap((a) => Object.values(a.files));
if (fs.existsSync(stamp) && fs.readFileSync(stamp, "utf8").trim() === FFMPEG_VERSION && wanted.every((name) => fs.existsSync(path.join(out, name)))) {
  say(`bin/ffmpeg/${key} already holds ffmpeg ${FFMPEG_VERSION}`);
  process.exit(0);
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), "rag-ffmpeg-"));
try {
  fs.mkdirSync(out, { recursive: true });
  for (const archive of build.archives) {
    say(`downloading ${archive.url}`);
    const response = await fetch(archive.url, { redirect: "follow" });
    if (!response.ok) throw new Error(`${archive.url}: HTTP ${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    const sha = crypto.createHash("sha256").update(bytes).digest("hex");
    if (sha !== archive.sha256) throw new Error(`${archive.url}: SHA-256 ${sha}, expected ${archive.sha256}`);
    const zip = path.join(work, path.basename(new URL(archive.url).pathname));
    fs.writeFileSync(zip, bytes);
    const into = path.join(work, `x-${crypto.randomBytes(4).toString("hex")}`);
    fs.mkdirSync(into);
    // bsdtar reads zips on Windows 10+ and macOS alike. On Windows, its own
    // System32 copy: Git's GNU tar on PATH reads "C:" as a remote host.
    const tarExe = process.platform === "win32" ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "tar";
    const tar = spawnSync(tarExe, ["-xf", zip, "-C", into], { stdio: "inherit" });
    if (tar.status !== 0) throw new Error(`could not unpack ${zip}`);
    for (const [inside, name] of Object.entries(archive.files)) {
      const from = path.join(into, ...inside.split("/"));
      if (!fs.existsSync(from)) throw new Error(`${inside} is not in ${archive.url}`);
      fs.copyFileSync(from, path.join(out, name));
      if (process.platform !== "win32") fs.chmodSync(path.join(out, name), 0o755);
    }
  }
  fs.writeFileSync(path.join(out, "SOURCE.txt"), `FFmpeg ${FFMPEG_VERSION}\n${build.source}\nLicense: ${build.license}\n${build.archives.map((a) => `${a.url}\nsha256 ${a.sha256}`).join("\n")}\n`);
  fs.writeFileSync(stamp, `${FFMPEG_VERSION}\n`);
  say(`bin/ffmpeg/${key} <- ffmpeg ${FFMPEG_VERSION} (${build.license})`);
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
