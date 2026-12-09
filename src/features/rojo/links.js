// @ts-check
// How a project reaches a Studio on another machine (the rebuild plan
// §5.5), and the machinery each link needs:
//
//   thisPC     a Studio on the host itself: nothing to do.
//   sshTunnel  an `ssh -N -R` forward of the project's port over the
//              machine's own SSH link (tunnel.js), so the plugin there
//              connects to localhost:<port> as on the hub; the server stays
//              on loopback. The forward reaches Rojo only through a relay on
//              this PC's loopback that checks the holder's plugin secret
//              (ROJO_TUNNEL_SECRET_CHECK), so no other program on that
//              machine can read or change the project through it. For a project hosted on another machine the
//              forward runs the other way (`ssh -N -L` over the host's link),
//              to a Studio on the hub only (ROJO_REMOTE_HOST_LINKS).
//              A machine paired by code whose app offers tunnels (its hello's
//              tunnel.listen and tunnel.connect) gets the same tunnels over its
//              app's device link instead of ssh (tunnel.js createAppTunnel,
//              machines/linkTunnel.js), on whichever route that link is on; the
//              link keeps its name, sshTunnel, in rojo.links.allowed.
//   tailscale  Rojo stays on loopback; the gateway's relay (relay.js) listens
//              on this PC's tailnet address, on the project's port, and the
//              plugin is pointed at it (the project list's `host`). WireGuard
//              encrypts it.
//   lan        Encrypted (ROJO_LINKS_LAN_ENCRYPTED): the relay listens on this
//              PC's LAN address and speaks only TLS with the hub's certificate
//              (tls/hubCert.js). Only a machine paired by code syncs over it:
//              its gateway app listens on that machine's loopback at the
//              project's port (devices/rojoForward.js, `rojo.forwards` over
//              the device link) and carries each connection to the relay over
//              TLS pinned to the certificate, so the plugin there is pointed at
//              localhost. A machine reached over SSH is refused (its SSH tunnel
//              is the encrypted way).
//              Both relays let in only the plugin secret of the machine whose
//              window holds the lease (ROJO_LINKS_RELAY_KNOWN_MACHINES_ONLY),
//              so nobody else on the network can read the source tree.
//
// Which link is used: core/rojoAccess.js chooseLink (rojo.links.allowed, in
// ROJO_LINKS_PREFERENCE order). The gateway's plugin reads its project list
// only at its own localhost:ROJO_MANAGER_PORT, so that port is forwarded to
// this PC's plugin API (ROJO_LINKS_FORWARD_MANAGER_PORT) on every machine a
// tunnel reaches (over SSH or its app's link) whose Studios may sync, on their
// own or only as picked on the dashboard, so the plugin can always ask.
//
// The leases (core/rojoLease.js) say what is needed: reconcile() starts the
// tunnels and relays and sets the addresses the current leases need, and
// stops the rest, so a tunnel or relay goes when no lease needs it.
import { chooseLink, mayPickSync } from '../../core/rojoAccess.js';
import { createAppTunnel, createTunnel } from './tunnel.js';
import { createRelay } from './relay.js';
import {
  ROJO_LINKS_FORWARD_MANAGER_PORT, ROJO_LINKS_LAN_ENCRYPTED, ROJO_LINKS_PREFERENCE, ROJO_LINKS_RELAY_KNOWN_MACHINES_ONLY, ROJO_MANAGER_PORT,
  ROJO_REMOTE_HOST_LINKS, ROJO_SERVE_ADDRESS, ROJO_TUNNEL_SECRET_CHECK, ROJO_TUNNEL_UP_WAIT_MS, ROJO_WAIT_RUNNING_POLL_MS,
} from '../../constants/rojo.js';
import { errorText } from '../../core/text.js';

const UNAUTHORIZED = 401; // not-a-rule: HTTP status
const FORBIDDEN = 403; // not-a-rule: HTTP status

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
 * @property {string} machine      whose SSH link (or app's device link) carries it (the Studio's machine for R, the project's host for L)
 * @property {string} holder       the machine whose Studio needs it
 * @property {'R'|'L'} direction   R: the machine reaches this PC; L: this PC reaches the machine
 * @property {number} port         on this PC
 * @property {number} remotePort   on the machine
 * @property {number|null} projectPort  the project's port it carries; null for the project list
 * @property {string} what
 * @property {string} [guard]      the project whose secret-checking relay it must point at (ROJO_TUNNEL_SECRET_CHECK); port is then the relay's
 */

/**
 * @param {{
 *   rules: import('../../rules/registry.js').Registry, activity: import('../../core/activity.js').Activity,
 *   router: {backends: Map<string, *>, hub?: () => string|null, enabled?: () => {id: string}[]}, projects: Projects, now: () => number, sleep: (ms: number) => Promise<void>,
 *   managerPort: number|null, spawn?: import('./tunnel.js').Spawn, addresses: () => HubAddresses,
 *   machineOf?: (secret: unknown) => Promise<string|null>, holderOf?: (project: string) => string|null, guestsOf?: (project: string) => string[],
 *   relay?: (o: import('./relay.js').RelayOptions) => import('./relay.js').Relay,
 *   devices?: {call: (machine: string, method: string, params?: *) => Promise<*>, describe?: (machine: string) => {connected: boolean, connectedAt?: string},
 *     canTunnel?: (machine: string) => boolean, tunnel?: (machine: string, o: *) => import('../../machines/linkTunnel.js').LinkTunnel}|null,
 *   hubCert?: import('../../tls/hubCert.js').HubCertSource|null,
 * }} o  managerPort: this PC's plugin API port (null: none, so no manager tunnel); machineOf: the machine a plugin
 *   secret names (pluginSecrets.js); holderOf: the machine whose window holds a project's lease now; guestsOf: the
 *   machines whose test copies are syncing it once now (TEST_COPIES_ROJO_SYNC); relay: makes the
 *   Tailscale/LAN relays (default relay.js; tests pass fakes or a loopback one); devices: the device link, to tell a
 *   machine paired by code which ports to carry (rojo.forwards), and its tunnels when its app offers them (canTunnel,
 *   tunnel); hubCert: the certificate the LAN relay serves
 */
export function createLinks({ rules, activity, router, projects, now, sleep, managerPort, spawn, addresses, machineOf, holderOf, guestsOf = () => [], relay = createRelay, devices = null, hubCert = null }) {
  /** @type {Map<string, {key: string, tunnel: Tunnel, spec: TunnelSpec}>} machine|remotePort → the tunnel */
  const tunnels = new Map();
  /** @type {Map<string, {key: string, relay: import('./relay.js').Relay, ready: Promise<{error?: string}>, refused: Set<string>}>} project → its relay */
  const relays = new Map();
  /** @type {Map<string, {key: string, session: string, done: Promise<{error?: string}>}>} machine paired by code → the LAN forwards last sent to its app */
  const forwards = new Map();
  /** @type {Map<string, {key: string, relay: import('./relay.js').Relay, ready: Promise<{error?: string}>, refused: Set<string>}>} project → the loopback relay its SSH tunnels point at (ROJO_TUNNEL_SECRET_CHECK) */
  const guards = new Map();
  /** The leases last reconciled: a guard that comes up starts its tunnel with them. @type {Entry[]} */
  let lastEntries = [];
  let stopped = false;

  /**
   * Who a project's relay lets through: a plugin secret naming a machine in
   * the gateway (else unauthorized), and that machine's window must hold the lease, or a test copy there be syncing it
   * once now (TEST_COPIES_ROJO_SYNC; else forbidden).
   * @param {string} project @returns {import('./relay.js').Check}
   */
  const relayCheck = (project) => async (secret) => {
    if (!ROJO_LINKS_RELAY_KNOWN_MACHINES_ONLY) return { ok: true };
    const machine = machineOf ? await machineOf(secret) : null;
    if (!machine) return { ok: false, status: UNAUTHORIZED, why: secret ? 'Unknown plugin secret: install the gateway\'s plugin on this machine again.' : 'No plugin secret: only the gateway\'s plugin on a machine in the gateway may sync.' };
    const holder = holderOf?.(project) ?? null;
    if (holder !== machine && !guestsOf(project).includes(machine)) return { ok: false, status: FORBIDDEN, why: `'${machine}' does not hold this project's sync${holder ? ` ('${holder}' does)` : ''}.` };
    return { ok: true };
  };

  /**
   * The relay for a project's Tailscale or LAN lease, or (link sshTunnel) the loopback one its SSH tunnels point at.
   * @param {Project} p @param {string} address @param {string} link @param {number} [port] where it listens (0: any free port)
   */
  function startRelay(p, address, link, port = p.port) {
    /** @type {Set<string>} */
    const refused = new Set();
    const r = relay({
      address, port, targetPort: p.port, check: relayCheck(p.id),
      // The LAN only ever over TLS with the hub's certificate (ROJO_LINKS_LAN_ENCRYPTED); no certificate, no relay.
      ...(link === 'lan' && ROJO_LINKS_LAN_ENCRYPTED ? { tls: async () => (hubCert ? hubCert.ensure() : null) } : {}),
      log: (message) => activity.event({ type: 'rojo', message: `${p.name}: ${message}` }),
      onRefuse: ({ status, why, method, path, websocket }) => {
        const kind = `${status}|${websocket}`;
        if (refused.has(kind)) return;
        refused.add(kind);
        activity.decide({
          constant: 'rojo.ROJO_LINKS_RELAY_KNOWN_MACHINES_ONLY', action: 'refuse',
          summary: `Refused a ${websocket ? 'WebSocket' : 'request'} to ${p.name} on ${link === 'sshTunnel' ? 'its SSH tunnel' : `${address}:${p.port}`} (${link}): ${why}`,
          detail: { project: p.id, link, status, request: `${method} ${path}` },
        });
      },
    });
    const ready = r.start();
    void ready.then((out) => {
      if (link === 'sshTunnel') {
        activity.event({ type: 'rojo', message: out.error ? `could not open ${p.name}'s secret check for its SSH tunnel: ${out.error}` : `${p.name}'s SSH tunnel reaches Rojo only through the gateway's secret check (127.0.0.1:${r.address()?.port}), for the machine syncing it only` });
        return;
      }
      activity.event({ type: 'rojo', message: out.error ? `could not open ${p.name}'s ${link} relay: ${out.error}` : `${p.name} offered on ${address}:${p.port} (${link}${link === 'lan' && ROJO_LINKS_LAN_ENCRYPTED ? ', encrypted' : ''}) through the gateway's relay, to the machine syncing it only` });
    });
    return { relay: r, ready, refused };
  }

  /** The machine's ssh transport, when it is reached over SSH. @param {string} machine */
  function sshOf(machine) {
    const b = router.backends.get(machine);
    const transport = b?.machine?.transport;
    const args = transport?.args ?? [];
    return b?.remote && SSH.test(String(transport?.command ?? '')) && args.length >= MIN_SSH_ARGS ? transport : null;
  }

  /** Whether a machine is paired by code (its gateway app carries the encrypted LAN sync). @param {string} machine */
  const pairedByCode = (machine) => router.backends.get(machine)?.machine?.transport?.kind === 'device';

  /**
   * Whether a tunnel to this machine rides its app's device link: a machine paired by code (never one reached over
   * SSH, which keeps its ssh tunnel) whose app offers tunnels. An older app does not: no tunnel, as before.
   * @param {string} machine
   */
  const viaApp = (machine) => !sshOf(machine) && pairedByCode(machine) && typeof devices?.tunnel === 'function' && devices.canTunnel?.(machine) === true;

  /** Whether a tunnel (link sshTunnel) can reach this machine: over its SSH link, or through its paired app. @param {string} machine */
  const canTunnel = (machine) => Boolean(sshOf(machine)) || viaApp(machine);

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
      // From another host: only a tunnel (over SSH or the host's app), only to the hub.
      const reach = { ssh: machine === hubId && canTunnel(host), tailscale: null, lan: null };
      const out = chooseLink({ rules, host, machine, project: project.name, reach, order: ROJO_LINKS_PREFERENCE.filter((l) => ROJO_REMOTE_HOST_LINKS.includes(l)) });
      if (!out.refusal || out.refusal.rule) return out;
      const why = machine !== hubId ? `'${machine}' is not the hub '${hubId}'` : `'${host}' is not reached over SSH or through an app that carries tunnels`;
      return {
        refusal: {
          constant: 'rojo.ROJO_REMOTE_HOST_LINKS', action: 'refuse', machine,
          summary: `Refused Rojo sync of '${project.name}' from '${host}' to '${machine}': a project hosted on '${host}' reaches only '${host}' and the hub '${hubId}' over an SSH tunnel (${why})`,
          detail: { machine, host, hub: hubId, project: project.name, why },
        },
      };
    }
    const a = hub();
    const out = chooseLink({ rules, host, machine, project: project.name, reach: { ssh: canTunnel(machine), tailscale: a.tailscale, lan: a.lan }, order: ROJO_LINKS_PREFERENCE });
    // The LAN is encrypted by the gateway app on a machine paired by code; anything else would be plain HTTP, so it is refused.
    if (out.link === 'lan' && ROJO_LINKS_LAN_ENCRYPTED && !pairedByCode(machine)) {
      const why = sshOf(machine) ? `'${machine}' is reached over SSH, whose tunnel is the encrypted way there` : `'${machine}' runs no gateway app to carry it`;
      return {
        refusal: {
          constant: 'rojo.ROJO_LINKS_LAN_ENCRYPTED', action: 'refuse', machine,
          summary: `Refused Rojo sync of '${project.name}' from '${host}' to '${machine}' over the LAN: LAN sync is encrypted only through the gateway app on a machine paired by code (${why})`,
          detail: { machine, host, project: project.name, why },
        },
      };
    }
    return out;
  }

  /** @param {string} machine @param {'R'|'L'} direction @param {number} remotePort */
  const keyOf = (machine, direction, remotePort) => `${machine}|${direction}|${remotePort}`;

  /**
   * The tunnels the leases need: the project's port for each sshTunnel lease
   * (from this PC to the Studio's machine, or from a remote host to this PC),
   * and the plugin API's port for every sync on an SSH machine, also for
   * every SSH machine that may sync while the gateway's plugin is on. A test
   * copy's one-time sync (the entry's `also`, TEST_COPIES_ROJO_SYNC) needs the same.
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
    for (const { project: id, holder: lease, also = [] } of entries) for (const holder of [lease, ...also]) {
      if (!holder) continue;
      const p = projects.find(id).project;
      const host = p ? projects.hostOf(p) : hubId;
      if (holder.link === 'sshTunnel' && p) {
        const what = `${p.name}'s port ${p.port}`;
        if (host === hubId || !host) {
          // The forward points at the project's secret check (ROJO_TUNNEL_SECRET_CHECK), never at Rojo itself.
          if (canTunnel(holder.machine)) out.set(keyOf(holder.machine, 'R', p.port), { machine: holder.machine, holder: holder.machine, direction: 'R', port: p.port, remotePort: p.port, projectPort: p.port, what, ...(ROJO_TUNNEL_SECRET_CHECK ? { guard: p.id } : {}) });
        } else if (canTunnel(host)) {
          out.set(keyOf(host, 'L', p.port), { machine: host, holder: holder.machine, direction: 'L', port: p.port, remotePort: p.port, projectPort: p.port, what });
        }
      }
      if (holder.machine !== hubId && canTunnel(holder.machine)) projectList(holder.machine);
    }
    for (const b of router.enabled?.() ?? []) if (b.id !== hubId && canTunnel(b.id) && mayPickSync(rules, b.id, hubId)) projectList(b.id);
    return out;
  }

  /** @param {TunnelSpec} spec */
  function startTunnel(spec) {
    const transport = /** @type {*} */ (sshOf(spec.machine));
    const common = {
      name: spec.machine, what: spec.what, port: spec.port, remotePort: spec.remotePort, direction: spec.direction,
      log: (/** @type {string} */ message) => activity.event({ type: 'rojo', machine: spec.machine, message }),
      onRetry: (/** @type {{delayMs: number, error: string|null}} */ { delayMs, error }) => activity.decide({
        constant: 'rojo.ROJO_TUNNEL_RETRY_MIN_MS', action: 'retry', machine: spec.machine,
        summary: `Retrying the Rojo tunnel for ${spec.what} to '${spec.machine}' in ${Math.round(delayMs / SECOND)} s${error ? ` (${error})` : ''}`,
        detail: { delayMs, error, port: spec.port, remotePort: spec.remotePort },
      }),
    };
    // A machine paired by code: the same tunnel over its app's device link (no ssh).
    const tunnel = transport ? createTunnel({ ...common, command: transport.command, args: transport.args ?? [], env: { ...process.env, ...(transport.env ?? {}) }, now, ...(spawn ? { spawn } : {}) })
      : createAppTunnel({ ...common, devices: /** @type {*} */ (devices) });
    tunnel.start();
    activity.event({ type: 'rojo', machine: spec.machine, message: `Rojo tunnel for ${spec.what} to '${spec.machine}' started${transport ? '' : " (over its app's link)"}` });
    return tunnel;
  }

  /** What identifies a tunnel's carrier and ports: a change restarts it. @param {TunnelSpec} spec */
  function tunnelId(spec) {
    const transport = sshOf(spec.machine);
    return JSON.stringify([transport ? transport.command : 'app', transport ? transport.args : null, spec.direction, spec.port, spec.remotePort]);
  }

  /**
   * Brings the tunnels and serve addresses in line with the leases: starts
   * what they need (also after a restart), stops what none needs, and puts a
   * project back on loopback once no Tailscale or LAN sync holds it.
   * @param {Entry[]} entries @returns {Promise<void>} once every serve address is set
   */
  function reconcile(entries) {
    if (stopped) return Promise.resolve();
    lastEntries = entries;
    const want = wanted(entries);
    /** @type {Set<string>} */
    const guarded = new Set();
    /** Secret checks still starting: the answer waits for them and the tunnels they start. @type {Promise<unknown>[]} */
    const pending = [];
    for (const [key, wantedSpec] of want) {
      let spec = wantedSpec;
      if (spec.guard) {
        // The tunnel points at the project's secret check: started first, then the tunnel with its port.
        guarded.add(spec.guard);
        const port = guardPort(spec.guard, pending);
        if (!port) {
          const current = tunnels.get(key);
          if (current) { current.tunnel.stop(); tunnels.delete(key); }
          continue;
        }
        spec = { ...spec, port };
      }
      const id = tunnelId(spec);
      const current = tunnels.get(key);
      if (current?.key === id) continue;
      current?.tunnel.stop();
      tunnels.set(key, { key: id, tunnel: startTunnel(spec), spec });
    }
    // Secret checks no tunnel needs any more go.
    for (const [id, { relay: r }] of guards) {
      if (guarded.has(id)) continue;
      guards.delete(id);
      void r.close();
    }
    for (const [key, { tunnel, spec }] of tunnels) {
      if (want.has(key)) continue;
      tunnel.stop();
      tunnels.delete(key);
      activity.event({ type: 'rojo', machine: spec.machine, message: `Rojo tunnel for ${spec.what} to '${spec.machine}' stopped: no sync there needs it` });
    }
    // Offered addresses: a Tailscale or LAN holder's address, through a relay to the loopback Rojo; else localhost.
    const a = hub();
    const hubId = router.hub?.() ?? null;
    const holders = new Map(entries.map((e) => [e.project, e.holder]));
    /** @type {Set<string>} */
    const relayed = new Set();
    const done = Promise.all(projects.ids().map(async (id) => {
      const found = projects.find(id);
      if (!found.project) return;
      const link = holders.get(id)?.link;
      const address = link === 'tailscale' || link === 'lan' ? a[link] : null;
      // A Tailscale or LAN holder whose address is gone keeps the last one; the sync fails visibly instead.
      if ((link === 'tailscale' || link === 'lan') && !address) { if (relays.has(id)) relayed.add(id); return; }
      const hosted = projects.hostOf(found.project);
      // Where the plugin connects: the tailnet relay itself, or for the encrypted LAN its own machine's loopback (the app carries it).
      const offered = link === 'lan' && ROJO_LINKS_LAN_ENCRYPTED ? null : address;
      if (address && link && (!hosted || hosted === hubId)) {
        relayed.add(id);
        const key = `${address}|${found.project.port}`;
        const current = relays.get(id);
        // A relay that could not listen (the port taken on that address) is tried again on the next pass or connect.
        if (current?.key !== key || current.relay.state() === 'failed') {
          if (current) void current.relay.close();
          relays.set(id, { key, ...startRelay(found.project, address, link) });
        }
        await relays.get(id)?.ready;
      }
      await projects.serveAt(found.project, offered);
    })).then(() => {}, (e) => { activity.event({ type: 'rojo', message: `could not set a Rojo address: ${e instanceof Error ? e.message : e}` }); })
      // The relays listen first, so each app's check of its new forwards reaches them.
      .then(() => { if (!stopped) sendForwards(entries, a); })
      .then(() => Promise.all(pending)).then(() => {});
    // Relays no Tailscale or LAN lease needs any more go.
    for (const [id, { relay: r }] of relays) {
      if (relayed.has(id)) continue;
      relays.delete(id);
      void r.close();
      activity.event({ type: 'rojo', message: `Rojo relay for ${projects.find(id).project?.name ?? id} closed: no sync over Tailscale or LAN needs it` });
    }
    return done;
  }

  /**
   * The loopback port of a project's secret check (ROJO_TUNNEL_SECRET_CHECK)
   * once it listens, else null: it is started (again, after a failure), and
   * the leases are reconciled once it listens, so its tunnels start then
   * (pending gets that promise).
   * @param {string} id @param {Promise<unknown>[]} pending @returns {number|null}
   */
  function guardPort(id, pending) {
    const found = projects.find(id);
    if (!found.project) return null;
    const key = String(found.project.port);
    let g = guards.get(id);
    if (g && (g.key !== key || g.relay.state() === 'failed' || g.relay.state() === 'closed')) {
      void g.relay.close();
      guards.delete(id);
      g = undefined;
    }
    if (!g) {
      g = { key, ...startRelay(found.project, ROJO_SERVE_ADDRESS, 'sshTunnel', 0) };
      guards.set(id, g);
      const mine = g;
      pending.push(mine.ready.then((out) => (!out.error && !stopped && guards.get(id) === mine ? reconcile(lastEntries) : undefined)));
      return null;
    }
    if (g.relay.state() === 'listening') return g.relay.address()?.port ?? null;
    pending.push(g.ready);
    return null;
  }

  /**
   * The ports each machine paired by code must carry to this PC's LAN relay
   * (ROJO_LINKS_LAN_ENCRYPTED): one per project its windows hold over the LAN.
   * @param {Entry[]} entries @param {HubAddresses} a @returns {Map<string, {port: number, host: string, relayPort: number}[]>}
   */
  function forwardsWanted(entries, a) {
    /** @type {Map<string, {port: number, host: string, relayPort: number}[]>} */
    const out = new Map();
    if (!ROJO_LINKS_LAN_ENCRYPTED || !a.lan) return out;
    const hubId = router.hub?.() ?? null;
    for (const { project: id, holder } of entries) {
      if (holder?.link !== 'lan' || !pairedByCode(holder.machine)) continue;
      const p = projects.find(id).project;
      const host = p ? projects.hostOf(p) : null;
      if (!p || (host && host !== hubId)) continue;
      out.set(holder.machine, [...(out.get(holder.machine) ?? []), { port: p.port, host: a.lan, relayPort: p.port }].sort((x, y) => x.port - y.port));
    }
    return out;
  }

  /**
   * Tells each machine paired by code the whole list of ports to carry, when
   * it changed or its app connected again (its connectedAt), and an empty
   * list once nothing there needs one. An app that is not connected now is
   * told when it is (the next pass). @param {Entry[]} entries @param {HubAddresses} a
   */
  function sendForwards(entries, a) {
    if (!devices) return;
    const want = forwardsWanted(entries, a);
    for (const machine of new Set([...want.keys(), ...forwards.keys()])) {
      const list = want.get(machine) ?? [];
      const key = JSON.stringify(list);
      const d = devices.describe?.(machine) ?? { connected: true, connectedAt: '' };
      if (!d.connected) continue;
      const session = String(d.connectedAt ?? '');
      const last = forwards.get(machine);
      if (last && last.key === key && last.session === session) continue;
      if (!last && !list.length) continue;
      /** @type {Promise<{error?: string}>} */
      const done = devices.call(machine, 'rojo.forwards', { forwards: list }).then((r) => {
        const bad = (Array.isArray(r?.forwards) ? r.forwards : []).filter((/** @type {*} */ f) => f?.error);
        return bad.length ? { error: bad.map((/** @type {*} */ f) => `port ${f.port}: ${f.error}`).join('; ') } : {};
      }, (e) => ({ error: errorText(e) }));
      const entry = { key, session, done };
      forwards.set(machine, entry);
      void done.then((out) => {
        if (forwards.get(machine) !== entry) return;
        if (out.error) {
          entry.key = ''; // tried again on the next pass
          activity.event({ type: 'rojo', machine, message: `'${machine}''s app could not carry Rojo over the LAN: ${out.error}` });
        } else if (!list.length) forwards.delete(machine);
        else activity.event({ type: 'rojo', machine, message: `'${machine}''s app carries ${list.length === 1 ? `port ${list[0].port}` : `ports ${list.map((f) => f.port).join(', ')}`} to this PC's LAN relay, encrypted` });
      });
    }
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
    if (choice.link === 'tailscale' || choice.link === 'lan') {
      const r = relays.get(project.id);
      const out = r ? await r.ready : { error: `this PC has no ${choice.link === 'lan' ? 'LAN' : 'tailnet'} address now` };
      if (out.error) return { error: `The gateway could not offer ${project.name} over ${choice.link === 'lan' ? 'the LAN' : 'Tailscale'}: ${out.error}.` };
      if (choice.link !== 'lan' || !ROJO_LINKS_LAN_ENCRYPTED) return {};
      // The encrypted LAN: the app on that machine must carry the port before Studio is pointed at its loopback.
      const d = devices?.describe?.(machine);
      const why = !devices ? 'this gateway has no device link'
        : d && !d.connected ? `'${machine}''s gateway app is not connected`
          : null;
      const carried = why ? { error: why } : await (forwards.get(machine)?.done ?? Promise.resolve({ error: `'${machine}''s app was not told to carry it` }));
      return carried.error ? { error: `The gateway could not carry ${project.name} to '${machine}' over the LAN, encrypted: ${carried.error}.` } : {};
    }
    const need = [...wanted(entries).entries()].filter(([, s]) => s.holder === machine && (s.projectPort === project.port || s.projectPort === null));
    // The project's secret check must listen too (its tunnel starts once it does).
    const guard = guards.get(project.id);
    if (guard) {
      const out = await guard.ready;
      if (out.error) return { error: `The gateway could not open ${project.name}'s secret check for its SSH tunnel: ${out.error}.` };
    }
    const deadline = now() + ROJO_TUNNEL_UP_WAIT_MS;
    for (;;) {
      const down = need.filter(([key]) => tunnels.get(key)?.tunnel.state() !== 'up');
      if (!down.length) return {};
      if (now() >= deadline) {
        const ssh = down.some(([, s]) => sshOf(s.machine));
        const why = down.map(([key, s]) => `${s.what}: ${tunnels.get(key)?.tunnel.error() ?? (sshOf(s.machine) ? 'ssh has not said it is up' : "the app has not said it listens")}`).join('; ');
        return { error: `The ${ssh ? 'SSH tunnel' : "tunnel over the app's link"} ${machine === router.hub?.() ? `from '${projects.hostOf(project)}'` : `to '${machine}'`} is not up after ${Math.round(ROJO_TUNNEL_UP_WAIT_MS / SECOND)} s (${why}). It keeps retrying; try rojo_connect again shortly.` };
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
    /** Every Tailscale/LAN relay: project, where it listens, its state. */
    relays: () => [...relays].map(([project, { key, relay: r }]) => ({ project, at: key.replace('|', ':'), state: r.state(), secure: r.secure?.() ?? false })),
    /** Every SSH tunnel's secret check (ROJO_TUNNEL_SECRET_CHECK): project, its loopback port, its state. */
    guards: () => [...guards].map(([project, { relay: r }]) => ({ project, port: r.address()?.port ?? null, state: r.state() })),
    /** The LAN forwards last sent to each machine paired by code. */
    forwards: () => [...forwards].map(([machine, { key }]) => ({ machine, forwards: key ? JSON.parse(key) : null })),
    /** The gateway is stopping: every tunnel and relay goes (the next gateway starts what its leases need). */
    stop() {
      stopped = true;
      for (const { tunnel } of tunnels.values()) tunnel.stop();
      tunnels.clear();
      for (const { relay: r } of relays.values()) void r.close();
      relays.clear();
      for (const { relay: r } of guards.values()) void r.close();
      guards.clear();
      // The apps keep their forwards (the relay they reach is gone); the next gateway sends each its list.
      forwards.clear();
    },
    start() { stopped = false; },
  };
}
