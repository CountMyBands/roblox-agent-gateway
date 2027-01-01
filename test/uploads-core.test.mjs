// The uploads feature's building blocks, without tools: the request queue,
// the secret stores, screening merges and prompts, attribution, PNG bleeding.
// v2 specs: test/assets-queue, assets-review, assets-attribution, assets-bleed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { RequestQueue } from '../src/features/uploads/requests.js';
import { decode } from '../src/features/uploads/png.js';
import { chunkImageVerdicts, mergeChunks, screeningSplit, shouldFallBack } from '../src/features/uploads/screening.js';
import { codexArgs, isModelName, childEnv, createCodexProvider } from '../src/features/uploads/providers/codex.js';
import { OsKeychainStore, SecretsUnavailable, createSecretStore } from '../src/secrets/index.js';
import { probeFile } from '../src/features/uploads/media.js';
import { SCREENING_CODEX_NO_TOOLS_ARGS } from '../src/constants/screening.js';
import { UPLOADS_RESTART_FAIL_IN_FLIGHT_TEXT } from '../src/constants/uploads.js';
import { tmpDir, writePng } from './uploads-fakes.mjs';

const queue = (o = {}) => new RequestQueue({ dir: tmpDir(), ttlHours: () => 24, ...o });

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

// ------------------------------------------------------------------ attribution

// ------------------------------------------------------------------ bleeding

// ------------------------------------------------------------------ secrets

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
