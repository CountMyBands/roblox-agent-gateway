// @ts-check
// Every constants file, by area, so a Decision or the v2 import can name a
// constant as 'area.NAME' (e.g. 'health.HEALTH_LIST_TIMEOUT_MS') and have it
// checked. Code that only needs a value imports it from its area file.
import * as machines from './machines.js';
import * as launches from './launches.js';
import * as playtests from './playtests.js';
import * as testCopies from './testCopies.js';
import * as blender from './blender.js';
import * as signIn from './signIn.js';
import * as uploads from './uploads.js';
import * as screening from './screening.js';
import * as accounts from './accounts.js';
import * as transfer from './transfer.js';
import * as rojo from './rojo.js';
import * as capture from './capture.js';
import * as agentText from './agentText.js';
import * as tools from './tools.js';
import * as health from './health.js';
import * as network from './network.js';
import * as devices from './devices.js';
import * as data from './data.js';
import * as app from './app.js';

/**
 * Every area's constants, in the order of the rule catalog's groups.
 * @type {Readonly<Record<string, Readonly<Record<string, *>>>>}
 */
export const AREAS = Object.freeze({ machines, launches, playtests, testCopies, blender, signIn, uploads, screening, accounts, transfer, rojo, capture, agentText, tools, health, network, devices, data, app });

/** 'area.NAME', with NAME in UPPER_SNAKE. */
const REF = /^([a-z][a-zA-Z0-9]*)\.([A-Z][A-Z0-9_]*)$/;

/** Whether a string has the shape of a constant reference ('area.NAME'). @param {string} ref */
export const isConstantRef = (ref) => REF.test(String(ref));

/**
 * Looks up a constant by 'area.NAME'. Throws on an unknown one, so nothing can
 * name a constant that does not exist.
 * @param {string} ref
 * @returns {{ref: string, area: string, name: string, value: *, file: string, text?: string}}
 *   text: the NAME_TEXT constant (what agents are told when it acts), if there is one
 */
export function constant(ref) {
  const m = REF.exec(String(ref));
  const mod = m ? AREAS[m[1]] : undefined;
  if (!m || !mod || !Object.hasOwn(mod, m[2])) throw new Error(`unknown constant ${ref}: name it as 'area.NAME', declared in src/constants/<area>.js`);
  const [, area, name] = m;
  const text = mod[`${name}_TEXT`];
  return { ref, area, name, value: mod[name], file: `constants/${area}.js`, ...(typeof text === 'string' ? { text } : {}) };
}
