#!/usr/bin/env node
// Starts Agent Gateway v3 against a machines file and a data folder, for
// manual development runs. It listens on the dev port (NETWORK_V3_DEV_PORT,
// 5747, in src/constants/network.js) until the cut-over, and starts in observe mode (GATEWAY_MODE), so it
// lists Studios and reads but never launches, closes, plays, edits or uploads.
//
//   node bin/dev.mjs --machines <machines.json> --data <data folder> [--port <n>] [--device-port <n>]
//
// machines.json is a list of {id, label?, enabled?, transport: {kind, command, args?, env?}}
// (the shape `node scripts/import-v2.mjs --json` prints under "machines"); the
// dashboard's Add a machine appends to it.
//
// This is a real entry point, so it gives the gateway the real process runner
// (deps.run): the place hosts list Studio processes and read sign-in logs on
// each machine. Tests never do. Its Rojo plugin API listens on
// ROJO_MANAGER_V3_DEV_PORT, never v2's 34871. Machines paired by code connect
// to the device port (DEVICES_V3_DEV_PORT, 5760, until the cut-over; never
// v2's 4760); the app there runs src/devices/client.js (bin/device.mjs in dev runs).
import fs from 'node:fs';
import path from 'node:path';
import { createGateway, loadMachines } from '../src/core/gateway.js';
import { createProcessRunner } from '../src/machines/hosts/run.js';
import { resolveDevicePort } from '../src/machines/deviceLink.js';

const args = process.argv.slice(2);
const opt = (/** @type {string} */ name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const machinesFile = opt('--machines');
const dataDir = opt('--data');
const portArg = opt('--port');
const devicePortArg = opt('--device-port');
if (!machinesFile || !dataDir) {
  console.error('Usage: node bin/dev.mjs --machines <machines.json> --data <data folder> [--port <n>] [--device-port <n>]');
  process.exit(2);
}
const data = path.resolve(dataDir);
// v3 writes rules.json and cache/<machine>.tools.json into its data folder;
// a v2 data folder is never used, so the live gateway's files stay untouched.
if (fs.existsSync(path.join(data, 'config.json'))) {
  console.error(`${data} holds a config.json, so it looks like a v2 data folder. Give v3 its own folder (e.g. %APPDATA%/agent-gateway-v3).`);
  process.exit(2);
}

const gateway = await createGateway({
  machines: loadMachines(path.resolve(machinesFile)),
  // Add a machine (dashboard) writes new machines back to this file.
  machinesFile: path.resolve(machinesFile),
  dataDir: data,
  ...(portArg ? { port: Number(portArg) } : {}),
  devicePort: devicePortArg ? Number(devicePortArg) : resolveDevicePort(),
  deps: { run: createProcessRunner() },
});
console.log(`Agent Gateway v3 listening on ${gateway.url} (mode: ${gateway.router.mode})`);
console.log(`Machines: ${[...gateway.backends.keys()].join(', ') || 'none'}. Activity: ${gateway.url.replace(/\/mcp$/, '/api/activity')}`);
console.log(`Device port: ${gateway.devices.listening.local ?? 'busy, retrying'}${gateway.devices.listening.lan ? ` and ${gateway.devices.listening.lan} (LAN)` : ''}`);

// Stopping a dev run is a restart, not an app quit: close() leaves any Rojo
// servers running for the next run to adopt. Only the app shell's real quit
// path calls gateway.features.rojo.shutdown({quit: true}) (ROJO_STOP_ON_QUIT).
const stop = async () => { await gateway.close(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
