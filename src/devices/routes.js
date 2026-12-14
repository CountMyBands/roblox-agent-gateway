// @ts-check
// The one route picker of a paired device: the hub's addresses as the device
// link (client.js) dials them, best first (DEVICES_ROUTE_ORDER), and the
// http(s) origin each one gives the app's window and its own requests
// (app/shell.js). The link chooses which route it uses (it dials them in this
// order, moves up when a better one answers); the window does not probe on its
// own, it follows the route the link is on (client.hubOrigin()); before the
// link is up it has no hub address and shows what the link is doing.
import { DEVICES_LINK_PATH, DEVICES_ROUTE_ORDER } from '../constants/devices.js';
import { secureUrl, tlsFor } from './hubTls.js';

/**
 * @typedef {{kind: string, url: string}} Route
 * @typedef {{hubUrl: string, routes?: Route[], routesOrdered?: boolean, hubPin?: string|null, nextPort?: number|null}} RoutePairing
 *   the parts of a pairing (client.js Pairing) the routes come from
 */

const MAX_PORT = 65535; // not-a-rule: the largest TCP port

/** The hub's http(s) base from what the person typed or the hub showed. @param {string} url */
export function hubBase(url) {
  const u = new URL(/^[a-z]+:\/\//i.test(String(url).trim()) ? String(url).trim() : `http://${String(url).trim()}`);
  const protocol = u.protocol === 'wss:' || u.protocol === 'https:' ? 'https:' : 'http:';
  return `${protocol}//${u.host}`;
}

/** The link's ws(s) URL on a hub base. @param {string} base */
export const linkUrl = (base) => `${base.replace(/^http/, 'ws')}${DEVICES_LINK_PATH}`;

/** A TCP port number. @param {*} v @returns {v is number} */
export const validPort = (v) => Number.isInteger(v) && v > 0 && v <= MAX_PORT;

/** A hub base on another port, or null. @param {string} base @param {number} port */
export function withPort(base, port) {
  try { const u = new URL(base); u.port = String(port); return hubBase(u.href); } catch { return null; }
}

/** The port a ws(s)/http(s) URL names, or null. @param {string} url */
export function portOf(url) {
  try { const n = Number(new URL(url).port); return validPort(n) ? n : null; } catch { return null; }
}

/** A route kind's place in DEVICES_ROUTE_ORDER (lower is better; an unknown kind comes last). @param {string} kind */
export const routeRank = (kind) => { const i = DEVICES_ROUTE_ORDER.indexOf(kind); return i < 0 ? DEVICES_ROUTE_ORDER.length : i; };

/**
 * The routes to try, best first. A hub that orders them for this machine (routesOrdered: the devices.routes setting)
 * is followed exactly: its list, in its order, and nothing else, so a route the person left out is never dialled.
 * Otherwise (an older hub, or no routes named yet): the hub's by DEVICES_ROUTE_ORDER, then the paired address, and
 * that address on the port the hub said it moves to (nextPort). The same URL is listed once. @param {RoutePairing} p @returns {Route[]}
 */
export function routesOf(p) {
  const given = (p.routes ?? []).filter((r) => r && /^wss?:\/\//.test(String(r.url)));
  if (p.routesOrdered && given.length) return given.filter((r, i) => given.findIndex((x) => x.url === r.url) === i);
  const moved = validPort(p.nextPort) ? withPort(p.hubUrl, p.nextPort) : null;
  const manual = [{ kind: 'manual', url: linkUrl(p.hubUrl) }, ...(moved ? [{ kind: 'manual', url: linkUrl(moved) }] : [])];
  const all = [...given, ...manual].sort((a, b) => routeRank(a.kind) - routeRank(b.kind));
  return all.filter((r, i) => all.findIndex((x) => x.url === r.url) === i);
}

/**
 * The order the app dials its routes in when it (re)connects: the list's own order, except a route the route check has
 * just found answering above the one in use (client.js movingTo), which goes first so the move up lands on it. Never
 * the route that merely carried the link last: after a fallback that kept the link on a lower route at the next start
 * while a higher one worked again (after a hub restart every app stayed on Tailscale until its
 * next check; the order wins). @param {Route[]} list @param {string|null|undefined} first
 */
export function dialOrder(list, first) {
  const i = first ? list.findIndex((r) => r.url === first) : -1;
  return i > 0 ? [list[i], ...list.slice(0, i), ...list.slice(i + 1)] : list;
}

/** A usable route ({kind, url} with a ws(s) URL), cleaned to those two fields; else null. @param {*} r @returns {Route|null} */
const usable = (r) => (r && typeof r.url === 'string' && /^wss?:\/\//.test(r.url) ? { kind: String(r.kind ?? 'manual'), url: r.url } : null);

/**
 * The route list a device keeps after the hub names its routes (a welcome or a routes message), from the list it kept
 * before (saved) and the hub's (given). A route the device dialled before is never lost because one message left it
 * out (DEVICES_ROUTES_HOLD_UNFOUND: apps welcomed before the hub had published its Tailscale address kept a LAN-only
 * list, and a machine off the home network could not reach the hub after its next start):
 * - complete (a hub that marks its lists, DEVICES_ROUTES_HOLD_UNFOUND): the hub's list is the machine's whole list,
 *   in its order. An entry it can't find right now comes with no URL ({kind, url: null}), and the saved routes of that
 *   kind stand in its place. A route the hub leaves out entirely (the person took it off devices.routes) goes.
 * - not complete (an older hub, which leaves out a route it can't find right now): the hub's routes, then every saved
 *   route it did not name, in their saved order.
 * The same URL is listed once. @param {Route[]|null|undefined} saved @param {*} given @param {boolean} complete @returns {Route[]}
 */
export function mergeRoutes(saved, given, complete) {
  const kept = (saved ?? []).map(usable).filter((r) => r !== null);
  /** @type {Route[]} */
  const out = [];
  for (const r of Array.isArray(given) ? given : []) {
    const route = usable(r);
    if (route) out.push(route);
    else if (complete && r && typeof r.kind === 'string' && (r.url === null || r.url === undefined)) out.push(...kept.filter((k) => k.kind === r.kind));
  }
  if (!complete) out.push(...kept);
  return out.filter((r, i) => out.findIndex((x) => x.url === r.url) === i);
}

/**
 * The http(s) origin of a route (or any hub address) for the app's window and requests: https on the LAN when the
 * pairing keeps the hub's pin (DEVICES_LINK_TLS: the hub takes only TLS there), else as the address says.
 * @param {string} url @param {RoutePairing|null|undefined} p
 */
export function routeOrigin(url, p) {
  const base = hubBase(url);
  return tlsFor(base, p) ? secureUrl(base) : base;
}

/** The paired address as an origin: the window's address before the link has a route. @param {RoutePairing} p */
export const pairedOrigin = (p) => routeOrigin(p.hubUrl, p);
