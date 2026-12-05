// @ts-check
// Beside a live gateway, or the product. Until the cut-over v3 runs beside v2:
// its own dev ports (the *_V3_DEV_PORT constants: 5747, 5750, 5760, 5761,
// 5871) and observe mode (GATEWAY_MODE). From the cut-over (GATEWAY_RELEASE)
// it is the product, on the release ports (4747, 4750, 4760, 34871) in full
// mode, unless a dev run asks to stay beside one (bin/dev.mjs --beside).
// The dev ports stay named constants either way; this picks between them.
import { GATEWAY_RELEASE } from '../constants/app.js';
import { NETWORK_V3_DEV_PORT } from '../constants/network.js';
import { DEVICES_V3_DEV_PORT } from '../constants/devices.js';
import { ROJO_MANAGER_V3_DEV_PORT } from '../constants/rojo.js';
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
 * What a dev run passes to createGateway to stay beside a live gateway after
 * the cut-over (bin/dev.mjs --beside): every *_V3_DEV_PORT and observe mode,
 * so it never takes the product's ports and never launches, closes or plays.
 * Before the cut-over these are the defaults anyway.
 * @returns {{port: number, devicePort: number, mode: 'observe', features: {rojo: {managerPort: number}, transfer: {relayPort: number}}}}
 */
export function besideOptions() {
  return {
    port: NETWORK_V3_DEV_PORT,
    devicePort: DEVICES_V3_DEV_PORT,
    mode: 'observe',
    features: { rojo: { managerPort: ROJO_MANAGER_V3_DEV_PORT }, transfer: { relayPort: TRANSFER_RELAY_V3_DEV_PORT } },
  };
}
