// npm run release (scripts/release.mjs): the version, when a run builds nothing, what a Mac that was
// asleep still needs, what staging prunes, the SSH command it borrows from machines.json, and latest.json.
import './temp.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeManifest } from '../scripts/release-manifest.mjs';

test('writeManifest: every app zip with its platform, size and SHA-256; other files ignored', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-manifest-'));
  try {
    fs.writeFileSync(path.join(dir, 'RAG-3.0.185-win32-x64.zip'), 'win bytes');
    fs.writeFileSync(path.join(dir, 'RAG-3.0.185-darwin-arm64.zip'), 'mac bytes!');
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'x');
    const m = await writeManifest(dir, '3.0.185', 'abc123', new Date('2026-12-07T12:00:00Z'));
    assert.equal(m.version, '3.0.185');
    assert.equal(m.commit, 'abc123');
    assert.equal(m.publishedAt, '2026-12-07T12:00:00.000Z');
    assert.deepEqual(m.assets.map((a) => [a.platform, a.size]), [['darwin-arm64', 10], ['win32-x64', 9]]);
    assert.equal(m.assets[1].sha256, crypto.createHash('sha256').update('win bytes').digest('hex'));
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'latest.json'), 'utf8')), m);
    await assert.rejects(writeManifest(dir, '3.0', null), /x\.y\.z/);
    await assert.rejects(writeManifest(fs.mkdtempSync(path.join(os.tmpdir(), 'rag-empty-')), '3.0.1', null), /No app zips/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
