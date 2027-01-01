import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { heldNote, installBuild } from '../scripts/dist-swap.mjs';

function tempDist() {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-dist-swap-'));
  const live = path.join(dist, 'win-unpacked');
  fs.mkdirSync(path.join(live, 'resources'), { recursive: true });
  fs.writeFileSync(path.join(live, 'resources', 'app.asar'), 'old build');
  return { dist, live };
}

const held = (code) => () => { const error = new Error(`${code}: resource busy or locked`); /** @type {any} */ (error).code = code; throw error; };

test('while another program holds win-unpacked, the new build runs from a side folder and nothing is removed', async () => {
  const { dist, live } = tempDist();
  const next = path.join(dist, 'next', 'win-unpacked');
  fs.mkdirSync(next, { recursive: true });
  fs.writeFileSync(path.join(next, 'app.exe'), 'new');
  let clock = 0;
  const rename = (from, to) => { if (from === live) held('EBUSY')(); fs.renameSync(from, to); };
  const placed = await installBuild(live, next, 'abc1234', { rename, now: () => clock, sleep: async (ms) => { clock += ms; }, waitMs: 1000 });
  assert.deepEqual(placed, { dir: `${live}-abc1234`, aside: null, held: 'EBUSY' });
  assert.equal(fs.readFileSync(path.join(live, 'resources', 'app.asar'), 'utf8'), 'old build');
  assert.equal(fs.readFileSync(path.join(`${live}-abc1234`, 'app.exe'), 'utf8'), 'new');
  assert.match(heldNote(live, 'EBUSY', placed.dir), /runs from win-unpacked-abc1234 instead; nothing was removed/);
});
