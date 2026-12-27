// Whose fault a failed call was (src/core/fault.js): marks win, then a structured fault, then the text, then the default.
import test from 'node:test';
import assert from 'node:assert/strict';
import { faultFromText, faultOf, markFault, refusalFault } from '../src/core/fault.js';
import { TOOLS_FAULT_DEFAULT } from '../src/constants/tools.js';

const err = (text, extra = {}) => ({ content: [{ type: 'text', text }], isError: true, ...extra });

test('a call that did not fail is none, whatever it says', () => {
  assert.equal(faultOf({ content: [{ type: 'text', text: 'got no answer from x' }] }), 'none');
  assert.equal(faultOf(null), 'none');
});

test('a mark wins over the text, and the first mark stays', () => {
  const r = markFault(err('got no answer from pc:a within 30s'), 'gateway');
  markFault(r, 'yours');
  assert.equal(faultOf(r), 'gateway');
  assert.equal(JSON.stringify(r).includes('gateway'), false, 'the mark never goes on the wire');
});

test("a structured answer's fault is used when nothing marked it", () => {
  assert.equal(faultOf(err('{"verdict":"untested"}', { structuredContent: { verdict: 'untested', fault: 'roblox' } })), 'roblox');
});

test('the text names the fault, else the default', () => {
  assert.equal(faultFromText("Tool 'execute_luau' got no answer from mac:1 within 40s"), 'roblox');
  assert.equal(faultFromText('Machine link is down'), 'gateway');
  assert.equal(faultFromText('[string "x"]:3: attempt to index nil with \'Parent\''), 'yours');
  assert.equal(faultFromText("'Workspace' has no child 'Shop' (while resolving Workspace.Shop)"), 'yours');
  assert.equal(faultFromText("Tool 'generate_mesh' is turned off"), 'user');
  assert.equal(faultOf(err('something odd happened')), TOOLS_FAULT_DEFAULT);
});

test('a refusal is the named reason, else the user for a setting, a wrong machine name the caller', () => {
  assert.equal(refusalFault({ constant: 'tools.TOOLS_REQUIRE_TARGET_STUDIO_ID' }, ''), 'yours');
  assert.equal(refusalFault({ constant: 'app.APP_UPDATE_WAITS_FOR_PLAYTESTS' }, ''), 'gateway');
  assert.equal(refusalFault({ rule: 'tools.disabled' }, ''), 'user');
  assert.equal(refusalFault(/** @type {*} */ ({ rule: 'machines.enabled', detail: { known: false } }), ''), 'yours');
});

test("a refusal's reason says who can act: a wrong file name the caller, a signed-out Studio the user, a full machine the gateway", () => {
  assert.equal(refusalFault({ constant: 'capture.IMAGES_SAVE_IMAGE_EXTENSIONS' }, 'the image is a JPEG; name the destination .jpg.'), 'yours');
  assert.equal(refusalFault({ constant: 'signIn.SIGN_IN_REFUSE_LAUNCHES' }, 'Studio on agent is signed out.'), 'user');
  assert.equal(refusalFault({ rule: 'testCopies.maxPerMachine' }, ''), 'gateway');
  assert.equal(refusalFault({ rule: 'machines.mode' }, ''), 'user', 'the mode itself is the user\'s');
  assert.equal(refusalFault({ rule: 'machines.mode', detail: { fault: 'gateway' } }, ''), 'gateway', 'a rule that refuses for another reason says so');
});

test("Studio's and Roblox's own words are never the caller's", () => {
  assert.equal(faultFromText('Network action ExecuteLuau.runCode sent to DMN_ID_EDIT failed - Target is not reachable (ExecuteLuau.runCode, DMN_ID_EDIT). No OnInvoke handler responded for this action.'), 'roblox');
  assert.equal(faultFromText('Screen capture failed: another screen_capture was still in progress after 9000 ms'), 'roblox');
  assert.equal(faultFromText('POST -> 401 Unauthorized The access token was rejected. Retry the request to mint a fresh token.'), 'roblox');
  assert.equal(faultFromText("Could not acquire an Open Cloud access token: Scope 'x' has not been granted. Ask the creator to grant the required scope"), 'user');
});
