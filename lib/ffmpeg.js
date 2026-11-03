// The ffmpeg the gateway bundles: one pinned static build per platform, each
// checked against its SHA-256 before use. Nothing is committed; each copy is
// fetched where it runs:
//
//   - the hub: `npm run prepare:ffmpeg` (run by `npm run update`) puts it in
//     bin/ffmpeg/<platform>/, which the packed app carries as
//     resources/ffmpeg. Video recordings are cropped, trimmed and encoded
//     there.
//   - every other machine: the gateway installs it over SSH the first time a
//     recording needs that machine (lib/place-hosts.js ensureCaptureTools),
//     into ~/.rag/bin on a Mac and %LOCALAPPDATA%\RAG\bin on Windows. Windows
//     machines capture Studio windows with it (Windows Graphics Capture).
//
// Both builds are GPLv3 (they include libx264): FFmpeg 9.0.2 from
// https://www.gyan.dev/ffmpeg/builds/ (Windows, mirrored as GitHub releases of
// GyanD/codexffmpeg) and https://ffmpeg.martin-riedl.de/ (macOS). They are
// run as separate programs, never linked into the gateway.

import fs from "node:fs";
import path from "node:path";

export const FFMPEG_VERSION = "9.0.2";

export const FFMPEG_BUILDS = {
  "win32-x64": {
    source: "gyan.dev (GyanD/codexffmpeg release 9.0.2, essentials build)",
    license: "GPL-3.0-or-later",
    archives: [{
      url: "https://github.com/GyanD/codexffmpeg/releases/download/9.0.2/ffmpeg-9.0.2-essentials_build.zip",
      sha256: "60f467265b1e312373dbcd92200c2618a74850f98d3d078e94296bb3fa2047ba",
      files: { "ffmpeg-9.0.2-essentials_build/bin/ffmpeg.exe": "ffmpeg.exe", "ffmpeg-9.0.2-essentials_build/bin/ffprobe.exe": "ffprobe.exe", "ffmpeg-9.0.2-essentials_build/LICENSE": "LICENSE.txt" },
    }],
  },
  "darwin-arm64": {
    source: "martin-riedl.de (macOS arm64 release 9.0.2)",
    license: "GPL-3.0-or-later",
    archives: [
      { url: "https://ffmpeg.martin-riedl.de/download/macos/arm64/1789931890_9.0.2/ffmpeg.zip", sha256: "c8ed4c4e6978a03c485edbfe4e0a5dc2380f8a30bba5150531b31b094492d924", files: { ffmpeg: "ffmpeg" } },
      { url: "https://ffmpeg.martin-riedl.de/download/macos/arm64/1789931890_9.0.2/ffprobe.zip", sha256: "fcbe839537485eaee7a7a8bc5cbc0f90d53617e80943e8a5b2e31cb851197ea6", files: { ffprobe: "ffprobe" } },
    ],
  },
  "darwin-x64": {
    source: "martin-riedl.de (macOS x86_64 release 9.0.2)",
    license: "GPL-3.0-or-later",
    archives: [
      { url: "https://ffmpeg.martin-riedl.de/download/macos/amd64/1789931006_9.0.2/ffmpeg.zip", sha256: "7c6b4125b191cbf773832dc51f424cf2b6bb7da43007d1e066f95909e47cacd4", files: { ffmpeg: "ffmpeg" } },
      { url: "https://ffmpeg.martin-riedl.de/download/macos/amd64/1789931006_9.0.2/ffprobe.zip", sha256: "2322438ed2f6319a691291b247d09c69dcaa3a982460d1f269a7e1af335cfdfd", files: { ffprobe: "ffprobe" } },
    ],
  },
};

export const platformKey = (platform = process.platform, arch = process.arch) => `${platform}-${arch}`;
const exeName = (platform = process.platform) => (platform === "win32" ? "ffmpeg.exe" : "ffmpeg");

// The ffmpeg the hub runs: the bundled one (packed app, then bin/ffmpeg in a
// checkout), else config's "recording.ffmpeg", else whatever is on PATH.
export function findFfmpeg({ configured = null, resourcesPath = process.resourcesPath, root = null } = {}) {
  const candidates = [
    resourcesPath && path.join(resourcesPath, "ffmpeg", exeName()),
    root && path.join(root, "bin", "ffmpeg", platformKey(), exeName()),
  ].filter(Boolean);
  const bundled = candidates.find((file) => fs.existsSync(file));
  if (bundled) return { path: bundled, bundled: true };
  if (configured && configured !== "ffmpeg") return { path: configured, bundled: false };
  return { path: "ffmpeg", bundled: false };
}
