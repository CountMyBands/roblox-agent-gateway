// @ts-check
// The Electron entry of the v3 desktop app (package.json "main"). It only
// gathers the real pieces and hands them to the shell (shell.js): Electron
// itself, the real process runner and spawn, the gateway, the device side,
// the doorway, the release relay and updater and the OS keychain (Electron's
// safeStorage). This is the one file that passes
// real processes and real ports; the tests drive shell.js with fakes and
// never load this file.
//
//   electron app/main.js [--hidden] [--restart|--stop|--quit] [--hub] [--pair <hub address> --code <code>]
//   (--hub: a first start becomes the hub; without it, it shows the pairing window)
//
// v2: electron/main.cjs (the same app; v3's shell starts v3's gateway in this process).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';
import { createShell } from './shell.js';
import { createDoorwayControl } from './doorwayControl.js';
import { createWorkerProbe } from './doorwayProbe.js';
import { createReleases } from './releases.js';
import { createUpdater } from './updater.js';
import * as macSigning from './macSigning.js';
import * as macAccess from './macAccess.js';
import { createGateway, loadMachines, VERSION } from '../src/core/gateway.js';
import { createProcessRunner } from '../src/machines/hosts/run.js';
import { resolveDevicePort } from '../src/machines/deviceLink.js';
import { createPlaceHost } from '../src/machines/placeHost.js';
import { startDevice } from '../src/devices/index.js';
import { createSecretStore } from '../src/secrets/index.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { RuleStore } from '../src/rules/store.js';
import { renameMachinesAtStart } from '../src/machines/rename.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const run = createProcessRunner();
const { app } = electron;
// Packaged, the icons are in resources/assets (package.json build.extraResources); in a checkout, beside this file.
const resources = /** @type {*} */ (process).resourcesPath;
const assetsDir = app.isPackaged && resources && fs.existsSync(path.join(resources, 'assets')) ? path.join(resources, 'assets') : path.join(here, 'assets');

// No top-level await before prepare(): the data folder and the GPU switch must be set before Electron is ready.
const mac = process.platform === 'darwin' ? { signing: macSigning, access: macAccess } : null;

const shell = createShell({
  electron,
  assetsDir,
  version: app.isPackaged ? app.getVersion() : VERSION,
  // APP_UNCAUGHT_LOGGED: uncaught errors go to desktop.log, never to Electron's blocking error box.
  proc: process,
  deps: {
    createGateway, loadMachines, resolveDevicePort, createSecretStore, createRegistry, RuleStore,
    run, spawn, fetch,
    // Its health check runs in a worker thread, so a busy main thread never reads as a silent doorway (doorwayProbe.js).
    doorwayControl: (/** @type {*} */ o) => createDoorwayControl({ ...o, spawn, probe: createWorkerProbe() }),
    createReleases, createUpdater, startDevice, createPlaceHost, mac,
    // Renamed machines' new ids, moved through every data file before the gateway starts (src/machines/rename.js).
    renameMachines: renameMachinesAtStart,
  },
});

if (shell.prepare()) {
  app.whenReady().then(() => shell.start());
}
