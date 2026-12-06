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

test("the Devices map's sync chips keep Rojo's red R; the R elsewhere stays the grey mask", () => {
  const css = read('../dashboard/views/devices.css');
  assert.match(css, /\.dv-lk\.rojo \.rojo-r \{[^}]*background: url\(\.\.\/rojo-r\.png\)[^}]*mask: none;/, 'chips draw the red image');
  const theme = read('../dashboard/theme.css');
  assert.match(theme, /\.rojo-r \{[^}]*color: var\(--faint\);[^}]*mask: url\(rojo-r\.png\)/, 'grey mask by default');
});
