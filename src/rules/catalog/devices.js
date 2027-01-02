// @ts-check
// Paired devices: the device port, whether devices may reach the hub over the
// LAN or the tailnet, what each device's dashboard may do (DEVICES_PERMISSIONS: a switch per machine that only the
// hub flips), and whether a device's app installs updates by itself. Pairing, system info and how updates
// are checked are fixed in src/constants/devices.js.
import { defineRule, t } from '../define.js';

const group = 'devices';
const views = ['Devices', 'list_devices'];
const DELEGATE = { date: '2026-12-26', ref: 'the user: "make a change so the hub can delegate all permissions to different devices, stop hiding permissions in code to hub only"' };
const FILE_TOOLS = [...views, 'insert_instance', 'search_place_file', 'upload_images', 'open_test_copy', 'run_playtest', 'run_blender'];
const READING = { date: '2027-01-01', ref: 'the user: reading files between PCs needs no permission and can be turned off on the hub, per pair; files with sign-ins stay out of reach (docs/EVERY-PC.md)' };
const OWN_FILES = { date: '2027-01-01', ref: 'the user: every PC is a full gateway for its own agents, and only the hub controls what each PC may do (docs/EVERY-PC.md)' };

export default [
  // Was the constant DEVICES_PORT until the user made the hub's ports settings (the user, 2026-12-08). Read by
  // src/machines/deviceLink.js resolveDevicePort() at start; connected apps learn a new value at once (the welcome's and
  // the routes message's nextPort) and move to it when the hub restarts on it.
  defineRule({
    id: 'devices.port', title: 'Device port', group,
    type: t.number({ min: 1, max: 65535 }), default: 4760, safetyRail: true,
    why: "Paired machines' apps and their dashboards reach the hub on this port; change it if another program holds it. Apps connected when it changes move to it by themselves; one offline then must be paired again.",
    learnedFrom: { ref: '3c6e053' },
    applies: 'app-restart', level: 'advanced',
    appliesTo: [...views, 'machine_screenshot', 'dashboard'],
    v2: 'lib/devices.js:26-27 (devices.port); server.js:2935-2943 (env STUDIO_GATEWAY_DEVICE_PORT)',
  }),
  defineRule({
    id: 'devices.allowLan', title: 'Devices may connect over the LAN', group,
    type: t.switch(), default: true, applies: 'immediately', safetyRail: true, level: 'essential',
    why: 'Fastest at home, but it opens the device port to the local network (a token is still needed); off keeps devices on the tailnet.',
    learnedFrom: { ref: '8b1bb59' },
    appliesTo: [...views, 'dashboard'], v2: 'lib/devices.js:33-34, 581-584, 700-706 (allowLan; devices.json wins; dashboard toggle re-listens at once)',
  }),
  defineRule({
    id: 'devices.tailscalePublish', title: 'Publish on your tailnet', group,
    type: t.switch(), default: true, applies: 'app-restart', level: 'essential',
    why: "At start the hub runs 'tailscale serve' for its device port and copy relay, so devices away from home and Studios on other machines reach it over your tailnet. It changes this PC's Tailscale settings; off keeps the hub on the LAN.",
    appliesTo: [...views, 'dashboard', 'copy_instance', 'paste_instance', 'insert_instance'],
    v2: 'lib/devices.js:705-718, 749; server.js:757,1093-1096, 2938, 2944, 2953-2966 (devices.tailscale / transfer.tailscale)',
  }),
  // Read by src/machines/deviceLink.js (routesFor): each app is sent its own list in this order, and dials down it.
  defineRule({
    id: 'devices.routes', title: 'Routes', group,
    type: t.list('route'), default: ['lan', 'tailscale'], scopes: ['machine'], applies: 'immediately', level: 'essential',
    why: "How this machine's app reaches the hub, in order: it uses the first route that answers and moves down the list when one fails; when none answers the machine is down. 'lan' and 'tailscale' are found by the hub; any other entry is an address the app dials as given (the user, 2026-12-09).",
    appliesTo: [...views, 'dashboard'],
    v2: 'lib/devices.js:214-219 (a fixed order: LAN, Tailscale, manual)',
  }),
  defineRule({
    id: 'devices.canApprove', title: 'Can approve uploads', group,
    type: t.switch(), default: false, scopes: ['machine'], safetyRail: true, level: 'essential',
    why: 'On: this machine can approve or decline every upload. Off: its dashboard is view-only. Only the hub can change this.',
    learnedFrom: { date: '2026-12-04', ref: "The user: 'If the device has permission to approve uploads it can approve all uploads.'" },
    appliesTo: [...views, 'Uploads'], v2: 'lib/devices.js:112,125 (canApprove, uncommitted); lib/request-guard.js:98',
  }),
  // Read by src/core/api.js for the settings DEVICES_OTHER_MACHINE_SETTINGS names (POST /settings, /settings/revert, `you`).
  defineRule({
    id: 'devices.canChangeOtherModes', title: "Can change other devices' Mode", group,
    type: t.switch(), default: false, scopes: ['machine'], safetyRail: true, level: 'essential',
    why: "On: this machine's dashboard and agents can change the Mode of every other paired device, never the hub's. Off: only its own Mode, which every device can always change. Only the hub can change this.",
    learnedFrom: { date: '2026-12-24', ref: 'the user: "all devices should be allowed to change their own device mode, and then also make it a permission switch for the gateway to give out", then "the permission should be can change other devices mode"' },
    applies: 'immediately',
    agentText: "'{device}' may not change another device's Mode: turn on \"Can change other devices' Mode\" for it on the hub.",
    appliesTo: [...views, 'Settings'], v2: 'none: new in v3',
  }),
  // Each read by src/core/api.js for the routes that name it (DEVICES_PERMISSIONS).
  defineRule({
    id: 'devices.canReviewDeclined', title: 'Can review declined uploads', group,
    type: t.switch(), default: false, scopes: ['machine'], safetyRail: true, level: 'essential',
    why: "On: this machine's dashboard can reopen an upload the screening declined and decide it itself; approving it also takes Can approve uploads. Off: only the hub can. Only the hub can change this.",
    learnedFrom: DELEGATE, applies: 'immediately',
    agentText: "'{device}' may not review declined uploads: turn on \"Can review declined uploads\" for it on the hub.",
    appliesTo: [...views, 'Uploads'], v2: 'lib/request-guard.js:27-42 (HUB_ONLY: no device could)',
  }),
  defineRule({
    id: 'devices.canControlStudios', title: 'Can control Studio windows', group,
    type: t.switch(), default: false, scopes: ['machine'], safetyRail: true, level: 'essential',
    why: "On: this machine's dashboard and agents can save, restart and close Studio windows on every machine, the hub included. Off: only the windows on its own machine, which they can always control; its agents also the ones the gateway opened, such as their test copies. Only the hub can change this.",
    learnedFrom: DELEGATE, applies: 'immediately',
    agentText: "'{device}' may not control Studio windows on another machine: turn on \"Can control Studio windows\" for it on the hub.",
    appliesTo: [...views], v2: 'lib/request-guard.js:27-42 (HUB_ONLY: no device could)',
  }),
  defineRule({
    id: 'devices.canPublish', title: 'Can publish games', group,
    type: t.switch(), default: false, scopes: ['machine'], safetyRail: true, level: 'essential',
    why: "On: this machine's dashboard can publish an open Studio window to its live Roblox game with the hub's key. Off: only the hub can. Only the hub can change this.",
    learnedFrom: DELEGATE, applies: 'immediately',
    agentText: "'{device}' may not publish games: turn on \"Can publish games\" for it on the hub.",
    appliesTo: [...views], v2: 'lib/request-guard.js:27-42 (HUB_ONLY: no device could)',
  }),
  defineRule({
    id: 'devices.canManageRojo', title: 'Can manage Rojo projects', group,
    type: t.switch(), default: false, scopes: ['machine'], safetyRail: true, level: 'essential',
    why: "On: this machine can add, start, stop, open and remove Rojo projects, move their syncs, browse and clone into project folders and install the plugin, on every machine, from the dashboard, its Studio plugin or its agents. Off: only the hub can. Test copies still get their project's code. Only the hub can change this.",
    learnedFrom: DELEGATE, applies: 'immediately',
    agentText: "'{device}' may not manage Rojo projects: turn on \"Can manage Rojo projects\" for it on the hub.",
    appliesTo: [...views, 'Projects', 'rojo_connect'], v2: 'lib/request-guard.js:27-42 (HUB_ONLY: no device could)',
  }),
  defineRule({
    id: 'devices.canManageKeys', title: 'Can manage keys', group,
    type: t.switch(), default: false, scopes: ['machine'], safetyRail: true, level: 'essential',
    why: "On: this machine's dashboard can see, add, replace, assign, hold and remove the hub's Roblox keys and cookie, and its agents can add a key; their values are still never shown. Off: only the hub can. Only the hub can change this.",
    learnedFrom: DELEGATE, applies: 'immediately',
    agentText: "'{device}' may not manage keys: turn on \"Can manage keys\" for it on the hub.",
    appliesTo: [...views, 'Keys'], v2: 'lib/request-guard.js:27-42 (HUB_ONLY: no device could)',
  }),
  // Read by src/core/callerFiles.js, for agents on that machine (noReading) and for its files. Only the hub changes them (DEVICES_FILE_SETTINGS).
  defineRule({
    id: 'devices.files.noReading', title: "Can't read files on", group,
    type: t.machines(), default: [], scopes: ['machine'], safetyRail: true, level: 'essential',
    why: "Agents on this machine can use files on every other machine, by putting that machine's name before the path, except on the machines named here. Each use is in the Activity, and files with sign-ins stay closed. Turning one off also stops a file that is on its way. Only the hub can change this.",
    learnedFrom: READING, applies: 'immediately',
    agentText: "Agents on '{device}' may not read files on '{machine}' ({path}): the user turned that off on the hub, in Settings > '{device}' > \"Can't read files on\". Files on '{device}' are always open: give their path as it is there.",
    appliesTo: FILE_TOOLS, v2: 'none: new in v3',
  }),
  defineRule({
    id: 'devices.files.readAnyway', title: 'Folders other PCs may read anyway', group,
    type: t.list('folder'), default: [], scopes: ['machine'], safetyRail: true, level: 'advanced',
    why: 'Agents on other machines get nothing from the folders programs keep their own data in: AppData, ProgramData and Windows, or Library and the system folders on a Mac, and everything in a home folder whose name starts with a dot. The folders named here are open all the same. Files whose name or content is a sign-in stay closed in them too. Only the hub can change this.',
    learnedFrom: READING, applies: 'immediately', appliesTo: FILE_TOOLS, v2: 'none: new in v3',
  }),
  defineRule({
    id: 'devices.files.closedFolders', title: 'Folders other PCs may never read', group,
    type: t.list('folder'), default: [], scopes: ['machine'], safetyRail: true, level: 'advanced',
    why: 'Closed to agents on other machines, besides the folders programs keep their own data in. Agents on this machine still read them. Only the hub can change this.',
    learnedFrom: READING, applies: 'immediately', appliesTo: FILE_TOOLS, v2: 'none: new in v3',
  }),
  defineRule({
    id: 'devices.files.closedNames', title: 'File names other PCs may never read', group,
    type: t.list('string'), default: [], scopes: ['global', 'machine'], safetyRail: true, level: 'advanced',
    why: 'Files and folders of these names are closed to agents on other machines wherever they are, besides the usual ones for keys and sign-ins (.env, .ssh, .git, *.pem, credentials and the like). * stands for anything, as in *.secret. Only the hub can change this.',
    learnedFrom: READING, applies: 'immediately', appliesTo: FILE_TOOLS, v2: 'none: new in v3',
  }),
  defineRule({
    id: 'devices.canWriteOtherFiles', title: 'Can write files on other machines', group,
    type: t.switch(), default: false, scopes: ['machine'], safetyRail: true, level: 'essential',
    why: "On: agents on this machine can save pictures on the hub's disk and add a Rojo project there, by putting the hub's name before the path. Each one is in the Activity, and the places of programs' own data stay closed. Off: they save on their own machine only, which needs no switch. Only the hub can change this.",
    learnedFrom: OWN_FILES, applies: 'immediately',
    agentText: "'{device}' may not write files on '{machine}' ({path}): the user turns on \"Can write files on other machines\" for it on the hub. Files on '{device}' need no switch: give their path as it is there.",
    appliesTo: [...views, 'save_image', 'rojo_project'], v2: 'none: new in v3',
  }),
  // Read by src/features/blender for an agent whose calls come through that machine's app.
  defineRule({
    id: 'devices.canRunBlender', title: 'Can run Blender on other machines', group,
    type: t.switch(), default: false, scopes: ['machine'], safetyRail: true, level: 'essential',
    why: "On: agents on this machine can send Blender jobs to every machine that can open Blender, the hub included. A job is a Python script that can read and change files where it runs. Off: they can run Blender on this machine only. Only the hub can change this.",
    learnedFrom: { date: '2026-12-29', ref: 'Blender jobs: the first tool that runs a program an agent wrote on another machine' }, applies: 'immediately',
    agentText: "Agents on '{device}' may run Blender on '{device}' only: the user turns on \"Can run Blender on other machines\" for it on the hub.",
    appliesTo: [...views, 'run_blender'], v2: 'none: new in v3',
  }),
  defineRule({
    id: 'devices.canChangeSettings', title: 'Can change all settings', group,
    type: t.switch(), default: false, scopes: ['machine'], safetyRail: true, level: 'essential',
    why: "On: this machine's dashboard can change every setting for every machine, the hub included, except these permissions, and its agents every setting agents may change. Off: only its own Mode, test copies and notifications, which it can always change. Only the hub can change this.",
    learnedFrom: DELEGATE, applies: 'immediately',
    agentText: "'{device}' may not change this setting: turn on \"Can change all settings\" for it on the hub.",
    appliesTo: [...views, 'Settings'], v2: 'lib/request-guard.js:27-42 (HUB_ONLY: no device could)',
  }),
  defineRule({
    id: 'devices.canManageMachines', title: 'Can manage machines', group,
    type: t.switch(), default: false, scopes: ['machine'], safetyRail: true, level: 'essential',
    why: "On: this machine's dashboard can pair, unpair, rename and remove machines, update their apps, turn on Studio's MCP server and re-check sign-ins, and its agents can rename a machine, turn on its MCP server and restart its link. It can never pair a machine that has a permission it lacks. Off: only the hub can. Only the hub can change this.",
    learnedFrom: DELEGATE, applies: 'immediately',
    agentText: "'{device}' may not manage machines: turn on \"Can manage machines\" for it on the hub.",
    appliesTo: [...views, 'Settings', 'Updates'], v2: 'lib/request-guard.js:27-42 (HUB_ONLY: no device could)',
  }),
  // Read by the desktop app (app/shell.js, its own switches) for its own machine, at each update check.
  defineRule({
    id: 'devices.updates.autoInstall', title: 'Install app updates by itself', group,
    type: t.switch(), default: true, scopes: ['global', 'machine'], level: 'advanced',
    why: "A paired machine's app downloads, checks and installs the hub's version when the hub moves on, then restarts by itself. Off: its tray says an update is ready, and it installs when someone picks it there. An app on another version than the hub may stop working with it.",
    learnedFrom: { date: '2026-12-08', ref: 'was the constant DEVICES_UPDATES_AUTO_INSTALL (a setting until 2026-12-04); the user 2026-12-08: a setting again' },
    applies: 'immediately',
    appliesTo: ['Devices', 'Updates', 'Tray'], v2: 'electron/updater.cjs:118-162 (devices.updates.autoInstall)',
  }),
];
