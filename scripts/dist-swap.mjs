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

/** What the update says when the new build had to go to a side folder: why, and what that means for start at login. */
export function heldNote(live, code, dir) {
  return `${path.basename(live)} is held open by another program (${code}), so this build runs from ${path.basename(dir)} instead; ` +
    "nothing was removed. A shortcut or start-at-login entry that points into the held folder starts nothing until a later " +
    "update moves the build there (once that program restarts: T3 Code and VS Code keep an app.asar they read open).";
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

/**
 * Puts the packed build (next) where the app runs from. Normally that is live, after the old build moves aside.
 * When another program holds live (T3 Code keeps an app.asar it read open until it restarts), nothing waits on
 * it: the build goes to a side folder, live-<tag>, and runs from there; the next update moves it into live.
 * @param {string} live @param {string} next @param {string} tag the commit, short
 * @param {Parameters<typeof moveAside>[1]} [deps]
 * @returns {Promise<{ dir: string, aside: string | null, held: string | null }>} where the build is now; held: why live wasn't used
 */
export async function installBuild(live, next, tag, deps = {}) {
  const rename = deps.rename || fs.renameSync;
  const moved = await moveAside(live, deps);
  if (moved.ok) {
    try { rename(next, live); }
    catch (error) { if (moved.aside) fs.renameSync(moved.aside, live); throw error; }
    return { dir: live, aside: moved.aside, held: null };
  }
  let dir = `${live}-${tag}`;
  if (fs.existsSync(dir)) dir = `${dir}-${(deps.now || Date.now)()}`;
  rename(next, dir);
  return { dir, aside: null, held: moved.code };
}

/**
 * Side-folder builds (live-<tag>) other than the ones to keep, removed best effort.
 * @param {string} live @param {string[]} keep folders still in use (the new build, the one just stopped)
 * @returns {string[]} the folders still there
 */
export function removeSideBuilds(live, keep) {
  const dir = path.dirname(live);
  const prefix = `${path.basename(live)}-`;
  const kept = new Set(keep.map((k) => path.resolve(k).toLowerCase()));
  const left = [];
  for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    const full = path.join(dir, name);
    if (!name.startsWith(prefix) || kept.has(path.resolve(full).toLowerCase())) continue;
    try { fs.rmSync(full, { recursive: true, force: true }); }
    catch { left.push(full); }
  }
  return left;
}
