// @ts-check
// The gateway's one Studio plugin (Rojo's client with the gateway's project
// list built in, vendored from the author's Rojo Multiplex fork: SOURCE.json) as
// the file each machine gets.
//
//   build   `npm run build:plugin` (scripts/build-plugin.mjs) runs `rojo
//           build plugin.project.json` into build/<ROJO_GATEWAY_PLUGIN_FILE_NAME>
//           (Roblox's XML model format) and records the sources' hash in
//           build/build.json. The built file is checked in: the gateway ships
//           it, so nobody needs the Rust toolchain or this build to install it.
//   install pluginModel() writes one machine's settings into the built file:
//           its GatewayConfig module (src/GatewayConfig.lua is the build's
//           placeholder) gets the port the plugin finds the plugin API on from
//           that machine, the machine's id and its own secret, and the
//           build's id (buildId), which the plugin reports so an older copy
//           is reinstalled (../pluginUpdates.js).
// Server side: ../pluginApi.js. Design: the Rojo plugin design notes.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { luauString } from '../luau.js';
import {
  ROJO_GATEWAY_PLUGIN_AUTO_ACCEPT_PLACE_PROJECT, ROJO_GATEWAY_PLUGIN_AUTOMATION_VERSION, ROJO_GATEWAY_PLUGIN_FILE_NAME, ROJO_GATEWAY_PLUGIN_FOLDER,
  ROJO_GATEWAY_PLUGIN_NAME, ROJO_GATEWAY_PLUGIN_REPORT_SECONDS, ROJO_GATEWAY_PLUGIN_VERSION, ROJO_PLUGIN_SECRET_HEADER,
  ROJO_PLUGIN_SECRET_QUERY,
} from '../../../constants/rojo.js';

/** This folder: the vendored plugin source and its project file. */
export const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url));
/** The project file `rojo build` reads. */
export const PLUGIN_PROJECT = path.join(PLUGIN_DIR, 'plugin.project.json');
/** The built plugin (checked in). */
export const PLUGIN_BUILD = path.join(PLUGIN_DIR, 'build', ROJO_GATEWAY_PLUGIN_FILE_NAME);
/** What the build recorded: {sourceSha256, modelSha256, rojo}. */
export const PLUGIN_BUILD_INFO = path.join(PLUGIN_DIR, 'build', 'build.json');
/** The module each install rewrites. */
export const CONFIG_MODULE = 'GatewayConfig';

/** What `rojo build` reads (plugin.project.json's paths), relative to PLUGIN_DIR. */
const SOURCES = ['plugin.project.json', 'Version.txt', 'src', 'Packages', 'fmt', 'http', 'log', 'rbx_dom_lua'];

/** Every source file the build reads, sorted, relative with forward slashes. @returns {string[]} */
export function sourceFiles() {
  /** @param {string} rel @returns {string[]} */
  const walk = (rel) => {
    const full = path.join(PLUGIN_DIR, rel);
    if (!fs.statSync(full).isDirectory()) return [rel];
    return fs.readdirSync(full).flatMap((name) => walk(`${rel}/${name}`));
  };
  return SOURCES.flatMap(walk).sort();
}

/** The sources' hash (SHA-2, over paths and contents, line endings ignored): a built file older than its sources is caught. */
export function sourceHash() {
  const hash = crypto.createHash('sha256');
  for (const rel of sourceFiles()) {
    hash.update(`${rel}\n`);
    hash.update(fs.readFileSync(path.join(PLUGIN_DIR, rel), 'utf8').replace(/\r\n/g, '\n'));
    hash.update('\n');
  }
  return hash.digest('hex');
}

/** A built model's hash (line endings ignored, as a checkout may change them). @param {string} text */
export const modelHash = (text) => crypto.createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');

const BUILD_ID_CHARS = 16; // not-a-rule: enough of the hash to tell two builds apart

/** The GatewayConfig values the gateway's constants set (the same on every machine), as Luau literals. */
const fixedConfig = () => ({
  SECRET_HEADER: luauString(ROJO_PLUGIN_SECRET_HEADER),
  SECRET_QUERY: luauString(ROJO_PLUGIN_SECRET_QUERY),
  VERSION: String(ROJO_GATEWAY_PLUGIN_VERSION),
  FOLDER: luauString(ROJO_GATEWAY_PLUGIN_FOLDER),
  NAME: luauString(ROJO_GATEWAY_PLUGIN_NAME),
  REPORT_SECONDS: String(ROJO_GATEWAY_PLUGIN_REPORT_SECONDS),
  AUTOMATION_VERSION: String(ROJO_GATEWAY_PLUGIN_AUTOMATION_VERSION),
  AUTO_ACCEPT_PLACE_PROJECT: ROJO_GATEWAY_PLUGIN_AUTO_ACCEPT_PLACE_PROJECT ? 'true' : 'false',
});

/**
 * A built plugin's id: its model hash with the GatewayConfig values the
 * constants set, shortened. Each machine's copy carries the id of the build it
 * was made from (GatewayConfig BUILD) and reports it, so the gateway can tell a
 * copy from an older build (../pluginUpdates.js). The constants count too: a
 * change to one alone (ROJO_GATEWAY_PLUGIN_AUTOMATION_VERSION) reaches every
 * machine like a new build.
 * @param {string} text the built model's text (before any machine's settings are written in)
 */
export const buildId = (text) => modelHash(`${text}\n${JSON.stringify(fixedConfig())}`).slice(0, BUILD_ID_CHARS);

/**
 * The GatewayConfig module for one machine: every value the plugin reads
 * from it, as Luau literals. Same keys as src/GatewayConfig.lua.
 * @param {{port: number, machine: string, secret: string, build?: string}} o  build: the build's id (buildId), '' for none
 */
export function configSource({ port, machine, secret, build = '' }, { swap = false } = {}) {
  const p = Number(port);
  if (!Number.isSafeInteger(p) || p <= 0) throw new Error(`not a port: ${port}`);
  // An install always writes a secret; only the code a running plugin swaps in has none (it keeps its own).
  if (typeof secret !== 'string' || !(swap ? /^$/ : /^[0-9a-f]+$/).test(secret)) throw new Error(swap ? 'swapped-in code carries no secret' : 'the plugin secret must be hex text');
  if (typeof build !== 'string' || !/^[0-9a-f]*$/.test(build)) throw new Error('the build id must be hex text');
  const { SECRET_HEADER, SECRET_QUERY, VERSION, ...rest } = fixedConfig();
  // Same order as src/GatewayConfig.lua.
  const values = {
    PORT: String(p),
    MACHINE: luauString(machine),
    SECRET: luauString(secret),
    SECRET_HEADER,
    SECRET_QUERY,
    VERSION,
    BUILD: luauString(build),
    ...rest,
  };
  const lines = Object.entries(values).map(([k, v]) => `\t${k} = ${v},`);
  return `-- Written by the gateway (features/rojo/plugin/model.js) for this machine. Do not edit.\nreturn {\n${lines.join('\n')}\n}\n`;
}

/** Source code as CDATA (a "]]>" inside is split across two sections). @param {string} code */
const cdata = (code) => `<![CDATA[${code.replace(/\]\]>/g, ']]]]><![CDATA[>')}]]>`;

/**
 * Where the GatewayConfig module's Source sits in a built model: the one
 * ModuleScript of that name, its <Properties> block, and the Source element in it.
 * @param {string} xml @returns {{start: number, end: number}}
 */
export function configSpan(xml) {
  const name = `<string name="Name">${CONFIG_MODULE}</string>`;
  const at = xml.indexOf(name);
  if (at < 0 || xml.indexOf(name, at + name.length) >= 0) throw new Error(`the built plugin must hold exactly one ${CONFIG_MODULE} module`);
  const open = xml.lastIndexOf('<Properties>', at);
  const close = xml.indexOf('</Properties>', at);
  const props = xml.slice(open, close);
  const source = /<(string|ProtectedString) name="Source">[\s\S]*?<\/\1>/.exec(props);
  if (open < 0 || close < 0 || !source) throw new Error(`the built plugin's ${CONFIG_MODULE} has no Source`);
  return { start: open + source.index, end: open + source.index + source[0].length };
}

/** The built plugin's text, read once per file. @type {Map<string, string>} */
const builds = new Map();
/** @param {string} file */
export function readBuild(file = PLUGIN_BUILD) {
  if (!builds.has(file)) builds.set(file, fs.readFileSync(file, 'utf8'));
  return /** @type {string} */ (builds.get(file));
}

/**
 * The plugin file for one machine: the built model with that machine's
 * GatewayConfig written in, with the build's id (buildId of the built model).
 * @param {{port: number, machine: string, secret: string}} o @param {string} [built] the built model's text (default the checked-in build)
 */
export function pluginModel({ port, machine, secret }, built = readBuild()) {
  const { start, end } = configSpan(built);
  return `${built.slice(0, start)}<string name="Source">${cdata(configSource({ port, machine, secret, build: buildId(built) }))}</string>${built.slice(end)}`;
}

/**
 * The code a running plugin swaps in without a Studio restart (POST /api/plugin/code; ROJO_GATEWAY_PLUGIN_SWAP): the
 * same model, its GatewayConfig with this machine's port and id, the build's id, and no secret. The plugin keeps the
 * secret, port and machine of the copy it was installed with (plugin/src/Loader.lua), so the secret never travels.
 * @param {{port: number, machine: string}} o @param {string} [built]
 */
export function swapModel({ port, machine }, built = readBuild()) {
  const { start, end } = configSpan(built);
  return `${built.slice(0, start)}<string name="Source">${cdata(configSource({ port, machine, secret: '', build: buildId(built) }, { swap: true }))}</string>${built.slice(end)}`;
}
