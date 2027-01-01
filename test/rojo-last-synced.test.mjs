// Projects' "recently synced" order (Alex, 2026-12-06): each project's
// lastSyncedAt on GET /api/rojo/projects (listWithPlaces) and the devices
// map's rojo entries (map). It moves when a window's sync starts or stops,
// reads now while one holds it, is kept in the projects file across a gateway
// restart, and is null for a project never synced. Fakes only
// (createRojoWorld): no Rojo, no Studio.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRojoWorld } from '../src/features/rojo/fakes.js';
import { ROJO_PROJECTS_FILE } from '../src/constants/rojo.js';

const HARBOR = 555;
const iso = (/** @type {number} */ ms) => new Date(ms).toISOString();

async function world(o = {}) {
  const w = await createRojoWorld(o);
  w.studios.add('win:alex', { name: 'Hollow Game', placeId: HARBOR });
  return w;
}

test('lastSyncedAt: null when never synced, now while syncing, the stop time after; the map carries it too', async () => {
  const w = await world();
  const harbor = w.feature.api.add({ projectPath: w.project('harbor', { name: 'Hollow Game', servePlaceIds: [HARBOR] }) }).project;
  const plain = w.feature.api.add({ projectPath: w.project('plain', { name: 'Plain' }) }).project;
  const entry = (/** @type {string} */ id) => w.feature.api.listWithPlaces().find((p) => p.id === id);
  const mapped = (/** @type {string} */ id) => w.feature.api.map().find((e) => e.project === id);
  assert.equal(entry(harbor.id).lastSyncedAt, null, 'never synced');
  assert.equal(mapped(harbor.id).lastSyncedAt, null);

  assert.equal((await w.feature.api.pick(harbor.id, { action: 'move', target_studio_id: 'win:alex' })).ok, true);
  const started = w.clock.now();
  assert.equal(entry(harbor.id).lastSyncedAt, iso(started));
  w.clock.advance(60_000);
  assert.equal(entry(harbor.id).lastSyncedAt, iso(w.clock.now()), 'reads now while it syncs');
  assert.equal(mapped(harbor.id).lastSyncedAt, iso(w.clock.now()));

  w.clock.advance(60_000);
  const stopped = w.clock.now();
  assert.equal((await w.feature.api.pick(harbor.id, { action: 'disconnect' })).ok, true);
  w.clock.advance(5 * 60_000);
  assert.equal(entry(harbor.id).lastSyncedAt, iso(stopped), 'the time its sync stopped');
  assert.equal(mapped(harbor.id).lastSyncedAt, iso(stopped));
  assert.equal(entry(plain.id).lastSyncedAt, null, 'another project is untouched');
});

test('lastSyncedAt survives a gateway restart (kept in the projects file); a project added since reads null', async () => {
  const w = await world();
  const harbor = w.feature.api.add({ projectPath: w.project('harbor', { name: 'Hollow Game', servePlaceIds: [HARBOR] }) }).project;
  assert.equal((await w.feature.api.pick(harbor.id, { action: 'move', target_studio_id: 'win:alex' })).ok, true);
  w.clock.advance(30_000);
  const stopped = w.clock.now();
  assert.equal((await w.feature.api.pick(harbor.id, { action: 'disconnect' })).ok, true);
  const saved = JSON.parse(fs.readFileSync(path.join(w.dataDir, ROJO_PROJECTS_FILE), 'utf8'));
  assert.equal(saved.projects.find((p) => p.id === harbor.id).lastSyncedAt, iso(stopped));

  const again = await world({ dataDir: w.dataDir });
  await again.feature.start();
  try {
    assert.equal(again.feature.api.listWithPlaces().find((p) => p.id === harbor.id).lastSyncedAt, iso(stopped));
    const added = again.feature.api.add({ projectPath: again.project('fresh', { name: 'Fresh' }) }).project;
    assert.equal(again.feature.api.listWithPlaces().find((p) => p.id === added.id).lastSyncedAt, null);
  } finally {
    await again.feature.stop();
  }
});
