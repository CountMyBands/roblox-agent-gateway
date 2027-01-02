// Every returned image saved on the hub, and save_image copying one where the
// agent needs it. Everything happens in temp folders.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { RuleRefusal } from '../src/rules/decision.js';
import { faultOf, refusalFault } from '../src/core/fault.js';
import { createFeature } from '../src/features/images/index.js';
import { IMAGES_RECENT_LIMIT } from '../src/constants/capture.js';
import { DATA_IMAGES_PRUNE_EVERY_MS } from '../src/constants/data.js';
import { tmpDir } from './helpers.mjs';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 9, 9]);
const imageResult = (...images) => ({ content: [{ type: 'text', text: 'shot' }, ...images.map((b) => ({ type: 'image', data: b.toString('base64'), mimeType: b === JPEG ? 'image/jpeg' : 'image/png' }))] });
const body = (r) => JSON.parse(r.content[0].text);

function fixture({ values, now } = {}) {
  const rules = createRegistry();
  if (values) rules.useValues(values);
  const activity = new Activity(rules);
  const dataDir = tmpDir();
  const feature = createFeature({ rules, activity, router: { backends: new Map() }, dataDir, now });
  const saveImage = async (args) => {
    try { return await feature.tools[0].handler(args, {}); }
    catch (e) { if (e instanceof RuleRefusal) return { refusal: e, isError: true, content: [{ type: 'text', text: e.message }] }; throw e; }
  };
  return { rules, activity, dataDir, feature, saveImage };
}

test('save_image is declared as in v2: one tool, destination required, not read-only', () => {
  const { feature } = fixture();
  assert.deepEqual(feature.tools.map((t) => t.name), ['save_image']);
  const [tool] = feature.tools;
  assert.equal(tool.readOnly, false);
  assert.deepEqual(tool.inputSchema.required, ['destination']);
  assert.deepEqual(Object.keys(tool.inputSchema.properties), ['source', 'from_tool', 'target_studio_id', 'destination', 'overwrite']);
  assert.match(tool.description, /kept 7 days/);
});

test('every image a tool returns is saved under <data>/screenshots and the result says where', () => {
  const { feature, dataDir } = fixture();
  const one = feature.save('screen_capture', imageResult(PNG), { target_studio_id: 'win:a' });
  const note = one.content.at(-1).text;
  const file = /Image saved at (.+?\.png)\./.exec(note)[1];
  assert.equal(path.dirname(file), path.join(dataDir, 'screenshots'));
  assert.deepEqual(fs.readFileSync(file), PNG);
  assert.match(note, /use save_image to copy it where you need it/);
  assert.match(note, /never decode or re-save the image through a shell/);
  assert.equal(one.content.length, 3, 'the original content is kept');

  const two = feature.save('capture_plugin_gui', imageResult(PNG, JPEG));
  const both = /Images saved at (.+)\. To keep/.exec(two.content.at(-1).text)[1].split(', ');
  assert.equal(both.length, 2);
  assert.match(both[0], /capture_plugin_gui-.*-1\.png$/);
  assert.match(both[1], /-2\.jpg$/);

  const plain = { content: [{ type: 'text', text: 'no images' }] };
  assert.equal(feature.save('echo', plain), plain, 'a result without images is left alone');
  const own = { content: [{ type: 'image', data: 'x' }], structuredContent: { path: 'C:/elsewhere/shot.png' } };
  assert.equal(feature.save('machine_screenshot', own), own, 'a tool that saved its own image is left alone');
  assert.deepEqual(feature.images.recent().map((r) => r.tool), ['screen_capture', 'capture_plugin_gui', 'capture_plugin_gui', 'machine_screenshot']);
});

test('a result without images is left untouched (every image is saved: IMAGES_SAVE_ALL)', () => {
  const { feature, dataDir } = fixture();
  const r = { content: [{ type: 'text', text: 'no picture' }] };
  assert.equal(feature.save('screen_capture', r), r);
  assert.equal(fs.existsSync(path.join(dataDir, 'screenshots')), false);
});

/** A fixture whose save_image may write into one more folder (capture.saveImage.allowedFolders). @param {string} out */
const allowing = (out) => fixture({ values: { global: { 'capture.saveImage.allowedFolders': [out] } } });

test('save_image copies by source path or by the newest image of a tool on a Studio', async () => {
  const out = tmpDir();
  const { feature, saveImage } = allowing(out);
  const mine = /Image saved at (.+?)\. /.exec(feature.save('screen_capture', imageResult(PNG), { target_studio_id: 'win:mine' }).content.at(-1).text)[1];
  feature.save('screen_capture', imageResult(JPEG), { target_studio_id: 'win:other' });

  const bySource = body(await saveImage({ source: mine, destination: path.join(out, 'a', 'b', 'shot.png') }));
  assert.equal(bySource.ok, true);
  assert.deepEqual(fs.readFileSync(path.join(out, 'a', 'b', 'shot.png')), PNG, 'folders are created');
  const byTool = await saveImage({ from_tool: 'screen_capture', target_studio_id: 'win:mine', destination: path.join(out, 'mine.png') });
  assert.equal(body(byTool).source, mine);
  assert.equal(byTool.structuredContent.ok, true);
  const newest = body(await saveImage({ from_tool: 'screen_capture', destination: path.join(out, 'newest.jpg') }));
  assert.equal(newest.ok, true, 'without a Studio, the newest of any');

  assert.match(body(await saveImage({ destination: path.join(out, 'x.png') })).error, /exactly one of source/);
  assert.match(body(await saveImage({ source: mine, from_tool: 'x', destination: path.join(out, 'x.png') })).error, /exactly one of source/);
  assert.match(body(await saveImage({ from_tool: 'nothing_here', destination: path.join(out, 'x.png') })).error, /no saved image from nothing_here/);
  assert.match(body(await saveImage({ source: mine, destination: 'relative.png' })).error, /absolute path/);
});

test('save_image refusals each name their reason: unsaved sources, wrong extensions, overwrites, folders outside the rule', async () => {
  const out = tmpDir();
  const { feature, saveImage, activity } = allowing(out);
  const mine = /Image saved at (.+?)\. /.exec(feature.save('screen_capture', imageResult(PNG)).content.at(-1).text)[1];
  const elsewhere = path.join(out, 'not-saved.png');
  fs.writeFileSync(elsewhere, PNG);

  const r1 = await saveImage({ source: elsewhere, destination: path.join(out, 'x.png') });
  assert.equal(r1.refusal.decision.constant, 'capture.IMAGES_SAVE_IMAGE_SOURCE_MUST_BE_SAVED');
  assert.match(r1.content[0].text, /Image saved at/);
  const r2 = await saveImage({ source: mine, destination: path.join(out, 'x.gif') });
  assert.equal(r2.refusal.decision.constant, 'capture.IMAGES_SAVE_IMAGE_EXTENSIONS');
  const r3 = JSON.parse((await saveImage({ source: mine, destination: path.join(out, 'x.jpg') })).content[0].text);
  assert.deepEqual([r3.ok, r3.path, fs.existsSync(r3.path), fs.existsSync(path.join(out, 'x.jpg'))], [true, path.join(out, 'x.png'), true, false], 'a PNG asked for as .jpg is saved as .png, and the answer has the path');
  const dest = path.join(out, 'exists.png');
  fs.writeFileSync(dest, 'old');
  const r4 = await saveImage({ source: mine, destination: dest });
  assert.equal(r4.refusal.decision.constant, 'capture.IMAGES_SAVE_IMAGE_OVERWRITE_NEEDS_FLAG');
  assert.match(r4.content[0].text, /pass overwrite: true/);
  assert.equal(body(await saveImage({ source: mine, destination: dest, overwrite: true })).ok, true);
  assert.deepEqual(fs.readFileSync(dest), PNG);
  assert.equal(activity.list().filter((e) => e.kind === 'decision' && e.action === 'refuse').length, 3);
});

/** The refusal's rule, its line for the agent, and that nothing was written. @param {*} r @param {string} file */
function refusedByFolders(r, file) {
  assert.equal(r.refusal?.decision.rule, 'capture.saveImage.allowedFolders', JSON.stringify(r.content));
  assert.match(r.content[0].text, /is outside the folders save_image may write into/);
  assert.match(r.content[0].text, /Settings > Agents/);
  assert.match(r.content[0].text, /rule: Folders agents may save pictures in/);
  assert.equal(fs.existsSync(file), false, `nothing written at ${file}`);
}

test('save_image by default writes to any folder on the hub (capture.saveImage.allowedFolders empty)', async () => {
  const other = tmpDir();
  const { feature, saveImage, rules } = fixture();
  assert.deepEqual(rules.get('capture.saveImage.allowedFolders'), []);
  assert.equal(rules.def('capture.saveImage.allowedFolders').safetyRail, true, 'agents cannot change it');
  const mine = /Image saved at (.+?)\. /.exec(feature.save('screen_capture', imageResult(PNG)).content.at(-1).text)[1];
  const anywhere = path.join(other, 'repo', 'docs', 'shot.png');
  assert.equal(body(await saveImage({ source: mine, destination: anywhere })).ok, true);
  assert.deepEqual(fs.readFileSync(anywhere), PNG);
  assert.doesNotMatch(feature.tools[0].inputSchema.properties.destination.description, /inside one of/);
});

test('save_image with folders listed writes into them and the gateway\'s own image folder only', async () => {
  const other = tmpDir();
  const { feature, saveImage, dataDir } = allowing(tmpDir());
  const mine = /Image saved at (.+?)\. /.exec(feature.save('screen_capture', imageResult(PNG)).content.at(-1).text)[1];
  const own = path.join(dataDir, 'screenshots', 'kept', 'copy.png');
  assert.equal(body(await saveImage({ source: mine, destination: own })).ok, true);
  assert.deepEqual(fs.readFileSync(own), PNG);
  refusedByFolders(await saveImage({ source: mine, destination: path.join(other, 'no.png') }), path.join(other, 'no.png'));
  // The gateway's data folder itself is not the image folder.
  refusedByFolders(await saveImage({ source: mine, destination: path.join(dataDir, 'rules.png') }), path.join(dataDir, 'rules.png'));
  assert.match(feature.tools[0].inputSchema.properties.destination.description, new RegExp(`inside one of: ${path.join(dataDir, 'screenshots').replace(/[\\.]/g, '\\$&')}, `));
});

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

test('save_image folders compare without letter case on Windows', { skip: process.platform !== 'win32' && 'Windows paths only' }, async () => {
  const allowed = tmpDir();
  const outside = tmpDir();
  const { feature, saveImage } = fixture({ values: { global: { 'capture.saveImage.allowedFolders': [allowed.toUpperCase()] } } });
  const mine = /Image saved at (.+?)\. /.exec(feature.save('screen_capture', imageResult(PNG)).content.at(-1).text)[1];
  assert.equal(body(await saveImage({ source: mine, destination: path.join(allowed.toLowerCase(), 'case.png') })).ok, true);
  assert.deepEqual(fs.readFileSync(path.join(allowed, 'case.png')), PNG);
  refusedByFolders(await saveImage({ source: mine, destination: path.join(outside.toUpperCase(), 'no.png') }), path.join(outside, 'no.png'));
});

test('saved images older than data.images.keepDays are pruned when new ones arrive, at most hourly, as a Decision', () => {
  let clock = Date.parse('2026-12-04T10:00:00Z');
  const { feature, activity, dataDir } = fixture({ values: { global: { 'data.images.keepDays': 2 } }, now: () => clock });
  const first = /Image saved at (.+?)\. /.exec(feature.save('screen_capture', imageResult(PNG)).content.at(-1).text)[1];
  const old = new Date(clock - 3 * 24 * 3600_000);
  fs.utimesSync(first, old, old);
  clock += 1000;
  feature.save('screen_capture', imageResult(PNG));
  assert.ok(fs.existsSync(first), 'not within the hour since the last prune');
  clock += DATA_IMAGES_PRUNE_EVERY_MS;
  feature.save('screen_capture', imageResult(PNG));
  assert.equal(fs.existsSync(first), false);
  assert.equal(fs.readdirSync(path.join(dataDir, 'screenshots')).length, 2);
  const d = activity.list().find((e) => e.kind === 'decision' && e.rule === 'data.images.keepDays');
  assert.equal(d.detail.count, 1);
});

test('only the newest saved images are remembered for from_tool', () => {
  const { feature } = fixture();
  for (let i = 0; i < IMAGES_RECENT_LIMIT + 5; i++) feature.save(`t${i}`, imageResult(PNG));
  const recent = feature.images.recent();
  assert.equal(recent.length, IMAGES_RECENT_LIMIT);
  assert.equal(recent[0].tool, 't5');
});

test("a save_image mistake is the caller's: the wrong extension, no source, a relative destination", async () => {
  const { feature, dataDir, saveImage } = fixture();
  feature.save('screen_capture', imageResult(JPEG));
  const wrong = await saveImage({ from_tool: 'screen_capture', destination: path.join(dataDir, 'out.gif') });
  assert.match(wrong.refusal.message, /must end in \.png/);
  assert.equal(refusalFault(wrong.refusal.decision, wrong.refusal.message), 'yours');
  for (const args of [{ destination: path.join(dataDir, 'out.png') }, { from_tool: 'screen_capture', destination: 'out.jpg' }, { from_tool: 'video_capture', destination: path.join(dataDir, 'out.jpg') }]) {
    assert.equal(faultOf(await saveImage(args)), 'yours', JSON.stringify(args));
  }
});
