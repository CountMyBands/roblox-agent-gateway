// @ts-check
// The MCP server instructions, assembled in the order
// agentText.instructions.order gives from the editable
// agentText.instructions.* rules and the fixed sentences
// (AGENT_TEXT_INSTRUCTION_SENTENCES), with machine names filled in. Sentences
// before the rules heading form the opening paragraph; each one after it is a
// "- <sentence>" line.
// v2: server.js instructions(), machinesSummary().
import { fill, quoted } from './text.js';
import { AGENT_TEXT_INSTRUCTION_SENTENCES as FIXED } from '../constants/agentText.js';

/**
 * @param {import('../rules/registry.js').Registry} rules
 * @param {import('./router.js').Router} router
 * @returns {string}
 */
export function instructions(rules, router) {
  const id = (/** @type {string} */ name) => `agentText.instructions.${name}`;
  /** An editable sentence's value, else the fixed one, else undefined. @param {string} name @returns {string|undefined} */
  const lookup = (name) => (rules.rules.has(id(name)) ? /** @type {string} */ (rules.get(id(name))) : Object.hasOwn(FIXED, name) ? /** @type {Record<string, string>} */ (FIXED)[name] : undefined);
  const say = (/** @type {string} */ name) => lookup(name) ?? '';
  const hub = router.hub();
  const testers = router.playtestMachines();
  const hubPlays = hub !== null && testers.includes(hub);
  const machines = router.enabled()
    .map((b) => fill(say('machineEntry'), { name: b.id, label: b.label, state: b.state, hubFlag: b.id === hub ? ', hub' : '' }))
    .join(', ') || say('noMachines');
  const vars = { machines, hubName: router.hubName(), playtestMachines: testers.map(quoted).join(', ') };

  /** @type {string[]} */
  const opening = [];
  /** @type {string[]} */
  const lines = [];
  let heading = null;
  for (const name of /** @type {string[]} */ (rules.get(id('order')))) {
    if (lookup(name) === undefined) continue; // a name the user typed that names no sentence
    if (name === 'rulesHeading') { heading = say(name); continue; }
    // Said only when some machine allows playtests; the "never the hub"
    // wording only when the hub is not one of them.
    if (name === 'playtestsWhere' && (!testers.length || hubPlays)) continue;
    if (name === 'playtestsWhereWithHub' && !hubPlays) continue;
    const inRules = heading !== null;
    const hubText = hub ? quoted(hub) : say(inRules ? 'hubUnnamed' : 'hubUnnamedInIntro');
    const text = fill(say(name), { ...vars, hub: hubText });
    (inRules ? lines : opening).push(text);
  }
  return [opening.join(' '), ...(heading !== null ? [heading] : []), ...lines.map((l) => `- ${l}`)].filter(Boolean).join('\n');
}
