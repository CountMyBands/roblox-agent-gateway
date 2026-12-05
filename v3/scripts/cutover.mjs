#!/usr/bin/env node
// The cut-over (docs/CUTOVER.md, docs/REBUILD-PLAN.md §6.1 and §6.3): turns a
// checkout with v2 at the root and v3 in v3/ into one where v3 is the
// product. In one pass it
//   1. deletes v2's files (V2_TREES and V2_FILES below; KEEP stays),
//   2. moves every file in v3/ to the root (v3/node_modules is dropped:
//      run `npm ci` after), merging .gitignore and .gitattributes,
//   3. writes package.json: v3's, plus the scripts v2's had that the product
//      needs (CARRIED_SCRIPTS), version without -dev,
//   4. points release.yml's paths at v3's build.files and its test job at
//      `npm run check`,
//   5. rewrites the README's dev block and Markdown links that crossed v3/,
//   6. flips the one switch: GATEWAY_RELEASE = true in src/constants/app.js
//      (v2's ports and full mode; the data folder stays agent-gateway-v3),
// and prints a summary. It checks everything before it changes anything, and
// refuses when v3/ is gone (already cut over) or a file is in neither list.
//
//   node v3/scripts/cutover.mjs --repo <dir> [--rehearsal]   a copy (git archive HEAD | tar -x -C <dir>)
//   node v3/scripts/cutover.mjs --plan [--repo <dir>]        what it would do; changes nothing
//   node v3/scripts/cutover.mjs --for-real                   the user's checkout, at the cut-over only
//
// --repo defaults to the checkout this script is in. A git checkout (a .git
// folder) is refused without --for-real, except a throwaway clone with
// --rehearsal; this script's own checkout is refused without --for-real.
// --rehearsal reports the readiness checks (clean tree, tag v2-final, the app
// shell in v3) instead of refusing on them; it cannot be combined with
// --for-real.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ------------------------------------------------------------------ the lists

/** v2's trees: every file under them is v2's and is deleted (except KEEP). */
export const V2_TREES = ['electron/', 'lib/', 'public/', 'client/', 'test/'];

/** v2's single files at the root and in scripts/ (scripts/ also receives v3's). */
export const V2_FILES = [
  'ARCHITECTURE.md', 'README.md', 'config.json', 'server.js', 'package.json', 'package-lock.json',
  'scripts/generate-icons.mjs', 'scripts/install-device.mjs', 'scripts/install-startup.ps1', 'scripts/launch-hidden.vbs',
  'scripts/probe-all-tools.mjs', 'scripts/probe-concurrency.mjs', 'scripts/smoke-live.mjs', 'scripts/tray.ps1',
  'reference/screening-prompt.md',
];

/**
 * What stays from the root, and why. A file v3 also has at the same path is
 * replaced by v3's, merged (MERGED), or refused (under OWN_TREES).
 * v2's Mac helper sources (lib/recorder/) go with lib/: v3 builds the helper
 * from its own app/mac/build-mac-tools.sh (macToolsIn), and release.yml is
 * pointed there.
 */
export const KEEP = {
  'docs/': 'the plan, inventories and reviews; v3/docs/ (CUTOVER.md) joins them',
  '.github/': 'release.yml, with its paths pointed at v3',
  'reference/': "v3's upload screening reads reference/community-standards.md (SCREENING_STANDARDS_FILE); v3's copy wins",
  '.gitignore': "merged with v3's (bin/ holds v3's launchers now: bin/*/ keeps the bundled rojo, mac-tools and ffmpeg folders ignored)",
  '.gitattributes': "merged with v3's",
  'scripts/update.mjs': 'npm run update (drain, pack, restart through the doorway)',
  'scripts/release-manifest.mjs': "release.yml's latest.json",
  'scripts/prepare-rojo.mjs': 'npm run prepare:rojo (the bundled rojo.exe and Rojo Multiplex plugin in bin/rojo)',
};
/** Kept trees whose files v3 may not replace (a collision there is refused). */
const OWN_TREES = ['docs/', '.github/'];
const MERGED = ['.gitignore', '.gitattributes'];

/** v3's own Mac helper build script, if it has one (the app shell's). @param {string[]} v3Files */
export const macToolsIn = (v3Files) => v3Files.find((f) => f === 'build-mac-tools.sh' || f.endsWith('/build-mac-tools.sh')) ?? null;

/** v3 files whose job ends with the cut-over: not moved (git history keeps them). */
export const V3_DROP = ['scripts/cutover.mjs', 'test/cutover.test.mjs'];

/** v2's package.json scripts the product needs, carried when v3 has none of that name; [name, needs devDependency]. */
export const CARRIED_SCRIPTS = [['update', 'electron-builder'], ['pack', 'electron-builder'], ['build', 'electron-builder'], ['start', 'electron'], ['start:hidden', 'electron'], ['prepare:rojo', null]];

/** The one switch (src/constants/app.js). */
export const SWITCH_FILE = 'src/constants/app.js';
const SWITCH_OFF = 'export const GATEWAY_RELEASE = false;';
const SWITCH_ON = 'export const GATEWAY_RELEASE = true;';

/** The README's dev block, between these markers, becomes RELEASE_README. */
const README_START = '<!-- cut-over: from here';
const README_END = '<!-- cut-over: to here -->';
const RELEASE_README = `# Roblox Agent Gateway

One MCP endpoint for AI agents across every machine running Roblox Studio, with every rule visible and editable. The plan it was built to is [\`docs/REBUILD-PLAN.md\`](docs/REBUILD-PLAN.md).

v3 replaced v2 in one cut-over commit ([\`docs/CUTOVER.md\`](docs/CUTOVER.md)); the rollback point is the tag \`v2-final\`.`;

/** release.yml's build files when v3's package.json has none yet (rehearsals only). */
const FALLBACK_FILES = ['package.json', 'src/**/*', 'dashboard/**/*', 'reference/**/*'];

// ------------------------------------------------------------------ helpers

const posix = (/** @type {string} */ p) => p.split(path.sep).join('/');
const inTree = (/** @type {string} */ f, /** @type {string} */ t) => (t.endsWith('/') ? f.startsWith(t) : f === t);

/** Every file to consider, repo-relative with '/': git's tracked and untracked-not-ignored files, or a walk of a plain copy. @param {string} repo */
function listFiles(repo) {
  if (fs.existsSync(path.join(repo, '.git'))) {
    const out = execFileSync('git', ['-C', repo, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    return [...new Set(out.split('\0').filter(Boolean))].filter((f) => fs.existsSync(path.join(repo, f))).sort();
  }
  /** @type {string[]} */
  const found = [];
  const walk = (/** @type {string} */ dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === '.git') continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p); else found.push(posix(path.relative(repo, p)));
    }
  };
  walk(repo);
  return found.sort();
}

/** @param {string} file */
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

/** Removes empty folders upward from dir, stopping at stop. @param {string} dir @param {string} stop */
function pruneUp(dir, stop) {
  while (dir.startsWith(stop) && dir !== stop) {
    try { if (fs.readdirSync(dir).length) return; fs.rmdirSync(dir); } catch { return; }
    dir = path.dirname(dir);
  }
}

/** The merged .gitignore: v2's, with bin/ narrowed to the bundled binaries, plus v3's own lines. @param {string} v2 @param {string} v3 */
export function mergeGitignore(v2, v3) {
  const eol = v2.includes('\r\n') ? '\r\n' : '\n';
  const lines = v2.split(/\r?\n/).flatMap((l) => (l.trim() === 'bin/' ? ['bin/*/'] : [l]));
  const have = new Set(lines.map((l) => l.trim()));
  const extra = v3.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#') && l !== '!bin/' && !have.has(l));
  while (lines.length && !lines.at(-1)?.trim()) lines.pop();
  return `${[...lines, ...(extra.length ? ['', '# From v3', ...extra] : [])].join(eol)}${eol}`;
}

/** The merged .gitattributes: v2's lines, then v3's that v2 lacks. @param {string} v2 @param {string} v3 */
export function mergeGitattributes(v2, v3) {
  const lines = v2.split(/\r?\n/);
  while (lines.length && !lines.at(-1)?.trim()) lines.pop();
  const have = new Set(lines.map((l) => l.trim()));
  const extra = v3.split(/\r?\n/).filter((l) => l.trim() && !have.has(l.trim()));
  return `${[...lines, ...extra].join('\n')}\n`;
}

/**
 * release.yml with its paths filter on the product's build files and its test
 * job on `npm run check`, and its Mac job on the Mac helper's build script.
 * @param {string} text @param {string[]} paths @param {string|null} [macTools] repo-relative build-mac-tools.sh
 */
export function rewriteRelease(text, paths, macTools = null) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const block = /( {4}paths:\r?\n)((?: {6}- .*\r?\n)+)/;
  if (!block.test(text)) throw new Error("release.yml has no 'paths:' list under on.push");
  let out = text.replace(block, (_m, head) => `${head}${paths.map((p) => `      - "${p}"${eol}`).join('')}`);
  const test = /( {6}- run: npm ci\r?\n {6}- run: )npm test(\r?\n)/;
  if (!test.test(out)) throw new Error("release.yml's test job no longer ends in `npm ci` then `npm test`");
  out = out.replace(test, '$1npm run check$2');
  if (macTools) {
    const mac = /(- run: sh )\S*build-mac-tools\.sh( bin\/mac-tools)/;
    if (!mac.test(out)) throw new Error("release.yml's Mac job no longer runs build-mac-tools.sh bin/mac-tools");
    out = out.replace(mac, `$1${macTools}$2`);
  }
  return out;
}

/** The paths filter for build files ('src/**\/*' → 'src/**'), plus the lock file and the workflow. @param {string[]} files */
export function releasePaths(files) {
  const fromFiles = files.filter((f) => !f.startsWith('!')).map((f) => f.replace(/\/\*\*\/\*$/, '/**').replace(/\/\*$/, '/**'));
  return [...new Set([...fromFiles, 'package-lock.json', '.github/workflows/release.yml'])];
}

/**
 * Markdown links that cross v3/'s edge, rewritten for the new layout. A link
 * from a moved file out of v3/ (../docs/X from v3/README.md), or from a kept
 * file into v3/ (../v3/src/X from docs/X.md).
 * @param {string} text @param {string} from the file's repo-relative path before @param {string} to after
 */
export function fixLinks(text, from, to) {
  return text.replace(/\]\(([^)\s#]+)(#[^)\s]*)?\)/g, (whole, target, hash = '') => {
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('/')) return whole;
    const abs = path.posix.normalize(path.posix.join(path.posix.dirname(from), target));
    if (abs.startsWith('../')) return whole;
    const moved = abs.startsWith('v3/') ? abs.slice('v3/'.length) : abs;
    const rel = path.posix.relative(path.posix.dirname(to) || '.', moved) || '.';
    const before = path.posix.relative(path.posix.dirname(from) || '.', abs) || '.';
    if (rel === before && moved === abs) return whole;
    return `](${rel}${hash})`;
  });
}

// ------------------------------------------------------------------ the plan

/**
 * Everything the cut-over would do to repo, and every reason it should not.
 * Reads only. @param {string} repo
 */
export function plan(repo) {
  /** @type {string[]} refusals: the cut-over must not run */
  const refuse = [];
  /** @type {string[]} readiness: refusals --rehearsal reports instead */
  const ready = [];
  /** @type {string[]} */
  const notes = [];
  if (!fs.existsSync(path.join(repo, 'v3', 'package.json'))) {
    return { refuse: [`${repo} has no v3/package.json: already cut over, or not this repo. Nothing done.`], ready, notes };
  }
  const isGit = fs.existsSync(path.join(repo, '.git'));
  const files = listFiles(repo);
  const v3Files = files.filter((f) => f.startsWith('v3/')).map((f) => f.slice('v3/'.length));
  const rootFiles = files.filter((f) => !f.startsWith('v3/'));

  const keepKey = (/** @type {string} */ f) => Object.keys(KEEP).find((k) => inTree(f, k));
  /** @type {string[]} */ const del = [];
  /** @type {string[]} */ const keep = [];
  /** @type {string[]} */ const unknown = [];
  for (const f of rootFiles) {
    if (V2_FILES.includes(f)) del.push(f);
    else if (keepKey(f)) keep.push(f);
    else if (V2_TREES.some((t) => inTree(f, t))) del.push(f);
    else unknown.push(f);
  }
  if (unknown.length) refuse.push(`files in neither list (add each to V2_FILES or KEEP in scripts/cutover.mjs): ${unknown.join(', ')}`);

  const move = v3Files.filter((f) => !V3_DROP.includes(f));
  const replaced = [];
  for (const f of move) {
    if (!rootFiles.includes(f) || del.includes(f) || MERGED.includes(f)) continue;
    if (!OWN_TREES.some((t) => inTree(f, t))) { replaced.push(f); continue; }
    refuse.push(`v3/${f} would overwrite the kept ${f}`);
  }
  // Untracked, ignored files at the root (bin/rojo, dist) stay; a moved file must not land on one.
  for (const f of move) if (!rootFiles.includes(f) && fs.existsSync(path.join(repo, f))) refuse.push(`v3/${f} would overwrite ${f}, which is not tracked (an ignored file at the root)`);

  // The switch, the README markers and release.yml, checked before anything changes.
  const switchText = v3Files.includes(SWITCH_FILE) ? fs.readFileSync(path.join(repo, 'v3', SWITCH_FILE), 'utf8') : '';
  if (switchText.split(SWITCH_OFF).length !== 2) refuse.push(`v3/${SWITCH_FILE} must hold exactly one '${SWITCH_OFF}'`);
  const readme = v3Files.includes('README.md') ? fs.readFileSync(path.join(repo, 'v3', 'README.md'), 'utf8') : '';
  if (!readme.includes(README_START) || !readme.includes(README_END)) refuse.push(`v3/README.md lacks the '${README_START}' … '${README_END}' markers`);
  const releaseFile = '.github/workflows/release.yml';
  if (!rootFiles.includes(releaseFile)) refuse.push(`${releaseFile} is missing`);

  // package.json: v3's, with v2's product scripts and build identity.
  const v2Pkg = rootFiles.includes('package.json') ? readJson(path.join(repo, 'package.json')) : {};
  const v3Pkg = readJson(path.join(repo, 'v3', 'package.json'));
  const pkg = structuredClone(v3Pkg);
  pkg.version = String(pkg.version ?? '3.0.0').replace(/-dev$/, '');
  // Scripts that run a file the cut-over drops (npm run cutover:plan) go with it.
  pkg.scripts = Object.fromEntries(Object.entries(pkg.scripts ?? {}).filter(([, cmd]) => !V3_DROP.some((f) => String(cmd).includes(f))));
  const devDeps = { ...pkg.dependencies, ...pkg.devDependencies };
  /** @type {string[]} */ const carried = [];
  for (const [name, needs] of CARRIED_SCRIPTS) {
    if (pkg.scripts[name] || !v2Pkg.scripts?.[name]) continue;
    if (needs && !devDeps[needs]) { ready.push(`v2's "${name}" script needs ${needs}, which v3's package.json does not have (the app shell)`); continue; }
    pkg.scripts[name] = v2Pkg.scripts[name];
    carried.push(name);
  }
  if (!pkg.main || !v3Files.includes(posix(path.normalize(pkg.main)))) ready.push(`v3's package.json has no "main" that exists in v3/ (the app shell): ${pkg.main ?? 'none'}`);
  if (!pkg.build) {
    ready.push('v3\'s package.json has no "build" (electron-builder config; the app shell)');
  } else {
    for (const key of ['appId', 'productName']) {
      if (pkg.build[key] !== v2Pkg.build?.[key]) ready.push(`build.${key} is ${JSON.stringify(pkg.build[key])}, v2's is ${JSON.stringify(v2Pkg.build?.[key])}: the same app identity keeps the install, the Mac's permissions and npm run update's exe`);
    }
  }
  const buildFiles = Array.isArray(pkg.build?.files) ? pkg.build.files : null;
  const files4release = buildFiles ?? [...FALLBACK_FILES, ...(pkg.main ? [`${pkg.main.split('/')[0]}/**/*`] : [])];
  if (!buildFiles) notes.push(`release.yml paths use a stand-in build.files list until the app shell sets one: ${files4release.join(', ')}`);
  for (const need of ['src/', 'dashboard/', 'reference/']) {
    if (buildFiles && !buildFiles.some((f) => f.startsWith(need))) ready.push(`build.files does not pack ${need} (the gateway needs it at run time)`);
  }
  // The Mac helper release.yml builds: v3's own (app/mac/build-mac-tools.sh).
  const macTools = macToolsIn(v3Files);
  if (!macTools) ready.push("v3 has no build-mac-tools.sh (the app shell's app/mac/): the release could not build the Mac helper");

  if (isGit) {
    const status = execFileSync('git', ['-C', repo, 'status', '--porcelain'], { encoding: 'utf8' }).trim();
    if (status) ready.push(`the working tree has changes (the cut-over is one commit of a clean tree):\n${status.split('\n').slice(0, 20).join('\n')}`);
    try { execFileSync('git', ['-C', repo, 'rev-parse', '-q', '--verify', 'refs/tags/v2-final'], { stdio: 'ignore' }); } catch { ready.push('there is no tag v2-final (the rollback point): git tag v2-final <last v2 commit>'); }
  }

  const release = releasePaths(files4release);
  // The release.yml rewrite, tried now, so it cannot fail half-way through the cut-over.
  if (rootFiles.includes(releaseFile)) {
    try { rewriteRelease(fs.readFileSync(path.join(repo, releaseFile), 'utf8'), release, macTools); } catch (e) { refuse.push(`${releaseFile}: ${/** @type {Error} */ (e).message}`); }
  }

  return {
    refuse, ready, notes, isGit, del, keep, move, replaced, carried, pkg, releaseFile, macTools,
    release, drop: v3Files.filter((f) => V3_DROP.includes(f)),
  };
}

// ------------------------------------------------------------------ doing it

/** @param {string} repo @param {ReturnType<typeof plan>} p */
export function apply(repo, p) {
  const at = (/** @type {string} */ f) => path.join(repo, f);
  const v3 = at('v3');
  const v2Ignore = fs.existsSync(at('.gitignore')) ? fs.readFileSync(at('.gitignore'), 'utf8') : '';
  const v2Attrs = fs.existsSync(at('.gitattributes')) ? fs.readFileSync(at('.gitattributes'), 'utf8') : '';

  for (const f of /** @type {string[]} */ (p.del)) { fs.rmSync(at(f), { force: true }); pruneUp(path.dirname(at(f)), repo); }

  for (const f of /** @type {string[]} */ (p.move)) {
    const from = path.join(v3, f);
    const to = at(f);
    if (MERGED.includes(f) && fs.existsSync(to)) {
      const mine = fs.readFileSync(from, 'utf8');
      fs.writeFileSync(to, f === '.gitignore' ? mergeGitignore(v2Ignore, mine) : mergeGitattributes(v2Attrs, mine), 'utf8');
      continue;
    }
    fs.mkdirSync(path.dirname(to), { recursive: true });
    if (/\.md$/i.test(f)) {
      fs.writeFileSync(to, fixLinks(fs.readFileSync(from, 'utf8'), `v3/${f}`, f), 'utf8');
    } else {
      fs.renameSync(from, to);
    }
  }
  // Kept Markdown pointing into v3/.
  for (const f of /** @type {string[]} */ (p.keep)) {
    if (!/\.md$/i.test(f) || !fs.existsSync(at(f))) continue;
    const text = fs.readFileSync(at(f), 'utf8');
    const fixed = fixLinks(text, f, f);
    if (fixed !== text) fs.writeFileSync(at(f), fixed, 'utf8');
  }
  fs.rmSync(v3, { recursive: true, force: true });

  const pkgText = `${JSON.stringify(p.pkg, null, 2)}\n`;
  fs.writeFileSync(at('package.json'), pkgText, 'utf8');

  const readme = fs.readFileSync(at('README.md'), 'utf8');
  const start = readme.indexOf(README_START);
  const end = readme.indexOf(README_END) + README_END.length;
  fs.writeFileSync(at('README.md'), `${readme.slice(0, start)}${RELEASE_README}${readme.slice(end)}`, 'utf8');

  fs.writeFileSync(at(p.releaseFile), rewriteRelease(fs.readFileSync(at(p.releaseFile), 'utf8'), p.release, p.macTools), 'utf8');

  const sw = fs.readFileSync(at(SWITCH_FILE), 'utf8');
  fs.writeFileSync(at(SWITCH_FILE), sw.replace(SWITCH_OFF, SWITCH_ON), 'utf8');

  /** @type {string[]} moved files git would not add (an ignore rule matches) */
  let ignored = [];
  if (p.isGit) {
    // check-ignore prints the matching paths (exit 0), or nothing (exit 1).
    const r = spawnSync('git', ['-C', repo, 'check-ignore', '--stdin'], { input: p.move.join('\n'), encoding: 'utf8' });
    ignored = r.status === 0 ? r.stdout.split('\n').filter(Boolean) : [];
  }
  /** @type {string[]} files `git add -A` would pick up that are neither moved nor kept (once ignored by v2's rules) */
  let stray = [];
  if (p.isGit) {
    const known = new Set([...p.move, ...p.keep]);
    stray = execFileSync('git', ['-C', repo, 'ls-files', '-z', '--others', '--exclude-standard'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
      .split('\0').filter((f) => f && !known.has(f));
  }
  return { ignored, stray };
}

/** @param {ReturnType<typeof plan>} p @param {{ignored?: string[], stray?: string[]}} [done] */
function summary(p, done) {
  const by = (/** @type {string[]} */ list) => {
    /** @type {Map<string, number>} */ const m = new Map();
    for (const f of list) { const top = f.includes('/') ? `${f.split('/')[0]}/` : f; m.set(top, (m.get(top) ?? 0) + 1); }
    return [...m].map(([k, n]) => (n > 1 || k.endsWith('/') ? `${k} (${n})` : k)).join(', ');
  };
  const lines = [
    `Deleted (v2), ${p.del?.length ?? 0} files: ${by(p.del ?? [])}`,
    `Kept, ${p.keep?.length ?? 0} files: ${by(p.keep ?? [])}${p.replaced?.length ? `; replaced by v3's: ${p.replaced.join(', ')}` : ''}`,
    `Moved from v3/, ${p.move?.length ?? 0} files: ${by(p.move ?? [])}; merged: ${MERGED.join(', ')}; not moved: ${(p.drop ?? []).join(', ') || 'none'}; v3/node_modules dropped (run npm ci)`,
    `package.json: v3's, version ${p.pkg?.version}, scripts carried from v2: ${p.carried?.join(', ') || 'none'}`,
    `release.yml: paths ${p.release?.join(', ')}; test job runs npm run check`,
    `Switch: ${SWITCH_FILE} GATEWAY_RELEASE = true (ports 4747/4750/4760, plugin 34871, device agents 4747, mode full; data folder stays agent-gateway-v3)`,
  ];
  for (const n of p.notes ?? []) lines.push(`Note: ${n}`);
  if (done?.ignored?.length) lines.push(`WARNING: git would not add these moved files (an ignore rule matches); add them with git add -f or fix .gitignore: ${done.ignored.join(', ')}`);
  if (done?.stray?.length) lines.push(`WARNING: git add -A would also add these files, which are neither v3's nor kept (ignored by v2's .gitignore until now); ignore or remove them before committing: ${done.stray.slice(0, 30).join(', ')}${done.stray.length > 30 ? ` and ${done.stray.length - 30} more` : ''}`);
  return lines.join('\n');
}

// ------------------------------------------------------------------ v2 idle: no test copies, nothing in flight

const V2_PORT_DEFAULT = 4747; // not-a-rule: v2's own default port, read from v2's config.json when it has one
const V2_ASK_TIMEOUT_MS = 5000; // not-a-rule: how long --plan/--for-real wait for v2's answer

/**
 * One read-only tool on v2's running gateway, as an agent calls it: its answer's text.
 * @param {number} port @param {string} name @param {string} intent
 * @returns {Promise<string>}
 */
async function callV2Tool(port, name, intent) {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const client = new Client({ name: 'cutover-check', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)));
  try {
    const r = await client.callTool({ name, arguments: { intent } }, undefined, { timeout: V2_ASK_TIMEOUT_MS });
    return (/** @type {*} */ (r).content ?? []).filter((/** @type {*} */ c) => c.type === 'text').map((/** @type {*} */ c) => c.text).join('\n');
  } finally { await client.close().catch(() => {}); }
}

/** @param {number} port */
const listV2Studios = (port) => callV2Tool(port, 'list_roblox_studios', 'Cut-over check: no v2 test copies may be open');
/** @param {number} port */
const v2Status = (port) => callV2Tool(port, 'gateway_status', 'Cut-over check: nothing may be in flight');

/** @param {string} v2Dir @returns {number} v2's port, from its config.json */
function v2Port(v2Dir) {
  try { return Number(JSON.parse(fs.readFileSync(path.join(v2Dir, 'config.json'), 'utf8')).port) || V2_PORT_DEFAULT; } catch { return V2_PORT_DEFAULT; }
}
const V2_DIR = path.join(process.env.APPDATA ?? '', 'roblox-agent-gateway');

/**
 * What v2 still has in flight, from its gateway_status (CUTOVER.md precondition 4): calls other than
 * this check's own, playtests, and uploads waiting for approval. The cut-over must not cut any of them off.
 * @param {{status?: (port: number) => Promise<string>, v2Dir?: string}} [o]
 * @returns {Promise<{busy: string[]}|{unknown: string}>}
 */
export async function v2InFlight({ status = v2Status, v2Dir = V2_DIR } = {}) {
  const port = v2Port(v2Dir);
  /** @type {*} */
  let s;
  try { s = JSON.parse(await status(port)); } catch (e) { return { unknown: `v2's gateway_status on ${port}: ${/** @type {Error} */ (e).message}` }; }
  const own = new Set(['gateway_status', 'list_roblox_studios']);
  const calls = (Array.isArray(s?.activeCalls) ? s.activeCalls : []).filter((c) => !own.has(c?.tool));
  const playtests = Object.entries(s?.playtests ?? {}).filter(([, p]) => p?.holder || (Array.isArray(p?.waiting) && p.waiting.length));
  const pending = Number(s?.assets?.pending) || 0;
  const busy = [];
  if (calls.length) busy.push(`${calls.length} call(s) in flight (${calls.map((c) => `${c.tool} on ${c.targetStudioId ?? c.backend}`).join(', ')})`);
  if (playtests.length) busy.push(`${playtests.length} playtest(s) running or queued (${playtests.map(([id, p]) => `${id}${p?.holder?.label ? `: ${p.holder.label}` : ''}`).join(', ')})`);
  if (pending) busy.push(`${pending} upload(s) waiting for approval (approve or decline them, or the agent cancels)`);
  return { busy };
}

/**
 * The test copies v2 has open, from v2's list_roblox_studios (testCopy: true). They stay invisible to v3,
 * which would never sweep, count or close them (parity N2), so the cut-over waits until none are open.
 * @param {{list?: (port: number) => Promise<string>, v2Dir?: string}} [o]
 * @returns {Promise<{ids: string[]}|{unknown: string}>}
 */
export async function openV2TestCopies({ list = listV2Studios, v2Dir = V2_DIR } = {}) {
  const port = v2Port(v2Dir);
  let text;
  try { text = await list(port); } catch (e) { return { unknown: `v2 did not answer on ${port} (${/** @type {Error} */ (e).message})` }; }
  /** @type {*} */
  let body;
  try { body = JSON.parse(text); } catch { return { unknown: "v2's list_roblox_studios answer was not JSON" }; }
  const studios = Array.isArray(body) ? body : Array.isArray(body?.studios) ? body.studios : null;
  if (!studios) return { unknown: "v2's answer had no studio list" };
  return { ids: studios.filter((s) => s?.testCopy === true).map((s) => String(s.target_studio_id ?? '?')) };
}

// ------------------------------------------------------------------ main

async function main() {
  const args = process.argv.slice(2);
  const opt = (/** @type {string} */ name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const own = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const repo = path.resolve(opt('--repo') ?? own);
  const forReal = args.includes('--for-real');
  const rehearsal = args.includes('--rehearsal');
  const planOnly = args.includes('--plan');
  const say = (/** @type {string} */ s) => console.log(`[cutover] ${s}`);

  if (forReal && rehearsal) { console.error('[cutover] --rehearsal skips the readiness checks, so it cannot be combined with --for-real.'); return 2; }
  // This script's own checkout only ever with --for-real; another git checkout
  // (a throwaway clone) also with --rehearsal, to rehearse the git checks.
  const ownCheckout = repo.toLowerCase() === own.toLowerCase();
  const checkout = ownCheckout || fs.existsSync(path.join(repo, '.git'));
  if (checkout && !forReal && !planOnly && (ownCheckout || !rehearsal)) {
    console.error(`[cutover] ${repo} is ${ownCheckout ? "this script's own checkout" : 'a git checkout'}. The cut-over runs there only with --for-real, at the cut-over (docs/CUTOVER.md). Rehearse on a copy: git archive HEAD | tar -x -C <dir>, then --repo <dir> --rehearsal.`);
    return 2;
  }

  const p = plan(repo);
  // --override-idle "<why>": the owner chose to cut over while v2 is busy (precondition 4); what is busy is listed, not refused.
  const overrideIdle = opt('--override-idle');
  if (args.includes('--override-idle') && !overrideIdle) { console.error('[cutover] --override-idle needs a reason in quotes (who decided, and why).'); return 2; }
  if ((forReal || planOnly) && ownCheckout) {
    const idle = /** @type {string[]} */ ([]);
    const copies = await openV2TestCopies();
    if ('ids' in copies && copies.ids.length) idle.push(`v2 has ${copies.ids.length} test copy(ies) open (${copies.ids.join(', ')}): v3 can't see them, so close them first (close_studio) or wait for them to close`);
    else if ('unknown' in copies) p.notes.push(`could not read v2's open test copies (${copies.unknown}): check gateway_status by hand, none may be open`);
    const flight = await v2InFlight();
    if ('busy' in flight && flight.busy.length) idle.push(`v2 is not idle: ${flight.busy.join('; ')}`);
    else if ('unknown' in flight) p.notes.push(`could not read v2's gateway_status (${flight.unknown}): check by hand that nothing is in flight`);
    if (overrideIdle) for (const item of idle) p.notes.push(`OVERRIDDEN (${overrideIdle}): ${item}`);
    else p.ready.push(...idle);
  }
  if (p.refuse.length) { console.error(`[cutover] refused, nothing changed:\n- ${p.refuse.join('\n- ')}`); return 1; }
  if (p.ready.length) {
    const list = `- ${p.ready.join('\n- ')}`;
    if (!rehearsal && !planOnly) { console.error(`[cutover] not ready, nothing changed:\n${list}\n(--rehearsal runs anyway on a copy)`); return 1; }
    say(`not ready for the real cut-over (${planOnly ? 'plan' : 'rehearsal: going on'}):\n${list}`);
  }
  if (planOnly) { say(`plan for ${repo}, nothing changed:\n${summary(p)}`); return 0; }

  const done = apply(repo, p);
  say(`done in ${repo}:\n${summary(p, done)}`);
  say(forReal
    ? 'next: npm ci, npm run check, git add -A, commit "Cut-over: v3 replaces v2", then npm run update (docs/CUTOVER.md)'
    : 'next (in the copy): npm ci, npm run check');
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main();
