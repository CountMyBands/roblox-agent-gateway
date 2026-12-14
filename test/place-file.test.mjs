// publish_place's carry check (placeFile.js): what a place written back by Lune lost of the downloaded place, read
// from the binary format without Lune. Hand-made files (place-bytes.mjs): each kind of loss named, each kind of
// harmless difference (a saved name, an empty value, another type tag, re-encoded attributes) not.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isBinaryPlace, placeLosses, placeParts } from '../src/features/testCopies/placeFile.js';
import { PHYSICAL, STRING, physical, placeBytes, strings } from './place-bytes.mjs';

const SCRIPTS = { name: 'ModuleScript', count: 2 };
const source = (/** @type {string[]} */ values) => ({ cls: 0, name: 'Source', type: STRING, body: strings(values) });

test('placeParts reads classes with their instance counts and each property by Class.Property', () => {
  const bytes = placeBytes({ classes: [SCRIPTS, { name: 'Part', count: 3 }], props: [source(['return 1', 'return 2'])] });
  assert.equal(isBinaryPlace(bytes), true);
  assert.equal(isBinaryPlace(Buffer.from('<roblox xmlns:xmime="x">')), false);
  const parts = placeParts(bytes);
  assert.deepEqual([...parts.classes], [['ModuleScript', 2], ['Part', 3]]);
  assert.equal(parts.properties.get('ModuleScript.Source')?.type, STRING);
  assert.equal(parts.properties.get('ModuleScript.Source')?.count, 2);
  assert.throws(() => placeParts(Buffer.from('<roblox xmlns:xmime="x"></roblox>')), /not a binary place file/);
});

test('placeLosses: the same place written back loses nothing; values in another order are the same values', () => {
  const a = placeBytes({ classes: [SCRIPTS], props: [source(['return 1', 'return 2'])] });
  const b = placeBytes({ classes: [SCRIPTS], props: [source(['return 2', 'return 1'])] });
  assert.deepEqual(placeLosses(a, a), []);
  assert.deepEqual(placeLosses(a, b), []);
});

test('placeLosses names lost instances, dropped properties and changed string values', () => {
  const a = placeBytes({ classes: [SCRIPTS, { name: 'Terrain', count: 1 }], props: [source(['return 1', 'return 2']), { cls: 1, name: 'SmoothGrid', type: STRING, body: strings(['\x01voxels']) }] });
  const lostOne = placeBytes({ classes: [{ name: 'ModuleScript', count: 1 }, { name: 'Terrain', count: 1 }], props: [{ ...source(['return 1']) }, { cls: 1, name: 'SmoothGrid', type: STRING, body: strings(['\x01voxels']) }] });
  assert.deepEqual(placeLosses(a, lostOne), ['1 of 2 ModuleScript instance(s)', 'ModuleScript.Source (values changed)']);
  const dropped = placeBytes({ classes: [SCRIPTS, { name: 'Terrain', count: 1 }], props: [source(['return 1', 'return 2'])] });
  assert.deepEqual(placeLosses(a, dropped), ['Terrain.SmoothGrid (dropped)']);
  const changed = placeBytes({ classes: [SCRIPTS, { name: 'Terrain', count: 1 }], props: [source(['return 1', 'return 2']), { cls: 1, name: 'SmoothGrid', type: STRING, body: strings(['\x01voxelz']) }] });
  assert.deepEqual(placeLosses(a, changed), ['Terrain.SmoothGrid (values changed)']);
});

test('placeLosses keeps a property written under its saved name, a dropped empty value, another type tag and attributes', () => {
  const sound = { name: 'Sound', count: 1 };
  const a = placeBytes({
    classes: [sound, { name: 'Terrain', count: 1 }],
    props: [
      { cls: 0, name: 'RollOffMaxDistance', type: 4, body: Buffer.from([1, 2, 3, 4]) },
      { cls: 1, name: 'VoxelGridAssetContentMap', type: 2, body: Buffer.from([2, 0, 0, 0, 0]) },
      { cls: 0, name: 'Tags', type: 28, body: Buffer.from('ab') },
      { cls: 0, name: 'AttributesSerialize', type: STRING, body: strings(['\x01\x00\x00\x00attr']) },
    ],
  });
  const b = placeBytes({
    classes: [sound, { name: 'Terrain', count: 1 }],
    props: [
      { cls: 0, name: 'xmlRead_MaxDistance_3', type: 4, body: Buffer.from([1, 2, 3, 4]) },
      { cls: 0, name: 'Tags', type: STRING, body: strings(['ab']) },
      { cls: 0, name: 'AttributesSerialize', type: STRING, body: strings(['\x01\x00\x00\x00attr, re-encoded']) },
    ],
  });
  assert.deepEqual(placeLosses(a, b), []);
  const notEmpty = placeBytes({ classes: [sound, { name: 'Terrain', count: 1 }], props: [{ cls: 1, name: 'VoxelGridAssetContentMap', type: 2, body: Buffer.from([2, 7, 0, 0, 0]) }] });
  assert.ok(placeLosses(notEmpty, b).includes('Terrain.VoxelGridAssetContentMap (dropped)'));
});

test('placeLosses names custom physical properties whose AcousticAbsorption is not the default', () => {
  const part = { name: 'Part', count: 3 };
  const a = placeBytes({ classes: [part], props: [{ cls: 0, name: 'CustomPhysicalProperties', type: PHYSICAL, body: physical([null, [0.7, 0.3, 0.5, 1, 1, 0.4], [0.7, 0.3, 0.5, 1, 1, 1]]) }] });
  const b = placeBytes({ classes: [part], props: [{ cls: 0, name: 'CustomPhysicalProperties', type: PHYSICAL, body: physical([null, [0.7, 0.3, 0.5, 1, 1], [0.7, 0.3, 0.5, 1, 1]]) }] });
  assert.deepEqual(placeLosses(a, b), ['Part.CustomPhysicalProperties: 1 custom AcousticAbsorption value(s)']);
  const plain = placeBytes({ classes: [part], props: [{ cls: 0, name: 'CustomPhysicalProperties', type: PHYSICAL, body: physical([null, [0.7, 0.3, 0.5, 1, 1], [0.7, 0.3, 0.5, 1, 1, 1]]) }] });
  assert.deepEqual(placeLosses(plain, b), []);
});
