// @ts-check
// Which StudioMCP.exe a local Windows machine runs (MACHINES_FOLLOW_STUDIO_UPDATES).
// Roblox installs every Studio update into a new Roblox\Versions\version-<hash>
// folder, so a command naming one of those folders goes stale with the next
// update and keeps running the old Studio's MCP server (and its old tool
// list), or nothing at all once Roblox deletes the old folder. A command like
// that is swapped, at every (re)connect, for the StudioMCP.exe of the Studio
// installed now: the one beside the RobloxStudioBeta.exe the roblox-studio:
// protocol opens, else the newest version folder that has one; the configured
// path only when neither is found. Any other command is left alone.
// The registry is read through the injected process runner (hosts/run.js;
// tests pass a fake, or none, and then the registry is never read) and the
// folders through an injectable fs.
// v2: lib/studio-mcp-path.js; server.js:1523-1533 (local Windows backends only).
import fs from 'node:fs';
import path from 'node:path';
import {
  MACHINES_FOLLOW_STUDIO_UPDATES, MACHINES_STUDIO_PROTOCOL_REGISTRY_KEY, MACHINES_STUDIO_REGISTRY_TIMEOUT_MS, MACHINES_STUDIO_VERSIONED_MCP,
} from '../constants/machines.js';

/**
 * @typedef {import('./hosts/common.js').Run} Run
 * @typedef {{readdirSync: (dir: string) => string[], statSync: (file: string) => {mtimeMs: number}, existsSync: (file: string) => boolean}} FsLike
 * @typedef {{command: string, changed: boolean, from?: string}} Resolved
 *   command: what to run; changed: it differs from the configured one, which `from` then holds
 * @typedef {(command: string) => Promise<Resolved>} StudioMcpResolver
 */

const VERSIONED = new RegExp(MACHINES_STUDIO_VERSIONED_MCP, 'i');
const MCP_EXE = 'StudioMCP.exe';
const VERSION_FOLDER = /^version-/i;
const STUDIO_EXE_IN_COMMAND = /"([^"]+RobloxStudioBeta\.exe)"/i;

/** Whether a command names a StudioMCP.exe inside one Studio version's folder. @param {string} command */
export const isVersionedStudioMcp = (command) => VERSIONED.test(String(command ?? ''));

/**
 * The RobloxStudioBeta.exe the roblox-studio: protocol opens, or null.
 * @param {Run|null} run  null: the registry is not read
 * @returns {Promise<string|null>}
 */
export async function registeredStudioExe(run) {
  if (!run) return null;
  try {
    const out = await run('reg', ['query', MACHINES_STUDIO_PROTOCOL_REGISTRY_KEY, '/ve'], { timeoutMs: MACHINES_STUDIO_REGISTRY_TIMEOUT_MS });
    if (out.code !== 0 || out.problem) return null;
    return STUDIO_EXE_IN_COMMAND.exec(String(out.stdout ?? ''))?.[1] ?? null;
  } catch { return null; }
}

/**
 * The StudioMCP.exe of the newest version-* folder (by the file's own time), or null.
 * @param {string} versionsDir @param {FsLike} [fsImpl]
 */
export function newestStudioMcp(versionsDir, fsImpl = fs) {
  let names = [];
  try { names = fsImpl.readdirSync(versionsDir); } catch { return null; }
  /** @type {{file: string, mtimeMs: number}|null} */
  let best = null;
  for (const name of names) {
    if (!VERSION_FOLDER.test(name)) continue;
    const file = path.win32.join(versionsDir, name, MCP_EXE);
    try {
      const { mtimeMs } = fsImpl.statSync(file);
      if (!best || mtimeMs > best.mtimeMs) best = { file, mtimeMs };
    } catch { /* this version has no StudioMCP.exe */ }
  }
  return best?.file ?? null;
}

/**
 * The resolver a local Windows machine's Backend asks at every (re)connect.
 * @param {{run?: Run|null, fs?: FsLike, follow?: boolean}} [o]
 *   run: reads the registry (only real entry points pass one); fs: lists the version folders (tests pass a fake);
 *   follow: MACHINES_FOLLOW_STUDIO_UPDATES (tests may turn it off)
 * @returns {StudioMcpResolver}
 */
export function createStudioMcpResolver({ run = null, fs: fsImpl = fs, follow = MACHINES_FOLLOW_STUDIO_UPDATES } = {}) {
  return async (command) => {
    const match = VERSIONED.exec(String(command ?? ''));
    if (!follow || !match) return { command, changed: false };
    const exe = await registeredStudioExe(run);
    const fromRegistry = exe ? path.win32.join(path.win32.dirname(exe), MCP_EXE) : null;
    let current = null;
    try { if (fromRegistry && fsImpl.existsSync(fromRegistry)) current = fromRegistry; } catch { /* unreadable: try the folders */ }
    current ??= newestStudioMcp(match[1], fsImpl);
    if (!current || path.win32.normalize(current).toLowerCase() === path.win32.normalize(command).toLowerCase()) return { command, changed: false };
    return { command: current, changed: true, from: command };
  };
}
