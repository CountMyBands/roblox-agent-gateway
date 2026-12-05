// the user (2026-12-04): the Rojo icon in Settings is drawn in the text colour like
// the other category icons; Rojo red stays only on Devices' Syncing pill.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');

test("Settings' Rojo icon is the R mark as a mask in currentColor, not the red image", () => {
  const js = read('../dashboard/views/settings.js');
  assert.match(js, /if \(name === 'rojo'\) return h\('span', \{ class: `set-rojo/);
  assert.doesNotMatch(js, /rojoMark\(/, 'no red R image in Settings');
  const css = read('../dashboard/views/settings.css');
  assert.match(css, /\.set-rojo \{[^}]*background-color: currentColor;[^}]*mask: url\(\.\.\/rojo-r\.png\)/);
  assert.match(css, /\.set-nav-i \.set-rojo \{ color: var\(--muted\); \}/);
});
