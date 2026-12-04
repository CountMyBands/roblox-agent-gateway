// @ts-check
// What v3 records about a test copy. Test copies themselves are not built
// yet; this fixes the record now so the Devices map and Activity can name
// each copy by its purpose (the user, 2026-12-04) instead of "Test copy".
// Note: the router strips intent from the arguments it forwards, so
// open_test_copy must take the purpose from the raw call (router.call's
// rawArgs) before that.

/**
 * @typedef {object} TestCopy
 * @property {string} target       target_studio_id once its Studio is listed, e.g. 'agent:1a2b'
 * @property {string} machine      where it runs (see playtestPick.js)
 * @property {string} file         the copy's place file on that machine
 * @property {number} [pid]        the Studio process, for closing exactly this copy
 * @property {string} [placeId]    the game it copies, when known
 * @property {string} [project]    the Rojo project merged into it, if any
 * @property {string|null} purpose what it is for: the agent's purpose/label, else the call's intent; null if neither was given
 * @property {string} openedAt     ISO time
 * @property {string} lastUsedAt   ISO time of the last call on it (testCopies.touchOnEveryCall)
 */

/**
 * A copy's purpose: an explicit `purpose` (or run_playtest's `label`)
 * argument, else the call's `intent`, on one line and cut to
 * testCopies.purposeMaxChars. Null when the call gave none of them.
 * @param {Record<string, *>|null|undefined} args the tool call's arguments, intent included
 * @param {import('../rules/registry.js').Registry} rules
 * @returns {string|null}
 */
export function purposeFrom(args, rules) {
  const max = /** @type {number} */ (rules.get('testCopies.purposeMaxChars'));
  for (const key of ['purpose', 'label', 'intent']) {
    const v = args?.[key];
    if (typeof v !== 'string') continue;
    const text = v.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
  }
  return null;
}
