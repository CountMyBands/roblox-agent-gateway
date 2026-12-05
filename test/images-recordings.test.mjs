// video_capture recordings copied to the hub when they stop. A fake capture
// host stands in for reading the Studio machine's capture folder.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { RuleRefusal } from '../src/rules/decision.js';
import { createFeature } from '../src/features/images/index.js';
import { captureRelativePath } from '../src/features/images/recordings.js';
import { RECORDINGS_HOLD_ACTIVE_MAX_MS, RECORDINGS_HOLD_MAX_MS, RECORDINGS_PLAY_START_SETTLE_MS, RECORDINGS_WIPED_TEXT } from '../src/constants/capture.js';
import { tmpDir } from './helpers.mjs';

const stopResult = (artifacts, extra = {}) => ({ content: [{ type: 'text', text: JSON.stringify({ recording_id: 'rec-1', artifacts, ...extra }) }] });
const MAC = '/Users/x/Library/Roblox/tmp-capture-storage/mcp/abc123';

function fixture({ values, host, now } = {}) {
  const rules = createRegistry();
  if (values) rules.useValues(values);
  const activity = new Activity(rules);
  const dataDir = tmpDir();
  const reads = [];
  const captureHost = (machine) => (host === 'none'
    ? { problem: `no file reader for '${machine}'` }
    : { host: { readCapture: async (segments) => { reads.push(segments.join('/')); if (segments.at(-1).includes('broken')) throw new Error('read failed'); return Buffer.from(`bytes of ${segments.join('/')}`); } } });
  const feature = createFeature({ rules, activity, router: { backends: new Map() }, dataDir, now, deps: { captureHost } });
  return { rules, activity, dataDir, feature, rec: feature.recordings, reads };
}

test('only plain names below tmp-capture-storage count as capture files', () => {
  assert.deepEqual(captureRelativePath(`${MAC}/wob-1.mp4`), ['mcp', 'abc123', 'wob-1.mp4']);
  assert.deepEqual(captureRelativePath('C:\\Users\\x\\AppData\\Local\\Roblox\\tmp-capture-storage\\mcp\\id\\v.mp4'), ['mcp', 'id', 'v.mp4']);
  assert.equal(captureRelativePath('/etc/passwd'), null);
  assert.equal(captureRelativePath('/x/tmp-capture-storage/../secrets.txt'), null);
  assert.equal(captureRelativePath('/x/tmp-capture-storage/$(rm -rf).mp4'), null);
  assert.equal(captureRelativePath('/x/tmp-capture-storage'), null);
});

test('a stopped recording is copied to <data>/recordings/<id>/ and answered with hub paths, keeping the originals', async () => {
  const { rec, dataDir, reads, activity } = fixture();
  const target = { fullId: 'agent:s1', machine: 'agent' };
  rec.started(target);
  assert.equal(rec.summary().active.length, 1);
  const result = await rec.collect(target, stopResult({ video: `${MAC}/wob-1.mp4`, manifest: `${MAC}/manifest.json`, stray: '/tmp/elsewhere.txt', broken: `${MAC}/broken.bin` }));
  const value = JSON.parse(result.content[0].text);
  const folder = path.join(dataDir, 'recordings', 'abc123');
  assert.equal(value.artifacts.video, path.join(folder, 'wob-1.mp4'));
  assert.equal(fs.readFileSync(value.artifacts.video, 'utf8'), 'bytes of mcp/abc123/wob-1.mp4');
  assert.equal(value.artifacts.manifest, path.join(folder, 'manifest.json'));
  assert.equal(value.machine_artifacts.video, `${MAC}/wob-1.mp4`);
  assert.equal(value.machine, 'agent');
  assert.equal(value.artifacts.stray, '/tmp/elsewhere.txt');
  assert.equal(value.gateway_warnings.length, 2);
  assert.match(value.gateway_warnings.join('\n'), /stray: .* outside Studio's capture folder/);
  assert.match(value.gateway_warnings.join('\n'), /broken: could not be copied/);
  assert.equal(reads.includes('tmp/elsewhere.txt'), false, 'nothing outside the capture folder is read');
  assert.equal(rec.summary().active.length, 0);
  assert.ok(activity.list().some((e) => e.type === 'recording'));
});

test('a machine the gateway cannot read keeps the machine paths with a warning; errors and other answers pass through', async () => {
  const { rec } = fixture({ host: 'none' });
  const target = { fullId: 'mac:s', machine: 'mac' };
  const value = JSON.parse((await rec.collect(target, stopResult({ video: `${MAC}/v.mp4` }))).content[0].text);
  assert.equal(value.artifacts.video, `${MAC}/v.mp4`);
  assert.match(value.gateway_warnings[0], /not copied to the hub \(no file reader for 'mac'\)/);
  const err = { content: [{ type: 'text', text: 'boom' }], isError: true };
  assert.equal(await rec.collect(target, err), err);
  const other = { content: [{ type: 'text', text: 'Recording started' }] };
  assert.equal(await rec.collect(target, other), other);
});

test('stopping play stops a running recording first and keeps its result for the agent\'s own stop', async () => {
  const { rec, activity } = fixture();
  const target = { fullId: 'agent:s1', machine: 'agent' };
  let stops = 0;
  await rec.beforePlayStop(target, async () => { stops++; return stopResult({ video: `${MAC}/v.mp4` }); });
  assert.equal(stops, 0, 'nothing to stop when not recording');
  rec.started(target);
  await rec.beforePlayStop(target, async () => { stops++; return stopResult({ video: `${MAC}/v.mp4` }); });
  assert.equal(stops, 1);
  const kept = rec.takeStoppedByPlay('agent:s1');
  assert.ok(JSON.parse(kept.content[0].text).artifacts.video.endsWith('v.mp4'));
  assert.match(kept.content.at(-1).text, /stopped this recording when start_stop_play stopped play/);
  assert.equal(rec.takeStoppedByPlay('agent:s1'), null, 'handed over once');
  assert.ok(activity.list().some((e) => e.kind === 'decision' && e.constant === 'capture.RECORDINGS_COPY_TO_HUB'));
});

test('copies older than data.recordings.keepDays are swept, as a Decision; 0 keeps them forever', () => {
  const clock = Date.parse('2026-12-04T10:00:00Z');
  const { rec, dataDir, activity, rules } = fixture({ values: { global: { 'data.recordings.keepDays': 3 } }, now: () => clock });
  const dir = path.join(dataDir, 'recordings');
  for (const [name, days] of [['old', 4], ['new', 1]]) {
    fs.mkdirSync(path.join(dir, name), { recursive: true });
    const t = new Date(clock - days * 24 * 3600_000);
    fs.utimesSync(path.join(dir, name), t, t);
  }
  rules.useValues({ global: { 'data.recordings.keepDays': 0 } });
  assert.deepEqual(rec.sweep(), []);
  rules.useValues({ global: { 'data.recordings.keepDays': 3 } });
  assert.equal(rec.sweep().length, 1);
  assert.deepEqual(fs.readdirSync(dir), ['new']);
  assert.ok(activity.list().some((e) => e.kind === 'decision' && e.rule === 'data.recordings.keepDays'));
});

test('G16: a recording id of dots (".", "..", "../..") never names a folder outside recordings/', async () => {
  for (const id of ['..', '.', '../../..', '...']) {
    const { rec, dataDir } = fixture({ now: () => 1234 });
    const target = { fullId: 'agent:s1', machine: 'agent' };
    const result = await rec.collect(target, stopResult({ video: '/Users/x/Library/Roblox/tmp-capture-storage/clip.mp4' }, { recording_id: id }));
    const value = JSON.parse(result.content[0].text);
    const recordings = path.join(dataDir, 'recordings');
    assert.equal(value.artifacts.video, path.join(recordings, 'capture-1234', 'clip.mp4'), `recording_id ${JSON.stringify(id)}`);
    assert.equal(fs.existsSync(path.join(dataDir, 'clip.mp4')), false, 'nothing written into the data folder itself');
    assert.equal(fs.existsSync(path.join(path.dirname(dataDir), 'clip.mp4')), false);
  }
});

// The real shape on agent (2026-12-05 CarPack): ~/Library/Roblox/tmp-capture-storage/mcp/<uuid>/ holds
// manifest.json, pts.json and wob-<n>.mp4, and a Studio starting on the machine empties mcp/ ~5 s after launch.
const UUID = '6b1f0c2e-9a4d-4f7e-8c11-2d3e4f5a6b7c';
const REAL = `/Users/studiouser/Library/Roblox/tmp-capture-storage/mcp/${UUID}`;
const realStop = () => stopResult({ video: `${REAL}/wob-71120000000.mp4`, manifest: `${REAL}/manifest.json`, timing: `${REAL}/pts.json` }, { recording_id: UUID });
const MANIFEST = JSON.stringify({ schema_version: '1.0', recording_id: UUID, status: 'completed', video: { file: 'wob-71120000000.mp4', codec: 'h264' }, timing: { file: 'pts.json' } });

function macFolder(files) {
  const reads = [];
  const captureHost = () => ({ host: { readCapture: async (segments) => {
    reads.push(segments.join('/'));
    const name = segments.at(-1);
    if (!(name in files)) throw new Error(`cat: /Users/studiouser/Library/Roblox/tmp-capture-storage/${segments.join('/')}: No such file or directory`);
    return Buffer.from(files[name]);
  } } });
  return { captureHost, reads };
}

test("agent's real clip folder (manifest.json, pts.json, wob-*.mp4 under mcp/<uuid>) is copied whole to the hub", async () => {
  const { captureHost, reads } = macFolder({ 'manifest.json': MANIFEST, 'pts.json': '[0,33,66]', 'wob-71120000000.mp4': 'mp4 bytes' });
  const rules = createRegistry();
  const dataDir = tmpDir();
  const feature = createFeature({ rules, activity: new Activity(rules), router: { backends: new Map() }, dataDir, deps: { captureHost } });
  const target = { fullId: 'agent:car', machine: 'agent' };
  feature.recordings.started(target);
  const value = JSON.parse((await feature.recordings.collect(target, realStop())).content[0].text);
  const folder = path.join(dataDir, 'recordings', UUID);
  assert.deepEqual(reads.sort(), [`mcp/${UUID}/manifest.json`, `mcp/${UUID}/pts.json`, `mcp/${UUID}/wob-71120000000.mp4`]);
  assert.equal(value.artifacts.video, path.join(folder, 'wob-71120000000.mp4'));
  assert.equal(JSON.parse(fs.readFileSync(value.artifacts.manifest, 'utf8')).recording_id, UUID);
  assert.equal(fs.readFileSync(value.artifacts.timing, 'utf8'), '[0,33,66]');
  assert.equal(value.gateway_warnings, undefined);
});

test('a clip Studio already deleted (a Studio started on the machine) says so, keeps the machine path and copies what is left', async () => {
  const { captureHost } = macFolder({ 'wob-71120000000.mp4': 'mp4 bytes' });
  const rules = createRegistry();
  const dataDir = tmpDir();
  const feature = createFeature({ rules, activity: new Activity(rules), router: { backends: new Map() }, dataDir, deps: { captureHost } });
  const target = { fullId: 'agent:car', machine: 'agent' };
  feature.recordings.started(target);
  const value = JSON.parse((await feature.recordings.collect(target, realStop())).content[0].text);
  assert.equal(value.artifacts.manifest, `${REAL}/manifest.json`);
  assert.equal(value.artifacts.video, path.join(dataDir, 'recordings', UUID, 'wob-71120000000.mp4'));
  assert.equal(value.gateway_warnings.length, 2);
  for (const w of value.gateway_warnings) assert.ok(w.endsWith(RECORDINGS_WIPED_TEXT), w);
  assert.match(value.gateway_warnings[0], /^manifest: \/Users\/.*\/manifest\.json is gone from 'agent'\./);
});

test('RECORDINGS_HOLD_PLAY_STARTS: Play starting in one copy waits for a recording in another copy on the machine, and a recording waits for a Play start', async () => {
  let t = 1_000_000;
  const rules = createRegistry();
  const activity = new Activity(rules);
  const feature = createFeature({ rules, activity, router: { backends: new Map() }, dataDir: tmpDir(), now: () => t, deps: { captureHost: macFolder({}).captureHost, sleep: async (ms) => { t += ms; await Promise.resolve(); } } });
  const rec = feature.recordings;
  const A = { fullId: 'agent:a', machine: 'agent' };
  const B = { fullId: 'agent:b', machine: 'agent' };
  const W = { fullId: 'win:w', machine: 'win' };

  // Nothing records: Play starts at once.
  let t0 = t;
  await rec.holdPlayStart(B);
  assert.equal(t, t0);
  // B's Play is starting: a recording in A waits until it is done, then RECORDINGS_PLAY_START_SETTLE_MS more.
  let recorded = false;
  const recordingA = rec.beforeStart(A).then(() => { recorded = true; });
  for (let i = 0; i < 5; i++) await Promise.resolve();
  t += 3000;
  await Promise.resolve();
  assert.equal(recorded, false, 'no recording while Play starts in another copy');
  rec.playStartDone(B);
  const doneAt = t;
  await recordingA;
  assert.ok(t - doneAt >= RECORDINGS_PLAY_START_SETTLE_MS, `${t - doneAt} ms after Play was ready`);
  assert.equal(rec.activeOn('agent'), true, 'the recording counts from beforeStart, before Studio answers');
  // A records: B's next Play start waits until it stops; W's (another machine) and A's own do not.
  t0 = t;
  await rec.holdPlayStart(W); rec.playStartDone(W);
  await rec.holdPlayStart(A); rec.playStartDone(A);
  assert.equal(t, t0, 'other machines and the recording Studio itself are not held');
  let started = false;
  const playB = rec.holdPlayStart(B).then(() => { started = true; });
  t += 10_000;
  for (let i = 0; i < 5; i++) await Promise.resolve();
  assert.equal(started, false);
  await rec.collect(A, stopResult({}));
  await playB;
  assert.ok(activity.list().some((e) => e.constant === 'capture.RECORDINGS_HOLD_PLAY_STARTS' && e.action === 'hold' && e.studio === 'agent:b'));
  rec.playStartDone(B);
  // A recording never stopped holds Play for RECORDINGS_HOLD_MAX_MS at most, and stops counting after RECORDINGS_HOLD_ACTIVE_MAX_MS.
  t += RECORDINGS_PLAY_START_SETTLE_MS;
  await rec.beforeStart(A);
  t0 = t;
  await rec.holdPlayStart(B); rec.playStartDone(B);
  assert.ok(t - t0 >= RECORDINGS_HOLD_MAX_MS, 'held up to the cap');
  assert.ok(activity.list().some((e) => e.constant === 'capture.RECORDINGS_HOLD_PLAY_STARTS' && e.action === 'other'), 'going ahead is a Decision');
  t += RECORDINGS_HOLD_ACTIVE_MAX_MS;
  assert.equal(rec.activeOn('agent'), false);
  // A start Studio refused frees the slot.
  await rec.beforeStart(W);
  rec.startFailed(W);
  assert.equal(rec.activeOn('win'), false);
});
