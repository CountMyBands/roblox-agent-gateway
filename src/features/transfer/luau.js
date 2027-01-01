// @ts-check
// The Luau the gateway runs in a Studio (through Studio's own execute_luau) to
// move instances. The scripts live in luau/*.luau, as Studio code; a line
// "--@include <name>" pulls in a shared fragment. Placeholders __NAME__ are
// filled with already-quoted literals (luauString) or trusted numbers and
// booleans, never raw agent text.
// v2: server.js LUAU_HELPERS, LUAU_COLLECT, LUAU_UPLOAD, LUAU_DOWNLOAD,
// LUAU_CHECK, LUAU_BASE64, LUAU_INLINE_*; lib/luau.js.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'luau');
const INCLUDE = /^--@include ([\w-]+)[ \t]*$/gm;

/** @param {string} name @param {Record<string, string>} [swap] a fragment put in another's place @param {Set<string>} [seen] @returns {string} */
function load(name, swap = {}, seen = new Set()) {
  if (seen.has(name)) throw new Error(`luau/${name}.luau includes itself`);
  const text = fs.readFileSync(path.join(DIR, `${name}.luau`), 'utf8').replace(/\r\n/g, '\n');
  return text.replace(INCLUDE, (_m, inner) => load(swap[inner] ?? inner, swap, new Set([...seen, name])).replace(/\n$/, ''));
}

/** Every script, by name, with its fragments included. */
export const SCRIPTS = Object.freeze({
  check: load('check'),
  upload: load('upload'),
  uploadEach: load('upload', { collect: 'collect-each' }),
  download: load('download'),
  inlineCopyBegin: load('inline-copy-begin'),
  inlineCopyBeginEach: load('inline-copy-begin', { collect: 'collect-each' }),
  inlineCopyChunk: load('inline-copy-chunk'),
  inlinePasteChunk: load('inline-paste-chunk'),
  inlinePasteEnd: load('inline-paste-end'),
});

/**
 * A JS value as a Luau string literal. JSON string escapes (\n, \", \\, \t)
 * are valid Luau escapes.
 * @param {*} value
 */
export const luauString = (value) => JSON.stringify(String(value ?? ''));

/** @param {string[]} values */
export const luauStringList = (values) => `{${values.map(luauString).join(', ')}}`;

/**
 * Fills __NAME__ placeholders; unknown ones are left as they are.
 * @param {string} template @param {Record<string, string>} values
 */
export const fillLuau = (template, values) => template.replace(/__([A-Z_]+)__/g, (m, name) => (Object.hasOwn(values, name) ? values[name] : m));
