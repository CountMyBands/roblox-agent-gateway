// @ts-check
// Which machines host Rojo projects and which may sync them. Pure: the rules,
// the machine names and the hub come in; nothing here assumes which machine
// is the hub. 'auto' is today's behaviour (v2 server.js:1031, rojoMachines =
// [hub]): the hub hosts, and a machine syncs where it may host. Anywhere else
// 'auto' syncs only a window the user picks himself on the dashboard (the
// project picker's Move here), never an agent's or a plugin's own sync
// (the user, 2026-12-06: Hollow Game into a Studio on Second PC). chooseLink picks
// how a project reaches a Studio on another machine (rojo.links.allowed).
import { quoted } from './text.js';

/** @typedef {import('../rules/registry.js').Registry} Registry */
/** @typedef {import('../rules/decision.js').DecisionInit} DecisionInit */

/** @param {Registry} rules @param {string} machine @param {string|null} hub */
export function mayHost(rules, machine, hub) {
  const v = rules.get('rojo.mayHost', { machine });
  return v === 'auto' ? machine === hub : v === 'yes';
}

/**
 * How Studios on a machine may sync (rojo.maySync): 'any' (agents, the plugin
 * panel and the dashboard), 'picked' (only a window the user picks on the
 * dashboard: 'dashboard', and 'auto' where the machine may not host), or 'none'.
 * @param {Registry} rules @param {string} machine @param {string|null} hub @returns {'any'|'picked'|'none'}
 */
export function syncAccess(rules, machine, hub) {
  const v = rules.get('rojo.maySync', { machine });
  if (v === 'yes') return 'any';
  if (v === 'no') return 'none';
  if (v === 'dashboard') return 'picked';
  return mayHost(rules, machine, hub) ? 'any' : 'picked';
}

/** Studios on this machine may sync on their own: agents' rojo_connect, the plugin panel. @param {Registry} rules @param {string} machine @param {string|null} hub */
export function maySync(rules, machine, hub) {
  return syncAccess(rules, machine, hub) === 'any';
}

/** A window the user picks on the dashboard may sync here (also where only he may). @param {Registry} rules @param {string} machine @param {string|null} hub */
export function mayPickSync(rules, machine, hub) {
  return syncAccess(rules, machine, hub) !== 'none';
}

/** Machine names joined for agent texts: 'win' or 'agent'. @param {string[]} ids */
const names = (ids) => ids.map(quoted).join(' or ') || 'none';

/**
 * Why a Studio on `machine` may not sync a project hosted on `host`, or null.
 * Checks rojo.maySync (picked: the user picked this window on the dashboard, which
 * a machine whose Studios sync only that way allows), then that the host still
 * may host (rojo.mayHost), then, across machines, that a link beyond this PC is
 * allowed (rojo.links.allowed).
 * @param {{rules: Registry, machines: string[], hub: string|null, machine: string, host: string, project: string, picked?: boolean}} o
 * @returns {DecisionInit|null}
 */
export function syncRefusal({ rules, machines, hub, machine, host, project, picked = false }) {
  const access = syncAccess(rules, machine, hub);
  if (access === 'none' || (access === 'picked' && !picked)) {
    return {
      rule: 'rojo.maySync', action: 'refuse', machine,
      summary: access === 'picked'
        ? `Refused Rojo sync of '${project}' on '${machine}': Studios there sync only a window the user picks on the dashboard`
        : `Refused Rojo sync of '${project}' on '${machine}': Studios there may not sync`,
      detail: { machine, project, syncMachines: names(machines.filter((m) => maySync(rules, m, hub))) },
    };
  }
  if (!mayHost(rules, host, hub)) {
    return {
      rule: 'rojo.mayHost', action: 'refuse', machine: host, summary: `Refused Rojo sync of '${project}': its host '${host}' may not host projects`,
      detail: { machine: host, project, hostMachines: names(machines.filter((m) => mayHost(rules, m, hub))) },
    };
  }
  const links = /** @type {string[]} */ (rules.get('rojo.links.allowed'));
  if (host !== machine && !links.some((l) => l !== 'thisPC')) {
    return {
      rule: 'rojo.links.allowed', action: 'refuse', machine, summary: `Refused Rojo sync of '${project}' from '${host}' to '${machine}': no link between machines is allowed`,
      detail: { machine, host, project, links: links.join(', ') || 'none' },
    };
  }
  return null;
}

/**
 * @typedef {'thisPC'|'sshTunnel'|'tailscale'|'lan'} RojoLink
 * @typedef {object} Reach  what can carry a project from the host to a machine now
 * @property {boolean} ssh            the machine is reached over SSH (a tunnel can ride on it)
 * @property {string|null} tailscale  the host's tailnet address, if it has one
 * @property {string|null} lan        the host's local network address, if it has one
 */

/**
 * The link a Studio on `machine` syncs a project hosted on `host` over: thisPC
 * on the same machine, else the first link in ROJO_LINKS_PREFERENCE that
 * rojo.links.allowed allows and `reach` can use. Returns {link, address?}
 * (address: what the server listens on for tailscale and lan), or {refusal}:
 * rule rojo.links.allowed when no link beyond this PC is allowed, else
 * constant ROJO_LINKS_PREFERENCE naming why each allowed one can't reach.
 * @param {{rules: Registry, host: string, machine: string, project: string, reach: Reach, order: readonly string[]}} o
 * @returns {{link: RojoLink, address?: string, refusal?: undefined}|{refusal: DecisionInit, link?: undefined}}
 */
export function chooseLink({ rules, host, machine, project, reach, order }) {
  if (host === machine) return { link: 'thisPC' };
  const allowed = /** @type {string[]} */ (rules.get('rojo.links.allowed'));
  const candidates = order.filter((l) => allowed.includes(l));
  if (!candidates.length) {
    return {
      refusal: {
        rule: 'rojo.links.allowed', action: 'refuse', machine, summary: `Refused Rojo sync of '${project}' from '${host}' to '${machine}': no link between machines is allowed`,
        detail: { machine, host, project, links: allowed.join(', ') || 'none' },
      },
    };
  }
  /** @type {string[]} */
  const why = [];
  for (const link of candidates) {
    if (link === 'sshTunnel') {
      if (reach.ssh) return { link };
      why.push(`sshTunnel: '${machine}' is not reached over SSH`);
    } else if (link === 'tailscale' || link === 'lan') {
      const address = reach[link];
      if (address) return { link, address };
      why.push(`${link}: '${host}' has no ${link === 'lan' ? 'local network' : 'tailnet'} address`);
    }
  }
  return {
    refusal: {
      constant: 'rojo.ROJO_LINKS_PREFERENCE', action: 'refuse', machine, summary: `Refused Rojo sync of '${project}' from '${host}' to '${machine}': no allowed link reaches it (${why.join('; ')})`,
      detail: { machine, host, project, links: candidates.join(', '), why: why.join('; ') },
    },
  };
}
