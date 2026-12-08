// Laptop or desktop comes from the machine's hardware (a built-in battery) or its Machine type setting, never from its
// name (the 2026-12-08 dashboard audit).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { detectFormFactor, formFactorOf } from '../src/machines/formFactor.js';

test('Windows: a laptop chassis type means a laptop; any other, a desktop (a UPS battery never counts); no answer, unknown', async () => {
  /** @type {string[][]} */ const calls = [];
  const exec = (out) => async (cmd, args) => { calls.push([cmd, ...args]); return out; };
  assert.equal(await detectFormFactor({ platform: 'win32', exec: exec('10\r\n') }), 'laptop');
  assert.equal(await detectFormFactor({ platform: 'win32', exec: exec('3\r\n') }), 'desktop');
  assert.equal(await detectFormFactor({ platform: 'win32', exec: exec('3\r\n31\r\n') }), 'laptop', 'any laptop type among several');
  assert.equal(await detectFormFactor({ platform: 'win32', exec: exec('') }), null);
  assert.ok(calls.every((c) => c[0] === 'powershell.exe' && c.join(' ').includes('Win32_SystemEnclosure') && !c.join(' ').includes('Add-Type')), 'a CIM query, never Add-Type');
});

test('macOS: pmset lists an InternalBattery on a laptop; Linux: a BAT power supply', async () => {
  assert.equal(await detectFormFactor({ platform: 'darwin', exec: async () => "Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t100%; charged" }), 'laptop');
  assert.equal(await detectFormFactor({ platform: 'darwin', exec: async () => "Now drawing from 'AC Power'\n" }), 'desktop');
  assert.equal(await detectFormFactor({ platform: 'linux', listDir: () => ['AC', 'BAT0'] }), 'laptop');
  assert.equal(await detectFormFactor({ platform: 'linux', listDir: () => ['AC'] }), 'desktop');
  assert.equal(await detectFormFactor({ platform: 'linux', listDir: () => { throw new Error('no sysfs'); } }), null);
  assert.equal(await detectFormFactor({ platform: 'aix' }), null);
});

test('only laptop or desktop is passed on; the probe runs hidden', () => {
  assert.equal(formFactorOf('laptop'), 'laptop');
  assert.equal(formFactorOf('tablet'), null);
  assert.equal(formFactorOf(undefined), null);
  assert.match(fs.readFileSync(new URL('../src/machines/formFactor.js', import.meta.url), 'utf8'), /windowsHide: true/);
});

test('the dashboard draws a laptop from the map\'s formFactor only, never from a name', async () => {
  const U = await import('../dashboard/ui.js');
  assert.equal(U.machineIconName({ formFactor: 'laptop' }), 'laptop');
  assert.equal(U.machineIconName({ label: 'Old laptop', formFactor: 'desktop' }), 'monitor');
  assert.equal(U.machineIconName({ label: 'MacBook' }), 'monitor', 'a name says nothing');
  assert.equal(U.machineIconName(null), 'monitor');
});
