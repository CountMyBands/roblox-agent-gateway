// publish_place's carry check (placeFile.js): what a place written back by Lune lost of the downloaded place, read
// from the binary format without Lune, each loss with the instances it was lost on (paths below the DataModel).
// Hand-made files (place-bytes.mjs): each kind of loss named, each kind of harmless difference (a saved name, an empty
// value, another type tag, re-encoded attributes) not.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isBinaryPlace, lossText, placeLosses, placeParts } from '../src/features/testCopies/placeFile.js';
import { PHYSICAL, STRING, physical, placeBytes, strings } from './place-bytes.mjs';

// 0 Workspace, 1 ServerStorage; 2 and 3 ModuleScripts under ServerStorage; 4 Terrain under Workspace.
const SERVICES = { name: 'Folder', count: 2, names: ['Workspace', 'ServerStorage'] };
const SCRIPTS = { name: 'ModuleScript', count: 2, names: ['Main', 'Main'], parents: [1, 1] };
const TERRAIN = { name: 'Terrain', count: 1, names: ['Terrain'], parents: [0] };
const source = (/** @type {string[]} */ values) => ({ cls: 1, name: 'Source', type: STRING, body: strings(values) });

test('placeParts reads classes, instance counts, each property by Class.Property and each instance\'s path', () => {
  const bytes = placeBytes({ classes: [SERVICES, SCRIPTS, { name: 'Part', count: 3, names: ['A', 'B', 'C'], parents: [0, 4, 4] }], props: [source(['return 1', 'return 2'])] });
  assert.equal(isBinaryPlace(bytes), true);
  assert.equal(isBinaryPlace(Buffer.from('<roblox xmlns:xmime="x">')), false);
  const parts = placeParts(bytes);
  assert.deepEqual([...parts.classes], [['Folder', 2], ['ModuleScript', 2], ['Part', 3]]);
  assert.equal(parts.properties.get('ModuleScript.Source')?.type, STRING);
  assert.equal(parts.properties.get('ModuleScript.Source')?.count, 2);
  assert.deepEqual(parts.refsByClass.get('Part')?.map(parts.pathOf), ['Workspace/A', 'Workspace/A/B', 'Workspace/A/C']);
  assert.deepEqual(parts.refsByClass.get('ModuleScript')?.map(parts.pathOf), ['ServerStorage/Main', 'ServerStorage/Main']);
  assert.throws(() => placeParts(Buffer.from('<roblox xmlns:xmime="x"></roblox>')), /not a binary place file/);
});

test('placeLosses: the same place written back loses nothing; values in another order are the same values', () => {
  const a = placeBytes({ classes: [SERVICES, SCRIPTS], props: [source(['return 1', 'return 2'])] });
  const b = placeBytes({ classes: [SERVICES, SCRIPTS], props: [source(['return 2', 'return 1'])] });
  assert.deepEqual(placeLosses(a, a), []);
  assert.deepEqual(placeLosses(a, b), []);
});

test('placeLosses names lost instances, dropped properties and changed string values, each on its instances', () => {
  const grid = (/** @type {string} */ v) => ({ cls: 2, name: 'SmoothGrid', type: STRING, body: strings([v]) });
  const a = placeBytes({ classes: [SERVICES, SCRIPTS, TERRAIN], props: [source(['return 1', 'return 2']), grid('\x01voxels')] });
  const lostOne = placeBytes({ classes: [SERVICES, { ...SCRIPTS, count: 1, names: ['Main'], parents: [1] }, TERRAIN], props: [{ ...source(['return 1']) }, grid('\x01voxels')] });
  assert.deepEqual(placeLosses(a, lostOne), [{ lost: '1 of 2 ModuleScript instance(s)', instances: ['ServerStorage/Main'] }], 'a lost instance is named once, not again for each of its values');
  const dropped = placeBytes({ classes: [SERVICES, SCRIPTS, TERRAIN], props: [source(['return 1', 'return 2'])] });
  assert.deepEqual(placeLosses(a, dropped), [{ lost: 'Terrain.SmoothGrid (not written)', instances: ['Workspace/Terrain'] }]);
  const changed = placeBytes({ classes: [SERVICES, SCRIPTS, TERRAIN], props: [source(['return 1', 'return 2']), grid('\x01voxelz')] });
  const losses = placeLosses(a, changed);
  assert.deepEqual(losses, [{ lost: 'Terrain.SmoothGrid (value changed)', instances: ['Workspace/Terrain'] }]);
  assert.equal(lossText(losses[0]), 'Terrain.SmoothGrid (value changed) on Workspace/Terrain');
});

test('placeLosses keeps a property written under its saved name, a dropped empty value, another type tag and attributes', () => {
  const sound = { name: 'Sound', count: 1, names: ['Song'], parents: [0] };
  const terrain = { ...TERRAIN };
  const a = placeBytes({
    classes: [SERVICES, sound, terrain],
    props: [
      { cls: 1, name: 'RollOffMaxDistance', type: 4, body: Buffer.from([1, 2, 3, 4]) },
      { cls: 2, name: 'VoxelGridAssetContentMap', type: 2, body: Buffer.from([2, 0, 0, 0, 0]) },
      { cls: 1, name: 'Tags', type: 28, body: Buffer.from('ab') },
      { cls: 1, name: 'AttributesSerialize', type: STRING, body: strings(['\x01\x00\x00\x00attr']) },
    ],
  });
  const b = placeBytes({
    classes: [SERVICES, sound, terrain],
    props: [
      { cls: 1, name: 'xmlRead_MaxDistance_3', type: 4, body: Buffer.from([1, 2, 3, 4]) },
      { cls: 1, name: 'Tags', type: STRING, body: strings(['ab']) },
      { cls: 1, name: 'AttributesSerialize', type: STRING, body: strings(['\x01\x00\x00\x00attr, re-encoded']) },
    ],
  });
  assert.deepEqual(placeLosses(a, b), []);
  const notEmpty = placeBytes({ classes: [SERVICES, sound, terrain], props: [{ cls: 2, name: 'VoxelGridAssetContentMap', type: 2, body: Buffer.from([2, 7, 0, 0, 0]) }] });
  assert.deepEqual(placeLosses(notEmpty, b), [{ lost: 'Terrain.VoxelGridAssetContentMap (not written)', instances: ['Workspace/Terrain'] }]);
});

test('placeLosses names the instances whose custom AcousticAbsorption is not the default', () => {
  const parts = { name: 'Part', count: 3, names: ['Floor', 'Wall', 'Door'], parents: [0, 0, 0] };
  const a = placeBytes({ classes: [SERVICES, parts], props: [{ cls: 1, name: 'CustomPhysicalProperties', type: PHYSICAL, body: physical([null, [0.7, 0.3, 0.5, 1, 1, 0.4], [0.7, 0.3, 0.5, 1, 1, 1]]) }] });
  const b = placeBytes({ classes: [SERVICES, parts], props: [{ cls: 1, name: 'CustomPhysicalProperties', type: PHYSICAL, body: physical([null, [0.7, 0.3, 0.5, 1, 1], [0.7, 0.3, 0.5, 1, 1]]) }] });
  assert.deepEqual(placeLosses(a, b), [{ lost: 'Part.CustomPhysicalProperties: custom AcousticAbsorption (reset to the default)', instances: ['Workspace/Wall'] }]);
  const plain = placeBytes({ classes: [SERVICES, parts], props: [{ cls: 1, name: 'CustomPhysicalProperties', type: PHYSICAL, body: physical([null, [0.7, 0.3, 0.5, 1, 1], [0.7, 0.3, 0.5, 1, 1, 1]]) }] });
  assert.deepEqual(placeLosses(plain, b), []);
});
