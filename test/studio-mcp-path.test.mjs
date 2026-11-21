// A local backend pinned to an old Studio version folder runs the current
// Studio's StudioMCP.exe instead.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { currentStudioMcp, newestStudioMcp } from "../lib/studio-mcp-path.js";

const VERSIONS = "C:\\Users\\u\\AppData\\Local\\Roblox\\Versions";
const old = `${VERSIONS}\\version-old\\StudioMCP.exe`;
const fresh = `${VERSIONS}\\version-new\\StudioMCP.exe`;

test("a pinned version folder follows the Studio the protocol is registered to", async () => {
  const swapped = await currentStudioMcp(old, { registered: async () => `${VERSIONS}\\version-new\\RobloxStudioBeta.exe`, exists: (file) => file === fresh, newest: () => null });
  assert.deepEqual(swapped, { command: fresh, changed: true, from: old });
  const same = await currentStudioMcp(fresh, { registered: async () => `${VERSIONS}\\version-new\\RobloxStudioBeta.exe`, exists: () => true, newest: () => null });
  assert.equal(same.changed, false);
});

test("without a registered Studio it takes the newest version folder, and leaves other commands alone", async () => {
  const swapped = await currentStudioMcp(old, { registered: async () => null, exists: () => false, newest: (dir) => (dir === VERSIONS ? fresh : null) });
  assert.equal(swapped.command, fresh);
  const nothing = await currentStudioMcp(old, { registered: async () => null, exists: () => false, newest: () => null });
  assert.deepEqual(nothing, { command: old, changed: false });
  let asked = false;
  const ssh = await currentStudioMcp("C:\\Program Files\\OpenSSH\\ssh.exe", { registered: async () => { asked = true; return null; } });
  assert.deepEqual(ssh, { command: "C:\\Program Files\\OpenSSH\\ssh.exe", changed: false });
  assert.equal(asked, false);
  assert.equal((await currentStudioMcp("C:\\tools\\mcp.bat")).changed, false);
});

test("the newest version folder is the one whose StudioMCP.exe changed last", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rag-versions-"));
  try {
    const make = (name, when) => {
      fs.mkdirSync(path.join(dir, name));
      const file = path.join(dir, name, "StudioMCP.exe");
      fs.writeFileSync(file, "");
      fs.utimesSync(file, when, when);
      return file;
    };
    make("version-a", new Date("2026-10-27"));
    const b = make("version-b", new Date("2026-11-17"));
    fs.mkdirSync(path.join(dir, "version-c")); // a folder without StudioMCP.exe
    fs.mkdirSync(path.join(dir, "Other"));
    assert.equal(newestStudioMcp(dir), b);
    assert.equal(newestStudioMcp(path.join(dir, "missing")), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
