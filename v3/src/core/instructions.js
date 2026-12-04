// @ts-check
// The MCP server instructions, assembled from the agentText.instructions.*
// rules in the order agentText.instructions.order gives, with machine names
// filled in. Sentences before the rules heading form the opening paragraph;
// each one after it is a "- <sentence>" line.
// v2: server.js instructions(), machinesSummary().
import { fill, quoted } from './text.js';

/**
 * @param {import('../rules/registry.js').Registry} rules
 * @param {import('./router.js').Router} router
 * @returns {string}
 */
export function instructions(rules, router) {
  const id = (/** @type {string} */ name) => `agentText.instructions.${name}`;
  const say = (/** @type {string} */ name) => /** @type {string} */ (rules.get(id(name)));
  const hub = router.hub();
  const testers = router.playtestMachines().filter((m) => m !== hub);
  const machines = router.enabled()
    .map((b) => fill(say('machineEntry'), { name: b.id, label: b.label, state: b.state, hubFlag: b.id === hub ? ', hub' : '' }))
    .join(', ') || say('noMachines');
  const vars = { machines, hubName: router.hubName(), playtestMachine: testers.map(quoted).join(', ') };

  /** @type {string[]} */
  const opening = [];
  /** @type {string[]} */
  const lines = [];
  let heading = null;
  for (const name of /** @type {string[]} */ (rules.get(id('order')))) {
    if (!rules.rules.has(id(name))) continue; // an id the user typed that names no sentence
    if (name === 'rulesHeading') { heading = say(name); continue; }
    // Only said when a playtest machine other than the hub is set.
    if (name === 'playtestMachineOnly' && !testers.length) continue;
    const inRules = heading !== null;
    const hubText = hub ? quoted(hub) : say(inRules ? 'hubUnnamed' : 'hubUnnamedInIntro');
    const text = fill(say(name), { ...vars, hub: hubText });
    (inRules ? lines : opening).push(text);
  }
  return [opening.join(' '), ...(heading !== null ? [heading] : []), ...lines.map((l) => `- ${l}`)].filter(Boolean).join('\n');
}
