// Connect an agent (#/connect[/<client>]): one tab per agent, one line to copy
// with this gateway's real MCP URL. The footer polls GET /api/clients: grey
// "Waiting for …" until an agent has called in, then "Connected · <its name> ·
// <ago>" (the client it names, whichever tab is open). Never animated.
// On a paired machine (the dashboard served on the hub's device port) the line
// carries that machine's own agent address, from GET /api/connect: agents
// there connect to its app, which passes their calls to the hub.
import { h, render, icon, ago, poll, svg } from '../ui.js';
import { get, isHub } from '../api.js';

const POLL_MS = 3000;

/** A plain check mark in the ring's place (currentColor, never animated). */
const check = () => svg('svg', { viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.6, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', class: 'conn-ic', 'aria-hidden': 'true' }, svg('path', { d: 'M3.5 8.6l3 3 6-7' }));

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

/**
 * The address agents on this machine use: the hub's own on the hub; on a
 * paired machine its app's (GET /api/connect on the device port). A server
 * without that route (the hub's own port) means this is the hub after all.
 * @param {() => Promise<*>} [ask] @returns {Promise<string|null>}
 */
export async function ownMcpUrl(ask = () => get('/connect')) {
  if (isHub()) return mcpUrl();
  try { return (await ask())?.mcpUrl ?? null; } catch (e) { return /** @type {*} */ (e)?.status === 404 ? mcpUrl() : null; }
}

/**
 * The client the footer names: the connected one heard from last, else the
 * latest one ever heard from; null until an agent has called in.
 * @param {{clients?: {name: string|null, lastCallAt: string|null, connectedAt: string}[], latest?: {name: string, at: string}|null}|null} answer GET /api/clients
 * @returns {{name: string, at: string}|null}
 */
export function connectedClient(answer) {
  const c = (answer?.clients ?? []).find((x) => x.name);
  if (c) return { name: /** @type {string} */ (c.name), at: c.lastCallAt ?? c.connectedAt };
  return answer?.latest?.name ? { name: answer.latest.name, at: answer.latest.at } : null;
}

/** @param {{rest: string[], overlay: () => HTMLElement, closeOverlay: () => void}} ctx */
export function mount(ctx) {
  const root = ctx.overlay();
  let tab = CLIENTS.find((c) => c.id === ctx.rest?.[0]) ?? CLIENTS[0];
  let copied = false; let timer = 0;
  /** @type {{name: string, at: string}|null} */
  let seen = null;
  /** The address to show: known at once on the hub, asked for on a paired machine. */
  let url = /** @type {string|null|undefined} */ (isHub() ? mcpUrl() : undefined);

  /** The footer line: grey "Waiting for …", or "Connected · <name> · <ago>" once an agent has called in. */
  const statusLine = () => (seen
    ? h('div', { class: 'wait on', role: 'status', title: 'An agent has called this gateway' }, check(), `Connected · ${seen.name} · ${ago(seen.at) === 'now' ? 'just now' : `${ago(seen.at)} ago`}`)
    : h('div', { class: 'wait', role: 'status' }, h('span', { class: 'ring', 'aria-hidden': 'true' }), `Waiting for ${tab.id === 'other' ? 'your agent' : tab.label}`));

  const draw = () => {
    const line = url ? tab.line(url) : url === undefined ? '…' : 'No agent address on this machine';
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
            h('button', { type: 'button', class: 'btn', disabled: !url, onclick: () => copy(line) }, copied ? 'Copied' : 'Copy')),
          h('div', { class: 'hint' }, url === null ? 'Agents here connect through the app on this machine' : tab.hint)),
        h('div', { class: 'wdlg-f' },
          statusLine(),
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
  let alive = true;
  if (url === undefined) {
    void ownMcpUrl().then((u) => {
      url = u;
      if (!alive) return;
      // Redraw only the line and its button, so focus stays on the tab.
      const line = url ? tab.line(url) : 'No agent address on this machine';
      const code = root.querySelector('#connect-line');
      if (!code) { draw(); return; }
      code.textContent = line;
      const btn = /** @type {HTMLButtonElement|null} */ (root.querySelector('.cmd .btn'));
      if (btn) { btn.disabled = !url; btn.onclick = () => copy(line); }
      if (!url) { const hint = root.querySelector('.wdlg-b .hint'); if (hint) hint.textContent = 'Agents here connect through the app on this machine'; }
    });
  }
  let last = '';
  const stop = poll(async () => {
    const next = connectedClient(await get('/clients').catch(() => null));
    const key = JSON.stringify(next) + (next ? ago(next.at) : '');
    if (key === last) return;
    last = key; seen = next;
    // Redraw only the footer line, so focus and the Copy button stay put.
    root.querySelector('.wdlg-f .wait')?.replaceWith(statusLine());
  }, POLL_MS);
  return () => { alive = false; clearTimeout(timer); stop(); };
}
