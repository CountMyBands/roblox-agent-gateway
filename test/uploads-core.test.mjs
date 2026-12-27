// The uploads feature's building blocks, without tools: the request queue,
// the secret stores, screening merges and prompts, attribution, PNG bleeding.
// v2 specs: test/assets-queue, assets-review, assets-attribution, assets-bleed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { RequestQueue, Ledger, cancelRefusal } from '../src/features/uploads/requests.js';
import { withAttribution, AttributionError } from '../src/features/uploads/attribution.js';
import { bleedPng } from '../src/features/uploads/bleed.js';
import { decode } from '../src/features/uploads/png.js';
import { buildPrompt, checkPromptFile, chunkImageVerdicts, loadPrompt, mergeChunks, PromptError, runScreening, screeningSplit, shouldFallBack, backdropFor, screeningCopies } from '../src/features/uploads/screening.js';
import { codexArgs, isModelName, childEnv, createCodexProvider } from '../src/features/uploads/providers/codex.js';
import { MemorySecretStore, PlaintextFileStore, OsKeychainStore, SecretsUnavailable, createSecretStore, describeSecret } from '../src/secrets/index.js';
import { probeFile } from '../src/features/uploads/media.js';
import { SCREENING_CODEX_NO_TOOLS_ARGS, SCREENING_PROMPT_DEFAULT, SCREENING_PROMPT_LOOK_ONLY, SCREENING_BACKDROP_BEHIND_LIGHT, SCREENING_BACKDROP_BEHIND_DARK } from '../src/constants/screening.js';
import { UPLOADS_RESTART_FAIL_IN_FLIGHT_TEXT } from '../src/constants/uploads.js';
import { tmpDir, writePng, writeWav, fakeProvider } from './uploads-fakes.mjs';

const queue = (o = {}) => new RequestQueue({ dir: tmpDir(), ttlHours: () => 24, ...o });

test('approving runs the request and records the result; denying never runs it', async () => {
  const q = queue();
  let ran = 0;
  const a = q.create({ tool: 't', title: 'A' }, async () => { ran++; return { items: [], uploaded: 0 }; });
  const b = q.create({ tool: 't', title: 'B' }, async () => { ran++; });
  await q.approve(a.id);
  assert.equal(q.get(a.id).state, 'completed');
  q.deny(b.id, ' not wanted ');
  assert.equal(q.get(b.id).state, 'denied');
  assert.equal(q.get(b.id).denyReason, 'not wanted');
  assert.equal(ran, 1);
  await assert.rejects(q.approve(b.id), /already denied/);
});

test('a failing runner fails the request with the message and keeps per-item errors', async () => {
  const q = queue();
  const r = q.create({ tool: 't' }, async () => { const e = new Error('All 1 failed'); e.items = [{ ok: false, error: 'x' }]; throw e; });
  await q.approve(r.id);
  assert.equal(r.state, 'failed');
  assert.equal(r.error, 'All 1 failed');
  assert.deepEqual(r.result.items, [{ ok: false, error: 'x' }]);
});

test('wait resolves on a decision, or after the window with the request still pending', async () => {
  const q = queue();
  const r = q.create({ tool: 't' }, async () => ({}));
  const pending = await q.wait(r.id, 20);
  assert.equal(pending.state, 'pending');
  const waiting = q.wait(r.id, 5000);
  q.deny(r.id);
  assert.equal((await waiting).state, 'denied');
});

test('only declared editable fields are accepted, and a blocked request cannot be approved by anyone', async () => {
  const q = queue();
  const r = q.create({ tool: 't', editable: { name: 'old' } }, async () => ({}));
  await q.approve(r.id, { name: 'new', sneaky: 'x' });
  assert.deepEqual(r.edits, { name: 'new' });
  const blocked = q.create({ tool: 't', blocked: true, blockedReason: 'too big' }, async () => ({}));
  await assert.rejects(q.approve(blocked.id), /too big/);
});

test('undecided requests expire after the TTL rule, read at sweep time', () => {
  let now = Date.parse('2026-12-04T00:00:00Z');
  let ttl = 24;
  const q = queue({ now: () => now, ttlHours: () => ttl });
  const r = q.create({ tool: 't' }, async () => ({}));
  now += 23 * 3600_000;
  assert.deepEqual(q.sweep(), []);
  ttl = 1; // a changed rule applies at the next sweep
  const expired = q.sweep();
  assert.equal(expired[0].id, r.id);
  assert.equal(r.state, 'expired');
  assert.match(r.error, /Nobody decided within 1h/);
});

test('requests survive a restart; one mid-upload is marked failed and never runs again', () => {
  const dir = tmpDir();
  const q = new RequestQueue({ dir, ttlHours: () => 24 });
  const a = q.create({ tool: 't' });
  const b = q.create({ tool: 't' });
  q.update(b, { state: 'running' });
  const again = new RequestQueue({ dir, ttlHours: () => 24 });
  assert.equal(again.get(a.id).state, 'pending');
  assert.equal(again.get(b.id).state, 'failed');
  assert.equal(again.get(b.id).error, UPLOADS_RESTART_FAIL_IN_FLIGHT_TEXT);
  assert.equal(again.nextId, 3);
});

test('history trimming keeps undecided work and a partial upload in flight is never tried again', () => {
  const q = queue({ maxHistory: 1 });
  const a = q.create({ tool: 't' });
  const b = q.create({ tool: 't' });
  q.update(b, { partRunning: true });
  q.deny(q.create({ tool: 't' }).id);
  const next = queue({ dir: q.dir });
  assert.equal(next.get(a.id).state, 'pending');
  assert.equal(next.get(b.id).state, 'failed');
  assert.equal(next.busy(), 0);
});

test('progress ticks update observers without flushing the whole history to disk', async (t) => {
  const q = queue();
  const save = t.mock.method(q, 'save');
  const seen = [];
  q.on('changed', (request) => seen.push(request.progress));
  const r = q.create({ tool: 't' }, async (_, progress) => {
    save.mock.resetCalls();
    progress('waiting');
    progress('processing');
    assert.equal(save.mock.callCount(), 0);
    return { uploaded: 1 };
  });
  await q.approve(r.id);
  assert.ok(seen.includes('processing'));
  assert.equal(queue({ dir: q.dir }).get(r.id).state, 'completed');
});

test('the beforeRun guard stops an approved request before it reaches the network', async () => {
  const q = queue();
  let ran = false;
  q.beforeRun = () => { throw new Error('LOCKED'); };
  const r = q.create({ tool: 't' }, async () => { ran = true; });
  await q.approve(r.id);
  assert.equal(r.state, 'failed');
  assert.equal(r.error, 'LOCKED');
  assert.equal(ran, false);
});

test('cancelling: only pending, wakes waiters, apart from denied; refusals say what to do', async () => {
  const q = queue();
  const r = q.create({ tool: 't' }, async () => ({}));
  const waiting = q.wait(r.id, 5000);
  q.cancel(r.id, { reason: 'changed my mind', model: 'M' });
  const done = await waiting;
  assert.equal(done.state, 'cancelled');
  assert.deepEqual(done.cancelledBy, { by: 'agent', model: 'M' });
  assert.throws(() => q.cancel(r.id), /already cancelled/);
  for (const state of ['approved', 'running', 'completed', 'failed', 'denied', 'expired']) assert.ok(cancelRefusal({ id: 9, state }).includes('9'));
  assert.match(cancelRefusal({ id: 9, state: 'running' }), /part of it may already be on Roblox/);
});

test('draining answers every long-poll at once', async () => {
  const q = queue();
  const r = q.create({ tool: 't' }, async () => ({}));
  const waiting = q.wait(r.id, 60_000);
  q.drain();
  assert.equal((await waiting).state, 'pending');
});

test('snapshots: the bytes uploaded are the bytes reviewed', async () => {
  const dir = tmpDir();
  const file = writePng(dir, 'a.png');
  const probe = await probeFile(file, 'Image');
  const q = queue();
  let seen = null;
  const r = q.create({ tool: 't', files: [file], fileHashes: [probe.hash] }, async (_r, _p, media) => { seen = media[0]; return {}; });
  assert.notEqual(r.files[0], file, 'the request keeps its own copy');
  fs.writeFileSync(file, 'changed after review');
  await q.approve(r.id);
  assert.equal(r.state, 'completed');
  assert.deepEqual(decode(seen).width, 4);
  // A changed snapshot is refused.
  const r2 = q.create({ tool: 't', files: [writePng(dir, 'b.png')], fileHashes: [(await probeFile(path.join(dir, 'b.png'), 'Image')).hash] }, async () => ({}));
  fs.writeFileSync(r2.files[0], 'tampered');
  await q.approve(r2.id);
  assert.match(r2.error, /Saved media changed/);
  // A hash that does not match at creation is refused too.
  assert.throws(() => q.create({ tool: 't', files: [file], fileHashes: ['nope'] }), /Media changed/);
});

test('the ledger remembers which file became which asset', () => {
  const dir = tmpDir();
  const l = new Ledger(dir);
  l.record('abc', { assetId: '1', assetType: 'Image' });
  assert.equal(new Ledger(dir).lookup('abc').assetId, '1');
  assert.equal(l.lookup('zzz'), null);
});

test('media probing reads real sizes and durations and blocks what Roblox refuses', async () => {
  const dir = tmpDir();
  const png = await probeFile(writePng(dir, 'big.png', 9000, 1, () => [0, 0, 0, 255]), 'Image');
  assert.equal(png.width, 9000);
  assert.match(png.blocking[0], /exceeds the 8000x8000 image limit/);
  const wav = await probeFile(writeWav(dir, 'a.wav', 2), 'Audio');
  assert.equal(Math.round(wav.durationSeconds), 2);
  assert.deepEqual(wav.blocking, []);
  await assert.rejects(probeFile(path.join(dir, 'missing.png'), 'Image'), /File not found/);
});

// ------------------------------------------------------------------ attribution

test('attribution: exactly one stamp, always the gateway\'s, and the model name is required', () => {
  const template = 'Uploaded in an automation by {model}'; // uploads.attribution's default
  assert.equal(withAttribution('A shovel.', 'Claude Opus 5', { template }), 'A shovel.\n\nUploaded in an automation by Claude Opus 5');
  assert.equal(withAttribution('A shovel.\nUploaded in an automation by Someone Else', 'M2', { template }), 'A shovel.\n\nUploaded in an automation by M2');
  assert.equal(withAttribution('', 'M2', { template }), 'Uploaded in an automation by M2');
  assert.throws(() => withAttribution('x', '', { template }), AttributionError);
  assert.throws(() => withAttribution('x', 'a'.repeat(61), { template }), /short model name/);
});

test('attribution: the line is the setting\'s text; a forged copy of it is stripped; empty adds none (the user, 2026-12-08)', () => {
  const template = 'Made by {model} for Hollow Game (automated)';
  assert.equal(withAttribution('Loot.', 'M2', { template }), 'Loot.\n\nMade by M2 for Hollow Game (automated)');
  assert.equal(withAttribution('Loot.\nMade by Nobody for Hollow Game (automated)', 'M2', { template }), 'Loot.\n\nMade by M2 for Hollow Game (automated)', 'a forged line goes');
  assert.equal(withAttribution('Loot.', 'M2', { template: 'Automated upload' }), 'Loot.\n\nAutomated upload', 'no {model} is fine');
  assert.equal(withAttribution('  Loot.  ', 'M2', { template: '' }), 'Loot.', 'empty: no line');
  assert.equal(withAttribution('Loot.', 'M2', { template: '   ' }), 'Loot.');
  assert.throws(() => withAttribution('x', '', { template: '' }), AttributionError, 'the model name is still required');
});

// ------------------------------------------------------------------ bleeding

test('alpha bleeding colours transparent pixels from their neighbours and leaves alpha alone', () => {
  const dir = tmpDir();
  const file = writePng(dir, 'edge.png', 3, 1, (x) => (x === 0 ? [255, 0, 0, 255] : [0, 0, 0, 0]));
  const out = decode(bleedPng(fs.readFileSync(file)));
  assert.deepEqual([...out.data.subarray(4, 8)], [255, 0, 0, 0]);
  assert.deepEqual([...out.data.subarray(8, 12)], [255, 0, 0, 0]);
  const opaque = writePng(dir, 'solid.png');
  assert.equal(bleedPng(fs.readFileSync(opaque)), null, 'nothing to bleed');
});

// ------------------------------------------------------------------ secrets

test('secret stores: set, get, has, delete, names and "set at" metadata; views say "set 2 days ago"', async () => {
  let now = Date.parse('2026-12-04T10:00:00Z');
  for (const store of [new MemorySecretStore({ now: () => now }), new PlaintextFileStore(tmpDir(), { now: () => now })]) {
    await store.set('a.cookie', 'SECRET');
    assert.equal(await store.get('a.cookie'), 'SECRET');
    assert.equal(await store.has('a.cookie'), true);
    assert.deepEqual(await store.meta('a.cookie'), { setAt: '2026-12-04T10:00:00.000Z', length: 6 });
    assert.deepEqual(await store.names('a.'), ['a.cookie']);
    await assert.rejects(store.set('a.key', ''), /non-empty/);
    assert.equal(await store.delete('a.cookie'), true);
    assert.equal(await store.get('a.cookie'), null);
  }
  const meta = { setAt: '2026-12-02T10:00:00.000Z', length: 40 };
  assert.deepEqual(describeSecret(meta, now), { set: true, setAt: meta.setAt, setAgo: 'set 2 days ago', length: 40 });
  assert.equal(describeSecret({ setAt: new Date(now - 90_000).toISOString(), length: 1 }, now).setAgo, 'set 1 minute ago');
  assert.deepEqual(describeSecret(null), { set: false });
});

test('the OS keychain store refuses without the desktop app, and seals values when given safeStorage', async () => {
  const dir = tmpDir();
  const none = createSecretStore({ kind: 'osKeychain', dataDir: dir });
  await assert.rejects(none.set('x', 'y'), SecretsUnavailable);
  const fake = { isEncryptionAvailable: () => true, encryptString: (t) => Buffer.from([...Buffer.from(t)].reverse()), decryptString: (b) => Buffer.from([...b].reverse()).toString() };
  const store = new OsKeychainStore(dir, { safeStorage: fake });
  await store.set('k', 'TOP-SECRET');
  assert.equal(await store.get('k'), 'TOP-SECRET');
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'keychain.json'), 'utf8'), /TOP-SECRET/);
  assert.equal(createSecretStore({ kind: 'plaintextFile', dataDir: dir }).kind, 'plaintextFile');
});

// ------------------------------------------------------------------ screening

const twoChunks = { files: Array.from({ length: 14 }, (_, i) => `/s/${i}-img${i}.png`) };

test('per-image verdicts: trusted only when they add up, renumbered to file indexes, worst wins', () => {
  assert.equal(chunkImageVerdicts({ verdict: 'clear', images: [{ image: 1, verdict: 'clear' }] }, 2), null, 'one missing');
  assert.equal(chunkImageVerdicts({ verdict: 'violation', images: [{ image: 1, verdict: 'clear', reason: '' }] }, 1), null, 'no image accounts for the violation');
  const chunks = [twoChunks.files.slice(0, 12), twoChunks.files.slice(12)];
  const parts = [
    { verdict: 'clear', summary: 'a', worstCase: 'none found', concerns: [], images: chunks[0].map((_f, i) => ({ image: i + 1, verdict: 'clear', reason: '' })) },
    { verdict: 'violation', summary: 'b', worstCase: 'bad', concerns: [{ image: 'Image 2' }], images: [{ image: 1, verdict: 'clear', reason: '' }, { image: 2, verdict: 'violation', reason: 'a slur' }] },
  ];
  const merged = mergeChunks(twoChunks, chunks, parts);
  assert.equal(merged.verdict, 'violation');
  assert.match(merged.summary, /^Images 1-12: a Images 13-14: b$/);
  assert.equal(merged.images.find((x) => x.verdict === 'violation').index, 13);
  assert.equal(merged.images[13].label, 'img13.png');
  const split = screeningSplit({ state: 'done', ...merged });
  assert.deepEqual(split.flagged, [{ index: 13, label: 'img13.png', reason: 'a slur' }]);
  assert.equal(split.restVerdict, 'clear');
  assert.equal(screeningSplit({ state: 'done', verdict: 'violation', images: null }), null);
});

test('the prompt is the editable instructions with standards, kind and media filled, then the fixed look-only line', () => {
  const prompt = buildPrompt({ template: '<!-- header -->\nJudge {{KIND}} against {{STANDARDS}}.\n{{MEDIA}}', standards: 'RULES', kind: 'Images', images: ['/x/0-cat.png'] });
  assert.match(prompt, /^Judge Images against RULES\.\n1 image\(s\), attached to this message in this order:\n {2}Image 1: cat\.png/);
  assert.ok(prompt.endsWith(SCREENING_PROMPT_LOOK_ONLY));
  // A custom prompt without placeholders still gets standards, media labels and look-only appended.
  const custom = buildPrompt({ template: 'Flag barcodes as violation.', standards: 'RULES', kind: 'Images', images: ['/x/0-box.png'] });
  assert.match(custom, /^Flag barcodes as violation\./);
  assert.match(custom, /RULES/);
  assert.match(custom, /Image 1: box\.png/);
  assert.ok(custom.endsWith(SCREENING_PROMPT_LOOK_ONLY));
  assert.throws(() => buildPrompt({ template: '', standards: 'R', kind: 'Images', images: [] }), /No screening instructions/);
  assert.throws(() => buildPrompt({ template: 'x', standards: '', kind: 'Images', images: [] }), /No Community Standards/);
});

test('the default screening prompt file is readable, covers barcodes and real-world addresses, and loadPrompt refuses missing or unreadable prompts', () => {
  const defPrompt = loadPrompt(SCREENING_PROMPT_DEFAULT);
  assert.match(defPrompt, /barcode/i, 'catches barcodes as Directing Users Off-Platform');
  assert.match(defPrompt, /QR code/i, 'catches QR codes');
  assert.match(defPrompt, /Directing Users Off-Platform/);
  assert.match(defPrompt, /normal maps/i, 'excludes 3D PBR normal maps and mechanical grilles from barcode false positives');
  assert.match(defPrompt, /BARCODES AND SCANNABLE CODES \(`caution`/i, 'holds barcodes as caution/warning instead of auto-declining');
  assert.match(defPrompt, /street address/i, 'catches real-world addresses on labels/receipts');
  assert.match(defPrompt, /\{\{STANDARDS\}\}/);
  assert.match(defPrompt, /\{\{MEDIA\}\}/);

  const dir = tmpDir();
  const good = path.join(dir, 'custom.md');
  const blank = path.join(dir, 'blank.md');
  fs.writeFileSync(good, '<!-- note -->\nCustom screening instructions.');
  fs.writeFileSync(blank, '<!-- note only -->\n   ');
  assert.equal(loadPrompt(good), 'Custom screening instructions.');
  assert.equal(checkPromptFile('').ok, false);
  assert.equal(checkPromptFile('relative.md').ok, false);
  assert.equal(checkPromptFile(dir).ok, false);
  assert.equal(checkPromptFile(blank).ok, false);
  assert.equal(checkPromptFile(path.join(dir, 'gone.md')).ok, false);
  assert.throws(() => loadPrompt(path.join(dir, 'gone.md')), (e) => e instanceof PromptError && !shouldFallBack(e.message));
  assert.throws(() => loadPrompt(SCREENING_PROMPT_DEFAULT, { defaultFile: path.join(dir, 'missing-default.md') }), (e) => e instanceof PromptError && !shouldFallBack(e.message));
});

test('the fallback model answers only when the first failed for a reason another model might not share', async () => {
  assert.equal(shouldFallBack('usage limit reached'), true);
  assert.equal(shouldFallBack("Could not run 'codex': not found on PATH."), false);
  assert.equal(shouldFallBack('Screening timed out after 600s.'), false);
  const dir = tmpDir();
  const request = { type: 'Images', files: [writePng(dir, '0-a.png')] };
  const provider = fakeProvider((call) => {
    if (call.model === 'first') throw new Error('You have hit your usage limit');
    return { verdict: 'clear', summary: 'ok', images: [{ image: 1, verdict: 'clear', reason: '' }] };
  });
  const out = await runScreening(request, { provider, template: '{{MEDIA}}', standards: 'S', model: 'first', fallbackModel: 'second', effort: 'max' });
  assert.equal(out.model, 'second');
  assert.equal(out.fellBackFrom, 'first');
  assert.equal(out.mediaComplete, true);
  const local = fakeProvider(() => { throw new Error("Could not run 'codex': not found on PATH."); });
  await assert.rejects(runScreening(request, { provider: local, template: '{{MEDIA}}', standards: 'S', model: 'first', fallbackModel: 'second', effort: 'max' }), /not found on PATH/);
  assert.equal(local.calls.length, 1);
});

test('transparent PNGs reach the model over a contrasting grey; the upload keeps the original', async () => {
  const dir = tmpDir();
  const white = writePng(dir, '0-white.png', 2, 2, (x) => (x ? [255, 255, 255, 255] : [0, 0, 0, 0]));
  const dark = writePng(dir, '1-dark.png', 2, 2, (x) => (x ? [10, 10, 10, 255] : [0, 0, 0, 0]));
  const solid = writePng(dir, '2-solid.png');
  const work = tmpDir();
  const shown = await screeningCopies([white, dark, solid], work);
  assert.notEqual(shown[0], white);
  assert.equal(shown[2], solid, 'nothing transparent: shown as is');
  assert.equal(decode(fs.readFileSync(shown[0])).data[0], SCREENING_BACKDROP_BEHIND_LIGHT);
  assert.equal(decode(fs.readFileSync(shown[1])).data[0], SCREENING_BACKDROP_BEHIND_DARK);
  assert.deepEqual(backdropFor({ data: Buffer.from([0, 0, 0, 0]) }), [SCREENING_BACKDROP_BEHIND_LIGHT, SCREENING_BACKDROP_BEHIND_LIGHT, SCREENING_BACKDROP_BEHIND_LIGHT]);
});

test('the Codex provider: no tools, a plain model name, a clean environment, and a missing program is a local failure', async () => {
  const args = codexArgs({ model: 'm', effort: 'max', workDir: '/w', schemaPath: '/w/s.json', outputPath: '/w/o.json', images: ['/a.png'] });
  for (const flag of SCREENING_CODEX_NO_TOOLS_ARGS) assert.ok(args.includes(flag));
  assert.deepEqual(args.slice(-3), ['-i', '/a.png', '-']);
  assert.equal(isModelName('gpt-5.6-luna'), true);
  assert.equal(isModelName('x & del'), false);
  assert.equal(childEnv({ ELECTRON_RUN_AS_NODE: '1', KEEP: 'y' }).ELECTRON_RUN_AS_NODE, undefined);
  const provider = createCodexProvider({ env: { PATH: '' }, platform: 'linux', command: 'definitely-not-installed', spawn: () => { throw new Error('must not spawn'); } });
  assert.equal(provider.status().found, false);
  await assert.rejects(provider.judge({ prompt: 'p', images: [], model: 'm', effort: 'max', schema: '{}', timeoutMs: 1000, workDir: tmpDir() }), (e) => !shouldFallBack(e.message));
});
