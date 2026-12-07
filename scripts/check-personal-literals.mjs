// Fails when code holds a value tied to one person's setup: the gateway is
// for everyone, so who owns what, which machine does what and where things
// live are settings, never literals (2026-12-07: "no special rules for my
// devices; the gateway should be for everyone and easily customizable").
//
// Code only (comments are history, not behaviour) in src/, app/, dashboard/
// and scripts/; the Studio plugin's vendored packages are skipped. It fails on:
//   - a path inside a real user's home folder (C:\Users\<name>, /Users/<name>,
//     /home/<name>); placeholders such as you, me, tester and user are fine;
//   - a tailnet host name (<host>.tail<hex>.ts.net);
//   - a Roblox-sized numeric id (9+ digits) in a string;
//   - this install's own machines (the machines file in the data folder, when
//     there is one): a machine's label as a string, or its id compared,
//     assigned to a machine field or used as a Studio id prefix ('<id>:');
//   - any word in RAG_PERSONAL_LITERALS (comma-separated), as a whole word in a string.
// A line that must keep such a value (a test fixture's own placeholder, a
// platform folder) says why with `// not-personal: <reason>`.
//
//   node scripts/check-personal-literals.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripComments } from './check-hidden-rules.mjs';
import { DATA_FOLDER_NAME, DATA_MACHINES_FILE } from '../src/constants/data.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SELF = fileURLToPath(import.meta.url);
const DIRS = ['src', 'app', 'dashboard', 'scripts'];
const SKIP = /[\\/](node_modules|Packages|rbx_dom_lua|build|fmt)([\\/]|$)/;
const PLACEHOLDER = '(?:you|me|tester|user|username|name|someone|example|Shared|Public|<[^>]*>|\\$\\{[^}]*\\}|%[A-Z_]+%)';
const HOME_PATH = new RegExp(String.raw`(?:\b[A-Za-z]:[\\/]{1,2}Users[\\/]{1,2}|(?<![\w.])\/Users\/|(?<![\w.])\/home\/)(?!${PLACEHOLDER}(?:[\\/'"\x60\s]|$))[A-Za-z0-9._-]+`, 'i');
const TAILNET_HOST = /\b[a-z0-9-]+\.tail[0-9a-f]{3,}\.ts\.net\b/i;
const LONG_ID_STRING = /(['"`])\d{9,}\1/;
/** Words the code uses for roles and kinds ('agent' asked, owner 'user'): a machine with such an id is not looked for in code. */
const ROLE_WORDS = new Set(['agent', 'user', 'hub', 'local', 'dashboard', 'device', 'machine', 'ssh', 'app']);

/** @param {string} dir @returns {string[]} */
function files(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return SKIP.test(p + path.sep) ? [] : files(p);
    return /\.(m?js|html)$/.test(e.name) && p !== SELF ? [p] : [];
  });
}

/** Comments out, line numbers kept. @param {string} text */
function codeOnly(text) {
  const stripped = stripComments(text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')));
  return stripped.split(/\r?\n/);
}

const escape = (/** @type {string} */ s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * This install's machines, read from the data folder's machines file, if any.
 * @param {string|null} [dataDir] @returns {{ids: string[], labels: string[]}}
 */
export function localMachines(dataDir = defaultDataDir()) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(/** @type {string} */ (dataDir), DATA_MACHINES_FILE), 'utf8'));
    const list = Array.isArray(raw) ? raw : raw.machines ?? [];
    return {
      ids: list.map((/** @type {*} */ m) => String(m.id ?? '')).filter(Boolean),
      labels: list.map((/** @type {*} */ m) => String(m.label ?? '').trim()).filter((l) => l.length >= 3),
    };
  } catch { return { ids: [], labels: [] }; }
}

function defaultDataDir() {
  const base = process.env.APPDATA || (process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support') : path.join(os.homedir(), '.config'));
  return path.join(base, DATA_FOLDER_NAME);
}

/**
 * The patterns a line of code must not match.
 * @param {{ids?: string[], labels?: string[], words?: string[]}} local
 * @returns {{why: string, re: RegExp}[]}
 */
export function patterns({ ids = [], labels = [], words = [] } = {}) {
  const out = [
    { why: "a path in a real user's home folder", re: HOME_PATH },
    { why: 'a tailnet host name', re: TAILNET_HOST },
    { why: 'a Roblox-sized id in a string', re: LONG_ID_STRING },
  ];
  for (const id of ids.filter((i) => !ROLE_WORDS.has(i))) {
    const q = `['"\`]${escape(id)}['"\`]`;
    out.push({ why: `this install's machine id '${id}'`, re: new RegExp(`(?:[=!]==?\\s*${q}|${q}\\s*[=!]==?|\\b(?:machine|machineId|hub|host|target|id)\\s*:\\s*${q}|\\bcase\\s+${q}\\s*:|['"\`]${escape(id)}:)`) });
  }
  for (const label of labels) out.push({ why: `this install's machine name '${label}'`, re: new RegExp(`['"\`]${escape(label)}['"\`]`, 'i') });
  for (const word of words) out.push({ why: `the personal word '${word}'`, re: new RegExp(`['"\`][^'"\`]*\\b${escape(word)}\\b[^'"\`]*['"\`]`, 'i') });
  return out;
}

/**
 * Every personal literal in the code, as printable lines.
 * @param {{root?: string, local?: {ids?: string[], labels?: string[], words?: string[]}}} [o]
 */
export function check({ root = ROOT, local } = {}) {
  const words = String(process.env.RAG_PERSONAL_LITERALS ?? '').split(',').map((w) => w.trim()).filter(Boolean);
  const pats = patterns(local ?? { ...localMachines(), words });
  const found = [];
  for (const file of DIRS.flatMap((d) => files(path.join(root, d)))) {
    const raw = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    codeOnly(fs.readFileSync(file, 'utf8')).forEach((line, i) => {
      if (raw[i]?.includes('not-personal:')) return;
      for (const p of pats) if (p.re.test(line)) { found.push(`${path.relative(root, file)}:${i + 1}  ${p.why}  ${raw[i].trim().slice(0, 160)}`); break; }
    });
  }
  return found;
}

if (process.argv[1] && path.resolve(process.argv[1]) === SELF) {
  const found = check();
  if (found.length) {
    console.error(`Personal literals: ${found.length} value(s) tied to one person's setup in code.\nMake it a setting (src/rules/catalog, read with rules.get) with a default that suits anyone, or derive it (the hub, a machine's OS, the user's home folder). A fixture's placeholder may stay with "// not-personal: <reason>".\n`);
    console.error(found.join('\n'));
    process.exit(1);
  }
  console.log("No personal literals: no user's home paths, tailnet hosts, Roblox ids or this install's machines in code.");
}
