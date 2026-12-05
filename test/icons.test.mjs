// RAG has one logo, the green hub mark (the user, 2026-12-05): app/assets/icon.svg, and every icon is drawn from it
// by scripts/generate-icons.mjs (npm run icons).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n').trim();

test('the dashboard favicon and sidebar mark are the logo itself', () => {
  assert.equal(read('dashboard/app-icon.svg'), read('app/assets/icon.svg'));
});

test('the logo is the hub mark: its green ring, which each tray state recolours', () => {
  const svg = read('app/assets/icon.svg');
  assert.match(svg, /#34d399/);
  assert.match(svg, /<circle/, 'the jack\'s three ends');
});

test('no old S mark is left anywhere in the repo', () => {
  const hits = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      if (['node_modules', 'dist', '.git'].includes(e.name)) continue;
      const rel = path.join(dir, e.name);
      if (e.isDirectory()) { walk(rel); continue; }
      if (!/\.(svg|html|js|mjs|css|lua|json)$/.test(e.name) || rel.endsWith('icons.test.mjs')) continue;
      if (fs.readFileSync(path.join(ROOT, rel), 'utf8').includes('M-32.5 -32.5')) hits.push(rel);
    }
  };
  walk('.');
  assert.deepEqual(hits, []);
});

test('every icon the app loads is there', () => {
  const names = ['icon.svg', 'icon.png', 'icon.ico', 'icon-1024.png', ...[16, 24, 32, 48, 64, 128, 256].map((s) => `icon-${s}.png`)];
  for (const state of ['good', 'warning', 'critical', 'off']) {
    names.push(`status-${state}.png`);
    for (const kind of ['approval', 'signin']) for (const sfx of ['', '@1.25x', '@1.5x', '@2x']) names.push(`status-${state}-${kind}${sfx}.png`);
  }
  for (const kind of ['approval', 'signin']) for (const sfx of ['', '@1.25x', '@1.5x', '@2x']) names.push(`badge-${kind}${sfx}.png`);
  const missing = names.filter((n) => !fs.existsSync(path.join(ROOT, 'app', 'assets', n)));
  assert.deepEqual(missing, []);
});
