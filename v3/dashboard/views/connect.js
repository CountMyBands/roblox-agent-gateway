// Connect an agent (#/connect[/<client>]): one tab per agent, one line to copy
// with this gateway's real MCP URL. The gateway's MCP endpoint is stateless
// and does not record which clients connected, so the footer only says it is
// waiting; it never pretends a client connected.
import { h, render, icon } from '../ui.js';

const NAME = 'agent-gateway';

/** Each agent: its tab, the line to copy and where it goes. url is the MCP endpoint. */
export const CLIENTS = [
  { id: 'claude', label: 'Claude Code', line: (url) => `claude mcp add --transport http --scope user ${NAME} ${url}`, hint: 'Run once in a terminal' },
  { id: 'codex', label: 'Codex', line: (url) => `codex mcp add ${NAME} --url ${url}`, hint: 'Run once in a terminal' },
  { id: 'cursor', label: 'Cursor', line: (url) => JSON.stringify({ mcpServers: { [NAME]: { url } } }), hint: 'Add to ~/.cursor/mcp.json' },
  { id: 'vscode', label: 'VS Code', line: (url) => `code --add-mcp '${JSON.stringify({ name: NAME, type: 'http', url })}'`, hint: 'Run once in a terminal' },
  { id: 'gemini', label: 'Gemini CLI', line: (url) => `gemini mcp add --transport http ${NAME} ${url}`, hint: 'Run once in a terminal' },
  { id: 'other', label: 'Other', line: (url) => url, hint: 'Any MCP client that speaks Streamable HTTP' },
];

/** The gateway's MCP URL: the dashboard is served by the gateway itself, on the same port. @param {{origin: string}} [loc] */
export function mcpUrl(loc = location) {
  return `${loc.origin.replace(/\/$/, '')}/mcp`;
}

/** @param {{rest: string[], overlay: () => HTMLElement, closeOverlay: () => void}} ctx */
export function mount(ctx) {
  const root = ctx.overlay();
  let tab = CLIENTS.find((c) => c.id === ctx.rest?.[0]) ?? CLIENTS[0];
  let copied = false; let timer = 0;

  const draw = () => {
    const url = mcpUrl();
    const line = tab.line(url);
    render(root, h('div', { class: 'scrim', onclick: (e) => { if (e.target === e.currentTarget) ctx.closeOverlay(); } },
      h('div', { class: 'window dlg wdlg', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'connect-t' },
        h('div', { class: 'wdlg-h' }, h('h2', { id: 'connect-t' }, 'Connect an agent'),
          h('button', { type: 'button', class: 'wdlg-x', 'aria-label': 'Close', onclick: () => ctx.closeOverlay() }, icon('close'))),
        h('div', { class: 'tabs', role: 'tablist' }, CLIENTS.map((c) => h('button', {
          type: 'button', role: 'tab', 'aria-selected': c === tab ? 'true' : 'false', class: c === tab ? 'on' : null,
          onclick: () => { tab = c; copied = false; history.replaceState(null, '', `#/connect/${c.id}`); draw(); root.querySelector('.tabs .on')?.focus(); },
        }, c.label))),
        h('div', { class: 'wdlg-b', role: 'tabpanel' },
          h('div', { class: 'cmd' }, h('code', { id: 'connect-line' }, line),
            h('button', { type: 'button', class: 'btn', onclick: () => copy(line) }, copied ? 'Copied' : 'Copy')),
          h('div', { class: 'hint' }, tab.hint)),
        h('div', { class: 'wdlg-f' },
          h('div', { class: 'wait' }, h('span', { class: 'ring', 'aria-hidden': 'true' }), `Waiting for ${tab.id === 'other' ? 'your agent' : tab.label}`),
          h('div', { class: 'r' }, h('button', { type: 'button', class: 'btn primary', onclick: () => ctx.closeOverlay() }, 'Done'))))));
  };

  /** @param {string} text */
  async function copy(text) {
    try { await navigator.clipboard.writeText(text); } catch {
      const sel = getSelection(); const range = document.createRange();
      range.selectNodeContents(/** @type {Node} */ (document.getElementById('connect-line'))); sel?.removeAllRanges(); sel?.addRange(range);
      return;
    }
    copied = true; draw();
    clearTimeout(timer); timer = window.setTimeout(() => { copied = false; draw(); }, 1500);
  }

  draw();
  /** @type {HTMLElement|null} */ (root.querySelector('.tabs .on'))?.focus();
  return () => clearTimeout(timer);
}
