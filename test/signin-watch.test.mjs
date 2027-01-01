// The sign-in watch (src/features/signIn): Studio's own log lines say whether
// a machine is signed in; the state persists and a restart checks it again.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeWorld } from '../src/machines/placeHostFake.js';
import { createFeature as createSignIn } from '../src/features/signIn/index.js';
import { SIGN_IN_SIGNED_OUT_CHECK_EVERY_MS } from '../src/constants/signIn.js';

async function setup(o = {}) {
  const w = await createFakeWorld(o);
  const changes = [];
  const feature = createSignIn({ ...w, now: w.clock.now, deps: { placeHost: w.placeHost, onSignInChange: (c) => changes.push(c), ...o.deps } });
  return { ...w, feature, watch: feature.watch, changes };
}

test('a login dialog marks the machine signed out, records an event and calls the listener; a success clears it', async () => {
  const s = await setup();
  s.hosts.get('agent').logSignIn('dialog');
  assert.equal(await s.watch.problemNow('agent'), 'Studio on agent is signed out: sign in');
  assert.equal(s.watch.stateOf('agent'), 'signed_out');
  assert.equal(s.changes.at(-1).state.state, 'signed_out');
  assert.ok(s.activity.list().some((e) => e.type === 'sign-in' && e.machine === 'agent' && /showed its login dialog/.test(e.message)));
  const out = s.watch.signedOut();
  assert.equal(out[0].machine, 'agent');
  assert.match(out[0].fix, /Open Roblox Studio on agent label and sign in\. The gateway checks again every 30 s/);
  s.clock.advance(1000);
  s.hosts.get('agent').logSignIn('success');
  s.clock.advance(SIGN_IN_SIGNED_OUT_CHECK_EVERY_MS);
  assert.equal(await s.watch.problemNow('agent'), null);
  assert.equal(s.watch.stateOf('agent'), 'signed_in');
  assert.ok(s.activity.list().some((e) => e.type === 'sign-in' && /signed in again/.test(e.message)));
});

// ---------------------------------------------------------------- one Studio-log reader (logReader.js)
