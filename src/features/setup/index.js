// @ts-check
// Setting up an install: the same checklist for a person (Devices' "Get
// started" card, GET /api/setup) and for an agent doing the setup
// (gateway_setup), plus the MCP tools for the steps an agent may take itself:
// add_machine (over SSH, the same checks as Add a machine › SSH),
// remove_machine (MACHINES_REMOVE) and set_key (KEYS_AGENTS_MAY_ADD: the key
// goes in, never comes back out). Steps only a person can do say so: a
// pairing code shows only on the hub's own screen.
//
// Each step is worked out from what the gateway already knows (machines,
// Studios listed, agents connected, Playtests here, Rojo projects, keys);
// two are remembered once seen (a Studio on the hub, an agent connected) in
// SETUP_FILE, so they stay done while Studio is closed. An install that is
// already in use the first time this runs (a machine added, a project or a
// key) starts with the card hidden (SETUP_HIDE_ON_EXISTING_INSTALL).
// v2: none: new in v3 (onboarding audit, 2026-12-07).
import fs from 'node:fs';
import path from 'node:path';
import { textResult } from '../../core/text.js';
import { SETUP_FILE, SETUP_HIDE_ON_EXISTING_INSTALL } from '../../constants/app.js';
import { MACHINES_REMOVE } from '../../constants/machines.js';
import { ACCOUNTS_KEYS_USES, KEYS_AGENTS_MAY_ADD } from '../../constants/accounts.js';

/**
 * @typedef {{id: string, title: string, done: boolean, optional: boolean, line: string, where: string|null,
 *   agent: string, action?: {kind: 'turnOnStudioMcp', machine: string, label: string}}} Step
 * @typedef {{seen: {studio?: string, agent?: string}, hidden: string|null}} Saved
 */

/**
 * @param {{router: *, rules: *, activity: *, dataDir?: string, now?: () => number, deps: {
 *   studios?: {snapshot: () => {machine: string}[]}, studioMcp?: () => *, projects?: {list: () => *[]},
 *   keyCount?: () => number, adding?: () => *, revoke?: (id: string) => Promise<number>, mcpUrl?: () => string|null,
 *   keys?: () => {list: () => Promise<{keys: *[]}>, add: (input: *, caller: *) => Promise<{keys: *[]}>}|null}}} ctx
 */
export function createFeature(ctx) {
  const { router, deps } = ctx;
  const file = ctx.dataDir ? path.join(ctx.dataDir, SETUP_FILE) : null;
  const now = () => new Date((ctx.now ?? Date.now)()).toISOString();

  /** @type {Saved|null} */
  let saved = null;
  /** @returns {Saved} */
  function load() {
    if (saved) return saved;
    try { saved = file ? JSON.parse(fs.readFileSync(file, 'utf8')) : null; } catch { saved = null; }
    if (!saved || typeof saved !== 'object') {
      saved = { seen: {}, hidden: null };
      // Already in use (an upgrade, or a folder carried over): no card for it.
      if (SETUP_HIDE_ON_EXISTING_INSTALL && (router.backends.size > 1 || count(() => deps.projects?.list()) > 0 || keyCount() > 0)) saved.hidden = now();
      store();
    }
    saved.seen ??= {};
    return saved;
  }
  function store() {
    if (!file || !saved) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(saved, null, 2));
      fs.renameSync(`${file}.tmp`, file);
    } catch { /* the card comes back next start; nothing else depends on it */ }
  }
  /** @param {() => *[]|undefined} fn */
  function count(fn) { try { return fn()?.length ?? 0; } catch { return 0; } }
  function keyCount() { try { return deps.keyCount?.() ?? 0; } catch { return 0; } }
  /** @param {'studio'|'agent'} what */
  function see(what) {
    const s = load();
    if (!s.seen[what]) { s.seen[what] = now(); store(); }
  }

  /** The checklist, worked out now. @returns {{hub: string|null, steps: Step[], done: number, total: number, hidden: boolean, complete: boolean}} */
  function checklist() {
    const s = load();
    const hub = router.hub();
    const hubBackend = hub ? router.backends.get(hub) : null;
    const hubLabel = hubBackend?.label || hub || 'the hub';
    const studios = (() => { try { return deps.studios?.snapshot() ?? []; } catch { return []; } })();
    if (hub && studios.some((x) => x.machine === hub)) see('studio');
    if ((router.clients?.list?.() ?? []).length) see('agent');
    const mcpOff = hub ? (() => { try { return deps.studioMcp?.()?.problem?.(hub) ?? null; } catch { return null; } })() : null;
    const projects = count(() => deps.projects?.list());
    const keys = keyCount();
    const playtests = router.playtestMachines();

    /** @type {Step[]} */
    const steps = [];
    const studioDone = Boolean(s.seen.studio) && !mcpOff;
    steps.push({
      id: 'studio', title: 'Open Roblox Studio', done: studioDone, optional: false,
      line: studioDone ? `Studio on ${hubLabel} answers.`
        : mcpOff ? `Studio's MCP server is off on ${hubLabel}. Turn it on.`
          : hubBackend?.state !== 'connected' ? `Open Studio on ${hubLabel}. Turn on Studio as MCP server in Assistant settings.`
            : `Open a place in Studio on ${hubLabel}.`,
      where: hub ? `#/devices/machine/${encodeURIComponent(hub)}` : null,
      agent: mcpOff ? `Call gateway_setup with action 'turn_on_studio_mcp' and machine '${hub}'.` : 'A person opens Studio; open_place opens a place once Studio answers.',
      ...(mcpOff && hub ? { action: { kind: /** @type {const} */ ('turnOnStudioMcp'), machine: hub, label: 'Turn on' } } : {}),
    });
    steps.push({
      id: 'agent', title: 'Connect an agent', done: Boolean(s.seen.agent), optional: false,
      line: s.seen.agent ? 'An agent has connected.' : 'Claude Code, Codex, Cursor or any MCP client.',
      where: '#/connect', agent: `Done: you are connected${deps.mcpUrl?.() ? ` at ${deps.mcpUrl()}` : ''}.`,
    });
    steps.push({
      id: 'playtests', title: 'Pick where playtests run', done: playtests.length > 0, optional: true,
      line: playtests.length ? `Playtests run on ${playtests.map((m) => router.backends.get(m)?.label || m).join(', ')}.` : 'Turn on Playtests here for a machine.',
      where: `#/settings/machine/${encodeURIComponent(hub ?? '')}`,
      agent: "A person turns on Playtests here (Settings › the machine). Until then open_test_copy and run_playtest refuse.",
    });
    steps.push({
      id: 'project', title: 'Add a Rojo project', done: projects > 0, optional: true,
      line: projects ? `${projects} project${projects === 1 ? '' : 's'} added.` : 'A game folder with a default.project.json.',
      where: '#/projects', agent: "rojo_project with action 'add', project_path (the .project.json on the hub) and start: true.",
    });
    steps.push({
      id: 'keys', title: 'Add an Open Cloud key', done: keys > 0, optional: true,
      line: keys ? `${keys} key${keys === 1 ? '' : 's'} added.` : 'For uploads. Make one at create.roblox.com.',
      where: '#/keys', agent: KEYS_AGENTS_MAY_ADD ? 'set_key with the key the user gives you (and a label). The key is never shown back.' : 'Only a person adds keys (Keys tab).',
    });
    steps.push({
      id: 'machines', title: 'Add another machine', done: router.backends.size > 1, optional: true,
      line: router.backends.size > 1 ? `${router.backends.size} machines.` : 'Pair its app with a code, or add it over SSH.',
      where: '#/add-machine', agent: "add_machine with an SSH address (user@host). Pairing by code needs a person: the code shows only in Add a machine › Code.",
    });
    const done = steps.filter((x) => x.done).length;
    return { hub, steps, done, total: steps.length, hidden: Boolean(s.hidden), complete: done === steps.length };
  }

  /** Hide or show the Get started card. @param {boolean} hidden */
  function setHidden(hidden) {
    const s = load();
    s.hidden = hidden ? now() : null;
    store();
    return checklist();
  }

  /** @param {string} machine */
  async function turnOnStudioMcp(machine) {
    const w = deps.studioMcp?.();
    if (!w) return { ok: false, error: "Studio's MCP switch isn't watched on this gateway." };
    if (!router.backends.has(machine)) return { ok: false, error: `No machine '${machine}' in the gateway.` };
    return w.turnOnByHand(machine);
  }

  /**
   * Adds an Open Cloud key for an agent (set_key, KEYS_AGENTS_MAY_ADD): on the
   * active account, as the Keys page's Add does, then checked with Roblox. The
   * answer and the Activity line name the key, never its value.
   * @param {{key?: *, label?: *, uses?: *}} input @param {string} [intent]
   */
  async function addKey(input, intent) {
    if (!KEYS_AGENTS_MAY_ADD) throw Object.assign(new Error('Agents may not add keys here (KEYS_AGENTS_MAY_ADD): the user adds it on the Keys page.'), { plain: true });
    const k = deps.keys?.();
    if (!k) throw Object.assign(new Error('This gateway has no Keys page to add to.'), { plain: true });
    const value = typeof input?.key === 'string' ? input.key.trim() : '';
    if (!value) throw Object.assign(new Error('Give the key in key.'), { plain: true });
    const uses = Array.isArray(input?.uses) ? input.uses.filter((/** @type {*} */ u) => ACCOUNTS_KEYS_USES.includes(u)) : [];
    const before = new Set((await k.list()).keys.map((x) => x.id));
    const out = await k.add({ label: typeof input?.label === 'string' ? input.label : '', value, uses }, { hub: true });
    const added = out.keys.find((x) => !before.has(x.id));
    if (!added) throw Object.assign(new Error('The key was not added.'), { plain: true });
    ctx.activity?.event({ type: 'keys', message: `Key ${added.label} added by set_key${intent ? `: ${intent}` : ''}` });
    return {
      added: { id: added.id, label: added.label, uses: added.uses, status: added.status, check: added.check, permissions: added.permissions },
      next: added.check?.ok ? 'Done. Uploads can use it.' : 'Added, but Roblox did not accept it yet: the user checks it on the Keys page.',
    };
  }

  /** @param {string} id @param {string} by */
  async function removeMachine(id, by) {
    if (!MACHINES_REMOVE) throw Object.assign(new Error('Removing machines is off (MACHINES_REMOVE).'), { status: 403, plain: true }); // not-a-rule: HTTP status
    const a = deps.adding?.();
    if (!a) throw Object.assign(new Error('This gateway cannot change its machines.'), { status: 409, plain: true }); // not-a-rule: HTTP status
    return a.registry.remove(id, { revoke: deps.revoke, by });
  }

  const tools = [
    {
      name: 'gateway_setup',
      description: "Setting up this gateway: the checklist a person sees on Devices (Studio, agents, where playtests run, Rojo projects, keys, more machines), each step with done, what to do next and whether an agent can do it. action 'turn_on_studio_mcp' with machine turns on Studio's MCP server for the account signed in there.",
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['status', 'turn_on_studio_mcp'], description: 'Default status.' },
          machine: { type: 'string', description: "For turn_on_studio_mcp: the machine's name." },
        },
        additionalProperties: false,
      },
      readOnly: false,
      /** @param {Record<string, *>} args */
      async handler(args) {
        see('agent');
        if (args?.action === 'turn_on_studio_mcp') {
          const out = await turnOnStudioMcp(String(args.machine ?? router.hub() ?? ''));
          return textResult(out.ok ? out.text : out.error, !out.ok);
        }
        const c = checklist();
        return textResult(JSON.stringify({
          hub: c.hub, done: `${c.done} of ${c.total}`,
          steps: c.steps.map(({ id, title, done, optional, line, agent }) => ({ id, title, done, ...(optional ? { optional } : {}), next: done ? undefined : line, agent: done ? undefined : agent })),
        }));
      },
    },
    {
      name: 'add_machine',
      description: "Add a Mac or Windows PC with Roblox Studio over SSH (user@host; the hub must already reach it with an SSH key). Checks the address, the OS and Studio first, like Add a machine › SSH. A machine without SSH is paired by a person instead (Add a machine › Code).",
      inputSchema: {
        type: 'object',
        properties: {
          address: { type: 'string', description: 'user@host, e.g. you@macbook.tailnet.ts.net or you@192.168.1.20.' },
          name: { type: 'string', description: 'Optional display name; the machine name is made from it (else from the host).' },
        },
        required: ['address'],
        additionalProperties: false,
      },
      readOnly: false,
      /** @param {Record<string, *>} args */
      async handler(args) {
        const a = deps.adding?.();
        if (!a) return textResult('This gateway cannot add machines.', true);
        try {
          const out = await a.ssh.add({ address: args?.address, name: args?.name });
          return textResult(JSON.stringify(out));
        } catch (e) { return textResult(e instanceof Error ? e.message : String(e), true); }
      },
    },
    {
      name: 'remove_machine',
      description: "Remove a machine from the gateway (never the hub). Its link stops and a machine paired by code loses its pairing; nothing on the machine itself changes, and its settings come back if it is added again under the same name. Only when the user asked.",
      inputSchema: {
        type: 'object',
        properties: { machine: { type: 'string', description: 'The machine name (list_devices).' } },
        required: ['machine'],
        additionalProperties: false,
      },
      readOnly: false,
      /** @param {Record<string, *>} args */
      async handler(args) {
        try { return textResult(JSON.stringify(await removeMachine(String(args?.machine ?? ''), 'remove_machine'))); } catch (e) { return textResult(e instanceof Error ? e.message : String(e), true); }
      },
    },
    {
      name: 'set_key',
      description: "Add an Open Cloud API key the user gave you (for uploads, place downloads and Publish). It goes on the Keys page like any key and is checked with Roblox; the answer says its permissions and never repeats the key. Only with a key the user handed you for this gateway.",
      inputSchema: {
        type: 'object',
        properties: {
          key: { type: 'string', description: 'The Open Cloud API key (create.roblox.com › Credentials).' },
          label: { type: 'string', description: "A name for it on the Keys page, e.g. 'Uploads'. Empty: Roblox's name for the key." },
          uses: { type: 'array', items: { type: 'string', enum: [...ACCOUNTS_KEYS_USES] }, description: 'What it may sign. Empty: everything its permissions allow.' },
        },
        required: ['key'],
        additionalProperties: false,
      },
      readOnly: false,
      /** @param {Record<string, *>} args @param {{intent?: string}} [callCtx] */
      async handler(args, callCtx) {
        try { return textResult(JSON.stringify(await addKey(args, callCtx?.intent))); } catch (e) { return textResult(e instanceof Error ? e.message : String(e), true); }
      },
    },
  ];

  return { name: 'setup', tools, checklist, setHidden, turnOnStudioMcp, removeMachine, addKey };
}
