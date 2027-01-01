// Each test run keeps its temp files in one folder and removes it when it ends (test/temp.mjs), and removes what a
// killed run left. Here a small test file runs in a temp folder of its own, as `npm test` and as `node --test` run it.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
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
