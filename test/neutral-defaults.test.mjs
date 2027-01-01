// No file anywhere in the repo (code, tests, docs, comments) holds a real
// network address, login, Roblox ID or account name: tests use fakes. The
// guard that checks each push to the public repo relies on this scan. It reads
// built files too (the Studio plugin): they are published like the rest.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Real values that must never be in the repo (names, logins, addresses, Roblox
 * IDs). The list lives outside the repo, on the machines of the people who
 * work on it: a public hash list of short values (an address, an 8-digit ID, a
 * first name) is easy to reverse. One hash per line,
 * sha256('rag-scrub:<kind>:<value>'), first 24 hex characters; '#' lines are
 * comments. Kinds: word (a name or login, case-sensitive), winuser (the user
 * folder in C:\Users\<name>), ip, subnet (an address's first three parts), id
 * (a Roblox user, place, universe or group ID). The file is RAG_SCRUB_HASHES,
 * else ~/.rag-scrub/hashes.txt; without it the repo-wide check is skipped.
 * Tests use fakes such as 100.88.12.34, 192.168.50.x, 10000000001, mainaccount.
 */
const HASHES_FILE = process.env.RAG_SCRUB_HASHES || path.join(os.homedir(), '.rag-scrub', 'hashes.txt');
const REAL_VALUE_HASHES = new Set(fs.existsSync(HASHES_FILE)
  ? fs.readFileSync(HASHES_FILE, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => /^[0-9a-f]{24}$/.test(l))
  : []);

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
/** Where the repo's own files live (bin/'s subfolders are built tools, not source). */
const SCANNED = ['.github', 'app', 'dashboard', 'docs', 'reference', 'scripts', 'src', 'test'];

/** @param {string} dir @returns {string[]} */
const allFiles = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name);
  if (e.isDirectory()) return e.name === 'node_modules' ? [] : allFiles(p);
  return [p];
});

/** Every candidate token in a text, as '<kind>:<value>'. @param {string} text @returns {Set<string>} */
export function realValueCandidates(text) {
  const out = new Set();
  for (const m of text.matchAll(/[A-Za-z0-9_]{4,}/g)) out.add(`word:${m[0]}`);
  for (const m of text.matchAll(/[A-Za-z]:(?:\\{1,2}|\/)Users(?:\\{1,2}|\/)([^\\/\s'"`]+)/g)) out.add(`winuser:${m[1]}`);
  for (const m of text.matchAll(/(?<![\d.])(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}(?![\d])/g)) { out.add(`ip:${m[0]}`); out.add(`subnet:${m[1]}`); }
  for (const m of text.matchAll(/(?<!\d)\d{7,}(?!\d)/g)) out.add(`id:${m[0]}`);
  return out;
}

/** @param {string} candidate */
const hashOf = (candidate) => crypto.createHash('sha256').update(`rag-scrub:${candidate}`).digest('hex').slice(0, 24);
/** @param {string} candidate */
const isRealValue = (candidate) => REAL_VALUE_HASHES.has(hashOf(candidate));

test('the scan finds each kind of value', () => {
  // Fakes hashed the same way stand in for the real ones: a scan that stopped finding anything would pass below.
  const fakes = new Set(['word:someone', 'winuser:someone', 'ip:100.64.1.2', 'subnet:192.168.77', 'id:12345678901'].map(hashOf));
  const found = (text) => [...realValueCandidates(text)].filter((c) => fakes.has(hashOf(c))).sort();
  assert.deepEqual(found('ssh someone@host'), ['word:someone']);
  for (const home of ['C:\\Users\\someone\\x', 'C:/Users/someone/y', '"C:\\\\Users\\\\someone"']) assert.deepEqual(found(home), ['winuser:someone', 'word:someone'], home);
  assert.deepEqual(found('ws://100.64.1.2:4760 192.168.77.9'), ['ip:100.64.1.2', 'subnet:192.168.77']);
  assert.deepEqual(found('placeId: 12345678901,'), ['id:12345678901']);
  assert.deepEqual(found('112345678901 1.100.64.1.2'), [], 'part of a longer number or address');
});

test('no file in the repo holds a real address, login, Roblox ID or account name', { skip: REAL_VALUE_HASHES.size ? false : `no real-value hash list at ${HASHES_FILE}` }, () => {
  const files = [
    ...SCANNED.map((d) => path.join(REPO, d)).filter((d) => fs.existsSync(d)).flatMap(allFiles),
    ...fs.readdirSync(REPO, { withFileTypes: true }).filter((e) => e.isFile() && e.name !== '.git').map((e) => path.join(REPO, e.name)), // a worktree's .git names its own folder
    ...fs.readdirSync(path.join(REPO, 'bin'), { withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(REPO, 'bin', e.name)),
  ];
  const hits = [];
  /** @type {Map<string, boolean>} */
  const seen = new Map();
  for (const file of files) {
    const buf = fs.readFileSync(file);
    if (buf.subarray(0, 8000).includes(0)) continue; // binary
    for (const c of realValueCandidates(buf.toString('utf8'))) {
      if (!seen.has(c)) seen.set(c, isRealValue(c));
      if (seen.get(c)) hits.push(`${path.relative(REPO, file)}: a real ${c.split(':')[0]} (replace it with a fake)`);
    }
  }
  assert.deepEqual(hits, []);
});
