// @ts-check
// Reading a Rojo project file for the one thing test copies need from it:
// the place it serves (servePlaceIds), when it names exactly one.
// v2: lib/test-copies.js:56-75 (parseProjectJson), 228-235 (projectPlaceId).
import fs from 'node:fs';
import { TEST_COPIES_PLACE_ID_FROM_PROJECT } from '../../constants/testCopies.js';

/** .project.json(c) allows comments and trailing commas; strings keep theirs. @param {string} text */
export function parseProjectJson(text) {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      const start = i;
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === '\\') i++;
      out += text.slice(start, i + 1);
    } else if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (ch === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2);
      if (i < 0) break;
      i++;
    } else out += ch;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

/** The project's one servePlaceIds entry, or null. @param {{projectPath?: string}} project @returns {number|null} */
export function projectPlaceId(project) {
  if (!TEST_COPIES_PLACE_ID_FROM_PROJECT || !project.projectPath) return null;
  try {
    const ids = parseProjectJson(fs.readFileSync(project.projectPath, 'utf8')).servePlaceIds;
    return Array.isArray(ids) && ids.length === 1 && Number.isSafeInteger(Number(ids[0])) && Number(ids[0]) > 0 ? Number(ids[0]) : null;
  } catch {
    return null;
  }
}
