// Connect an agent — compact 480px dialog (Option A pick).
// Lists ALL live connected sessions in a top bar, single-line client tabs,
// safe clipboard copy, and tab-accurate status in the footer.
import { h, render, icon, ago, poll, svg, copyText } from '../ui.js';
import { get, isHub } from '../api.js';

const POLL_MS = 3000;

const check = () => svg('svg', { viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.6, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', class: 'conn-ic', 'aria-hidden': 'true' }, svg('path', { d: 'M3.5 8.6l3 3 6-7' }));

const NAME = 'agent-gateway';

export const CLIENTS = [
  { id: 'claude', label: 'Claude Code', match: /claude/i, line: (url) => `claude mcp add --transport http --scope user ${NAME} ${url}`, hint: 'Run once in a terminal' },
  { id: 'codex', label: 'Codex', match: /codex/i, line: (url) => `codex mcp add ${NAME} --url ${url}`, hint: 'Run once in a terminal' },
  { id: 'cursor', label: 'Cursor', match: /cursor/i, line: (url) => JSON.stringify({ mcpServers: { [NAME]: { url } } }), hint: 'Add to ~/.cursor/mcp.json' },
  { id: 'vscode', label: 'VS Code', match: /vscode|code/i, line: (url) => `code --add-mcp '${JSON.stringify({ name: NAME, type: 'http', url })}'`, hint: 'Run once in a terminal' },
  { id: 'gemini', label: 'Gemini CLI', match: /gemini/i, line: (url) => `gemini mcp add --transport http ${NAME} ${url}`, hint: 'Run once in a terminal' },
  { id: 'other', label: 'Other', match: null, line: (url) => url, hint: 'Any MCP client that speaks Streamable HTTP' },
];

export function mcpUrl(loc = location) {
  return `${loc.origin.replace(/\/$/, '')}/mcp`;
}

export async function ownMcpUrl(ask = () => get('/connect')) {
  if (isHub()) return mcpUrl();
  try { return (await ask())?.mcpUrl ?? null; } catch (e) { return e?.status === 404 ? mcpUrl() : null; }
}

function prettyClientName(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return 'Agent';
  if (/claude/i.test(s)) return 'Claude Code';
  if (/codex/i.test(s)) return 'Codex';
  if (/cursor/i.test(s)) return 'Cursor';
  if (/vscode/i.test(s)) return 'VS Code';
  if (/gemini/i.test(s)) return 'Gemini CLI';
  return s;
}

/** Summarizes all live connected sessions cleanly: { total, summary, list }. */
export function liveSessions(answer) {
  const list = (answer?.clients ?? []).filter((c) => c && (c.name || c.connectedAt));
  const counts = new Map();
  for (const c of list) {
    const label = prettyClientName(c.name);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const summary = [...counts.entries()].map(([k, n]) => (n > 1 ? `${k} (${n})` : k)).join(', ');
  return { total: list.length, summary, list };
}

/** First live or latest connected client from /api/clients, for tests & compatibility. @param {*} answer @returns {{name: string, at: string}|null} */
export function connectedClient(answer) {
  const c = (answer?.clients ?? []).find((x) => x.name);
  if (c) return { name: /** @type {string} */ (c.name), at: c.lastCallAt ?? c.connectedAt };
  return answer?.latest?.name ? { name: answer.latest.name, at: answer.latest.at } : null;
}

/** Finds a connected session matching ONLY the active tab (tab-accurate status). */
export function tabSession(answer, tab) {
  const clients = answer?.clients ?? [];
  const matchesTab = (name) => {
    if (!name) return false;
    if (tab.match) return tab.match.test(String(name));
    return !CLIENTS.some((c) => c.match && c.match.test(String(name)));
  };
  const live = clients.find((c) => matchesTab(c.name));
  if (live) return { name: prettyClientName(live.name), at: live.lastCallAt ?? live.connectedAt, live: true };
  if (answer?.latest?.name && matchesTab(answer.latest.name)) {
    return { name: prettyClientName(answer.latest.name), at: answer.latest.at, live: false };
  }
  return null;
}

export function mount(ctx) {
  const root = ctx.overlay();
  let tab = CLIENTS.find((c) => c.id === ctx.rest?.[0]) ?? CLIENTS[0];
  let copied = false; let copyHint = ''; let timer = 0;
  let clientsAns = null;
  let url = isHub() ? mcpUrl() : undefined;

  const sessionsBar = () => {
    const s = liveSessions(clientsAns);
    if (!s.total) {
      return h('div', { class: 'conn-bar' },
        h('span', { class: 'conn-bar-lbl muted' }, 'Active sessions'),
        h('span', { class: 'muted' }, 'None connected yet'));
    }
    return h('div', { class: 'conn-bar on' },
      h('span', { class: 'dot good' }),
      h('span', { class: 'conn-bar-cnt' }, `${s.total} active`),
      h('span', { class: 'sep' }, '·'),
      h('span', { class: 'conn-bar-names', title: s.summary }, s.summary));
  };

  const statusLine = () => {
    const seen = tabSession(clientsAns, tab);
    if (seen) {
      const agoStr = ago(seen.at) === 'now' ? 'just now' : `${ago(seen.at)} ago`;
      return h('div', { class: 'wait on', role: 'status' }, check(), `${seen.name} connected · ${agoStr}`);
    }
    return h('div', { class: 'wait', role: 'status' },
      h('span', { class: 'ring', 'aria-hidden': 'true' }),
      `Not connected · ${tab.id === 'other' ? 'waiting for agent' : tab.label}`);
  };

  const draw = () => {
    const line = url ? tab.line(url) : url === undefined ? '…' : 'No agent address on this machine';
    render(root, h('div', { class: 'scrim', onclick: (e) => { if (e.target === e.currentTarget) ctx.closeOverlay(); } },
      h('div', { class: 'window dlg wdlg compact', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'connect-t' },
        h('div', { class: 'wdlg-h' }, h('h2', { id: 'connect-t' }, 'Connect an agent'),
          h('button', { type: 'button', class: 'wdlg-x', 'aria-label': 'Close', onclick: () => ctx.closeOverlay() }, icon('close'))),
        sessionsBar(),
        h('div', { class: 'tabs', role: 'tablist' }, CLIENTS.map((c) => h('button', {
          type: 'button', role: 'tab', 'aria-selected': c === tab ? 'true' : 'false', class: c === tab ? 'on' : null,
          onclick: () => { tab = c; copied = false; copyHint = ''; history.replaceState(null, '', `#/connect/${c.id}`); draw(); root.querySelector('.tabs .on')?.focus(); },
        }, c.label))),
        h('div', { class: 'wdlg-b', role: 'tabpanel' },
          h('div', { class: 'cmd' }, h('code', { id: 'connect-line' }, line),
            h('button', { type: 'button', class: 'btn small', disabled: !url, onclick: () => copy(line) }, copied ? 'Copied' : 'Copy')),
          h('div', { class: 'hint' }, copyHint || (url === null ? 'Agents here connect through the app on this machine' : tab.hint))),
        h('div', { class: 'wdlg-f' },
          statusLine(),
          h('div', { class: 'r' }, h('button', { type: 'button', class: 'btn primary', onclick: () => ctx.closeOverlay() }, 'Done'))))));
  };

  async function copy(text) {
    const ok = await copyText(text, `Copied ${tab.label} command`, document.getElementById('connect-line'));
    if (!ok) {
      copyHint = 'Selected above — press Ctrl+C to copy';
      draw();
      return;
    }
    copied = true; copyHint = ''; draw();
    clearTimeout(timer); timer = window.setTimeout(() => { copied = false; draw(); }, 1500);
  }

  draw();
  root.querySelector('.tabs .on')?.focus();
  let alive = true;
  if (url === undefined) {
    void ownMcpUrl().then((u) => {
      url = u;
      if (!alive) return;
      draw();
    });
  }
  let last = '';
  const stop = poll(async () => {
    const next = await get('/clients').catch(() => null);
    const key = JSON.stringify(next) + (next?.latest?.at ? ago(next.latest.at) : '');
    if (key === last) return;
    last = key; clientsAns = next;
    root.querySelector('.conn-bar')?.replaceWith(sessionsBar());
    root.querySelector('.wdlg-f .wait')?.replaceWith(statusLine());
  }, POLL_MS);
  return () => { alive = false; clearTimeout(timer); stop(); };
}
