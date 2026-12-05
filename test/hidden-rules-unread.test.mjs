// check-hidden-rules.mjs also fails on a documented constant that nothing
// outside src/constants/ reads (an unread constant is a rule that silently
// does nothing), unless its comment says `Doc-only: <reason>`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { Router } from '../src/core/router.js';
import { TOOLS_SCREEN_CAPTURE_DESCRIPTION_SUFFIX, TOOLS_VIDEO_CAPTURE_DESCRIPTION_SUFFIX } from '../src/constants/tools.js';
import { docOnly, exportedConstants, namesRead, stripComments, unreadConstants } from '../scripts/check-hidden-rules.mjs';

test('comments are not code; strings stay whole', () => {
  const code = stripComments("const a = 'http://x/*y*/'; // READ_IN_COMMENT\n/* BLOCK_NAME */ const b = A_NAME; `t // ${B_NAME}`");
  assert.match(code, /'http:\/\/x\/\*y\*\/'/);
  assert.doesNotMatch(code, /READ_IN_COMMENT|BLOCK_NAME/);
  assert.match(code, /A_NAME/);
  assert.match(code, /B_NAME/);
});

test('reads: imported names and names given as a reason count; the v2 import map does not', () => {
  const code = "import { X_ONE } from '../constants/a.js';\n// X_COMMENTED\nactivity.decide({ constant: 'health.X_REASON' });\n";
  const read = namesRead(code);
  assert.ok(read.words.has('X_ONE'));
  assert.ok(read.reasons.has('X_REASON'));
  assert.ok(!read.words.has('X_COMMENTED'));
  const map = namesRead("const MAP = { waitMs: 'launches.X_MAPPED' };", { importMap: true });
  assert.ok(!map.words.has('X_MAPPED'));
  assert.ok(!map.reasons.has('X_MAPPED'));
});

test('constants: their doc, what they are built from, and the Doc-only mark', () => {
  const found = exportedConstants('/**\n * A.\n * Doc-only: a platform fact.\n */\nexport const A = 1;\n\n/** B. */\nexport const B = Object.freeze([A, 2]);\n');
  assert.deepEqual(found.map((c) => [c.name, c.uses]), [['A', []], ['B', ['A']]]);
  assert.equal(docOnly(found[0].doc), true);
  assert.equal(docOnly(found[1].doc), false);
  assert.equal(docOnly('/**\n * Why: no Doc-only: here, mid-line.\n */'), false);
});

test('every documented constant in src/constants/ is read, or marked Doc-only, or listed for its owner', () => {
  // The repo-wide answer is what `npm run check:rules` prints; here only the
  // constants this check's builder settled must never come back.
  const unread = unreadConstants().map((line) => line.split(/\s+/).at(-1));
  for (const name of ['MACHINES_FOLLOW_STUDIO_UPDATES', 'MACHINES_REMOTE', 'TOOLS_VIDEO_CAPTURE_DESCRIPTION_SUFFIX', 'TOOLS_INTENT_REQUIRED', 'UPLOADS_IMAGES_BLEED_ALPHA', 'SIGN_IN_ENABLED']) {
    assert.ok(!unread.includes(name), `${name} is unread again`);
  }
});

test('video_capture tells agents the files come back to the hub, while the recordings hook runs', () => {
  const rules = createRegistry();
  const backend = {
    id: 'pc', label: 'pc', enabled: true, remote: false, state: 'connected', generation: 1,
    tools: [{ name: 'video_capture', description: 'Record Studio.', inputSchema: { type: 'object', properties: { studio_id: { type: 'string' } } } }],
  };
  const router = new Router({ rules, activity: new Activity(rules), backends: /** @type {*} */ ([backend]) });
  const before = router.tools().find((t) => t.name === 'video_capture');
  assert.equal(before?.description.includes(TOOLS_VIDEO_CAPTURE_DESCRIPTION_SUFFIX), false, 'no suffix without the recordings hook');
  router.use({ hooks: /** @type {*} */ ({ recordings: {} }) });
  const after = router.tools().find((t) => t.name === 'video_capture');
  assert.equal(after?.description, `Record Studio.\n${TOOLS_VIDEO_CAPTURE_DESCRIPTION_SUFFIX}`);
  assert.equal(backend.tools[0].description, 'Record Studio.', "the machine's own tool list is untouched");
});

test('screen_capture tells agents it leaves out BillboardGuis and that machine_screenshot shows them', () => {
  const rules = createRegistry();
  const backend = {
    id: 'pc', label: 'pc', enabled: true, remote: false, state: 'connected', generation: 1,
    tools: [{ name: 'screen_capture', description: 'Capture current edit-time screen.', inputSchema: { type: 'object', properties: {} } }],
  };
  const router = new Router({ rules, activity: new Activity(rules), backends: /** @type {*} */ ([backend]) });
  const tool = router.tools().find((t) => t.name === 'screen_capture');
  assert.equal(tool?.description, `Capture current edit-time screen.\n${TOOLS_SCREEN_CAPTURE_DESCRIPTION_SUFFIX}`);
  assert.match(TOOLS_SCREEN_CAPTURE_DESCRIPTION_SUFFIX, /BillboardGui.*machine_screenshot/s);
  assert.equal(backend.tools[0].description, 'Capture current edit-time screen.', "the machine's own tool list is untouched");
});
