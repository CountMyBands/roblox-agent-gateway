#!/usr/bin/env node
// Starts Agent Gateway v3 against a machines file and a data folder, for
// manual development runs. Until the cut-over it runs beside the live
// gateway: the dev ports (NETWORK_V3_DEV_PORT 5747 and the other *_V3_DEV_PORT
// constants) in observe mode (GATEWAY_MODE), so it lists Studios and reads but
// never launches, closes, plays, edits or uploads. From the cut-over
// (GATEWAY_RELEASE) it runs as the product (4747, full mode) unless given
// --beside, which keeps the dev ports and observe mode (src/core/beside.js
// besideOptions): use it for any dev run next to a live gateway.
//
//   node bin/dev.mjs --machines <machines.json> --data <data folder> [--beside] [--port <n>] [--device-port <n>]
//
// machines.json is a list of {id, label?, enabled?, transport: {kind, command, args?, env?}}
// (the shape `node scripts/import-v2.mjs --json` prints under "machines"); the
// dashboard's Add a machine appends to it.
//
// This is a real entry point, so it gives the gateway the real process runner
// (deps.run): the place hosts list Studio processes and read sign-in logs on
// each machine. Tests never do. Its Rojo plugin API listens on
// ROJO_MANAGER_V3_DEV_PORT beside a live gateway, never its 34871. Machines paired by code connect
// to the device port (DEVICES_V3_DEV_PORT, 5760, beside a live gateway; never
// its 4760); the app there runs src/devices/client.js (bin/device.mjs in dev runs).
import fs from 'node:fs';
import path from 'node:path';
import { createGateway, loadMachines } from '../src/core/gateway.js';
import { createProcessRunner } from '../src/machines/hosts/run.js';
import { resolveDevicePort } from '../src/machines/deviceLink.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { RuleStore } from '../src/rules/store.js';
import { DATA_FOLDER_NAME } from '../src/constants/data.js';
import { besideOptions } from '../src/core/beside.js';
import { renameMachinesAtStart } from '../src/machines/rename.js';

const args = process.argv.slice(2);
const opt = (/** @type {string} */ name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const machinesFile = opt('--machines');
const dataDir = opt('--data');
const portArg = opt('--port');
const devicePortArg = opt('--device-port');
const beside = args.includes('--beside') ? besideOptions() : null;
if (!machinesFile || !dataDir) {
  console.error('Usage: node bin/dev.mjs --machines <machines.json> --data <data folder> [--beside] [--port <n>] [--device-port <n>]');
  process.exit(2);
}
const data = path.resolve(dataDir);
// v3 writes rules.json and cache/<machine>.tools.json into its data folder;
// a v2 data folder is never used, so the live gateway's files stay untouched.
if (fs.existsSync(path.join(data, 'config.json'))) {
  console.error(`${data} holds a config.json, so it looks like a v2 data folder. Give v3 its own folder (e.g. %APPDATA%/${DATA_FOLDER_NAME}).`);
  process.exit(2);
}

// Renamed machines get their new ids before the gateway starts, as in the app (MACHINES_RENAME_AT_START). The secret
// store is the app's (OS keychain), so device and plugin secrets keep their old names here; the gateway still reads them.
await renameMachinesAtStart({ dataDir: data, machinesFile: path.resolve(machinesFile), log: (line) => console.log(line) });

// The person's values, so devices.port is theirs before anything listens (as in the app).
const registry = createRegistry();
new RuleStore(data, registry);

const gateway = await createGateway({
  machines: loadMachines(path.resolve(machinesFile)),
  // Add a machine (dashboard) writes new machines back to this file.
  machinesFile: path.resolve(machinesFile),
  dataDir: data,
  registry,
  ...(portArg ? { port: Number(portArg) } : beside ? { port: beside.port } : {}),
  devicePort: devicePortArg ? Number(devicePortArg) : beside ? beside.devicePort : resolveDevicePort(registry),
  ...(beside ? { mode: beside.mode } : {}),
  deps: { run: createProcessRunner(), ...(beside ? { features: beside.features } : {}) },
});
console.log(`Agent Gateway v3 listening on ${gateway.url} (mode: ${gateway.router.mode}${beside ? ', beside a live gateway' : ''})`);
console.log(`Machines: ${[...gateway.backends.keys()].join(', ') || 'none'}. Activity: ${gateway.url.replace(/\/mcp$/, '/api/activity')}`);
console.log(`Device port: ${gateway.devices.listening.local ?? 'busy, retrying'}${gateway.devices.listening.lan ? ` and ${gateway.devices.listening.lan} (LAN)` : ''}`);

// Stopping a dev run is a restart, not an app quit: close() leaves any Rojo
// servers running for the next run to adopt. Only the app shell's real quit
// path calls gateway.features.rojo.shutdown({quit: true}) (ROJO_STOP_ON_QUIT).
const stop = async () => { await gateway.close(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
