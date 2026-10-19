// The gateway writes the automation attribution itself, so callers never
// hand-write it. Which game an asset belongs to comes from the target Studio
// (game.PlaceId, game.GameId, game.CreatorType, game.CreatorId), never from a
// repo, so there is nothing else to resolve here.

export class AttributionError extends Error {}

export const ATTRIBUTION = /^\s*Uploaded in an automation by .*$/gim;

export function requireModel(model) {
  const name = String(model ?? "").trim();
  if (name.length < 2) {
    throw new AttributionError("'model' must be your own official model name, e.g. 'Claude Opus 5' - the gateway stamps it on the description.");
  }
  if (name.length > 60 || /[\n\r]/.test(name)) {
    throw new AttributionError("'model' should be a short model name, not a sentence.");
  }
  return name;
}

// Exactly one attribution line, always the gateway's own. An agent that writes
// its own - or a different model's - has it stripped before the real one is
// appended, so the stamp cannot be forged, doubled or edited away.
export function withAttribution(description, model) {
  const name = requireModel(model);
  const body = String(description || "").replace(ATTRIBUTION, "").trim();
  const note = `Uploaded in an automation by ${name}`;
  return body ? `${body}\n\n${note}` : note;
}
