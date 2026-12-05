// The build swap behind npm run update: dist/win-unpacked is replaced by renames
// only, never emptied file by file. A folder rename on Windows fails as a whole
// while any file inside is held open (an Electron app such as T3 Code or VS Code
// keeps an app.asar it once read open until it restarts), so a held build is
// left exactly as it was and the update refuses instead of half-emptying dist.

import fs from "node:fs";
import path from "node:path";

// Windows' codes for "another process has this file open".
const HELD = new Set(["EBUSY", "EPERM", "EACCES"]);

/**
 * Moves the live build aside in one rename, retrying briefly: just after the
 * app stops, antivirus and its last child processes can hold it for a moment.
 * @param {string} live the build folder, e.g. dist/win-unpacked
 * @param {{ rename?: (from: string, to: string) => void, now?: () => number, sleep?: (ms: number) => Promise<void>, waitMs?: number }} [deps]
 * @returns {Promise<{ ok: true, aside: string | null } | { ok: false, code: string }>}
 */
export async function moveAside(live, deps = {}) {
  const rename = deps.rename || fs.renameSync;
  const now = deps.now || Date.now;
  const sleep = deps.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const waitMs = deps.waitMs ?? 10_000;
  if (!fs.existsSync(live)) return { ok: true, aside: null };
  const aside = `${live}.old-${now()}`;
  const deadline = now() + waitMs;
  for (;;) {
    try { rename(live, aside); return { ok: true, aside }; }
    catch (error) {
      const code = /** @type {NodeJS.ErrnoException} */ (error).code || "unknown";
      if (!HELD.has(code)) throw error;
      if (now() >= deadline) return { ok: false, code };
      await sleep(500);
    }
  }
}

/** What the update says when the build is held: nothing was removed, and what to do. */
export function heldMessage(live, code) {
  return `${path.relative(process.cwd(), live) || live} is held open by another program (${code}), so the new build can't replace it. ` +
    "Nothing was removed. Close what holds it and run npm run update again; " +
    "an Electron app (T3 Code, VS Code) that once read its app.asar keeps it open until that app restarts.";
}

/**
 * Removes earlier builds moved aside, best effort: one still held stays until the next update.
 * @param {string} live @returns {string[]} the folders still there
 */
export function removeOldBuilds(live) {
  const dir = path.dirname(live);
  const prefix = `${path.basename(live)}.old-`;
  const left = [];
  for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    if (!name.startsWith(prefix)) continue;
    try { fs.rmSync(path.join(dir, name), { recursive: true, force: true }); }
    catch { left.push(path.join(dir, name)); }
  }
  return left;
}
