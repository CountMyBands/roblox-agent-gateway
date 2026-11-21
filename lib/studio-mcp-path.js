// Which StudioMCP.exe a local Windows backend runs. Roblox installs every
// Studio update into a new %LOCALAPPDATA%\Roblox\Versions\version-<hash>
// folder, so a backend command naming one of those folders goes stale with
// the next update and keeps running the old Studio's MCP server (and its old
// tool list). A command like that is swapped for the StudioMCP.exe of the
// Studio currently installed: the one the roblox-studio: protocol is
// registered to, else the newest version folder that has one. Any other
// command (a wrapper, a path outside Versions) is left alone.

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const VERSIONED = /^(.*[\\/]Roblox[\\/]Versions)[\\/]version-[^\\/]+[\\/]StudioMCP\.exe$/i;

// The RobloxStudioBeta.exe the roblox-studio: protocol opens, or null.
export function registeredStudioExe() {
  return new Promise((resolve) => {
    execFile("reg", ["query", "HKCU\\Software\\Classes\\roblox-studio\\shell\\open\\command", "/ve"], { windowsHide: true, timeout: 10_000 }, (error, stdout) => {
      if (error) return resolve(null);
      resolve(/"([^"]+RobloxStudioBeta\.exe)"/i.exec(String(stdout || ""))?.[1] || null);
    });
  });
}

// The newest Versions\version-*\StudioMCP.exe, or null.
export function newestStudioMcp(versionsDir, { fsImpl = fs } = {}) {
  let names = [];
  try { names = fsImpl.readdirSync(versionsDir); } catch { return null; }
  let best = null;
  for (const name of names) {
    if (!/^version-/i.test(name)) continue;
    const file = path.join(versionsDir, name, "StudioMCP.exe");
    try {
      const mtimeMs = fsImpl.statSync(file).mtimeMs;
      if (!best || mtimeMs > best.mtimeMs) best = { file, mtimeMs };
    } catch {}
  }
  return best?.file || null;
}

// command: the backend's configured command. Answers { command, changed, from }.
export async function currentStudioMcp(command, { registered = registeredStudioExe, exists = fs.existsSync, newest = newestStudioMcp } = {}) {
  const match = VERSIONED.exec(String(command || ""));
  if (!match) return { command, changed: false };
  const exe = await registered();
  const fromRegistry = exe ? path.join(path.dirname(exe), "StudioMCP.exe") : null;
  const current = (fromRegistry && exists(fromRegistry) ? fromRegistry : null) || newest(match[1]) || null;
  if (!current || path.resolve(current).toLowerCase() === path.resolve(command).toLowerCase()) return { command, changed: false };
  return { command: current, changed: true, from: command };
}
