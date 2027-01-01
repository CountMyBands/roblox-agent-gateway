// @ts-check
// The tools of an agent a person trusts with the machines themselves: agent_access (what this agent may do, and asking for
// it), and behind a power each (src/core/agentAccess.js): machine_check, machine_fix, machine_command, machine_restart.
// The other power, Settings, is settings_update's (src/core/settings.js).
//
// Every agent sees agent_access; the rest are listed only for an agent that has their power (access: the router leaves
// them out otherwise), and refused again here, for the machine named. What is done on a machine is done by its own app
// (src/machines/repairHost.js). Here it is decided whether the machine is left alone first:
//   - "Agents may fix it" off on that machine (machines.agentsMayFix): nothing at all happens there
//   - a Studio window a person opened is never ended, nor any while someone is at that PC
//   - the app and the PC restart only when nothing runs there, and the PC only when nobody uses it
//   - the hub itself never restarts this way: every agent works through it
// Everything done is written down: the access log, and a line in Activity for what changed something.
import { errorText, fill, textResult } from '../../core/text.js';
import { createRepairHost } from '../../machines/repairHost.js';
import { MACHINES_REPAIR_ANSWER_MARGIN_MS, MACHINES_REPAIR_COMMAND_MAX_SECONDS, MACHINES_REPAIR_COMMAND_SECONDS, MACHINES_REPAIR_LOG_LINES, MACHINES_REPAIR_LOG_LINES_MAX, MACHINES_REPAIR_MAY_END } from '../../constants/machines.js';
import { TOOLS_ACCESS_POWERS } from '../../constants/tools.js';

/**
 * @typedef {import('../../core/agentAccess.js').Agent} Agent
 * @typedef {import('../../core/agentAccess.js').Power} Power
 * @typedef {import('../../core/text.js').ToolResult} ToolResult
 */

/** @param {*} value @returns {ToolResult} */
const json = (value) => /** @type {*} */ ({ content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value, isError: false });
const SECOND = 1000;
const MINUTE_MS = 60 * SECOND;

/**
 * @param {{
 *   rules: import('../../rules/registry.js').Registry, activity: import('../../core/activity.js').Activity, router: import('../../core/router.js').Router, dataDir: string,
 *   deps: {
 *     access: import('../../core/agentAccess.js').AgentAccess, devices: Pick<import('../../machines/deviceLink.js').DeviceLink, 'call'|'offers'>,
 *     run?: import('../../machines/hosts/common.js').Run, local?: Pick<import('../../machines/repairHost.js').RepairHost, 'methods'|'close'>|null,
 *     windows: (machine: string) => Promise<{id: string, pid: number, byGateway: boolean}[]>, runningOn: (machine: string) => string[], inUse: (machine: string) => string|null, personAt: (machine: string) => boolean,
 *   },
 * }} ctx
 *   windows: the Studio windows listed on a machine, and whether the gateway opened each; runningOn: what is being tested
 *   there, in words; inUse: who or what uses it, or null; personAt: whether somebody is at its keyboard, or might be; local: the hub's own side (default: made from run; tests pass theirs)
 */
export function createFeature({ rules, activity, router, dataDir, deps }) {
  const { access } = deps;
  const local = deps.local !== undefined ? deps.local : deps.run ? createRepairHost({ dataDir, run: deps.run }) : null;

  /** The machine a call names, or an error that lists them. @param {*} v @returns {string} */
  function machineOf(v) {
    const id = String(v ?? '').trim();
    if (!router.backends.has(id)) throw new Error(`${id ? `No machine '${id}'` : 'Name the machine'}. Machines: ${[...router.backends.keys()].join(', ')}.`);
    return id;
  }
  /** @param {string} machine */
  const label = (machine) => router.backends.get(machine)?.label || machine;

  /**
   * One thing asked of a machine's own app, written down however it goes.
   * @param {{agent: *, power: Power, machine: string, method: string, params?: Record<string, *>, what: string, intent?: string, timeoutMs?: number, says: (out: *) => string, good?: (out: *) => boolean}} o @returns {Promise<*>}
   */
  async function onMachine({ agent, power, machine, method, params = {}, what, intent, timeoutMs = MINUTE_MS, says, good = () => true }) {
    const startedAt = Date.now();
    /** @param {boolean} ok @param {string} result */
    const note = (ok, result) => {
      access.note(agent, { power, machine, what, ...(intent ? { why: intent } : {}), ok, result, ms: Date.now() - startedAt });
      if (power !== 'look') activity.event({ type: 'repair', machine, message: `${agent.name} on ${label(machine)}: ${what} (${result})` });
    };
    const sent = { ...params, by: agent.name, why: intent ?? '' };
    try {
      let out;
      if (machine === router.hub()) {
        if (!local) throw new Error('this gateway has nothing to do that with on its own PC');
        out = await /** @type {Record<string, (p: *) => Promise<*>>} */ (local.methods)[method](sent);
      } else {
        const offer = deps.devices.offers(machine, method);
        if (!offer.ok) throw new Error(offer.connected ? `the gateway app on '${machine}' is too old for this: it updates by itself, or from Devices` : `'${machine}' is not connected, so nothing can be done there from here: ${offer.problem}`);
        out = await deps.devices.call(machine, method, sent, { timeoutMs: timeoutMs + MACHINES_REPAIR_ANSWER_MARGIN_MS });
      }
      note(good(out), says(out));
      return out;
    } catch (e) {
      note(false, errorText(e));
      throw e;
    }
  }

  /**
   * A tool behind a power. @param {Power} power @param {(o: {agent: Agent, machine: string, args: Record<string, *>, intent?: string}) => Promise<ToolResult>} fn
   */
  const powered = (power, fn) => async (/** @type {Record<string, *>} */ args, /** @type {*} */ callCtx) => {
    try {
      // The power first: an agent without it learns nothing about the machines here.
      const no = access.refusal(callCtx?.agent, power, String(args.machine ?? '').trim());
      if (no) return textResult(no, true);
      const machine = machineOf(args.machine);
      if (rules.get('machines.agentsMayFix', { machine }) !== true) {
        return textResult(fill(String(rules.def('machines.agentsMayFix').agentText), { machine: label(machine) }), true);
      }
      return await fn({ agent: callCtx.agent, machine, args, ...(callCtx.intent ? { intent: String(callCtx.intent) } : {}) });
    } catch (e) { return textResult(errorText(e), true); }
  };

  const machineArg = { type: 'string', description: 'The machine id, e.g. from list_devices.' };
  /** @param {Record<string, *>} properties @param {string[]} [required] */
  const schema = (properties, required = []) => ({ type: 'object', properties: { machine: machineArg, ...properties }, required: ['machine', ...required], additionalProperties: false });

  const tools = [
    {
      name: 'agent_access',
      description: `What this agent may do beyond the usual, and asking for more. Only for an agent whose job is keeping the machines and the gateway running. With no arguments: your powers. With powers and why (and name, the first time): asks the user, who answers in the dashboard under Settings, Agent access. The first time it answers with your key: keep it in a file only you use, never in a message, and send it as the header x-gateway-agent-key. It opens nothing until the user allowed it. Powers: ${Object.entries(TOOLS_ACCESS_POWERS).map(([id, p]) => `${id} (${p.line.replace(/\.$/, '')})`).join('; ')}.`,
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'The name people know you by. Only when you have no key yet.' },
          powers: { type: 'array', items: { type: 'string', enum: Object.keys(TOOLS_ACCESS_POWERS) }, description: 'Every power you need, those you have included.' },
          machines: { type: 'array', items: { type: 'string' }, description: 'Machine ids they should count on. Leave out for every machine; settings for every machine need that.' },
          why: { type: 'string', description: 'What you need them for, in a sentence the user reads.' },
        },
        additionalProperties: false,
      },
      readOnly: false,
      handler: async (/** @type {Record<string, *>} */ args, /** @type {*} */ callCtx) => {
        try {
          const agent = callCtx?.agent;
          if (args.powers === undefined) {
            if (!agent) return json({ powers: [], note: 'You sent no key, so you have no extra powers.' });
            const no = access.refusal(agent, 'look', null);
            return json('unknown' in agent ? { powers: [], note: no } : { name: agent.name, powers: agent.paused ? [] : agent.powers, machines: agent.machines, ...(agent.paused ? { paused: true, note: no } : {}), ...(agent.ask ? { waiting: agent.ask } : {}) });
          }
          const { agent: asked, key } = await access.ask(agent, args);
          return json({ asked: asked.ask, ...(key ? { key } : {}), next: 'Tell the user it waits for them in the gateway: Settings, Agent access. It counts from the moment they allow it.' });
        } catch (e) { return textResult(errorText(e), true); }
      },
    },
    {
      name: 'machine_check', access: 'look',
      description: `What a machine looks like now: memory, its biggest programs, each Studio, StudioMCP and Blender (window title, whether it responds), who holds the Studio MCP port, disk space, since when it is up, and the end of its gateway app's log. Read-only. Start with gateway_status and list_devices: they say what is wrong; this says why.`,
      inputSchema: schema({ log_lines: { type: 'integer', minimum: 0, maximum: MACHINES_REPAIR_LOG_LINES_MAX, description: `Lines of the app's log (default ${MACHINES_REPAIR_LOG_LINES}).` } }),
      readOnly: true,
      handler: powered('look', async ({ agent, machine, args, intent }) => json({
        machine, label: label(machine), ...(deps.inUse(machine) ? { inUse: deps.inUse(machine) } : {}), running: deps.runningOn(machine),
        ...(await onMachine({ agent, power: 'look', machine, method: 'repair.look', params: { lines: args.log_lines ?? MACHINES_REPAIR_LOG_LINES }, what: 'looked at it', says: (o) => o.problem ?? 'done', ...(intent ? { intent } : {}) })),
      })),
    },
    {
      name: 'machine_fix', access: 'fix',
      description: `Fix a machine. action end_process: ends a stuck program and what it started, by the pid and name machine_check shows, one of ${MACHINES_REPAIR_MAY_END.join(', ')}; never a Studio window a person opened. action restart_app: restarts the gateway app there, when nothing is being tested on it. Try gateway_restart first for a stuck Studio link; close a test copy with close_studio.`,
      inputSchema: schema({
        action: { type: 'string', enum: ['end_process', 'restart_app'] },
        pid: { type: 'integer', description: 'end_process: its number from machine_check.' },
        name: { type: 'string', description: 'end_process: its name from machine_check.' },
      }, ['action']),
      readOnly: false,
      handler: powered('fix', async ({ agent, machine, args, intent }) => {
        const why = intent ? { intent } : {};
        if (args.action === 'restart_app') {
          if (machine === router.hub()) throw new Error('This is the hub: every agent works through its app, so it restarts only with an update or by the user.');
          const busy = deps.runningOn(machine);
          if (busy.length) throw new Error(`Not now: ${busy.join('; ')}. Try again when that ended.`);
          return json(await onMachine({ agent, power: 'fix', machine, method: 'repair.restartApp', what: 'restarted the gateway app', says: (o) => o.text, ...why }));
        }
        if (args.action !== 'end_process') throw new Error('Name the action: end_process or restart_app.');
        if (/^RobloxStudio/i.test(String(args.name ?? ''))) {
          const window = (await deps.windows(machine)).find((w) => w.pid === Number(args.pid));
          if (window && !window.byGateway) throw new Error(`That is ${window.id}, a window a person opened: it may hold work that isn't saved. Ask them to close it.`);
          if (!window && deps.personAt(machine)) throw new Error("The gateway can't tell whose Studio that is, and someone may be at that PC. Ask the person there, or try again when nobody uses it.");
        }
        return json(await onMachine({ agent, power: 'fix', machine, method: 'repair.end', params: { pid: args.pid, name: args.name }, what: `ended ${args.name} ${args.pid}`, says: (o) => o.text, good: (o) => o.ended, ...why }));
      }),
    },
    {
      name: 'machine_command', access: 'commands',
      description: `Run a command on a machine, as the person signed in there, hidden: PowerShell on Windows, sh on a Mac. Several lines are fine. Answers with its exit code and the end of its output. Look first and change as little as you can; never touch files that aren't the gateway's or Studio's own, never print a password or key, and leave alone what the user keeps for themselves (publishing, uploading, spending, deleting work).`,
      inputSchema: schema({
        command: { type: 'string', description: 'The command or script.' },
        timeout_seconds: { type: 'integer', minimum: 1, maximum: MACHINES_REPAIR_COMMAND_MAX_SECONDS, description: `It is ended after this (default ${MACHINES_REPAIR_COMMAND_SECONDS}).` },
      }, ['command']),
      readOnly: false,
      handler: powered('commands', async ({ agent, machine, args, intent }) => {
        const seconds = Math.min(MACHINES_REPAIR_COMMAND_MAX_SECONDS, Number(args.timeout_seconds) || MACHINES_REPAIR_COMMAND_SECONDS);
        return json(await onMachine({
          agent, power: 'commands', machine, method: 'repair.command', params: { command: args.command, seconds }, what: `ran ${String(args.command ?? '').trim()}`, timeoutMs: seconds * SECOND,
          says: (o) => o.stopped ?? `exit code ${o.exitCode}`, good: (o) => !o.stopped && o.exitCode === 0, ...(intent ? { intent } : {}),
        }));
      }),
    },
    {
      name: 'machine_restart', access: 'restart',
      description: 'Restart a Windows PC, a minute after a notice on its screen. Refused while someone uses it, while something is being tested there, and for the hub. Its apps open again only once someone is signed in: where Windows signs in by itself after a restart that takes a few minutes, elsewhere the machine stays away until a person signs in. So a last resort: machine_fix first.',
      inputSchema: schema({}),
      readOnly: false,
      handler: powered('restart', async ({ agent, machine, intent }) => {
        if (machine === router.hub()) throw new Error("This is the hub: every agent works on it, so only the user restarts it.");
        const busy = [deps.inUse(machine), ...deps.runningOn(machine)].filter(Boolean);
        if (busy.length) throw new Error(`Not now: ${busy.join('; ')}.`);
        return json(await onMachine({ agent, power: 'restart', machine, method: 'repair.restartPc', what: 'restarted the PC', says: (o) => o.text, ...(intent ? { intent } : {}) }));
      }),
    },
  ];

  return { name: 'agentAccess', tools, stop: async () => { await local?.close?.(); await access.flush(); } };
}

/** @typedef {ReturnType<typeof createFeature>} AgentAccessFeature */
