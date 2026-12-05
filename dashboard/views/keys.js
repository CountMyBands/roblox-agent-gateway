// Keys (the user's pick: Option B's layout, with the key list ABOVE the slot rows,
// not in a sidebar). Calm grey when healthy, amber only on missing scope / no key,
// red only on failed. Follow docs/DESIGN.md.
import { h, render, icon, ago, poll, humanError, showToast, notifyShell } from '../ui.js';
import { get, post, del, isHub } from '../api.js';

const POLL_MS = 5000;
const SEEN_HOLDS_KEY = 'rag.seenHeldKeys';
const GENERIC = 'openCloud';
const STUDIO = 'studio';
const STUDIO_LABEL = "Studio's sign-in";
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

function downloadFallbackKey(keys, excludeId) {
  return (keys ?? []).find((x) => x.id !== excludeId
    && x.status !== 'moderated' && !x.held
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

  const hub = isHub();
  let data = null;
  let error = null;
  let openKey = ctx.query?.get('key') || null;
  let focusSlot = ctx.query?.get('focus') || null;
  let openMenuSlot = null;
  let draggingKeyId = null;
  let removingKeyId = null;
  let removingCookie = false;
  let askAutoGrant = false;
  let busyId = null;
  let dialog = null;
  let autoGrant = true;
  let alive = true;

  function drawActions() {
    render(ctx.actions(), hub ? h('button', { class: 'btn', onclick: () => openDialog('add') }, '+ Add key') : null);
  }
  drawActions();

  async function refresh() {
    try {
      data = await get('/keys');
      if (data?.options && typeof data.options.autoGrant === 'boolean') autoGrant = data.options.autoGrant;
      // Acknowledge held keys once the user has opened Keys so the first-time topbar alert clears cleanly.
      const held = (data?.keys ?? []).filter((k) => k.status === 'moderated' || Boolean(k.held));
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
      showToast(keyId === STUDIO ? `${slot?.label || use} → ${STUDIO_LABEL}` : k ? `${slot?.label || use} → ${k.label}` : `${slot?.label || use} cleared`);
    } catch (e) {
      showToast(humanError(e, 'Could not assign key.'));
    }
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
    dialog = { kind, id: key?.id, origLabel: key?.label ?? '', label: key?.label ?? '', value: '', pinSlot, busy: false, error: null };
    drawDialog();
    /** @type {HTMLInputElement|null} */ (dialogEl.querySelector(kind === 'cookie' ? 'input[type=password]' : 'input[name=label]'))?.focus();
  }

  async function saveDialog() {
    if (!dialog || dialog.busy) return;
    const d = dialog;
    if (d.kind === 'edit' && !d.label.trim()) { d.error = 'Enter a name.'; drawDialog(); return; }
    if (!d.value.trim() && d.kind !== 'edit') { d.error = d.kind === 'cookie' ? 'Paste the cookie.' : 'Paste the API key.'; drawDialog(); return; }
    const replacingSecret = Boolean(d.value.trim());
    d.busy = true; d.error = null; drawDialog();
    try {
      if (d.kind === 'add') {
        data = await post('/keys', { label: d.label.trim(), value: d.value, uses: d.pinSlot ? [d.pinSlot] : [] });
      } else if (d.kind === 'edit') {
        data = await post(`/keys/${encodeURIComponent(d.id)}`, { label: d.label.trim(), ...(replacingSecret ? { value: d.value } : {}) });
      } else {
        data = await post('/keys/cookie', { value: d.value });
      }
      d.value = ''; dialog = null;
      notifyShell();
      showToast(d.kind === 'cookie' ? 'Cookie saved' : d.kind === 'add' ? 'Key added' : replacingSecret ? 'Key updated' : 'Key renamed');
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
    const isEdit = d.kind === 'edit';
    const title = d.kind === 'add' ? 'Add Open Cloud key' : isEdit ? `Edit ${d.origLabel || 'key'}` : 'Set Roblox cookie';
    const busyLabel = isEdit && !d.value.trim() ? 'Saving…' : 'Checking with Roblox…';
    render(dialogEl, h('div', { class: 'scrim', onclick: (e) => { if (e.target === e.currentTarget && !d.busy) close(); } },
      h('div', { class: 'window dlg wdlg narrow', role: 'dialog', 'aria-modal': 'true', onkeydown: (e) => { if (e.key === 'Escape' && !d.busy) close(); } },
        h('div', { class: 'wdlg-h' }, h('h2', null, title),
          h('button', { class: 'wdlg-x', 'aria-label': 'Close', onclick: close, disabled: d.busy }, icon('close'))),
        h('div', { class: 'wdlg-b', style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
          !isCookie ? h('label', { style: { display: 'flex', flexDirection: 'column', gap: '5px', fontSize: '12.5px' } },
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
              placeholder: isCookie ? 'Paste .ROBLOSECURITY' : isEdit ? 'Leave empty to keep the current key' : 'Paste Open Cloud API key',
              oninput: (e) => { d.value = e.target.value; },
              onkeydown: (e) => { if (e.key === 'Enter') void saveDialog(); },
            })),
          h('p', { class: 'muted', style: { margin: 0, fontSize: '12px' } }, isEdit
            ? 'Leave New key empty to only rename. The old secret is never shown.'
            : 'Stored in the OS secret store. Secret values are never shown again.')),
        h('div', { class: 'wdlg-f' },
          d.busy ? h('span', { class: 'wait' }, busyLabel) : d.error ? h('span', { style: { color: 'var(--critical)', fontSize: '12px' } }, d.error) : h('span'),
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

    const maxNameLen = Math.max(16, ...keys.map((k) => String(k.label || '').length));
    const dropWidth = `${Math.min(300, Math.max(228, maxNameLen * 8 + 92))}px`;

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
        h('div', { class: 'card', style: { '--ky-drop-w': dropWidth } },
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

      // 3. ROBLOX COOKIE (user-managed; for badge icons & cookie place downloads)
      cookieSection());
  }

  function keyCard(k, allKeys, slots) {
    const isOpen = openKey === k.id;
    const isHeld = k.status === 'moderated' || Boolean(k.held);
    const isCrit = !isHeld && ['expired', 'off', 'bad', 'failed', 'missing'].includes(k.status);
    const isWarn = !isHeld && k.status === 'short';
    const pinned = slots.filter((s) => !s.fallback && s.keyId === k.id);
    const owner = ownerTag(k);
    const summaryText = pinned.length
      ? `Fills ${pinned.slice(0, 3).map((s) => s.label).join(', ')}${pinned.length > 3 ? ` +${pinned.length - 3}` : ''}`
      : 'Not pinned to any slot';
    const clearBusy = busyId === `clear:${k.id}`;
    const heldWhen = k.held?.at ? (ago(k.held.at) === 'now' ? 'just now' : `${ago(k.held.at)} ago`) : '';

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
      h('button', { class: 'ky-key-name', type: 'button', 'aria-expanded': String(isOpen), onclick: () => { openKey = isOpen ? null : k.id; draw(); } },
        h('span', { class: 'nm' }, k.label),
        owner && owner.toLowerCase() !== `@${String(k.label || '').toLowerCase()}` ? h('span', { class: 'own' }, owner) : null),
      isHeld
        ? h('span', { class: 'tag ky-held-tag' }, 'Held')
        : h('span', { class: `ky-key-st${isCrit ? ' crit' : isWarn ? ' warn' : ''}` },
          isCrit ? h('span', { class: 'dot bad' }) : isWarn ? h('span', { class: 'dot warn' }) : null,
          k.status === 'ok' ? 'Scopes OK' : isWarn ? 'Missing scope' : k.status === 'unchecked' ? 'Unchecked' : k.status)),
    h('div', { class: 'ky-key-sub' }, `${summaryText}${k.check?.at ? ` · Checked ${ago(k.check.at) === 'now' ? 'just now' : `${ago(k.check.at)} ago`}` : ''}`),
    isHeld ? h('div', { class: 'ky-held-box' },
      h('div', { class: 'ky-held-txt' }, k.held?.text || 'Roblox moderated this account. Nothing signs with this key until the hold is cleared.',
        heldWhen ? h('span', { class: 'muted' }, ` · Held ${heldWhen}`) : null),
      hub ? h('div', { class: 'ky-held-acts' },
        h('button', {
          class: 'btn small', disabled: clearBusy,
          onclick: async () => {
            busyId = `clear:${k.id}`; draw();
            try { data = await post(`/keys/${encodeURIComponent(k.id)}/clear-hold`, {}); showToast(`Cleared hold on ${k.label}`); }
            catch (e) { showToast(humanError(e, 'Could not clear hold.')); }
            busyId = null; notifyShell(); draw();
          },
        }, clearBusy ? 'Clearing…' : 'Clear hold'),
        h('span', { class: 'ky-held-cap' }, 'Only once its ban is over')) : null) : null,
    removingKeyId === k.id
      ? h('div', { class: 'inline-ask bad' },
        h('p', null, h('b', null, `Remove ${k.label}?`), pinned.length ? ` ${pinned.length} pinned ${pinned.length === 1 ? 'slot' : 'slots'} will fall back.` : ' No slots pinned.'),
        h('div', { class: 'inline-ask-b' },
          h('button', { class: 'btn small danger', onclick: async () => { data = await del(`/keys/${encodeURIComponent(k.id)}`); removingKeyId = null; notifyShell(); showToast(`Removed ${k.label}`); draw(); } }, 'Remove key'),
          h('button', { class: 'btn small', onclick: () => { removingKeyId = null; draw(); } }, 'Cancel')))
      : hub ? h('div', { class: 'ky-key-acts' },
        h('button', { class: 'btn small', disabled: busyId === k.id, onclick: async () => { busyId = k.id; draw(); try { data = await post(`/keys/${encodeURIComponent(k.id)}/check`, {}); showToast(`Refreshed ${k.label}`); } catch (e) { showToast(humanError(e)); } busyId = null; notifyShell(); draw(); } }, busyId === k.id ? 'Refreshing…' : 'Refresh'),
        h('button', { class: 'btn small ghost', onclick: () => openDialog('edit', k) }, 'Edit'),
        h('button', { class: 'btn small ghost', onclick: () => { removingKeyId = k.id; draw(); } }, 'Remove')) : null,
    isOpen && (k.permissions?.granted ?? []).length ? h('div', { class: 'ky-scopes' },
      k.permissions.granted.map((s) => h('span', { class: 'ky-scope' }, '✓ ', `${s.name} ${(s.operations ?? []).join('/')}`))) : null);
    return card;
  }

  function slotRow(slot, keys, keyById) {
    const isGeneric = slot.use === GENERIC;
    const isStudioOnly = Boolean(slot.studioOnly);
    const k = slot.keyId ? keyById.get(slot.keyId) : null;
    const isModerated = !isStudioOnly && (slot.status === 'moderated' || Boolean(k?.held));
    const isWarn = !isStudioOnly && !isModerated && slot.status === 'missing';
    const isCrit = !isStudioOnly && !isModerated && slot.status === 'failed';
    const isFocused = focusSlot === slot.use;
    const isMenu = !isStudioOnly && openMenuSlot === slot.use;
    const owner = ownerTag(k);
    const placeFallback = slot.use === 'place' && isModerated ? downloadFallbackKey(keys, slot.keyId) : null;

    const dropEl = isStudioOnly
      ? h('div', {
        class: 'ky-drop fixed',
        'data-slot': slot.use,
        'data-tip': slot.why || `${slot.label || slot.use} uploads through ${STUDIO_LABEL}.`,
        title: slot.why || `${slot.label || slot.use} uploads through ${STUDIO_LABEL}.`,
      }, h('span', { class: 'ky-slot-note' }, slot.keyLabel || STUDIO_LABEL))
      : h('div', {
        class: `ky-drop${isWarn ? ' warn' : ''}${isCrit ? ' crit' : ''}`,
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
      isGeneric && (slot.studio || !slot.keyId)
        ? h('span', { class: 'ky-slot-note' }, STUDIO_LABEL)
        : !slot.keyId
          ? h('span', { class: 'ky-slot-note' }, 'No key')
          : slot.fallback
            ? h('span', { class: 'ky-slot-note' }, isModerated ? `${slot.keyLabel} (held)` : `Uses ${slot.keyLabel} (Generic)`)
            : h('span', { class: `ky-kchip ${isCrit ? 'crit' : isWarn ? 'warn' : isModerated ? 'held' : 'ok'}` },
              isCrit ? h('span', { class: 'dot bad' }) : isWarn ? h('span', { class: 'dot warn' }) : null,
              h('span', { class: 'ky-kchip-nm' }, slot.keyLabel),
              owner && owner.toLowerCase() !== `@${String(slot.keyLabel || '').toLowerCase()}` ? h('span', { class: 'own' }, owner) : null),
      slot.keyId && !slot.fallback && hub ? h('button', {
        class: 'ky-unpin', type: 'button', title: 'Clear slot', 'aria-label': `Clear ${slot.label}`,
        onclick: (e) => { e.stopPropagation(); void assignSlot(slot.use, null); },
      }, '×') : null,
      h('span', { class: 'chev', 'aria-hidden': 'true' }, '▾'));

    const slotWhy = isModerated
      ? h('span', { class: 'ky-slot-why muted' }, 'Held')
      : !isStudioOnly && !slot.fallback && slot.status === 'missing' && slot.missing?.length
        ? h('span', { class: 'ky-slot-why warn' }, `missing ${slot.missing.map((m) => `${m.name} ${m.operation}`).join(', ')}`)
        : !isStudioOnly && !slot.fallback && slot.status === 'failed'
          ? h('span', { class: 'ky-slot-why crit' }, 'check failed')
          : null;

    const slotQual = isGeneric
      ? "Agents' Open Cloud calls & empty slots"
      : slot.use === 'place'
        ? (placeFallback ? `Test copies download with ${placeFallback.label} meanwhile` : 'download + publish')
        : null;

    return h('li', { class: `ky-slot-row${isGeneric ? ' generic' : ''}${isWarn ? ' warn' : ''}${isCrit ? ' crit' : ''}${isFocused ? ' focus-hi' : ''}` },
      h('div', { class: 'ky-slot-l', 'data-tip': isGeneric ? GENERIC_TIP : isStudioOnly ? slot.why : isModerated ? k?.held?.text : null },
        h('span', { class: 'ky-slot-nm' }, slot.label || slot.use),
        slotQual ? h('span', { class: 'ky-slot-qual' }, slotQual) : null),
      slotWhy,
      dropEl,
      isMenu ? slotMenu(slot, keys) : null);
  }

  function slotMenu(slot, keys) {
    const isGeneric = slot.use === GENERIC;
    return h('div', { class: 'ky-menu', role: 'menu', onclick: (e) => e.stopPropagation() },
      h('button', {
        class: `ky-menu-item${isGeneric ? (slot.studio || !slot.keyId ? ' on' : '') : (!slot.keyId || slot.fallback ? ' on' : '')}`, role: 'menuitemradio',
        onclick: () => void assignSlot(slot.use, isGeneric ? STUDIO : null),
      }, isGeneric ? STUDIO_LABEL : 'Use fallback (Generic)'),
      h('div', { class: 'ky-menu-sep' }),
      keys.map((k) => {
        const isHeld = k.status === 'moderated' || Boolean(k.held);
        const chk = keyHasScopes(k, slot.use);
        const on = !slot.fallback && slot.keyId === k.id;
        const owner = ownerTag(k);
        return h('button', {
          class: `ky-menu-item${on ? ' on' : ''}`, role: 'menuitemradio',
          onclick: () => void assignSlot(slot.use, k.id),
        },
        h('span', null, k.label, owner && owner.toLowerCase() !== `@${String(k.label || '').toLowerCase()}` ? h('span', { class: 'muted', style: { fontSize: '11.5px', marginLeft: '5px' } }, owner) : null),
        h('span', { class: `r ${!isHeld && chk.state === 'warn' ? 'warn' : ''}` }, isHeld ? 'held' : chk.state === 'ok' ? '✓' : chk.state === 'warn' ? 'missing scope' : 'unchecked'));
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

  const onDocClick = () => {
    if (openMenuSlot) { openMenuSlot = null; draw(); }
  };
  document.addEventListener('click', onDocClick);
  const stop = poll(refresh, POLL_MS);
  return () => { alive = false; stop(); document.removeEventListener('click', onDocClick); render(ctx.actions()); };
}
