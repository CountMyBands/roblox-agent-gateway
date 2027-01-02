// Settings: an overlay window over the app (#/settings/<page>,
// #/settings/machine/<id>). Left: search, the Rules pages, every machine, the
// System pages. Right: grouped cards of rows (name, one line, control). Rows
// come from GET /api/settings, so only the 36 real rules exist and every value
// shown is the gateway's own; this file only decides where each rule sits and
// the short line under its name. Writes go to POST /api/settings; Reset and
// Undo go to POST /api/settings/revert (recorded as a gateway decision); a
// failed write shows its error under the row. "Recent changes" at the foot of
// the System pages (#/settings/changes) lists each change with Undo. A rule not placed below
// still shows, under "Other", so a new rule is never hidden.
import { h, render, icon, svg, ago, humanError, showToast, notifyShell, machineName, machineIconName, problemIcon, agoText, routeName, routeEntry, modeChoices, MODES, blenderFailed, blenderOffer, blenderPost } from '../ui.js';
import { get, getShared, post, del, isHub, can, deviceMayChange } from '../api.js';
import { loadAgents, loadPeople, peoplePage, saveUser, userOf, waiting } from './people.js';

const INSTALL_POLL_MS = 1500;

// ------------------------------------------------------------------ layout

/**
 * Pages with global rules, in the left list's order. `rows` are rule ids; '@tools' is the tools grid, '@hub' the hub row.
 * A section marked `own` holds machine rules instead, shown only for the machine whose app this dashboard is (ownMachine).
 */
export const PAGES = {
  general: { title: 'General', icon: 'sliders', sections: [
    { title: 'Gateway', rows: ['@hub', '@setup', '@updates', '@keep'] },
    { title: 'Notifications', own: true, note: 'Only on this device', rows: ['app.notify.approval', 'app.notify.signIn', 'app.notify.failure', 'app.notify.overload', 'app.notify.updating'] },
  ] },
  agents: { title: 'Agents', icon: 'chat', sections: [
    { title: 'Playtests', rows: ['playtests.order'] },
    { title: 'Places agents stay out of', rows: ['@places'] },
    { title: 'Folders agents may use', rows: ['transfer.insert.allowedFolders', 'capture.saveImage.allowedFolders'] },
  ] },
  // Who may do what, and the bots: a page of its own (people.js), not rules.
  access: { title: 'People', icon: 'user', sections: [] },
  // '@approval' is the two lists by asset type.
  uploads: { title: 'Uploads', icon: 'upload', sections: [
    { title: 'Approval', rows: ['uploads.locked', '@approval'] },
    { title: 'Check', rows: ['screening.enabled'] },
  ] },
};

/**
 * Settings that are one choice for a person: one row that sets them all (groupRow). Each keeps its own saved value, so
 * nothing changes until someone uses the row.
 * @type {Record<string, {title: string, line: string, rules: string[]}>}
 */
export const GROUPS = {
  '@updates': { title: 'Update by itself', line: 'Every machine gets new versions from here and installs them when nothing runs.', rules: ['updates.enabled', 'devices.updates.autoInstall'] },
  '@keep': { title: 'Keep recordings, images and Blender files', line: 'Older ones are deleted. 0 keeps them forever.', rules: ['data.recordings.keepDays', 'data.images.keepDays', 'data.blender.keepDays'] },
};

/**
 * Settings no page shows: the gateway handles them, with the value they have. Search still finds each one, so a person can
 * look one up or change it. A new setting goes on a page or in here; one in neither shows under Other.
 */
export const HANDLED = new Set([
  'machines.id', 'machines.enabled', 'machines.agentsMayFix', 'machines.formFactor', 'machines.staleLinkRestart',
  'studio.launch.gapMs', 'studio.launch.relaunchCooldownMinutes', 'studio.launch.closeStartPage',
  'playtests.warmupSeconds', 'playtests.takeOutFailingMachines', 'playtests.scripted.maxCopiesPerRun', 'playtests.scripted.maxClients', 'playtests.scripted.reportDir', 'playtests.scripted.settleSeconds', 'playtests.scripted.exportsMaxMb', 'playtests.scripted.baseBranch', 'playtests.transitionWaitSeconds', 'playtests.scripted.answerChars', 'playtests.scripted.collectWaitSeconds',
  'testCopies.saveSyncHolder', 'testCopies.hubSaveTimeoutSeconds', 'testCopies.idleCloseMinutes',
  'blender.slots', 'blender.cpuPercent',
  'uploads.approvalExpiryHours', 'uploads.monetization.createOnSale', 'uploads.badges.createActive', 'uploads.attribution', 'uploads.altKey.grantUse',
  'screening.promptFile', 'screening.engine', 'screening.model', 'screening.codexEndpoint', 'screening.claudeEndpoint', 'screening.fallbackEngine', 'screening.fallbackModel', 'screening.effort',
  'rojo.mayHost', 'rojo.maySync', 'rojo.picker.folders', 'rojo.syncOrder', 'rojo.links.allowed',
  'capture.focusGuard',
  'health.callTimeoutMs', 'health.probeTimeoutMs', 'health.overload.cpuPercent', 'health.overload.memoryPercent', 'health.overload.seconds', 'health.inUse.minutes', 'health.inUse.gpuPercent',
  'network.port',
  'devices.port', 'devices.allowLan', 'devices.tailscalePublish', 'devices.routes', 'devices.files.closedFolders', 'devices.files.closedNames',
  'updates.repo',
  'app.window.quitWhenClosed',
  'tools.disabled',
]);
/** What a handled setting's rows are called when Search finds them. */
const HANDLED_TITLE = 'Handled by the gateway';

/**
 * An order setting's list (playtests.order, rojo.syncOrder): the saved order (machines still known), then every other
 * machine the order may use, in machine order (`first`, the hub for syncs, ahead of them). Each says whether the
 * machine is on for it (its Mode takes playtests, or Studios that may sync).
 * @param {string[]} order @param {{id: string, enabled: boolean}[]} all machines in machine order @param {(id: string) => boolean} allowed
 * @param {string|null} [first]
 * @returns {{id: string, on: boolean}[]}
 */
export function playtestOrderList(order, all, allowed, first = null) {
  const known = new Set(all.map((m) => m.id));
  const listed = order.filter((id) => known.has(id));
  const rest = all.filter((m) => m.enabled && allowed(m.id) && !listed.includes(m.id)).map((m) => m.id)
    .sort((a, b) => Number(b === first) - Number(a === first));
  return [...listed, ...rest].map((id) => ({ id, on: allowed(id) && all.some((m) => m.id === id && m.enabled) }));
}

/**
 * The order settings orderRows draws: the machine switch each one reads, its two modes (empty list = the first) and
 * their lines, and the note on a machine that is off for it.
 */
/** @type {Record<string, {on: (R: *, id: string) => boolean, modes: string[], lines: string[], off: string, hubFirst: boolean}>} */
const ORDERS = {
  'playtests.order': {
    on: (/** @type {*} */ R, /** @type {string} */ id) => ['playtest', 'both'].includes(R.get('machines.mode')?.machines?.[id]?.value),
    modes: ['Spread evenly', 'In order'], lines: ['Each copy goes where there is most room.', 'The first fills up before the next.'], off: 'No playtests', hubFirst: false,
  },
  'rojo.syncOrder': {
    on: (/** @type {*} */ R, /** @type {string} */ id) => ['auto', 'yes'].includes(R.get('rojo.maySync')?.machines?.[id]?.value ?? 'auto'),
    modes: ['Hub first', 'In order'], lines: ['The hub’s Studio when it has the game open, else another.', 'The first with the game open gets the sync.'], off: 'Doesn’t sync', hubFirst: true,
  },
};

/**
 * The asset types on Approval's two lists (the user, 2026-12-05: "Goes up on its
 * own" / "Waits for you"), one switch each (uploads.autoUpload.<type>, on =
 * goes up). screened: the screening sees it first, so only clear ones go up.
 */
export const APPROVAL_TYPES = [
  { key: 'images', title: 'Images', icon: 'image', screened: true, rule: 'uploads.autoUpload.images' },
  { key: 'icons', title: 'Badge, pass & product icons', icon: 'badge', screened: true, rule: 'uploads.autoUpload.icons' },
  { key: 'audio', title: 'Audio', icon: 'audio', screened: false, rule: 'uploads.autoUpload.audio' },
  { key: 'meshes', title: 'Meshes', icon: 'mesh', screened: false, rule: 'uploads.autoUpload.meshes' },
  { key: 'models', title: 'Models', icon: 'model', screened: false, rule: 'uploads.autoUpload.models' },
  { key: 'animations', title: 'Animations', icon: 'anim', screened: false, rule: 'uploads.autoUpload.animations' },
  { key: 'passEdits', title: 'Pass & product edits', icon: 'edit', screened: false, rule: 'uploads.autoUpload.passEdits' },
];

/**
 * Approval's two lists: each known type on the side its switch puts it, split
 * into screened and can't-be-screened. Flagged images always wait, so a
 * locked pill sits on the Waits side while any screened type goes up.
 * @param {{get: (id: string) => *}} R the rules @returns {null|{up: {screened: typeof APPROVAL_TYPES, other: typeof APPROVAL_TYPES}, wait: {screened: typeof APPROVAL_TYPES, other: typeof APPROVAL_TYPES}, flagged: boolean, all: 'up'|'wait'|null}}
 */
export function approvalLists(R) {
  const known = APPROVAL_TYPES.filter((t) => R.get(t.rule)?.global);
  if (!known.length) return null;
  const goesUp = (/** @type {typeof APPROVAL_TYPES[number]} */ t) => R.get(t.rule).global.value === true;
  const side = (/** @type {boolean} */ up) => {
    const here = known.filter((t) => goesUp(t) === up);
    return { screened: here.filter((t) => t.screened), other: here.filter((t) => !t.screened) };
  };
  const up = side(true); const wait = side(false);
  const ups = up.screened.length + up.other.length;
  return { up, wait, flagged: up.screened.length > 0, all: ups === known.length ? 'up' : ups === 0 ? 'wait' : null };
}

/** A machine's own older permissions: they count while nobody in particular uses it, and only the ones that are on show (permissionOff). */
const PERMISSION_ROWS = ['devices.canApprove', 'devices.canReviewDeclined', 'devices.canControlStudios', 'devices.canRunBlender', 'devices.canWriteOtherFiles', 'devices.canPublish', 'devices.canManageRojo', 'devices.canManageKeys', 'devices.canChangeOtherModes', 'devices.canChangeSettings', 'devices.canManageMachines']; // DEVICES_PERMISSIONS: only the hub flips them
/**
 * A machine's page. '@person' is who uses it, and so what may be done there; '@reach' is the read-only "how it is reached" row, '@blender' the Blender it has with its Install button. Routes: how its app reaches the hub, in the
 * order it tries them (devices.routes, routeRows), only on a machine paired by code.
 */
/** The two of them that say what a machine's agents may do on other machines, whoever uses it: always on show. */
const OWN_SWITCHES = ['devices.canWriteOtherFiles', 'devices.canRunBlender'];
export const MACHINE_SECTIONS = [
  { title: 'Connection', rows: ['machines.label', '@reach', 'app.launchAtLogin'] },
  { title: 'What agents may use it for', rows: ['machines.mode', 'testCopies.maxPerMachine', 'studio.launch.agentsMayOpen', 'blender.allowed', '@blender'] },
  { title: 'Who uses it', rows: ['@person', ...PERMISSION_ROWS.filter((id) => !OWN_SWITCHES.includes(id))] },
  { title: 'Between machines', rows: ['devices.files.noReading', ...OWN_SWITCHES, 'devices.files.readAnyway'] },
];
/**
 * Rules kept in the catalog but not shown until something reads them, each
 * with why. Empty: app.launchAtLogin (bug hunt G13) is on the machine page's
 * Connection section now that the desktop app (app/shell.js) reads it.
 * @type {Map<string, string>}
 */
export const NOT_SHOWN_YET = new Map([
  ['machines.os', 'Auto-detected from the machine; not shown as a user setting (the user, 2026-12-05).'],
]);

/** Rows the hub's own page leaves out: the hub is always on, has every permission, and is updated by hand (UPDATES_HUB_SELF_UPDATE). */
const NOT_ON_HUB = new Set(['machines.enabled', ...PERMISSION_ROWS, 'devices.updates.autoInstall', 'devices.routes']);

/** Rows only a machine of this OS shows (its OS as the hub knows it; unknown shows them). */
const ONLY_ON_OS = new Map([['capture.focusGuard', 'mac']]);
/** @param {{os?: string|null, osDetected?: string|null}} m @param {string} id */
const wrongOs = (m, id) => { const want = ONLY_ON_OS.get(id); const os = m.osDetected ?? null; return Boolean(want && os && os !== want); };

/** The one line under a rule's name (the full `why` is on hover). A rule without one shows its `why`. */
const LINE = {
  'machines.hub': 'Where the gateway runs, and where edits and Rojo happen.',
  'app.launchAtLogin': 'Agents reach it only while the app is running.',
  'devices.canApprove': 'Approve or decline every upload.',
  'devices.canReviewDeclined': 'Reopen what the screening declined.',
  'devices.canControlStudios': 'Save, restart and close them on every machine. Its own always.',
  'devices.canRunBlender': 'Its agents’ jobs. Off: only on itself.',
  'devices.canWriteOtherFiles': 'Its agents. Files on itself need no switch.',
  'devices.files.noReading': 'Its agents read files on every machine but these.',
  'devices.files.readAnyway': 'Inside places that are closed because programs keep sign-ins there.',
  'devices.files.closedFolders': 'Besides those places. Its own agents still read them.',
  'devices.files.closedNames': 'Besides the usual ones for keys and sign-ins. * is anything.',
  'devices.canPublish': 'Updates the live game with the hub’s key.',
  'devices.canManageRojo': 'Add, start, stop, sync and remove them.',
  'devices.canManageKeys': 'Add, replace and remove. Values are never shown.',
  'devices.canChangeOtherModes': 'Off: it changes only its own.',
  'devices.canChangeSettings': 'On every machine and the hub, except these permissions.',
  'devices.canManageMachines': 'Pair, rename, update and remove them.',
  'studio.launch.agentsMayOpen': 'They pick a machine nobody is using. Off: only when you ask for this one.',
  'studio.launch.placesAgentsCantOpen': "Agents' open_place refuses these here. Your clicks and test copies still open.",
  'playtests.placesAgentsCantPlaytest': 'No test copies of these on any machine, not even to look.',
  'machines.mode': 'Editing: no playtests. Playtests: playtests go here. Off: agents open nothing.', // a machine's page shows its chosen Mode's line instead (modeLine)
  'testCopies.maxPerMachine': "Every agent's and run_playtest's copy here. A server and 2 players count as 3.",
  'testCopies.saveSyncHolder': 'Before a copy, save the Studio syncing the game, on any machine.',
  'testCopies.hubSaveTimeoutSeconds': 'How long one save before a copy may take. Past it, the copy goes on.',
  'uploads.locked': 'Nothing is sent to Roblox while this is on.',
  'screening.enabled': 'A second opinion on every image before it goes up.',
  'screening.promptFile': 'Built-in default prompt, or a custom prompt file on the hub. Must be selected and readable.',
  'screening.engine': 'The AI that judges each image, on your own login.',
  'screening.codexEndpoint': 'Codex judges through this address instead of your Codex sign-in. Its key goes on the Keys page.',
  'screening.claudeEndpoint': 'Claude Code judges through this address instead of your Claude sign-in. Its key goes on the Keys page.',
  'screening.fallbackEngine': 'Used when the first one has no usage left.',
  'playtests.scripted.maxCopiesPerRun': 'Most test copies one run uses at once.',
  'playtests.scripted.maxClients': 'Most players in a multiplayer test. Each one uses a copy slot.',
  'playtests.scripted.reportDir': 'Where release-check reports go.',
  'playtests.scripted.settleSeconds': 'How long a run waits for a project folder that keeps changing.',
  'playtests.scripted.exportsMaxMb': 'Most MB the code of the test runs going now may take.',
  'playtests.scripted.baseBranch': 'The branch a change or a worktree is tested on.',
  'playtests.scripted.collectWaitSeconds': 'How long an agent waits for a run in one call. Messages to it wait that long.',
  'playtests.scripted.answerChars': 'Longest test answer an agent reads at once. Failures come first.',
  'machines.staleLinkRestart': 'Once nothing runs there. Off: someone restarts it.',
  'app.notify.approval': 'An upload is waiting for you.',
  'app.notify.signIn': 'Studio on a machine signed out.',
  'app.notify.updating': 'The app restarts to install.',
  'app.notify.overload': 'A machine’s processor or memory stays full.',
  'blender.allowed': 'Agents’ scripts run in it as you, in the background.',
  'machines.agentsMayFix': 'Only bots that may fix PCs.',
  'blender.slots': 'How many test copies one Blender job counts as.',
  'blender.cpuPercent': 'The most of its processor one Blender job may use.',
  'health.overload.cpuPercent': 'Above this, a machine counts as overloaded.',
  'health.overload.memoryPercent': 'Above this, a machine counts as overloaded.',
  'health.overload.seconds': 'How long it stays above before it counts.',
  'health.inUse.minutes': 'Minutes after the mouse or keyboard was used. Blender goes elsewhere first.',
  'health.inUse.gpuPercent': 'Above this, a machine counts as in use. Blender goes elsewhere first.',
  'data.blender.keepDays': 'What Blender jobs brought back to the hub. 0 keeps it forever.',
  'app.notify.failure': 'Out of memory, a crash, a file it can\'t read or a failed update.',
  'capture.focusGuard': 'Hands the front window back to you.',
  'playtests.takeOutFailingMachines': 'Two failed starts, then an empty place fails there too.',
  'testCopies.idleCloseMinutes': 'Copies close and Play turns end when no agent uses them this long. 0 never.',
  'uploads.approvalExpiryHours': 'An upload nobody decides on is dropped after this.',
  'uploads.monetization.createOnSale': 'Off: they start off sale.',
  'uploads.badges.createActive': 'Off: they start inactive.',
  'uploads.attribution': '{model} is the agent’s model. Empty adds no line.',
  'uploads.altKey.grantUse': 'Granted on approval. A grant can’t be undone.',
  'studio.launch.relaunchCooldownMinutes': 'How long agents wait to reopen a place that never connected.',
  'studio.launch.closeStartPage': 'Closes a window an agent opened that loaded no place.',
  'app.window.quitWhenClosed': 'Off: the app keeps running in the tray.',
  'devices.updates.autoInstall': 'Off: the tray says when an update is ready.',
  'screening.effort': 'Higher is slower and more thorough.',
  'studio.launch.gapMs': 'Two starting together can sign Roblox out.',
  'playtests.warmupSeconds': 'Lets a new window finish loading before Play.',
  'playtests.transitionWaitSeconds': 'Agent calls wait this long while Play starts or stops. 0 sends at once.',
  'health.callTimeoutMs': 'How long one call to Studio may take.',
  'health.probeTimeoutMs': 'A slow answer to a short check means Studio is stuck.',
  'devices.allowLan': 'Fastest at home. Off keeps devices on your tailnet.',
  'devices.tailscalePublish': 'Reach the hub away from home. Changes Tailscale here.',
  'updates.enabled': 'Paired machines update from the hub.',
  'updates.repo': 'Where releases come from, as owner/name.',
  'data.recordings.keepDays': 'Playtest videos on the hub. 0 keeps them forever.',
  'data.images.keepDays': 'Screenshots and other images tools return.',
  'transfer.insert.allowedFolders': 'Agents load model files from the hub\'s disk only from these.',
  'capture.saveImage.allowedFolders': 'Where agents may copy screenshots on the hub.',
  'rojo.picker.folders': 'Where Host a Rojo project looks. Git links clone into the first.',
  'rojo.mayHost': (m) => (m?.hub ? 'Auto: yes, the hub hosts.' : 'Auto: no, only the hub hosts.'),
  'rojo.maySync': (m) => (m?.hub ? 'Auto: yes. Syncs go here first when the game is open.' : 'Auto: yes, when the hub doesn’t have the game open.'),
  'network.port': (_m, rule) => h('span', null, 'Agents connect to ', h('span', { class: 'mono ink' }, `http://127.0.0.1:${rule?.global?.value}/mcp`)),
  'devices.port': 'Paired machines offline when it changes must pair again.',
  'machines.formFactor': (m) => (m?.formFactorReported ? `Auto: a ${m.formFactorReported}, as the machine reports.` : 'Auto: a desktop until the machine reports what it is.'),
  // Title-only rows on a machine page.
  'machines.label': null, 'machines.os': null, 'machines.enabled': null, 'machines.id': null,
  'screening.model': null, 'screening.fallbackModel': null, // the greyed box says what empty means
};

/** What an empty list row says. */
const LIST_EMPTY = {
  'transfer.insert.allowedFolders': 'None yet: they can load nothing.',
  'capture.saveImage.allowedFolders': 'None: any folder.',
  'rojo.picker.folders': 'None: the usual ones, ~/Documents/GitHub first.',
  'devices.files.readAnyway': 'None.',
  'devices.files.closedFolders': 'None.',
  'devices.files.closedNames': 'None.',
  'studio.launch.placesAgentsCantOpen': 'None.',
  'playtests.placesAgentsCantPlaytest': 'None.',
};
/** The greyed example in a list row's new-item box. */
const LIST_HINT = { 'devices.files.readAnyway': '~/.tools/shared', 'devices.files.closedFolders': '~/Documents/Private', 'devices.files.closedNames': '*.secret', 'transfer.insert.allowedFolders': '~/Documents/MyModels', 'capture.saveImage.allowedFolders': '~/Pictures/Screenshots', 'rojo.picker.folders': '~/Code', 'studio.launch.placesAgentsCantOpen': 'Place id or its roblox.com/games link', 'playtests.placesAgentsCantPlaytest': 'Place id or its roblox.com/games link' };

/**
 * A typed place id as the list keeps it: the digits alone, also from a pasted roblox.com/games/<id> link.
 * @param {string} text @returns {string}
 */
export function placeIdOf(text) {
  const t = String(text).trim();
  const link = /\/games\/(\d+)/.exec(t);
  return link ? link[1] : t;
}
// ------------------------------------------------------------------ machine ids

/**
 * A machine id made from a name, in lower snake_case: the dashboard's copy of src/machines/machineId.js idFromName
 * (MACHINES_ID_FROM_NAME; test/dashboard-settings.test.mjs keeps the two the same). '' when the name has no letter or digit.
 * @param {*} name @returns {string}
 */
export function idFromName(name) {
  const plain = String(name ?? '').normalize('NFKD').replace(/\p{M}/gu, '').replace(/['’`]/g, '');
  const split = (s) => s.split(/[^A-Za-z0-9]+/).filter(Boolean);
  const outside = split(plain.replace(/\([^)]*\)|\[[^\]]*\]|\{[^}]*\}/g, ' '));
  const words = (outside.length ? outside : split(plain)).flatMap((w) => w.match(/[A-Z]+(?=[A-Z][a-z])|[A-Z]?[a-z]+\d*|[A-Z]+\d*|\d+[a-z]*/g) ?? []);
  return words.join('_').toLowerCase().slice(0, ID_MAX_CHARS).replace(/_+$/, '');
}
const ID_MAX_CHARS = 32; // MACHINES_ADD_NAME_MAX_CHARS

/**
 * What a machine's id will be with this name and id typed (either left out: as saved), and whether another machine
 * has it or is getting it (MACHINES_ID_UNIQUE). An old id is free: it stopped working at its rename. ids: GET /api/settings
 * ids ({machine: {next}}).
 * @param {{id: string, configLabel?: string}} m @param {Record<string, {next: string}>} ids
 * @param {{label?: string, id?: string, savedLabel?: string, savedId?: string}} o
 * @returns {{id: string, next: string, taken: string|null}}
 */
export function machineIdState(m, ids, { label, id, savedLabel = '', savedId = '' }) {
  const pinned = idFromName(id ?? savedId);
  const name = (label ?? savedLabel).trim() || m.configLabel || '';
  const next = pinned || idFromName(name) || m.id;
  const want = next.toLowerCase();
  let taken = null;
  if (next !== m.id) {
    for (const [other, o] of Object.entries(ids ?? {})) {
      if (other === m.id) continue;
      if (other.toLowerCase() === want || String(o.next).toLowerCase() === want) { taken = other; break; }
    }
  }
  return { id: m.id, next, taken };
}

/**
 * The short line under a machine's Name (and Id) row: its id, the id it gets after a restart, or whose id that is.
 * @param {{id: string, next: string, taken: string|null}} st @param {(id: string) => string} nameOf
 * @returns {{text: string, bad: boolean, parts: (string|{id: string})[]}} parts: the text with each id marked (shown in mono)
 */
export function idLine(st, nameOf = (x) => x) {
  /** @type {(string|{id: string})[]} */
  const parts = st.taken ? [{ id: st.next }, ` is ${nameOf(st.taken)}'s id. Pick another name.`]
    : st.next !== st.id ? ['Id ', { id: st.id }, ' → ', { id: st.next }, ' after a restart']
      : ['Id ', { id: st.id }];
  return { text: parts.map((x) => (typeof x === 'string' ? x : x.id)).join(''), bad: Boolean(st.taken), parts };
}

/** idLine's parts as nodes: each id in mono. @param {(string|{id: string})[]} parts */
const idNodes = (parts) => parts.map((x) => (typeof x === 'string' ? x : h('span', { class: 'mono' }, x.id)));

/**
 * The windows on a machine an agent is working in now (GET /api/devices-map studios' inUse), by name:
 * turning that machine off cuts them off, so Settings asks first (QA 2026-12-06).
 * @param {*} map @param {string} machine @returns {string[]}
 */
export function agentWindowsOn(map, machine) {
  return (map?.studios ?? []).filter((s) => s?.machine === machine && s.inUse).map((s) => s.name || s.place?.name || 'a window');
}

/**
 * The four ways a Rojo project may reach another machine (rojo.links.allowed's items). This PC has no
 * switch: a Studio on the machine that holds the project always syncs over loopback (chooseLink in
 * src/core/rojoAccess.js ignores the item), so a switch there would do nothing.
 */
export const LINK_KINDS = [
  { id: 'thisPC', title: 'This PC', line: 'Studios on the machine that holds the project. Always on.', fixed: true },
  { id: 'appTunnel', title: 'Through the app', line: 'Inside the gateway app\'s own link to a machine.' },
  { id: 'tailscale', title: 'Tailscale', line: 'To machines in your gateway, over your tailnet.' },
  { id: 'lan', title: 'LAN', line: 'To machines in your gateway, encrypted over your local network.' },
];

/**
 * A folder for insert_instance must be a full path (a drive, / or ~), as the rule's 'folder' items
 * require (isFullPath in src/rules/define.js): a relative one would follow the gateway's working folder.
 * @param {string} text
 */
export const isFullFolder = (text) => /^(~(?:[\\/]|$)|[\\/]|[A-Za-z]:[\\/])/.test(String(text ?? '').trim());
export const FOLDER_NOT_FULL = 'Give the full path, like C:\\Users\\you\\Models or ~/Models.';

/** What an empty text setting means, shown greyed in its box (a model box names its engine's default: modelHint). */
const EMPTY_MEANS = { 'screening.model': 'Default model', 'screening.fallbackModel': 'Default model', 'playtests.scripted.reportDir': 'Gateway data folder', 'uploads.attribution': 'No line', 'screening.codexEndpoint': 'Codex sign-in', 'screening.claudeEndpoint': 'Claude sign-in' };

/** Each screening model box and the engine setting it belongs to. */
export const MODEL_OF_ENGINE = { 'screening.model': 'screening.engine', 'screening.fallbackModel': 'screening.fallbackEngine' };

/**
 * A screening model box's first option and whether it can be picked: the
 * model an empty setting judges with, by name (the user, 2026-12-04: not "Codex
 * default"), or no fallback at all.
 * @param {string} engine the engine setting's value @param {Record<string, string>} [defaults] the rule's suggest.defaults (SCREENING_ENGINE_DEFAULT_MODEL)
 * @returns {{placeholder: string, off: boolean, model?: string}}
 */
export function modelHint(engine, defaults) {
  if (engine === 'none') return { placeholder: 'No fallback', off: true };
  const model = defaults?.[engine];
  return model ? { placeholder: `${model} (default)`, off: false, model } : { placeholder: `${CHOICE_LABEL[engine] ?? engine} default`, off: false };
}

/** The dropdown value that opens a text box for a name the list doesn't offer. */
const OTHER = '__other';
/** Rules whose "Other…" text box is open although the value is empty or listed. */
const customOpen = new Set();

/** How many changes Recent changes lists. */
export const RECENT_CHANGES = 12;

/** A machine's Mode rows and what each needs of the chosen Mode (ui.js MODES) to be in use there. */
const MODE_ROW_NEEDS = /** @type {Record<string, 'studios'|'playtests'>} */ ({ 'testCopies.maxPerMachine': 'playtests', 'studio.launch.agentsMayOpen': 'studios' });
/** Choice labels as shown. */
const CHOICE_LABEL = { off: 'Off', developer: 'Editing', playtest: 'Playtests', both: 'Both', auto: 'Auto', windows: 'Windows', mac: 'Mac', laptop: 'Laptop', desktop: 'Desktop', yes: 'Yes', dashboard: 'When I pick', no: 'No', none: 'None', claude: 'Claude Code', codex: 'Codex', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'X-high', max: 'Max' };

/** Tool groups by purpose, in order; the first that matches a name wins. Unmatched tools go to "Other". */
export const TOOL_GROUPS = [
  { title: 'Uploads', test: (n) => /^(upload_|update_)/.test(n) || ['asset_request_status', 'cancel_asset_request', 'asset_context'].includes(n) },
  { title: 'Studio windows', test: (n) => ['open_place', 'open_test_copy', 'close_studio', 'save_place', 'list_roblox_studios', 'get_studio_state', 'list_devices', 'gateway_status', 'gateway_restart', 'report_gateway_problem'].includes(n) },
  { title: 'Playtests', test: (n) => ['start_stop_play', 'wait_for_playtest', 'run_playtest', 'user_mouse_input', 'user_keyboard_input', 'character_navigation', 'get_console_output', 'set_emulated_device', 'video_capture', 'screen_capture', 'machine_screenshot'].includes(n) },
  { title: 'Read the place', test: (n) => ['search_game_tree', 'inspect_instance', 'script_read', 'script_search', 'script_grep', 'list_plugin_actions', 'save_instances'].includes(n) },
  { title: 'Edit the place', test: (n) => ['execute_luau', 'multi_edit', 'insert_asset', 'insert_instance', 'copy_instance', 'paste_instance', 'open_plugin', 'search_asset'].includes(n) || n.startsWith('rojo_') },
  { title: 'Generate', test: (n) => n.startsWith('generate_') || ['auto_setup_avatar', 'segment_mesh', 'wait_job_finished'].includes(n) },
  { title: 'Images', test: (n) => ['save_image', 'store_image'].includes(n) },
  { title: 'Skills & web', test: (n) => /skill/.test(n) || ['http_get', 'subagent', 'submit_feedback', 'open_cloud_invoke'].includes(n) },
];

// ------------------------------------------------------------------ pure helpers (tested)

/** "A", "A and B", "A, B and C". @param {string[]} names */
export function joinNames(names) {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** Which page each rule sits on: {global: Map<id, page>, machine: Set<id>, otherGlobal: id[], otherMachine: id[]}. @param {{id: string, scopes: string[]}[]} rules */
export function placeRules(rules) {
  const onPages = new Map();
  for (const [page, p] of Object.entries(PAGES)) for (const s of p.sections) for (const r of s.rows) if (!r.startsWith('@')) onPages.set(r, page);
  onPages.set('machines.hub', 'general');
  for (const g of Object.values(GROUPS)) for (const id of g.rules) onPages.set(id, 'general');
  onPages.set('studio.launch.placesAgentsCantOpen', 'agents'); onPages.set('playtests.placesAgentsCantPlaytest', 'agents');
  for (const t of APPROVAL_TYPES) onPages.set(t.rule, 'uploads');
  const onMachine = new Set(MACHINE_SECTIONS.flatMap((s) => s.rows).filter((r) => !r.startsWith('@')));
  const otherGlobal = []; const otherMachine = [];
  for (const r of rules) {
    if (r.scopes.includes('global') && !onPages.has(r.id) && !HANDLED.has(r.id)) otherGlobal.push(r.id);
    if (r.scopes.includes('machine') && !r.scopes.includes('global') && !onMachine.has(r.id) && !onPages.has(r.id) && !NOT_SHOWN_YET.has(r.id) && !HANDLED.has(r.id)) otherMachine.push(r.id);
  }
  return { global: onPages, machine: onMachine, otherGlobal, otherMachine };
}

/**
 * Where a setting's own row is, as the pages above place it (Activity's "Open setting"): on the machine's page when it
 * is about a machine that has its own value for it, else on its page for every machine; Search's answer for one the
 * gateway handles; Settings itself for an unknown one.
 * @param {string|null|undefined} ruleId @param {{rules?: *[], machine?: string|null}} [o] rules: GET /api/settings' rules
 */
export function settingRoute(ruleId, { rules = [], machine = null } = {}) {
  const page = machine ? `#/settings/machine/${encodeURIComponent(machine)}` : '#/settings';
  if (!ruleId) return page;
  const at = placeRules(rules);
  const mark = `?highlight=${encodeURIComponent(Object.entries(GROUPS).find(([, g]) => g.rules.includes(ruleId))?.[0] ?? ruleId)}`;
  if (HANDLED.has(ruleId)) return `#/settings/general?find=${encodeURIComponent(rules.find((r) => r.id === ruleId)?.title ?? ruleId)}`;
  if (machine && (at.machine.has(ruleId) || at.otherMachine.includes(ruleId))) return `${page}${mark}`;
  const global = at.global.get(ruleId) ?? (at.otherGlobal.includes(ruleId) ? 'general' : null);
  return global ? `#/settings/${global}${mark}` : page;
}

/** The unit and number a value is shown with: milliseconds show as seconds. @param {{kind: string, unit?: string}} type @param {*} v */
export function shown(type, v) {
  const unit = type.unit === 'ms' ? 's' : type.unit ?? '';
  if (v === null || v === undefined) return { text: '', unit };
  return { text: String(type.unit === 'ms' ? v / 1000 : v), unit };
}

/** Reads a typed number back: {value} or {error}. @param {{kind: string, unit?: string, nullable?: boolean}} type @param {string} text */
export function parseShown(type, text) {
  const t = String(text).trim();
  if (!t) return type.nullable ? { value: null } : { error: 'Give a number.' };
  const n = Number(t);
  if (!Number.isFinite(n)) return { error: 'Give a number.' };
  return { value: type.unit === 'ms' ? Math.round(n * 1000) : n };
}

/** A value in words, for summaries. @param {{kind: string, unit?: string}} type @param {*} v */
export function words(type, v) {
  if (type.kind === 'switch') return v ? 'on' : 'off';
  if (v === null) return 'no limit';
  if (type.kind === 'number' || type.kind === 'duration') { const s = shown(type, v); return `${s.text}${s.unit ? ` ${s.unit}` : ''}`; }
  if (Array.isArray(v)) return v.length ? v.join(', ') : 'none';
  return CHOICE_LABEL[v] ?? String(v);
}

/** "Off on Windows PC and Second PC." for a global rule some machines set differently, or null. @param {*} rule @param {(id: string) => string} nameOf */
export function overrideLine(rule, nameOf) {
  if (!rule.global || !rule.machines) return null;
  const g = JSON.stringify(rule.global.value);
  const diff = Object.entries(rule.machines).filter(([, e]) => e.from === 'machine' && JSON.stringify(e.value) !== g);
  if (!diff.length) return null;
  /** @type {Map<string, string[]>} */
  const byValue = new Map();
  for (const [m, e] of diff) { const w = words(rule.type, e.value); byValue.set(w, [...(byValue.get(w) ?? []), nameOf(m)]); }
  return [...byValue].map(([w, ms]) => (rule.type.kind === 'switch' ? `${w === 'on' ? 'On for' : 'Off on'} ${joinNames(ms)}.` : `${w} on ${joinNames(ms)}.`)).join(' ');
}

/** The tip on a machine's switch for a tool turned off for every machine. */
export const TOOL_OFF_EVERYWHERE_TIP = 'Off for every machine';

/**
 * What a tools grid shows, as the router refuses (router.toolsOff, sent by GET
 * /api/tools as off): on a machine page a tool off everywhere is off and
 * locked (a machine can turn more tools off, never one back on); the rest
 * follow the value the grid edits.
 * @param {'global'|'machine'} scope @param {string[]} own the value the grid edits
 * @param {{everywhere?: string[], machines?: Record<string, string[]>}|null|undefined} off GET /api/tools off
 * @param {string} [machine] @param {string[]} [globalValue] the global value, when the API did not send off
 * @returns {{off: Set<string>, locked: Set<string>}}
 */
export function toolsOffFor(scope, own, off, machine, globalValue = []) {
  if (scope !== 'machine') return { off: new Set(own), locked: new Set() };
  const locked = new Set(off?.everywhere ?? globalValue);
  return { off: new Set([...locked, ...own, ...(machine ? off?.machines?.[machine] ?? [] : [])]), locked };
}

/**
 * A tool's plain-English name (GET /api/tools names, from TOOLS_PLAIN_NAMES in src/constants/tools.js),
 * else its id with spaces: "mock_call_counts" → "Mock call counts".
 * @param {string} id @param {Record<string, string>} [names]
 */
export function toolName(id, names) {
  const own = names?.[id];
  if (own) return own;
  const words = id.replace(/_/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Whether a tool matches the filter, by its id or its plain name. @param {string} id @param {string} filter @param {Record<string, string>} [plain] */
export function toolMatches(id, filter, plain) {
  const q = filter.trim().toLowerCase();
  return !q || id.toLowerCase().includes(q) || toolName(id, plain).toLowerCase().includes(q);
}

/** Tool names grouped for a grid: off ones first, then by purpose. The filter matches the plain name or the id. @param {string[]} names @param {string[]} off @param {string} [filter] @param {Record<string, string>} [plain] */
export function toolGroups(names, off, filter = '', plain) {
  const offSet = new Set(off);
  const list = [...new Set(names)].filter((n) => toolMatches(n, filter, plain));
  const groups = [{ title: 'Off', off: true, tools: list.filter((n) => offSet.has(n)) }];
  const rest = list.filter((n) => !offSet.has(n));
  const used = new Set();
  for (const g of TOOL_GROUPS) {
    const tools = rest.filter((n) => !used.has(n) && g.test(n));
    tools.forEach((n) => used.add(n));
    groups.push({ title: g.title, off: false, tools });
  }
  groups.push({ title: 'Other', off: false, tools: rest.filter((n) => !used.has(n)) });
  return groups.filter((g) => g.tools.length);
}

/** True when a row matches the search. @param {string} q @param {...*} texts */
export function matches(q, ...texts) {
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const hay = texts.filter((t) => typeof t === 'string').join(' ').toLowerCase();
  return words.every((w) => hay.includes(w));
}

/** The settings route from the hash rest: {page} or {machine}. @param {string[]} rest */
export function parseRoute(rest = []) {
  if (rest[0] === 'machine' && rest[1]) return { page: null, machine: decodeURIComponent(rest[1]) };
  if (rest[0] === 'changes') return { page: 'changes', machine: null };
  if (rest[0] && PAGES[rest[0]]) return { page: rest[0], machine: null };
  return { page: 'general', machine: null };
}

/** The value a change left in its own layer (undefined = none), as GET /api/settings shows it now. @param {*} rule @param {{scope: string, target?: string}} c */
function storedNow(rule, c) {
  if (c.scope === 'machine') { const e = rule.machines?.[c.target]; return e?.from === 'machine' ? e.value : undefined; }
  if (c.scope === 'global') return rule.global?.from === 'user' ? rule.global.value : undefined;
  return null; // place values are not shown here
}

/**
 * Recent changes, newest first: each history entry with its rule and whether
 * Undo applies (the value it set is still the one in force there, and it
 * changed something). @param {*[]} history GET /api/settings/history, newest last
 * @param {*} settings GET /api/settings @param {number} [n]
 */
export function recentChanges(history, settings, n = RECENT_CHANGES) {
  const R = new Map((settings?.rules ?? []).map((r) => [r.id, r]));
  return [...(history ?? [])].reverse().slice(0, n).map((c) => {
    const rule = R.get(c.rule) ?? null;
    const did = JSON.stringify(c.from) !== JSON.stringify(c.to);
    const undoable = Boolean(rule) && did && JSON.stringify(storedNow(rule, c)) === JSON.stringify(c.to);
    return { change: c, rule, undoable, locked: Boolean(rule?.lockedBy) };
  });
}

/** A changed value in words: unset is "default" (global) or "same as every machine". @param {*} rule @param {*} v @param {string} scope */
export function changeWords(rule, v, scope) {
  if (v === undefined) return scope === 'machine' && rule?.scopes?.includes('global') ? 'same as every machine' : 'default';
  if (!rule) return JSON.stringify(v);
  if (ORDERS[rule.id]) return Array.isArray(v) && v.length ? v.join(', ') : ORDERS[rule.id].modes[0].toLowerCase();
  if (rule.type?.kind === 'text') return v === '' ? (EMPTY_MEANS[rule.id] ?? 'empty').toLowerCase() : String(v);
  return words(rule.type, v);
}

// ------------------------------------------------------------------ icons this window needs (local, so ui.js stays the shell's)

const PATHS = {
  sliders: 'M2.5 4.5h11M2.5 8h11M2.5 11.5h11M5.5 3v3M10.5 6.5v3M7 10v3',
  chat: 'M2.5 3.5h11v7.5H8l-3 2.5V11H2.5z',
  upload: 'M8 11V3M4.5 6.5 8 3l3.5 3.5M3 13h10',
  globe: 'M8 1.5a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13zM1.5 8h13M8 1.5c2 2 2.6 4.2 2.6 6.5S10 12.5 8 14.5M8 1.5C6 3.5 5.4 5.7 5.4 8S6 12.5 8 14.5',
  disk: 'M3 3.8C3 2.8 5.2 2 8 2s5 .8 5 1.8v8.4c0 1-2.2 1.8-5 1.8s-5-.8-5-1.8zM3 3.8c0 1 2.2 1.8 5 1.8s5-.8 5-1.8M3 8c0 1 2.2 1.8 5 1.8S13 9 13 8',
  shield: 'M8 1.8 13 3.6v4.1c0 3-2.1 5.3-5 6.5-2.9-1.2-5-3.5-5-6.5V3.6z',
  warn: 'M8 2 14.5 13.5h-13zM8 6.5v3.2M8 11.6v.1',
  check: 'M3.5 8.6l3 3 6-7',
  // Approval's asset types (APPROVAL_TYPES) and its two lists.
  image: 'M2 3.5h12v9H2zM14 10.5 10.7 7.2 5.3 12.5M5.7 5.7h.1',
  badge: 'M8 2.5a3.7 3.7 0 1 1 0 7.4 3.7 3.7 0 0 1 0-7.4zM5.9 9.3 5.3 14 8 12.5l2.7 1.5-.6-4.7',
  audio: 'M2.7 6.7v2.6h2l3.3 2.7V4L4.7 6.7zM10.7 6a2.7 2.7 0 0 1 0 4',
  mesh: 'M8 2l5.3 3v6L8 14l-5.3-3V5zM2.7 5 8 8l5.3-3M8 8v6',
  model: 'M2.3 8.7h5v5h-5zM8.7 8.7h5v5h-5zM5.5 2.3h5v5h-5z',
  anim: 'M2 8l2.7-2.7L7.3 8l-2.6 2.7zM8.7 8l2.6-2.7L14 8l-2.7 2.7z',
  edit: 'M2.7 13.3h2.6l7.7-7.6-2.7-2.7-7.6 7.7zM9 4.3l2.7 2.7',
  flag: 'M3.3 14V2.7h8L9.7 5.3l1.6 2.7h-8',
  up: 'M8 12.7V3.3M4 7.3l4-4 4 4',
  down: 'M8 3.3v9.4M4 8.7l4 4 4-4',
  wait: 'M8 2a6 6 0 1 1 0 12A6 6 0 0 1 8 2zM6.7 6v4M9.3 6v4',
  x: 'M4.5 4.5l7 7M11.5 4.5l-7 7',
};
/** @type {Map<string, SVGElement>} */
const siconTemplates = new Map();

/** @param {string} name @param {string} [cls] */
export function sicon(name, cls) {
  // Rojo is always Rojo's own R mark (the user), never a drawn letter.
  // Rojo's real R mark, drawn in the text colour like the other icons (the user: not red here; red is only Devices' Syncing pill).
  if (name === 'rojo') return h('span', { class: `set-rojo${cls ? ` ${cls}` : ''}`, 'aria-hidden': 'true' });
  if (!PATHS[name]) return icon(/** @type {*} */ (name), cls);
  let tpl = siconTemplates.get(name);
  if (!tpl) {
    tpl = svg('svg', { viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.4, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, svg('path', { d: PATHS[name] }));
    siconTemplates.set(name, tpl);
  }
  const el = /** @type {SVGElement} */ (tpl.cloneNode(true));
  if (cls) el.setAttribute('class', cls);
  return el;
}

// ------------------------------------------------------------------ the window

/**
 * What the nav's Machines group lists: the machines and "Add a machine" only once the machine list has loaded (QA
 * 2026-12-06: a first open on a busy hub drew its Loading… frame with "Add a machine" alone under All machines for
 * about 120 ms before the machines filled in).
 * @param {{loaded: boolean, hub: boolean}} o @returns {{machines: boolean, add: boolean}}
 */
export function machineNavShows({ loaded, hub }) {
  return { machines: loaded, add: loaded && hub }; // hub: this dashboard may pair (devices.canManageMachines)
}

/** Last answers, so moving between pages redraws at once. */
const cache = { settings: null, status: null, map: null, tools: null, history: null, agents: null, people: null };
/** How long a first open waits for its data before it shows Loading… (a local hub answers well inside it). */
const SETTINGS_FIRST_PAINT_WAIT_MS = 700;

/** @param {{rest: string[], overlay: () => HTMLElement, closeOverlay: () => void, navigate: (h: string) => void}} ctx */
export async function mount(ctx) {
  const root = ctx.overlay();
  // First open (the user 2026-12-06: "how come for the first time going to the settings page it flickered"): the window
  // waits for its data instead of drawing a half-empty frame (no machines, "Loading…") that fills in a moment later.
  const firstOpen = !cache.settings;
  const st = { waiting: firstOpen, focusSearch: firstOpen, route: parseRoute(ctx.rest), highlight: ctx.query?.get('highlight') || '', didScrollHl: false, query: ctx.query?.get('find') || '', toolFilter: '', errors: new Map(), loadError: null, hubDialog: null, lockDialog: null, offDialog: null, adding: false, focusAdd: false, promptCustom: false, promptDraft: '', promptPicking: false };
  const hub = isHub();
  /** Every setting but the permissions: the hub, or a device with devices.canChangeSettings. */
  const mayAll = can('devices.canChangeSettings');
  const mayMachines = can('devices.canManageMachines');
  let alive = true;
  let lastLoadedAt = 0;
  let searchRaf = 0;
  let dataRev = 0;
  const pageCache = new Map();
  let memoPlacedRef = null;
  let memoPlacedVal = null;
  const placedRules = () => {
    const list = cache.settings?.rules;
    if (list === memoPlacedRef && memoPlacedVal) return memoPlacedVal;
    memoPlacedRef = list;
    memoPlacedVal = placeRules(list ?? []);
    return memoPlacedVal;
  };
  const bumpDataRev = () => { dataRev++; pageCache.clear(); };

  async function load() {
    try {
      const [settings, status, map, tools, history, setup, agents, people] = await Promise.all([
        get('/settings'), getShared('/status').catch(() => null), getShared('/devices-map').catch(() => null), get('/tools').catch(() => null),
        get('/settings/history').then((x) => x?.changes ?? [], () => null),
        // Get started (GET /api/setup), for General's Show row.
        mayMachines ? get('/setup').catch(() => null) : Promise.resolve(null),
        mayAll ? loadAgents() : Promise.resolve(null),
        mayAll ? loadPeople() : Promise.resolve(null),
      ]);
      Object.assign(cache, { settings, status, map, tools, history, setup, agents, people });
      bumpDataRev();
      lastLoadedAt = Date.now();
      st.loadError = null;
    } catch (e) { st.loadError = humanError(e, 'Could not load settings.'); }
    if (alive) draw();
  }

  // -------------------------------------------------------------- data views

  let memoSettingsRef = null;
  /** @type {Map<string, *>} */
  let memoRules = new Map();
  const rules = () => {
    if (cache.settings === memoSettingsRef) return memoRules;
    memoSettingsRef = cache.settings;
    memoRules = new Map((cache.settings?.rules ?? []).map((r) => [r.id, r]));
    return memoRules;
  };
  const hubId = () => cache.status?.hub ?? cache.map?.hub ?? null;

  let memoMachinesKey = /** @type {[*, *, *]} */ ([null, null, null]);
  /** @type {{id: string, name: string, hub: boolean, os: string, osDetected: string|null, reach: string, state: string, enabled: boolean, connectedAt: string|null, routes: *|null, configLabel: string, signedOut: boolean, reason: string|null, reasonSince: string|null, formFactor: string|null, formFactorReported: string|null}[]} */
  let memoMachines = [];
  /** @type {Map<string, (typeof memoMachines)[number]>} */
  let memoMachineById = new Map();
  /** @returns {typeof memoMachines} */
  function machines() {
    if (memoMachinesKey[0] === cache.settings && memoMachinesKey[1] === cache.status && memoMachinesKey[2] === cache.map) {
      return memoMachines;
    }
    memoMachinesKey = [cache.settings, cache.status, cache.map];
    const R = rules();
    const statusByName = new Map((cache.status?.machines ?? []).map((m) => [m.name, m]));
    const mapById = new Map((cache.map?.machines ?? []).map((m) => [m.id, m]));
    const hubNow = hubId();
    const labelMap = R.get('machines.label')?.machines;
    const osMap = R.get('machines.os')?.machines;
    const enabledMap = R.get('machines.enabled')?.machines;
    memoMachineById = new Map();
    memoMachines = (cache.settings?.machines ?? []).map((id) => {
      const s = statusByName.get(id);
      const mm = mapById.get(id);
      const label = labelMap?.[id]?.value;
      const os = osMap?.[id]?.value ?? 'auto';
      const entry = {
        id, name: machineName(label || s?.label || mm?.label, id), hub: id === hubNow, os, reach: mm?.reach?.kind ?? (s?.remote ? 'device' : 'thisPC'),
        // Its route list as the link reports it (devices.routes): each route's address and state, for routeRows.
        routes: mm?.reach?.routes ?? null,
        configLabel: s?.label || mm?.label || '', state: s?.state ?? mm?.state ?? 'unknown',
        // The Devices map's word wins (SIGN_IN_SIGNED_OUT_NEEDS_OPEN_STUDIO: nothing while the link is down, quiet with no Studio open).
        signedOut: mm ? mm.signIn === 'signed_out' : s?.signIn === 'signed_out' || s?.robloxAuth === 'signed_out' || Boolean(s?.signedOut),
        reason: mm?.reason ?? null, reasonSince: mm?.reasonSince ?? null,
        enabled: enabledMap?.[id]?.value !== false, connectedAt: s?.connectedAt ?? null,
        osDetected: cache.settings?.os?.[id] ?? null,
        formFactor: mm?.formFactor ?? null, formFactorReported: mm?.formFactorReported ?? null,
      };
      memoMachineById.set(id, entry);
      return entry;
    });
    return memoMachines;
  }
  const nameOf = (id) => { machines(); return memoMachineById.get(id)?.name ?? id; };
  /** The machine whose app this dashboard is: the paired device looking, else the hub (PAGES `own` sections). */
  const ownMachine = () => { machines(); return memoMachineById.get(cache.settings?.you?.device ?? hubId()) ?? null; };
  /** A page's rule row: this machine's own value in an `own` section, else the global one. @param {*} rule @param {*} s its section */
  const pageRow = (rule, s) => {
    if (!s.own) return ruleRow(rule, 'global');
    const me = ownMachine();
    return me ? ruleRow(rule, 'machine', me) : null;
  };
  const machineIcon = (m) => machineIconName(m);
  /** The machine a route names, by id or by name. */
  const routeMachine = () => {
    const want = st.route.machine;
    if (!want) return null;
    const list = machines();
    const byId = memoMachineById.get(want);
    if (byId) return byId;
    const lower = want.toLowerCase();
    return list.find((m) => m.name.toLowerCase() === lower) ?? null;
  };

  // -------------------------------------------------------------- writes

  /** Settings and history after a change. @param {string} rule */
  async function reloadAfter(rule) {
    const [settings, history, status, tools] = await Promise.all([
      get('/settings'),
      get('/settings/history').then((x) => x?.changes ?? [], () => cache.history),
      rule === 'machines.hub' || rule === 'machines.label' ? get('/status').catch(() => cache.status) : Promise.resolve(cache.status),
      rule === 'tools.disabled' ? get('/tools').catch(() => cache.tools) : Promise.resolve(cache.tools),
    ]);
    cache.settings = settings;
    cache.history = history;
    cache.status = status;
    cache.tools = tools;
    bumpDataRev();
  }

  /** What a save answered ({change, effective}) put into the settings already read, for when they can't be read again. @param {*} saved */
  function showSaved(saved) {
    const c = saved?.change;
    if (!c || !saved.effective || !cache.settings) return;
    cache.settings = { ...cache.settings, rules: cache.settings.rules.map((/** @type {*} */ r) => (r.id !== c.rule ? r
      : c.scope === 'machine' ? { ...r, machines: { ...r.machines, [c.target]: saved.effective } }
        : c.scope === 'global' ? { ...r, global: saved.effective } : r)) };
    bumpDataRev();
  }

  /** A new value, or with reset: back to the layer below (POST /settings/revert, a gateway decision). @param {string} rule @param {{scope?: string, target?: string, value?: *, reset?: boolean, unlock?: boolean, confirmed?: boolean, quiet?: boolean}} body quiet: writeAll says it
   * @returns {Promise<*>} the change it made, when it made one */
  async function write(rule, body) {
    pageCache.clear();
    const key = `${rule}|${body.target ?? ''}`;
    // Turning a machine off while an agent works there asks first (offDialog); its button writes with confirmed.
    if (rule === 'machines.enabled' && body.value === false && body.target && !body.confirmed) {
      // Always fetch a fresh map before disabling so newly started agent work is never missed.
      const freshMap = await get('/devices-map').catch(() => null);
      if (freshMap) cache.map = freshMap;
      const working = agentWindowsOn(cache.map, body.target);
      if (working.length) { st.offDialog = { body, working, busy: false }; draw(); return null; }
    }
    /** @type {*} */
    let saved = null;
    try {
      const where = { rule, scope: body.scope ?? 'global', ...(body.target ? { target: body.target } : {}), ...(body.unlock ? { unlock: true } : {}) };
      saved = body.reset ? await post('/settings/revert', where) : await post('/settings', { ...where, value: body.value });
    } catch (e) {
      st.errors.set(key, humanError(e, 'Could not save setting.').replace(/^rule [\w.]+: /, ''));
      if (alive) draw();
      return null;
    }
    // Saved. Nothing from here on may say otherwise: a read that fails leaves the saved value showing.
    st.errors.delete(key);
    await reloadAfter(rule).catch(() => showSaved(saved));
    notifyShell();
    const change = saved?.change; // the change this save made, so Undo never touches another one
    const def = rules().get(rule);
    const said = body.reset ? 'Reset to default' : change?.id ? `Saved ${def?.title ?? rule}` : 'Saved';
    if (body.quiet) { /* writeAll says it */ } else if (!change?.id || (body.reset && change.from === undefined)) showToast(said); // nothing to go back to
    else showToast(said, { undo: () => { if (def?.lockedBy && alive) openLock(change, def); else void undo(change); } });
    if (alive) draw();
    return change ?? null;
  }

  /** One choice that is several settings: saves each, then says it once, with an Undo that puts all of them back. @param {string} title @param {[string, *][]} list each rule and its body */
  async function writeAll(title, list) {
    const changes = [];
    for (const [rule, body] of list) { const change = await write(rule, { ...body, quiet: true }); if (change?.id) changes.push(change); }
    if (changes.length) showToast(`Saved ${title}`, { undo: async () => { for (const c of changes.reverse()) await undo(c); } });
  }

  /** Undo one recorded change. A locked rule asks first, like editing it. @param {*} c @param {{unlock?: boolean}} [o] */
  async function undo(c, { unlock = false } = {}) {
    const key = `undo:${c.id}`;
    /** @type {*} */
    let undone = null;
    try {
      undone = await post('/settings/revert', { id: c.id, ...(unlock ? { unlock: true } : {}) });
    } catch (e) {
      const text = humanError(e, 'Could not undo it.').replace(/^rule [\w.]+: /, '');
      if (st.lockDialog) { st.lockDialog.error = text; st.lockDialog.busy = false; if (alive) draw(); throw e; }
      // Recent changes says it on the change's own row; the toast's Undo has no row, so a toast says it.
      if (alive && st.route.page === 'changes') { st.errors.set(key, text); draw(); } else showToast(text);
      // Changed again since: the page shows the value it has now.
      await reloadAfter(c.rule).then(() => { if (alive) draw(); }, () => {});
      return;
    }
    st.errors.delete(key);
    await reloadAfter(c.rule).catch(() => showSaved(undone));
    notifyShell();
    if (alive) draw();
  }

  // -------------------------------------------------------------- controls

  const ro = !mayAll;
  /**
   * Whether this dashboard may change a rule's value there: the hub every one; a device only its own machine's
   * settings the hub names (GET /settings you.mayChange, DEVICES_OWN_MACHINE_SETTINGS), and other devices' that it permits (you.mayChangeOthers).
   * @param {string} id @param {string} scope @param {*} [m]
   */
  const mayEdit = (id, scope, m) => hub || (mayAll && !PERMISSION_ROWS.includes(id) && !id.startsWith('devices.files.')) || (scope === 'machine' && deviceMayChange(cache.settings?.you, id, m?.id));
  /** @param {boolean} on @param {(v: boolean) => void} set @param {string} label @param {string} fk @param {boolean} [off] */
  const sw = (on, set, label, fk, off = ro) => h('button', { type: 'button', class: `switch${on ? ' on' : ''}`, role: 'switch', 'aria-checked': on ? 'true' : 'false', 'aria-label': label, 'data-fk': fk, disabled: off, onclick: () => set(!on) });

  /** One row's control for a rule value. @param {*} rule @param {{value: *, from: string}} eff @param {(v: *) => void} set @param {{fk: string, inherited?: boolean, editable?: boolean}} o */
  function control(rule, eff, set, o) {
    const t = rule.type; const v = eff?.value;
    const ro = o.editable === undefined ? !mayAll : !o.editable;
    switch (t.kind) {
      case 'switch': return sw(v === true, set, rule.title, o.fk, ro);
      case 'number': case 'duration': {
        const s = shown(t, v);
        return h('label', { class: `set-num${o.inherited ? ' inherit' : ''}` },
          h('input', {
            class: 'field mono', type: 'text', inputmode: 'decimal', value: s.text, placeholder: t.nullable ? 'No limit' : '', 'aria-label': rule.title, 'data-fk': o.fk, disabled: ro,
            onchange: (e) => { const p = parseShown(t, e.target.value); if (p.error) { st.errors.set(o.fk, p.error); draw(); } else set(p.value); },
            onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); },
          }),
          s.unit ? h('span', { class: 'unit' }, s.unit) : null);
      }
      case 'choice':
        return h('div', { class: 'seg', role: 'radiogroup', 'aria-label': rule.title },
          (t.options ?? []).filter((opt) => rule.id !== 'machines.mode' || modeChoices(v).some((c) => c.value === opt)).map((opt) => h('button', { type: 'button', role: 'radio', 'aria-checked': opt === v ? 'true' : 'false', class: opt === v ? 'on' : null, disabled: ro, 'data-fk': `${o.fk}:${opt}`, onclick: () => { if (opt !== v) set(opt); } }, CHOICE_LABEL[opt] ?? opt)));
      case 'text': case 'machines': {
        // Machines to pick from, by name: the picked ones are dark.
        if (rule.id === 'devices.files.noReading') {
          const picked = new Set(v ?? []);
          return h('div', { class: 'seg set-machines', role: 'group', 'aria-label': rule.title }, machines().filter((x) => x.id !== o.machine).map((x) => h('button', {
            type: 'button', class: picked.has(x.id) ? 'on' : null, 'aria-pressed': picked.has(x.id) ? 'true' : 'false', disabled: ro, 'data-fk': `${o.fk}:${x.id}`,
            onclick: () => set(picked.has(x.id) ? [...picked].filter((id) => id !== x.id) : [...picked, x.id]),
          }, x.name)));
        }
        const engine = MODEL_OF_ENGINE[rule.id] ? rules().get(MODEL_OF_ENGINE[rule.id])?.global?.value : undefined;
        const hint = engine === undefined ? null : modelHint(engine, t.suggest?.defaults);
        // Suggested values (e.g. models for the chosen engine, SCREENING_MODEL_SUGGESTIONS):
        // a dropdown with "<Engine> default" first and "Other…" last; Other opens a text box.
        // The default model is the first option already, so the list leaves it out.
        const listed = t.suggest && !hint?.off ? (t.suggest.values?.[rules().get(t.suggest.by)?.global?.value] ?? []).filter((m) => m !== hint?.model) : [];
        if (listed.length) {
          const cur = typeof v === 'string' ? v : '';
          // A saved name the list doesn't carry (e.g. one imported from v2) is offered too, selected.
          const offered = cur !== '' && !listed.includes(cur) ? [cur, ...listed] : listed;
          const custom = customOpen.has(rule.id);
          const pick = h('select', {
            class: 'field set-pick', 'aria-label': rule.title, 'data-fk': `${o.fk}:pick`, disabled: ro,
            onchange: (e) => {
              const val = e.target.value;
              if (val === OTHER) { customOpen.add(rule.id); draw(); return; }
              customOpen.delete(rule.id); if (val !== cur) set(val); else draw();
            },
          },
          h('option', { value: '', selected: !custom && cur === '' }, hint?.placeholder ?? 'Engine default'),
          offered.map((m) => h('option', { value: m, selected: !custom && cur === m }, m)),
          h('option', { value: OTHER, selected: custom }, 'Other…'));
          return h('div', { class: 'set-pickrow' }, pick, custom ? h('input', {
            class: 'field set-text mono', type: 'text', value: cur, 'aria-label': `${rule.title}, other`, 'data-fk': o.fk, disabled: ro, placeholder: 'Model name',
            onchange: (e) => set(e.target.value.trim()),
            onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); },
          }) : null);
        }
        return h('input', {
          class: `field set-text${hint ? ' mono' : ''}`, type: 'text', value: hint?.off ? '' : Array.isArray(v) ? v.join(', ') : v || o.fallback || '', 'aria-label': rule.title, 'data-fk': o.fk, disabled: ro || hint?.off,
          placeholder: rule.id === 'machines.label' || rule.id === 'machines.id' ? o.placeholder ?? '' : hint?.placeholder ?? EMPTY_MEANS[rule.id] ?? '',
          onchange: (e) => set(t.kind === 'machines' ? e.target.value.split(',').map((x) => x.trim()).filter(Boolean) : e.target.value),
          oninput: o.onInput ? (e) => o.onInput(e.target.value) : undefined,
          onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); },
        });
      }
      default: return null;
    }
  }

  const resetBtn = (onclick, fk, off = ro) => h('button', { type: 'button', class: 'set-reset', 'data-fk': fk, disabled: off, onclick }, 'Reset');
  const errLine = (key) => (st.errors.has(key) ? h('div', { class: 'set-err', role: 'alert' }, problemIcon('actionFailed'), st.errors.get(key)) : null);
  const titleBits = (rule, { perMachine = false } = {}) => [
    // Under the heading Notifications, "Notify:" says nothing.
    rule.title.replace(/^Notify: (.)/, (_all, first) => first.toUpperCase()),
    perMachine ? h('span', { class: 'set-mark' }, icon('monitor')) : null,
    rule.safetyRail ? h('span', { class: 'set-mark' }, sicon('shield')) : null,
  ];
  /** @param {string} id @param {*} m @param {*} rule */
  const lineOf = (id, m, rule) => {
    if (!(id in LINE)) return rule?.why ?? null;
    const l = LINE[id];
    return typeof l === 'function' ? l(m, rule) : l;
  };

  /** A machine's chosen Mode (ui.js MODES), or undefined. @param {*} m */
  const modeOf = (m) => MODES.find((o) => o.value === rules().get('machines.mode')?.machines?.[m?.id]?.value);
  /**
   * On a machine's page, the Mode row's line follows the chosen Mode: what agents open there now, the same words as
   * the Devices panel's (MODES). LINE keeps the row's static line, which is what search reads.
   * @param {string} id @param {*} m
   */
  const modeLine = (id, m) => (id === 'machines.mode' && m ? modeOf(m)?.line ?? null : null);
  /**
   * A quiet "Unused in <Mode>" pill beside the name of a machine's Mode row its chosen Mode does not use (MODE_ROW_NEEDS):
   * the row still takes edits, for when the Mode changes, so nothing about it dims.
   * @param {string} id @param {*} m
   */
  const unusedPill = (id, m) => {
    const needs = MODE_ROW_NEEDS[id];
    const mode = needs && m ? modeOf(m) : undefined;
    return mode && !mode[needs] ? h('span', { class: 'set-unused' }, `Unused in ${mode.label}`) : null;
  };

  /** A rule row. scope 'global' or 'machine' (with machine m). @param {*} rule @param {'global'|'machine'} scope @param {*} [m] */
  function ruleRow(rule, scope, m) {
    const target = scope === 'machine' ? m.id : undefined;
    const eff = scope === 'machine' ? rule.machines?.[m.id] : rule.global;
    if (!eff) return null;
    const fk = `${rule.id}|${target ?? ''}`;
    const layer = scope === 'machine' ? 'machine' : 'user';
    const sharesGlobal = scope === 'machine' && rule.scopes.includes('global');
    const owns = eff.from === layer;
    const canReset = owns && (eff.changed || sharesGlobal);
    const set = (value) => write(rule.id, { scope, target, value });
    const reset = () => write(rule.id, { scope, target, reset: true });
    const editable = mayEdit(rule.id, scope, m);

    if (rule.id === 'rojo.links.allowed') return linkRows(rule, eff, set, canReset ? reset : null);
    if (rule.id === 'devices.routes') return routeRows(rule, eff, set, canReset ? reset : null, fk, m);
    if (rule.id === 'screening.promptFile') return promptFileRows(rule, eff, set, canReset ? reset : null, fk, editable);
    if (ORDERS[rule.id]) return orderRows(rule, eff, set, fk);
    if (rule.type.kind === 'list') return listRows(rule, eff, set, canReset ? reset : null, fk, m);

    let line = (scope === 'machine' ? modeLine(rule.id, m) : null) ?? lineOf(rule.id, m, rule);
    if (scope === 'global') { const ov = overrideLine(rule, nameOf); if (ov) line = line ? h('span', null, line, ' ', ov) : ov; }
    // A machine's name and id: the id agents use, live while typing (MACHINES_ID_FROM_NAME), on the Name row; the Id row
    // shows the id made from the name as its placeholder.
    const naming = scope === 'machine' && (rule.id === 'machines.label' || rule.id === 'machines.id');
    /** @type {{label?: string, id?: string}} */
    const typing = {};
    const saved = () => ({ savedLabel: String(rules().get('machines.label')?.machines?.[m.id]?.value ?? ''), savedId: String(rules().get('machines.id')?.machines?.[m.id]?.value ?? '') });
    const idCap = `idcap-${m?.id ?? ''}`;
    if (naming && rule.id === 'machines.label') {
      const l = idLine(machineIdState(m, cache.settings?.ids ?? {}, saved()), nameOf);
      line = h('span', { id: idCap, class: l.bad ? 'set-id-bad' : null }, idNodes(l.parts));
    }
    const onInput = naming ? (/** @type {string} */ text) => {
      typing[rule.id === 'machines.label' ? 'label' : 'id'] = text;
      const l = idLine(machineIdState(m, cache.settings?.ids ?? {}, { ...saved(), ...typing }), nameOf);
      const el = document.getElementById(idCap);
      if (el) { el.replaceChildren(...idNodes(l.parts).map((x) => (typeof x === 'string' ? document.createTextNode(x) : x))); el.classList.toggle('set-id-bad', l.bad); }
    } : undefined;
    const idPlaceholder = rule.id === 'machines.id' && m ? idFromName(saved().savedLabel || m.configLabel) || m.id : undefined;
    return h('div', { class: `set-row${st.highlight === rule.id ? ' set-hl' : ''}`, 'data-rule': rule.id },
      h('div', { class: 'set-txt' },
        h('div', { class: 'set-name' }, titleBits(rule, { perMachine: scope === 'global' && rule.scopes.includes('machine') }), scope === 'machine' ? unusedPill(rule.id, m) : null),
        line ? h('div', { class: 'set-desc' }, line) : null,
        errLine(fk)),
      h('div', { class: 'set-ctl' },
        canReset ? resetBtn(reset, `${fk}:reset`, !editable) : null,
        control(rule, eff, set, { fk, editable, inherited: sharesGlobal && !owns, placeholder: idPlaceholder ?? m?.id, machine: m?.id, fallback: rule.id === 'machines.label' ? m?.configLabel : undefined, onInput })));
  }

  /**
   * Screening prompt (screening.promptFile): Default (built-in reference/screening-prompt.md, on by default) or
   * Custom file (full path on the hub, with Browse… in the desktop app). Requires a selected, readable file.
   */
  function promptFileRows(rule, eff, set, reset, fk, editable) {
    const saved = String(eff.value ?? 'default').trim();
    const isDefault = saved === 'default' || saved === '';
    const showCustom = !isDefault || st.promptCustom;
    const draft = st.promptCustom ? st.promptDraft : (isDefault ? '' : saved);
    const savePath = (/** @type {string} */ raw) => {
      const next = String(raw ?? '').trim();
      st.promptDraft = next;
      void write(rule.id, { scope: 'global', value: next }).then(() => {
        if (!st.errors.has(fk)) st.promptCustom = false;
      });
    };
    const browse = async () => {
      st.promptPicking = true;
      st.errors.delete(fk);
      draw();
      try {
        const res = await post('/settings/pick-file', { defaultPath: draft || (!isDefault ? saved : '') });
        if (!res?.cancelled && res?.path) {
          st.promptCustom = true;
          st.promptDraft = res.path;
          await write(rule.id, { scope: 'global', value: res.path });
          if (!st.errors.has(fk)) st.promptCustom = false;
        }
      } catch (e) {
        st.errors.set(fk, humanError(e, 'Could not open file picker.'));
      } finally {
        st.promptPicking = false;
        if (alive) draw();
      }
    };
    const seg = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': rule.title },
      h('button', {
        type: 'button', role: 'radio', 'aria-checked': !showCustom ? 'true' : 'false', class: !showCustom ? 'on' : null, disabled: !editable, 'data-fk': `${fk}:default`,
        onclick: () => {
          st.promptCustom = false;
          st.promptDraft = '';
          st.errors.delete(fk);
          if (!isDefault) set('default'); else draw();
        },
      }, 'Default'),
      h('button', {
        type: 'button', role: 'radio', 'aria-checked': showCustom ? 'true' : 'false', class: showCustom ? 'on' : null, disabled: !editable, 'data-fk': `${fk}:custom`,
        onclick: () => {
          if (showCustom) return;
          st.promptCustom = true;
          st.promptDraft = isDefault ? '' : saved;
          st.errors.delete(fk);
          draw();
        },
      }, 'Custom file'));
    const desc = isDefault && !showCustom
      ? 'Uses the built-in screening prompt.'
      : isDefault
        ? 'Choose a readable prompt file on the hub (.md or .txt).'
        : 'Uses this custom prompt file on the hub. Must stay readable.';
    return [
      h('div', { class: `set-row${st.highlight === rule.id ? ' set-hl' : ''}`, 'data-rule': rule.id },
        h('div', { class: 'set-txt' },
          h('div', { class: 'set-name' }, titleBits(rule)),
          h('div', { class: 'set-desc' }, desc),
          !showCustom ? errLine(fk) : null),
        h('div', { class: 'set-ctl' },
          reset ? resetBtn(() => { st.promptCustom = false; st.promptDraft = ''; reset(); }, `${fk}:reset`, !editable) : null,
          seg)),
      showCustom ? h('div', { class: 'set-item' },
        h('input', {
          class: 'field mono set-add', type: 'text', value: draft, placeholder: 'C:\\Prompts\\screening.md or ~/screening-prompt.md', 'aria-label': 'Custom screening prompt file path', 'data-fk': `${fk}:path`, disabled: !editable || st.promptPicking,
          oninput: (e) => { st.promptCustom = true; st.promptDraft = e.target.value; },
          onkeydown: (e) => { if (e.key === 'Enter') savePath(e.target.value); },
        }),
        editable ? h('button', { type: 'button', class: 'btn small', disabled: st.promptPicking, 'data-fk': `${fk}:save`, onclick: () => savePath(st.promptCustom ? st.promptDraft : draft) }, 'Save') : null,
        editable && cache.settings?.canPickFile ? h('button', { type: 'button', class: 'btn small', disabled: st.promptPicking, 'data-fk': `${fk}:browse`, onclick: () => void browse() }, st.promptPicking ? 'Choosing…' : 'Browse…') : null) : null,
      showCustom && st.errors.has(fk) ? h('div', { class: 'set-item' }, errLine(fk)) : null,
    ];
  }

  /** rojo.links.allowed as one switch per way. */
  function linkRows(rule, eff, set, reset) {
    const on = new Set(eff.value ?? []);
    const kinds = [...LINK_KINDS, ...[...on].filter((x) => !LINK_KINDS.some((k) => k.id === x)).map((x) => ({ id: x, title: x, line: '' }))];
    const fk = `${rule.id}|`;
    return [
      ...kinds.map((k) => h('div', { class: 'set-row', 'data-rule': rule.id },
        h('div', { class: 'set-txt' }, h('div', { class: 'set-name' }, k.title, k.id !== 'thisPC' && rule.safetyRail ? h('span', { class: 'set-mark' }, sicon('shield')) : null), k.line ? h('div', { class: 'set-desc' }, k.line) : null),
        h('div', { class: 'set-ctl' }, k.fixed ? null : sw(on.has(k.id), (v) => set(v ? [...(eff.value ?? []), k.id] : (eff.value ?? []).filter((x) => x !== k.id)), k.title, `${fk}${k.id}`)))),
      reset || st.errors.has(fk) ? h('div', { class: 'set-row set-row-foot' }, h('div', { class: 'set-txt' }, errLine(fk)), h('div', { class: 'set-ctl' }, reset ? resetBtn(reset, `${fk}:reset`) : null)) : null,
    ];
  }

  /**
   * An order setting (ORDERS: playtests.order, rojo.syncOrder): its default mode or In order; in order, one row per
   * machine with its place and up/down arrows. Moving a machine saves the whole list shown (playtestOrderList).
   */
  function orderRows(rule, eff, set, fk) {
    const cfg = ORDERS[rule.id];
    const saved = /** @type {string[]} */ (eff.value ?? []);
    const R = rules();
    const allowed = (/** @type {string} */ id) => cfg.on(R, id);
    const all = machines();
    const list = playtestOrderList(saved, all, allowed, cfg.hubFirst ? (all.find((m) => m.hub)?.id ?? null) : null);
    const inOrder = saved.length > 0;
    const ids = list.map((x) => x.id);
    const move = (/** @type {number} */ i, /** @type {number} */ by) => { const next = [...ids]; [next[i], next[i + by]] = [next[i + by], next[i]]; set(next); };
    const seg = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': rule.title },
      [[cfg.modes[0], false], [cfg.modes[1], true]].map(([label, on]) => h('button', {
        type: 'button', role: 'radio', 'aria-checked': on === inOrder ? 'true' : 'false', class: on === inOrder ? 'on' : null, disabled: ro || (on && !ids.length), 'data-fk': `${fk}:${on ? 'order' : 'spread'}`,
        onclick: () => { if (on !== inOrder) set(on ? ids : []); },
      }, label)));
    return [
      h('div', { class: `set-row${st.highlight === rule.id ? ' set-hl' : ''}`, 'data-rule': rule.id },
        h('div', { class: 'set-txt' },
          h('div', { class: 'set-name' }, titleBits(rule)),
          h('div', { class: 'set-desc' }, cfg.lines[inOrder ? 1 : 0]),
          errLine(fk)),
        h('div', { class: 'set-ctl' }, seg)),
      inOrder ? list.map((x, i) => h('div', { class: `set-item set-ord-row${x.on ? '' : ' off'}`, 'data-fk': `${fk}:item:${x.id}` },
        h('span', { class: 'set-ord' }, String(i + 1)),
        h('span', { class: 'set-ord-name' }, nameOf(x.id)),
        x.on ? null : h('span', { class: 'muted set-ord-note' }, cfg.off),
        h('button', { type: 'button', class: 'set-x', 'aria-label': `Move ${nameOf(x.id)} up`, disabled: ro || i === 0, 'data-fk': `${fk}:up:${x.id}`, onclick: () => move(i, -1) }, sicon('up')),
        h('button', { type: 'button', class: 'set-x', 'aria-label': `Move ${nameOf(x.id)} down`, disabled: ro || i === list.length - 1, 'data-fk': `${fk}:down:${x.id}`, onclick: () => move(i, 1) }, sicon('down')))) : null,
    ];
  }

  /**
   * A machine's routes (devices.routes), like T3's Environments list (the user 2026-12-09): one row per route in the
   * order its app tries them, its name with "In use" on the one the link is on, and its address and where it came
   * from in grey. The handle on the right is always there (no hover-only controls): drag a row, or focus the handle
   * and press the up/down arrows. Every move saves the whole order. Routes added by hand have a remove button.
   */
  function routeRows(rule, eff, set, reset, fk, m) {
    // The saved entries as they are (strings or {kind, name, address}): a move or a remove writes them back unchanged.
    const order = /** @type {*[]} */ (Array.isArray(eff.value) ? eff.value : []);
    const live = new Map((m?.routes ?? []).map((/** @type {*} */ r) => [String(r.id), r]));
    const rows = order.map((e) => { const own = routeEntry(e); return { ...own, ...(live.get(own.id) ?? {}), ...(own.name ? { name: own.name } : {}) }; });
    const move = (/** @type {number} */ from, /** @type {number} */ to) => {
      if (to < 0 || to >= order.length || from === to) return;
      const next = [...order];
      const [x] = next.splice(from, 1);
      next.splice(to, 0, x);
      set(next);
    };
    const adding = st.adding === rule.id;
    const stopAdding = () => { st.adding = false; draw(); };
    // Dragging marks the row under the pointer without a redraw (a redraw would drop the dragged row mid-drag).
    let from = /** @type {number|null} */ (null);
    const mark = (/** @type {Element|null} */ row) => {
      for (const el of document.querySelectorAll('.set-route.drop')) if (el !== row) el.classList.remove('drop');
      row?.classList.add('drop');
    };
    const grip = () => svg('svg', { viewBox: '0 0 16 16', class: 'grip', 'aria-hidden': 'true' },
      ...[[6, 3.5], [10, 3.5], [6, 8], [10, 8], [6, 12.5], [10, 12.5]].map(([cx, cy]) => svg('circle', { cx, cy, r: 1.25, fill: 'currentColor' })));
    return [
      rows.map((r, i) => {
        const name = routeName(r);
        const where = r.kind === 'manual' ? (r.name ? r.address ?? r.id : null) : r.url ? String(r.url).replace(/^[a-z]+:\/\//i, '').replace(/\/.*$/, '') : 'not found on this hub';
        const desc = [where, r.kind === 'manual' ? 'added by hand' : 'found automatically', r.state === 'offline' ? 'not answering' : null].filter(Boolean).join(' · ');
        return h('div', {
          class: 'set-item set-route', draggable: ro || order.length < 2 ? null : 'true', 'data-fk': `${fk}:item:${r.id}`,
          ondragstart: (/** @type {DragEvent} */ e) => { from = i; if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', r.id); } },
          ondragover: (/** @type {DragEvent} */ e) => { if (from === null) return; e.preventDefault(); mark(/** @type {Element} */ (e.currentTarget)); },
          ondrop: (/** @type {DragEvent} */ e) => { e.preventDefault(); const f = from; from = null; mark(null); if (f !== null) move(f, i); },
          ondragend: () => { from = null; mark(null); },
        },
          h('div', { class: 'set-txt' },
            h('div', { class: 'set-name' }, name, r.state === 'inUse' ? h('span', { class: 'tag use' }, 'In use') : null),
            h('div', { class: 'set-desc' }, desc)),
          r.kind === 'manual' ? h('button', { type: 'button', class: 'set-x', 'aria-label': `Remove ${name}`, disabled: ro || order.length < 2, 'data-fk': `${fk}:rm:${r.id}`, onclick: () => set(order.filter((_, j) => j !== i)) }, sicon('x')) : null,
          h('button', {
            type: 'button', class: 'set-grip', 'aria-label': `Move ${name}: up and down arrows`, disabled: ro || order.length < 2, 'data-fk': `${fk}:move:${r.id}`,
            onkeydown: (/** @type {KeyboardEvent} */ e) => {
              const by = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
              if (!by) return;
              e.preventDefault();
              move(i, i + by);
            },
          }, grip()));
      }),
      adding ? h('div', { class: 'set-item' },
        h('input', {
          class: 'field mono set-add', type: 'text', placeholder: 'main-pc.example.com:4760', 'aria-label': 'Route address', 'data-fk': `${fk}:new`,
          onkeydown: (/** @type {*} */ e) => {
            if (e.key === 'Escape') { e.stopPropagation(); stopAdding(); }
            if (e.key === 'Enter' && e.target.value.trim()) { st.errors.delete(fk); st.adding = false; set([...order, e.target.value.trim()]); }
          },
        }),
        h('button', { type: 'button', class: 'set-x', 'aria-label': 'Cancel', onclick: stopAdding }, sicon('x'))) : null,
      h('div', { class: 'set-item set-route-foot' },
        h('button', { type: 'button', class: 'set-add-route', disabled: ro || adding, 'data-fk': `${fk}:add`, onclick: () => { st.adding = rule.id; st.focusAdd = true; draw(); } }, sicon('plus'), 'Add route'),
        h('div', { class: 'set-route-err' }, errLine(fk)),
        reset ? resetBtn(reset, `${fk}:reset`) : null),
    ];
  }

  /** A list rule (folders): a head row with Add…, then one row per item with a remove button. */
  function listRows(rule, eff, set, reset, fk, m = null) {
    const ro = !mayEdit(rule.id, m ? 'machine' : 'global', m);
    const items = eff.value ?? [];
    const isFolders = rule.type.item === 'folder';
    const addKey = `${fk}:add`;
    return [
      h('div', { class: 'set-row', 'data-rule': rule.id },
        h('div', { class: 'set-txt' }, h('div', { class: 'set-name' }, titleBits(rule), unusedPill(rule.id, m)), h('div', { class: 'set-desc' }, lineOf(rule.id, m, rule)), errLine(fk)),
        h('div', { class: 'set-ctl' }, reset ? resetBtn(reset, `${fk}:reset`) : null,
          h('button', { type: 'button', class: 'btn', disabled: ro, 'data-fk': addKey, onclick: () => { st.adding = rule.id; st.focusAdd = true; draw(); } }, isFolders ? 'Add folder…' : 'Add…'))),
      !items.length && st.adding !== rule.id ? h('div', { class: 'set-item set-none' }, LIST_EMPTY[rule.id] ?? 'None.') : null,
      items.map((item, i) => h('div', { class: 'set-item' },
        isFolders ? icon('folder') : null, h('span', { class: 'mono' }, item),
        h('button', { type: 'button', class: 'set-x', 'aria-label': `Remove ${item}`, disabled: ro, 'data-fk': `${fk}:rm:${i}`, onclick: () => set(items.filter((_, j) => j !== i)) }, sicon('x')))),
      st.adding === rule.id ? h('div', { class: 'set-item' },
        isFolders ? icon('folder') : null,
        h('input', {
          class: 'field mono set-add', type: 'text', placeholder: LIST_HINT[rule.id] ?? '', 'aria-label': isFolders ? 'Folder path' : 'New item', 'data-fk': `${fk}:new`,
          onkeydown: (e) => {
            if (e.key === 'Escape') { e.stopPropagation(); st.adding = false; draw(); }
            if (e.key === 'Enter' && e.target.value.trim()) {
              if (isFolders && !isFullFolder(e.target.value)) { st.errors.set(fk, FOLDER_NOT_FULL); draw(); return; }
              const item = rule.type.item === 'placeId' ? placeIdOf(e.target.value) : e.target.value.trim();
              st.errors.delete(fk); st.adding = false; set([...items, item]);
            }
          },
        }),
        h('button', { type: 'button', class: 'set-x', 'aria-label': 'Cancel', onclick: () => { st.adding = false; draw(); } }, sicon('x'))) : null,
    ];
  }

  /** The tools grid: the machine's tools (or every tool), off ones first. */
  function toolsSection(scope, m) {
    const rule = rules().get('tools.disabled');
    if (!rule) return null;
    const eff = scope === 'machine' ? rule.machines?.[m.id] : rule.global;
    if (!eff) return null;
    const all = scope === 'machine'
      ? cache.tools?.machines?.[m.id] ?? []
      : [...new Set([...(cache.tools?.gateway ?? []), ...Object.values(cache.tools?.machines ?? {}).flat()])].sort();
    const names = scope === 'machine' ? [...all].sort() : all;
    const plain = cache.tools?.names;
    const own = eff.value ?? [];
    const { off, locked } = toolsOffFor(scope, own, cache.tools?.off, m?.id, rule.global?.value ?? []);
    const onCount = names.filter((n) => !off.has(n)).length;
    const target = scope === 'machine' ? m.id : undefined;
    const fk = `tools.disabled|${target ?? ''}`;
    const owns = eff.from === (scope === 'machine' ? 'machine' : 'user');
    const set = (name, on) => write('tools.disabled', { scope, target, value: on ? own.filter((x) => x !== name) : [...own, name] });
    // A machine with only a few tools of its own shows them in one list, not a category each.
    const groups = scope === 'machine' && names.length <= 12 && !off.size
      ? [{ title: 'On this machine', off: false, tools: names.filter((n) => toolMatches(n, st.toolFilter, plain)) }].filter((g) => g.tools.length)
      : toolGroups(names, [...off], st.toolFilter, plain);
    /** Turns a whole category on or off at once (the tools a machine cannot change are left alone). */
    const setGroup = (tools, on) => {
      const free = tools.filter((n) => !locked.has(n));
      const next = on ? own.filter((x) => !free.includes(x)) : [...new Set([...own, ...free])];
      return write('tools.disabled', { scope, target, value: next });
    };
    const body = !cache.tools
      ? h('div', { class: 'empty sm' }, 'The tool list is not available.')
      : !names.length
        ? h('div', { class: 'empty sm' }, scope === 'machine' ? 'No tools known yet: they show once this machine has connected.' : 'No tools known yet.')
        : !groups.length
          ? h('div', { class: 'empty sm' }, 'No tool matches the filter.')
          : groups.map((g) => h('div', { class: `tool-group${g.off ? ' off' : ''}` },
            h('div', { class: 'tool-head' }, g.off ? (scope === 'machine' ? 'Off on this machine' : 'Off everywhere') : g.title, h('span', { class: 'n' }, String(g.tools.length)),
              g.tools.some((n) => !locked.has(n)) ? h('span', { class: 'tool-all' },
                sw(!g.off, (v) => setGroup(g.tools, v), `${g.off ? 'Off' : g.title}: all on or off`, `${fk}:group:${g.title}`)) : null),
            h('div', { class: 'tool-grid' }, g.tools.map((n) => h('div', { class: 'tool' },
              // The plain-English name on top, the id agents call under it (TOOLS_PLAIN_NAMES).
              h('span', { class: 'tool-txt' }, h('span', { class: 'tool-name' }, toolName(n, plain)), h('span', { class: 'mono' }, n)),
              locked.has(n)
                ? h('span', null, h('button', { type: 'button', class: 'switch', role: 'switch', 'aria-checked': 'false', 'aria-label': `${toolName(n, plain)}: ${TOOL_OFF_EVERYWHERE_TIP}`, 'data-fk': `${fk}:${n}`, disabled: true }))
                : sw(!off.has(n), (v) => set(n, v), toolName(n, plain), `${fk}:${n}`))))));
    return h('section', { class: 'set-sec' },
      h('div', { class: 'set-sec-h' },
        h('h3', null, scope === 'machine' ? `Tools · ${m.name}` : 'Tools',
          rule.safetyRail ? h('span', { class: 'set-mark' }, sicon('shield')) : null,
          scope === 'global' ? h('span', { class: 'set-mark' }, icon('monitor')) : null),
        h('div', { class: 'set-sec-r' },
          owns && (scope === 'machine' || eff.changed) ? resetBtn(() => write('tools.disabled', { scope, target, reset: true }), `${fk}:reset`) : null,
          names.length ? h('span', { class: 'muted' }, `${onCount} of ${names.length} on`) : null,
          h('label', { class: 'set-filter' }, icon('search'), h('input', {
            type: 'search', placeholder: 'Filter tools', value: st.toolFilter, 'aria-label': 'Filter tools', 'data-fk': 'toolFilter',
            oninput: (e) => { st.toolFilter = e.target.value; draw(); },
            onkeydown: (e) => { if (e.key === 'Escape' && st.toolFilter) { e.stopPropagation(); st.toolFilter = ''; draw(); } },
          })))),
      errLine(fk),
      h('div', { class: 'card set-card tools-card' }, body));
  }

  /**
   * Approval's two lists (approvalLists): "Goes up on its own" and "Waits for
   * you". Where a type sits is its setting; clicking it moves it across, and
   * each side's button moves everything. Flagged images are pinned on the
   * Waits side. Recent changes undoes a move.
   */
  function approvalTable() {
    const R = rules();
    const lists = approvalLists(R);
    if (!lists) return null;
    const screeningOn = R.get('screening.enabled')?.global?.value === true;
    const move = (/** @type {*} */ t, /** @type {boolean} */ up) => write(t.rule, { scope: 'global', value: up });
    const moveAll = async (/** @type {boolean} */ up) => { for (const t of APPROVAL_TYPES) if (R.get(t.rule)?.global && (R.get(t.rule).global.value === true) !== up) await move(t, up); };
    const pill = (/** @type {*} */ t, /** @type {boolean} */ up) => h('button', {
      type: 'button', class: 'apr-pill', 'data-rule': t.rule, 'data-fk': `apr|${t.key}`, disabled: ro,
      onclick: () => move(t, !up),
    }, h('span', { class: 'apr-ic' }, sicon(t.icon)), t.title);
    const group = (/** @type {string} */ cap, /** @type {*[]} */ pills) => (pills.length ? h('div', { class: 'apr-grp' }, h('div', { class: 'apr-cap' }, cap), h('div', { class: 'apr-pills' }, pills)) : null);
    const column = (/** @type {boolean} */ up) => {
      const here = up ? lists.up : lists.wait;
      const screened = here.screened.map((t) => pill(t, up));
      if (!up && lists.flagged) screened.push(h('span', { class: 'apr-pill fixed' }, sicon('flag'), 'Flagged images', sicon('lock', 'apr-lk')));
      const scrCap = !screeningOn ? 'Screening is off: images wait' : up ? 'Screened by AI · clear ones only' : 'Screened by AI';
      const body = [group(scrCap, screened), group("Can't be screened", here.other.map((t) => pill(t, up)))].filter(Boolean);
      const showAll = lists.all !== (up ? 'up' : 'wait');
      return h('div', { class: 'apr-col' },
        h('div', { class: 'apr-h' }, sicon(up ? 'up' : 'wait'), h('span', { class: 'apr-t' }, up ? 'Goes up on its own' : 'Waits for you'),
          showAll ? h('button', { type: 'button', class: 'btn small', 'data-fk': `apr|all-${up ? 'up' : 'wait'}`, disabled: ro, onclick: () => moveAll(up) }, up ? 'All go up' : 'All wait') : null),
        body.length ? body : h('div', { class: 'empty in' }, 'Nothing'));
    };
    const errs = APPROVAL_TYPES.map((t) => errLine(`${t.rule}|`)).filter(Boolean);
    return h('div', { class: 'apr' },
      column(true), column(false),
      h('div', { class: 'apr-foot' }, errs.length ? errs : 'Click a type to move it.'));
  }

  /** The hub row on General: "Hub machine · Windows PC" and Change hub… */
  function hubRow() {
    const rule = rules().get('machines.hub');
    const cur = machines().find((m) => m.hub);
    return h('div', { class: 'set-row', 'data-rule': 'machines.hub' },
      h('div', { class: 'set-txt' },
        h('div', { class: 'set-name' }, rule?.title ?? 'Hub machine', h('span', { class: 'sep' }, '·'), cur?.name ?? hubId() ?? 'not set',
          rule?.safetyRail ? h('span', { class: 'set-mark' }, sicon('shield')) : null),
        h('div', { class: 'set-desc' }, LINE['machines.hub']),
        errLine('machines.hub|')),
      h('div', { class: 'set-ctl' }, changeHubBtn()));
  }
  const changeHubBtn = () => {
    const others = machines().filter((m) => !m.hub);
    const tip = ro ? 'This device can’t change this' : !others.length ? 'Add a second machine first' : null;
    const b = h('button', { type: 'button', class: 'btn', disabled: ro || !others.length, 'data-fk': 'changeHub', onclick: () => { st.hubDialog = { pick: others.find((m) => m.enabled)?.id ?? others[0]?.id, error: null, busy: false }; draw(); } }, 'Change hub…');
    return tip ? h('span', null, b) : b;
  };

  /** The read-only "how it is reached" row on a machine page. */
  function reachRow(m) {
    const port = cache.map?.gateway?.port ?? (location.port || null);
    if (m.hub) {
      return h('div', { class: 'set-row' },
        h('div', { class: 'set-txt' }, h('div', { class: 'set-name' }, 'This PC', h('span', { class: 'tag' }, 'Hub')),
          h('div', { class: 'set-desc' }, 'The gateway runs here', port ? [', at ', h('span', { class: 'mono ink' }, `127.0.0.1:${port}`)] : null, '.')),
        h('div', { class: 'set-ctl' }, changeHubBtn()));
    }
    const since = m.state === 'connected' && m.connectedAt ? `connected ${agoText(m.connectedAt)}` : null;
    if (m.reach === 'device') {
      // Paired by code (Add a machine > Code): its app holds a device token; Unpair revokes it.
      const pairBroken = m.reason === 'pairingRejected' || m.reason === 'pairingMissing';
      const gone = st.unpaired?.has(m.id) || pairBroken;
      const unpair = async () => {
        try { await del(`/devices/${encodeURIComponent(m.id)}/tokens`); (st.unpaired ??= new Set()).add(m.id); st.errors.delete(`unpair|${m.id}`); notifyShell(); } catch (e) { st.errors.set(`unpair|${m.id}`, humanError(e, 'Could not unpair this machine.')); }
        if (alive) draw();
      };
      const err = st.errors.get(`unpair|${m.id}`);
      const desc = m.reason === 'pairingRejected'
        ? 'Pairing refused — pair it again with a code'
        : gone ? 'Not paired — pair it again with a code'
          : ['Paired', since].filter(Boolean).join(' · ');
      return h('div', { class: 'set-row' },
        h('div', { class: 'set-txt' },
          h('div', { class: 'set-name' }, 'Link'),
          h('div', { class: 'set-desc' }, desc),
          err ? h('div', { class: 'set-err', role: 'alert' }, problemIcon('actionFailed'), err) : null),
        h('div', { class: 'set-ctl' }, gone
          ? (mayMachines ? h('button', { type: 'button', class: 'btn primary', onclick: () => ctx.navigate(`#/add-machine/code/${encodeURIComponent(m.id)}`) }, 'Pair again') : null)
          : h('button', { type: 'button', class: 'btn', disabled: !mayMachines, 'data-fk': `unpair-${m.id}`, onclick: unpair }, 'Unpair')));
    }
    return h('div', { class: 'set-row' },
      h('div', { class: 'set-txt' },
        h('div', { class: 'set-name' }, m.reach === 'thisPC' ? 'This PC' : 'Link'),
        since ? h('div', { class: 'set-desc' }, since.charAt(0).toUpperCase() + since.slice(1)) : null));
  }

  /** The Blender a machine has, and the button for what can be done about it (blenderOffer). @param {*} m */
  function blenderInstallRow(m) {
    const b = (cache.map?.machines ?? []).find((x) => x.id === m.id)?.blender;
    if (!Array.isArray(b?.versions)) return null;
    const offer = blenderOffer(b);
    const key = `blender-install|${m.id}`;
    const error = st.errors.get(key) ?? offer?.error ?? null;
    if (b.install?.state === 'running') followInstall();
    const has = b.versions.length ? [b.versions.join(', '), b.mcp ? `MCP add-on ${b.mcp}` : null].filter(Boolean).join(' · ') : null;
    const install = async () => {
      if (!offer) return;
      st.errors.delete(key);
      try { await post(blenderPost(m.id, offer), {}); await readMap(); } catch (e) { st.errors.set(key, humanError(e, blenderFailed(offer))); }
      bumpDataRev();
      if (alive) draw();
    };
    return h('div', { class: 'set-row' },
      h('div', { class: 'set-txt' },
        h('div', { class: 'set-name' }, 'Blender'),
        h('div', { class: 'set-desc', role: 'status' }, [has, offer?.text].filter(Boolean).join(' · ')),
        error ? h('div', { class: 'set-err', role: 'alert' }, problemIcon('actionFailed'), error) : null),
      offer?.button && (mayMachines || cache.settings?.you?.device === m.id)
        ? h('div', { class: 'set-ctl' }, h('button', { type: 'button', class: 'btn primary', 'data-fk': `blender-${m.id}`, onclick: install }, offer.button)) : null);
  }
  const readMap = async () => { cache.map = await get('/devices-map').catch(() => cache.map); };
  let installTimer = 0;
  /** Reads how an install goes until it ends. */
  function followInstall() {
    if (installTimer) return;
    installTimer = window.setTimeout(async () => {
      installTimer = 0;
      if (!alive) return;
      await readMap();
      bumpDataRev();
      if (alive) draw();
    }, INSTALL_POLL_MS);
  }

  /** A titled card of rows. */
  const section = (title, note, rows, { right } = {}) => {
    const kids = rows.flat(Infinity).filter(Boolean);
    if (!kids.length) return null;
    return h('section', { class: 'set-sec' },
      h('div', { class: 'set-sec-h' }, h('h3', null, title), right ?? (note ? h('div', { class: 'set-sec-r muted' }, note) : null)),
      h('div', { class: 'card set-card' }, kids));
  };

  // -------------------------------------------------------------- pages

  const takePeople = (/** @type {*} */ data) => { cache.people = data; void load(); };
  const accessPage = peoplePage({
    data: () => cache.agents, people: () => cache.people, hubId, takePeople, hub, sw, section, machines, nameOf,
    take: (data) => { cache.agents = data; bumpDataRev(); if (alive) draw(); },
    redraw: () => { bumpDataRev(); if (alive) draw(); },
  });

  function globalPage(pageId) {
    if (pageId === 'access') return accessPage();
    const R = rules(); const p = PAGES[pageId]; const placed = placedRules();
    const out = p.sections.map((s) => {
      return section(s.title, s.note, s.rows.map((id) => (id === '@hub' ? hubRow() : id === '@setup' ? setupRow() : id === '@approval' ? approvalTable() : id === '@places' ? placesRows() : GROUPS[id] ? groupRow(id) : R.get(id) ? pageRow(R.get(id), s) : null)));
    });
    if (pageId === 'general' && placed.otherGlobal.length) out.push(section('Other', null, placed.otherGlobal.map((id) => ruleRow(R.get(id), 'global'))));
    return out;
  }

  function machinePage(m) {
    const R = rules(); const placed = placedRules();
    const pairBroken = m.state !== 'connected' && (m.reason === 'pairingRejected' || m.reason === 'pairingMissing');
    // Signed out has its own banner above; the Connection header says only how the link is.
    const state = !m.enabled ? h('span', { class: 'muted' }, 'Turned off') : m.hub ? h('span', { class: 'muted' }, 'This PC')
      : m.state === 'connected' ? h('span', { class: 'muted' }, 'Connected') : pairBroken ? h('span', { class: 'set-state-bad' }, problemIcon('pair'), 'Pair again') : h('span', { class: 'set-state-bad muted' }, problemIcon('offline'), 'Not connected');
    const out = [];
    if (m.signedOut) {
      out.push(h('div', { class: 'set-alert-banner', role: 'alert' },
        problemIcon('signedOut'),
        h('div', null,
          h('b', null, 'Studio signed out'),
          h('span', { class: 'muted' }, 'Sign in to Roblox Studio there.'))));
    }
    for (const s of MACHINE_SECTIONS) {
      const unused = (/** @type {string} */ id) => MODE_ROW_NEEDS[id] && modeOf(m) && !modeOf(m)[MODE_ROW_NEEDS[id]]
        // Blender jobs count toward the same number as test copies.
        && !(id === 'testCopies.maxPerMachine' && modeOf(m).studios && rules().get('blender.allowed')?.machines?.[m.id]?.value === true);
      const rows = s.rows.filter((id) => !unused(id) && !(m.hub && NOT_ON_HUB.has(id)) && !wrongOs(m, id) && !(id === 'devices.routes' && m.reach !== 'device') && !permissionOff(id, m)).map((id) => (id === '@person' ? personRow(m) : id === '@reach' ? reachRow(m) : id === '@blender' ? blenderInstallRow(m) : R.get(id) ? ruleRow(R.get(id), 'machine', m) : null));
      // A machine switched off altogether says so here, where it can be switched on again.
      if (s.title === 'Connection' && !m.enabled && R.get('machines.enabled')) rows.push(ruleRow(R.get('machines.enabled'), 'machine', m));
      out.push(section(s.title, s.note, rows, s.title === 'Connection' ? { right: h('div', { class: 'set-sec-r' }, state) } : {}));
    }
    if (placed.otherMachine.length) out.push(section('Other', null, placed.otherMachine.map((id) => ruleRow(R.get(id), 'machine', m))));
    if (!m.hub && mayMachines) out.push(section('Remove', null, [removeRow(m)]));
    return out;
  }

  /** Whether a machine's own older permission is left out there: off, or its person's to say. @param {string} id @param {*} m */
  const permissionOff = (id, m) => PERMISSION_ROWS.includes(id) && !OWN_SWITCHES.includes(id) && (rules().get(id)?.machines?.[m.id]?.value !== true || rules().get(id).machines[m.id].from === 'person');

  /** Who uses a machine, and so what may be done there. @param {*} m */
  function personRow(m) {
    const P = cache.people;
    if (!P || m.hub || m.reach !== 'device') return null;
    const is = userOf(P, m.id); const fk = `person:${m.id}`;
    const may = is ? P.powers.filter((p) => is.powers.includes(p.id)).map((p) => p.title[0].toLowerCase() + p.title.slice(1)) : [];
    const set = async (/** @type {string} */ login) => {
      st.errors.delete(fk);
      try { takePeople(await saveUser(m.id, login || null)); } catch (e) { st.errors.set(fk, humanError(e, 'Could not save this.')); bumpDataRev(); draw(); }
    };
    return h('div', { class: 'set-row' },
      h('div', { class: 'set-txt' }, h('div', { class: 'set-name' }, 'Used by'),
        h('div', { class: 'set-desc' }, is ? (may.length ? `May ${joinNames(may)} from here.` : 'May do nothing that needs a permission.') : 'For a PC that only runs tests. It gets nobody’s permissions.'), errLine(fk)),
      h('div', { class: 'set-ctl' }, h('select', { class: 'field set-pick set-person', 'aria-label': 'Used by', 'data-fk': fk, disabled: !hub, onchange: (e) => { void set(e.target.value); } },
        h('option', { value: '', selected: !is }, 'Nobody in particular'),
        P.people.map((p) => h('option', { value: p.login, selected: is?.login === p.login }, p.name)))));
  }

  /** One row for the settings of GROUPS: a switch on while any of them is, or the days they share. @param {string} key */
  function groupRow(key) {
    const g = GROUPS[key]; const R = rules();
    const all = g.rules.map((id) => ({ rule: R.get(id), eff: R.get(id)?.global })).filter((x) => x.rule && x.eff);
    if (!all.length) return null;
    // Off means off everywhere: a machine's own value goes along.
    const set = (value) => writeAll(g.title, all.flatMap((x) => [
      ...(x.eff.value !== value ? [[x.rule.id, { scope: 'global', value }]] : []),
      ...Object.entries(x.rule.machines ?? {}).filter(([, own]) => own.from === 'machine' && own.value !== value).map(([target]) => [x.rule.id, { scope: 'machine', target, value }]),
    ]));
    const first = all[0].rule;
    const value = first.type.kind === 'switch' ? all.some((x) => x.eff.value === true) : all.some((x) => x.eff.value === 0) ? 0 : Math.max(...all.map((x) => x.eff.value));
    const editable = all.every((x) => mayEdit(x.rule.id, 'global', null));
    return h('div', { class: `set-row${st.highlight === key ? ' set-hl' : ''}`, 'data-rule': key },
      h('div', { class: 'set-txt' }, h('div', { class: 'set-name' }, g.title), h('div', { class: 'set-desc' }, g.line), all.map((x) => errLine(`${x.rule.id}|`))),
      h('div', { class: 'set-ctl' }, control({ ...first, title: g.title }, { value, from: 'user' }, set, { fk: key, editable })));
  }

  /**
   * One list of the places agents don't open (studio.launch.placesAgentsCantOpen, kept per machine): a new one counts on
   * every machine. A place only some machines keep out of says which ones may still open it.
   */
  function placesRows() {
    const rule = rules().get('studio.launch.placesAgentsCantOpen');
    if (!rule) return null;
    const ms = machines(); const at = (/** @type {*} */ m) => rule.machines?.[m.id]?.value ?? [];
    // Places playtests stay out of too are in the same list, and say so.
    const noTests = rules().get('playtests.placesAgentsCantPlaytest')?.global?.value ?? [];
    const places = [...new Set([...ms.flatMap(at), ...noTests])];
    const put = (/** @type {string} */ id, /** @type {boolean} */ on) => writeAll(names.get(id) ?? id, [
      ...ms.filter((m) => at(m).includes(id) !== on).map((m) => [rule.id, { scope: 'machine', target: m.id, value: on ? [...at(m), id] : at(m).filter((x) => x !== id) }]),
      ...(!on && noTests.includes(id) ? [['playtests.placesAgentsCantPlaytest', { scope: 'global', value: noTests.filter((x) => x !== id) }]] : []),
    ]);
    const names = new Map((cache.map?.studios ?? []).filter((x) => x.place?.id ?? x.placeId).map((x) => [String(x.place?.id ?? x.placeId), x.place?.name ?? x.name]));
    return [
      h('div', { class: 'set-row', 'data-rule': rule.id },
        h('div', { class: 'set-txt' }, h('div', { class: 'set-name' }, 'They never open these'), h('div', { class: 'set-desc' }, 'You still can. Playtests of them run, unless it says so.'), ms.map((m) => errLine(`${rule.id}|${m.id}`)), errLine('playtests.placesAgentsCantPlaytest|')),
        h('div', { class: 'set-ctl' }, h('button', { type: 'button', class: 'btn', disabled: ro, 'data-fk': 'places:add', onclick: () => { st.adding = rule.id; st.focusAdd = true; draw(); } }, 'Add…'))),
      !places.length && st.adding !== rule.id ? h('div', { class: 'set-item set-none' }, 'None.') : null,
      places.map((id) => {
        const open = ms.filter((m) => m.enabled && !at(m).includes(id)).map((m) => m.name);
        return h('div', { class: 'set-item' }, icon('ban'), names.get(id) ? h('span', null, names.get(id)) : null, h('span', { class: 'mono muted' }, id),
          open.length || noTests.includes(id) ? h('span', { class: 'muted set-place-open' }, [open.length ? `${joinNames(open)} may still open it` : '', noTests.includes(id) ? 'no playtests either' : ''].filter(Boolean).join(' · ')) : null,
          h('button', { type: 'button', class: 'set-x', 'aria-label': `Remove ${id}`, disabled: ro, 'data-fk': `places:rm:${id}`, onclick: () => void put(id, false) }, sicon('x')));
      }),
      st.adding === rule.id ? h('div', { class: 'set-item' }, icon('ban'),
        h('input', { class: 'field mono set-add', type: 'text', placeholder: LIST_HINT[rule.id], 'aria-label': 'Place', 'data-fk': 'places:new', onkeydown: (e) => {
          if (e.key === 'Escape') { e.stopPropagation(); st.adding = false; draw(); }
          if (e.key === 'Enter' && e.target.value.trim()) { const id = placeIdOf(e.target.value); st.adding = false; void put(id, true); }
        } }),
        h('button', { type: 'button', class: 'set-x', 'aria-label': 'Cancel', onclick: () => { st.adding = false; draw(); } }, sicon('x'))) : null,
    ];
  }

  /** General's "Get started" row: the Devices checklist, shown again once hidden (GET/POST /api/setup). */
  function setupRow() {
    const su = cache.setup;
    if (!su || su.done >= su.total) return null;
    const show = async () => {
      try {
        cache.setup = await post('/setup/hidden', { hidden: !su.hidden });
        bumpDataRev();
        st.errors.delete('setup|');
        window.dispatchEvent(new CustomEvent('rag:setup-changed', { detail: cache.setup }));
      } catch (e) { st.errors.set('setup|', humanError(e, 'Could not change it.')); }
      if (alive) draw();
    };
    return h('div', { class: 'set-row' },
      h('div', { class: 'set-txt' },
        h('div', { class: 'set-name' }, 'Get started', h('span', { class: 'sep' }, '·'), `${su.done} of ${su.total} done`),
        h('div', { class: 'set-desc' }, 'The setup checklist on Devices.'),
        errLine('setup|')),
      h('div', { class: 'set-ctl' }, h('button', { type: 'button', class: 'btn', disabled: !mayMachines, onclick: show }, su.hidden ? 'Show' : 'Hide')));
  }

  /** "Remove this machine" (DELETE /api/machines/:id, MACHINES_REMOVE): asks once, then leaves for General. */
  function removeRow(m) {
    const asking = st.removeAsk === m.id;
    const remove = async () => {
      st.removeBusy = m.id; draw();
      try {
        await del(`/machines/${encodeURIComponent(m.id)}`);
        st.removeAsk = null; st.errors.delete(`remove|${m.id}`);
        showToast(`Removed ${m.name}`); notifyShell();
        await load();
        ctx.navigate('#/settings/general');
      } catch (e) { st.errors.set(`remove|${m.id}`, humanError(e, 'Could not remove it.')); }
      st.removeBusy = null;
      if (alive) draw();
    };
    return h('div', { class: 'set-row' },
      h('div', { class: 'set-txt' },
        h('div', { class: 'set-name' }, 'Remove this machine'),
        h('div', { class: 'set-desc' }, m.reach === 'device' ? 'Its app is unpaired and its settings here are deleted. Nothing on the machine changes.' : 'The gateway stops reaching it and deletes its settings here. Nothing on the machine changes.'),
        errLine(`remove|${m.id}`)),
      h('div', { class: 'set-ctl' }, asking
        ? h('span', { class: 'set-ask' }, `Remove ${m.name}?`,
          h('button', { type: 'button', class: 'btn', disabled: st.removeBusy === m.id, onclick: () => void remove() }, st.removeBusy === m.id ? 'Removing…' : 'Remove'),
          h('button', { type: 'button', class: 'btn ghost', disabled: st.removeBusy === m.id, onclick: () => { st.removeAsk = null; draw(); } }, 'Keep'))
        : h('button', { type: 'button', class: 'btn', onclick: () => { st.removeAsk = m.id; draw(); } }, 'Remove…')));
  }

  /** Recent changes (#/settings/changes): newest first, each with Undo while its value is still the one in force. */
  function changesPage() {
    if (!cache.history) return [h('div', { class: 'empty' }, 'The list of changes is not available.')];
    const rows = recentChanges(cache.history, cache.settings).map(({ change: c, rule, undoable }) => {
      const key = `undo:${c.id}`;
      const where = c.target ? (c.scope === 'machine' ? nameOf(c.target) : `Place ${c.target}`) : null;
      const fromTo = `${changeWords(rule, c.from, c.scope)} → ${changeWords(rule, c.to, c.scope)}`;
      const hubName = (v) => (v === undefined ? 'default' : nameOf(String(v)));
      const what = c.rule === 'machines.hub' ? `${hubName(c.from)} → ${hubName(c.to)}` : fromTo;
      return h('div', { class: 'set-row', 'data-change': c.id },
        h('div', { class: 'set-txt' },
          h('div', { class: 'set-name' }, rule?.title ?? c.rule, where ? [h('span', { class: 'sep' }, '·'), where] : null),
          h('div', { class: 'set-desc' }, [what, c.reverts ? 'undo' : null, agoText(c.at)].filter(Boolean).join(' · ')),
          errLine(key)),
        h('div', { class: 'set-ctl' }, undoable ? h('button', {
          type: 'button', class: 'set-reset', 'data-fk': `${key}:btn`, disabled: !mayEdit(c.rule, c.scope, { id: c.target }), 
          onclick: () => (rule?.lockedBy ? openLock(c, rule) : undo(c)),
        }, 'Undo') : null));
    });
    return [section('Recent changes', null, rows.length ? rows : [h('div', { class: 'empty sm' }, 'No changes yet.')])];
  }

  /** What a search finds by the words on the rows; when there is none, by each setting's id and its whole explanation. */
  function searchPage(q) {
    const any = searchRows(q, false) ?? searchRows(q, true);
    return any ?? [h('div', { class: 'empty' }, `Nothing matches "${q.trim()}".`)];
  }

  /** @param {string} q @param {boolean} wide */
  function searchRows(q, wide) {
    const R = rules(); const out = [];
    const hit = (id) => { const r = R.get(id); const line = typeof LINE[id] === 'string' ? LINE[id] : id in LINE ? '' : r?.why; return r && (wide ? matches(q, r.title, r.why, line, r.id) : matches(q, r.title, line)); };
    for (const [pageId, p] of Object.entries(PAGES)) {
      const rows = [];
      for (const s of p.sections) for (const id of s.rows) {
        if (id === '@approval') { if (APPROVAL_TYPES.some((t) => hit(t.rule) || matches(q, t.title)) || matches(q, 'approval') || matches(q, 'goes up') || matches(q, 'waits')) rows.push(approvalTable()); } else if (id === '@hub') { if (hit('machines.hub') || matches(q, 'hub')) rows.push(hubRow()); } else if (GROUPS[id]) { if (matches(q, GROUPS[id].title, GROUPS[id].line) || GROUPS[id].rules.some(hit)) rows.push(groupRow(id)); } else if (id === '@places') { if (hit('studio.launch.placesAgentsCantOpen') || hit('playtests.placesAgentsCantPlaytest')) rows.push(placesRows()); } else if (hit(id)) rows.push(pageRow(R.get(id), s));
      }
      out.push(section(p.title, null, rows));
    }
    for (const m of machines()) {
      const rows = MACHINE_SECTIONS.flatMap((s) => s.rows).filter((id) => !id.startsWith('@') && !(m.hub && NOT_ON_HUB.has(id)) && !wrongOs(m, id) && !R.get(id)?.scopes.includes('global') && !permissionOff(id, m) && hit(id)).map((id) => ruleRow(R.get(id), 'machine', m));
      out.push(section(`Machines · ${m.name}`, null, rows));
    }
    // What no page shows: the value every machine has, or each machine's own where there is no such value.
    const found = [...HANDLED].filter((id) => id !== 'tools.disabled' && hit(id)).map((id) => R.get(id));
    out.push(section(HANDLED_TITLE, null, found.filter((r) => r.scopes.includes('global')).map((r) => ruleRow(r, 'global'))));
    for (const m of machines()) {
      const own = found.filter((r) => !r.scopes.includes('global') && !(m.hub && NOT_ON_HUB.has(r.id)) && !wrongOs(m, r.id) && !(r.id === 'devices.routes' && m.reach !== 'device'));
      out.push(section(`${HANDLED_TITLE} · ${m.name}`, null, own.map((r) => ruleRow(r, 'machine', m))));
    }
    if (hit('tools.disabled') || matches(q, 'tools')) {
      out.push(toolsSection('global'), ...machines().filter((m) => R.get('tools.disabled')?.machines?.[m.id]?.from === 'machine').map((m) => toolsSection('machine', m)));
    }
    const any = out.filter(Boolean);
    return any.length ? any : null;
  }

  // -------------------------------------------------------------- the change-hub dialog

  function hubDialog() {
    const d = st.hubDialog; if (!d) return null;
    const cur = machines().find((m) => m.hub);
    const others = machines().filter((m) => !m.hub);
    const confirm = async () => {
      if (!d.pick || d.busy) return;
      d.busy = true; d.error = null; draw();
      try {
        await post('/settings', { rule: 'machines.hub', scope: 'global', value: d.pick, unlock: true });
        st.hubDialog = null;
        await load();
        return;
      } catch (e) { d.error = humanError(e, 'Could not change the hub.'); d.busy = false; }
      draw();
    };
    const close = () => { st.hubDialog = null; draw(); };
    return h('div', { class: 'scrim dlg-scrim', onclick: (e) => { if (e.target === e.currentTarget) close(); } },
      h('div', {
        class: 'window dlg hub-dlg', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'hub-dlg-t', 'aria-describedby': 'hub-dlg-d',
        onkeydown: (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } },
      },
      h('h2', { id: 'hub-dlg-t', class: 'dlg-title' }, sicon('warn', 'warn-ic'), 'Change the hub?'),
      h('div', { id: 'hub-dlg-d', class: 'dlg-body' },
        h('p', null, 'The hub is ', h('b', { class: 'ink' }, cur?.name ?? 'not set'), '. Changing it:'),
        h('ul', null, h('li', null, 'moves edits and Rojo to another machine'), h('li', null, 'may break every game\'s agent and Rojo connections'))),
      h('label', { class: 'dlg-field' }, h('span', null, 'New hub'),
        h('select', { class: 'field', 'data-fk': 'hubPick', onchange: (e) => { d.pick = e.target.value; } },
          others.map((m) => h('option', { value: m.id, selected: m.id === d.pick ? true : null }, `${m.name}${m.enabled ? '' : ' (turned off)'}`)))),
      d.error ? h('div', { class: 'set-err', role: 'alert' }, problemIcon('actionFailed'), d.error) : null,
      h('div', { class: 'dlg-actions' },
        h('button', { type: 'button', class: 'btn', disabled: d.busy, onclick: confirm }, d.busy ? 'Changing…' : 'Change hub'),
        h('button', { type: 'button', class: 'btn primary', 'data-fk': 'hubCancel', 'data-autofocus': '', onclick: close }, 'Cancel'))));
  }

  // -------------------------------------------------------------- turning off a machine an agent works on

  function offDialog() {
    const d = st.offDialog; if (!d) return null;
    const close = () => { st.offDialog = null; draw(); };
    const confirm = async () => {
      if (d.busy) return;
      d.busy = true;
      st.offDialog = null;
      await write('machines.enabled', { ...d.body, confirmed: true });
    };
    const name = nameOf(d.body.target);
    const where = d.working.length === 1 ? d.working[0] : `${d.working.length} windows`;
    return h('div', { class: 'scrim dlg-scrim', onclick: (e) => { if (e.target === e.currentTarget) close(); } },
      h('div', {
        class: 'window dlg hub-dlg off-dlg', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'off-dlg-t', 'aria-describedby': 'off-dlg-d',
        onkeydown: (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } },
      },
      h('h2', { id: 'off-dlg-t', class: 'dlg-title' }, sicon('warn', 'warn-ic'), `Turn off ${name}?`),
      h('div', { id: 'off-dlg-d', class: 'dlg-body' }, h('p', null, h('b', { class: 'ink' }, where), `${d.working.length === 1 ? ' is' : ' are'} in use. Turning it off stops that work.`)),
      h('div', { class: 'dlg-actions' },
        h('button', { type: 'button', class: 'btn', disabled: d.busy, onclick: confirm }, 'Turn off'),
        h('button', { type: 'button', class: 'btn primary', 'data-fk': 'offCancel', 'data-autofocus': '', onclick: close }, 'Cancel'))));
  }

  // -------------------------------------------------------------- undoing a locked change (the same warning as editing it)

  /** @param {*} c @param {*} rule */
  function openLock(c, rule) { st.lockDialog = { change: c, rule, error: null, busy: false }; draw(); }

  function lockDialog() {
    const d = st.lockDialog; if (!d) return null;
    const close = () => { st.lockDialog = null; draw(); };
    const confirm = async () => {
      if (d.busy) return;
      d.busy = true; d.error = null; draw();
      try { await undo(d.change, { unlock: true }); st.lockDialog = null; await load(); } catch { /* undo() showed the error in the dialog */ }
    };
    const isHubRule = d.rule.id === 'machines.hub';
    const back = isHubRule ? (d.change.from === undefined ? 'the first machine on this PC' : nameOf(String(d.change.from))) : changeWords(d.rule, d.change.from, d.change.scope);
    return h('div', { class: 'scrim dlg-scrim', onclick: (e) => { if (e.target === e.currentTarget) close(); } },
      h('div', {
        class: 'window dlg hub-dlg lock-dlg', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'lock-dlg-t', 'aria-describedby': 'lock-dlg-d',
        onkeydown: (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } },
      },
      h('h2', { id: 'lock-dlg-t', class: 'dlg-title' }, sicon('warn', 'warn-ic'), isHubRule ? 'Change the hub back?' : `Undo ${d.rule.title}?`),
      h('div', { id: 'lock-dlg-d', class: 'dlg-body' },
        h('p', null, isHubRule ? 'The hub goes back to ' : `${d.rule.title} goes back to `, h('b', { class: 'ink' }, back), isHubRule ? '. Changing it:' : '.'),
        isHubRule ? h('ul', null, h('li', null, 'moves edits and Rojo to another machine'), h('li', null, 'may break every game\'s agent and Rojo connections')) : null),
      d.error ? h('div', { class: 'set-err', role: 'alert' }, problemIcon('actionFailed'), d.error) : null,
      h('div', { class: 'dlg-actions' },
        h('button', { type: 'button', class: 'btn', disabled: d.busy, onclick: confirm }, d.busy ? 'Undoing…' : 'Undo'),
        h('button', { type: 'button', class: 'btn primary', 'data-fk': 'lockCancel', 'data-autofocus': '', onclick: close }, 'Cancel'))));
  }

  // -------------------------------------------------------------- frame

  /** @type {Map<string, HTMLElement>} */
  const navLinksByKey = new Map();
  /** @type {HTMLElement|null} */
  let activeNavEl = null;

  function nav() {
    navLinksByKey.clear();
    activeNavEl = null;
    const ms = machines();
    const shows = machineNavShows({ loaded: Boolean(cache.settings), hub: mayMachines });
    const item = (href, ic, label, on, extra, key = null) => {
      const a = h('a', { href, class: `set-nav-i${on ? ' on' : ''}`, 'aria-current': on ? 'page' : null }, ic, h('span', { class: 'lbl' }, label), extra);
      if (key) navLinksByKey.set(key, a);
      return a;
    };
    const page = (id) => item(`#/settings/${id}`, sicon(PAGES[id].icon), PAGES[id].title, false, null, id);
    return h('nav', { class: 'set-nav', 'aria-label': 'Settings pages' },
      page('general'),
      page('agents'), page('uploads'),
      item('#/settings/access', sicon(PAGES.access.icon), PAGES.access.title, false, waiting(cache.agents) ? h('span', { class: 'tag warn' }, String(waiting(cache.agents))) : null, 'access'),
      h('div', { class: 'set-nav-h' }, 'Machines'),
      !shows.machines ? null : ms.map((m) => item(`#/settings/machine/${encodeURIComponent(m.id)}`, icon(machineIcon(m)), m.name, false,
        m.signedOut ? problemIcon('signedOut') : m.hub ? h('span', { class: 'tag set-hub' }, 'Hub') : !m.enabled ? h('span', { class: 'set-off' }, 'off') : null, `machine:${m.id}`)),
      shows.add ? item('#/add-machine', icon('plus'), 'Add a machine', false, null) : null,
      h('div', { class: 'set-nav-h' }, 'History'),
      // Recent changes (with Undo) lives here; the user removed the "N changed from default" footer (2026-12-04).
      item('#/settings/changes', icon('activity'), 'Recent changes', false, null, 'changes'),
      // A phone's bar has no room for Connect (theme.css), so it is here.
      h('a', { href: '#/connect', class: 'set-nav-i set-narrow' }, icon('connect'), h('span', { class: 'lbl' }, 'Connect')));
  }

  function syncActiveNav(key) {
    const next = key ? navLinksByKey.get(key) ?? null : null;
    if (activeNavEl === next) return;
    if (activeNavEl) { activeNavEl.classList.remove('on'); activeNavEl.removeAttribute('aria-current'); }
    activeNavEl = next;
    if (activeNavEl) { activeNavEl.classList.add('on'); activeNavEl.setAttribute('aria-current', 'page'); }
    // On a narrow screen the pages are one row that scrolls sideways (settings.css): the open one is brought into view.
    const row = activeNavEl?.parentElement;
    if (row && row.scrollWidth > row.clientWidth) activeNavEl?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }

  function crumbs() {
    const q = st.query.trim(); const m = routeMachine();
    const parts = q ? ['Search'] : st.route.machine ? ['Machines', m?.name ?? st.route.machine] : st.route.page === 'changes' ? ['Recent changes'] : [PAGES[st.route.page].title];
    return h('div', { class: 'set-crumbs' },
      h('a', { href: '#/settings/general' }, 'Settings'),
      parts.map((p, i) => [h('span', { class: 'slash', 'aria-hidden': 'true' }, '/'), h('span', { class: i === parts.length - 1 ? 'here' : null }, p)]));
  }

  function body() {
    if (st.loadError && !cache.settings) return [h('div', { class: 'empty' }, problemIcon('actionFailed'), ` Settings could not load: ${st.loadError}`)];
    if (!cache.settings) return [h('div', { class: 'empty' }, 'Loading…')];
    const q = st.query.trim();
    if (q) return searchPage(q);
    if (st.route.machine) {
      const m = routeMachine();
      return m ? machinePage(m) : [h('div', { class: 'empty' }, `No machine named "${st.route.machine}".`)];
    }
    if (st.route.page === 'changes') return changesPage();
    return globalPage(st.route.page);
  }

  function headNote() {
    if (ro) {
      // A device's own machine page: its Mode and Test copies at once change here (DEVICES_OWN_MACHINE_SETTINGS), the rest only looks.
      // On General: its own Notifications.
      // On another device's page: its Mode, while the hub permits it (devices.canChangeOtherModes).
      const at = st.route.page === 'general' ? ownMachine() : routeMachine();
      const mine = (/** @type {string} */ id) => !st.query.trim() && deviceMayChange(cache.settings?.you, id, at?.id);
      const own = joinNames(st.route.page === 'general' ? (mine('app.notify.approval') ? ['Notifications'] : [])
        : [mine('machines.mode') ? 'Mode' : '', mine('testCopies.maxPerMachine') ? 'Test copies' : ''].filter(Boolean));
      return h('span', { class: 'set-note' }, icon('lock'), own ? `Only ${own} can change ${at?.id === cache.settings?.you?.device ? 'on' : 'from'} this device` : 'View only on this device');
    }
    if (st.query.trim() || st.route.machine || !cache.settings || st.route.page === 'changes') return null;
    const R = rules();
    const per = PAGES[st.route.page].sections.some((s) => !s.own && s.rows.some((id) => R.get(id)?.scopes?.includes('machine')));
    return per ? h('span', { class: 'set-note' }, icon('monitor'), 'A machine can set its own') : null;
  }

  /** Persistent Settings modal shell so typing in Search or switching sub-pages never tears down the window/sidebar. */
  let shellBuilt = false;
  /** @type {HTMLInputElement|null} */ let searchInputEl = null;
  /** @type {HTMLElement|null} */ let navSlotEl = null;
  /** @type {HTMLElement|null} */ let crumbsSlotEl = null;
  /** @type {HTMLElement|null} */ let headNoteSlotEl = null;
  /** @type {HTMLElement|null} */ let bodyEl = null;
  /** @type {HTMLElement|null} */ let colEl = null;
  /** @type {HTMLElement|null} */ let dialogHostEl = null;
  let lastNavDataSig = '';
  let lastCrumbsSig = '';
  let lastNoteSig = '';
  let lastDlgOpen = false;

  const scheduleSearchDraw = () => {
    if (searchRaf) return;
    searchRaf = requestAnimationFrame(() => { searchRaf = 0; if (alive) draw(); });
  };

  function ensureShell() {
    if (shellBuilt) return;
    shellBuilt = true;
    searchInputEl = /** @type {HTMLInputElement} */ (h('input', {
      type: 'search', placeholder: 'Search settings', value: st.query, 'aria-label': 'Search settings', 'data-fk': 'search',
      oninput: (e) => { st.query = e.target.value; scheduleSearchDraw(); },
      onkeydown: (e) => { if (e.key === 'Escape' && st.query) { e.stopPropagation(); st.query = ''; searchInputEl.value = ''; draw(); } },
    }));
    navSlotEl = h('div', { style: { display: 'contents' } });
    crumbsSlotEl = h('div', { style: { display: 'contents' } });
    headNoteSlotEl = h('div', { style: { display: 'contents' } });
    colEl = h('div', { class: 'set-col' });
    bodyEl = h('div', { class: 'set-body' }, colEl);
    dialogHostEl = h('div', { style: { display: 'contents' } });
    render(root,
      h('div', { class: 'scrim set-scrim', onclick: (e) => { if (e.target === e.currentTarget) ctx.closeOverlay(); } },
        h('div', { class: 'window set-win', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Settings' },
          h('aside', { class: 'set-side' },
            h('label', { class: 'set-search' }, icon('search'), searchInputEl, h('kbd', null, '/')),
            navSlotEl),
          h('section', { class: 'set-main' },
            h('header', { class: 'set-head' }, crumbsSlotEl, h('div', { class: 'set-head-r' }, headNoteSlotEl,
              h('button', { type: 'button', class: 'set-close', 'aria-label': 'Close settings', onclick: () => ctx.closeOverlay() }, icon('close')))),
            bodyEl))),
      dialogHostEl);
  }

  function draw() {
    // Nothing until the first answer (or SETTINGS_FIRST_PAINT_WAIT_MS on a slow hub, then Loading…).
    if (st.waiting && !cache.settings && !st.loadError) { render(root); return; }
    st.waiting = false;
    ensureShell();

    // Keep focus, caret and scroll across redraws inside the body/dialogs (search input stays persistent in DOM).
    const active = /** @type {HTMLElement|null} */ (document.activeElement);
    const keepInBody = active && active !== searchInputEl && root.contains(active);
    const fk = keepInBody ? active.getAttribute?.('data-fk') : null;
    const caret = keepInBody && 'selectionStart' in active ? [active.selectionStart, active.selectionEnd] : null;
    const scroll = bodyEl?.scrollTop ?? 0;
    const hadDialog = Boolean(dialogHostEl?.querySelector('.hub-dlg'));

    if (searchInputEl && searchInputEl.value !== st.query) searchInputEl.value = st.query;

    const ms = machines();
    const q = st.query.trim();
    const searching = Boolean(q);
    const rm = routeMachine();
    // Rebuild the Settings sidebar ONLY when the machine list/badges change — page switches just toggle .on in O(1).
    const navDataSig = `${Boolean(cache.settings)}|${waiting(cache.agents)}|${ms.map((m) => `${m.id}:${m.name}:${m.hub ? 1 : 0}:${m.enabled ? 1 : 0}:${m.signedOut ? 1 : 0}:${m.formFactor ?? ''}`).join(',')}`;
    if (navDataSig !== lastNavDataSig && navSlotEl) {
      lastNavDataSig = navDataSig;
      render(navSlotEl, nav());
    }
    syncActiveNav(searching ? '' : rm ? `machine:${rm.id}` : st.route.page);

    const crumbsSig = `${searching ? 'search' : st.route.machine ? `m:${rm?.name ?? st.route.machine}` : st.route.page}`;
    if (crumbsSig !== lastCrumbsSig && crumbsSlotEl) {
      lastCrumbsSig = crumbsSig;
      render(crumbsSlotEl, crumbs());
    }

    const noteEl = headNote();
    const noteSig = `${ro ? 1 : 0}|${searching ? 1 : 0}|${st.route.machine ?? ''}|${st.route.page}|${Boolean(cache.settings)}|${noteEl?.textContent ?? ''}`;
    if (noteSig !== lastNoteSig && headNoteSlotEl) {
      lastNoteSig = noteSig;
      render(headNoteSlotEl, noteEl);
    }

    const hasDlg = Boolean(st.hubDialog || st.lockDialog || st.offDialog);
    if (hadDialog && !hasDlg) pageCache.clear();
    // Keep-alive page cache: clean non-search pages swap pre-rendered DOM subtrees in <0.1ms with zero element creation.
    const cacheable = Boolean(cache.settings) && !searching && !hasDlg && !st.errors.size && !st.adding && !st.promptCustom && !st.promptPicking && !st.removeAsk && !st.removeBusy && !st.toolFilter && !st.highlight && !st.unpaired?.size;
    const pageKey = cacheable ? `${rm ? `m:${rm.id}` : st.route.page}|${dataRev}` : '';
    if (bodyEl) {
      if (cacheable) {
        let cachedCol = pageCache.get(pageKey);
        if (!cachedCol) {
          cachedCol = h('div', { class: 'set-col' }, body());
          pageCache.set(pageKey, cachedCol);
        }
        colEl = cachedCol;
        if (bodyEl.firstChild !== cachedCol) bodyEl.replaceChildren(cachedCol);
      } else {
        const freshCol = h('div', { class: 'set-col' }, body());
        colEl = freshCol;
        bodyEl.replaceChildren(freshCol);
      }
    }

    if ((hasDlg || lastDlgOpen) && dialogHostEl) {
      lastDlgOpen = hasDlg;
      render(dialogHostEl, hubDialog(), lockDialog(), offDialog());
    }

    if (bodyEl) bodyEl.scrollTop = scroll;
    if (st.highlight && !st.didScrollHl) {
      const hlEl = colEl?.querySelector(`[data-rule="${CSS.escape(st.highlight)}"]`);
      if (hlEl) { st.didScrollHl = true; hlEl.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
    }
    // Never on a touch screen: its keyboard would cover the page.
    if (st.focusSearch) { st.focusSearch = false; if (!window.matchMedia('(pointer: coarse)').matches) { searchInputEl?.focus(); return; } }
    const dlg = dialogHostEl?.querySelector('.hub-dlg');
    if (dlg && !hadDialog) { /** @type {HTMLElement} */ (dlg.querySelector('[data-autofocus]'))?.focus(); return; }
    if (st.focusAdd) { st.focusAdd = false; /** @type {HTMLElement|null} */ (colEl?.querySelector('.set-add'))?.focus(); return; }
    if (fk) {
      const el = /** @type {HTMLElement|null} */ (root.querySelector(`[data-fk="${CSS.escape(fk)}"]`));
      if (el && el !== document.activeElement) {
        el.focus({ preventScroll: true });
        if (caret && 'setSelectionRange' in el) try { /** @type {*} */ (el).setSelectionRange(caret[0], caret[1]); } catch { /* not a text input */ }
      }
    }
  }

  const onSubroute = (e) => {
    if (!alive) return;
    const detail = e.detail;
    if (!detail || detail.overlay !== 'settings') return;
    st.route = parseRoute(detail.rest);
    st.highlight = detail.query?.get('highlight') || '';
    st.didScrollHl = false;
    st.query = detail.query?.get('find') || '';
    if (searchInputEl) searchInputEl.value = st.query;
    st.adding = false;
    st.promptCustom = false;
    st.hubDialog = null;
    st.lockDialog = null;
    st.offDialog = null;
    st.removeAsk = null;
    st.toolFilter = '';
    st.errors.clear();
    if (bodyEl) bodyEl.scrollTop = 0;
    draw();
    if (Date.now() - lastLoadedAt > 10000) void load();
  };
  window.addEventListener('rag:overlay-subroute', onSubroute);

  const onKey = (e) => {
    const tag = /** @type {HTMLElement} */ (e.target)?.tagName;
    if (e.key === '/' && tag !== 'INPUT' && tag !== 'SELECT' && tag !== 'TEXTAREA' && !st.hubDialog && !st.lockDialog) { e.preventDefault(); searchInputEl?.focus(); }
  };
  document.addEventListener('keydown', onKey);

  draw();
  if (firstOpen) setTimeout(() => { if (alive && st.waiting) { st.waiting = false; draw(); } }, SETTINGS_FIRST_PAINT_WAIT_MS);
  load();
  return () => { alive = false; if (searchRaf) { cancelAnimationFrame(searchRaf); searchRaf = 0; } document.removeEventListener('keydown', onKey); window.removeEventListener('rag:overlay-subroute', onSubroute); };
}
