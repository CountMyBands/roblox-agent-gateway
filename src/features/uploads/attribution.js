// @ts-check
// The gateway writes the automation attribution itself, so callers never
// hand-write it: exactly one line, always the gateway's own. An agent that
// writes its own (or a different model's) has it stripped before the real one
// is appended, so the stamp cannot be forged, doubled or edited away.
// The stamp is always on (UPLOADS_ATTRIBUTION_ENABLED); enabled: false is
// only for callers outside the upload service. v2: lib/assets/attribution.js.
import { UPLOADS_ATTRIBUTION_TEMPLATE } from '../../constants/uploads.js';
import { fill } from '../../core/text.js';

export class AttributionError extends Error {}

const MODEL_MAX_CHARS = 60; // not-a-rule: v2's sanity bound on a model name (a name, not a sentence)

/** Matches any line written like the stamp, whoever wrote it. */
const STAMP = new RegExp(`^\\s*${UPLOADS_ATTRIBUTION_TEMPLATE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace('\\{model\\}', '.*')}$`, 'gim');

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
 * plus the gateway's stamp when enabled.
 * @param {*} description @param {*} model @param {{enabled?: boolean}} [o]
 */
export function withAttribution(description, model, { enabled = true } = {}) {
  const name = requireModel(model);
  const body = String(description || '').replace(STAMP, '').trim();
  if (!enabled) return body;
  const note = fill(UPLOADS_ATTRIBUTION_TEMPLATE, { model: name });
  return body ? `${body}\n\n${note}` : note;
}
