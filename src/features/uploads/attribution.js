// @ts-check
// The gateway writes the automation attribution itself, so callers never
// hand-write it: exactly one line, always the gateway's own. An agent that
// writes its own (or a different model's) has it stripped before the real one
// is appended, so the stamp cannot be forged, doubled or edited away.
// The line is the setting uploads.attribution (a safety rail: agents can't
// change it), with {model} for the agent's model name; empty adds no line.
// v2: lib/assets/attribution.js.
import { fill } from '../../core/text.js';

export class AttributionError extends Error {}

const MODEL_MAX_CHARS = 60; // not-a-rule: v2's sanity bound on a model name (a name, not a sentence)

/**
 * Matches any line written like the stamp, whoever wrote it, or null for an empty template.
 * @param {string} template @returns {RegExp|null}
 */
function stampPattern(template) {
  const t = template.trim();
  if (!t) return null;
  const body = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replaceAll('\\{model\\}', '.*');
  return new RegExp(`^\\s*${body}\\s*$`, 'gim');
}

/** @param {*} model @returns {string} */
export function requireModel(model) {
  const name = String(model ?? '').trim();
  if (name.length < 2) {
    throw new AttributionError("'model' must be your own official model name, e.g. 'Claude Opus 5' - the gateway stamps it on the description.");
  }
  if (name.length > MODEL_MAX_CHARS || /[\n\r]/.test(name)) {
    throw new AttributionError("'model' should be a short model name, not a sentence.");
  }
  return name;
}

/**
 * The description as it goes to Roblox: the agent's text without any stamp,
 * plus the gateway's stamp (template, with {model} filled in) unless the template is empty.
 * @param {*} description @param {*} model @param {{template: string}} o
 */
export function withAttribution(description, model, { template }) {
  const name = requireModel(model);
  const stamp = stampPattern(String(template ?? ''));
  const text = String(description || '');
  const body = (stamp ? text.replace(stamp, '') : text).trim();
  if (!stamp) return body;
  const note = fill(String(template).trim(), { model: name });
  return body ? `${body}\n\n${note}` : note;
}
