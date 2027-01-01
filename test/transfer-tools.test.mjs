// copy_instance, paste_instance and insert_instance end to end: the real
// rules, activity feed, router and relay, with fake machines whose Studios
// act out the gateway's Luau the way v2's mock did (talking to the relay over
// real loopback HTTP, or staging base64 chunks for the inline path). No
// process, Studio, app or network beyond 127.0.0.1 is touched.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { Router } from '../src/core/router.js';
import { RuleRefusal } from '../src/rules/decision.js';
import { createFeature } from '../src/features/transfer/index.js';
import { TRANSFER_INLINE_PASTE_CHUNK_CHARS } from '../src/constants/transfer.js';
import { tmpDir } from './helpers.mjs';
import { writePlace } from './placeFixture.mjs';

const textResult = (value, isError = false) => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }], isError });
const jsonText = (result) => JSON.parse(result.content.find((c) => c.type === 'text').text);
const noTailscale = async () => ({ error: new Error('no tailscale in tests'), stdout: '', stderr: '' });

/**
 * Studios that run the gateway's transfer Luau like Studio would.
 * noNetwork: execute_luau has no Network capability (inline path).
 */
function fakeStudios({ noNetwork = false, payloadBytes = 128, studios = ['alpha', 'beta'] } = {}) {
  const stash = new Map();
  const runs = [];
  async function execute(args) {
    if (!studios.includes(args.studio_id)) return textResult(`Studio ${args.studio_id} not found`, true);
    if (args.datamodel_type !== 'Edit') return textResult(`${args.datamodel_type} datamodel is not available in Edit mode`, true);
    const code = String(args.code ?? '');
    runs.push({ studio: args.studio_id, code });
    const constant = (name) => { const m = code.match(new RegExp(`^local ${name} = (.*)$`, 'm')); return m ? JSON.parse(m[1].replace(/^\{(.*)\}$/, '[$1]')) : undefined; };
    const text = (v) => textResult(v);
    const baseUrl = constant('BASE_URL');
    const headers = { 'x-transfer-token': constant('TOKEN') };
    const fakeSerialize = (paths) => Buffer.concat([Buffer.from(`RBXM-PAYLOAD:${paths.join('|')}:`, 'latin1'), Buffer.from(Array.from({ length: payloadBytes }, (_, i) => (i * 13 + 7) & 0xff))]);
    const namesOf = (bytes) => {
      const raw = bytes.toString('latin1');
      if (raw.startsWith('RBXM-PAYLOAD:')) return raw.split(':')[1].split('|');
      const first = /<Item class="([^"]+)"[^>]*>[\s\S]*?<string name="Name">([^<]*)<\/string>/.exec(raw);
      return first ? [`${first[2]} (${first[1]})`] : [];
    };
    const missing = (p) => (p.includes('Missing') ? `TRANSFER_ERROR: 'game' has no child 'Missing' (while resolving ${p})` : null);

    if (code.startsWith('--[[gateway:transfer-check]]')) {
      if (noNetwork) return text({ place: 'MockPlace', placeId: 1, httpEnabled: false, networkCapability: false, networkError: "The current thread cannot read 'HttpEnabled' (lacking capability Network)", canToggleHttp: false, serializationService: true, gatewayUrl: baseUrl, gatewayReachable: false, gatewayError: 'no network', httpUsable: false, mode: 'inline', ok: true });
      const allowToggle = constant('ALLOW_TOGGLE');
      const response = await fetch(`${baseUrl}/transfer/ping`, { headers }).catch((e) => ({ ok: false, status: 0, e }));
      const usable = response.ok && allowToggle;
      return text({ place: 'MockPlace', placeId: 1, httpEnabled: false, networkCapability: true, canToggleHttp: allowToggle, serializationService: true, gatewayUrl: baseUrl, gatewayReachable: response.ok, gatewayStatus: response.status, httpUsable: usable, mode: usable ? 'http' : 'inline', ok: true });
    }
    if (code.startsWith('--[[gateway:transfer-upload]]')) {
      const paths = constant('PATHS');
      for (const p of paths) if (missing(p)) return text(missing(p));
      const body = fakeSerialize(paths);
      const response = await fetch(`${baseUrl}/transfer?name=${encodeURIComponent(constant('LABEL'))}&source=MockPlace`, { method: 'POST', headers: { ...headers, 'content-type': 'application/octet-stream' }, body });
      const meta = await response.json();
      return text({ status: 'uploaded', key: meta.key, bytes: body.length, count: paths.length, instances: paths, shortNames: paths.map((p) => p.split('.').pop()), expiresAt: meta.expiresAt });
    }
    if (code.startsWith('--[[gateway:transfer-download]]')) {
      const key = constant('KEY');
      const keep = constant('KEEP');
      if (constant('PARENT_PATH').includes('Missing')) return text("TRANSFER_ERROR: destination parent 'game' has no child 'Missing'");
      const response = await fetch(`${baseUrl}/transfer/${key}`, { headers });
      if (response.status === 404) return text(`TRANSFER_ERROR: key '${key}' is not on the gateway (already consumed, expired, or never uploaded).`);
      const bytes = Buffer.from(await response.arrayBuffer());
      const names = namesOf(bytes);
      let deleted = false;
      if (!keep) deleted = (await fetch(`${baseUrl}/transfer/${key}`, { method: 'DELETE', headers })).ok;
      return text({ status: 'downloaded', key, bytes: bytes.length, count: names.length, parent: constant('PARENT_PATH').replace(/^game\./, ''), instances: names, deletedFromGateway: deleted, kept: keep });
    }
    if (code.startsWith('--[[gateway:inline-copy-begin]]')) {
      const paths = constant('PATHS');
      for (const p of paths) if (missing(p)) return text(missing(p));
      const bytes = fakeSerialize(paths);
      const encoded = bytes.toString('base64');
      const chunk = constant('CHUNK');
      const pieces = [];
      for (let i = 0; i < encoded.length; i += chunk) pieces.push(encoded.slice(i, i + chunk));
      stash.set(constant('KEY'), pieces);
      return text({ status: 'staged', key: constant('KEY'), bytes: bytes.length, encodedLength: encoded.length, chunks: pieces.length, count: paths.length, instances: paths, shortNames: paths.map((p) => p.split('.').pop()), place: 'MockPlace' });
    }
    if (code.startsWith('--[[gateway:inline-copy-chunk]]')) {
      const pieces = stash.get(constant('KEY'));
      if (!pieces) return text(`TRANSFER_ERROR: staged chunks for key '${constant('KEY')}' are gone from ServerStorage.`);
      const index = constant('INDEX');
      if (constant('LAST')) stash.delete(constant('KEY'));
      return text({ index, chunk: pieces[index - 1] });
    }
    if (code.startsWith('--[[gateway:inline-paste-chunk]]')) {
      const key = constant('KEY');
      const index = constant('INDEX');
      // As Studio does: a StringValue takes fewer than 200,000 characters.
      if (constant('DATA').length >= 200_000) return textResult('Unable to assign property Value. Provided string length (200000) is greater than or equal to max length (200000)', true);
      if (index === 1) stash.set(key, []);
      stash.get(key)[index - 1] = constant('DATA');
      return text({ index, stored: constant('DATA').length });
    }
    if (code.startsWith('--[[gateway:inline-paste-end]]')) {
      const key = constant('KEY');
      const pieces = stash.get(key) ?? [];
      stash.delete(key);
      if (constant('PARENT_PATH').includes('Missing')) return text("TRANSFER_ERROR: destination parent 'game' has no child 'Missing'");
      if (pieces.length !== constant('CHUNKS')) return text('TRANSFER_ERROR: chunk count mismatch');
      const bytes = Buffer.from(pieces.join(''), 'base64');
      if (bytes.length !== constant('EXPECTED_BYTES')) return text(`TRANSFER_ERROR: decoded ${bytes.length} bytes but expected ${constant('EXPECTED_BYTES')}`);
      const names = namesOf(bytes);
      return text({ status: 'pasted', key, bytes: bytes.length, count: names.length, parent: constant('PARENT_PATH').replace(/^game\./, ''), instances: names });
    }
    return textResult('fake execute_luau: unrecognized script', true);
  }
  return { execute, runs, stash };
}

/** A machine as the router sees it, whose Studios are the fake. */
function backend(id, fake) {
  return {
    id, label: id, enabled: true, remote: false, state: 'connected', generation: 0, machine: { id, transport: { kind: 'local', command: process.execPath, args: [] } },
    tools: [{ name: 'execute_luau', inputSchema: { type: 'object', properties: { code: { type: 'string' }, datamodel_type: { type: 'string' }, studio_id: { type: 'string' } } } }],
    call: async (_name, args) => fake.execute(args),
    summary() { return { name: id }; },
  };
}

async function fixture({ studio = {}, values } = {}) {
  const rules = createRegistry();
  if (values) rules.useValues(values);
  const activity = new Activity(rules);
  const fake = fakeStudios(studio);
  // The gateway acts (mode full), as v2 always did; observe mode (GATEWAY_MODE until the cut-over) refuses execute_luau.
  const router = new Router({ rules, activity, backends: [backend('test', fake)], mode: 'full' });
  const dataDir = tmpDir();
  const feature = createFeature({ rules, activity, router, dataDir, deps: { relayPort: 0, tailscale: noTailscale } });
  await feature.start();
  const call = async (name, args) => {
    try { return await feature.tools.find((t) => t.name === name).handler(args, {}); }
    catch (e) { if (e instanceof RuleRefusal) return { refusal: e, isError: true, content: [{ type: 'text', text: e.message }] }; throw e; }
  };
  const decisions = (filter) => activity.list().filter((e) => e.kind === 'decision' && Object.entries(filter).every(([k, v]) => e[k] === v));
  return { fake, feature, dataDir, call, decisions, close: () => feature.stop() };
}

test('copy_instance/paste_instance relay opaque payloads over HTTP without exposing them', async () => {
  const f = await fixture();
  const { call, feature } = f;
  try {
    const sourceCheck = jsonText(await call('copy_instance', { target_studio_id: 'test:alpha', check_only: true }));
    assert.equal(sourceCheck.ok, true, JSON.stringify(sourceCheck));
    assert.equal(sourceCheck.mode, 'http');
    assert.equal(sourceCheck.check.httpEnabled, false);
    assert.equal(sourceCheck.check.canToggleHttp, true);
    assert.equal(sourceCheck.check.gatewayReachable, true);
    assert.match(sourceCheck.check.modeReason, /HttpService works/);
    const relay = feature.relaySummary('test');
    assert.equal(relay.mode, 'http');
    assert.equal(relay.target, 'test:alpha');
    assert.ok(relay.checkedAt);
    assert.match(f.fake.runs[0].code, /^local ALLOW_TOGGLE = true$/m, 'HttpEnabled may be raised for the request');

    const destinationCheck = jsonText(await call('paste_instance', { target_studio_id: 'test:beta', check_only: true }));
    assert.equal(destinationCheck.ok, true);
    assert.deepEqual(destinationCheck.pending, []);

    // Copy -> paste with no key: refused, the waiting keys listed (the newest may be another agent's) -> paste by key.
    const copied = jsonText(await call('copy_instance', { target_studio_id: 'test:alpha', instance_paths: ['game.Workspace.House', 'game.ReplicatedStorage.Sword'] }));
    assert.equal(copied.ok, true, JSON.stringify(copied));
    assert.equal(copied.stage, 'copied');
    assert.equal(copied.mode, 'http');
    assert.match(copied.key, /^[a-f0-9]{16}$/);
    assert.equal(copied.count, 2);
    assert.equal(JSON.stringify(copied).includes('RBXM-PAYLOAD'), false, 'payload bytes never appear in a tool result');
    assert.equal(feature.statusForAgents().pending, 1);
    const keyless = await call('paste_instance', { target_studio_id: 'test:beta', destination_parent: 'game.ServerStorage' });
    assert.equal(keyless.isError, true);
    assert.match(jsonText(keyless).error, /needs key.*Nothing was pasted/);
    assert.deepEqual(jsonText(keyless).pending.map((/** @type {*} */ p) => p.key), [copied.key]);
    assert.equal(feature.statusForAgents().pending, 1, 'still waiting');
    const pasted = jsonText(await call('paste_instance', { target_studio_id: 'test:beta', key: copied.key, destination_parent: 'game.ServerStorage' }));
    assert.equal(pasted.ok, true, JSON.stringify(pasted));
    assert.equal(pasted.key, copied.key);
    assert.equal(pasted.bytes, copied.bytes);
    assert.equal(pasted.parent, 'ServerStorage');
    assert.deepEqual(pasted.instances, ['game.Workspace.House', 'game.ReplicatedStorage.Sword']);
    assert.equal(pasted.deletedFromGateway, true);
    assert.equal(JSON.stringify(pasted).includes('RBXM-PAYLOAD'), false);
    assert.equal(feature.summary().pending.length, 0);

    // Copy with label -> paste with keep -> paste again by key -> gone -> nothing left -> discard.
    const staged = jsonText(await call('copy_instance', { target_studio_id: 'test:alpha', instance_paths: ['game.Workspace.Tree'], label: 'tree' }));
    const pendingList = jsonText(await call('paste_instance', { target_studio_id: 'test:beta', check_only: true })).pending;
    assert.deepEqual(pendingList.map((p) => [p.key, p.name]), [[staged.key, 'tree']]);
    assert.deepEqual(Object.keys(pendingList[0]), ['key', 'name', 'bytes', 'createdAt']);
    const kept = jsonText(await call('paste_instance', { target_studio_id: 'test:beta', key: staged.key, keep: true }));
    assert.equal(kept.kept, true);
    assert.equal(kept.deletedFromGateway, false);
    const again = jsonText(await call('paste_instance', { target_studio_id: 'test:beta', key: staged.key }));
    assert.equal(again.deletedFromGateway, true);
    const missing = await call('paste_instance', { target_studio_id: 'test:beta', key: staged.key });
    assert.equal(missing.isError, true);
    assert.match(jsonText(missing).error, /No pending copy with key/);
    const empty = await call('paste_instance', { target_studio_id: 'test:beta' });
    assert.equal(empty.isError, true);
    assert.match(empty.content[0].text, /Nothing to paste/);
    const rock = jsonText(await call('copy_instance', { target_studio_id: 'test:alpha', instance_paths: ['game.Workspace.Rock'] }));
    const discarded = jsonText(await call('paste_instance', { discard: true, key: rock.key }));
    assert.deepEqual(discarded, { ok: true, stage: 'discarded', key: rock.key, deleted: true });
    assert.equal((await call('paste_instance', { discard: true })).isError, true);
  } finally { await f.close(); }
});

test('without Network the copy rides base64 chunks through execute_luau, byte for byte, via a ServerStorage stash', async () => {
  // 300 KB of payload forces several copy chunks and two paste chunks.
  const f = await fixture({ studio: { noNetwork: true, payloadBytes: 300 * 1024 } });
  const { call, feature } = f;
  try {
    const check = jsonText(await call('copy_instance', { target_studio_id: 'test:alpha', check_only: true }));
    assert.equal(check.mode, 'inline');
    assert.equal(check.check.networkCapability, false);
    assert.equal(check.check.cause, 'network');
    assert.match(check.check.fix, /Assistant Settings > MCP Permissions > Connect to the internet/);
    assert.match(check.check.modeReason, /no Network capability/);
    const flagged = feature.relaySummary('test');
    assert.equal(flagged.mode, 'inline');
    assert.deepEqual(flagged.blocked, ['test:alpha']);

    const copied = jsonText(await call('copy_instance', { target_studio_id: 'test:alpha', instance_paths: ['game.Workspace.BigModel'], label: 'big' }));
    assert.equal(copied.ok, true, JSON.stringify(copied));
    assert.equal(copied.mode, 'inline');
    assert.ok(copied.bytes > 300 * 1024);
    assert.ok(JSON.stringify(copied).length < 4000, 'an inline copy result stays small');
    assert.ok(f.fake.runs.filter((r) => r.code.startsWith('--[[gateway:inline-copy-chunk]]')).length > 1, 'several copy chunks');
    assert.match(f.fake.runs.find((r) => r.code.startsWith('--[[gateway:inline-copy-begin]]')).code, /__StudioGatewayTransfer_/);
    const stored = fs.readFileSync(path.join(f.dataDir, 'transfers', `${copied.key}.rbxm`));
    const expected = Buffer.concat([Buffer.from('RBXM-PAYLOAD:game.Workspace.BigModel:', 'latin1'), Buffer.from(Array.from({ length: 300 * 1024 }, (_, i) => (i * 13 + 7) & 0xff))]);
    assert.equal(createHash('sha256').update(stored).digest('hex'), createHash('sha256').update(expected).digest('hex'));
    assert.ok(f.decisions({ constant: 'transfer.TRANSFER_INLINE_ALLOWED', action: 'other' }).length >= 1, 'the fallback is a Decision');

    const pasted = jsonText(await call('paste_instance', { target_studio_id: 'test:beta', key: copied.key, destination_parent: 'game.ReplicatedStorage' }));
    assert.equal(pasted.ok, true, JSON.stringify(pasted));
    assert.equal(pasted.mode, 'inline');
    assert.equal(pasted.bytes, copied.bytes);
    assert.equal(pasted.parent, 'ReplicatedStorage');
    assert.deepEqual(pasted.instances, ['game.Workspace.BigModel']);
    assert.equal(pasted.deletedFromGateway, true);
    const pasteChunks = Math.ceil(Math.ceil(copied.bytes / 3) * 4 / TRANSFER_INLINE_PASTE_CHUNK_CHARS);
    assert.ok(pasteChunks > 1);
    assert.equal(f.fake.runs.filter((r) => r.code.startsWith('--[[gateway:inline-paste-chunk]]')).length, pasteChunks);
    assert.equal(JSON.stringify(pasted).includes('RBXM-PAYLOAD'), false);
    assert.equal(f.fake.stash.size, 0, 'no staged chunks are left behind');
  } finally { await f.close(); }
});

test('search_place_file looks inside a saved place, and insert_instance brings a piece of it in: only from the allowed folders, and the place file stays as it was', async () => {
  const allowed = tmpDir();
  const outside = tmpDir();
  const town = path.join(allowed, 'Town.rbxl');
  for (const dir of [allowed, outside]) fs.writeFileSync(path.join(dir, 'Town.rbxl'), writePlace());
  const f = await fixture({ values: { global: { 'transfer.insert.allowedFolders': [allowed] } } });
  try {
    const first = jsonText(await f.call('search_place_file', { file_path: town, class_name: 'Part', limit: 3 }));
    assert.deepEqual([first.total, first.found.length, first.more, first.next_offset], [4, 3, 1, 3]);
    const inserted = jsonText(await f.call('insert_instance', { target_studio_id: 'test:alpha', file_path: town, instance_paths: ['game.Workspace.House'] }));
    assert.equal(inserted.ok, true, JSON.stringify(inserted));
    assert.deepEqual([inserted.taken, inserted.instances_inside], [[{ path: 'game.Workspace.House', class: 'Model' }], 5]);
    assert.equal(f.feature.summary().pending.length, 0, 'nothing stays parked');
    assert.ok(fs.readFileSync(town).equals(writePlace()));

    for (const [name, args] of [['search_place_file', {}], ['insert_instance', { target_studio_id: 'test:alpha', instance_paths: ['game.Workspace.House'] }]]) {
      const out = await f.call(name, { file_path: path.join(outside, 'Town.rbxl'), ...args });
      assert.equal(out.refusal.decision.rule, 'transfer.insert.allowedFolders', name);
      const xml = await f.call(name, { file_path: path.join(allowed, 'Town.rbxlx'), ...args });
      assert.equal(xml.refusal.decision.constant, 'transfer.TRANSFER_PLACE_EXTENSIONS', name);
      assert.match(xml.refusal.message, /Only binary place and model files/);
    }
  } finally { await f.close(); }
});

test('insert_instance refuses paths outside the allowed folders, odd paths and non-model files, each naming its reason', async () => {
  const allowed = tmpDir();
  const outside = tmpDir();
  const write = (dir, name, content) => { const p = path.join(dir, name); fs.writeFileSync(p, content); return p; };
  const good = '<roblox!binary';
  const f = await fixture({ values: { global: { 'transfer.insert.allowedFolders': [allowed] } } });
  try {
    const outsideFile = write(outside, 'x.rbxm', good);
    const r1 = await f.call('insert_instance', { target_studio_id: 'test:alpha', file_path: outsideFile });
    assert.equal(r1.refusal.decision.rule, 'transfer.insert.allowedFolders');
    assert.match(r1.content[0].text, /is outside the folders agents may load files from/);

    const r2 = await f.call('insert_instance', { target_studio_id: 'test:alpha', file_path: 'relative/x.rbxm' });
    assert.equal(r2.refusal.decision.constant, 'transfer.TRANSFER_INSERT_STRICT_PATHS');
    const r3 = await f.call('insert_instance', { target_studio_id: 'test:alpha', file_path: `${allowed}/sub/../x.rbxm` });
    assert.equal(r3.refusal.decision.constant, 'transfer.TRANSFER_INSERT_STRICT_PATHS');
    const r4 = await f.call('insert_instance', { target_studio_id: 'test:alpha', file_path: write(allowed, 'x.txt', good) });
    assert.equal(r4.refusal.decision.constant, 'transfer.TRANSFER_INSERT_MODEL_FILES_ONLY');
    const r5 = await f.call('insert_instance', { target_studio_id: 'test:alpha', file_path: write(allowed, 'fake.rbxm', 'MZ not a model') });
    assert.equal(r5.refusal.decision.constant, 'transfer.TRANSFER_INSERT_MODEL_FILES_ONLY');
    assert.match(r5.content[0].text, /doesn't start with <roblox/);
    const big = path.join(allowed, 'big.rbxm');
    fs.writeFileSync(big, good);
    fs.truncateSync(big, 64 * 1024 * 1024 + 1);
    const r6 = await f.call('insert_instance', { target_studio_id: 'test:alpha', file_path: big, check_only: true });
    assert.equal(r6.refusal.decision.constant, 'transfer.TRANSFER_INSERT_MAX_MB');
    fs.rmSync(big);

    const r7 = jsonText(await f.call('insert_instance', { target_studio_id: 'test:alpha', file_path: path.join(allowed, 'none.rbxm') }));
    assert.deepEqual([r7.ok, r7.stage], [false, 'file']);
    assert.match(r7.error, /No file at/);
    const r8 = jsonText(await f.call('insert_instance', { target_studio_id: 'test:alpha', file_path: write(allowed, 'empty.rbxm', '') }));
    assert.match(r8.error, /is empty/);
    assert.equal(f.decisions({ action: 'refuse' }).length, 6, 'every refusal went to the activity feed');
    assert.equal(f.fake.runs.length, 0, 'no Studio was asked anything');
    // readModelFile, for the gateway's other tools: the same folders.
    assert.match(f.feature.readModelFile(outsideFile).error, /./);
    assert.equal(f.feature.readModelFile(write(allowed, 'a.rbxm', good)).bytes?.toString(), good);
  } finally { await f.close(); }

  const none = await fixture({ values: { global: { 'transfer.insert.allowedFolders': [] } } });
  try {
    const r = await none.call('insert_instance', { target_studio_id: 'test:alpha', file_path: write(allowed, 'y.rbxm', good) });
    assert.equal(r.refusal.decision.rule, 'transfer.insert.allowedFolders', 'an empty list allows nothing');
  } finally { await none.close(); }
});
