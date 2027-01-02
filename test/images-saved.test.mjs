// What a capture may read and write: save_image only into the folders allowed,
// a recording only from Studio's capture folder into the hub's recordings
// folder; and Play on a machine waits for a recording there, since a starting
// Play empties that capture folder. Everything happens in temp folders.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { RuleRefusal } from '../src/rules/decision.js';
import { createFeature } from '../src/features/images/index.js';
import { tmpDir } from './helpers.mjs';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 9, 9]);
const imageResult = (...images) => ({ content: [{ type: 'text', text: 'shot' }, ...images.map((b) => ({ type: 'image', data: b.toString('base64'), mimeType: b === JPEG ? 'image/jpeg' : 'image/png' }))] });
const body = (r) => JSON.parse(r.content[0].text);

function fixture({ values, now, deps } = {}) {
  const rules = createRegistry();
  if (values) rules.useValues(values);
  const activity = new Activity(rules);
  const dataDir = tmpDir();
  const feature = createFeature({ rules, activity, router: { backends: new Map() }, dataDir, now, deps });
  const saveImage = async (args) => {
    try { return await feature.tools[0].handler(args, {}); }
    catch (e) { if (e instanceof RuleRefusal) return { refusal: e, isError: true, content: [{ type: 'text', text: e.message }] }; throw e; }
  };
  return { rules, activity, dataDir, feature, saveImage };
}

/** A fixture whose save_image may write into one more folder (capture.saveImage.allowedFolders). @param {string} out */
const allowing = (out) => fixture({ values: { global: { 'capture.saveImage.allowedFolders': [out] } } });

/** The refusal's rule, its line for the agent, and that nothing was written. @param {*} r @param {string} file */
function refusedByFolders(r, file) {
  assert.equal(r.refusal?.decision.rule, 'capture.saveImage.allowedFolders', JSON.stringify(r.content));
  assert.match(r.content[0].text, /is outside the folders save_image may write into/);
  assert.match(r.content[0].text, /Settings > Agents/);
  assert.match(r.content[0].text, /rule: Folders agents may save pictures in/);
  assert.equal(fs.existsSync(file), false, `nothing written at ${file}`);
}

test('save_image writes into a listed folder, never outside it: .. and links are resolved before the check', async (t) => {
  const allowed = tmpDir();
  const outside = tmpDir();
  const { feature, saveImage } = allowing(allowed);
  const mine = /Image saved at (.+?)\. /.exec(feature.save('screen_capture', imageResult(PNG)).content.at(-1).text)[1];
  assert.equal(body(await saveImage({ source: mine, destination: path.join(allowed, 'new', 'ok.png') })).ok, true);
  assert.match(feature.tools[0].inputSchema.properties.destination.description, new RegExp(allowed.replace(/[\\.]/g, '\\$&')));
  refusedByFolders(await saveImage({ source: mine, destination: path.join(outside, 'no.png') }), path.join(outside, 'no.png'));

  // '..' climbing out of the folder (left unjoined, as an agent would type it).
  const climb = `${allowed}${path.sep}new${path.sep}..${path.sep}..${path.sep}${path.basename(outside)}${path.sep}up.png`;
  refusedByFolders(await saveImage({ source: mine, destination: climb }), path.join(outside, 'up.png'));
  assert.equal(body(await saveImage({ source: mine, destination: `${allowed}${path.sep}new${path.sep}..${path.sep}down.png` })).ok, true, "'..' that stays inside is fine");

  // A link inside the folder that points outside: the real path counts (a junction needs no admin on Windows).
  const link = path.join(allowed, 'link');
  try { fs.symlinkSync(outside, link, 'junction'); } catch (e) { t.skip(`no links here: ${e.code}`); return; }
  refusedByFolders(await saveImage({ source: mine, destination: path.join(link, 'through.png') }), path.join(outside, 'through.png'));
  refusedByFolders(await saveImage({ source: mine, destination: path.join(link, 'deeper', 'through.png') }), path.join(outside, 'deeper'));
  // A link whose target is gone would create it wherever it points.
  const dangling = path.join(allowed, 'dangling');
  const gone = path.join(outside, 'gone');
  fs.mkdirSync(gone);
  fs.symlinkSync(gone, dangling, 'junction');
  fs.rmdirSync(gone);
  refusedByFolders(await saveImage({ source: mine, destination: path.join(dangling, 'x.png') }), gone);
  // And a link outside that points into the folder is fine: it lands inside.
  const inward = path.join(outside, 'inward');
  fs.symlinkSync(allowed, inward, 'junction');
  assert.equal(body(await saveImage({ source: mine, destination: path.join(inward, 'in.png') })).ok, true);
  assert.deepEqual(fs.readFileSync(path.join(allowed, 'in.png')), PNG);
});

/** What Studio answers when a recording stops. */
const stopped = (artifacts, recordingId = 'rec-1') => ({ content: [{ type: 'text', text: JSON.stringify({ recording_id: recordingId, artifacts }) }] });

test("a recording is read only from Studio's capture folder and written only below recordings/, whatever its paths and id say", async () => {
  const reads = [];
  const { dataDir, feature } = fixture({ now: () => 1234, deps: { captureHost: () => ({ host: { readCapture: async (segments) => { reads.push(segments.join('/')); return Buffer.from('clip'); } } }) } });
  const outside = ['/etc/passwd', '/x/tmp-capture-storage/../secrets.txt', '/x/tmp-capture-storage/$(rm -rf).mp4', '/x/tmp-capture-storage'];
  for (const id of ['..', '../../..']) {
    const result = await feature.recordings.collect({ fullId: 'agent:s1', machine: 'agent' }, stopped({ video: '/Users/x/Library/Roblox/tmp-capture-storage/clip.mp4', ...outside }, id));
    const value = body(result);
    assert.equal(value.artifacts.video, path.join(dataDir, 'recordings', 'capture-1234', 'clip.mp4'), id);
    assert.deepEqual(Object.values(value.artifacts).filter((p) => p !== value.artifacts.video), outside, 'the others keep the path Studio gave');
  }
  assert.deepEqual(reads, ['clip.mp4', 'clip.mp4'], 'nothing outside the capture folder is read');
  assert.equal(fs.existsSync(path.join(dataDir, 'clip.mp4')), false);
});

test('Play starting in one copy waits for a recording in another copy on that machine, never on another (RECORDINGS_HOLD_PLAY_STARTS)', async () => {
  let t = 1_000_000;
  const { feature } = fixture({ now: () => t, deps: { captureHost: () => ({ problem: 'no file reader' }), sleep: async (ms) => { t += ms; await Promise.resolve(); } } });
  const rec = feature.recordings;
  const recording = { fullId: 'agent:a', machine: 'agent' };
  await rec.beforeStart(recording);
  const before = t;
  await rec.holdPlayStart({ fullId: 'win:w', machine: 'win' });
  assert.equal(t, before, 'another machine is not held');
  let started = false;
  const play = rec.holdPlayStart({ fullId: 'agent:b', machine: 'agent' }).then(() => { started = true; });
  for (let i = 0; i < 5; i++) await Promise.resolve();
  assert.equal(started, false, 'held while the other copy records');
  await rec.collect(recording, stopped({}));
  await play;
  assert.equal(started, true);
});
