// The user (2026-12-14): "why is there a green outline". The page area (#view, tabindex -1) takes focus when the user
// clicks empty space, and a key press after that turned on the global :focus-visible ring along the whole page. The
// page area never shows a ring on any tab; real controls keep theirs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');

test('the page area never shows a focus ring; controls keep the global one', () => {
  const theme = read('../dashboard/theme.css');
  const html = read('../dashboard/index.html');
  assert.match(html, /<section class="view" id="view" tabindex="-1">/, 'the page area is the one container that takes focus');
  assert.match(theme, /^:focus-visible \{ outline: 2px solid var\(--accent\); outline-offset: 2px; \}\r?$/m, 'controls keep their ring');
  assert.match(theme, /^#view:focus, #view:focus-visible \{ outline: none; \}\r?$/m, 'the page area has none');
  // No other container in the page takes focus by tabindex -1 (each would need the same rule); ui.js's FOCUSABLE selector
  // ([tabindex="-1"]) only reads it.
  const views = fs.readdirSync(new URL('../dashboard/views/', import.meta.url)).filter((f) => f.endsWith('.js'));
  for (const f of ['../dashboard/app.js', '../dashboard/ui.js', ...views.map((v) => `../dashboard/views/${v}`)]) {
    assert.doesNotMatch(read(f), /tabindex: -1|tabindex: '-1'|(?<!\[)tabindex="-1"/, f);
  }
});
