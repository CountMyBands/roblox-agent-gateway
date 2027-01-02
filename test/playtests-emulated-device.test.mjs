// set_emulated_device (src/features/playtests/device.js): v2's tool, run
// through execute_luau as the router forwards it. Fakes only.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { createEmulatedDevice, SET_EMULATED_DEVICE_SCHEMA } from '../src/features/playtests/device.js';
import { EMULATED_DEVICE_OWN_COPY_ONLY_TEXT } from '../src/constants/capture.js';

const text = (value, isError = false) => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }], isError });

function setup(answer) {
  const rules = createRegistry();
  const activity = new Activity(rules);
  const studios = { parse: (raw) => (/^\w+:.+/.test(String(raw ?? '')) ? { fullId: raw, machine: raw.split(':')[0] } : { problem: 'Call list_roblox_studios first.' }) };
  const calls = [];
  const forward = async (name, args) => { calls.push({ name, args }); return answer(args); };
  const d = createEmulatedDevice({ activity, studios });
  return { d, calls, activity, run: async (args) => (await d.setDevice(args, forward)).structuredContent };
}

test("set_emulated_device: v2's name, schema and description", () => {
  const { d } = setup(() => text('{}'));
  assert.equal(d.tool.name, 'set_emulated_device');
  assert.deepEqual(Object.keys(SET_EMULATED_DEVICE_SCHEMA.properties), ['target_studio_id', 'device', 'orientation', 'list']);
  assert.deepEqual(d.tool.inputSchema.required, ['target_studio_id']);
  assert.ok(d.tool.description.startsWith('Switch the device a Studio emulates (phone, tablet, console, PC)'));
  assert.ok(d.tool.description.endsWith(EMULATED_DEVICE_OWN_COPY_ONLY_TEXT));
  assert.equal(d.tool.readOnly, false, 'observe mode refuses it');
});

test('set_emulated_device: runs in Edit through execute_luau and returns the report', async () => {
  const s = setup(() => text('{"device":{"id":"iphone_16","name":"iPhone 16"},"orientation":"Portrait","stopped":false}'));
  const r = await s.run({ target_studio_id: 'agent:abc', device: 'iPhone 16', orientation: 'portrait' });
  assert.equal(r.ok, true);
  assert.equal(r.target_studio_id, 'agent:abc');
  assert.equal(r.device.id, 'iphone_16');
  assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0].name, 'execute_luau');
  assert.equal(s.calls[0].args.datamodel_type, 'Edit');
  assert.match(s.calls[0].args.code, /local want = "iPhone 16"/);
  assert.match(s.calls[0].args.code, /local stop = false/);
  assert.match(s.calls[0].args.code, /Enum\.ScreenOrientation\["LandscapeLeft"\]/);
  assert.ok(!/__[A-Z]+__/.test(s.calls[0].args.code), 'every placeholder filled');
  assert.ok(s.activity.list().some((e) => /emulated device: iPhone 16, Portrait/.test(e.message)), 'History says what changed');
});

test('set_emulated_device: a Studio in Play has no Edit datamodel, so the client is tried', async () => {
  const s = setup((args) => (args.datamodel_type === 'Edit' ? text('the Edit datamodel is not available', true) : text('{"stopped":true}')));
  const r = await s.run({ target_studio_id: 'agent:abc', device: 'OFF' });
  assert.equal(r.ok, true);
  assert.deepEqual(s.calls.map((c) => c.args.datamodel_type), ['Edit', 'Client']);
  assert.match(s.calls[0].args.code, /local stop = true/, 'a stop word turns emulation off');
});

test('set_emulated_device: refusals and script errors come back as errors', async () => {
  const s = setup(() => text("DEVICE_ERROR: no device 'toaster'. Devices: iphone_16 (iPhone 16)"));
  assert.match((await s.d.setDevice({}, async () => text('{}'))).structuredContent.error, /needs a target_studio_id/);
  assert.match((await s.run({ target_studio_id: 'agent:abc', orientation: 'sideways' })).error, /portrait' or 'landscape/);
  const r = await s.run({ target_studio_id: 'agent:abc', device: 'toaster' });
  assert.equal(r.ok, false);
  assert.equal(r.error, "agent:abc: no device 'toaster'. Devices: iphone_16 (iPhone 16)");
});
