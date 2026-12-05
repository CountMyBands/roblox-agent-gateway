// A stranger's install names no one's machines, people, folders, models or
// games: the defaults are neutral and the user's own values arrive through the v2
// import (test/import-v2.test.mjs). This greps src/ for the Setup-specific
// values v3 used to carry (code and text, not comments or learnedFrom history;
// src/import/v2.js is skipped: it holds v2's own built-in values so the import
// can carry them onto the user's install). run_playtest finds a game's harness by
// its PlayTest folder under src, whatever the layout.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRegistry } from '../src/rules/catalog/index.js';
import { findHarnessDirs } from '../src/features/scripted/harness.js';
import { AGENT_TEXT_INSTRUCTION_SENTENCES } from '../src/constants/agentText.js';
import { SCREENING_PROMPT } from '../src/constants/screening.js';

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const IMPORTER = path.join(SRC, 'import', 'v2.js');

/** The Setup-specific values removed from src (each: what it was). */
const REMOVED = [
  [/gpt-5\.6-luna/, "the user's screening model"],
  [/gpt-reserve/, "the user's fallback screening model"],
  [/\.t3[\\/]userdata/, "the user's T3 attachments folder"],
  [/Services[\\/]Core[\\/]PlayTest|Controllers[\\/]Core[\\/]PlayTest/, "the user's Framework harness folders"],
  [/Framework PlayTest/, "the user's Framework named in agent text"],
  [/someuser/i, "the user's Windows user name"],
  [/\bAlex\b|\bKim\b/, "people's names"],
  [/e\.g\. '(win|agent|igloo)\b/, "the user's machine names as examples"],
  [/terminated once/, "the user's account history"],
  [/people working on them/, "the user's machines in agent text"],
];

/** @param {string} dir @returns {string[]} */
const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name);
  if (e.isDirectory()) return files(p);
  return /\.(m?js|luau?)$/.test(e.name) ? [p] : [];
});

/** Code and text lines: comments and learnedFrom (history) left out. @param {string} line */
const isCode = (line) => {
  const t = line.trim();
  return t && !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*') && !t.startsWith('--') && !/learnedFrom/.test(t);
};

test('a fresh install carries none of the Setup-specific values v3 used to have', () => {
  const hits = [];
  for (const file of files(SRC)) {
    if (file === IMPORTER) continue;
    fs.readFileSync(file, 'utf8').split(/\r?\n/).forEach((line, i) => {
      if (!isCode(line)) return;
      const code = line.replace(/\s\/\/ .*$/, ''); // a trailing comment is not code
      for (const [re, what] of REMOVED) if (re.test(code)) hits.push(`${path.relative(SRC, file)}:${i + 1} (${what}): ${line.trim().slice(0, 120)}`);
    });
  }
  assert.deepEqual(hits, []);
});

test('fresh defaults are neutral: nothing configured that names a person, folder or model', () => {
  const reg = createRegistry();
  assert.equal(reg.get('screening.engine'), 'codex', 'Codex, as v3 screened before Claude Code was an engine');
  assert.equal(reg.get('screening.model'), '', "empty: the screening engine's own default model");
  assert.equal(reg.get('screening.fallbackEngine'), 'none', 'no fallback');
  assert.equal(reg.get('screening.fallbackModel'), '', "empty: the fallback engine's own default model");
  assert.equal(reg.get('playtests.scripted.reportDir'), '', "empty: the gateway's data folder");
  assert.deepEqual(reg.get('transfer.insert.allowedFolders'), [], 'none: insert_instance reads nothing until folders are added');
  for (const def of reg.list()) assert.ok(!def.setupSpecific || ['devices.allowLan'].includes(def.id), `${def.id} still has a Setup-specific default`);
  const text = [...Object.values(AGENT_TEXT_INSTRUCTION_SENTENCES), SCREENING_PROMPT, ...reg.list().map((d) => `${d.title} ${d.why} ${d.agentText ?? ''}`)].join('\n');
  assert.doesNotMatch(text, /\bAlex\b|\bKim\b|terminated once|MacBook/);
});

test('run_playtest finds the harness by its PlayTest folder under src, in any layout', () => {
  const make = (layout) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-gateway-v3-harness-'));
    for (const [rel, file] of layout) {
      fs.mkdirSync(path.join(root, rel), { recursive: true });
      fs.writeFileSync(path.join(root, rel, file), 'return {}');
    }
    return root;
  };
  // A framework that nests services (the layout the user's games use).
  const deep = make([['src/Common/Server/Services/Core/PlayTest', 'Service.lua'], ['src/Common/Client/Controllers/Core/PlayTest', 'Controller.lua'], ['src/Common/Shared', 'Util.lua']]);
  const d = findHarnessDirs(deep);
  assert.equal(d.serverDir, path.join(deep, 'src/Common/Server/Services/Core/PlayTest'));
  assert.equal(d.clientDir, path.join(deep, 'src/Common/Client/Controllers/Core/PlayTest'));
  // A flat one.
  const flat = make([['src/Server/PlayTest', 'Service.lua'], ['src/Client/PlayTest', 'Controller.lua']]);
  assert.deepEqual(findHarnessDirs(flat), { serverDir: path.join(flat, 'src/Server/PlayTest'), clientDir: path.join(flat, 'src/Client/PlayTest') });
  // The shallowest wins when a repo has two; none outside src; none at all is null.
  const two = make([['src/A/B/C/PlayTest', 'Service.lua'], ['src/Z/PlayTest', 'Service.lua'], ['other/PlayTest', 'Controller.lua']]);
  assert.deepEqual(findHarnessDirs(two), { serverDir: path.join(two, 'src/Z/PlayTest'), clientDir: null });
  assert.deepEqual(findHarnessDirs(make([['src', 'Main.lua']])), { serverDir: null, clientDir: null });
});
