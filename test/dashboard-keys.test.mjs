// The Keys view (dashboard/views/keys.js): each slot's scope line marks the
// scopes its key lacks (6c8fd54's slot.missing / slot.grantMissing), so the
// right side can just say "Missing scope" (the user: no text walls). The view's
// DOM is checked by screenshots (bin/demo.mjs + scripts/shoot.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';

// The dashboard modules read location/sessionStorage when imported (api.js takes the token from the fragment).
globalThis.location = /** @type {*} */ ({ hash: '', pathname: '/', search: '', origin: 'http://127.0.0.1:1', port: '1' });
globalThis.sessionStorage = /** @type {*} */ ({ getItem: () => null, setItem: () => {} });
globalThis.history = /** @type {*} */ ({ replaceState: () => {} });
const K = await import('../dashboard/views/keys.js');

const AUDIO = {
  use: 'audio', label: 'Audio', keyId: 'k2', keyLabel: 'altaccount', status: 'ok',
  needs: [{ name: 'asset', operation: 'read' }, { name: 'asset', operation: 'write' }],
  grantNeeds: [{ name: 'asset-permissions', operation: 'write' }],
  missing: [], grantMissing: [{ name: 'asset-permissions', operation: 'write' }],
};

test('a slot\'s scope line marks only what its key lacks; grant scopes say what they are for', () => {
  const parts = K.scopeParts(AUDIO, [AUDIO]);
  assert.deepEqual(parts.map((x) => [x.t, x.miss]), [
    ['asset:read', false], ['asset:write', false], ['asset-permissions:write (to grant game use)', true],
  ]);
  assert.match(String(parts[2].tip), /can't give games use/);
  const badge = { use: 'badge', keyId: 'k2', keyLabel: 'altaccount', status: 'missing', needs: [{ name: 'legacy-universe.badge', operation: 'manage-and-spend-robux' }], grantNeeds: [], missing: [{ name: 'legacy-universe.badge', operation: 'manage-and-spend-robux' }], grantMissing: [] };
  assert.deepEqual(K.scopeParts(badge, [badge]).map((x) => x.miss), [true]);
  // No key in the slot: nothing is marked missing.
  assert.deepEqual(K.scopeParts({ ...badge, keyId: null }, [badge]).map((x) => x.miss), [false]);
  // Studio's sign-in: no key needed.
  assert.equal(K.scopeText({ use: 'animation', studioOnly: true, studio: true }, []), 'no key needed');
  // Place downloads apart from Publish (6c8fd54): no "download + publish" prefix.
  const place = { use: 'place', needs: [{ name: 'legacy-asset', operation: 'manage' }], grantNeeds: [] };
  assert.equal(K.scopeText(place, [place, { use: 'publish' }]), 'legacy-asset:manage');
});

test('QA 2026-12-06: a key card says its state in words, never the raw status code ("bad", "off", "failed")', () => {
  assert.equal(K.keyStatusWord('bad'), 'Not a valid key');
  assert.equal(K.keyStatusWord('off'), 'Turned off');
  assert.equal(K.keyStatusWord('failed'), 'Check failed');
  assert.equal(K.keyStatusWord('expired'), 'Expired');
  assert.equal(K.keyStatusWord('missing'), 'No key stored');
  assert.equal(K.keyStatusWord('short'), 'Missing scope');
  assert.equal(K.keyStatusWord('ok'), 'Scopes OK');
  assert.equal(K.keyStatusWord('something-new'), 'Needs a look');
});
