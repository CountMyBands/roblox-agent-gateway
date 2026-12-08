// @ts-check
// Beside a live gateway, or the product. Until the cut-over v3 ran beside v2:
// its own dev ports (NETWORK_V3_DEV_PORT 5747, TRANSFER_RELAY_V3_DEV_PORT
// 5750) and observe mode (GATEWAY_MODE). From the cut-over (GATEWAY_RELEASE)
// it is the product, on the release ports in full mode, unless a dev run asks
// to stay beside one (bin/dev.mjs --beside).
import { GATEWAY_RELEASE } from '../constants/app.js';
import { NETWORK_V3_DEV_PORT } from '../constants/network.js';
import { TRANSFER_RELAY_V3_DEV_PORT } from '../constants/transfer.js';

/** Whether a run is beside a live gateway when nothing says otherwise: until the cut-over (GATEWAY_RELEASE). */
export const besideByDefault = () => !GATEWAY_RELEASE;

/**
 * The dev port while beside a live gateway, else null, so the release port
 * (the rule or the *_PORT constant) applies.
 * @param {number} devPort a *_V3_DEV_PORT constant
 * @param {boolean} [beside] default besideByDefault()
 * @returns {number|null}
 */
export function besidePort(devPort, beside = besideByDefault()) {
  return beside ? devPort : null;
}

/**
 * What a dev run passes to createGateway to stay beside a live gateway
 * (bin/dev.mjs --beside): the dev gateway and relay ports, any free port for
 * the device port and the plugin API, observe mode, and no tailnet publishing,
 * so it never takes the product's ports, never changes this PC's Tailscale
 * settings and never launches, closes or plays.
 * @returns {{port: number, devicePort: number, mode: 'observe', features: {rojo: {managerPort: number}, transfer: {relayPort: number}}, devices: {skipTailnet: {constant: string, why: string}}}}
 */
export function besideOptions() {
  return {
    port: NETWORK_V3_DEV_PORT,
    devicePort: 0,
    mode: 'observe',
    features: { rojo: { managerPort: 0 }, transfer: { relayPort: TRANSFER_RELAY_V3_DEV_PORT } },
    devices: { skipTailnet: { constant: 'network.NETWORK_V3_DEV_PORT', why: 'a dev run beside a live gateway' } },
  };
}
