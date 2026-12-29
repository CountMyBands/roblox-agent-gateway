// @ts-check
// Every rule group, in the order the Rules page lists them.
import { Registry } from '../registry.js';
import machines from './machines.js';
import launches from './launches.js';
import playtests from './playtests.js';
import testCopies from './testCopies.js';
import blender from './blender.js';
import signIn from './signIn.js';
import uploads from './uploads.js';
import screening from './screening.js';
import accounts from './accounts.js';
import transfer from './transfer.js';
import rojo from './rojo.js';
import capture from './capture.js';
import agentText from './agentText.js';
import tools from './tools.js';
import health from './health.js';
import network from './network.js';
import devices from './devices.js';
import data from './data.js';
import app from './app.js';

export const GROUPS = { machines, launches, playtests, testCopies, blender, signIn, uploads, screening, accounts, transfer, rojo, capture, agentText, tools, health, network, devices, data, app };

/** A registry holding every declared rule. */
export function createRegistry() {
  return new Registry(Object.values(GROUPS).flat());
}
