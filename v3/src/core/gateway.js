// @ts-check
// Puts the pieces together: the rules (with the user's values from the data
// folder), the activity feed, one Backend per machine, the router and the
// MCP endpoint.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRegistry } from '../rules/catalog/index.js';
import { RuleStore } from '../rules/store.js';
import { Activity } from './activity.js';
import { Backend } from '../machines/backend.js';
import { Router } from './router.js';
import { startServer } from './server.js';
import { MACHINES_NAME_PATTERN } from '../constants/machines.js';

/**
 * @typedef {import('../machines/backend.js').Machine} Machine
 * @typedef {import('../rules/registry.js').Registry} Registry
 */

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'package.json');
export const VERSION = (() => { try { return String(JSON.parse(fs.readFileSync(PKG, 'utf8')).version); } catch { return 'dev'; } })();

/**
 * Reads a machines file: a JSON list of machines (or {machines: [...]}) in
 * the shape the v2 import produces: {id, label?, enabled?, transport: {kind, command, args?, env?}}.
 * @param {string} file @returns {Machine[]}
 */
export function loadMachines(file) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const list = Array.isArray(data) ? data : data?.machines;
  if (!Array.isArray(list)) throw new Error(`${file}: expected a list of machines, or {"machines": [...]}`);
  return list.map((m, i) => {
    if (!m || typeof m.id !== 'string' || typeof m.transport?.command !== 'string') throw new Error(`${file}: machine ${i + 1} needs an id and transport.command`);
    return {
      id: m.id, label: typeof m.label === 'string' ? m.label : '', enabled: m.enabled !== false,
      transport: { kind: m.transport.kind === 'ssh' ? 'ssh' : 'local', command: m.transport.command, args: Array.isArray(m.transport.args) ? m.transport.args.map(String) : [], env: m.transport.env && typeof m.transport.env === 'object' ? m.transport.env : {} },
    };
  });
}

/**
 * @param {{machines: Machine[], dataDir: string, port?: number, registry?: Registry, mode?: 'observe'|'full'}} o
 *   port overrides the port rules (tests pass 0); mode overrides GATEWAY_MODE (tests pass 'full')
 */
export async function createGateway({ machines, dataDir, port, registry, mode }) {
  const rules = registry ?? createRegistry();
  const store = new RuleStore(dataDir, rules);
  const activity = new Activity(rules);
  const cacheDir = path.join(dataDir, 'cache');

  const pattern = new RegExp(MACHINES_NAME_PATTERN);
  const seen = new Set();
  /** @type {Backend[]} */
  const backends = [];
  for (const m of machines) {
    if (seen.has(m.id)) throw new Error(`machine '${m.id}' is listed twice`);
    seen.add(m.id);
    if (!pattern.test(m.id)) {
      activity.decide({ constant: 'machines.MACHINES_NAME_PATTERN', action: 'skip', summary: `Left out machine '${m.id}': its name breaks the allowed-name pattern`, detail: { machine: m.id } });
      continue;
    }
    backends.push(new Backend(m, { rules, activity, cacheDir, clientVersion: VERSION }));
  }
  const router = new Router({ rules, activity, backends, ...(mode ? { mode } : {}) });
  for (const b of backends) b.start();
  const server = await startServer({ rules, router, activity, version: VERSION, port });

  return {
    rules, store, activity, router, server,
    /** @type {Map<string, Backend>} */
    backends: router.backends,
    url: server.url,
    async close() {
      await server.close();
      await Promise.all(backends.map((b) => b.stop({ disabled: true })));
    },
  };
}
