// Each test run keeps its temp files in one folder and removes it when it ends (test/temp.mjs), and removes what a
// killed run left. Here a small test file runs in a temp folder of its own, as `npm test` and as `node --test` run it.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const url = (/** @type {string} */ file) => JSON.stringify(new URL(file, import.meta.url).href);

/** A temp folder for the run under test, and a folder outside it. */
function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runs-'));
  const temp = path.join(root, 'temp');
  const outside = path.join(root, 'outside');
  fs.mkdirSync(temp);
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'keep.txt'), 'keep');
  // NODE_TEST_CONTEXT: node --test inside a test file would otherwise run nothing.
  const env = { ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp, NODE_TEST_CONTEXT: undefined };
  const write = (/** @type {string} */ name, /** @type {string} */ code) => { const file = path.join(root, name); fs.writeFileSync(file, code); return file; };
  const node = (/** @type {string[]} */ ...args) => spawnSync(process.execPath, args, { cwd: path.dirname(HERE), env, encoding: 'utf8', windowsHide: true, timeout: 60_000 });
  /** What the runs left in the temp folder, leaving out the folder all runs share. */
  const left = () => fs.readdirSync(temp, { recursive: true }).map(String).filter((f) => f !== 'rag-tests');
  return { root, temp, outside, env, write, node, left };
}

/** A test file that makes a temp folder with a junction in it, says where, then does `end`. */
const testFile = (/** @type {string} */ outside, /** @type {string} */ end) => `
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from ${url('./helpers.mjs')};
test('makes a temp folder', () => {
  const dir = tmpDir();
  fs.symlinkSync(${JSON.stringify(outside)}, path.join(dir, 'node_modules'), 'junction');
  fs.writeFileSync(${JSON.stringify(path.join(outside, 'made.txt'))}, dir);
  ${end}
});
`;

const NPM = ['scripts/run-tests.mjs'];
const ALONE = ['--test'];
const FAILS = "throw new Error('fails on purpose');";
for (const [what, args, end] of /** @type {[string, string[], string][]} */ ([
  ['npm test', NPM, ''], ['npm test, a test fails', NPM, FAILS],
  ['node --test', ALONE, ''], ['node --test, a test fails', ALONE, FAILS], ['node --test, stopped with Ctrl+C', ALONE, "process.emit('SIGINT');"],
])) {
  test(`${what}: nothing is left in the temp folder, and what a junction in it points to stays`, () => {
    const s = setup();
    const r = s.node(...args, s.write('one.test.mjs', testFile(s.outside, end)));
    assert.equal(r.status === 0, end === '', r.stdout + r.stderr);
    const made = fs.readFileSync(path.join(s.outside, 'made.txt'), 'utf8');
    assert.ok(made.startsWith(s.temp + path.sep), `it used the temp folder: ${made}`);
    assert.deepEqual(s.left(), []);
    assert.equal(fs.readFileSync(path.join(s.outside, 'keep.txt'), 'utf8'), 'keep');
  });
}

test('a killed run leaves its folder; the next run removes it, and keeps a running run\'s folder and every other name', async () => {
  const s = setup();
  const runs = path.join(s.temp, 'rag-tests');
  const script = s.write('run.mjs', `
import ${url('./temp.mjs')};
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
fs.symlinkSync(${JSON.stringify(s.outside)}, path.join(os.tmpdir(), 'node_modules'), 'junction');
console.log(os.tmpdir());
if (process.argv[2] === 'killed') process.kill(process.pid, 'SIGKILL');
if (process.argv[2] === 'running') process.stdin.resume();
`);
  const killed = s.node(script, 'killed').stdout.trim();
  assert.ok(fs.existsSync(killed), 'a killed run cannot clean up');
  const running = spawn(process.execPath, [script, 'running'], { env: s.env, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  try {
    const runningDir = String((await Promise.race([once(running.stdout, 'data'), once(running, 'exit')]))[0]).trim();
    assert.ok(!fs.existsSync(killed), 'the next run removed it');
    const deadPid = path.basename(killed).split('-')[0];
    const others = [path.join(s.temp, 'agent-gateway-v3-abcdef'), path.join(runs, 'notes'), path.join(runs, `${deadPid}-abcdef-mine`), path.join(s.temp, `${deadPid}-abcdef`)];
    for (const dir of others) fs.mkdirSync(dir);
    assert.equal(s.node(script).status, 0);
    for (const dir of [runningDir, ...others]) assert.ok(fs.existsSync(dir), `${dir} stays`);
    running.stdin.end();
    await once(running, 'exit');
    assert.ok(!fs.existsSync(runningDir), 'and it goes when its own run ends');
  } finally { running.kill(); }
  assert.equal(fs.readFileSync(path.join(s.outside, 'keep.txt'), 'utf8'), 'keep');
});

test('every test file that can make a temp folder, itself or through what it imports, imports temp.mjs', () => {
  /** @type {Map<string, {imports: string[], makesTemp: boolean}>} */
  const read = new Map();
  const info = (/** @type {string} */ file) => {
    if (!read.has(file)) {
      const code = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
      const imports = [...code.matchAll(/(?:from|import)\s*\(?\s*['"](\.[^'"]+)['"]/g)].map((m) => path.resolve(path.dirname(file), m[1]));
      read.set(file, { imports, makesTemp: /mkdtemp|tmpdir\(/.test(code) });
    }
    return /** @type {{imports: string[], makesTemp: boolean}} */ (read.get(file));
  };
  /** Every file a file reaches through its imports. @param {string} file @param {Set<string>} [seen] */
  const reach = (file, seen = new Set()) => {
    if (!seen.has(file)) { seen.add(file); for (const next of info(file).imports) reach(next, seen); }
    return seen;
  };
  const missing = fs.readdirSync(HERE).filter((name) => {
    if (!name.endsWith('.test.mjs')) return false;
    const files = reach(path.join(HERE, name));
    return !files.has(path.join(HERE, 'temp.mjs')) && [...files].some((f) => info(f).makesTemp);
  });
  assert.deepEqual(missing, [], "add `import './temp.mjs';` as the first import");
});
