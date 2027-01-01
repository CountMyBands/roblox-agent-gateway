// One way to write a data file whole (src/core/files.js): the stores share it instead of each renaming by hand.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeFileAtomic } from '../src/core/files.js';

test('atomic writes flush separate files and clean up when replacement fails', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-files-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'saved');
  const writes = t.mock.method(fs, 'writeFileSync');
  writeFileAtomic(file, 'old');
  t.mock.method(fs, 'renameSync', () => { throw new Error('busy'); });
  assert.throws(() => writeFileAtomic(file, 'new'), /busy/);
  const [first, second] = writes.mock.calls.map((call) => call.arguments);
  assert.notEqual(first[0], second[0]);
  assert.equal(first[2].flush, true);
  assert.deepEqual(fs.readdirSync(dir), ['saved']);
  assert.equal(fs.readFileSync(file, 'utf8'), 'old');
});
