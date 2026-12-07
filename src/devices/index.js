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
// loopback (agentMcp.js, DEVICES_AGENT_MCP_PORT) and keeps the link up. A busy
// agent port is tried again every DEVICES_LISTEN_RETRY_MS; the link runs
// meanwhile. The shell passes the OS keychain as secrets (src/secrets/os.js
// with Electron's safeStorage), so the pairing and its token never touch a
// plain file.
import { createDeviceClient } from './client.js';
import { startAgentMcp, resolveAgentMcpPort } from './agentMcp.js';
import { errorText } from '../machines/backend.js';
import { DEVICES_LISTEN_RETRY_MS } from '../constants/devices.js';

/**
 * @param {Parameters<typeof createDeviceClient>[0] & {agentMcpPort?: number}} o
 *   the device client's options (client.js), and agentMcpPort: default resolveAgentMcpPort(); tests and the demo pass 0
 */
export async function startDevice(o) {
  const log = o.log ?? (() => {});
  const client = createDeviceClient(o);
  /** @type {Awaited<ReturnType<typeof startAgentMcp>>|null} */
  let agentMcp = null;
  /** @type {NodeJS.Timeout|null} */
  let retry = null;
  let stopped = false;

  async function listen() {
    retry = null;
    if (stopped) return;
    try {
      agentMcp = await startAgentMcp({ client, port: o.agentMcpPort ?? resolveAgentMcpPort(), log });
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
    async stop() {
      stopped = true;
      if (retry) clearTimeout(retry);
      await agentMcp?.close();
      await client.stop();
    },
  };
}

/** @typedef {Awaited<ReturnType<typeof startDevice>>} Device */
