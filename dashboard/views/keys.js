// Keys (the user's pick: Option B's layout, with the key list ABOVE the slot rows,
// not in a sidebar). Calm grey when healthy, amber only on missing scope / no key,
// red only on failed. Follow docs/DESIGN.md.
import { h, render, icon, ago, poll, humanError, showToast, notifyShell, problemIcon, agoText, closeButton } from '../ui.js';
import { get, getShared, peekShared, post, del, can } from '../api.js';

const POLL_MS = 5000;
const SEEN_HOLDS_KEY = 'rag.seenHeldKeys';
const STUDIO = 'studio';
const STUDIO_LABEL = "Studio's sign-in";
/** The screening engines with a custom endpoint key, in the Keys page's order (screening.codexEndpoint, screening.claudeEndpoint). */
const ENDPOINT_ENGINES = { codex: 'Codex', claude: 'Claude Code' };

function slotSupportsStudio(slot) {
  if (typeof slot?.studioAllowed === 'boolean') return slot.studioAllowed || Boolean(slot.studioOnly);
  return Boolean(slot?.studioOnly || slot?.canUseStudio || slot?.allowsStudio || slot?.studio);
}

function isKeyHeld(k) {
  return Boolean(k && (k.status === 'moderated' || k.status === 'held' || k.held));
}

function isManualHold(k) {
  return Boolean(k && (k.held?.source === 'manual' || k.status === 'held'));
}

function ownerTag(k) {
  if (!k) return '';
  if (k.owner?.name) return `@${k.owner.name}`;
  if (k.owner?.label && !/^User \d+$/.test(k.owner.label)) return `@${k.owner.label.replace(/^@/, '')}`;
  return '';
}

function keyHasScopes(key, slot) {
  const req = (slot?.needs ?? []).filter((n) => !n.optional && n.for !== 'grant' && !n.grant);
  if (!req.length) return { state: 'ok', missing: [] };
  if (!key?.check?.ok) return { state: key?.check ? 'crit' : 'unchecked', missing: [] };
  const granted = key.permissions?.granted ?? [];
  const has = (n, op) => granted.some((s) => s.name === n && (s.operations ?? []).includes(op));
  const missing = req.filter((r) => !has(r.name, r.operation)).map((r) => `${r.name}:${r.operation}`);
  return { state: missing.length ? 'warn' : 'ok', missing };
}

/**
 * The scopes a slot needs, each marked when its key lacks it (slot.missing / slot.grantMissing):
 * the missing ones are the only amber words on the line, so the row says nothing more on its right side.
 * @returns {{t: string, w?: string, miss: boolean, tip?: string}[]}
 */
export function scopeParts(slot, allSlots) {
  if (slot.studio || slot.studioOnly) return [{ t: 'no key needed', miss: false }];
  const raw = Array.isArray(slot.needs) ? slot.needs : [];
  const hasKey = Boolean(slot.keyId) && !slot.fallback;
  const lacks = new Set(hasKey ? (slot.missing ?? []).map((m) => `${m.name}:${m.operation}`) : []);
  const lacksGrant = new Set(hasKey ? (slot.grantMissing ?? []).map((m) => `${m.name}:${m.operation}`) : []);
  const base = raw.filter((n) => n.for !== 'grant' && !n.grant).map((n) => {
    const t = `${n.name}:${n.operation}`;
    return { t, w: `${scopeWord(n.name)} ${String(n.operation).replace(/-/g, ' ')}`, miss: lacks.has(t), tip: lacks.has(t) ? `${slot.keyLabel || 'This key'} lacks ${t}` : undefined };
  });
  const grantItems = [
    ...raw.filter((n) => n.for === 'grant' || n.grant),
    ...(Array.isArray(slot.grantNeeds) ? slot.grantNeeds : []),
  ];
  const seen = new Set();
  const grant = [];
  for (const g of grantItems) {
    const label = `${g.name}:${g.operation}`;
    if (seen.has(label)) continue;
    seen.add(label);
    const miss = lacksGrant.has(label);
    grant.push({ t: `${label} (to grant game use)`, w: `${scopeWord(g.name)} ${String(g.operation).replace(/-/g, ' ')} (to let games use them)`, miss, tip: miss ? `${slot.keyLabel || 'This key'} uploads, but can't give games use of them` : undefined });
  }
  const hasSeparatePublish = (allSlots ?? []).some((s) => s.use === 'publish');
  const prefix = slot.use === 'place' && !hasSeparatePublish ? [{ t: 'download + publish', miss: false }] : [];
  return [...prefix, ...base, ...grant];
}

/** Roblox scope names in the user's words, in the order the table lists them (the raw name stays in the tooltip). */
const SCOPE_WORDS = /** @type {[string, string][]} */ ([
  ['asset', 'Assets'], ['legacy-asset', 'Legacy assets'], ['asset-permissions', 'Asset permissions'],
  ['universe-places', 'Places'], ['universe-place', 'Places'], ['universe', 'Games'], ['legacy-universe', 'Games (legacy)'],
  ['game-pass', 'Game passes'], ['developer-product', 'Developer products'],
  ['legacy-universe.badge', 'Badges'], ['universe.badge', 'Badges'],
]);

/** One scope's name in words. @param {string} name */
export function scopeWord(name) {
  const hit = SCOPE_WORDS.find(([n]) => n === name);
  if (hit) return hit[1];
  const last = String(name).split(/[.:]/).filter(Boolean).pop() ?? String(name);
  const words = last.replace(/[-_]+/g, ' ').trim();
  return words ? words[0].toUpperCase() + words.slice(1) : String(name);
}

/**
 * A key's scopes in words, listed in its card (the user 2026-12-06: "just list the scopes underneath, in that space in the
 * key"): only what it has, from its last check, e.g. "Assets" + "read · write". Empty until it was checked.
 * @param {*} k a GET /api/keys key
 * @returns {{name: string, label: string, ops: string}[]}
 */
export function keyScopes(k) {
  const order = (/** @type {string} */ n) => { const i = SCOPE_WORDS.findIndex(([x]) => x === n); return i < 0 ? SCOPE_WORDS.length : i; };
  return (k?.permissions?.granted ?? [])
    .filter((g) => g?.name && (g.operations ?? []).length)
    .sort((a, b) => order(String(a.name)) - order(String(b.name)) || scopeWord(String(a.name)).localeCompare(scopeWord(String(b.name))))
    .map((g) => ({
      name: String(g.name),
      label: scopeWord(String(g.name)),
      ops: [...g.operations.map((o) => opWord(String(o))), ...(g.limited ? ['some games'] : [])].join(' · '),
    }));
}

/** An operation in words ("manage-and-spend-robux" → "manage and spend Robux"). @param {string} op */
function opWord(op) {
  return String(op).replace(/-/g, ' ').replace(/\brobux\b/i, 'Robux');
}

/** The same as one plain string (tests, tooltips). */
export function scopeText(slot, allSlots) {
  return scopeParts(slot, allSlots).map((x) => x.t).join(' · ');
}

/**
 * A key card's state in words (src/features/keys keyStatus), never the raw status code.
 * @param {string} status @returns {string}
 */
export function keyStatusWord(status) {
  return /** @type {Record<string, string>} */ ({
    ok: 'Scopes OK', short: 'Missing permission', unchecked: 'Unchecked', missing: 'No key stored',
    bad: 'Not a valid key', expired: 'Expired', off: 'Turned off', failed: 'Check failed',
  })[status] ?? 'Needs a look';
}

function downloadFallbackKey(keys, excludeId) {
  return (keys ?? []).find((x) => x.id !== excludeId
    && !isKeyHeld(x)
    && x.check?.ok
    && (x.permissions?.granted ?? []).some((s) => s.name === 'legacy-asset' && (s.operations ?? []).includes('manage'))) ?? null;
}

/** @param {*} ctx */
export async function mount(ctx) {
  ctx.setTitle('Keys');
  const view = ctx.view();
  const root = h('div', { class: 'ky-page' });
  const content = h('div', { class: 'ky-in' });
  const dialogEl = h('div');
  root.append(content, dialogEl);
  render(view, root);

  const hub = can('devices.canManageKeys'); // the hub, or a device it gave this
  let data = null;
  let error = null;
  let focusSlot = ctx.query?.get('focus') || null;
  let openMenuSlot = null;
  let draggingKeyId = null;
  let removingKeyId = null;
  let removeBusy = false;
  let holdingKeyId = null;
  let holdReason = '';
  let removingCookie = false;
  /** @type {string|null} the screening engine whose endpoint key is being removed */
  let removingEndpointKey = null;
  let busyId = null;
  let dialog = null;
  let alive = true;
  let refreshSig = '';

  function drawActions() {
    render(ctx.actions(), hub ? h('button', { class: 'btn', onclick: () => openDialog('add') }, '+ Add key') : null);
  }
  drawActions();

  async function refresh() {
    try {
      data = await getShared('/keys');
      // Acknowledge Roblox moderation holds once the user has opened Keys so the first-time topbar alert clears cleanly.
      const held = (data?.keys ?? []).filter((k) => isKeyHeld(k) && !isManualHold(k));
      if (held.length) {
        try {
          const seen = new Set(JSON.parse(localStorage.getItem(SEEN_HOLDS_KEY) || '[]'));
          let changed = false;
          for (const k of held) {
            const tok = `${k.id}:${k.held?.at ?? 'held'}`;
            if (!seen.has(tok)) { seen.add(tok); changed = true; }
          }
          if (changed) {
            localStorage.setItem(SEEN_HOLDS_KEY, JSON.stringify([...seen]));
            notifyShell();
          }
        } catch { /* ignore */ }
      }
      error = null;
      ctx.read?.(true);
    } catch (e) {
      ctx.read?.(false);
      error = e?.status === 403 || e?.status === 401 ? 'This device can’t manage keys. The hub can allow it in Settings.' : 'Could not read keys.';
    }
    // Redraw only when something changed (the "N min ago" words once a minute), and never under the user's typing: a
    // rebuild every poll took the hold reason's box away mid-word. Its next change draws once the box is left.
    const sig = JSON.stringify([data, error, Math.floor(Date.now() / 60000)]);
    const typing = content.contains(document.activeElement) && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? '');
    if (alive && sig !== refreshSig && !typing) { refreshSig = sig; draw(); }
  }

  async function assignSlot(use, keyId) {
    openMenuSlot = null;
    try {
      data = await post(`/keys/uses/${encodeURIComponent(use)}`, { keyId: keyId ?? null });
      notifyShell();
      const slot = (data.slots ?? []).find((s) => s.use === use);
      const k = (data.keys ?? []).find((x) => x.id === keyId);
      showToast(keyId === STUDIO ? `${slot?.label || use} → ${STUDIO_LABEL}` : k ? `${slot?.label || use} → ${k.label}` : `${slot?.label || use} cleared`);
    } catch (e) {
      showToast(humanError(e, 'Could not assign key.'));
    }
    draw();
  }

  /** Removes a key once asked: a refusal is one toast, and the ask stays so it can be tried again. @param {*} k */
  async function removeKey(k) {
    if (removeBusy) return;
    removeBusy = true; draw();
    try {
      data = await del(`/keys/${encodeURIComponent(k.id)}`);
      removingKeyId = null;
      notifyShell();
      showToast(`Removed ${k.label}`);
    } catch (e) {
      showToast(humanError(e, 'Could not remove the key.'));
    }
    removeBusy = false;
    if (alive) draw();
  }

  function openDialog(kind, key = null, pinSlot = null) {
    dialog = { kind, id: key?.id, origLabel: key?.label ?? '', label: key?.label ?? '', value: '', pinSlot, busy: false, error: null };
    drawDialog();
    /** @type {HTMLInputElement|null} */ (dialogEl.querySelector(kind === 'cookie' || kind === 'endpoint' ? 'input[type=password]' : 'input[name=label]'))?.focus();
  }

  async function saveDialog() {
    if (!dialog || dialog.busy) return;
    const d = dialog;
    if (d.kind === 'edit' && !d.label.trim()) { d.error = 'Enter a name.'; drawDialog(); return; }
    if (!d.value.trim() && d.kind !== 'edit') { d.error = d.kind === 'cookie' ? 'Paste the cookie.' : d.kind === 'endpoint' ? "Paste the endpoint's API key." : 'Paste the API key.'; drawDialog(); return; }
    const replacingSecret = Boolean(d.value.trim());
    const before = new Set((data?.keys ?? []).map((/** @type {*} */ x) => x.id));
    d.busy = true; d.error = null; drawDialog();
    try {
      if (d.kind === 'add') {
        data = await post('/keys', { label: d.label.trim(), value: d.value, uses: d.pinSlot ? [d.pinSlot] : [] });
      } else if (d.kind === 'edit') {
        data = await post(`/keys/${encodeURIComponent(d.id)}`, { label: d.label.trim(), ...(replacingSecret ? { value: d.value } : {}) });
      } else if (d.kind === 'endpoint') {
        data = await post(`/keys/screening-endpoint/${encodeURIComponent(d.engine)}`, { value: d.value });
      } else {
        data = await post('/keys/cookie', { value: d.value });
      }
      d.value = ''; dialog = null;
      notifyShell();
      // A key Roblox refused is kept (its card says so), but the toast says it at once rather than "Key added".
      const added = d.kind === 'add' || replacingSecret ? (data?.keys ?? []).find((x) => (d.kind === 'add' ? !before.has(x.id) : x.id === d.id)) : null;
      const refused = added && ['bad', 'expired', 'off', 'failed'].includes(added.status) ? keyStatusWord(added.status) : null;
      showToast(refused ? `${d.kind === 'add' ? 'Key added' : 'Key updated'}, but Roblox says: ${refused.toLowerCase()}` : d.kind === 'cookie' ? 'Cookie saved' : d.kind === 'endpoint' ? 'Endpoint key saved' : d.kind === 'add' ? 'Key added' : replacingSecret ? 'Key updated' : 'Key renamed');
    } catch (e) {
      d.busy = false; d.error = humanError(e);
    }
    drawDialog(); draw();
  }

  function drawDialog() {
    if (!dialog) { render(dialogEl); return; }
    const d = dialog;
    const close = () => { dialog = null; drawDialog(); };
    const isCookie = d.kind === 'cookie';
    const isEndpoint = d.kind === 'endpoint';
    const isEdit = d.kind === 'edit';
    const title = d.kind === 'add' ? 'Add Open Cloud key' : isEdit ? `Edit ${d.origLabel || 'key'}` : isEndpoint ? `${ENDPOINT_ENGINES[d.engine] ?? ''} endpoint key`.trim() : 'Set Roblox cookie';
    const busyLabel = (isEdit && !d.value.trim()) || isEndpoint ? 'Saving…' : 'Checking with Roblox…';
    render(dialogEl, h('div', { class: 'scrim', onclick: (e) => { if (e.target === e.currentTarget && !d.busy) close(); } },
      h('div', { class: 'window dlg wdlg narrow', role: 'dialog', 'aria-modal': 'true', onkeydown: (e) => { if (e.key === 'Escape' && !d.busy) close(); } },
        h('div', { class: 'wdlg-h' }, h('h2', null, title),
          closeButton(close, { disabled: d.busy })),
        h('div', { class: 'wdlg-b', style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
          !isCookie && !isEndpoint ? h('label', { style: { display: 'flex', flexDirection: 'column', gap: '5px', fontSize: '12.5px' } },
            h('span', { class: 'muted' }, 'Name'),
            h('input', {
              class: 'field', name: 'label', value: d.label, placeholder: 'e.g. mainaccount', autocomplete: 'off',
              oninput: (e) => { d.label = e.target.value; },
              onkeydown: (e) => { if (e.key === 'Enter') void saveDialog(); },
            })) : null,
          h('label', { style: { display: 'flex', flexDirection: 'column', gap: '5px', fontSize: '12.5px' } },
            h('span', { class: 'muted' }, isCookie ? '.ROBLOSECURITY' : isEdit ? 'New key (optional)' : 'API key'),
            h('input', {
              class: 'field', type: 'password', value: d.value, autocomplete: 'off', spellcheck: 'false',
              placeholder: isCookie ? 'Paste .ROBLOSECURITY' : isEdit ? 'Leave empty to keep the current key' : isEndpoint ? "Paste the endpoint's API key" : 'Paste Open Cloud API key',
              oninput: (e) => { d.value = e.target.value; },
              onkeydown: (e) => { if (e.key === 'Enter') void saveDialog(); },
            })),
          h('p', { class: 'muted', style: { margin: 0, fontSize: '12px' } }, isEdit
            ? 'Leave New key empty to only rename. The old secret is never shown.'
            : 'Stored in the OS secret store. Secret values are never shown again.'),
          d.kind === 'add' ? h('p', { class: 'muted', style: { margin: 0, fontSize: '12px' } },
            h('a', { class: 'ky-link', href: 'https://create.roblox.com/dashboard/credentials', target: '_blank', rel: 'noopener' }, 'Make a key on Roblox'),
            ': Creator Dashboard › Credentials. Give it the scopes listed under Which key signs what.') : null),
        h('div', { class: 'wdlg-f' },
          d.busy ? h('span', { class: 'wait' }, busyLabel) : d.error ? h('span', { style: { color: 'var(--critical)', fontSize: '12px' } }, d.error) : h('span'),
          h('div', { class: 'r' },
            h('button', { class: 'btn', onclick: close, disabled: d.busy }, 'Cancel'),
            h('button', { class: 'btn primary', onclick: () => void saveDialog(), disabled: d.busy }, d.kind === 'add' ? 'Add key' : 'Save'))))));
  }

  function draw() {
    if (!data) { render(content, h('div', { class: 'empty' }, error ?? 'Loading…')); return; }
    const keys = data.keys ?? [];
    const useSlots = (data.slots ?? []).filter((s) => s.use !== 'openCloud' && !s.generic);
    const keyById = new Map(keys.map((k) => [k.id, k]));

    const maxNameLen = Math.max(16, ...keys.map((k) => String(k.label || '').length));
    const dropWidth = `${Math.min(300, Math.max(228, maxNameLen * 8 + 92))}px`;

    render(content,
      // 1. KEYS LIST ABOVE THE SLOT ROWS (the user's pick!)
      h('section', { 'aria-label': 'API keys' },
        h('div', { class: 'ky-h' },
          h('h2', null, 'API keys')),
        keys.length
          ? h('div', { class: 'ky-keys-grid' }, keys.map((k) => keyCard(k, keys, useSlots)))
          : h('div', { class: 'card empty sm ky-empty' },
            h('span', null, 'No Open Cloud keys yet. Agents need one to upload.', ' ', h('a', { class: 'ky-link', href: 'https://create.roblox.com/dashboard/credentials', target: '_blank', rel: 'noopener' }, 'Make one on Roblox')),
            hub ? h('button', { class: 'btn small primary', onclick: () => openDialog('add') }, '+ Add key') : null)),

      // 2. WHICH KEY SIGNS WHAT (slot table). Each key's scopes are listed in its card.
      h('section', { 'aria-label': 'Which key signs what' },
        h('div', { class: 'ky-h' },
          h('h2', null, 'Which key signs what')),
        h('div', { class: 'card', style: { '--ky-drop-w': dropWidth } },
          h('ul', { class: 'ky-slots' }, useSlots.map((s) => slotRow(s, keys, keyById, useSlots))))),

      // 3. ROBLOX COOKIE (user-managed; for badge icons & cookie place downloads)
      cookieSection(),

      // 4. SCREENING ENDPOINT KEYS (screening.codexEndpoint's and screening.claudeEndpoint's keys; the addresses are in Settings)
      endpointSection());
  }

  function keyCard(k, allKeys, slots) {
    const isHeld = isKeyHeld(k);
    const manual = isHeld && isManualHold(k);
    const isCrit = !isHeld && ['expired', 'off', 'bad', 'failed', 'missing'].includes(k.status);
    const isWarn = !isHeld && k.status === 'short';
    const pinned = slots.filter((s) => !s.fallback && s.keyId === k.id);
    const owner = ownerTag(k);
    // The slot table below says what each key fills; the card only says when a key fills nothing.
    const summaryText = pinned.length ? '' : 'In no slot · signs nothing';
    const clearBusy = busyId === `clear:${k.id}`;
    const holdBusy = busyId === `hold:${k.id}`;
    const heldWhen = k.held?.at ? agoText(k.held.at) : '';
    const manualReason = manual && typeof k.held?.reason === 'string' ? k.held.reason.trim() : '';
    // One short line under the name (the user: "make this shorter, like a red stroke, like the rest of the error stuff").
    const heldWord = manual ? 'On hold (you)' : 'Account moderated';
    const heldLine = manual ? (manualReason || 'Nothing signs with it') : 'Clear it once the ban is over';
    // Roblox's long moderation sentence is never shown: the red line says it (the user 2026-12-06: "remove the technical
    // drop down and thing inside of it on the held accounts").
    const clearHold = async () => {
      busyId = `clear:${k.id}`; draw();
      try { data = await post(`/keys/${encodeURIComponent(k.id)}/clear-hold`, {}); showToast(`Cleared hold on ${k.label}`); }
      catch (e) { showToast(humanError(e, 'Could not clear hold.')); }
      busyId = null; notifyShell(); draw();
    };

    const putOnHold = async () => {
      if (holdBusy) return;
      busyId = `hold:${k.id}`; draw();
      try {
        const reason = holdReason.trim().slice(0, 200);
        data = await post(`/keys/${encodeURIComponent(k.id)}/hold`, reason ? { reason } : {});
        holdingKeyId = null; holdReason = '';
        showToast(`Put ${k.label} on hold`);
      } catch (e) {
        showToast(humanError(e, 'Could not put key on hold.'));
      }
      busyId = null; notifyShell(); draw();
    };

    const card = h('div', {
      class: `ky-key-card${isCrit ? ' crit' : ''}${isHeld ? ' held' : ''}${draggingKeyId === k.id ? ' dragging-src' : ''}`,
      draggable: hub ? 'true' : 'false',
      ondragstart: (e) => {
        draggingKeyId = k.id;
        e.dataTransfer?.setData('text/plain', k.id);
        root.classList.add('dragging');
        card.classList.add('dragging-src');
      },
      ondragend: () => {
        draggingKeyId = null;
        root.classList.remove('dragging');
        card.classList.remove('dragging-src');
      },
    },
    h('div', { class: 'ky-key-h' },
      h('span', { class: 'grip', 'aria-hidden': 'true' }, icon('grip')),
      // The name opens nothing: its scopes are listed under it.
      h('span', { class: 'ky-key-name' },
        h('span', { class: 'nm' }, k.label),
        owner && owner.toLowerCase() !== `@${String(k.label || '').toLowerCase()}` ? h('span', { class: 'own' }, owner) : null),
      isHeld
        ? h('span', { class: `ky-key-st${manual ? '' : ' crit'}` }, problemIcon(manual ? 'keyOnHold' : 'keyHeld'), heldWord)
        : h('span', { class: `ky-key-st${isCrit ? ' crit' : isWarn ? ' warn' : ''}` },
          isCrit ? problemIcon(k.status === 'failed' ? 'keyCheckFailed' : 'keyInvalid') : isWarn ? problemIcon('scopeMissing') : null,
          // A fine key says nothing (grey when fine); the rest in words.
          k.status === 'ok' ? '' : keyStatusWord(k.status))),
    isHeld
      ? h('div', { class: 'ky-key-sub ky-held-line' }, h('span', { class: 'ky-held-txt' }, heldLine), heldWhen ? h('span', { class: 'ky-held-when' }, `· ${heldWhen}`) : null)
      : summaryText ? h('div', { class: 'ky-key-sub' }, summaryText) : null,
    // Its scopes, one quiet line each, only what it has.
    (() => {
      const scopes = keyScopes(k);
      return scopes.length ? h('ul', { class: 'ky-scopes' }, scopes.map((s) => h('li', null, h('span', { class: 'k' }, s.label), h('span', { class: 'v' }, s.ops)))) : null;
    })(),
    // What its slots need and it lacks, and where that is changed.
    (() => {
      const lacks = isWarn ? [...new Set(pinned.flatMap((s) => s.missing ?? []).map((n) => `${scopeWord(n.name)} ${String(n.operation).replace(/-/g, ' ')}`))] : [];
      return lacks.length ? h('div', { class: 'ky-lacks' }, h('span', null, `Missing: ${lacks.join(', ')}`), h('a', { class: 'ky-link', href: 'https://create.roblox.com/dashboard/credentials', target: '_blank', rel: 'noopener' }, 'Change on Roblox')) : null;
    })(),
    removingKeyId === k.id
      ? h('div', { class: 'inline-ask bad' },
        h('p', null, h('b', null, `Remove ${k.label}?`), pinned.length ? ` ${pinned.length} pinned ${pinned.length === 1 ? 'slot' : 'slots'} will have no key.` : ' No slots pinned.'),
        h('div', { class: 'inline-ask-b' },
          h('button', { class: 'btn small danger', disabled: removeBusy, onclick: () => void removeKey(k) }, removeBusy ? 'Removing…' : 'Remove key'),
          h('button', { class: 'btn small', disabled: removeBusy, onclick: () => { removingKeyId = null; draw(); } }, 'Cancel')))
      : holdingKeyId === k.id
        ? h('div', { class: 'inline-ask ky-hold-ask' },
          h('p', null, h('b', null, `Put ${k.label} on hold?`), ' Nothing signs with it until you clear the hold.'),
          h('input', {
            class: 'field ky-hold-in', type: 'text', maxlength: 200, value: holdReason,
            placeholder: 'Reason (optional)',
            oninput: (e) => { holdReason = e.target.value; },
            onkeydown: (e) => {
              if (e.key === 'Enter') { e.preventDefault(); void putOnHold(); }
              else if (e.key === 'Escape') { holdingKeyId = null; holdReason = ''; draw(); }
            },
          }),
          h('div', { class: 'inline-ask-b' },
            h('button', { class: 'btn small warn', disabled: holdBusy, onclick: () => void putOnHold() }, holdBusy ? 'Holding…' : 'Put on hold'),
            h('button', { class: 'btn small', disabled: holdBusy, onclick: () => { holdingKeyId = null; holdReason = ''; draw(); } }, 'Cancel')))
        : hub && isHeld ? h('div', { class: 'ky-key-acts' },
          h('button', {
            class: 'btn small', disabled: clearBusy,
            onclick: () => void clearHold(),
          }, clearBusy ? 'Clearing…' : 'Clear hold'),
          h('button', { class: 'btn small ghost', onclick: () => openDialog('edit', k) }, 'Edit'),
          h('button', { class: 'btn small ghost', onclick: () => { removingKeyId = k.id; holdingKeyId = null; draw(); } }, 'Remove'))
        : hub ? h('div', { class: 'ky-key-acts' },
          h('button', { class: 'btn small', disabled: busyId === k.id, onclick: async () => { busyId = k.id; draw(); try { data = await post(`/keys/${encodeURIComponent(k.id)}/check`, {}); showToast(`Refreshed ${k.label}`); } catch (e) { showToast(humanError(e)); } busyId = null; notifyShell(); draw(); } }, busyId === k.id ? 'Refreshing…' : 'Refresh'),
          h('button', { class: 'btn small ghost', onclick: () => openDialog('edit', k) }, 'Edit'),
          h('button', { class: 'btn small ghost', onclick: () => { holdingKeyId = k.id; holdReason = ''; removingKeyId = null; draw(); } }, 'Hold'),
          h('button', { class: 'btn small ghost', onclick: () => { removingKeyId = k.id; holdingKeyId = null; draw(); } }, 'Remove')) : null);
    return card;
  }

  function slotRow(slot, keys, keyById, allSlots) {
    const isStudioOnly = Boolean(slot.studioOnly);
    const isStudio = Boolean(slot.studio || isStudioOnly);
    const k = !isStudio && !slot.fallback && slot.keyId ? keyById.get(slot.keyId) : null;
    const isHeldSlot = !isStudio && !slot.fallback && (slot.status === 'moderated' || slot.status === 'held' || isKeyHeld(k));
    const isWarn = !isStudio && !slot.fallback && !isHeldSlot && slot.status === 'missing';
    const isCrit = !isStudio && !slot.fallback && !isHeldSlot && slot.status === 'failed';
    const isFocused = focusSlot === slot.use;
    const isMenu = openMenuSlot === slot.use;
    const owner = ownerTag(k);
    const placeFallback = slot.use === 'place'
      ? (slot.downloadFallback !== undefined ? slot.downloadFallback : (isHeldSlot ? downloadFallbackKey(keys, slot.keyId) : null))
      : null;

    const dropEl = h('div', {
      class: `ky-drop${isStudioOnly ? ' locked' : ''}${isWarn ? ' warn' : ''}${isCrit ? ' crit' : ''}`,
      tabindex: 0, role: 'button', 'aria-haspopup': 'menu', 'aria-expanded': String(isMenu),
      'data-slot': slot.use,
      onclick: (e) => { e.stopPropagation(); openMenuSlot = isMenu ? null : slot.use; draw(); },
      onkeydown: (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openMenuSlot = isMenu ? null : slot.use; draw(); }
        else if (!isStudioOnly && (e.key === 'Delete' || e.key === 'Backspace') && slot.keyId && !slot.fallback && hub) { e.preventDefault(); void assignSlot(slot.use, null); }
        else if (e.key === 'Escape' && isMenu) { e.preventDefault(); openMenuSlot = null; draw(); }
      },
      ondragover: (e) => {
        if (!hub || isStudioOnly) return;
        e.preventDefault();
        const dk = keyById.get(draggingKeyId);
        const chk = dk ? keyHasScopes(dk, slot) : { state: 'ok' };
        dropEl.classList.remove('over-ok', 'over-warn');
        dropEl.classList.add(chk.state === 'warn' ? 'over-warn' : 'over-ok');
      },
      ondragleave: () => { dropEl.classList.remove('over-ok', 'over-warn'); },
      ondrop: (e) => {
        if (isStudioOnly) return;
        e.preventDefault();
        dropEl.classList.remove('over-ok', 'over-warn');
        const id = e.dataTransfer?.getData('text/plain') || draggingKeyId;
        if (id && hub) void assignSlot(slot.use, id);
      },
    },
    isStudio
      ? h('span', { class: 'ky-slot-note studio' }, slot.keyLabel || STUDIO_LABEL)
      : !slot.keyId || slot.fallback
        ? h('span', { class: 'ky-slot-note' }, 'No key')
        : h('span', { class: `ky-kchip ${isCrit ? 'crit' : isWarn ? 'warn' : isHeldSlot ? 'held' : 'ok'}` },
          h('span', { class: 'ky-kchip-nm' }, slot.keyLabel),
          owner && owner.toLowerCase() !== `@${String(slot.keyLabel || '').toLowerCase()}` ? h('span', { class: 'own' }, owner) : null),
    // No hover button (the user 2026-12-07): "No key" in the slot's menu, or Delete, clears it.
    h('span', { class: 'chev', 'aria-hidden': 'true' }, '▾'));

    // Short words on the right, each with its problem's icon beside it (as the key rows above); the
    // exact scope is marked amber in the line under the slot name.
    const heldManual = isHeldSlot && (slot.status === 'held' || isManualHold(k));
    const slotWhy = isHeldSlot
      ? h('span', { class: `ky-slot-why ${heldManual ? 'muted' : 'crit'}` }, problemIcon(heldManual ? 'keyOnHold' : 'keyHeld'), heldManual ? 'On hold (you)' : 'Account moderated')
      : isWarn
        ? null
        : isCrit
          ? h('span', { class: 'ky-slot-why crit' }, problemIcon('keyCheckFailed'), 'Check failed')
          : slot.warning
            ? h('span', { class: 'ky-slot-why muted' }, slot.warning)
            : null;

    // Scopes are raw detail: the row's tooltip has them all; the line shows only the ones its key lacks.
    const parts = scopeParts(slot, allSlots);
    const slotQual = [
      placeFallback?.label ? h('span', null, `Test copies download with ${placeFallback.label} meanwhile`) : null,
      // In the words Roblox's key page uses (Asset permissions · write), never the raw scope code (no codes on screen).
      ...parts.filter((x) => x.miss).map((x) => h('span', { class: 'miss' }, `Needs ${x.w ?? x.t}`)),
    ].filter(Boolean).flatMap((el, i) => (i ? [' · ', el] : [el]));

    return h('li', { class: `ky-slot-row${isWarn ? ' warn' : ''}${isCrit ? ' crit' : ''}${isFocused ? ' focus-hi' : ''}` },
      h('div', { class: 'ky-slot-l' },
        h('span', { class: 'ky-slot-nm' }, slot.label || slot.use),
        slotQual.length ? h('span', { class: 'ky-slot-qual' }, slotQual) : null),
      slotWhy,
      dropEl,
      isMenu ? slotMenu(slot, keys) : null);
  }

  function slotMenu(slot, keys) {
    const isStudioOnly = Boolean(slot.studioOnly);
    const isStudio = Boolean(slot.studio || isStudioOnly);
    const chkMark = (on) => h('span', { class: 'ky-menu-chk', 'aria-hidden': 'true' }, on ? '✓' : '');
    if (isStudioOnly) {
      return h('div', { class: 'ky-menu', role: 'menu', onclick: (e) => e.stopPropagation() },
        h('button', {
          class: 'ky-menu-item on', role: 'menuitemradio', 'aria-checked': 'true',
          onclick: () => { openMenuSlot = null; draw(); },
        }, chkMark(true), h('span', null, slot.keyLabel || STUDIO_LABEL)));
    }
    const noKeyOn = !isStudio && (!slot.keyId || slot.fallback);
    const canStudio = slotSupportsStudio(slot);
    const candById = new Map((slot.candidates ?? []).map((c) => [c.keyId, c]));
    return h('div', { class: 'ky-menu', role: 'menu', onclick: (e) => e.stopPropagation() },
      h('button', {
        class: `ky-menu-item${noKeyOn ? ' on' : ''}`, role: 'menuitemradio', 'aria-checked': String(noKeyOn),
        onclick: () => void assignSlot(slot.use, null),
      }, chkMark(noKeyOn), h('span', null, 'No key')),
      canStudio ? h('button', {
        class: `ky-menu-item${isStudio ? ' on' : ''}`, role: 'menuitemradio', 'aria-checked': String(isStudio),
        onclick: () => void assignSlot(slot.use, STUDIO),
      }, chkMark(isStudio), h('span', null, STUDIO_LABEL)) : null,
      keys.length ? h('div', { class: 'ky-menu-sep' }) : null,
      keys.map((k) => {
        const cand = candById.get(k.id);
        const isHeld = Boolean(cand?.held) || isKeyHeld(k);
        const chk = keyHasScopes(k, slot);
        const on = !isStudio && !slot.fallback && slot.keyId === k.id;
        const owner = ownerTag(k);
        const note = cand
          ? (!cand.ok ? (cand.warning || (cand.held ? 'held' : cand.unchecked ? 'unchecked' : 'missing permission')) : '')
          : (isHeld ? (isManualHold(k) ? 'on hold (you)' : 'held') : chk.state === 'warn' ? 'missing permission' : chk.state === 'unchecked' ? 'unchecked' : '');
        const noteWarn = cand ? (!cand.ok && !cand.held && !cand.unchecked) : (!isHeld && chk.state === 'warn');
        return h('button', {
          class: `ky-menu-item${on ? ' on' : ''}`, role: 'menuitemradio', 'aria-checked': String(on),
          onclick: () => void assignSlot(slot.use, k.id),
        },
        chkMark(on),
        h('span', { class: 'ky-menu-lbl' }, k.label, owner && owner.toLowerCase() !== `@${String(k.label || '').toLowerCase()}` ? h('span', { class: 'muted', style: { fontSize: '11.5px', marginLeft: '5px' } }, owner) : null),
        note ? h('span', { class: `r${noteWarn ? ' warn' : ''}` }, note) : null);
      }),
      hub ? [h('div', { class: 'ky-menu-sep' }),
        h('button', { class: 'ky-menu-item', role: 'menuitem', onclick: () => { openMenuSlot = null; openDialog('add', null, slot.use); } }, chkMark(false), h('span', null, '+ Add new key…'))] : null);
  }

  /** A cookie button's call: its answer replaces the page's data; a refusal is one plain toast, never an uncaught error. */
  async function cookieCall(/** @type {() => Promise<*>} */ call, /** @type {string} */ done, /** @type {string} */ failed) {
    try {
      data = await call();
      removingCookie = false;
      showToast(done);
      notifyShell();
    } catch (e) {
      showToast(humanError(e, failed));
    }
    draw();
  }

  function cookieSection() {
    const c = data.cookie ?? { set: false };
    const bad = c.set && c.valid === false;
    return h('section', { 'aria-label': 'Roblox cookie' },
      h('div', { class: 'ky-h quiet' }, h('h2', null, 'Roblox cookie'), h('span', { class: 'cap' }, 'Badge icons & cookie place downloads')),
      h('div', { class: 'card' },
        removingCookie ? h('div', { class: 'inline-ask bad', style: { margin: '10px' } },
          h('p', null, h('b', null, 'Remove .ROBLOSECURITY?'), ' Badge icon uploads stop until replaced.'),
          h('div', { class: 'inline-ask-b' },
            h('button', { class: 'btn small danger', onclick: () => void cookieCall(() => del('/keys/cookie'), 'Cookie removed', 'Could not remove the cookie.') }, 'Remove cookie'),
            h('button', { class: 'btn small', onclick: () => { removingCookie = false; draw(); } }, 'Cancel')))
          : h('div', { class: `ky-row${bad ? ' crit' : ''}` },
            h('b', { class: 'ink' }, '.ROBLOSECURITY'),
            c.who ? h('span', { class: 'muted' }, `· @${c.who}`) : !c.set ? h('span', { class: 'muted' }, '· Not set') : null,
            h('span', { class: `r${bad ? ' crit' : ''}` },
              c.set ? [
                bad ? problemIcon('cookieInvalid') : null,
                h('span', null, bad ? 'Invalid' : c.valid ? 'Valid' : 'Not checked'),
                hub ? [
                  h('button', { class: 'btn small', onclick: () => void cookieCall(() => post('/keys/cookie/check', {}), 'Checked cookie', 'Could not check the cookie.') }, 'Check'),
                  h('button', { class: 'btn small', onclick: () => openDialog('cookie') }, 'Replace'),
                  h('button', { class: 'btn small', onclick: () => { removingCookie = true; draw(); } }, 'Remove'),
                ] : null,
              ] : (hub ? h('button', { class: 'btn small', onclick: () => openDialog('cookie') }, 'Set cookie') : null)))));
  }

  /** Opens the endpoint key dialog for one screening engine. @param {string} engine */
  function openEndpointDialog(engine) {
    openDialog('endpoint');
    dialog.engine = engine;
    drawDialog();
    /** @type {HTMLInputElement|null} */ (dialogEl.querySelector('input[type=password]'))?.focus();
  }

  /** The keys for the screening engines' custom endpoints (Settings, by Search: Codex / Claude Code endpoint): set or not, never the value. */
  function endpointSection() {
    const all = data.screeningEndpoints ?? {};
    const call = (/** @type {() => Promise<*>} */ fn, /** @type {string} */ done, /** @type {string} */ failed) => async () => {
      try { data = await fn(); removingEndpointKey = null; showToast(done); } catch (err) { showToast(humanError(err, failed)); }
      draw();
    };
    const row = (/** @type {string} */ engine, /** @type {string} */ label) => {
      const e = all[engine] ?? { set: false };
      if (removingEndpointKey === engine) {
        return h('div', { class: 'inline-ask bad', style: { margin: '10px' } },
          h('p', null, h('b', null, `Remove the ${label} endpoint key?`), engine === 'claude' ? ' Claude Code screenings through the endpoint stop until you set one.' : ' Codex sends no key to the endpoint until you set one.'),
          h('div', { class: 'inline-ask-b' },
            h('button', { class: 'btn small danger', onclick: call(() => del(`/keys/screening-endpoint/${engine}`), 'Endpoint key removed', 'Could not remove the key.') }, 'Remove key'),
            h('button', { class: 'btn small', onclick: () => { removingEndpointKey = null; draw(); } }, 'Cancel')));
      }
      return h('div', { class: 'ky-row' },
        h('b', { class: 'ink' }, `${label} key`),
        h('span', { class: 'muted' }, e.set ? `· Set ${e.setAt ? agoText(e.setAt) : ''}`.trim() : '· Not set'),
        h('span', { class: 'r' },
          hub ? (e.set ? [
            h('button', { class: 'btn small', onclick: () => openEndpointDialog(engine) }, 'Replace'),
            h('button', { class: 'btn small', onclick: () => { removingEndpointKey = engine; draw(); } }, 'Remove'),
          ] : h('button', { class: 'btn small', onclick: () => openEndpointDialog(engine) }, 'Set key')) : null));
    };
    // Nobody uses one: nothing to show.
    if (!Object.keys(ENDPOINT_ENGINES).some((engine) => all[engine]?.set || all[engine]?.address)) return null;
    return h('section', { 'aria-label': 'Screening endpoint keys' },
      h('div', { class: 'ky-h quiet' }, h('h2', null, 'Screening endpoints')),
      h('div', { class: 'card' }, ...Object.entries(ENDPOINT_ENGINES).map(([engine, label]) => row(engine, label))));
  }

  const onDocClick = () => {
    if (!root.isConnected) return;
    if (openMenuSlot) { openMenuSlot = null; draw(); }
  };
  document.addEventListener('click', onDocClick);
  const cachedKeys = peekShared('/keys');
  if (cachedKeys) {
    data = cachedKeys;
    refreshSig = JSON.stringify([data, error, Math.floor(Date.now() / 60000)]);
    draw();
  }
  const stop = poll(refresh, POLL_MS, { active: () => root.isConnected });
  return () => { alive = false; stop(); document.removeEventListener('click', onDocClick); render(ctx.actions()); };
}
