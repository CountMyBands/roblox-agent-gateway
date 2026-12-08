// The app's own windows (pairing, permissions) can't load the dashboard's stylesheet, so they copy its tokens. Each
// token they declare must carry the dashboard's name and value (the audit found the pairing error red off by a shade).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (rel) => fs.readFileSync(new URL(rel, import.meta.url), 'utf-8');
/** The custom properties a :root block declares. @param {string} css */
function tokens(css) {
  const root = /:root\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
  return new Map([...root.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
}

test('the app windows use the dashboard theme tokens, by name and value', () => {
  const theme = tokens(read('../dashboard/theme.css'));
  // The font stacks differ on purpose: the windows have no Lexend file to load.
  const own = new Set(['--font', '--mono']);
  for (const file of ['../app/pairing.html', '../app/permissions.html']) {
    for (const [name, value] of tokens(read(file))) {
      if (own.has(name)) continue;
      assert.ok(theme.has(name), `${file} declares ${name}, which the dashboard theme doesn't have`);
      assert.equal(value, theme.get(name), `${file} ${name}`);
    }
  }
});
