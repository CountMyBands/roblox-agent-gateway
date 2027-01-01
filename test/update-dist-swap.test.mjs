import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { heldMessage, heldNote, installBuild, moveAside, removeOldBuilds, removeSideBuilds } from '../scripts/dist-swap.mjs';

function tempDist() {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-dist-swap-'));
  const live = path.join(dist, 'win-unpacked');
  fs.mkdirSync(path.join(live, 'resources'), { recursive: true });
  fs.writeFileSync(path.join(live, 'resources', 'app.asar'), 'old build');
  return { dist, live };
}

const held = (code) => () => { const error = new Error(`${code}: resource busy or locked`); /** @type {any} */ (error).code = code; throw error; };

test('npm run update moves the old build aside in one rename', async () => {
  const { dist, live } = tempDist();
  const moved = await moveAside(live, { now: () => 1000 });
  assert.equal(moved.ok, true);
  assert.equal(moved.ok && moved.aside, `${live}.old-1000`);
  assert.equal(fs.existsSync(live), false);
  assert.equal(fs.readFileSync(path.join(dist, 'win-unpacked.old-1000', 'resources', 'app.asar'), 'utf8'), 'old build');
});

test('a build another program holds open is refused and left whole, never half-emptied', async () => {
  const { live } = tempDist();
  let clock = 0;
  let tries = 0;
  const moved = await moveAside(live, {
    rename: (...args) => { tries++; held('EBUSY')(...args); },
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
    waitMs: 2000,
  });
  assert.deepEqual(moved, { ok: false, code: 'EBUSY' });
  assert.ok(tries > 1, 'it retries while antivirus or the last child process lets go');
  assert.equal(fs.readFileSync(path.join(live, 'resources', 'app.asar'), 'utf8'), 'old build');
  const message = heldMessage(live, 'EBUSY');
  assert.match(message, /held open by another program \(EBUSY\)/);
  assert.match(message, /Nothing was removed/);
  assert.match(message, /T3 Code/);
});

test('a hold that clears within the wait still moves the build', async () => {
  const { live } = tempDist();
  let clock = 0;
  let tries = 0;
  const moved = await moveAside(live, {
    rename: (from, to) => { if (++tries < 3) held('EPERM')(); fs.renameSync(from, to); },
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
  });
  assert.equal(moved.ok, true);
  assert.equal(tries, 3);
});

test('an error that is not a hold is thrown, not retried', async () => {
  const { live } = tempDist();
  await assert.rejects(moveAside(live, { rename: held('ENOSPC') }), /ENOSPC/);
});

test('with no build yet there is nothing to move', async () => {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-dist-swap-'));
  assert.deepEqual(await moveAside(path.join(dist, 'win-unpacked')), { ok: true, aside: null });
});

test('earlier builds moved aside are removed; only their own prefix is touched', () => {
  const { dist, live } = tempDist();
  fs.mkdirSync(path.join(dist, 'win-unpacked.old-1'));
  fs.mkdirSync(path.join(dist, 'v3'));
  assert.deepEqual(removeOldBuilds(live), []);
  assert.deepEqual(fs.readdirSync(dist).sort(), ['v3', 'win-unpacked']);
});

test('the new build replaces the old one in win-unpacked when nothing holds it', async () => {
  const { dist, live } = tempDist();
  const next = path.join(dist, 'next', 'win-unpacked');
  fs.mkdirSync(next, { recursive: true });
  fs.writeFileSync(path.join(next, 'app.exe'), 'new');
  const placed = await installBuild(live, next, 'abc1234', { now: () => 7 });
  assert.deepEqual(placed, { dir: live, aside: `${live}.old-7`, held: null });
  assert.equal(fs.readFileSync(path.join(live, 'app.exe'), 'utf8'), 'new');
});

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

test('older side-folder builds go; the new one, the one just stopped and unrelated folders stay', () => {
  const { dist, live } = tempDist();
  for (const name of ['win-unpacked-aaa1111', 'win-unpacked-bbb2222', 'win-unpacked-ccc3333', 'v3']) fs.mkdirSync(path.join(dist, name));
  const left = removeSideBuilds(live, [path.join(dist, 'win-unpacked-ccc3333'), path.join(dist, 'win-unpacked-bbb2222')]);
  assert.deepEqual(left, []);
  assert.deepEqual(fs.readdirSync(dist).sort(), ['v3', 'win-unpacked', 'win-unpacked-bbb2222', 'win-unpacked-ccc3333']);
});
