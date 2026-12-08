import test from 'node:test';
import assert from 'node:assert/strict';
import { doubled, backoffFor } from '../src/core/backoff.js';

test('doubled: the next wait is twice the last, never past the cap', () => {
  assert.equal(doubled(1000, 60000), 2000);
  assert.equal(doubled(40000, 60000), 60000);
  assert.equal(doubled(60000, 60000), 60000);
});

test('backoffFor: the first failure waits the minimum, each one after doubles it, up to the cap', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6].map((n) => backoffFor(n, 1000, 10000)), [1000, 2000, 4000, 8000, 10000, 10000]);
  assert.equal(backoffFor(0, 1000, 10000), 1000);
});
