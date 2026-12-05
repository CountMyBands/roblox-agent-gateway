// Keys (the user's pick: Option B's layout, with the key list ABOVE the slot rows,
// not in a sidebar). Calm grey when healthy, amber only on missing scope / no key,
// red only on failed / signed out. Follow docs/DESIGN.md.
import { h, render, icon, ago, poll, humanError, showToast, notifyShell } from '../ui.js';
import { get, post, del, isHub } from '../api.js';

const POLL_MS = 5000;
const GENERIC = 'openCloud';
const GENERIC_TIP = "Signs agents' Open Cloud calls, and uploads whose own slot is empty. Empty: those calls use Studio's sign-in. A call this key has no permission for is refused, never sent another way.";
const GRANT_LABEL = "Let my game use what an alt uploads (can't be undone)";
const GRANT_TIP = "When a key from another account uploads audio, video, an animation, a MeshPart or a model for your game, also give your game permission to use it. Roblox can't undo a grant. Off: the approval card only warns.";

const REQUIRED_SCOPES = {
  image: [['asset', 'read'], ['asset', 'write']],
  audio: [['asset', 'read'], ['asset', 'write']],
  video: [['asset', 'read'], ['asset', 'write']],
  model: [['asset', 'read'], ['asset', 'write']],
  animation: [['asset', 'read'], ['asset', 'write']],
  gamepass: [['game-pass', 'write']],
  product: [['developer-product', 'write']],
  badge: [['legacy-universe.badge', 'write']],
  place: [['legacy-asset', 'manage'], ['universe-places', 'write']],
  openCloud: [],
};

function ownerTag(k) {
  if (!k) return '';
  if (k.owner?.name) return `@${k.owner.name}`;
  if (k.owner?.label && !/^User \d+$/.test(k.owner.label)) return `@${k.owner.label.replace(/^@/, '')}`;
  return '';
}

function keyHasScopes(key, use) {
  const req = REQUIRED_SCOPES[use] ?? [];
  if (!req.length) return { state: 'ok', missing: [] };
  if (!key?.check?.ok) return { state: key?.check ? 'crit' : 'unchecked', missing: [] };
  const granted = key.permissions?.granted ?? [];
  const has = (n, op) => granted.some((s) => s.name === n && (s.operations ?? []).includes(op));
  const missing = req.filter(([n, op]) => !has(n, op)).map(([n, op]) => `${n} ${op}`);
  return { state: missing.length ? 'warn' : 'ok', missing };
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

  const hub = isHub();
  let data = null;
  let map = null;
  let error = null;
  let openKey = ctx.query?.get('key') || null;
  let focusSlot = ctx.query?.get('focus') || null;
  let openMenuSlot = null;
  let swapMenuKey = null;
  let draggingKeyId = null;
  let renamingKeyId = null;
  let renameVal = '';
  let removingKeyId = null;
  let removingCookie = false;
  let askAutoGrant = false;
  let askSwap = null;
  let busyId = null;
  let dialog = null;
  let autoGrant = false;
  let alive = true;

  function drawActions() {
    render(ctx.actions(), hub ? h('button', { class: 'btn', onclick: () => openDialog('add') }, '+ Add key') : null);
  }
  drawActions();

  async function refresh() {
    try {
      [data, map] = await Promise.all([get('/keys'), get('/devices-map').catch(() => null)]);
      if (data?.options && typeof data.options.autoGrant === 'boolean') autoGrant = data.options.autoGrant;
      error = null;
    } catch (e) {
      error = e?.status === 403 || e?.status === 401 ? 'Keys are managed on the hub PC.' : 'Could not read keys.';
    }
    if (alive) draw();
  }

  async function assignSlot(use, keyId) {
    openMenuSlot = null;
    try {
      data = await post(`/keys/uses/${encodeURIComponent(use)}`, { keyId: keyId ?? null });
      notifyShell();
      const slot = (data.slots ?? []).find((s) => s.use === use);
      const k = (data.keys ?? []).find((x) => x.id === keyId);
      showToast(k ? `${slot?.label || use} → ${k.label}` : `${slot?.label || use} cleared`);
    } catch (e) {
      showToast(humanError(e, 'Could not assign key.'));
    }
    draw();
  }

  async function swapKeyFor(newKeyId, oldKeyId, confirmed = false) {
    swapMenuKey = null;
    if (!newKeyId || !oldKeyId || newKeyId === oldKeyId || !data) return;
    const slots = data.slots ?? [];
    const affected = slots.filter((s) => !s.fallback && s.keyId === oldKeyId).map((s) => s.use);
    if (!affected.length) { showToast('No slots pinned to that key.'); draw(); return; }
    const newK = (data.keys ?? []).find((x) => x.id === newKeyId);
    const shortUses = affected.filter((u) => keyHasScopes(newK, u).state === 'warn');
    if (shortUses.length && !confirmed) {
      askSwap = { newKeyId, oldKeyId, newLabel: newK?.label || 'this key', total: affected.length, shortCount: shortUses.length };
      draw();
      return;
    }
    askSwap = null;
    for (const use of affected) {
      data = await post(`/keys/uses/${encodeURIComponent(use)}`, { keyId: newKeyId });
    }
    notifyShell();
    const oldK = (data.keys ?? []).find((x) => x.id === oldKeyId);
    showToast(`Swapped ${affected.length} ${affected.length === 1 ? 'slot' : 'slots'} from ${oldK?.label} → ${newK?.label}`, {
      ms: 10000,
      undo: async () => {
        for (const use of affected) data = await post(`/keys/uses/${encodeURIComponent(use)}`, { keyId: oldKeyId });
        notifyShell();
        draw();
      },
    });
    draw();
  }

  async function toggleAutoGrant(confirmed = false) {
    const next = !autoGrant;
    if (next && !confirmed) {
      askAutoGrant = true;
      draw();
      return;
    }
    askAutoGrant = false;
    autoGrant = next;
    draw();
    try {
      data = await post('/keys/options', { autoGrant: next });
      notifyShell();
      showToast(next ? 'Auto-grant for alt uploads turned on' : 'Auto-grant turned off');
    } catch (e) {
      autoGrant = !next;
      showToast(humanError(e, 'Could not update auto-grant.'));
    }
    draw();
  }

  function openDialog(kind, key = null, pinSlot = null) {
    dialog = { kind, id: key?.id, label: key?.label ?? '', value: '', pinSlot, busy: false, error: null };
    drawDialog();
    /** @type {HTMLInputElement|null} */ (dialogEl.querySelector(kind === 'add' ? 'input[name=label]' : 'input[type=password]'))?.focus();
  }

  async function saveDialog() {
    if (!dialog || dialog.busy) return;
    const d = dialog;
    if (!d.value.trim() && d.kind !== 'replace') { d.error = d.kind === 'cookie' ? 'Paste the cookie.' : 'Paste the API key.'; drawDialog(); return; }
    d.busy = true; d.error = null; drawDialog();
    try {
      if (d.kind === 'add') {
        data = await post('/keys', { label: d.label.trim(), value: d.value, uses: d.pinSlot ? [d.pinSlot] : [] });
      } else if (d.kind === 'replace') {
        data = await post(`/keys/${encodeURIComponent(d.id)}`, { label: d.label.trim(), ...(d.value.trim() ? { value: d.value } : {}) });
      } else {
        data = await post('/keys/cookie', { value: d.value });
      }
      d.value = ''; dialog = null;
      notifyShell();
      showToast(d.kind === 'cookie' ? 'Cookie saved' : d.kind === 'add' ? 'Key added' : 'Key updated');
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
    const title = d.kind === 'add' ? 'Add Open Cloud key' : d.kind === 'replace' ? `Replace ${d.label || 'key'}` : 'Set Roblox cookie';
    render(dialogEl, h('div', { class: 'scrim', onclick: (e) => { if (e.target === e.currentTarget && !d.busy) close(); } },
      h('div', { class: 'window dlg wdlg narrow', role: 'dialog', 'aria-modal': 'true', onkeydown: (e) => { if (e.key === 'Escape' && !d.busy) close(); } },
        h('div', { class: 'wdlg-h' }, h('h2', null, title),
          h('button', { class: 'wdlg-x', 'aria-label': 'Close', onclick: close, disabled: d.busy }, icon('close'))),
        h('div', { class: 'wdlg-b', style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
          !isCookie ? h('label', { style: { display: 'flex', flexDirection: 'column', gap: '5px', fontSize: '12.5px' } },
            h('span', { class: 'muted' }, 'Name'),
            h('input', { class: 'field', name: 'label', value: d.label, placeholder: 'e.g. mainaccount', autocomplete: 'off', oninput: (e) => { d.label = e.target.value; } })) : null,
          h('label', { style: { display: 'flex', flexDirection: 'column', gap: '5px', fontSize: '12.5px' } },
            h('span', { class: 'muted' }, isCookie ? '.ROBLOSECURITY' : 'API key'),
            h('input', { class: 'field', type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: isCookie ? 'Paste .ROBLOSECURITY' : 'Paste Open Cloud API key', oninput: (e) => { d.value = e.target.value; }, onkeydown: (e) => { if (e.key === 'Enter') void saveDialog(); } })),
          h('p', { class: 'muted', style: { margin: 0, fontSize: '12px' } }, 'Stored in the OS secret store. Secret values are never shown again.')),
        h('div', { class: 'wdlg-f' },
          d.busy ? h('span', { class: 'wait' }, 'Checking with Roblox…') : d.error ? h('span', { style: { color: 'var(--critical)', fontSize: '12px' } }, d.error) : h('span'),
          h('div', { class: 'r' },
            h('button', { class: 'btn', onclick: close, disabled: d.busy }, 'Cancel'),
            h('button', { class: 'btn primary', onclick: () => void saveDialog(), disabled: d.busy }, d.kind === 'add' ? 'Add key' : 'Save'))))));
  }

  function draw() {
    if (!data) { render(content, h('div', { class: 'empty' }, error ?? 'Loading…')); return; }
    const keys = data.keys ?? [];
    const slots = data.slots ?? [];
    const keyById = new Map(keys.map((k) => [k.id, k]));
    const useSlots = slots.filter((s) => s.use !== GENERIC);
    const genericSlot = slots.find((s) => s.use === GENERIC) ?? null;

    render(content,
      // 1. KEYS LIST ABOVE THE SLOT ROWS (the user's pick!)
      h('section', { 'aria-label': 'API keys' },
        h('div', { class: 'ky-h' },
          h('h2', null, 'API keys'),
          h('span', { class: 'cap' }, `${keys.length} ${keys.length === 1 ? 'key' : 'keys'} · drag onto any slot below · secrets never shown`)),
        keys.length
          ? h('div', { class: 'ky-keys-grid' }, keys.map((k) => keyCard(k, keys, slots)))
          : h('div', { class: 'card ky-empty' },
            h('span', null, "No Open Cloud keys yet. Agents' Open Cloud calls use Studio's sign-in."),
            hub ? h('button', { class: 'btn small primary', onclick: () => openDialog('add') }, '+ Add key') : null)),

      // 2. WHICH KEY SIGNS WHAT (9 use slots + Generic + Auto-grant switch)
      h('section', { 'aria-label': 'Which key signs what' },
        h('div', { class: 'ky-h' },
          h('h2', null, 'Which key signs what'),
          h('span', { class: 'cap' }, 'Drag a key onto a slot, or click a slot to change')),
        h('div', { class: 'card' },
          h('ul', { class: 'ky-slots' }, useSlots.map((s) => slotRow(s, keys, keyById))),
          genericSlot ? h('ul', { class: 'ky-slots generic' }, slotRow(genericSlot, keys, keyById)) : null,
          h('div', { class: 'ky-opt-row' },
            h('div', { class: 'tx', 'data-tip': GRANT_TIP },
              h('div', { class: 't' }, GRANT_LABEL),
              h('div', { class: 's' }, 'Automatically grants your game permission when an alt key uploads audio, video, models, or animations.')),
            h('button', {
              class: `switch${autoGrant ? ' on' : ''}`, type: 'button', role: 'switch',
              'aria-checked': String(autoGrant), 'aria-label': GRANT_LABEL,
              disabled: !hub, onclick: () => void toggleAutoGrant(),
            })),
          askAutoGrant ? h('div', { class: 'inline-ask', style: { margin: '0 14px 12px' } },
            h('p', null, h('b', null, 'Turn on automatic grants for alt uploads?'), " Roblox can't undo a grant once given. You can turn this off anytime for future uploads."),
            h('div', { class: 'inline-ask-b' },
              h('button', { class: 'btn small warn', onclick: () => void toggleAutoGrant(true) }, 'Turn on auto-grant'),
              h('button', { class: 'btn small', onclick: () => { askAutoGrant = false; draw(); } }, 'Keep off'))) : null)),

      // 3. LOWER QUIET SECTIONS (Roblox cookie, Studio sign-in, collapsed Gateway secrets)
      cookieSection(),
      signInSection(),
      (data.gateway ?? []).length ? h('details', { class: 'card ky-fold' },
        h('summary', null, h('span', null, '▸'), icon('lock'), h('span', null, 'Gateway secrets'), h('span', { class: 'r' }, `${data.gateway.length} internal tokens · read-only`)),
        h('div', null, data.gateway.map((g) => h('div', { class: 'ky-row' },
          h('span', null, g.what),
          g.tokens > 1 ? h('span', { class: 'muted' }, `· ${g.tokens} tokens`) : null,
          h('span', { class: 'r' }, g.setAt ? `Set ${new Date(g.setAt).toLocaleDateString([], { day: 'numeric', month: 'short' })}` : ''))))) : null);
  }

  function keyCard(k, allKeys, slots) {
    const isOpen = openKey === k.id;
    const isCrit = ['expired', 'off', 'bad', 'failed', 'missing'].includes(k.status);
    const isWarn = k.status === 'short';
    const pinned = slots.filter((s) => !s.fallback && s.keyId === k.id);
    const others = allKeys.filter((o) => o.id !== k.id && slots.some((s) => !s.fallback && s.keyId === o.id));
    const owner = ownerTag(k);
    const summaryText = pinned.length
      ? `Fills ${pinned.slice(0, 3).map((s) => s.label).join(', ')}${pinned.length > 3 ? ` +${pinned.length - 3}` : ''}`
      : 'Not pinned to any slot';

    const card = h('div', {
      class: `ky-key-card${isCrit ? ' crit' : ''}${draggingKeyId === k.id ? ' dragging-src' : ''}`,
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
      renamingKeyId === k.id
        ? h('input', {
          class: 'field', value: renameVal, style: { height: '24px', fontSize: '12.5px', flex: '1', minWidth: '0' },
          oninput: (e) => { renameVal = e.target.value; },
          onkeydown: async (e) => {
            if (e.key === 'Enter' && renameVal.trim()) {
              data = await post(`/keys/${encodeURIComponent(k.id)}`, { label: renameVal.trim() });
              renamingKeyId = null; showToast('Key renamed'); draw();
            } else if (e.key === 'Escape') { renamingKeyId = null; draw(); }
          },
        })
        : h('button', { class: 'ky-key-name', type: 'button', 'aria-expanded': String(isOpen), onclick: () => { openKey = isOpen ? null : k.id; draw(); } },
          h('span', { class: 'nm' }, k.label),
          owner && owner.toLowerCase() !== `@${String(k.label || '').toLowerCase()}` ? h('span', { class: 'own' }, owner) : null),
      h('span', { class: `ky-key-st${isCrit ? ' crit' : isWarn ? ' warn' : ''}` },
        isCrit ? h('span', { class: 'dot bad' }) : isWarn ? h('span', { class: 'dot warn' }) : null,
        k.status === 'ok' ? 'Scopes OK' : isWarn ? 'Missing scope' : k.status === 'unchecked' ? 'Unchecked' : k.status)),
    h('div', { class: 'ky-key-sub' }, `${summaryText}${k.check?.at ? ` · Checked ${ago(k.check.at) === 'now' ? 'just now' : `${ago(k.check.at)} ago`}` : ''}`),
    removingKeyId === k.id
      ? h('div', { class: 'inline-ask bad' },
        h('p', null, h('b', null, `Remove ${k.label}?`), pinned.length ? ` ${pinned.length} pinned ${pinned.length === 1 ? 'slot' : 'slots'} will fall back.` : ' No slots pinned.'),
        h('div', { class: 'inline-ask-b' },
          h('button', { class: 'btn small danger', onclick: async () => { data = await del(`/keys/${encodeURIComponent(k.id)}`); removingKeyId = null; notifyShell(); showToast(`Removed ${k.label}`); draw(); } }, 'Remove key'),
          h('button', { class: 'btn small', onclick: () => { removingKeyId = null; draw(); } }, 'Cancel')))
      : askSwap && askSwap.newKeyId === k.id
        ? h('div', { class: 'inline-ask' },
          h('p', null, h('b', null, `Swap ${askSwap.total} ${askSwap.total === 1 ? 'slot' : 'slots'} to ${askSwap.newLabel}?`), ` ${askSwap.shortCount} ${askSwap.shortCount === 1 ? 'slot lacks' : 'slots lack'} required scopes.`),
          h('div', { class: 'inline-ask-b' },
            h('button', { class: 'btn small warn', onclick: () => void swapKeyFor(askSwap.newKeyId, askSwap.oldKeyId, true) }, 'Swap anyway'),
            h('button', { class: 'btn small', onclick: () => { askSwap = null; draw(); } }, 'Cancel')))
        : hub ? h('div', { class: 'ky-key-acts' },
          others.length ? h('span', { class: 'ky-swap-wrap' },
            h('button', {
              class: 'btn small', type: 'button',
              onclick: (e) => { e.stopPropagation(); swapMenuKey = swapMenuKey === k.id ? null : k.id; draw(); },
            }, 'Swap in for ▾'),
            swapMenuKey === k.id ? h('div', { class: 'ky-swap-menu', role: 'menu', onclick: (e) => e.stopPropagation() },
              others.map((o) => h('button', { class: 'ky-menu-item', role: 'menuitem', onclick: () => void swapKeyFor(k.id, o.id) }, `Replace ${o.label}'s slots`))) : null) : null,
          h('button', { class: 'btn small', disabled: busyId === k.id, onclick: async () => { busyId = k.id; draw(); try { data = await post(`/keys/${encodeURIComponent(k.id)}/check`, {}); showToast(`Checked ${k.label}`); } catch (e) { showToast(humanError(e)); } busyId = null; notifyShell(); draw(); } }, busyId === k.id ? 'Checking…' : 'Check'),
          h('button', { class: 'btn small ghost', onclick: () => openDialog('replace', k) }, 'Replace'),
          h('button', { class: 'btn small ghost', onclick: () => { renamingKeyId = k.id; renameVal = k.label; draw(); } }, 'Rename'),
          h('button', { class: 'btn small ghost', onclick: () => { removingKeyId = k.id; draw(); } }, 'Remove')) : null,
    isOpen && (k.permissions?.granted ?? []).length ? h('div', { class: 'ky-scopes' },
      k.permissions.granted.map((s) => h('span', { class: 'ky-scope' }, '✓ ', `${s.name} ${(s.operations ?? []).join('/')}`))) : null);
    return card;
  }

  function slotRow(slot, keys, keyById) {
    const isGeneric = slot.use === GENERIC;
    const k = slot.keyId ? keyById.get(slot.keyId) : null;
    const isWarn = slot.status === 'missing' || (slot.status === 'none' && !isGeneric);
    const isCrit = slot.status === 'failed';
    const isFocused = focusSlot === slot.use;
    const isMenu = openMenuSlot === slot.use;
    const owner = ownerTag(k);

    const dropEl = h('div', {
      class: `ky-drop${!slot.keyId || slot.fallback ? ' empty' : ''}${isWarn ? ' warn' : ''}${isCrit ? ' crit' : ''}`,
      tabindex: 0, role: 'button', 'aria-haspopup': 'menu', 'aria-expanded': String(isMenu),
      'data-slot': slot.use,
      onclick: (e) => { e.stopPropagation(); openMenuSlot = isMenu ? null : slot.use; draw(); },
      onkeydown: (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openMenuSlot = isMenu ? null : slot.use; draw(); }
        else if ((e.key === 'Delete' || e.key === 'Backspace') && slot.keyId && !slot.fallback && hub) { e.preventDefault(); void assignSlot(slot.use, null); }
        else if (e.key === 'Escape' && isMenu) { e.preventDefault(); openMenuSlot = null; draw(); }
      },
      ondragover: (e) => {
        if (!hub) return;
        e.preventDefault();
        const dk = keyById.get(draggingKeyId);
        const chk = dk ? keyHasScopes(dk, slot.use) : { state: 'ok' };
        dropEl.classList.remove('over-ok', 'over-warn');
        dropEl.classList.add(chk.state === 'warn' ? 'over-warn' : 'over-ok');
      },
      ondragleave: () => { dropEl.classList.remove('over-ok', 'over-warn'); },
      ondrop: (e) => {
        e.preventDefault();
        dropEl.classList.remove('over-ok', 'over-warn');
        const id = e.dataTransfer?.getData('text/plain') || draggingKeyId;
        if (id && hub) void assignSlot(slot.use, id);
      },
    },
    isGeneric && !slot.keyId
      ? h('span', { class: 'ky-slot-note' }, "Uses Studio's sign-in")
      : !slot.keyId
        ? [h('span', { class: 'dot warn' }), h('span', { class: 'ky-slot-note warn' }, slot.why || 'No key · uploads refused')]
        : slot.fallback
          ? h('span', { class: 'ky-slot-note' }, `Uses ${slot.keyLabel} (Generic)`)
          : [
            h('span', { class: `ky-kchip ${slot.status === 'missing' ? 'warn' : slot.status === 'failed' ? 'crit' : 'ok'}` },
              slot.status === 'missing' ? h('span', { class: 'dot warn' }) : slot.status === 'failed' ? h('span', { class: 'dot bad' }) : h('span', { class: 'tick' }, '✓'),
              slot.keyLabel,
              owner && owner.toLowerCase() !== `@${String(slot.keyLabel || '').toLowerCase()}` ? h('span', { class: 'own' }, owner) : null),
            slot.status === 'missing' && slot.missing?.length
              ? h('span', { class: 'ky-slot-note warn' }, `missing ${slot.missing.map((m) => `${m.name} ${m.operation}`).join(', ')}`)
              : slot.status === 'failed' ? h('span', { class: 'ky-slot-note crit' }, 'check failed') : null,
          ],
    slot.keyId && !slot.fallback && hub ? h('button', {
      class: 'ky-unpin', type: 'button', title: 'Clear slot', 'aria-label': `Clear ${slot.label}`,
      onclick: (e) => { e.stopPropagation(); void assignSlot(slot.use, null); },
    }, '×') : null,
    h('span', { class: 'chev', 'aria-hidden': 'true' }, '▾'));

    return h('li', { class: `ky-slot-row${isGeneric ? ' generic' : ''}${isWarn ? ' warn' : ''}${isCrit ? ' crit' : ''}${isFocused ? ' focus-hi' : ''}` },
      h('div', { class: 'ky-slot-l', 'data-tip': isGeneric ? GENERIC_TIP : null },
        h('span', { class: 'ky-slot-nm' }, slot.label || slot.use),
        isGeneric ? h('span', { class: 'ky-slot-qual' }, "Agents' Open Cloud calls & empty slots") : slot.use === 'place' ? h('span', { class: 'ky-slot-qual' }, 'download + publish') : null),
      dropEl,
      isMenu ? slotMenu(slot, keys) : null);
  }

  function slotMenu(slot, keys) {
    const isGeneric = slot.use === GENERIC;
    return h('div', { class: 'ky-menu', role: 'menu', onclick: (e) => e.stopPropagation() },
      h('button', {
        class: `ky-menu-item${!slot.keyId || slot.fallback ? ' on' : ''}`, role: 'menuitemradio',
        onclick: () => void assignSlot(slot.use, null),
      }, isGeneric ? "Use Studio's sign-in" : 'Use fallback (Generic)'),
      h('div', { class: 'ky-menu-sep' }),
      keys.map((k) => {
        const chk = keyHasScopes(k, slot.use);
        const on = !slot.fallback && slot.keyId === k.id;
        const owner = ownerTag(k);
        return h('button', {
          class: `ky-menu-item${on ? ' on' : ''}`, role: 'menuitemradio',
          onclick: () => void assignSlot(slot.use, k.id),
        },
        h('span', null, k.label, owner && owner.toLowerCase() !== `@${String(k.label || '').toLowerCase()}` ? h('span', { class: 'muted', style: { fontSize: '11.5px', marginLeft: '5px' } }, owner) : null),
        h('span', { class: `r ${chk.state === 'warn' ? 'warn' : ''}` }, chk.state === 'ok' ? '✓' : chk.state === 'warn' ? 'missing scope' : 'unchecked'));
      }),
      hub ? [h('div', { class: 'ky-menu-sep' }),
        h('button', { class: 'ky-menu-item', role: 'menuitem', onclick: () => { openMenuSlot = null; openDialog('add', null, slot.use); } }, '+ Add new key…')] : null);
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
            h('button', { class: 'btn small danger', onclick: async () => { data = await del('/keys/cookie'); removingCookie = false; notifyShell(); showToast('Cookie removed'); draw(); } }, 'Remove cookie'),
            h('button', { class: 'btn small', onclick: () => { removingCookie = false; draw(); } }, 'Cancel')))
          : h('div', { class: `ky-row${bad ? ' crit' : ''}` },
            h('b', { class: 'ink' }, '.ROBLOSECURITY'),
            c.who ? h('span', { class: 'muted' }, `· @${c.who}`) : !c.set ? h('span', { class: 'muted' }, '· Not set') : null,
            h('span', { class: `r${bad ? ' crit' : ''}` },
              c.set ? [
                bad ? h('span', { class: 'dot bad' }) : null,
                h('span', null, bad ? 'Invalid' : c.valid ? 'Valid' : 'Not checked'),
                hub ? [
                  h('button', { class: 'btn small', onclick: async () => { data = await post('/keys/cookie/check', {}); showToast('Checked cookie'); notifyShell(); draw(); } }, 'Check'),
                  h('button', { class: 'btn small', onclick: () => openDialog('cookie') }, 'Replace'),
                  h('button', { class: 'btn small', onclick: () => { removingCookie = true; draw(); } }, 'Remove'),
                ] : null,
              ] : (hub ? h('button', { class: 'btn small', onclick: () => openDialog('cookie') }, 'Set cookie') : null)))));
  }

  function signInSection() {
    const machines = (map?.machines ?? []).slice().sort((a, b) => Number(b.id === map?.hub) - Number(a.id === map?.hub));
    return h('section', { 'aria-label': 'Studio sign-in' },
      h('div', { class: 'ky-h quiet' }, h('h2', null, 'Studio sign-in'), h('span', { class: 'cap' }, 'Read-only · used when Generic slot is empty')),
      h('div', { class: 'card' }, machines.length ? machines.map((m) => {
        const out = m.signIn === 'signed_out';
        return h('div', { class: `ky-row${out ? ' crit' : ''}` },
          icon(/macbook|laptop/i.test(m.label || '') ? 'laptop' : 'monitor'),
          h('span', { class: 'ink' }, m.label || m.id),
          m.id === map?.hub ? h('span', { class: 'tag' }, 'Hub') : null,
          h('span', { class: `r${out ? ' crit' : ''}` },
            out ? h('span', { class: 'dot bad' }) : null,
            h('span', null, out ? `Signed out${m.signInSince ? ` · ${ago(m.signInSince)} ago` : ''}` : m.signIn === 'signed_in' ? 'Signed in' : 'Not checked'),
            out ? h('button', { class: 'tcard-link', onclick: () => ctx.jumpTo(`#/devices/machine/${encodeURIComponent(m.id)}`, { fromLabel: 'Keys', fromHash: '#/keys' }) }, 'Open on Devices ›') : null));
      }) : h('div', { class: 'ky-row muted' }, 'No machines connected yet.')));
  }

  const onDocClick = () => {
    if (openMenuSlot || swapMenuKey) { openMenuSlot = null; swapMenuKey = null; draw(); }
  };
  document.addEventListener('click', onDocClick);
  const stop = poll(refresh, POLL_MS);
  return () => { alive = false; stop(); document.removeEventListener('click', onDocClick); render(ctx.actions()); };
}
