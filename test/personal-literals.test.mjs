// check-personal-literals.mjs: no value tied to one person's setup in code.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { check, localMachines, patterns } from '../scripts/check-personal-literals.mjs';

const hits = (line, local = {}) => patterns(local).filter((p) => p.re.test(line)).map((p) => p.why);

test('home paths, tailnet hosts and Roblox ids are caught; placeholders are not', () => {
  assert.equal(hits("const p = 'C:\\\\Users\\\\someperson\\\\Games';").length, 1);
  assert.equal(hits("const p = '/Users/someperson/Games';").length, 1);
  assert.equal(hits("const p = '/home/someperson/x';").length, 1);
  assert.deepEqual(hits("const p = 'C:/Users/you/Documents';"), []);
  assert.deepEqual(hits("const p = '/Users/tester/.rag/places';"), []);
  assert.deepEqual(hits('const p = `/Users/${name}/x`;'), []);
  assert.equal(hits("const h = 'desk.tail1234.ts.net';").length, 1);
  assert.deepEqual(hits("const h = 'hub-pc.your-tailnet.ts.net';"), []);
  assert.equal(hits("const group = '123456789';").length, 1);
});

test("this install's machines: a label as a string, an id compared, assigned or as a Studio id prefix; role words skipped", () => {
  const local = { ids: ['desk', 'agent'], labels: ['Desk PC'] };
  assert.equal(hits("if (machine === 'desk') return;", local).length, 1);
  assert.equal(hits("open({ machine: 'desk' });", local).length, 1);
  assert.equal(hits("call('desk:1234');", local).length, 1);
  assert.equal(hits("const label = 'desk pc';", local).length, 1);
  assert.deepEqual(hits("const word = 'desk';", local), [], 'a bare word is not a machine');
  assert.deepEqual(hits("if (by === 'agent') return;", local), [], "'agent' is a role in code");
  assert.equal(hits("const x = 'ask Someone first';", { words: ['someone'] }).length, 1);
});

test('the machines file is read from the data folder; code comments and not-personal lines are skipped', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'personal-'));
  try {
    fs.writeFileSync(path.join(root, 'machines.json'), JSON.stringify({ machines: [{ id: 'desk', label: 'Desk PC' }, { id: 'x', label: 'ab' }] }));
    assert.deepEqual(localMachines(root), { ids: ['desk', 'x'], labels: ['Desk PC'] });
    fs.mkdirSync(path.join(root, 'src'));
    fs.writeFileSync(path.join(root, 'src', 'a.js'), [
      "// machine === 'desk' in a comment",
      "const a = machine === 'desk';",
      "const b = machine === 'desk'; // not-personal: a fixture",
      '/* /Users/someperson */ const c = 1;',
    ].join('\n'));
    const found = check({ root, local: { ids: ['desk'], labels: [] } });
    assert.equal(found.length, 1);
    assert.match(found[0], /a\.js:2 /);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
