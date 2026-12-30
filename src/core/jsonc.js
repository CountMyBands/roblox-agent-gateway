// @ts-check
// JSON with comments and trailing commas (.project.jsonc), as Rojo reads it.

/** @param {string} text @returns {*} */
export function parseJsonc(text) {
  const stripped = text.replace(/^\uFEFF/, '').replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_m, str) => str ?? '').replace(/,(\s*[}\]])/g, '$1');
  return JSON.parse(stripped);
}
