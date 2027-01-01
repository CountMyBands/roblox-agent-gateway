// save_instances' files: their names, the tar an agent on another PC fetches, the key that opens it, and the clock.
import assert from 'node:assert/strict';
import test from 'node:test';
import { fileNameFor } from '../src/features/transfer/saved.js';

test('instance names become file names every system takes, never two alike', () => {
  const taken = new Set();
  const name = (n) => fileNameFor(n, taken);
  assert.equal(name('Door'), 'Door');
  assert.equal(name('door'), 'door (2)', 'Windows and macOS do not tell case apart');
  assert.equal(name('A/B:C*?'), 'A_B_C__');
  assert.equal(name('Mr. Smith.'), 'Mr. Smith');
  assert.equal(name('CON'), '_CON');
  assert.equal(name('..'), '_');
  assert.equal(name('../../evil'), '.._.._evil');
  assert.equal(name('x'.repeat(300)).length, 120);
  assert.equal(name('Tür 🚪'), 'Tür 🚪');
});
