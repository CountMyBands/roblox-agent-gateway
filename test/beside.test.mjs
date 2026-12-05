// Beside a live gateway, or the product (src/core/beside.js): the dev ports
// stay named constants whatever GATEWAY_RELEASE says, and bin/dev.mjs
// --beside picks them (with observe mode) after the cut-over.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { besideByDefault, besideOptions, besidePort } from '../src/core/beside.js';
import { resolvePort } from '../src/core/server.js';
import { resolveDevicePort } from '../src/machines/deviceLink.js';
import { resolveAgentMcpPort } from '../src/devices/agentMcp.js';
import { doorwayPorts } from '../app/doorwayControl.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { GATEWAY_RELEASE } from '../src/constants/app.js';
import { GATEWAY_MODE } from '../src/constants/tools.js';
import { NETWORK_V3_DEV_PORT } from '../src/constants/network.js';
import { DEVICES_AGENT_MCP_PORT, DEVICES_AGENT_MCP_V3_DEV_PORT, DEVICES_PORT, DEVICES_V3_DEV_PORT } from '../src/constants/devices.js';
import { ROJO_MANAGER_V3_DEV_PORT } from '../src/constants/rojo.js';
import { TRANSFER_RELAY_PORT, TRANSFER_RELAY_V3_DEV_PORT } from '../src/constants/transfer.js';

test('the dev ports are fixed values, whatever GATEWAY_RELEASE says', () => {
  assert.deepEqual([NETWORK_V3_DEV_PORT, TRANSFER_RELAY_V3_DEV_PORT, DEVICES_V3_DEV_PORT, DEVICES_AGENT_MCP_V3_DEV_PORT, ROJO_MANAGER_V3_DEV_PORT], [5747, 5750, 5760, 5761, 5871]);
});

test('beside by default until the cut-over; the switch picks the release ports and full mode after it', () => {
  assert.equal(besideByDefault(), !GATEWAY_RELEASE);
  assert.equal(GATEWAY_MODE, GATEWAY_RELEASE ? 'full' : 'observe');
  const r = createRegistry();
  assert.equal(resolvePort(r), GATEWAY_RELEASE ? r.get('network.port') : NETWORK_V3_DEV_PORT);
  assert.equal(resolveDevicePort(), GATEWAY_RELEASE ? DEVICES_PORT : DEVICES_V3_DEV_PORT);
  assert.equal(resolveAgentMcpPort(), GATEWAY_RELEASE ? DEVICES_AGENT_MCP_PORT : DEVICES_AGENT_MCP_V3_DEV_PORT);
  const door = doorwayPorts(r.get('network.port'));
  assert.equal(door.public, GATEWAY_RELEASE ? r.get('network.port') : NETWORK_V3_DEV_PORT);
});

test('besidePort: the dev port beside a live gateway, else null so the release port applies', () => {
  const r = createRegistry();
  assert.equal(besidePort(NETWORK_V3_DEV_PORT, true), 5747);
  assert.equal(besidePort(NETWORK_V3_DEV_PORT, false), null);
  assert.equal(resolvePort(r, besidePort(NETWORK_V3_DEV_PORT, false)), 4747, 'the product takes 4747');
  assert.equal(resolveDevicePort(besidePort(DEVICES_V3_DEV_PORT, false)), 4760);
  assert.equal(resolveAgentMcpPort(besidePort(DEVICES_AGENT_MCP_V3_DEV_PORT, false)), 4747);
  assert.equal(besidePort(TRANSFER_RELAY_V3_DEV_PORT, false) ?? TRANSFER_RELAY_PORT, 4750);
});

test('--beside: every dev port and observe mode, never a release port', () => {
  const o = besideOptions();
  assert.deepEqual(o, { port: 5747, devicePort: 5760, mode: 'observe', features: { rojo: { managerPort: 5871 }, transfer: { relayPort: 5750 } } });
  const dev = fs.readFileSync(new URL('../bin/dev.mjs', import.meta.url), 'utf8');
  assert.match(dev, /args\.includes\('--beside'\) \? besideOptions\(\)/, 'bin/dev.mjs takes --beside');
});
