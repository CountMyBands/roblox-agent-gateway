// Reading and rewriting the .lua definition files that hold gamepass, product
// and badge ids. The matching rules are ported verbatim from the rbx-upload
// scripts so existing repos keep working: repository shape first
// (Ids = { Default = 0 }), legacy bare `Id = 0` only for the Default option.

import fs from "node:fs";
import path from "node:path";

// Variants must use distinct Roblox names - the API rejects duplicates within
// a universe, so a non-Default option gets a suffix.
const OPTION_NAMES = { Discount: "50% Off", Plus: "R" };

export class DefinitionError extends Error {}

export const uploadName = (name, option) =>
  option === "Default" ? name : `${name} (${OPTION_NAMES[option] || option})`;

const escapeForRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function idPatternFor(content, kind, option) {
  if (kind === "badge") return { pattern: new RegExp(`(Id\\s*=\\s*)0\\b`), shape: "Id = 0" };

  const keyed = new RegExp(`(${escapeForRegex(option)}\\s*=\\s*)0\\b`);
  if (keyed.test(content)) return { pattern: keyed, shape: `${option} = 0` };

  // Legacy single-id gamepass files predate the Ids table.
  if (kind === "gamepass" && option === "Default") {
    const bare = new RegExp(`(Id\\s*=\\s*)0\\b`);
    if (bare.test(content)) return { pattern: bare, shape: "Id = 0" };
  }
  return { pattern: keyed, shape: `${option} = 0` };
}

function lineOf(content, index) {
  const before = content.slice(0, index);
  const line = before.split("\n").length;
  const start = before.lastIndexOf("\n") + 1;
  const end = content.indexOf("\n", index);
  return { line, text: content.slice(start, end === -1 ? content.length : end) };
}

// Parses a definition and works out exactly which zero would be replaced.
export function readDefinition(filePath, { kind, option = "Default" }) {
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) throw new DefinitionError(`Definition file not found: ${resolved}`);

  const content = fs.readFileSync(resolved, "utf8");
  const { pattern, shape } = idPatternFor(content, kind, option);
  const match = pattern.exec(content);
  if (!match) {
    throw new DefinitionError(
      `No ${shape} found in ${resolved}. The id must still be 0 for the gateway to fill it in; ` +
      "a non-zero id means this was already created."
    );
  }

  const nameMatch = /Name\s*=\s*["']([^"']+)["']/.exec(content);
  if (!nameMatch) throw new DefinitionError(`Could not find Name = "..." in ${resolved}.`);

  const descriptionMatch = /Description\s*=\s*["']([^"']+)["']/.exec(content);
  const priceMatch = /Price\s*=\s*(\d+)/.exec(content);
  const anchor = lineOf(content, match.index);

  return {
    path: resolved,
    content,
    pattern,
    shape,
    option,
    name: nameMatch[1],
    description: descriptionMatch ? descriptionMatch[1] : null,
    price: priceMatch ? Number(priceMatch[1]) : null,
    line: anchor.line,
    lineText: anchor.text.trim(),
  };
}

// The before/after the approval card shows, without touching disk.
export function rewritePreview(definition, newId = "<new id>") {
  const updated = definition.content.replace(definition.pattern, `$1${newId}`);
  const index = definition.pattern.exec(definition.content).index;
  return {
    file: definition.path,
    line: definition.line,
    before: definition.lineText,
    after: lineOf(updated, index).text.trim(),
  };
}

// Only ever called after Roblox confirms the id, mirroring the old scripts.
export function applyId(definition, newId) {
  const updated = definition.content.replace(definition.pattern, `$1${newId}`);
  if (updated === definition.content) {
    throw new DefinitionError(`Could not rewrite ${definition.shape} in ${definition.path}.`);
  }
  fs.writeFileSync(definition.path, updated, "utf8");
  return rewritePreview(definition, newId);
}
