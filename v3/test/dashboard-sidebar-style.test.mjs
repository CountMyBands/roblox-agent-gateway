// the user (2026-12-04): the main sidebar uses the Settings sidebar's icon stroke and
// text. One rule in theme.css styles both, so they can't drift apart again.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');

test('the main sidebar and Settings share one row and icon style', () => {
  const theme = read('../dashboard/theme.css');
  assert.match(theme, /\.nav a, \.side-foot a, \.set-nav-i \{[^}]*height: 34px;[^}]*font-weight: 500;/);
  assert.match(theme, /\.nav svg, \.side-foot svg, \.set-nav-i svg \{ width: 16px; height: 16px;/);
  assert.match(theme, /\.nav svg \*, \.side-foot svg \*, \.set-nav-i svg \* \{ vector-effect: non-scaling-stroke; stroke-width: var\(--nav-icon-stroke\); \}/);
  assert.match(theme, /--nav-icon-stroke: 1\.4px;/);
  const settings = read('../dashboard/views/settings.css');
  assert.doesNotMatch(settings, /^\.set-nav-i \{/m, 'no second copy of the row style in Settings');
  assert.doesNotMatch(settings, /^\.set-nav-i svg \{/m);
});
