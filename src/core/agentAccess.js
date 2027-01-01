// @ts-check
// Agents that may do more than the rest: each has a name, its own key, the powers a person gave it and the machines they
// count on. Without one, an agent can't change a protected setting, look inside a machine or fix anything on it.
//
// An agent asks (agent_access): it gets its key at once, and the key opens nothing until a person allows it on the
// dashboard's Agent access page (the user, 2026-12-31: "give her some kind of special permission ... because we might
// have more agents in the future that might need to fix this kind of stuff"). Only the hub's own dashboard allows, changes
// or removes one: no tool and no setting does, so an agent never gives itself or another one a power.
//
// The list is one value in the secret store, with the sha256 of each key and never a key, so neither a copy of the data
// folder nor an edit to a file in it makes an agent more than it is. What an agent does with its powers is written down in
// <data>/logs/agent-access.jsonl (note), whether it worked or not.
//
// This is a guard, not a wall: agents that run on the hub as the person signed in can read what that person can, another
// agent's key among it.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createLineLog, keepable } from './lineLog.js';
import { errorText, fill } from './text.js';
import { DATA_LOGS_AGENT_ACCESS_FILE, DATA_LOGS_AGENT_ACCESS_MAX_BYTES, DATA_LOGS_AGENT_ACCESS_SHOWN } from '../constants/data.js';
import {
  TOOLS_ACCESS_ASK_KEEP_MS, TOOLS_ACCESS_ASK_MAX, TOOLS_ACCESS_KEY_BYTES, TOOLS_ACCESS_KEY_HEADER, TOOLS_ACCESS_MACHINE_TEXT, TOOLS_ACCESS_NAME_MAX_CHARS,
  TOOLS_ACCESS_NO_KEY_TEXT, TOOLS_ACCESS_NO_POWER_TEXT, TOOLS_ACCESS_PAUSED_TEXT, TOOLS_ACCESS_POWERS, TOOLS_ACCESS_SECRET_NAME, TOOLS_ACCESS_UNKNOWN_KEY_TEXT, TOOLS_ACCESS_WHY_MAX_CHARS,
} from '../constants/tools.js';

/**
 * @typedef {keyof typeof TOOLS_ACCESS_POWERS} Power
 * @typedef {{powers: Power[], machines: 'all'|string[], why: string, at: string}} Ask  what it asked for and nobody answered yet
 * @typedef {{id: string, name: string, hash: string, powers: Power[], machines: 'all'|string[], paused: boolean, createdAt: string, ask: Ask|null}} Kept
 * @typedef {Omit<Kept, 'hash'> & {lastUsedAt: string|null}} Agent
 * @typedef {{at: string, agent: string, agentId: string, power: string, machine: string|null, what: string, why?: string, ok: boolean, result?: string, ms?: number}} Done
 */

const BAD_REQUEST = 400; // not-a-rule: HTTP status
const NOT_FOUND = 404; // not-a-rule: HTTP status
const CONFLICT = 409; // not-a-rule: HTTP status
const ID_BYTES = 4; // not-a-rule: enough to tell a handful of agents apart
/** @param {string} message @param {number} status */
const statusError = (message, status) => Object.assign(new Error(message), { status, plain: true });
/** @param {string} value */
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
/** @param {string} a @param {string} b */
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
/** @param {*} v @param {number} max */
const words = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * @param {{secrets: import('../secrets/index.js').SecretStore, activity: import('./activity.js').Activity, machines: () => string[], dataDir: string|null, now?: () => number}} o
 *   machines: the machines the gateway has, which an ask may name
 */
export function createAgentAccess({ secrets, activity, machines, dataDir, now = Date.now }) {
  const iso = () => new Date(now()).toISOString();
  /** @type {Kept[]} */
  let list = [];
  /** Why the list could not be read: then nobody has a power and nothing is saved over it. @type {string|null} */
  let unread = 'not read yet';
  /** @type {Map<string, string>} */
  const usedAt = new Map();
  const file = dataDir ? path.join(dataDir, 'logs', DATA_LOGS_AGENT_ACCESS_FILE) : null;
  const log = createLineLog(file, { maxBytes: DATA_LOGS_AGENT_ACCESS_MAX_BYTES });
  /** @type {Done[]} the newest, oldest first */
  let done = readDone();

  function readDone() {
    if (!file) return [];
    try {
      return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).slice(-DATA_LOGS_AGENT_ACCESS_SHOWN)
        .flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
    } catch { return []; }
  }

  const ready = (async () => {
    try {
      const kept = await secrets.get(TOOLS_ACCESS_SECRET_NAME);
      list = kept ? JSON.parse(kept) : [];
      unread = null;
    } catch (e) {
      unread = errorText(e);
      activity.event({ type: 'auth', message: `the agents with access could not be read (${unread}); none has any until the gateway starts again` });
    }
  })();

  /** Changes, one after another, each saved before it counts. */
  let turn = Promise.resolve();
  /** @template T @param {(next: Kept[]) => T} change @returns {Promise<T>} */
  function edit(change) {
    const run = turn.then(async () => {
      await ready;
      if (unread) throw new Error(`The agents with access could not be read (${unread}).`);
      const next = structuredClone(list);
      const out = change(next);
      await secrets.set(TOOLS_ACCESS_SECRET_NAME, JSON.stringify(next));
      list = next;
      return out;
    });
    turn = run.then(() => {}, () => {});
    return run;
  }

  /** @param {Kept} a @returns {Agent} */
  const shown = ({ hash: _hash, ...a }) => ({ ...structuredClone(a), lastUsedAt: usedAt.get(a.id) ?? done.findLast((d) => d.agentId === a.id)?.at ?? null });
  /** @param {Kept[]} all @param {string} id */
  const find = (all, id) => all.find((a) => a.id === id) ?? (() => { throw statusError('That agent is not on the list any more.', NOT_FOUND); })();

  /** @param {*} v @returns {Power[]} */
  function powersOf(v) {
    const given = Array.isArray(v) ? [...new Set(v.map(String))] : [];
    const unknown = given.filter((p) => !Object.hasOwn(TOOLS_ACCESS_POWERS, p));
    if (unknown.length) throw statusError(`No power '${unknown[0]}'. Powers: ${Object.keys(TOOLS_ACCESS_POWERS).join(', ')}.`, BAD_REQUEST);
    return /** @type {Power[]} */ (Object.keys(TOOLS_ACCESS_POWERS).filter((p) => given.includes(p)));
  }
  /** @param {*} v @returns {'all'|string[]} */
  function machinesOf(v) {
    if (v === undefined || v === null || v === 'all') return 'all';
    const given = [...new Set((Array.isArray(v) ? v : [v]).map(String))];
    const unknown = given.filter((m) => !machines().includes(m));
    if (!given.length || unknown.length) throw statusError(`${unknown.length ? `No machine '${unknown[0]}'` : 'Name a machine'}. Machines: all, or ${machines().join(', ')}.`, BAD_REQUEST);
    return given;
  }

  /** @param {Kept} a */
  const inWords = (a) => `${a.powers.map((p) => TOOLS_ACCESS_POWERS[p].title).join(', ') || 'nothing'} on ${a.machines === 'all' ? 'every machine' : a.machines.join(', ')}`;
  /** @param {string} message */
  const say = (message) => activity.event({ type: 'auth', message });

  return {
    ready,
    /**
     * The agent a request's key names: undefined without a key, and {unknown: true} for a key nobody has (removed, or wrong).
     * @param {Record<string, string|string[]|undefined>|undefined} headers
     * @returns {Promise<Agent|{unknown: true}|undefined>}
     */
    async callerOf(headers) {
      const key = headers?.[TOOLS_ACCESS_KEY_HEADER];
      if (typeof key !== 'string' || !key) return undefined;
      await ready;
      const hash = sha256(key);
      let match = null;
      for (const a of list) if (same(a.hash, hash)) match = a;
      return match ? shown(match) : { unknown: true };
    },

    /**
     * Why this agent may not use a power on a machine (null: everywhere, for a setting of every machine), or null when it may.
     * Asked of the list as it is now, so a pause or a removal counts for a call already under way.
     * @param {Agent|{unknown: true}|undefined} agent @param {Power} power @param {string|null} machine @returns {string|null}
     */
    refusal(agent, power, machine) {
      const title = TOOLS_ACCESS_POWERS[power].title;
      if (!agent) return fill(TOOLS_ACCESS_NO_KEY_TEXT, { power, title });
      const a = 'unknown' in agent ? undefined : list.find((x) => x.id === agent.id);
      if (!a) return TOOLS_ACCESS_UNKNOWN_KEY_TEXT;
      if (a.paused) return fill(TOOLS_ACCESS_PAUSED_TEXT, { name: a.name });
      if (!a.powers.includes(power)) return fill(TOOLS_ACCESS_NO_POWER_TEXT, { name: a.name, power, title });
      if (a.machines !== 'all' && (!machine || !a.machines.includes(machine))) return fill(TOOLS_ACCESS_MACHINE_TEXT, { name: a.name, machines: a.machines.join(', '), where: machine ?? 'a setting for every machine' });
      return null;
    },

    /**
     * An agent asks for powers: a new one by name (its key comes back, once), or one that has a key for more.
     * @param {Agent|{unknown: true}|undefined} agent @param {{name?: *, powers?: *, machines?: *, why?: *}} given @returns {Promise<{agent: Agent, key: string|null}>}
     */
    async ask(agent, given) {
      if (agent && 'unknown' in agent) throw statusError(TOOLS_ACCESS_UNKNOWN_KEY_TEXT, BAD_REQUEST);
      const powers = powersOf(given.powers);
      if (!powers.length) throw statusError(`Name the powers you need: ${Object.keys(TOOLS_ACCESS_POWERS).join(', ')}.`, BAD_REQUEST);
      const why = words(given.why, TOOLS_ACCESS_WHY_MAX_CHARS);
      if (!why) throw statusError('Say why you need them: the person who decides reads it.', BAD_REQUEST);
      const ask = { powers, machines: machinesOf(given.machines), why, at: iso() };
      const key = agent ? null : crypto.randomBytes(TOOLS_ACCESS_KEY_BYTES).toString('hex');
      const kept = await edit((next) => {
        if (agent) return Object.assign(find(next, agent.id), { ask });
        const name = words(given.name, TOOLS_ACCESS_NAME_MAX_CHARS);
        if (!name) throw statusError('Give the name people know you by.', BAD_REQUEST);
        // One nobody answered leaves by itself, so a forgotten ask never holds a name.
        const old = next.filter((a) => !a.powers.length && a.ask && now() - Date.parse(a.ask.at) > TOOLS_ACCESS_ASK_KEEP_MS);
        for (const a of old) next.splice(next.indexOf(a), 1);
        if (next.some((a) => a.name.toLowerCase() === name.toLowerCase())) throw statusError(`There is already an agent named '${name}'. If that is you, send your key; if you lost it, the user removes '${name}' under Settings, Agent access, and you ask again.`, CONFLICT);
        if (next.filter((a) => !a.powers.length).length >= TOOLS_ACCESS_ASK_MAX) throw statusError('Too many agents are waiting for an answer already. The user answers them under Settings, Agent access.', CONFLICT);
        const made = { id: crypto.randomBytes(ID_BYTES).toString('hex'), name, hash: sha256(/** @type {string} */ (key)), powers: [], machines: ask.machines, paused: false, createdAt: iso(), ask };
        next.push(made);
        return made;
      });
      say(`${kept.name} asks for access: ${powers.map((p) => TOOLS_ACCESS_POWERS[p].title).join(', ')} on ${ask.machines === 'all' ? 'every machine' : ask.machines.join(', ')} (${why})`);
      return { agent: shown(kept), key };
    },

    // ---------------------------------------------------------------- a person's side, the hub's dashboard only (api.js)

    /** Every agent, and what was done with their powers, newest first. */
    async all() { await ready; return { agents: list.map(shown), done: [...done].reverse(), problem: unread }; },
    /**
     * Sets what an agent may do (an answer to its ask included), or pauses it.
     * @param {string} id @param {{powers?: *, machines?: *, paused?: *}} change @returns {Promise<Agent>}
     */
    async update(id, change) {
      const kept = await edit((next) => {
        const a = find(next, id);
        if (change.powers !== undefined) { a.powers = powersOf(change.powers); a.ask = null; }
        if (change.machines !== undefined) a.machines = machinesOf(change.machines);
        if (change.paused !== undefined) a.paused = change.paused === true;
        return a;
      });
      say(`${kept.name} ${kept.paused ? 'is paused' : `may: ${inWords(kept)}`} (set on the dashboard)`);
      return shown(kept);
    },
    /** Says no to an ask: a new agent is gone, one that had access keeps what it had. @param {string} id */
    async decline(id) {
      const name = await edit((next) => {
        const a = find(next, id);
        if (a.powers.length) a.ask = null; else next.splice(next.indexOf(a), 1);
        return a.name;
      });
      say(`${name}'s ask for access was declined (on the dashboard)`);
    },
    /** Removes an agent: its key stops working at once. @param {string} id */
    async remove(id) {
      const name = await edit((next) => { const a = find(next, id); next.splice(next.indexOf(a), 1); return a.name; });
      say(`${name} has no access any more: removed on the dashboard`);
    },

    /** Writes down one thing done (or tried) with a power. @param {Agent} agent @param {Omit<Done, 'at'|'agent'|'agentId'>} entry */
    note(agent, entry) {
      const line = /** @type {Done} */ (keepable({ at: iso(), agent: agent.name, agentId: agent.id, ...entry }, 0));
      usedAt.set(agent.id, line.at);
      done = [...done, line].slice(-DATA_LOGS_AGENT_ACCESS_SHOWN);
      log.append(line);
    },
    /** Resolves once everything noted is on disk (tests, shutdown). */
    flush: log.flush,
  };
}

/** @typedef {ReturnType<typeof createAgentAccess>} AgentAccess */
