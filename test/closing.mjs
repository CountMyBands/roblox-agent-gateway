// Whatever a test opened is closed after it, also when the test, or a helper before the test's own `finally`, failed.
// A gateway, app or server left open keeps its test file's process from ever ending, so on a busy PC one slow wait hung
// the whole check (2027-01-01: three files in one run) instead of failing one test.
//
// Import createGateway, createDeviceClient and startDevice from here in place of src, and wrap anything else that
// listens in closing(). Only for what one test opens: a gateway made in before() for the whole file is not for here.
// The hook lives in this file, not in helpers.mjs, because bin/demo.mjs uses the helpers outside a test run.
import { afterEach } from 'node:test';
import { createGateway as openGateway } from '../src/core/gateway.js';
import { createDeviceClient as openDeviceClient } from '../src/devices/client.js';
import { startDevice as openDevice } from '../src/devices/index.js';
import { patientFetch } from './helpers.mjs';

/** How to close each thing that is open now, oldest first. @type {Set<() => *>} */
const open = new Set();

/**
 * Remembers a thing until it has closed; the test closes it as before.
 * @template T @param {T} thing @param {string} [method] what closes it @returns {T}
 */
export function closing(thing, method = 'close') {
  const target = /** @type {*} */ (thing);
  const close = target[method].bind(target);
  const entry = () => close();
  open.add(entry);
  target[method] = async (/** @type {*[]} */ ...args) => {
    const closed = await close(...args);
    open.delete(entry);
    return closed;
  };
  return thing;
}

// The newest first: an app before the hub it is connected to.
afterEach(async () => {
  const left = [...open].reverse();
  open.clear();
  for (const close of left) { try { await close(); } catch { /* the test's own failure is the one to read */ } }
});

/** @type {typeof openGateway} */
export const createGateway = async (...args) => closing(await openGateway(...args));

/** Pairing gets patientFetch's time, whatever the link's own timing is. @type {typeof openDeviceClient} */
export const createDeviceClient = (o) => closing(openDeviceClient({ fetch: patientFetch, ...o }), 'stop');

/** @type {typeof openDevice} */
export const startDevice = async (o) => closing(await openDevice({ fetch: patientFetch, ...o }), 'stop');
