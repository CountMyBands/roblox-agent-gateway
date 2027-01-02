// @ts-check
// Jump to (Ctrl+K): the Settings pages it finds by name or by what is on them
// ("keep" finds General). The pages are settings.js PAGES plus Recent changes;
// the words are the settings each page holds.

/** @type {{id: string, title: string, words: string}[]} */
export const SETTINGS_JUMP = [
  { id: 'general', title: 'General', words: 'hub machine gateway change hub notifications notify updates releases storage recordings videos images blender keep days' },
  { id: 'agents', title: 'Agents', words: 'playtest order places folder model files pictures' },
  { id: 'access', title: 'People', words: 'person permission permissions agent access bot publish approve uploads control studios machines fix commands restart allow ask key pause' },
  { id: 'uploads', title: 'Uploads', words: 'screening artwork lock uploads approval goes up on its own waits for you' },
  { id: 'changes', title: 'Recent changes', words: 'recent changes undo history' },
];

/**
 * The Settings pages a Jump to query finds; none for an empty query (the list stays short).
 * @param {string} q
 * @returns {{label: string, sub: string, hash: string, ic: string}[]}
 */
export function settingsJumpRows(q) {
  const t = String(q ?? '').trim().toLowerCase();
  if (!t) return [];
  // From the start of a word, so "art" finds artwork and not "start".
  const at = new RegExp(`(^|[^a-z0-9])${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
  return SETTINGS_JUMP
    .filter((p) => at.test(`${p.title} ${p.words}`.toLowerCase()))
    .map((p) => ({ label: p.title, sub: 'Settings', hash: `#/settings/${p.id}`, ic: 'settings' }));
}
