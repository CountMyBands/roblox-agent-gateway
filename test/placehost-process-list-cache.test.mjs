// One short-lived Studio process list per machine (placeHost.js createProcessListCache, STUDIO_PROCESS_LIST_CACHE_MS):
// calls landing close together share one tasklist/ps; the gateway's own launches and closes forget it, and callers
// that act on the list (close_studio, restart, the launcher right after a spawn) ask for a fresh one.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createProcessListCache } from '../src/machines/placeHost.js';
import { FakePlaceHost, FakeClock } from '../src/machines/placeHostFake.js';
import { STUDIO_PROCESS_LIST_CACHE_MS } from '../src/constants/launches.js';

/** A plain host that counts its listings. */
function countingHost(procs = [{ pid: 1, age: 10, placeId: 5, file: null }]) {
  const host = {
    os: 'windows', remote: false, lists: 0, stopped: /** @type {number[]} */ ([]),
    procs,
    async listStudioProcesses() { host.lists++; return host.procs.map((p) => ({ ...p })); },
    async launch() { host.procs = [...host.procs, { pid: 2, age: 0, placeId: 6, file: null }]; return { pid: 2 }; },
    async stopStudio(pid) { host.stopped.push(pid); host.procs = host.procs.filter((p) => p.pid !== pid); },
    async fileExists() { return true; },
  };
  return host;
}

test('calls landing close together share one listing; after the time to live it lists again', async () => {
  let t = 1000;
  const cache = createProcessListCache({ now: () => t });
  const raw = countingHost();
  const host = cache.wrap('m', raw);
  const [a, b] = await Promise.all([host.listStudioProcesses(), host.listStudioProcesses()]);
  assert.equal(raw.lists, 1, 'two calls at once: one listing');
  assert.deepEqual(a, b);
  assert.notEqual(a, b, 'each caller gets its own array');
  await host.listStudioProcesses();
  assert.equal(raw.lists, 1, 'within the time to live: shared');
  t += STUDIO_PROCESS_LIST_CACHE_MS;
  await host.listStudioProcesses();
  assert.equal(raw.lists, 2, 'after it: listed again');
});

test('every host made for a machine shares its list; another machine has its own', async () => {
  const cache = createProcessListCache({ now: () => 0 });
  const raw = countingHost();
  await cache.wrap('m', raw).listStudioProcesses();
  await cache.wrap('m', raw).listStudioProcesses();
  assert.equal(raw.lists, 1, "the launch feature's and the sign-in watch's hosts for one machine");
  await cache.wrap('other', raw).listStudioProcesses();
  assert.equal(raw.lists, 2);
});

test('fresh lists anew (and the next shared call gets that list); a launch or close forgets the list', async () => {
  const cache = createProcessListCache({ now: () => 0 });
  const raw = countingHost();
  const host = cache.wrap('m', raw);
  await host.listStudioProcesses();
  await host.listStudioProcesses({ fresh: true });
  assert.equal(raw.lists, 2, 'fresh: never the shared list');
  await host.listStudioProcesses();
  assert.equal(raw.lists, 2, 'the fresh list is shared after');
  await host.launch({ placeId: 6 }, { background: true });
  assert.deepEqual((await host.listStudioProcesses()).map((p) => p.pid), [1, 2], 'a launch through the host forgets the list');
  await host.stopStudio(1);
  assert.deepEqual((await host.listStudioProcesses()).map((p) => p.pid), [2], 'so does a close');
  assert.deepEqual(raw.stopped, [1]);
  assert.equal(raw.lists, 4);
});

test('a listing still running when the list is forgotten is neither shared after nor kept', async () => {
  const cache = createProcessListCache({ now: () => 0 });
  const raw = countingHost();
  /** @type {(v: *) => void} */
  let release = () => {};
  raw.listStudioProcesses = () => { raw.lists++; return new Promise((resolve) => { release = resolve; }); };
  const host = cache.wrap('m', raw);
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  const before = host.listStudioProcesses();
  await tick();
  const firstRelease = release;
  cache.forget('m');
  const after = host.listStudioProcesses();
  await tick();
  assert.equal(raw.lists, 2, 'a call after forget does not join the old listing');
  firstRelease([{ pid: 9, age: 1, placeId: null, file: null }]);
  release([{ pid: 1, age: 1, placeId: null, file: null }]);
  assert.deepEqual((await before).map((p) => p.pid), [9]);
  assert.deepEqual((await after).map((p) => p.pid), [1]);
  assert.deepEqual((await host.listStudioProcesses()).map((p) => p.pid), [1], 'only the newer listing is kept');
  assert.equal(raw.lists, 2);
});

test('a failed listing is never kept', async () => {
  const cache = createProcessListCache({ now: () => 0 });
  const raw = countingHost();
  let fail = true;
  const list = raw.listStudioProcesses;
  raw.listStudioProcesses = async () => { if (fail) { raw.lists++; throw new Error('ssh: timed out'); } return list(); };
  const host = cache.wrap('m', raw);
  await assert.rejects(host.listStudioProcesses(), /timed out/);
  fail = false;
  assert.deepEqual((await host.listStudioProcesses()).map((p) => p.pid), [1]);
});

test('the fake host (a class with private fields) works through the cache, every method on the fake itself', async () => {
  const cache = createProcessListCache({ now: () => 0 });
  const fake = new FakePlaceHost({ machine: 'm', clock: new FakeClock() });
  const host = cache.wrap('m', fake);
  assert.equal(host.os, 'windows');
  const { pid } = await host.launch({ placeId: 5 }, { background: true });
  assert.ok((await host.listStudioProcesses()).some((p) => p.pid === pid));
  assert.equal(await host.fileExists('C:\\nope.rbxl'), false);
  await host.stopStudio(/** @type {number} */ (pid));
  assert.equal((await host.listStudioProcesses()).some((p) => p.pid === pid), false);
});
