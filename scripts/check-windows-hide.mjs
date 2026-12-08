#!/usr/bin/env node
// Every child process the app, the gateway, its scripts and bin start must pass windowsHide: true. On Windows a child
// of a parent with no console (the tray app, a detached supervisor, the gateway as a service) otherwise opens a visible
// console window for each git, tailscale, taskkill or ssh it runs (2026-12-07: the live demo flashed
// "C:\Program Files\Git\mingw64\..." windows on the user's screen every minute).
//
//   node scripts/check-windows-hide.mjs      exit 1 and list each call that lacks it
//
// A call whose options come from elsewhere (a variable or a helper that already sets windowsHide) says so with a
// `// windows-hide: <where>` comment on the call's first line.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIRS = ['app', 'src', 'scripts', 'bin'];
const CALL = /(?<![\w.$])(?:(?:child_process|cp|childProcess)\.)?(spawn|spawnSync|execFile|execFileSync|exec|execSync|fork)\s*\(/g;

/** @param {string} dir @returns {string[]} */
function files(dir) {
  const abs = path.join(root, dir);
  if (!fs.existsSync(abs)) return [];
  /** @type {string[]} */
  const out = [];
  for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const rel = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...files(rel));
    else if (/\.(m?js|cjs)$/.test(e.name)) out.push(rel);
  }
  return out;
}

/** The text of a call from its opening parenthesis to the matching close. @param {string} src @param {number} open */
function callText(src, open) {
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    const c = src[i];
    if (c === '(') depth += 1;
    else if (c === ')') { depth -= 1; if (depth === 0) return src.slice(open, i + 1); }
  }
  return src.slice(open);
}

/** Each child-process call in one file's source that lacks windowsHide: its line and text. @param {string} src */
export function missingWindowsHide(src) {
  // Only files that load child_process can start one; a regex's .exec( or a local exec() helper is not a process.
  if (!/['"](node:)?child_process['"]/.test(src)) return [];
  const imported = new Set();
  for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"](?:node:)?child_process['"]/g)) for (const n of m[1].split(',')) imported.add(n.trim().split(/\s+as\s+/).pop());
  for (const m of src.matchAll(/(?:const|let|var)\s*\{([^}]*)\}\s*=\s*(?:await\s+import\(|require\()\s*['"](?:node:)?child_process['"]/g)) for (const n of m[1].split(',')) imported.add(n.trim().split(/\s*:\s*/).pop());
  const namespaced = /(?:import\s+\*\s+as\s+|import\s+)(child_process|cp|childProcess)\s+from\s*['"](?:node:)?child_process['"]/.test(src)
    || /(?:const|let|var)\s+(child_process|cp|childProcess)\s*=\s*(?:await\s+import\(|require\()\s*['"](?:node:)?child_process['"]/.test(src);
  /** @type {{line: number, text: string}[]} */
  const out = [];
  // Imported under another name (spawn as spawnProcess): that name is the call.
  const locals = [...imported].filter((n) => /^[\w$]+$/.test(n));
  const calls = [...(namespaced ? src.matchAll(CALL) : []), ...(locals.length ? src.matchAll(new RegExp(`(?<![\\w.$])(${locals.join('|')})\\s*\\(`, 'g')) : [])];
  const seen = new Set();
  for (const m of calls) {
    const qualified = m[0].includes('.');
    if (namespaced && !qualified && !imported.has(m[1])) continue;
    if (seen.has(m.index)) continue;
    seen.add(m.index);
    const start = /** @type {number} */ (m.index);
    const lineStart = src.lastIndexOf('\n', start) + 1;
    const lineEnd = src.indexOf('\n', start);
    const firstLine = src.slice(lineStart, lineEnd < 0 ? undefined : lineEnd);
    if (/^\s*(\/\/|\*)/.test(firstLine)) continue; // a comment
    if (/\/\/\s*windows-hide:/.test(firstLine)) continue;
    const text = callText(src, start + m[0].length - 1);
    if (/\bwindowsHide\b/.test(text)) continue;
    out.push({ line: src.slice(0, start).split('\n').length, text: firstLine.trim() });
  }
  return out;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  /** @type {string[]} */
  const bad = [];
  for (const f of DIRS.flatMap(files)) {
    for (const b of missingWindowsHide(fs.readFileSync(path.join(root, f), 'utf8'))) bad.push(`${f.replace(/\\/g, '/')}:${b.line}  ${b.text}`);
  }
  if (bad.length) {
    console.error(`These child processes lack windowsHide: true (each opens a console window on Windows from a windowless parent):\n${bad.join('\n')}`);
    process.exit(1);
  }
  console.log('Every child process in app/, src/, scripts/ and bin/ passes windowsHide.');
}
