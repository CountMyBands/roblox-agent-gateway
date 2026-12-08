// A project that syncs names its window as a fact with the window's icon and a link to that window's panel (the user
// 2026-12-08: "make this a window icon and say the name of the window and a link to it like the window has for the
// project"), one helper in dashboard/ui.js for every panel.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const { syncedWindowMeta, META_ICONS } = await import('../dashboard/ui.js');

test('syncedWindowMeta: the window icon (a flask for a test copy), "Machine · window", and a link to its panel', () => {
  const opened = [];
  const m = syncedWindowMeta({ id: 'win:abc', where: 'Windows PC · Hollow Game' }, (id, isCopy) => opened.push([id, isCopy]));
  assert.equal(META_ICONS[m.kind], 'studio');
  assert.equal(m.text, 'Windows PC · Hollow Game');
  m.onclick();
  assert.deepEqual(opened, [['win:abc', false]]);
  const copy = syncedWindowMeta({ id: 'agent:alley', where: 'MacBook · Alley combat loop', isCopy: true }, (id, isCopy) => opened.push([id, isCopy]));
  assert.equal(META_ICONS[copy.kind], 'flask');
  copy.onclick();
  assert.deepEqual(opened.at(-1), ['agent:alley', true]);
});

test('the project panel uses it while the project syncs, and its word otherwise', () => {
  const src = fs.readFileSync(new URL('../dashboard/views/projectPanel.js', import.meta.url), 'utf-8');
  assert.match(src, /st\.state === 'syncing' && p\.holder\s*\?\s*syncedWindowMeta\(p\.holder,/);
  const projects = fs.readFileSync(new URL('../dashboard/views/projects.js', import.meta.url), 'utf-8');
  assert.match(projects, /where: at \? `\$\{labelOf\(at\)\} · \$\{name\}` : name/, 'always the machine, then the window');
});
