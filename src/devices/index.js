// @ts-check
// Everything the gateway app runs on a machine paired by code, in one call:
// what the desktop app shell calls in device mode (bin/device.mjs in dev runs,
// bin/demo.mjs for the demo's "Studio-iMac").
//
//   const device = await startDevice({ secrets, studioMcp, placeHost, version });
//   await device.client.pair({ hubUrl, code });   // once, from the app's pairing window (app/pairing.html)
//   device.agentMcp?.url                          // what its Connect window shows
//   await device.stop();                          // the app quits
//
// It creates the device client (client.js: the link the hub reaches this
// machine's Studio through), starts this machine's agent endpoint on
// loopback (agentMcp.js, on the hub's gateway port: network.port as the hub's
// welcome last said, kept with the pairing) and keeps the link up. When a
// welcome names another gateway port the endpoint moves to it. A busy agent
// port is tried again every DEVICES_LISTEN_RETRY_MS; the link runs
// meanwhile. The shell passes the OS keychain as secrets (src/secrets/os.js
// with Electron's safeStorage), so the pairing and its token never touch a
// plain file.
import { createDeviceClient } from './client.js';
import { startAgentMcp, resolveAgentMcpPort } from './agentMcp.js';
import { createRojoHost } from './rojoHost.js';
import { createReleaseHost } from './releaseHost.js';
import { createBlenderHost } from './blenderHost.js';
import { createCodeHost } from './codeHost.js';
import { createFilesHost } from './filesHost.js';
import { createShareHost } from './shareHost.js';
import { errorText } from '../machines/backend.js';
import { createEndLeftovers } from '../machines/leftoverStudioMcp.js';
import { createLinkSnapshot } from '../machines/linkSnapshot.js';
import { createRepairHost } from '../machines/repairHost.js';
import { DEVICES_LISTEN_RETRY_MS } from '../constants/devices.js';

/**
 * @param {Parameters<typeof createDeviceClient>[0] & {agentMcpPort?: number, dataDir?: string, run?: import('../machines/hosts/common.js').Run, restartApp?: (by: string) => void}} o
 *   the device client's options (client.js), and agentMcpPort: a fixed port (tests and the demo pass 0); default
 *   resolveAgentMcpPort() with the hub's gateway port, following the hub when it says another. dataDir: the app's
 *   data folder: with it this machine hosts Rojo projects for the hub (rojoHost.js; its server logs in
 *   <dataDir>/logs/rojo), cloning with run (the app's process runner), and builds releases for the hub's npm run release
 *   (releaseHost.js; their output in <dataDir>/logs/release), runs its agents' Blender jobs (blenderHost.js) and opens
 *   the files its own agents name (filesHost.js), hands files to agents on other PCs (shareHost.js), and freezes the code of projects here for test runs (codeHost.js).
 *   restartApp: restarts this app, for an agent that may fix this machine (machines/repairHost.js).
 *   With run, the Studio MCP servers left over here are ended before its Studio link opens (machines/leftoverStudioMcp.js)
 */
export async function startDevice(o) {
  const log = o.log ?? (() => {});
  const rojoHost = o.rojoHost ?? (o.dataDir ? createRojoHost({ dataDir: o.dataDir, run: o.run ?? null, log: (line) => log(`Rojo: ${line}`) }) : null);
  const releaseHost = o.releaseHost ?? (o.dataDir ? createReleaseHost({ dataDir: o.dataDir, log: (line) => log(`Release: ${line}`) }) : null);
  const blenderHost = o.blenderHost ?? (o.dataDir ? createBlenderHost({ dataDir: o.dataDir, log: (line, o) => { log(`Blender: ${line}`); if (o?.serious) client.reportError(line, o.serious); } }) : null);
  const filesHost = o.filesHost ?? (o.dataDir ? createFilesHost({ dataDir: o.dataDir }) : null);
  const shareHost = o.shareHost ?? (o.dataDir ? createShareHost({ dataDir: o.dataDir }) : null);
  const codeHost = o.codeHost ?? (o.dataDir && filesHost ? createCodeHost({ dataDir: o.dataDir, files: filesHost, share: shareHost, log: (line) => log(`Code: ${line}`) }) : null);
  const repairHost = o.repairHost ?? (o.dataDir && o.run ? createRepairHost({ dataDir: o.dataDir, run: o.run, restartApp: o.restartApp ?? null, log: (line) => log(`Fix: ${line}`) }) : null);
  /** The hub's gateway port as it last said (null: not yet). @type {number|null} */
  let hubPort = null;
  /** Moves of the endpoint, one at a time. */
  let moving = Promise.resolve();
  const client = createDeviceClient({
    ...o,
    rojoHost,
    releaseHost,
    blenderHost,
    filesHost,
    shareHost,
    codeHost,
    repairHost,
    endLeftovers: o.endLeftovers ?? (o.run ? createEndLeftovers({ run: o.run }) : null),
    linkSnapshot: o.linkSnapshot ?? (o.run ? createLinkSnapshot({ run: o.run }) : null),
    onAgentPort: (port) => {
      o.onAgentPort?.(port);
      hubPort = port;
      if (o.agentMcpPort !== undefined) return;
      moving = moving.then(follow).catch((e) => log(`the agent endpoint could not move: ${errorText(e)}`));
    },
  });
  hubPort = await client.savedAgentPort();
  /** @type {Awaited<ReturnType<typeof startAgentMcp>>|null} */
  let agentMcp = null;
  /** @type {NodeJS.Timeout|null} */
  let retry = null;
  let stopped = false;
  const wanted = () => o.agentMcpPort ?? resolveAgentMcpPort(hubPort);

  /** The hub said another gateway port: the endpoint closes and opens there (a pending retry simply uses it). */
  async function follow() {
    if (stopped || !agentMcp || agentMcp.port === wanted()) return;
    const from = agentMcp.port;
    await agentMcp.close();
    agentMcp = null;
    client.setAgentMcpUrl(null);
    log(`the hub's gateway port is ${wanted()}: moving the agents' endpoint from ${from}`);
    await listen();
  }

  async function listen() {
    retry = null;
    if (stopped) return;
    try {
      agentMcp = await startAgentMcp({ client, port: wanted(), log });
      log(`agents on this machine connect to ${agentMcp.url}`);
      // The hub learns the address from the next hello.
      if (client.state.state === 'connected') client.reconnect();
    } catch (e) {
      log(`the agent endpoint could not open (${/** @type {*} */ (e)?.code ?? errorText(e)}); trying again`);
      retry = setTimeout(() => { void listen(); }, DEVICES_LISTEN_RETRY_MS);
      retry.unref?.();
    }
  }

  await listen();
  client.start();
  return {
    client,
    /** This machine's agent endpoint ({url, port}), or null while its port is busy. */
    get agentMcp() { return agentMcp ? { url: agentMcp.url, port: agentMcp.port } : null; },
    /** @param {string} [why] what stops it, told to the hub (client.stop) */
    async stop(why) {
      stopped = true;
      if (retry) clearTimeout(retry);
      await moving;
      await agentMcp?.close();
      await releaseHost?.close();
      await blenderHost?.close();
      await repairHost?.close();
      await client.stop(why);
      codeHost?.close();
      filesHost?.close();
      shareHost?.close();
    },
  };
}

/** @typedef {Awaited<ReturnType<typeof startDevice>>} Device */
