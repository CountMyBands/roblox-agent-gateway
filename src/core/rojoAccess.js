// @ts-check
// Which machines host Rojo projects and which may sync them. Pure: the rules,
// the machine names and the hub come in; nothing here assumes which machine
// is the hub. 'auto' hosts on the hub (v2 server.js:1031, rojoMachines =
// [hub]) and syncs on every machine: the user's hub Studio is preferred, else
// whichever Studio has the game open (ROJO_SYNC_PREFER_HUB_WINDOW). Only an
// explicit 'dashboard' keeps a machine to windows picked on the dashboard.
// chooseLink picks how a project reaches a Studio on another machine
// (rojo.links.allowed).
import { fill, quoted } from './text.js';
import { ROJO_SYNC_OWN_PLACES_ONLY_TEXT } from '../constants/rojo.js';

/** @typedef {import('../rules/registry.js').Registry} Registry */
/** @typedef {import('../rules/decision.js').DecisionInit} DecisionInit */

/** @param {Registry} rules @param {string} machine @param {string|null} hub */
export function mayHost(rules, machine, hub) {
  const v = rules.get('rojo.mayHost', { machine });
  return v === 'auto' ? machine === hub : v === 'yes';
}

/**
 * How Studios on a machine may sync (rojo.maySync): 'any' (agents, the plugin
 * panel and the dashboard: 'yes' and 'auto'), 'picked' (only a window picked on
 * the dashboard: 'dashboard'), or 'none'.
 * @param {Registry} rules @param {string} machine @param {string|null} hub @returns {'any'|'picked'|'none'}
 */
export function syncAccess(rules, machine, hub) {
  const v = rules.get('rojo.maySync', { machine });
  if (v === 'yes') return 'any';
  if (v === 'no') return 'none';
  if (v === 'dashboard') return 'picked';
  void hub;
  return 'any';
}

/** Studios on this machine may sync on their own: agents' rojo_connect, the plugin panel. @param {Registry} rules @param {string} machine @param {string|null} hub */
export function maySync(rules, machine, hub) {
  return syncAccess(rules, machine, hub) === 'any';
}

/** A window the user picks on the dashboard may sync here (also where only they may). @param {Registry} rules @param {string} machine @param {string|null} hub */
export function mayPickSync(rules, machine, hub) {
  return syncAccess(rules, machine, hub) !== 'none';
}

/**
 * rojo.syncOrder: the machines whose Studios may sync, in the order a sync (and an edit) tries them. The setting's
 * list first, in its order; machines left off it after, in the given machine order. Empty (the default): the hub,
 * then the rest.
 * @param {Registry} rules @param {string[]} machines enabled machines, in machine order @param {string|null} hub
 * @returns {string[]}
 */
export function syncOrder(rules, machines, hub) {
  const may = machines.filter((m) => maySync(rules, m, hub));
  const listed = /** @type {string[]} */ (rules.get('rojo.syncOrder') ?? []);
  const base = listed.length ? listed : (hub ? [hub] : []);
  const rank = (/** @type {string} */ m) => (base.includes(m) ? base.indexOf(m) : base.length + may.indexOf(m));
  return [...may].sort((a, b) => rank(a) - rank(b));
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
 * @typedef {'thisPC'|'appTunnel'|'tailscale'|'lan'} RojoLink
 * @typedef {object} Reach  what can carry a project from the host to a machine now
 * @property {boolean} tunnel         a tunnel reaches the machine through its paired app (link appTunnel)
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
    if (link === 'appTunnel') {
      if (reach.tunnel) return { link };
      why.push(`appTunnel: '${machine}' runs no app that carries tunnels`);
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

/**
 * Whether a project may sync into a copy of a place: only one of the project's own places, its servePlaceIds (the
 * project's allowed-places setting, projects.publicProject(project).placeIds). A project with none, and a place that
 * is not one of them (0, a local file or unknown included), are refused. One check for every copy sync
 * (sync_test_copy, TEST_COPIES_ROJO_SYNC).
 * @param {{name: string, placeIds?: (number|string)[]|null}} project
 * @param {number|string|null|undefined} placeId the copy's source place
 * @param {string} [game] the copy's game, as the user knows it (default: "place <placeId>")
 * @returns {string|null} why not, or null
 */
export function placeRefusal(project, placeId, game) {
  const serves = (project.placeIds ?? []).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0);
  const id = Number(placeId);
  if (Number.isSafeInteger(id) && id > 0 && serves.includes(id)) return null;
  return fill(ROJO_SYNC_OWN_PLACES_ONLY_TEXT, {
    project: project.name,
    places: serves.length ? serves.join(', ') : 'no places',
    game: game || (placeId ? `place ${placeId}` : 'no published place'),
  });
}
