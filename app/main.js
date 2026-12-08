// @ts-check
// The Electron entry of the v3 desktop app (package.json "main"). It only
// gathers the real pieces and hands them to the shell (shell.js): Electron
// itself, the real process runner and spawn, the gateway, the device side,
// the doorway, the release relay and updater, the OS keychain (Electron's
// safeStorage) and the first-run v2 import. This is the one file that passes
// real processes and real ports; the tests drive shell.js with fakes and
// never load this file.
//
//   electron app/main.js [--hidden] [--restart|--stop|--quit] [--hub] [--pair <hub address> --code <code>]
//   (--hub: a first start becomes the hub; without it, and with no v2 hub config to import, it shows the pairing window)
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
import { adoptV2Pairing } from '../src/devices/v2Pairing.js';
import { createSecretStore } from '../src/secrets/index.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { RuleStore } from '../src/rules/store.js';
import { migrateFromV2OnFirstRun, defaultV2Folder } from '../src/import/firstRun.js';
import { renameMachinesAtStart } from '../src/machines/rename.js';
import { safeStorageUnsealer, seedV2SafeStorageKey } from '../src/import/unseal.js';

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
    // v2's doorway outlives v2's app and holds the same public ports at the cut-over; its token is in v2's folder.
    // Its health check runs in a worker thread, so a busy main thread never reads as a silent doorway (doorwayProbe.js).
    doorwayControl: (/** @type {*} */ o) => createDoorwayControl({ ...o, spawn, probe: createWorkerProbe(), otherStateFiles: [path.join(defaultV2Folder(), 'doorway', 'doorway.json')] }),
    createReleases, createUpdater, startDevice, createPlaceHost, mac,
    // A machine paired with v2: its pairing (v2's device.json) is kept on the first start (src/devices/v2Pairing.js).
    adoptV2Pairing,
    // A first start is the hub only when v2's hub config is here to import, or with --hub; else it shows the pairing window.
    v2Dir: defaultV2Folder(),
    // Before ready, on a fresh data folder: v2's safeStorage key into v3's Local State (src/import/unseal.js),
    // so this app's own safeStorage opens v2's sealed Open Cloud keys, in this process.
    seedV2Key: ({ dataDir }) => seedV2SafeStorageKey({ dataDir, v2Dir: defaultV2Folder() }),
    // The first-run v2 import (src/import/firstRun.js): carries v2's config over on a fresh data folder, and v2's
    // sealed Open Cloud keys, opened with this app's safeStorage.
    // Renamed machines' new ids, moved through every data file before the gateway starts (src/machines/rename.js).
    renameMachines: renameMachinesAtStart,
    firstRunImport: ({ dataDir, secrets }) => migrateFromV2OnFirstRun({ dataDir, secrets, v2Dir: defaultV2Folder(), unseal: safeStorageUnsealer(electron.safeStorage) }),
  },
});

if (shell.prepare()) {
  app.whenReady().then(() => shell.start());
}
