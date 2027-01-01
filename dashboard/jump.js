// @ts-check
// Jump to (Ctrl+K): the Settings pages it finds by name or by what is on them
// ("port" finds Network). The pages are settings.js PAGES plus Recent changes;
// the words are the settings each page holds.

/** @type {{id: string, title: string, words: string}[]} */
export const SETTINGS_JUMP = [
  { id: 'general', title: 'General', words: 'hub machine gateway change hub notifications notify' },
  { id: 'agents', title: 'Agents', words: 'release check reports folder model files insert_instance' },
  { id: 'access', title: 'Agent access', words: 'permission machines fix commands restart allow ask key pause' },
  { id: 'uploads', title: 'Uploads & screening', words: 'screening engine model fallback effort lock uploads approval goes up on its own waits for you' },
  { id: 'rojo', title: 'Rojo', words: 'rojo links app tunnel tailscale lan this pc' },
  { id: 'network', title: 'Network', words: 'port lan tailscale tailnet devices connect' },
  { id: 'storage', title: 'Storage', words: 'recordings videos images keep days' },
  { id: 'updates', title: 'Updates', words: 'app updates releases repository github' },
  { id: 'all', title: 'All machines', words: 'tools timings launch gap warm-up timeout' },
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
  // From the start of a word, so "port" finds Network's port and not "reports".
  const at = new RegExp(`(^|[^a-z0-9])${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
  return SETTINGS_JUMP
    .filter((p) => at.test(`${p.title} ${p.words}`.toLowerCase()))
    .map((p) => ({ label: p.title, sub: 'Settings', hash: `#/settings/${p.id}`, ic: 'settings' }));
}
