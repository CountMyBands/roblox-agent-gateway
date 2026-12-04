// @ts-check
// open_test_copy: how a throwaway copy of a game is made, delivered, opened
// and cleaned up. Defaults are v2's code defaults (lib/test-copies.js,
// lib/place-hosts.js, server.js).
import { defineRule, t } from '../define.js';

const group = 'testCopies';
const tools = ['open_test_copy', 'run_playtest'];

export default [
  // ---------------------------------------------------------------- making the copy
  defineRule({
    id: 'testCopies.saveHubStudiosFirst', title: "Save the hub's Studios before a copy", group,
    type: t.switch(), default: true, scopes: ['place'], level: 'essential',
    why: "A copy is downloaded from Roblox, so the hub's open Studio of that place is saved first to include the code Rojo synced into it.",
    agentText: "The hub Studio could not be saved first, so this copy is the place as Roblox last saved it (an earlier save or autosave) and may not have the code synced since. Check that your change is in it before trusting a result.",
    appliesTo: tools, v2: 'server.js:2849-2878 (saveLatest); lib/test-copies.js:291-298',
  }),
  defineRule({
    id: 'testCopies.hubSaveTimeoutMs', title: 'Hub save time limit', group,
    type: t.duration('ms', { min: 1000 }), default: 300000, scopes: ['place'], level: 'advanced',
    why: 'A big Team Create save can take minutes; cutting it off marks the Studio as unresponsive mid-save.',
    learnedFrom: { ref: 'server.js HUB_SAVE_TIMEOUT (uncommitted)' },
    appliesTo: tools, v2: 'server.js:74',
  }),
  defineRule({
    id: 'testCopies.freshDownloadAfterSave', title: 'Download again after a fresh save', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'A new save makes any earlier download stale, so the reuse window is skipped.',
    appliesTo: tools, v2: 'lib/test-copies.js:296',
  }),
  defineRule({
    id: 'testCopies.download.account', title: 'Account that downloads the place', group,
    type: t.choice(['activeUploadAccount', 'none']), default: 'activeUploadAccount', safetyRail: true, level: 'essential',
    why: "Downloading a place needs a Roblox credential; today the active upload account's place key or cookie is used.",
    learnedFrom: { ref: '8b1bb59' },
    appliesTo: tools, v2: 'server.js:2835-2839 (credentials)',
  }),
  defineRule({
    id: 'testCopies.download.via', title: 'Download route', group,
    type: t.choice(['keyThenCookie', 'keyOnly', 'cookieOnly']), default: 'keyThenCookie', level: 'advanced',
    why: 'The Open Cloud key is tried first; the .ROBLOSECURITY cookie is the fallback when the key cannot download places.',
    agentText: 'The place could not be downloaded: the Open Cloud key needs legacy-asset:manage ("Place downloads") for this place.',
    appliesTo: tools, v2: 'lib/test-copies.js:147-162',
  }),
  defineRule({
    id: 'testCopies.download.timeoutMs', title: 'Place download time limit', group,
    type: t.duration('ms', { min: 1000 }), default: 300000, level: 'advanced',
    why: 'A large place over a slow link takes a while, but a hung download must end.',
    appliesTo: tools, v2: 'lib/test-copies.js:49,131',
  }),
  defineRule({
    id: 'testCopies.download.minBytes', title: 'Smallest believable download', group,
    type: t.number({ unit: 'bytes', min: 0 }), default: 16, level: 'advanced',
    why: 'A near-empty answer from Roblox is an error page, not a place.',
    appliesTo: tools, v2: 'lib/test-copies.js:155',
  }),
  defineRule({
    id: 'testCopies.download.shareConcurrent', title: 'One download per place at a time', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'Copies started together share one download instead of fetching the same place several times.',
    appliesTo: tools, v2: 'lib/test-copies.js:123,171-183',
  }),
  defineRule({
    id: 'testCopies.reuseSnapshotSeconds', title: 'Reuse a recent download for', group,
    type: t.duration('s', { min: 0 }), default: 60, scopes: ['place'], level: 'advanced',
    why: 'Copies opened within a minute of each other use the same download instead of fetching again.',
    appliesTo: tools, v2: 'lib/test-copies.js:36,287 (testCopies.reuseSnapshotSeconds; per-call reuse_snapshot_seconds)',
  }),
  defineRule({
    id: 'testCopies.placeIdFromProject', title: 'Take the place from the project', group,
    type: t.switch(), default: true, level: 'advanced',
    why: "When a Rojo project names exactly one servePlaceIds entry, that is the place to copy; otherwise the agent must say which.",
    agentText: 'Which place? {project} has no single servePlaceIds entry to take it from; pass place_id (the published place) or place_file (a .rbxl on the hub PC).',
    appliesTo: ['open_test_copy'], v2: 'lib/test-copies.js:228-235,282-285',
  }),
  defineRule({
    id: 'testCopies.placeFile.hubOnly', title: 'place_file must be a place file on the hub', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'A copy from disk is read from the hub only, and only from a .rbxl or .rbxlx file.',
    appliesTo: ['open_test_copy'], v2: 'lib/test-copies.js:277-280',
  }),
  defineRule({
    id: 'testCopies.mergeRepo.allowed', title: 'Merge the repo into the copy', group,
    type: t.switch(), default: false, safetyRail: true, level: 'advanced',
    why: 'Merging repo code into a copy needed Lune, which used about 15 GB and exhausted the hub; a copy is the saved place as is.',
    learnedFrom: { date: '2026-11-28', ref: 'Lune removal (uncommitted)' },
    agentText: 'merge_repo is turned off: the gateway no longer runs Lune. A test copy is the saved place, holding the code Rojo has synced into the hub Studio. Put the code in the main repo checkout Rojo serves, let it sync, then open a copy.',
    appliesTo: ['open_test_copy'], v2: 'lib/test-copies.js:16-18,288',
  }),
  defineRule({
    id: 'testCopies.keepOnHub', title: 'Built copies kept on the hub', group,
    type: t.number({ min: 0 }), default: 10, level: 'advanced',
    why: 'Older copy files on the hub are deleted so they do not pile up.',
    appliesTo: tools, v2: 'lib/test-copies.js:35,196-203 (testCopies.keep)',
  }),
  defineRule({
    id: 'testCopies.gitStateTimeoutMs', title: 'Repo state check time limit', group,
    type: t.duration('ms', { min: 0 }), default: 15000, level: 'advanced',
    why: 'Each copy reports the repo commit it was made next to; a slow git must not hold the copy up.',
    appliesTo: ['open_test_copy'], v2: 'lib/test-copies.js:186-194',
  }),

  // ---------------------------------------------------------------- delivering it
  defineRule({
    id: 'testCopies.deliver.timeoutMs', title: 'Copy delivery time limit', group,
    type: t.duration('ms', { min: 1000 }), default: 150000, scopes: ['machine'], level: 'advanced',
    why: "A copy (~15 MB) must reach its machine well inside an agent client's usual 300 s call limit, which also covers the download and launch.",
    learnedFrom: { ref: '4ee1ceb' },
    appliesTo: tools, v2: 'lib/place-hosts.js:57-59',
  }),
  defineRule({
    id: 'testCopies.deliver.stallMs', title: 'Give up on a stalled delivery after', group,
    type: t.duration('ms', { min: 1000 }), default: 30000, scopes: ['machine'], level: 'advanced',
    why: 'A delivery that makes no progress fails fast instead of hanging the call.',
    learnedFrom: { ref: '4ee1ceb' },
    appliesTo: tools, v2: 'lib/place-hosts.js:213,227-229',
  }),
  defineRule({
    id: 'testCopies.machineFolder.windows', title: 'Copy folder on Windows machines', group,
    type: t.text(), default: '%LOCALAPPDATA%\\RAG\\places', scopes: ['machine'], level: 'platform',
    why: 'Where delivered copies land on a Windows machine.',
    appliesTo: tools, v2: 'lib/place-hosts.js:49',
  }),
  defineRule({
    id: 'testCopies.machineFolder.mac', title: 'Copy folder on Macs', group,
    type: t.text(), default: '~/.rag/places', scopes: ['machine'], level: 'platform',
    why: 'Where delivered copies land on a Mac; the Mac focus guard recognises copies by this folder too.',
    appliesTo: tools, v2: 'lib/place-hosts.js:50; recorder/mac-control.swift:103-112',
  }),
  defineRule({
    id: 'testCopies.machineFolder.purgeDays', title: 'Clear the copy folder of files older than', group,
    type: t.duration('days', { min: 0 }), default: 3, scopes: ['machine'], level: 'advanced',
    why: "Copies left behind by crashes are deleted on each delivery so they don't fill the machine's disk.",
    appliesTo: tools, v2: 'lib/place-hosts.js:51,331,458',
  }),

  // ---------------------------------------------------------------- what a copy is
  defineRule({
    id: 'testCopies.fileName', title: 'Copy file name', group,
    type: t.text(), default: '<project slug, 40>-[n-]<yyyymmdd>-<hhmmss>.rbxl', level: 'platform',
    why: 'Copies get distinct, dated names the sweeps can recognise; two made in the same second get a counter.',
    learnedFrom: { ref: '8185413' },
    appliesTo: tools, v2: 'lib/test-copies.js:87-88,213-218',
  }),
  defineRule({
    id: 'testCopies.recognisePattern', title: 'What counts as a test copy', group,
    type: t.text(), default: '[\\\\/](?:RAG[\\\\/]places|\\.rag[\\\\/]places|places[\\\\/]copies)[\\\\/][a-z0-9-]+-\\d{8}-\\d{6}\\.rbxl$',
    safetyRail: true, level: 'platform',
    why: 'Only windows whose file matches this may be closed by the sweeps and have their file deleted, never a place the user opened.',
    learnedFrom: { ref: '8b1bb59' },
    appliesTo: [...tools, 'close_studio'], v2: 'lib/place-hosts.js:55 (isTestCopyFile)',
  }),
  defineRule({
    id: 'testCopies.recogniseRbxlx', title: 'Treat .rbxlx copies as test copies', group,
    type: t.switch(), default: false, level: 'advanced',
    why: 'Copies of XML places keep the .rbxlx extension; today they are not recognised, so sweeps skip them (known gap).',
    appliesTo: [...tools, 'close_studio'], v2: 'lib/test-copies.js:221 vs lib/place-hosts.js:55',
  }),
  defineRule({
    id: 'testCopies.nextStepText', title: 'Next step given with a new copy', group,
    type: t.text(), level: 'advanced',
    default: 'This Studio is yours: playtest in {target} (wait_for_playtest with that target_studio_id, then start_stop_play), and call close_studio with it as soon as you are done. It is a local file (PlaceId 0), so DataStores, teleports and uploads do not work there.',
    why: 'Tells the agent how to use the copy and what does not work in a local file.',
    appliesTo: ['open_test_copy'], v2: 'lib/test-copies.js:333-337',
  }),

  defineRule({
    id: 'testCopies.purposeMaxChars', title: 'Test copy name length', group,
    type: t.number({ min: 8 }), default: 80, level: 'advanced',
    why: "A copy is named after its purpose (the agent's label, else the call's intent) on the Devices map and in Activity, so the name stays one short line.",
    learnedFrom: { date: '2026-12-04', ref: 'the user: test copies named by purpose' },
    appliesTo: ['open_test_copy', 'run_playtest', 'Devices', 'Activity'],
    v2: 'none: new in v3 (v2 copies had no purpose; queue labels are cut at 120, lib/playtest-queue.js:299)',
  }),

  // ---------------------------------------------------------------- limits
  defineRule({
    id: 'testCopies.maxPerMachine', title: 'Test copies open at once', group,
    type: t.number({ min: 1, nullable: true }), default: null, scopes: ['machine'], level: 'essential',
    why: 'Caps how many throwaway Studios a machine runs; empty means no limit.',
    learnedFrom: { ref: '8b1bb59' },
    agentText: "'{machine}' already has {open} test copies open, its limit. Close yours if you are done with it (close_studio), wait for another agent to close theirs, or use another machine.",
    appliesTo: tools, v2: 'server.js:2841,3215 (backend maxTestCopies); lib/test-copies.js:246-251',
  }),

  // ---------------------------------------------------------------- closing copies
  defineRule({
    id: 'testCopies.idleCloseMinutes', title: 'Close a copy left unused for', group,
    type: t.duration('min', { min: 0 }), default: 10, scopes: ['machine'], level: 'essential',
    why: 'Agents forget to close copies; one no tool has touched for this long is closed and its file deleted (0 never).',
    learnedFrom: { ref: 'e95f30d' },
    appliesTo: tools, v2: 'lib/test-copies.js:38,441-449',
  }),
  defineRule({
    id: 'testCopies.touchOnEveryCall', title: 'Every call counts as use', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'Any tool call on a copy, before and after it runs, restarts its idle clock.',
    appliesTo: tools, v2: 'server.js:3028,3038',
  }),
  defineRule({
    id: 'testCopies.strayCloseMinutes', title: 'Close a copy Studio lost for', group,
    type: t.duration('min', { min: 0 }), default: 2, scopes: ['machine'], level: 'advanced',
    why: 'A copy window that never connected, or lost its connection, is closed once it has been unlisted this long.',
    learnedFrom: { ref: '63ff388' },
    appliesTo: tools, v2: 'lib/test-copies.js:43,452-479',
  }),
  defineRule({
    id: 'testCopies.strayMinAgeMinutes', title: 'Never take a window younger than', group,
    type: t.duration('min', { min: 0 }), default: 4, scopes: ['machine'], level: 'advanced',
    why: 'A window still starting up is never mistaken for a lost one.',
    learnedFrom: { ref: '63ff388' },
    appliesTo: tools, v2: 'lib/test-copies.js:44,468 (orphanMinAgeMinutes)',
  }),
  defineRule({
    id: 'testCopies.unresponsiveCloseMinutes', title: 'Close a copy unresponsive for', group,
    type: t.duration('min', { min: 0 }), default: 5, scopes: ['machine'], level: 'advanced',
    why: 'A copy that stopped answering, with no playtest or call in it, is closed so it stops holding a slot (0 never).',
    learnedFrom: { ref: '63ff388' },
    appliesTo: tools, v2: 'lib/test-copies.js:47,430-439',
  }),
  defineRule({
    id: 'testCopies.sweepMs', title: 'Check copies every', group,
    type: t.duration('ms', { min: 5000 }), default: 60000, level: 'advanced',
    why: 'How often idle, lost and unresponsive copies are looked for.',
    learnedFrom: { ref: 'e95f30d' },
    appliesTo: tools, v2: 'server.js:2928',
  }),
  defineRule({
    id: 'testCopies.straySweepEvery', title: 'Look for lost copies every Nth check', group,
    type: t.number({ min: 1 }), default: 2, level: 'advanced',
    why: 'Listing every Studio process on each machine is heavier, so it runs on every second check.',
    learnedFrom: { ref: '63ff388' },
    appliesTo: tools, v2: 'server.js:2912',
  }),
  defineRule({
    id: 'testCopies.firstSweepMs', title: 'First check after start', group,
    type: t.duration('ms', { min: 0 }), default: 30000, level: 'advanced',
    why: 'Copies left by a gateway that restarted are found soon after start.',
    appliesTo: tools, v2: 'server.js:2930',
  }),
  defineRule({
    id: 'testCopies.neverCloseActive', title: 'Never close a copy in use', group,
    type: t.switch(), default: true, safetyRail: true, level: 'essential',
    why: 'A copy with a playtest held or a call running is never closed, whatever its timers say.',
    learnedFrom: { ref: '63ff388' },
    appliesTo: tools, v2: 'server.js:2920 (isActive); lib/test-copies.js:434,445',
  }),
  defineRule({
    id: 'testCopies.sweepOnlyListedMachines', title: 'Only judge machines that answered', group,
    type: t.switch(), default: true, safetyRail: true, level: 'advanced',
    why: "A machine whose Studio list failed would make every copy there look lost, so it is skipped.",
    learnedFrom: { ref: '63ff388' },
    appliesTo: tools, v2: 'server.js:2913-2918 (listedMachines); lib/test-copies.js:454-455',
  }),
  defineRule({
    id: 'testCopies.spareStartingWindows', title: 'Leave windows still opening alone', group,
    type: t.switch(), default: true, safetyRail: true, level: 'advanced',
    why: 'A copy the launcher is still watching is never taken as lost.',
    learnedFrom: { ref: '63ff388' },
    appliesTo: tools, v2: 'lib/test-copies.js:463',
  }),
  defineRule({
    id: 'testCopies.closeMatchesPidAndFile', title: 'Close only the exact copy process', group,
    type: t.switch(), default: true, safetyRail: true, level: 'advanced',
    why: 'The recorded process must still hold the same file, so a reused process id is never killed.',
    appliesTo: [...tools, 'close_studio'], v2: 'lib/test-copies.js:382',
  }),
  defineRule({
    id: 'testCopies.deleteOnClose', title: 'Delete the copy file when it closes', group,
    type: t.switch(), default: true, level: 'advanced',
    why: "A closed copy's file and its .lock are removed so nothing is left behind.",
    learnedFrom: { ref: 'e95f30d' },
    appliesTo: [...tools, 'close_studio'], v2: 'lib/place-hosts.js:400-402,467; lib/test-copies.js:387',
  }),
  defineRule({
    id: 'testCopies.closeAbandoned', title: 'Close copies whose launch never connected', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'A copy window that never connected is killed and its file deleted so it does not sit on a login or error dialog.',
    learnedFrom: { ref: '63ff388' },
    appliesTo: ['open_test_copy', 'open_place'], v2: 'lib/place-launcher.js:220-236,255-256',
  }),
];
