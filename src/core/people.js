// @ts-check
// Who may do what. A permission belongs to a person, and whoever uses a PC has their own permissions there, for its dashboard
// and for the agents on it. People come from Tailscale, where they are added once: this keeps no list of its own, only what
// each of them was given (PEOPLE_POWERS, all off to begin with) and who uses which PC.
//
// Who uses a PC is read from a request that PC sends the hub over Tailscale, which names the person signed in there (seen);
// the PC is never asked, so it cannot claim to be someone else's. The hub's own dashboard can also say it, or say that nobody
// in particular does (a PC that only runs tests). Such a PC has the older switches set for it alone (DEVICES_PERMISSIONS).
//
// Nobody gained or lost anything when this came: a PC paired before keeps its own switches until its person is known, the
// person then starts with exactly what that PC had, and a PC that had something else than its person stays as it was.
//
// Every check still asks the registry for an older permission (rules.get('devices.can...', {machine})); the registry asks here
// first (usePeople), so no check can be forgotten. Only the hub's dashboard changes any of it (api.js): no tool and no setting does.
import { createKeptValue } from './keptValue.js';
import { errorText, fill } from './text.js';
import { PEOPLE_LIST_KEEP_MS, PEOPLE_NOBODY_LOGIN, PEOPLE_OFF_TEXT, PEOPLE_POWERS, PEOPLE_REFUSED_TEXT, PEOPLE_SECRET_NAME } from '../constants/devices.js';

/**
 * @typedef {keyof typeof PEOPLE_POWERS} PersonPower
 * @typedef {{powers: PersonPower[], name?: string, byHand?: boolean}} KeptPerson  byHand: the hub's dashboard set its powers
 * @typedef {{login: string|null, byHand?: boolean}} KeptPc  login null: nobody in particular
 * @typedef {{people: Record<string, KeptPerson>, pcs: Record<string, KeptPc>, before: string[]}} Kept
 *   before: the PCs paired before permissions belonged to people, whose own switches still count until their person is known
 * @typedef {{login: string, name: string, powers: PersonPower[], pcs: string[], owner: boolean}} Person  owner: the one signed in on the hub
 */

const BAD_REQUEST = 400; // not-a-rule: HTTP status
const NOT_FOUND = 404; // not-a-rule: HTTP status
/** @param {string} message @param {number} status */
const statusError = (message, status) => Object.assign(new Error(message), { status, plain: true });
const POWERS = /** @type {PersonPower[]} */ (Object.keys(PEOPLE_POWERS));
/** Each older permission's power. @type {Map<string, PersonPower>} */
const POWER_OF = new Map(POWERS.flatMap((p) => PEOPLE_POWERS[p].covers.map((rule) => /** @type {[string, PersonPower]} */ ([rule, p]))));
/** @param {readonly string[]} a @param {readonly string[]} b */
const sameSet = (a, b) => a.length === b.length && a.every((x) => b.includes(x));
/** @param {string} login */
const shortName = (login) => login.split('@')[0] || login;

/**
 * @param {{rules: import('../rules/registry.js').Registry, secrets: import('../secrets/index.js').SecretStore, activity: import('./activity.js').Activity,
 *   router: Pick<import('./router.js').Router, 'backends'|'hub'|'resolveMachine'>, status?: (() => Promise<*>)|null, now?: () => number}} o
 *   status: Tailscale's own list (`tailscale status --json`), or null where it may not be asked
 */
export function createPeople({ rules, secrets, activity, router, status = null, now = Date.now }) {
  const kept = createKeptValue({
    secrets, name: PEOPLE_SECRET_NAME, empty: () => /** @type {Kept} */ ({ people: {}, pcs: {}, before: paired() }),
    unreadable: (why) => activity.event({ type: 'auth', message: `who may do what could not be read (${why}); paired PCs may do nothing that needs a permission until the gateway starts again` }),
  });
  /** @param {string} message */
  const say = (message) => activity.event({ type: 'auth', message });
  /** @param {string} id */
  const label = (id) => router.backends.get(id)?.label || id;
  function paired() { return [...router.backends.values()].filter((b) => b.machine?.transport?.kind === 'device').map((b) => b.id); }

  // A PC renamed at this start is known by its new id.
  const ready = kept.ready.then(async () => {
    if (kept.unread) return;
    const now = (/** @type {string} */ id) => router.resolveMachine(id, { any: true })?.id ?? id;
    const { pcs, before } = kept.value;
    if (![...Object.keys(pcs), ...before].some((id) => now(id) !== id)) return;
    await kept.edit((next) => {
      next.pcs = Object.fromEntries(Object.entries(next.pcs).map(([id, pc]) => [now(id), pc]));
      next.before = next.before.map(now);
    }).catch((e) => say(`who uses which PC could not be kept under its new name (${errorText(e)})`));
  });

  /** What a PC's own switches come to: its powers, or null when one covers only part of a power. @param {string} id @returns {PersonPower[]|null} */
  function ownPowers(id) {
    const own = rules.values.machines?.[id] ?? {};
    /** @type {PersonPower[]} */
    const out = [];
    for (const p of POWERS) {
      const on = PEOPLE_POWERS[p].covers.filter((rule) => own[rule] === true).length;
      if (on === PEOPLE_POWERS[p].covers.length) out.push(p);
      else if (on) return null;
    }
    return out;
  }

  /**
   * Puts a person on a PC. A person the hub never set starts with what that PC had, so the first PC brings its rights along.
   * @param {Kept} next @param {string} id @param {string} login @param {boolean} byHand
   */
  function join(next, id, login, byHand) {
    const person = next.people[login] ??= { powers: [] };
    const own = !next.pcs[id] && next.before.includes(id) ? ownPowers(id) : [];
    if (!person.byHand && !person.powers.length && own?.length) person.powers = own;
    next.pcs[id] = { login, ...(byHand ? { byHand } : {}) };
  }

  /** Whether a PC paired before may take its person's permissions without gaining or losing one. @param {string} id @param {string} login */
  function sameAsBefore(id, login) {
    const own = ownPowers(id);
    if (!own?.length) return false;
    const person = kept.value.people[login];
    return !person || (!person.byHand && !person.powers.length) || sameSet(person.powers, own);
  }

  /** The person who uses a PC, or null. @param {string} id */
  const loginOn = (id) => kept.value.pcs[id]?.login ?? null;
  /** @type {{at: number, people: Map<string, string>, owner: string|null, problem: string|null}|null} */
  let listed = null;
  /** @param {string} login */
  const nameOf = (login) => listed?.people.get(login) || kept.value.people[login]?.name || shortName(login);

  /** The people Tailscale knows: login → name. */
  async function list() {
    if (listed && now() - listed.at < PEOPLE_LIST_KEEP_MS) return listed;
    /** @type {Map<string, string>} */
    const people = new Map();
    let owner = null;
    let problem = null;
    try {
      const out = status ? await status() : null;
      if (!out) problem = 'Tailscale was not asked';
      for (const u of Object.values(out?.User ?? {})) {
        const login = String(u?.LoginName ?? '');
        if (login && login !== PEOPLE_NOBODY_LOGIN) people.set(login, String(u.DisplayName || shortName(login)));
      }
      owner = out?.User?.[String(out?.Self?.UserID)]?.LoginName ?? null;
    } catch (e) { problem = errorText(e); }
    // Tailscale not answering once does not empty the page.
    if (problem && listed) return { ...listed, problem };
    listed = { at: now(), people, owner: people.has(String(owner)) ? owner : null, problem };
    return listed;
  }

  /** @param {string} id */
  function checkPc(id) {
    if (!paired().includes(id)) throw statusError(id === router.hub() ? 'The main PC can always do everything.' : 'That PC is not on the list any more.', NOT_FOUND);
  }

  const people = {
    ready,

    // ---------------------------------------------------------------- what the registry asks (usePeople)

    /**
     * Whether the person who uses a PC has an older permission; undefined when its own switch says it (the hub, a PC nobody
     * in particular uses, a permission no power covers). @param {string} rule @param {string} id @returns {boolean|undefined}
     */
    has(rule, id) {
      const power = POWER_OF.get(rule);
      if (!power || id === router.hub()) return undefined;
      if (kept.unread) return false;
      const login = loginOn(id);
      return login ? kept.value.people[login]?.powers.includes(power) === true : undefined;
    },
    /** Which permission is off for whom; null when the PC's own switch refused. @param {string} rule @param {string} id */
    off(rule, id) {
      const power = POWER_OF.get(rule);
      const login = power && id !== router.hub() && !kept.unread ? loginOn(id) : null;
      return power && login ? fill(PEOPLE_OFF_TEXT, { power: PEOPLE_POWERS[power].title, name: nameOf(login), device: label(id) }) : null;
    },
    /** What someone refused is told. @param {string} rule @param {string} id */
    refusal(rule, id) { const off = people.off(rule, id); return off ? `${off}${PEOPLE_REFUSED_TEXT}` : null; },

    // ---------------------------------------------------------------- who uses a PC

    /**
     * A PC's request came in over Tailscale from this login. Never over what the hub's dashboard said.
     * @param {string} id @param {string} login
     */
    async seen(id, login) {
      await ready;
      const pc = kept.value.pcs[id];
      if (kept.unread || !login || login === PEOPLE_NOBODY_LOGIN || pc?.byHand || pc?.login === login || !paired().includes(id)) return;
      if (!pc && kept.value.before.includes(id) && !sameAsBefore(id, login)) return;
      await list();
      const name = nameOf(login);
      await kept.edit((next) => { join(next, id, login, false); next.people[login].name = name; });
      say(`${name} uses ${label(id)}${pc?.login ? ` now, not ${nameOf(pc.login)}` : ''}: it has their permissions`);
    },
    /** A PC is no longer paired: whoever pairs it next starts anew. @param {string} id */
    async forget(id) {
      await ready;
      if (kept.unread || (!kept.value.pcs[id] && !kept.value.before.includes(id))) return;
      await kept.edit((next) => { delete next.pcs[id]; next.before = next.before.filter((b) => b !== id); });
    },

    // ---------------------------------------------------------------- the hub's dashboard (api.js)

    /** Everyone Tailscale knows and everyone with a permission, and the PCs nobody in particular uses. */
    async all() {
      await ready;
      const { people: known, owner, problem } = await list();
      const pcs = paired();
      const logins = [...new Set([...known.keys(), ...Object.keys(kept.value.people)])];
      /** @type {Person[]} */
      const out = logins.map((login) => ({ login, name: nameOf(login), powers: POWERS.filter((p) => kept.value.people[login]?.powers.includes(p)), pcs: pcs.filter((id) => loginOn(id) === login), owner: login === owner }));
      // Who has a PC or a permission here first.
      out.sort((a, b) => Number(b.owner) - Number(a.owner) || Number(Boolean(b.pcs.length || b.powers.length)) - Number(Boolean(a.pcs.length || a.powers.length)) || a.name.localeCompare(b.name));
      return { people: out, nobody: pcs.filter((id) => !loginOn(id)), problem: kept.unread ?? problem };
    },
    /** Sets what a person may do. @param {string} login @param {*} powers */
    async give(login, powers) {
      const given = Array.isArray(powers) ? [...new Set(powers.map(String))] : [];
      const unknown = given.find((p) => !Object.hasOwn(PEOPLE_POWERS, p));
      if (!Array.isArray(powers) || unknown) throw statusError(`${unknown ? `No permission '${unknown}'` : 'Name the permissions'}: ${POWERS.join(', ')}.`, BAD_REQUEST);
      const { people: known } = await list();
      if (!known.has(login) && !kept.value.people[login]) throw statusError('Nobody with that login. Add them in Tailscale first.', NOT_FOUND);
      const now = POWERS.filter((p) => given.includes(p));
      await kept.edit((next) => { next.people[login] = { ...next.people[login], name: nameOf(login), powers: now, byHand: true }; });
      say(`${nameOf(login)} may: ${now.map((p) => PEOPLE_POWERS[p].title).join(', ') || 'nothing that needs a permission'} (set on the dashboard)`);
    },
    /** Says who uses a PC; null: nobody in particular. @param {string} id @param {*} login */
    async use(id, login) {
      checkPc(id);
      const { people: known } = await list();
      if (login !== null && !known.has(login) && !kept.value.people[login]) throw statusError('Nobody with that login. Add them in Tailscale first.', NOT_FOUND);
      await kept.edit((next) => {
        if (login === null) next.pcs[id] = { login: null, byHand: true };
        else { join(next, id, login, true); next.people[login].name = nameOf(login); }
      });
      say(`${login === null ? 'nobody in particular' : nameOf(login)} uses ${label(id)} (set on the dashboard)`);
    },
  };
  rules.usePeople(people);
  return people;
}

/** @typedef {ReturnType<typeof createPeople>} People */
