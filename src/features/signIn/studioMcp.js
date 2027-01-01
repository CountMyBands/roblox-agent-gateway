// @ts-check
// Studio's own "Studio as MCP server" switch, per Roblox account. Studio keeps
// it in AssistantSettings/<userId>.json ("mcp-server": {"enabled": true}); a
// Studio signed into an account with it off opens every window without ever
// connecting to MCP. On 2026-12-05 the Mac signed into a new account at
// 23:23Z with it off and every test copy failed "not listed in MCP" for half
// an hour while nothing told the user.
//
// The watch reads, for each connected machine, the account its newest Studio
// log names and that account's settings file, through the machine's place
// host (file reads and one file write: never Studio's UI, input or screen).
// That account counts only while a Studio open there began no later than its
// log (SIGN_IN_ACCOUNT_ONLY_FROM_OPEN_STUDIO); else nothing is shown or done.
// A new account is logged (SIGN_IN_ACCOUNT_CHANGED). On a playtest machine a
// setting that is off is turned on (SIGN_IN_STUDIO_MCP_TURN_ON: backed up,
// replaced in one move); anywhere it stays off, Devices shows a red alert
// (SIGN_IN_STUDIO_MCP_OFF). While a Studio there is connected to Studio MCP
// (its own Studio list, asked before every write) the file is left alone
// (SIGN_IN_STUDIO_MCP_WORKING_WINS).
// It is read every SIGN_IN_STUDIO_MCP_CHECK_EVERY_MS in the rounds of the
// feature's one Studio-log reader (logReader.js), which shares each machine's
// reads (its Studio processes) with the sign-in watch (watch.js).
import path from 'node:path';
import { fill, errorText } from '../../core/text.js';
import {
  SIGN_IN_ACCOUNT_CHANGED, SIGN_IN_ACCOUNT_CHANGED_TEXT, SIGN_IN_ACCOUNT_LOG_SLACK_MS, SIGN_IN_ACCOUNT_NAME_URL, SIGN_IN_ACCOUNT_ONLY_FROM_OPEN_STUDIO,
  SIGN_IN_REUSE_MS, SIGN_IN_STUDIO_MCP_ALERT_RECHECK_MS, SIGN_IN_STUDIO_MCP_OFF_NEEDS_OPEN_STUDIO,
  SIGN_IN_STUDIO_MCP_CHECK_EVERY_MS, SIGN_IN_STUDIO_MCP_OFF, SIGN_IN_STUDIO_MCP_OFF_TEXT, SIGN_IN_STUDIO_MCP_TURN_ON,
  SIGN_IN_STUDIO_MCP_TURN_ON_BY_HAND, SIGN_IN_STUDIO_MCP_TURN_ON_BY_HAND_TEXT, SIGN_IN_STUDIO_MCP_TURN_ON_PER_HOUR, SIGN_IN_STUDIO_MCP_TURN_ON_TEXT,
  SIGN_IN_STUDIO_MCP_OFF_CAUSE_TEXT, SIGN_IN_STUDIO_MCP_UNREAD_CAUSE_TEXT, SIGN_IN_STUDIO_MCP_UNREAD_TEXT, SIGN_IN_STUDIO_MCP_WORKING_WINS,
} from '../../constants/signIn.js';
import { isJsonObject, readStore, writeFileAtomic } from '../../core/files.js';
import { StudioLogs } from './logReader.js';

/**
 * @typedef {import('../../core/activity.js').Activity} Activity
 * @typedef {import('../../machines/placeHost.js').Reach} Reach
 * @typedef {import('../../machines/placeHost.js').NoReach} NoReach
 *
 * @typedef {{connected: boolean|null, why?: string}} Connected  whether a Studio is connected to a machine's Studio MCP (null: it can't be told, and why)
 *
 * @typedef {object} McpState
 * @property {string|null} userId      the account Studio there runs as (null: not found in its logs)
 * @property {string|null} account     its name, else 'user <id>'
 * @property {boolean|null} enabled    Studio's MCP server switch for that account (null: unknown)
 * @property {string|null} problem     the alert's sentence while it is off and was not turned on, or can't be read
 * @property {string|null} why         why it was not turned on
 * @property {number} checkedAt
 * @property {number|null} since       when the problem started
 * @property {string|null} error       the last check's failure
 * @property {boolean} [live]          the account came from a Studio open there now (SIGN_IN_ACCOUNT_ONLY_FROM_OPEN_STUDIO);
 *   false: no Studio is open, or only an older log named an account, so nothing about it is shown
 * @property {boolean} [unread]        the last read failed with a Studio open there and none connected: problem says so, whoever is signed in
 * @property {boolean} [leftAlone]     its file says off, and a Studio there is connected to Studio MCP
 * @property {boolean} [openKnown]     the machine's Studios were listed at this read (SIGN_IN_STUDIO_MCP_OFF_NEEDS_OPEN_STUDIO)
 */

const HOUR = 3_600_000; // not-a-rule: ms per hour
const SECOND_MS = 1000; // not-a-rule: ms per second
const NAME_TIMEOUT_MS = 5000; // not-a-rule: one name lookup's patience; the id stands in when it is slow

/**
 * When a Studio log began, from its name (..._20261207T185759Z_Studio_..., the machine's UTC clock), or null.
 * @param {string|null|undefined} name @returns {number|null}
 */
export function logStartedAt(name) {
  const m = /_(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z_/.exec(String(name ?? '')); // not-a-rule: the yyyyMMddTHHmmss in Studio's log names
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
  const at = Date.UTC(y, mo - 1, d, h, mi, s); // not-a-rule: months count from 0
  return Number.isFinite(at) ? at : null;
}

/**
 * SIGN_IN_ACCOUNT_ONLY_FROM_OPEN_STUDIO: whether the account in this log is the one a Studio open now runs as. No
 * Studio open: false. Can't tell (no process list, no ages, a log name without a time): false too, so the account is
 * unknown rather than the newest log's, which may be months old.
 * @param {{name: string|null, processes: {age: number|null}[]|null, now: number}} o @returns {boolean}
 */
export function accountIsLive({ name, processes, now }) {
  if (!SIGN_IN_ACCOUNT_ONLY_FROM_OPEN_STUDIO) return true;
  if (processes === null || !processes.length) return false;
  const ages = processes.map((p) => p.age).filter((a) => typeof a === 'number' && Number.isFinite(a));
  const began = logStartedAt(name);
  if (!ages.length || began === null) return false;
  const oldestStart = now - Math.max(...ages) * SECOND_MS;
  return began >= oldestStart - SIGN_IN_ACCOUNT_LOG_SLACK_MS;
}

/** Is Studio's MCP server on in this settings file's text? A missing file or key is off. @param {string|null} text */
export function mcpServerOn(text) {
  if (text == null) return false;
  const settings = JSON.parse(text);
  return settings?.['mcp-server']?.enabled === true;
}

/**
 * The settings file with Studio's MCP server on: the same keys and order,
 * "mcp-server" enabled, "mcp-prompt-sharing" added off when missing, in
 * Studio's own layout (four-space indents).
 * @param {string|null} text @returns {string}
 */
export function withMcpServerOn(text) {
  /** @type {Record<string, *>} */
  const settings = text == null ? {} : JSON.parse(text);
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('the settings file is not a JSON object');
  const current = settings['mcp-server'];
  settings['mcp-server'] = { ...(current && typeof current === 'object' ? current : {}), enabled: true };
  if (!('mcp-prompt-sharing' in settings)) settings['mcp-prompt-sharing'] = { enabled: false };
  return `${JSON.stringify(settings, null, 4)}\n`; // not-a-rule: Studio writes its settings with 4-space indents
}

/** A Roblox user's name for a sentence, or null. @param {typeof fetch} fetchImpl @param {string} userId */
async function lookupName(fetchImpl, userId) {
  const res = await fetchImpl(fill(SIGN_IN_ACCOUNT_NAME_URL, { userId }), { signal: AbortSignal.timeout(NAME_TIMEOUT_MS) });
  if (!res.ok) return null;
  const body = await res.json();
  const name = String(body?.name ?? '').trim();
  const display = String(body?.displayName ?? '').trim();
  return name ? (display && display !== name ? `${display} (@${name})` : `@${name}`) : null;
}

export class StudioMcpWatch {
  /**
   * @param {object} o
   * @param {(machine: string) => Reach|NoReach} o.hostFor
   * @param {() => string[]} o.machines            the machines checked now (connected, enabled)
   * @param {(machine: string) => boolean} o.playtestMachine  whether the setting may be turned on there
   * @param {Activity} o.activity
   * @param {string|null} [o.file]                  <data>/studio-mcp.json: each machine's last account, so a change while the app was off is still logged
   * @param {() => number} [o.now]
   * @param {typeof fetch|null} [o.fetch]           the name lookup (null: accounts are named by id)
   * @param {(machine: string) => boolean} [o.studioListed]  Studio MCP there had a Studio on its last list
   *   (SIGN_IN_STUDIO_MCP_WORKING_WINS); its tools say nothing, they are listed with no Studio connected too
   * @param {(machine: string) => Promise<Connected>} [o.studioConnected]  the same, asked now (default: its last list)
   */
  constructor({ hostFor, machines, playtestMachine, activity, file = null, now = Date.now, fetch: fetchImpl = null, studioListed = () => false, studioConnected = async (machine) => ({ connected: studioListed(machine) }) }) {
    this.hostFor = hostFor;
    this.machines = machines;
    this.playtestMachine = playtestMachine;
    this.activity = activity;
    this.file = file;
    this.now = now;
    this.fetch = fetchImpl;
    this.studioListed = studioListed;
    this.studioConnected = studioConnected;
    /** @type {Map<string, McpState>} */
    this.states = new Map();
    /** @type {Map<string, Promise<McpState|null>>} */
    this.running = new Map();
    /** @type {Map<string, number[]>} machine|userId → when it was turned on */
    this.turnedOn = new Map();
    /** @type {Map<string, string>} userId → name */
    this.names = new Map();
    /** @type {Record<string, {userId: string, account: string|null, changedAt?: number}>} */
    this.saved = {};
    /** How often its rounds come (logReader.js). */
    this.everyMs = SIGN_IN_STUDIO_MCP_CHECK_EVERY_MS;
    this.stopped = false;
    if (file) {
      const { data, error } = readStore(file, (s) => isJsonObject(s.machines));
      if (error) {
        activity.event({ type: 'sign-in', message: error.message, serious: error.serious });
        this.file = null;
      }
      this.saved = data?.machines ?? {};
    }
  }

  #save() {
    if (!this.file) return;
    try {
      writeFileAtomic(this.file, `${JSON.stringify({ machines: this.saved }, null, 2)}\n`);
    } catch { /* the next change saves again */ }
  }

  /** @param {string} userId @returns {Promise<string>} */
  async #name(userId) {
    const known = this.names.get(userId);
    if (known) return known;
    const name = this.fetch ? await lookupName(this.fetch, userId).catch(() => null) : null;
    const label = name ?? `user ${userId}`;
    if (name) this.names.set(userId, label);
    return label;
  }

  /**
   * Reads a machine now, or answers a read younger than maxAgeMs. Answers its
   * state, or null when its account can't be read (a remote Windows PC, a
   * paired device, a machine that is down). logs: the reader's round read of it (logReader.js).
   * @param {string} machine @param {{maxAgeMs?: number, logs?: () => StudioLogs}} [o] @returns {Promise<McpState|null>}
   */
  check(machine, { maxAgeMs = SIGN_IN_REUSE_MS, logs } = {}) {
    const known = this.states.get(machine);
    if (known && this.now() - known.checkedAt < maxAgeMs) return Promise.resolve(known);
    const pending = this.running.get(machine);
    if (pending) return pending;
    const promise = this.#check(machine, logs ?? (() => new StudioLogs(this.hostFor(machine)))).catch((e) => {
      const current = this.states.get(machine);
      if (current) Object.assign(current, { error: errorText(e), checkedAt: this.now() });
      return current ?? null;
    }).finally(() => this.running.delete(machine));
    this.running.set(machine, promise);
    return promise;
  }

  /** @param {string} machine @param {() => StudioLogs} read the machine's read (a round's, or a fresh one) @returns {Promise<McpState|null>} */
  async #check(machine, read) {
    const logs = read();
    const { reach } = logs;
    if ('problem' in reach || !logs.has('readStudioAccount')) return null;
    const { host } = reach;
    const label = reach.label || machine;
    const previous = this.states.get(machine) ?? null;
    /** @type {import('../../machines/hosts/common.js').StudioAccount|null} */
    let found;
    try { found = await logs.account(); } catch (e) { return this.#unread(machine, label, logs, previous, errorText(e)); }
    // SIGN_IN_ACCOUNT_ONLY_FROM_OPEN_STUDIO: an account from no open Studio, or from a log older than every open one,
    // is a guess (edu, 2026-12-07): nothing is shown, logged or turned on for it, and what was known is kept for later.
    const processes = SIGN_IN_ACCOUNT_ONLY_FROM_OPEN_STUDIO && logs.has('listStudioProcesses')
      ? await logs.processes().catch(() => null)
      : null;
    if (!found?.userId || !accountIsLive({ name: found.log, processes, now: this.now() })) {
      if (!previous && !found?.userId) return null;
      /** @type {McpState} */
      const quiet = { ...(previous ?? { userId: null, account: null, enabled: null, problem: null, why: null, since: null }), checkedAt: this.now(), error: null, live: false, unread: false };
      this.states.set(machine, quiet);
      return quiet;
    }
    const { userId } = found;
    const account = await this.#name(userId);
    const before = previous?.userId ?? this.saved[machine]?.userId ?? null;
    if (before !== userId) {
      const was = before ? (this.saved[machine]?.userId === before ? this.saved[machine]?.account : previous?.account) || `user ${before}` : null;
      if (before && SIGN_IN_ACCOUNT_CHANGED) {
        this.activity.event({ type: 'sign-in', machine, userId, previousUserId: before, message: fill(SIGN_IN_ACCOUNT_CHANGED_TEXT, { machine: label, account, previous: was }) });
      }
      this.saved[machine] = { userId, account, ...(was ? { changedAt: this.now() } : {}) };
      this.#save();
    }

    /** @type {boolean|null} */
    let enabled = null;
    /** @type {string|null} */
    let why = null;
    try { enabled = mcpServerOn(found.settings); } catch { why = `its settings file (${userId}.json) is not readable JSON`; }
    let leftAlone = false;
    if (enabled !== true) {
      const now = await this.#connected(machine);
      if (now.connected) {
        // A Studio there is connected to Studio MCP right now, so its switch is on, whatever this account's file says: the
        // account read may be an old log's (edu, 2026-12-07), and its file is never written then.
        enabled = true;
        why = null;
        leftAlone = true;
        if (!previous?.leftAlone) this.activity.event({ type: 'sign-in', machine, message: `Studio's MCP server is not on in the settings file of ${account} on ${label}; the file is left alone, because a Studio there is connected to Studio MCP` });
      } else if (enabled === false) {
        const turned = now.connected === null
          ? `the gateway can't tell whether a Studio there is connected to Studio MCP (${now.why ?? 'no answer'}), so its settings file is left alone`
          : await this.#turnOn(machine, label, host, userId, account, found.settings);
        if (turned === true) enabled = true;
        else why = turned;
      }
    }
    const problem = enabled === true || !SIGN_IN_STUDIO_MCP_OFF ? null
      : enabled === false ? fill(SIGN_IN_STUDIO_MCP_OFF_TEXT, { machine: label, account })
        : fill(SIGN_IN_STUDIO_MCP_UNREAD_TEXT, { machine: label, account });
    // Said once, and again when what it says or why changes (its mode changed, the write failed).
    if (problem && (previous?.problem !== problem || previous?.why !== why)) {
      this.activity.decide({ constant: 'signIn.SIGN_IN_STUDIO_MCP_OFF', action: 'other', machine, summary: `${problem}${why ? ` (${enabled === false ? 'not turned on: ' : ''}${why})` : ''}`, agentText: problem, detail: { userId, account, why } });
    } else if (!problem && previous?.problem) {
      this.activity.event({ type: 'sign-in', machine, message: `Studio's MCP server is on for ${account} on ${label} again` });
    }
    /** @type {McpState} */
    const state = { userId, account, enabled, problem, why, checkedAt: this.now(), since: problem ? previous?.problem ? previous.since : this.now() : null, error: null, live: true, unread: false, leftAlone, openKnown: Array.isArray(processes) };
    this.states.set(machine, state);
    return state;
  }

  /**
   * Its account or settings file could not be read: the log says so once, and with a Studio open there that is not
   * connected to Studio MCP, so does the alert. What was known of it is kept.
   * @param {string} machine @param {string} label @param {StudioLogs} logs @param {McpState|null} previous @param {string} error
   * @returns {Promise<McpState>}
   */
  async #unread(machine, label, logs, previous, error) {
    const processes = logs.has('listStudioProcesses') ? await logs.processes().catch(() => null) : null;
    const stuck = Boolean(processes?.length) && (await this.#connected(machine)).connected === false;
    const known = previous?.problem && !previous.unread && previous.live !== false;
    const unread = stuck && !known && SIGN_IN_STUDIO_MCP_OFF;
    const text = fill(SIGN_IN_STUDIO_MCP_UNREAD_TEXT, { machine: label, account: 'the account signed in there' });
    if (unread && !previous?.unread) {
      this.activity.decide({ constant: 'signIn.SIGN_IN_STUDIO_MCP_OFF', action: 'other', machine, summary: `${text} (${error})`, agentText: text, detail: { why: error } });
    } else if (!previous?.error) {
      this.activity.event({ type: 'sign-in', machine, message: `Studio's account and MCP server switch on ${label} could not be read: ${error}` });
    }
    /** @type {McpState} */
    const state = {
      ...(previous ?? { userId: null, account: null, enabled: null, problem: null, why: null, since: null }), checkedAt: this.now(), error,
      ...(unread ? { problem: text, why: error, since: previous?.unread ? previous.since : this.now(), openKnown: true } : previous?.unread ? { problem: null, why: null, since: null } : {}),
      unread,
    };
    this.states.set(machine, state);
    return state;
  }

  /**
   * Turns the switch on, on a playtest machine: true when it did, else why not.
   * @param {string} machine @param {string} label @param {import('../../machines/placeHost.js').PlaceHost} host
   * @param {string} userId @param {string} account @param {string|null} settings @returns {Promise<true|string>}
   */
  async #turnOn(machine, label, host, userId, account, settings) {
    if (!SIGN_IN_STUDIO_MCP_TURN_ON) return 'turning it on is off';
    if (!this.playtestMachine(machine)) return `${label} is not a playtest machine, so its Studio settings are left to its owner`;
    if (typeof host.writeAssistantSettings !== 'function') return `the gateway cannot change Studio's settings on ${label}`;
    const key = `${machine}|${userId}`;
    const recent = (this.turnedOn.get(key) ?? []).filter((at) => this.now() - at < HOUR);
    this.turnedOn.set(key, recent);
    if (recent.length >= SIGN_IN_STUDIO_MCP_TURN_ON_PER_HOUR) return `it was turned on ${recent.length} times in the last hour and something keeps turning it off`;
    try {
      await host.writeAssistantSettings(userId, withMcpServerOn(settings));
    } catch (e) {
      return `writing its settings file failed: ${e instanceof Error ? e.message : e}`;
    }
    recent.push(this.now());
    const text = fill(SIGN_IN_STUDIO_MCP_TURN_ON_TEXT, { account, machine: label });
    this.activity.decide({ constant: 'signIn.SIGN_IN_STUDIO_MCP_TURN_ON', action: 'other', machine, summary: text, agentText: text, detail: { userId, account } });
    return true;
  }

  /**
   * Devices' Turn on button (SIGN_IN_STUDIO_MCP_TURN_ON_BY_HAND): turns Studio's MCP server on for the account
   * signed in on any machine the gateway can reach, playtest machine or not; the person clicking is the consent.
   * The same write as the automatic one (backed up, replaced in one move), then the machine is read again.
   * @param {string} machine
   * @returns {Promise<{ok: true, changed: boolean, text: string, studioAccount: ReturnType<StudioMcpWatch['summaryOf']>} | {ok: false, error: string}>}
   */
  async turnOnByHand(machine) {
    if (!SIGN_IN_STUDIO_MCP_TURN_ON_BY_HAND) return { ok: false, error: "Turning Studio's MCP server on from Devices is off (SIGN_IN_STUDIO_MCP_TURN_ON_BY_HAND)." };
    const reach = this.hostFor(machine);
    if ('problem' in reach) return { ok: false, error: reach.problem.agentText || reach.problem.summary || `the gateway can't reach ${machine}` };
    const { host } = reach;
    const label = reach.label || machine;
    if (typeof host.readStudioAccount !== 'function' || typeof host.writeAssistantSettings !== 'function') {
      return { ok: false, error: `The gateway can't change Studio's settings on ${label}. In Studio there, open Assistant settings and turn on Studio as MCP server.` };
    }
    // A check already running read the file before this write: let it finish first.
    await this.running.get(machine);
    /** @type {import('../../machines/hosts/common.js').StudioAccount|null} */
    let found;
    try { found = await host.readStudioAccount(); } catch (e) { return { ok: false, error: `Reading Studio's account on ${label} failed: ${e instanceof Error ? e.message : e}` }; }
    if (!found?.userId) return { ok: false, error: `No Roblox account shows in Studio's logs on ${label} yet. Open Studio there and sign in, then try again.` };
    const { userId } = found;
    const account = await this.#name(userId);
    /** @type {boolean} */
    let on;
    /** @type {string} */
    let text;
    try {
      on = mcpServerOn(found.settings);
      text = on ? '' : withMcpServerOn(found.settings);
    } catch {
      return { ok: false, error: `Studio's settings file for ${account} on ${label} (${userId}.json) isn't readable JSON, so it was left alone. In Studio there, open Assistant settings and turn on Studio as MCP server.` };
    }
    if (!on) {
      try { await host.writeAssistantSettings(userId, text); } catch (e) {
        return { ok: false, error: `Writing Studio's settings file on ${label} failed: ${e instanceof Error ? e.message : e}` };
      }
      const said = fill(SIGN_IN_STUDIO_MCP_TURN_ON_BY_HAND_TEXT, { account, machine: label });
      this.activity.decide({ constant: 'signIn.SIGN_IN_STUDIO_MCP_TURN_ON_BY_HAND', action: 'other', machine, summary: said, agentText: said, detail: { userId, account } });
    }
    await this.check(machine, { maxAgeMs: 0 });
    return {
      ok: true, changed: !on,
      text: on ? `Studio's MCP server was already on for ${account} on ${label}.` : fill(SIGN_IN_STUDIO_MCP_TURN_ON_BY_HAND_TEXT, { account, machine: label }),
      studioAccount: this.summaryOf(machine),
    };
  }

  /** SIGN_IN_STUDIO_MCP_WORKING_WINS and a Studio is on the last list of the machine's Studio MCP. @param {string} machine */
  #working(machine) {
    if (!SIGN_IN_STUDIO_MCP_WORKING_WINS) return false;
    try { return this.studioListed(machine) === true; } catch { return false; }
  }

  /** The same, asked now. A list that does not come back leaves the last one standing. @param {string} machine @returns {Promise<Connected>} */
  async #connected(machine) {
    if (!SIGN_IN_STUDIO_MCP_WORKING_WINS) return { connected: false };
    /** @type {Connected} */
    let asked;
    try { asked = await this.studioConnected(machine); } catch (e) { asked = { connected: null, why: errorText(e) }; }
    return asked.connected === null && this.#working(machine) ? { connected: true } : asked;
  }

  /**
   * Why test copies there can't connect, when the switch is the reason: it was off, or could not be read, the last time a
   * Studio there showed its account (the copies that failed may all have closed since). Else null. @param {string} machine
   */
  causeOf(machine) {
    const s = this.states.get(machine);
    if (!s?.problem || this.#working(machine)) return null;
    return fill(s.enabled === false && !s.unread ? SIGN_IN_STUDIO_MCP_OFF_CAUSE_TEXT : SIGN_IN_STUDIO_MCP_UNREAD_CAUSE_TEXT, { why: s.why ?? 'no reason given' });
  }

  /**
   * The alert's sentence while Studio's MCP server is off there, or can't be read, else null. Clears at once when a Studio
   * is on its Studio MCP's list (SIGN_IN_STUDIO_MCP_WORKING_WINS), and reads the machine again then, so its state and Activity follow.
   * @param {string} machine
   */
  problem(machine) {
    const s = this.states.get(machine);
    // SIGN_IN_ACCOUNT_ONLY_FROM_OPEN_STUDIO: an alert about an account no open Studio runs as stays quiet.
    let problem = s?.live === false && !s.unread ? null : s?.problem ?? null;
    // SIGN_IN_STUDIO_MCP_OFF_NEEDS_OPEN_STUDIO: shown only while a Studio is known to be open there, and read again soon.
    if (problem && SIGN_IN_STUDIO_MCP_OFF_NEEDS_OPEN_STUDIO && s?.openKnown !== true) problem = null;
    if (problem && s && this.now() - s.checkedAt >= SIGN_IN_STUDIO_MCP_ALERT_RECHECK_MS && !this.running.has(machine)) void this.check(machine, { maxAgeMs: 0 });
    if (!problem || !this.#working(machine)) return problem;
    if (!this.running.has(machine)) void this.check(machine, { maxAgeMs: 0 });
    return null;
  }

  /** The red alert for Devices, or null: {text, why, since}. @param {string} machine */
  alertOf(machine) {
    const text = this.problem(machine);
    const s = this.states.get(machine);
    return text && s ? { text, why: s.why, since: s.since } : null;
  }

  /**
   * Per machine, for gateway_status and Devices: null while no Studio open there names its account
   * (SIGN_IN_ACCOUNT_ONLY_FROM_OPEN_STUDIO), so Devices shows nothing rather than an old log's account.
   * @param {string} machine
   */
  summaryOf(machine) {
    const s = this.states.get(machine);
    if (!s || s.live === false || !s.userId) return null;
    const on = s.enabled === true || this.#working(machine);
    // SIGN_IN_ACCOUNT_CHANGED: when it changed from another account, for Devices (information only; the account before is in Activity).
    const saved = this.saved[machine];
    const changed = saved?.userId === s.userId && saved.changedAt ? { changedAt: new Date(saved.changedAt).toISOString() } : {};
    return { userId: s.userId, account: s.account, ...changed, mcpServer: on ? 'on' : s.enabled === false ? 'off' : 'unknown', checkedAt: new Date(s.checkedAt).toISOString(), ...(s.why ? { why: s.why } : {}), ...(s.error ? { error: s.error } : {}) };
  }

  /**
   * One round, with the round's read of each machine (logReader.js; default: a fresh read).
   * @param {(machine: string) => StudioLogs} [logsOf]
   */
  async tick(logsOf) {
    if (this.stopped) return;
    await Promise.all(this.machines().map((machine) => this.check(machine, { maxAgeMs: SIGN_IN_STUDIO_MCP_CHECK_EVERY_MS, ...(logsOf ? { logs: () => logsOf(machine) } : {}) })));
  }

  /** No more rounds (the reader's timer is the feature's: logReader.js). */
  stop() {
    this.stopped = true;
  }
}
