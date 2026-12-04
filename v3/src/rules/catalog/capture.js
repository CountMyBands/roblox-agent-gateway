// @ts-check
// Seeing what Studio shows: video_capture recordings, machine_screenshot,
// images saved on the hub (save_image), set_emulated_device, and the Mac
// companion app's focus guard and permissions. Plus the rail that agents never
// drive a machine's real mouse or keyboard. Defaults are v2's code defaults
// (lib/video-capture.js, lib/machine-control.js, lib/saved-images.js,
// lib/device-simulator.js, electron/mac-access.cjs, lib/recorder/mac-control.swift).
import { defineRule, t } from '../define.js';

const group = 'capture';

export default [
  // ---------------------------------------------------------------- no OS input
  defineRule({
    id: 'osInput.blocked', title: "Agents never use a machine's real mouse or keyboard", group,
    type: t.switch(), default: true, safetyRail: true, level: 'essential', enforcement: 'enforced',
    why: 'People work on these machines; agents click and type inside Studio with its own tools instead.',
    learnedFrom: { ref: '9b94652 (machine_input removed)' },
    agentText: "Drive a playtest only from inside Studio: user_mouse_input, user_keyboard_input, set_emulated_device and execute_luau. Never move a machine's real mouse or keyboard, click Studio's own UI, or bring a window to the front.",
    appliesTo: ['machine_screenshot', 'user_mouse_input', 'user_keyboard_input', 'set_emulated_device'],
    v2: 'lib/machine-control.js:8-11; lib/recorder/mac-control.swift:19-20; server.js instructions (S-161)',
  }),

  // ---------------------------------------------------------------- recordings
  defineRule({
    id: 'recordings.allowed', title: 'Agents may record video here', group,
    type: t.switch(), default: true, scopes: ['machine'], level: 'essential',
    why: 'Recording on a machine someone is using can capture their work; turn it off per machine.',
    learnedFrom: { ref: 'memory: never record on the hub PC' },
    appliesTo: ['video_capture'], v2: 'none (agent advice only; lib/video-capture.js has no check)',
  }),
  defineRule({
    id: 'recordings.copyToHub', title: 'Copy recordings to the hub', group,
    type: t.switch(), default: true, level: 'advanced',
    why: "When a recording stops, its files are copied from the Studio's machine to the hub and the answer gives hub paths.",
    learnedFrom: { ref: '4d204a8' },
    appliesTo: ['video_capture'], v2: 'lib/video-capture.js:70-100',
  }),
  defineRule({
    id: 'recordings.keepDays', title: 'Keep copied recordings for', group,
    type: t.duration('days', { min: 0 }), default: 7, level: 'advanced',
    why: 'Videos are large; old ones are deleted from the hub (0 keeps them forever).',
    appliesTo: ['video_capture'], v2: 'lib/video-capture.js:24 (recording.keepDays); server.js:827',
  }),
  defineRule({
    id: 'recordings.sweepMs', title: 'Delete old recordings every', group,
    type: t.duration('ms', { min: 60000 }), default: 3600000, level: 'advanced',
    why: 'How often old recordings are looked for.',
    appliesTo: ['video_capture'], v2: 'lib/video-capture.js:29',
  }),
  defineRule({
    id: 'recordings.captureFolder.windows', title: "Studio's capture folder on Windows", group,
    type: t.text(), default: '%LOCALAPPDATA%\\Roblox\\tmp-capture-storage', scopes: ['machine'], level: 'platform',
    why: 'Where Studio writes screenshots and video captures on Windows.',
    appliesTo: ['video_capture'], v2: 'lib/place-hosts.js:43',
  }),
  defineRule({
    id: 'recordings.captureFolder.mac', title: "Studio's capture folder on Macs", group,
    type: t.text(), default: '~/Library/Roblox/tmp-capture-storage', scopes: ['machine'], level: 'platform',
    why: 'Where Studio writes screenshots and video captures on a Mac.',
    appliesTo: ['video_capture'], v2: 'lib/place-hosts.js:44',
  }),
  defineRule({
    id: 'recordings.onlyFromCaptureFolder', title: "Only read files from Studio's capture folder", group,
    type: t.switch(), default: true, safetyRail: true, level: 'advanced',
    why: 'Only plain file names below tmp-capture-storage are copied, so a crafted path cannot read other files.',
    appliesTo: ['video_capture'], v2: 'lib/place-hosts.js:47,309-315; lib/video-capture.js:27-28',
  }),

  // ---------------------------------------------------------------- screenshots
  defineRule({
    id: 'screenshots.viaAppOnly', title: 'Screenshots only through the companion app', group,
    type: t.switch(), default: true, safetyRail: true, level: 'advanced',
    why: 'macOS grants screen recording to one app; capturing over SSH would need sshd to hold that permission.',
    learnedFrom: { ref: '242c870' },
    agentText: 'macOS has not allowed screen recording for the app on \'{machine}\'. The user (not an agent) must switch it on in System Settings > Privacy & Security > Screen & System Audio Recording. Tell the user; never fall back to ssh, screencapture or another machine.',
    appliesTo: ['machine_screenshot'], v2: 'lib/machine-control.js:1-6,21,46-51',
  }),
  defineRule({
    id: 'screenshots.timeoutMs', title: 'Screenshot time limit', group,
    type: t.duration('ms', { min: 1000 }), default: 45000, scopes: ['machine'], level: 'advanced',
    why: 'A screenshot travels through the companion app; a stuck one must end.',
    appliesTo: ['machine_screenshot'], v2: 'lib/machine-control.js:56',
  }),
  defineRule({
    id: 'screenshots.pngMaxMB', title: 'Switch to JPEG above', group,
    type: t.number({ unit: 'MB', min: 1 }), default: 4, level: 'advanced',
    why: 'Larger screenshots go back as JPEG so they fit one device message.',
    appliesTo: ['machine_screenshot'], v2: 'electron/mac-access.cjs:28,189-193',
  }),
  defineRule({
    id: 'screenshots.jpegQuality', title: 'JPEG quality', group,
    type: t.number({ min: 1, max: 100 }), default: 80, level: 'advanced',
    why: 'Readable text at a fraction of the size.',
    appliesTo: ['machine_screenshot'], v2: 'electron/mac-access.cjs:191',
  }),
  defineRule({
    id: 'screenshots.jpegMaxSidePx', title: 'Largest JPEG side', group,
    type: t.number({ unit: 'px', min: 256 }), default: 2560, level: 'advanced',
    why: 'Very large screens are scaled down when sent as JPEG.',
    appliesTo: ['machine_screenshot'], v2: 'electron/mac-access.cjs:191',
  }),
  defineRule({
    id: 'screenshots.minWindowSize', title: 'Smallest window that counts', group,
    type: t.text(), default: '200x150', level: 'advanced',
    why: "Tiny helper windows are skipped when picking a Studio's window to capture; then on-screen, titled and largest win.",
    appliesTo: ['machine_screenshot'], v2: 'lib/recorder/mac-control.swift:60-64',
  }),

  // ---------------------------------------------------------------- saved images
  defineRule({
    id: 'images.saveAll', title: 'Save every image a tool returns', group,
    type: t.switch(), default: true, level: 'essential',
    why: 'Agents copy saved images with save_image instead of decoding base64 in a shell, which antivirus blocks.',
    learnedFrom: { ref: '81d3625' },
    appliesTo: ['save_image', 'machine_screenshot', 'screen_capture'], v2: 'server.js:3031; lib/saved-images.js:40-74',
  }),
  defineRule({
    id: 'images.keepDays', title: 'Keep saved images for', group,
    type: t.duration('days', { min: 1 }), default: 7, level: 'advanced',
    why: 'Saved images and screenshots are deleted from the hub after this.',
    agentText: 'Images older than {keepDays} days are removed.',
    appliesTo: ['save_image', 'machine_screenshot'], v2: 'lib/saved-images.js:14,24-33,110',
  }),
  defineRule({
    id: 'images.recentLimit', title: 'Recent images save_image can find by tool', group,
    type: t.number({ min: 0 }), default: 200, level: 'advanced',
    why: "save_image's from_tool looks back this many images.",
    appliesTo: ['save_image'], v2: 'lib/saved-images.js:15',
  }),
  defineRule({
    id: 'images.saveImage.sourceMustBeSaved', title: 'save_image copies only saved images', group,
    type: t.switch(), default: true, safetyRail: true, level: 'advanced',
    why: "The source must be inside the hub's saved-images folder, so save_image can't copy arbitrary files.",
    appliesTo: ['save_image'], v2: 'lib/saved-images.js:100-101',
  }),
  defineRule({
    id: 'images.saveImage.allowedFolders', title: 'Where save_image may write', group,
    type: { ...t.list(), nullable: true }, default: null, safetyRail: true, level: 'advanced',
    why: 'Empty means any absolute path on the hub; a list limits where agents may write images.',
    appliesTo: ['save_image'], v2: 'lib/saved-images.js:113-121',
  }),
  defineRule({
    id: 'images.saveImage.extensions', title: 'Image types save_image writes', group,
    type: t.list(), default: ['.png', '.jpg', '.jpeg'], level: 'platform',
    why: 'Only image files, and the extension must match the image format.',
    appliesTo: ['save_image'], v2: 'lib/saved-images.js:16,116-119',
  }),
  defineRule({
    id: 'images.saveImage.overwriteNeedsFlag', title: 'Overwriting needs overwrite: true', group,
    type: t.switch(), default: true, safetyRail: true, level: 'advanced',
    why: 'An existing file is replaced only when the agent says so.',
    appliesTo: ['save_image'], v2: 'lib/saved-images.js:121',
  }),

  // ---------------------------------------------------------------- set_emulated_device
  defineRule({
    id: 'emulatedDevice.stopWords', title: 'Words that turn emulation off', group,
    type: t.list(), default: ['off', 'none', 'stop', 'pc'], level: 'advanced',
    why: 'Any of these as the device returns Studio to plain PC view.',
    appliesTo: ['set_emulated_device'], v2: 'lib/device-simulator.js:11,37',
  }),
  defineRule({
    id: 'emulatedDevice.landscape', title: '"landscape" means', group,
    type: t.choice(['LandscapeLeft', 'LandscapeRight']), default: 'LandscapeLeft', level: 'platform',
    why: 'Studio needs a specific landscape side.',
    appliesTo: ['set_emulated_device'], v2: 'lib/device-simulator.js:65',
  }),
  defineRule({
    id: 'emulatedDevice.datamodelFallback', title: 'Try Edit, then the Play client', group,
    type: t.switch(), default: true, level: 'platform',
    why: 'Emulation works in Edit and during Play; the Client datamodel is tried when Edit is not available.',
    appliesTo: ['set_emulated_device'], v2: 'lib/device-simulator.js:99-102',
  }),
  defineRule({
    id: 'emulatedDevice.ownCopyOnly', title: "Change devices only in the agent's own copy", group,
    type: t.switch(), default: true, level: 'advanced', enforcement: 'advised',
    why: "Switching the device changes the view of whoever is using that Studio.",
    agentText: "Use it in your own test copy, not the user's Studio.",
    appliesTo: ['set_emulated_device'], v2: 'lib/device-simulator.js:114',
  }),

  // ---------------------------------------------------------------- Mac focus guard
  defineRule({
    id: 'focusGuard.enabled', title: 'Give the front window back on Macs', group,
    type: t.switch(), default: true, scopes: ['machine'], setupSpecific: true, level: 'essential',
    why: "When a test copy's Studio takes the front by itself, the Mac app hands it back to what the person was using.",
    learnedFrom: { ref: '9b94652' },
    appliesTo: ['open_test_copy', 'start_stop_play'], v2: 'electron/mac-access.cjs:203-249',
  }),
  defineRule({
    id: 'focusGuard.testCopyMatch', title: 'Windows the focus guard watches', group,
    type: t.text(), default: '/.rag/places/', scopes: ['machine'], level: 'platform',
    why: "Only Studios opened on a file in the Mac's copy folder are agents' copies; the user's own Studios are left alone.",
    appliesTo: ['open_test_copy'], v2: 'lib/recorder/mac-control.swift:74,103-112',
  }),
  defineRule({
    id: 'focusGuard.userPickMs', title: 'A click or key this recent means the user chose it', group,
    type: t.duration('ms', { min: 0 }), default: 1500, scopes: ['machine'], level: 'advanced',
    why: 'A Studio the person just clicked (or Cmd-Tabbed to) keeps the front.',
    appliesTo: ['open_test_copy'], v2: 'lib/recorder/mac-control.swift:128-138',
  }),
  defineRule({
    id: 'focusGuard.modifierMs', title: 'Modifier key counts as a choice within', group,
    type: t.duration('ms', { min: 0 }), default: 400, scopes: ['machine'], level: 'advanced',
    why: 'A modifier pressed this recently, followed by a key, is the person switching apps.',
    appliesTo: ['open_test_copy'], v2: 'lib/recorder/mac-control.swift:132-133',
  }),
  defineRule({
    id: 'focusGuard.secondHandBackMs', title: 'Hand the front back again after', group,
    type: t.duration('ms', { min: 0 }), default: 500, level: 'advanced',
    why: 'Studio grabs the front a second time as it finishes opening.',
    appliesTo: ['open_test_copy'], v2: 'lib/recorder/mac-control.swift:165-167',
  }),
  defineRule({
    id: 'focusGuard.restartMinMs', title: 'Restart a stopped focus guard after', group,
    type: t.duration('ms', { min: 100 }), default: 2000, level: 'advanced',
    why: 'If the helper exits it is restarted, with doubling gaps.',
    appliesTo: ['open_test_copy'], v2: 'electron/mac-access.cjs:237-238',
  }),
  defineRule({
    id: 'focusGuard.restartMaxMs', title: 'Longest gap between focus guard restarts', group,
    type: t.duration('ms', { min: 1000 }), default: 300000, level: 'advanced',
    why: 'A helper that keeps failing is retried at most every 5 minutes; a minute of running resets the gap.',
    appliesTo: ['open_test_copy'], v2: 'electron/mac-access.cjs:237-238',
  }),

  // ---------------------------------------------------------------- Mac permissions helper
  defineRule({
    id: 'macPermissions.promptAtStart', title: 'Show the permissions window at start until granted', group,
    type: t.switch(), default: true, scopes: ['machine'], level: 'advanced',
    why: 'Screenshots need Screen Recording and the focus guard needs Accessibility; the window comes forward until both are on.',
    learnedFrom: { ref: '242c870' },
    appliesTo: ['machine_screenshot'], v2: 'electron/mac-access.cjs:124,143-151',
  }),
  defineRule({
    id: 'macPermissions.refreshMs', title: 'Permissions window re-checks every', group,
    type: t.duration('ms', { min: 500 }), default: 2000, level: 'advanced',
    why: 'The window notices a permission the moment it is switched on.',
    appliesTo: ['machine_screenshot'], v2: 'electron/permissions.html:96',
  }),
  defineRule({
    id: 'macPermissions.checkTimeoutMs', title: 'Permission check time limit', group,
    type: t.duration('ms', { min: 1000 }), default: 10000, level: 'advanced',
    why: 'Reading the current permissions is quick; a stuck helper must not hold the app.',
    appliesTo: ['machine_screenshot'], v2: 'electron/mac-access.cjs:63',
  }),
  defineRule({
    id: 'macPermissions.requestTimeoutMs', title: 'Permission request time limit', group,
    type: t.duration('ms', { min: 1000 }), default: 60000, level: 'advanced',
    why: 'Asking macOS for a permission waits for the person to answer the system prompt.',
    appliesTo: ['machine_screenshot'], v2: 'electron/mac-access.cjs:91-94',
  }),
  defineRule({
    id: 'macPermissions.helperTimeoutMs', title: 'Mac helper time limit', group,
    type: t.duration('ms', { min: 1000 }), default: 30000, level: 'advanced',
    why: "Bounds every other call to the app's Mac helper, such as a screenshot.",
    appliesTo: ['machine_screenshot'], v2: 'electron/mac-access.cjs:30-32',
  }),
  defineRule({
    id: 'macPermissions.screenRecordingPane', title: 'Screen Recording settings link', group,
    type: t.text(), default: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture', level: 'platform',
    why: 'Opens System Settings straight at the Screen Recording list.',
    appliesTo: ['machine_screenshot'], v2: 'electron/mac-access.cjs:24',
  }),
  defineRule({
    id: 'macPermissions.accessibilityPane', title: 'Accessibility settings link', group,
    type: t.text(), default: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility', level: 'platform',
    why: 'Opens System Settings straight at the Accessibility list.',
    appliesTo: ['open_test_copy'], v2: 'electron/mac-access.cjs:25',
  }),
];
