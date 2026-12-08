// @ts-check
// A machine's id from its name (MACHINES_ID_FROM_NAME): lower snake_case, the
// name's bracketed parts left out. "MIA" → mia, "MacBook" → mac_book,
// "DE" → de, "MacBook Pro" → alexs_mac_book_pro.
// The same function names new machines (Add a machine), renamed ones
// (src/machines/rename.js) and an id typed by hand (machines.id), and the
// dashboard shows its answer beside the name field (dashboard/views/settings.js
// keeps a copy: a test checks they agree).
// Old ids a machine had are kept on its line in the machines file
// (formerIds), each with the time it stops working for agents
// (MACHINES_FORMER_ID_DAYS); formerId() finds the machine one belongs to.
import { MACHINES_ADD_NAME_MAX_CHARS } from '../constants/machines.js';

/**
 * The words of a name: accents dropped, apostrophes joined, bracketed parts left out (unless nothing else is left),
 * every other character that isn't a letter or digit a split, and a word split again at its capitals: a run of
 * capitals is one word ("MIA", "USB" in "USBDrive"), digits stay with the word before them ("PC2").
 * @param {*} text @returns {string[]}
 */
function wordsOf(text) {
  const plain = String(text ?? '').normalize('NFKD').replace(/\p{M}/gu, '').replace(/['’`]/g, '');
  const split = (/** @type {string} */ s) => s.split(/[^A-Za-z0-9]+/).filter(Boolean); // not-a-rule: a character class
  const outside = split(plain.replace(/\([^)]*\)|\[[^\]]*\]|\{[^}]*\}/g, ' '));
  const words = outside.length ? outside : split(plain);
  return words.flatMap((w) => w.match(/[A-Z]+(?=[A-Z][a-z])|[A-Z]?[a-z]+\d*|[A-Z]+\d*|\d+[a-z]*/g) ?? []);
}

/**
 * A machine id made from a name, in lower snake_case (MACHINES_ID_FROM_NAME), at most MACHINES_ADD_NAME_MAX_CHARS long.
 * '' when the name has no letter or digit.
 * @param {*} name @returns {string}
 */
export function idFromName(name) {
  return wordsOf(name).join('_').toLowerCase().slice(0, MACHINES_ADD_NAME_MAX_CHARS).replace(/_+$/, '');
}

/**
 * @typedef {{id: string, until: string}} FormerId  an id the machine had; agents' calls naming it reach the machine until `until` (ISO time)
 */

/**
 * A machine line's former ids, cleaned: [{id, until}] with a string id and a readable time.
 * @param {*} machine @returns {FormerId[]}
 */
export function formerIdsOf(machine) {
  const list = Array.isArray(machine?.formerIds) ? machine.formerIds : [];
  return list.filter((f) => f && typeof f.id === 'string' && f.id && typeof f.until === 'string' && Number.isFinite(Date.parse(f.until)))
    .map((f) => ({ id: f.id, until: f.until }));
}

/**
 * Who an old id belongs to: the machine whose formerIds hold it, and whether it still works for agents (live). A current
 * id is never a former one (the machine that has it now wins).
 * @param {Iterable<{id: string, machine?: *}>} backends  router.backends' values (each has .machine, its machines-file line)
 * @param {string} name @param {number} now
 * @returns {{id: string, live: boolean, until: string}|null}
 */
export function formerId(backends, name, now) {
  const list = [...backends];
  if (!name || list.some((b) => b.id === name)) return null;
  for (const b of list) {
    const f = formerIdsOf(b.machine).find((x) => x.id === name);
    if (f) return { id: b.id, live: Date.parse(f.until) > now, until: f.until };
  }
  return null;
}
