// @ts-check
// How a project reaches a Studio on another machine (docs/REBUILD-PLAN.md
// §5.5), and the machinery each link needs:
//
//   thisPC     a Studio on the host itself: nothing to do.
//   sshTunnel  an `ssh -N -R` forward of the project's port over the
//              machine's own SSH link (tunnel.js), so the plugin there
//              connects to localhost:<port> as on the hub; the server stays
//              on loopback. For a project hosted on another machine the
//              forward runs the other way (`ssh -N -L` over the host's link),
//              to a Studio on the hub only (ROJO_REMOTE_HOST_LINKS).
//   tailscale  the server listens on this PC's tailnet address and the
//   lan        plugin is pointed at it (the project list's `host`); LAN
//              exposes the source tree to the whole network.
//
// Which link is used: core/rojoAccess.js chooseLink (rojo.links.allowed, in
// ROJO_LINKS_PREFERENCE order). The Rojo Multiplex plugin reads its project
// list only at its own localhost:ROJO_MANAGER_PORT, so every sync on an SSH
// machine also forwards that port to this PC's plugin API
// (ROJO_LINKS_FORWARD_MANAGER_PORT); with the gateway's own plugin
// (ROJO_PLUGIN_MANAGED) it stays forwarded to every SSH machine whose Studios
// may sync, so that plugin can always ask.
//
// The leases (core/rojoLease.js) say what is needed: reconcile() starts the
// tunnels and sets the serve addresses the current leases need, and stops
// the rest, so a tunnel goes when no lease on its machine needs it.
import { chooseLink, maySync } from '../../core/rojoAccess.js';
import { createTunnel } from './tunnel.js';
import {
  ROJO_LINKS_FORWARD_MANAGER_PORT, ROJO_LINKS_PREFERENCE, ROJO_MANAGER_PORT, ROJO_PLUGIN_MANAGED, ROJO_REMOTE_HOST_LINKS, ROJO_TUNNEL_UP_WAIT_MS,
  ROJO_WAIT_RUNNING_POLL_MS,
} from '../../constants/rojo.js';

const SSH = /(^|[\\/])ssh(\.exe)?$/i;
const MIN_SSH_ARGS = 2; // not-a-rule: a destination plus the remote command
const SECOND = 1000;

/**
 * @typedef {import('../../core/rojoAccess.js').RojoLink} RojoLink
 * @typedef {import('../../core/rojoLease.js').Entry} Entry
 * @typedef {import('./projects.js').Projects} Projects
 * @typedef {import('./projects.js').Project} Project
 * @typedef {import('./tunnel.js').Tunnel} Tunnel
 * @typedef {import('./adapters.js').HubAddresses} HubAddresses
 * @typedef {{link: RojoLink, address?: string}} Choice
 * @typedef {object} TunnelSpec
 * @property {string} machine      whose SSH link carries it (the Studio's machine for R, the project's host for L)
 * @property {string} holder       the machine whose Studio needs it
 * @property {'R'|'L'} direction   R: the machine reaches this PC; L: this PC reaches the machine
 * @property {number} port         on this PC
 * @property {number} remotePort   on the machine
 * @property {number|null} projectPort  the project's port it carries; null for the project list
 * @property {string} what
 */

/**
 * @param {{
 *   rules: import('../../rules/registry.js').Registry, activity: import('../../core/activity.js').Activity,
 *   router: {backends: Map<string, *>, hub?: () => string|null, enabled?: () => {id: string}[]}, projects: Projects, now: () => number, sleep: (ms: number) => Promise<void>,
 *   managerPort: number|null, spawn?: import('./tunnel.js').Spawn, addresses: () => HubAddresses,
 * }} o  managerPort: this PC's plugin API port (null: none, so no manager tunnel)
 */
export function createLinks({ rules, activity, router, projects, now, sleep, managerPort, spawn, addresses }) {
  /** @type {Map<string, {key: string, tunnel: Tunnel, spec: TunnelSpec}>} machine|remotePort → the tunnel */
  const tunnels = new Map();
  let stopped = false;

  /** The machine's ssh transport, when it is reached over SSH. @param {string} machine */
  function sshOf(machine) {
    const b = router.backends.get(machine);
    const transport = b?.machine?.transport;
    const args = transport?.args ?? [];
    return b?.remote && SSH.test(String(transport?.command ?? '')) && args.length >= MIN_SSH_ARGS ? transport : null;
  }

  /** @returns {HubAddresses} */
  function hub() {
    try { return addresses(); } catch { return { tailscale: null, lan: null }; }
  }

  /**
   * The link a project hosted on `host` reaches a Studio on `machine` over,
   * or why none can. A project hosted on another machine reaches only the hub,
   * over an SSH tunnel on the host's link (ROJO_REMOTE_HOST_LINKS).
   * @param {Project} project @param {string} host @param {string} machine
   * @returns {{link: import('../../core/rojoAccess.js').RojoLink, address?: string, refusal?: undefined}|{refusal: import('../../rules/decision.js').DecisionInit, link?: undefined}}
   */
  function choose(project, host, machine) {
    const hubId = router.hub?.() ?? null;
    if (host !== machine && hubId && host !== hubId) {
      // From another host: only an SSH tunnel, only to the hub.
      const reach = { ssh: machine === hubId && Boolean(sshOf(host)), tailscale: null, lan: null };
      const out = chooseLink({ rules, host, machine, project: project.name, reach, order: ROJO_LINKS_PREFERENCE.filter((l) => ROJO_REMOTE_HOST_LINKS.includes(l)) });
      if (!out.refusal || out.refusal.rule) return out;
      const why = machine !== hubId ? `'${machine}' is not the hub '${hubId}'` : `'${host}' is not reached over SSH`;
      return {
        refusal: {
          constant: 'rojo.ROJO_REMOTE_HOST_LINKS', action: 'refuse', machine,
          summary: `Refused Rojo sync of '${project.name}' from '${host}' to '${machine}': a project hosted on '${host}' reaches only '${host}' and the hub '${hubId}' over an SSH tunnel (${why})`,
          detail: { machine, host, hub: hubId, project: project.name, why },
        },
      };
    }
    const a = hub();
    return chooseLink({ rules, host, machine, project: project.name, reach: { ssh: Boolean(sshOf(machine)), tailscale: a.tailscale, lan: a.lan }, order: ROJO_LINKS_PREFERENCE });
  }

  /** @param {string} machine @param {'R'|'L'} direction @param {number} remotePort */
  const keyOf = (machine, direction, remotePort) => `${machine}|${direction}|${remotePort}`;

  /**
   * The tunnels the leases need: the project's port for each sshTunnel lease
   * (from this PC to the Studio's machine, or from a remote host to this PC),
   * and the plugin API's port for every sync on an SSH machine, also for
   * every SSH machine that may sync while the gateway's plugin is on.
   * @param {Entry[]} entries @returns {Map<string, TunnelSpec>}
   */
  function wanted(entries) {
    /** @type {Map<string, TunnelSpec>} */
    const out = new Map();
    const hubId = router.hub?.() ?? null;
    /** @param {string} machine */
    const projectList = (machine) => {
      if (!ROJO_LINKS_FORWARD_MANAGER_PORT || managerPort === null) return;
      out.set(keyOf(machine, 'R', ROJO_MANAGER_PORT), { machine, holder: machine, direction: 'R', port: managerPort, remotePort: ROJO_MANAGER_PORT, projectPort: null, what: 'the Rojo project list' });
    };
    for (const { project: id, holder } of entries) {
      if (!holder) continue;
      const p = projects.find(id).project;
      const host = p ? projects.hostOf(p) : hubId;
      if (holder.link === 'sshTunnel' && p) {
        const what = `${p.name}'s port ${p.port}`;
        if (host === hubId || !host) {
          if (sshOf(holder.machine)) out.set(keyOf(holder.machine, 'R', p.port), { machine: holder.machine, holder: holder.machine, direction: 'R', port: p.port, remotePort: p.port, projectPort: p.port, what });
        } else if (sshOf(host)) {
          out.set(keyOf(host, 'L', p.port), { machine: host, holder: holder.machine, direction: 'L', port: p.port, remotePort: p.port, projectPort: p.port, what });
        }
      }
      if (holder.machine !== hubId && sshOf(holder.machine)) projectList(holder.machine);
    }
    if (ROJO_PLUGIN_MANAGED) {
      for (const b of router.enabled?.() ?? []) if (b.id !== hubId && sshOf(b.id) && maySync(rules, b.id, hubId)) projectList(b.id);
    }
    return out;
  }

  /** @param {TunnelSpec} spec */
  function startTunnel(spec) {
    const transport = /** @type {*} */ (sshOf(spec.machine));
    const tunnel = createTunnel({
      name: spec.machine, what: spec.what, command: transport.command, args: transport.args ?? [], port: spec.port, remotePort: spec.remotePort, direction: spec.direction,
      env: { ...process.env, ...(transport.env ?? {}) }, now, ...(spawn ? { spawn } : {}),
      log: (message) => activity.event({ type: 'rojo', machine: spec.machine, message }),
      onRetry: ({ delayMs, error }) => activity.decide({
        constant: 'rojo.ROJO_TUNNEL_RETRY_MIN_MS', action: 'retry', machine: spec.machine,
        summary: `Retrying the Rojo tunnel for ${spec.what} to '${spec.machine}' in ${Math.round(delayMs / SECOND)} s${error ? ` (${error})` : ''}`,
        detail: { delayMs, error, port: spec.port, remotePort: spec.remotePort },
      }),
    });
    tunnel.start();
    activity.event({ type: 'rojo', machine: spec.machine, message: `Rojo tunnel for ${spec.what} to '${spec.machine}' started` });
    return tunnel;
  }

  /**
   * Brings the tunnels and serve addresses in line with the leases: starts
   * what they need (also after a restart), stops what none needs, and puts a
   * project back on loopback once no Tailscale or LAN sync holds it.
   * @param {Entry[]} entries @returns {Promise<void>} once every serve address is set
   */
  function reconcile(entries) {
    if (stopped) return Promise.resolve();
    const want = wanted(entries);
    for (const [key, spec] of want) {
      const transport = sshOf(spec.machine);
      const id = JSON.stringify([transport?.command, transport?.args, spec.direction, spec.port, spec.remotePort]);
      const current = tunnels.get(key);
      if (current?.key === id) continue;
      current?.tunnel.stop();
      tunnels.set(key, { key: id, tunnel: startTunnel(spec), spec });
    }
    for (const [key, { tunnel, spec }] of tunnels) {
      if (want.has(key)) continue;
      tunnel.stop();
      tunnels.delete(key);
      activity.event({ type: 'rojo', machine: spec.machine, message: `Rojo tunnel for ${spec.what} to '${spec.machine}' stopped: no sync there needs it` });
    }
    // Serve addresses: a Tailscale or LAN holder's address, else loopback.
    const a = hub();
    const holders = new Map(entries.map((e) => [e.project, e.holder]));
    return Promise.all(projects.ids().map(async (id) => {
      const found = projects.find(id);
      if (!found.project) return;
      const link = holders.get(id)?.link;
      const address = link === 'tailscale' || link === 'lan' ? a[link] : null;
      // A Tailscale or LAN holder whose address is gone keeps the last one; the sync fails visibly instead.
      if ((link === 'tailscale' || link === 'lan') && !address) return;
      await projects.serveAt(found.project, address);
    })).then(() => {}, (e) => { activity.event({ type: 'rojo', message: `could not set a Rojo serve address: ${e instanceof Error ? e.message : e}` }); });
  }

  /**
   * Readies a link for a connect that already holds its lease: the serve
   * address (Tailscale, LAN, back to loopback) and, over SSH, the tunnels,
   * waiting up to ROJO_TUNNEL_UP_WAIT_MS for them to come up.
   * @param {{project: Project, machine: string, choice: Choice, entries: Entry[]}} o
   * @returns {Promise<{error?: string}>}
   */
  async function prepare({ project, machine, choice, entries }) {
    await reconcile(entries);
    if (choice.link === 'thisPC') return {};
    const need = [...wanted(entries).entries()].filter(([, s]) => s.holder === machine && (s.projectPort === project.port || s.projectPort === null));
    const deadline = now() + ROJO_TUNNEL_UP_WAIT_MS;
    for (;;) {
      const down = need.filter(([key]) => tunnels.get(key)?.tunnel.state() !== 'up');
      if (!down.length) return {};
      if (now() >= deadline) {
        const why = down.map(([key, s]) => `${s.what}: ${tunnels.get(key)?.tunnel.error() ?? 'ssh has not said it is up'}`).join('; ');
        return { error: `The SSH tunnel ${machine === router.hub?.() ? `from '${projects.hostOf(project)}'` : `to '${machine}'`} is not up after ${Math.round(ROJO_TUNNEL_UP_WAIT_MS / SECOND)} s (${why}). It keeps retrying; try rojo_connect again shortly.` };
      }
      await sleep(ROJO_WAIT_RUNNING_POLL_MS);
    }
  }

  /**
   * The tunnel carrying a project's port to a Studio on `machine`, for the
   * map: {state, error?}, or null.
   * @param {string} machine the Studio's machine @param {number} port the project's port
   */
  function tunnelState(machine, port) {
    const t = [...tunnels.values()].find(({ spec }) => spec.holder === machine && spec.projectPort === port)?.tunnel;
    return t ? { state: t.state(), ...(t.error() && t.state() !== 'up' ? { error: t.error() } : {}) } : null;
  }

  return {
    choose, reconcile, prepare, tunnelState,
    /** Every tunnel, for diagnostics and tests. */
    list: () => [...tunnels.values()].map(({ tunnel, spec }) => ({ machine: spec.machine, what: spec.what, ...tunnel.summary() })),
    /** The gateway is stopping: every tunnel goes (the next gateway starts what its leases need). */
    stop() {
      stopped = true;
      for (const { tunnel } of tunnels.values()) tunnel.stop();
      tunnels.clear();
    },
    start() { stopped = false; },
  };
}
