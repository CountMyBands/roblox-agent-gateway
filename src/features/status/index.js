// @ts-check
// gateway_status and gateway_restart: the agents' diagnostics. gateway_status
// reports every machine (state, uptime, last error, calls in flight, last
// restart, sign-in, unresponsive Studios), the calls running now, the Studios
// that stopped answering, Studio-to-Studio copies waiting in the relay,
// uploads waiting for approval, the playtest queues, recent launches, the
// sign-in summary, open test copies and run_playtest's copies. It never shows
// how a machine is reached (TOOLS_GATEWAY_STATUS_HIDE_COMMANDS).
// gateway_restart restarts one machine's MCP server. Agents are told to use it
// only when the machine is down, never for one unresponsive Studio
// (AGENT_TEXT_INSTRUCTIONS_RESTART_ONLY_WHEN_DOWN; v2 advised it and did not
// enforce it, and neither does v3).
// v2: server.js status() 2722-2763, handleToolCall() 3053-3076,
// restart() 1611-1621, tools() 2625-2626.
import { fill, textResult } from '../../core/text.js';
import { RuleRefusal } from '../../rules/decision.js';
import { errorText } from '../../machines/backend.js';
import { TOOLS_GATEWAY_RESTART_EXAMPLE, TOOLS_GATEWAY_STATUS_HIDE_COMMANDS } from '../../constants/tools.js';
import { agentPlay } from '../playtests/agentPlay.js';
import { machineMode, playtestsHere } from '../../core/machineMode.js';

/**
 * @typedef {import('../../rules/registry.js').Registry} Registry
 * @typedef {import('../../core/activity.js').Activity} Activity
 * @typedef {import('../../core/text.js').ToolResult} ToolResult
 *
 * @typedef {object} Deps  where each part of the report comes from; every one optional (a part with no source is left out), read at call time so setHooks may fill them later
 * @property {{summary: () => Record<string, {state: string, [k: string]: *}>}} [signIn]  the sign-in feature's watch
 * @property {{summary: () => *}} [launcher]           the launch feature's launcher (recent launches)
 * @property {{summary: () => *}} [playtests]          the playtests feature's interface (queues by Studio)
 * @property {{healthSummary: () => {targetStudioId: string, [k: string]: *}[], snapshot?: () => Record<string, *>[]}} [studios]  the studios feature's interface
 * @property {{list: () => Record<string, *>[], recentOpenings?: (machine: string) => {at: string, seconds: number, connected: boolean}[], emptyStudiosHeld?: (machine: string) => {why: string, since: string, pid?: number}|null}} [testCopies]  the test-copies feature's copies
 * @property {{list: (o?: {history?: number}) => {pending: *[], needsYou: number, locked: boolean}}} [uploads]  the uploads feature's api
 * @property {() => string|null} [uploadAccount]       the active upload account's label
 * @property {{statusForAgents: () => *, summary?: () => {machines?: {name: string, relay?: *}[]}}} [transfer]  the transfer feature
 * @property {{summary: () => *, machineHealth?: {outOf: (machine: string) => {why: string, since: string, failedTrials: number, nextTrialAt: string, trialRunning: boolean, checking?: boolean}|null}}} [scripted]  the scripted-playtests feature (run_playtest), and which machines it has out of the playtest pool
 * @property {() => Record<string, *>[]} [activeCalls] calls running now, if the router tracks them; else Studios with calls in flight
 * @property {() => number} [now]
 */

const HIDDEN_KEYS = ['command', 'args', 'env', 'pid'];

/**
 * @param {{rules: Registry, activity: Activity, router: *, machines?: *, dataDir?: string, now?: () => number, deps?: Deps}} ctx
 */
export function createFeature(ctx) {
  const { rules, activity, router } = ctx;
  /** @type {Deps} */
  const deps = { ...(ctx.deps ?? {}) };
  const now = () => (deps.now ?? ctx.now ?? Date.now)();

  /** A part of the report, or undefined when its source is missing or fails. @template T @param {() => T} fn @returns {T|undefined} */
  const part = (fn) => { try { return fn(); } catch { return undefined; } };

  /** Calls running now: the router's list when it keeps one, else each Studio with calls in flight. */
  function activeCalls() {
    if (deps.activeCalls) return part(deps.activeCalls) ?? [];
    const rows = part(() => deps.studios?.snapshot?.()) ?? [];
    return rows.filter((s) => Number(s.busy) > 0).map((s) => ({
      target_studio_id: s.target_studio_id, calls: s.busy, startedAt: s.lastCallAt ?? null,
      durationMs: s.lastCallAt ? Math.max(0, now() - Date.parse(s.lastCallAt)) : null,
    }));
  }

  /** Studios that stopped answering, with what is known about them. */
  function unresponsiveStudios() {
    const health = part(() => deps.studios?.healthSummary()) ?? [];
    const rows = new Map((part(() => deps.studios?.snapshot?.()) ?? []).map((s) => [s.target_studio_id, s]));
    return health.map((entry) => {
      const machine = entry.targetStudioId.slice(0, entry.targetStudioId.indexOf(':'));
      const row = rows.get(entry.targetStudioId);
      return {
        ...entry,
        agentPlay: agentPlay(rules, machine),
        name: row?.name ?? null,
        ...(row?.playSession ? { playSession: row.playSession } : {}),
        listedSince: row?.listedSince ?? null,
        lastPlace: row?.place ?? null,
      };
    });
  }

  /** Whether a machine is in the playtest pool (checking: in, but it takes no new copy until its trial is done), or why it is out and when its next trial is (playtests.takeOutFailingMachines). @param {string} machine */
  function pool(machine) {
    const out = part(() => deps.scripted?.machineHealth?.outOf(machine));
    if (!out) return { in: true };
    const { why, since, failedTrials, nextTrialAt, trialRunning, checking } = out;
    if (checking) return { in: true, checking, why, since, trialRunning, rule: 'playtests.takeOutFailingMachines' };
    return { in: false, why, since, failedTrials, ...(trialRunning ? { trialRunning } : { nextTrialAt }), rule: 'playtests.takeOutFailingMachines' };
  }

  /** One row per machine, as v2 showed them, never with how it is reached. */
  function machines() {
    const signIn = part(() => deps.signIn?.summary()) ?? {};
    const relays = new Map((part(() => deps.transfer?.summary?.().machines) ?? []).map((m) => [m.name, m.relay]));
    const unresponsive = part(() => deps.studios?.healthSummary()) ?? [];
    const hub = router.hub();
    return [...router.backends.values()].map((b) => {
      const s = b.summary();
      const machine = b.id;
      const openings = part(() => deps.testCopies?.recentOpenings?.(machine)) ?? [];
      const held = part(() => deps.testCopies?.emptyStudiosHeld?.(machine));
      const row = {
        ...s,
        enabled: b.enabled !== false,
        ...(machine === hub ? { hub: true } : {}),
        agentPlay: agentPlay(rules, machine),
        autoPick: router.playtestsHere(machine),
        mode: machineMode(rules, machine),
        playtestsAllowed: playtestsHere(rules, machine),
        ...(playtestsHere(rules, machine) && deps.scripted?.machineHealth ? { playtestPool: pool(machine) } : {}),
        ...(openings.length ? { recentCopyOpenings: openings } : {}),
        ...(held ? { emptyStudiosHeld: held } : {}),
        maxTestCopies: rules.get('testCopies.maxPerMachine', { machine }) ?? null,
        uptimeMs: s.connectedAt ? Math.max(0, now() - Date.parse(s.connectedAt)) : null,
        toolCount: s.tools,
        unresponsiveStudios: unresponsive.filter((e) => e.targetStudioId.startsWith(`${machine}:`)).length,
        ...(relays.has(machine) ? { relay: relays.get(machine) } : {}),
        signIn: signIn[machine]?.state ?? 'unknown',
      };
      if (TOOLS_GATEWAY_STATUS_HIDE_COMMANDS) for (const k of HIDDEN_KEYS) delete /** @type {Record<string, *>} */ (row)[k];
      return row;
    });
  }

  /** Uploads waiting for approval, as v2's assets part. */
  function assets() {
    const list = part(() => deps.uploads?.list({ history: 0 }));
    if (!list) return null;
    return { pending: list.pending.length, needsYou: list.needsYou, uploadsLocked: Boolean(list.locked), account: part(() => deps.uploadAccount?.()) ?? null };
  }

  /** What gateway_status answers. */
  function forAgents() {
    /** @type {Record<string, *>} */
    const out = {
      machines: machines(),
      activeCalls: activeCalls(),
      unresponsiveStudios: unresponsiveStudios(),
    };
    const transfer = part(() => deps.transfer?.statusForAgents());
    if (transfer !== undefined) out.transfer = transfer;
    out.assets = assets();
    const playtests = part(() => deps.playtests?.summary());
    if (playtests !== undefined) out.playtests = playtests;
    const launches = part(() => deps.launcher?.summary());
    if (launches !== undefined) out.launches = launches;
    const signIn = part(() => deps.signIn?.summary());
    if (signIn !== undefined) out.signIn = signIn;
    const copies = part(() => deps.testCopies?.list());
    if (copies !== undefined) {
      const snap = part(() => deps.studios?.snapshot?.()) ?? [];
      /** @type {Map<string, {target_studio_id: string, role: string, name: string, pid: number|null, playerNumber: number|null}[]>} */
      const sessionsByCopy = new Map();
      for (const s of snap) {
        const parent = s.playSession?.parentTestCopy || s.playSession?.parentStudioId;
        if (!s.playSession || !parent) continue;
        if (!sessionsByCopy.has(parent)) sessionsByCopy.set(parent, []);
        sessionsByCopy.get(parent)?.push({
          target_studio_id: s.target_studio_id,
          role: s.playSession.role,
          name: s.name,
          pid: s.pid ?? null,
          playerNumber: s.playSession.playerNumber ?? null,
        });
      }
      out.testCopies = copies.map((c) => {
        const sessions = c.target ? sessionsByCopy.get(c.target) : null;
        return sessions?.length ? { ...c, playSessions: sessions } : c;
      });
    }
    const runPlaytest = part(() => deps.scripted?.summary());
    if (runPlaytest !== undefined) out.runPlaytest = runPlaytest;
    return out;
  }

  /** @param {Record<string, *>} args @returns {Promise<ToolResult>} */
  async function restart(args) {
    const name = String(args?.backend ?? '').trim();
    const b = router.backends.get(name);
    if (!b || !b.enabled) {
      const d = activity.decide({
        rule: 'machines.enabled', action: 'refuse', ...(b ? { machine: name } : {}),
        summary: b ? `Refused gateway_restart: machine '${name}' is turned off` : `Refused gateway_restart: no machine is named '${name || '(missing)'}'`,
        ...(b ? {} : { agentText: `Unknown machine: '${name || '(missing)'}'. gateway_status lists the machine names.` }),
        detail: { machine: name, known: Boolean(b) },
      });
      return textResult(new RuleRefusal(d).message, true);
    }
    try {
      const ok = await b.restart('gateway_restart tool');
      return textResult(ok ? 'Backend restarted and connected.' : 'Restart started; backend is still unavailable.', !ok);
    } catch (e) {
      return textResult(errorText(e), true);
    }
  }

  const tools = [
    {
      name: 'gateway_status',
      description: 'Gateway diagnostics: machine connection states, last errors, in-flight calls and pending Studio-to-Studio copies.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      readOnly: true,
      handler: async () => textResult(JSON.stringify(forAgents())),
    },
    {
      name: 'gateway_restart',
      description: "Restart a machine's MCP backend (names from gateway_status) when the machine is down or misbehaving - not for one unresponsive Studio.",
      get inputSchema() {
        return {
          type: 'object',
          properties: { backend: { type: 'string', description: fill(TOOLS_GATEWAY_RESTART_EXAMPLE, { hubName: router.hubName() }) } },
          required: ['backend'],
          additionalProperties: false,
        };
      },
      readOnly: false,
      /** @param {Record<string, *>} args */
      handler: (args) => restart(args ?? {}),
    },
  ];

  return {
    name: 'status',
    tools,
    status: {
      /** gateway_status's answer, as an object. */
      forAgents,
      /** Fills sources after creation (read at call time). @param {Partial<Deps>} more */
      setHooks(more) { Object.assign(deps, more); },
    },
  };
}
