// @ts-check
// The MCP server instructions, assembled in the order
// AGENT_TEXT_INSTRUCTIONS_ORDER gives from the fixed sentences
// (AGENT_TEXT_INSTRUCTION_SENTENCES), with machine names filled in. Sentences
// before the rules heading form the opening paragraph; each one after it is a
// "- <sentence>" line, or continues the line before it
// (AGENT_TEXT_INSTRUCTIONS_SAME_LINE), as v2 wrote them.
// v2: server.js instructions(), machinesSummary().
import { fill, quoted } from './text.js';
import { AGENT_TEXT_INSTRUCTION_SENTENCES as FIXED, AGENT_TEXT_INSTRUCTIONS_ORDER, AGENT_TEXT_INSTRUCTIONS_SAME_LINE } from '../constants/agentText.js';
import { PLAYTESTS_HUB_WHEN_NONE_ALLOWED } from '../constants/playtests.js';

/** A machine label that says whose it is: "<name>'s PC". */
const OWNED_LABEL = /^\s*(\S[^']*?)['’]s\s/;

/**
 * The people whose own machines (not the hub) the gateway reaches, read from
 * the machines' labels. v2's machines were labelled this way, so an install
 * imported from v2 is told what v2 told agents; a fresh one names nobody.
 * @param {{id: string, label?: string}[]} machines @param {string|null} hub @returns {string[]}
 */
export function machineOwners(machines, hub) {
  const owners = new Set();
  for (const m of machines) {
    if (m.id === hub) continue;
    const owner = OWNED_LABEL.exec(String(m.label ?? ''))?.[1]?.trim();
    if (owner) owners.add(owner.toLowerCase());
  }
  return [...owners];
}

/**
 * @param {import('../rules/registry.js').Registry} rules
 * @param {import('./router.js').Router} router
 * @returns {string}
 */
export function instructions(rules, router) {
  /** A sentence by name, or undefined. @param {string} name @returns {string|undefined} */
  const lookup = (name) => (Object.hasOwn(FIXED, name) ? /** @type {Record<string, string>} */ (FIXED)[name] : undefined);
  const say = (/** @type {string} */ name) => lookup(name) ?? '';
  const hub = router.hub();
  const testers = router.playtestMachines();
  const hubPlays = hub !== null && testers.includes(hub);
  const enabled = router.enabled();
  const machines = enabled
    .map((b) => fill(say('machineEntry'), { name: b.id, label: b.label, state: b.state, hubFlag: b.id === hub ? ', hub' : '' }))
    .join(', ') || say('noMachines');
  // {occupied}: v2's "those machines have … working on them" when the other machines say whose they are.
  const owners = machineOwners(enabled, hub);
  const occupied = owners.length ? fill(say('occupiedByOwners'), { who: owners.length > 1 ? 'people' : 'someone' }) : say('occupiedSomeone');
  const vars = { machines, hubName: router.hubName(), playtestMachines: testers.map(quoted).join(', '), occupied };
  const oneTester = testers.length === 1 && !hubPlays;

  /** @type {string[]} */
  const opening = [];
  /** @type {string[]} */
  const lines = [];
  let heading = null;
  for (const name of AGENT_TEXT_INSTRUCTIONS_ORDER) {
    if (lookup(name) === undefined) continue;
    if (name === 'rulesHeading') { heading = say(name); continue; }
    // Said only when some machine allows playtests; the "never the hub"
    // wording only when the hub is not one of them.
    // One playtest machine (not the hub) gets v2's own sentence, naming it.
    if (name === 'playtestsWhere' && (!testers.length || hubPlays || oneTester)) continue;
    if (name === 'playtestsWhereOne' && !oneTester) continue;
    if (name === 'playtestsWhereWithHub' && !hubPlays) continue;
    if (name === 'playtestsNowhere' && (testers.length || PLAYTESTS_HUB_WHEN_NONE_ALLOWED)) continue;
    const inRules = heading !== null;
    const hubText = hub ? quoted(hub) : say(inRules ? 'hubUnnamed' : 'hubUnnamedInIntro');
    const text = fill(say(name), { ...vars, hub: hubText });
    if (inRules && lines.length && AGENT_TEXT_INSTRUCTIONS_SAME_LINE.includes(name)) lines[lines.length - 1] += ` ${text}`;
    else (inRules ? lines : opening).push(text);
  }
  return [opening.join(' '), ...(heading !== null ? [heading] : []), ...lines.map((l) => `- ${l}`)].filter(Boolean).join('\n');
}
