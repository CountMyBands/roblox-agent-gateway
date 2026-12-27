// npm run update -- --set (scripts/update-settings.mjs): a change the rules
// store would refuse is refused before the app is touched, and one that fails
// after the app stopped never keeps it down. Temp data folders only.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { applySets, checkSets, parseSet } from '../scripts/update-settings.mjs';
import { tmpDir } from './helpers.mjs';

const temps = [];
const temp = () => { const d = tmpDir(); temps.push(d); return d; };
after(() => { for (const d of temps) fs.rmSync(d, { recursive: true, force: true }); });

test('--set is read as rule, JSON value (or text) and machine', () => {
  assert.deepEqual(parseSet('app.launchAtLogin=true@win'), { rule: 'app.launchAtLogin', value: true, scope: 'machine', target: 'win' });
  assert.deepEqual(parseSet('network.port=4750'), { rule: 'network.port', value: 4750 });
  assert.throws(() => parseSet('network.port'), /--set wants/);
});

test('a bad --set is refused up front, and trying one out writes nothing', () => {
  const dir = temp();
  assert.throws(() => checkSets(dir, [parseSet('no.such.rule=1')]), /--set no\.such\.rule: unknown rule/);
  assert.throws(() => checkSets(dir, [parseSet('app.launchAtLogin="maybe"@win')]), /--set app\.launchAtLogin: /, 'the value too, not only the name');
  checkSets(dir, [parseSet('app.launchAtLogin=true@win')]);
  assert.deepEqual(fs.readdirSync(dir), [], 'the data folder is only read');
});

test('a --set that fails once the app has stopped is told and left out; the others are written and the update goes on', () => {
  const dir = temp();
  const said = [];
  const failed = applySets(dir, [parseSet('app.launchAtLogin="maybe"@win'), parseSet('app.launchAtLogin=true@win')], 'a test (npm run update)', (line) => said.push(line));
  assert.equal(failed.length, 1);
  assert.match(failed[0], /^app\.launchAtLogin for win was not set: /);
  assert.match(said.at(-1), /set app\.launchAtLogin for win: .*-> true/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'rules.json'), 'utf8')).values.machines.win['app.launchAtLogin'], true);
});
