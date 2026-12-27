// npm run update's --set changes (scripts/update.mjs): read from the command
// line, tried out before anything is packed or stopped, and written while no
// app holds the rules in memory. A change the rules store refuses (an unknown
// rule, a bad value, a scope the rule does not take, a locked rule) ends the
// update up front; one that fails later never keeps the app from starting.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRegistry } from "../src/rules/catalog/index.js";
import { RuleStore } from "../src/rules/store.js";

/**
 * One --set argument: <rule>=<json value>[@machine] (a value that is not JSON is taken as text).
 * @param {string|undefined} spec @returns {{rule: string, value: *, scope?: 'machine', target?: string}}
 */
export function parseSet(spec) {
  const m = /^([\w.]+)=(.+?)(?:@([\w-]+))?$/.exec(spec || "");
  if (!m) throw new Error(`--set wants <rule>=<json value>[@machine], got ${spec}`);
  let value;
  try { value = JSON.parse(m[2]); } catch { value = m[2]; }
  return { rule: m[1], value, ...(m[3] ? { scope: "machine", target: m[3] } : {}) };
}

/**
 * Tries the changes on a copy of the saved settings, through the app's own rules store, so what passes here is
 * what applySets writes. Throws on the first one the store refuses; the real files are only read.
 * @param {string} dataDir @param {ReturnType<typeof parseSet>[]} sets
 */
export function checkSets(dataDir, sets) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rag-update-set-"));
  try {
    const saved = path.join(dataDir, "rules.json");
    if (fs.existsSync(saved)) fs.copyFileSync(saved, path.join(dir, "rules.json"));
    const store = new RuleStore(dir, createRegistry(), { log: () => {} });
    for (const set of sets) {
      try { store.set({ ...set, by: "npm run update" }); } catch (error) { throw new Error(`--set ${set.rule}: ${error.message}`); }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Writes the changes. One that fails is told and left out; the rest go on. Never throws, so the update goes on to
 * start the app.
 * @param {string} dataDir @param {ReturnType<typeof parseSet>[]} sets @param {string} by @param {(line: string) => void} say
 * @returns {string[]} what was not set, and why
 */
export function applySets(dataDir, sets, by, say) {
  const failed = [];
  for (const set of sets) {
    try {
      const change = new RuleStore(dataDir, createRegistry()).set({ ...set, by });
      say(`set ${change.rule}${change.target ? ` for ${change.target}` : ""}: ${JSON.stringify(change.from)} -> ${JSON.stringify(change.to)}`);
    } catch (error) {
      failed.push(`${set.rule}${set.target ? ` for ${set.target}` : ""} was not set: ${error.message}`);
      say(failed.at(-1));
    }
  }
  return failed;
}
