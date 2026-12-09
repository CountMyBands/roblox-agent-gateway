#!/usr/bin/env node
// The device side of the device link, for development runs: what the gateway
// app runs on a machine paired by code (src/devices/index.js startDevice(): the
// device client and this machine's agent endpoint). It pairs with the hub's
// code when one is given, then keeps this machine connected so the hub reaches
// its Studio through it, and agents here reach the hub through it, until Ctrl+C.
//
//   node bin/device.mjs --hub <http://hub:port> [--code <123456>] [--data <folder>] [--studio-mcp <command>] [--agent-port <n>]
//
// --hub   the hub's device port (bin/dev.mjs prints it)
// --code  the code from the hub's Add a machine > Code window (pairs first)
// --studio-mcp  this machine's StudioMCP; default: the one Studio installs
//         (MACHINES_SSH_REMOTE_MAC on a Mac, %LOCALAPPDATA%\Roblox\mcp.bat on Windows)
// --agent-port  where agents on this machine connect (http://127.0.0.1:<n>/mcp);
//         default: the hub's gateway port (network.port), as the hub says
//
// The pairing (with its token) is kept only in the secret store
// (SECRETS_STORE). Outside the desktop app the OS keychain cannot be used, so
// it then lasts for this run only and says so; nothing is written in plain text.
// This is a real entry point: its place host starts processes on this machine
// through the real process runner, as bin/dev.mjs does on the hub.
import os from 'node:os';
import path from 'node:path';
import { startDevice } from '../src/devices/index.js';
import { createPlaceHost } from '../src/machines/placeHost.js';
import { createProcessRunner } from '../src/machines/hosts/run.js';
import { createSecretStore, MemorySecretStore } from '../src/secrets/index.js';
import { SECRETS_STORE } from '../src/constants/accounts.js';
import { DEVICES_CLIENT_PAIRING_SECRET_NAME } from '../src/constants/devices.js';
import { MACHINES_SSH_REMOTE_MAC, MACHINES_SSH_WINDOWS_STUDIO_FILE } from '../src/constants/machines.js';
import { VERSION } from '../src/core/gateway.js';

const args = process.argv.slice(2);
const opt = (/** @type {string} */ name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const hubUrl = opt('--hub');
const code = opt('--code');
const agentPort = opt('--agent-port');
const dataDir = path.resolve(opt('--data') ?? path.join(os.homedir(), '.agent-gateway-v3-device'));
const hostOs = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'mac' : null;
const studioMcpPath = opt('--studio-mcp')
  ?? (hostOs === 'mac' ? MACHINES_SSH_REMOTE_MAC : hostOs === 'windows' ? path.join(process.env.LOCALAPPDATA ?? '', MACHINES_SSH_WINDOWS_STUDIO_FILE.replace(/^Roblox\\/, 'Roblox/')) : null);
if (!studioMcpPath) {
  console.error('This machine is not a Mac or a Windows PC; give --studio-mcp <command>.');
  process.exit(2);
}

/** The secret store, or one for this run when the OS keychain is not available here. */
async function secretStore() {
  const store = createSecretStore({ kind: SECRETS_STORE, dataDir });
  try { await store.get(DEVICES_CLIENT_PAIRING_SECRET_NAME); return store; } catch {
    console.error('No OS keychain outside the desktop app: the pairing lasts for this run only.');
    return new MemorySecretStore();
  }
}

const secrets = await secretStore();
const studioMcp = /** @type {const} */ ({ kind: 'local', command: studioMcpPath, args: [], env: {} });
const run = createProcessRunner();
const placeHost = hostOs ? createPlaceHost({ machine: { id: os.hostname(), transport: studioMcp }, os: hostOs, remote: false, run }) : null;
if (code && !hubUrl) { console.error('Give the hub with --hub <http://hub:port>.'); process.exit(2); }
const device = await startDevice({
  secrets, studioMcp, placeHost, version: VERSION,
  // Rojo projects the hub hosts here (src/devices/rojoHost.js), their logs in <data>/logs/rojo.
  dataDir, run,
  ...(agentPort ? { agentMcpPort: Number(agentPort) } : {}),
  log: (line) => console.log(line),
  onState: (s) => console.log(`link: ${s.state}${s.route ? ` via ${s.route}` : ''}${s.reason ? ` (${s.reason})` : ''}`),
});
const { client } = device;

if (code) {
  const paired = await client.pair({ hubUrl: /** @type {string} */ (hubUrl), code }).catch(async (e) => { console.error(`Pairing failed: ${e.message}`); await device.stop(); process.exit(1); });
  console.log(`Paired as '${paired.machine}'.`);
} else if (!(await client.paired())) {
  console.error('Not paired yet: run again with --hub <http://hub:port> --code <the code on the hub>.');
  await device.stop();
  process.exit(2);
}

const stop = async () => { await device.stop(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
