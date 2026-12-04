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
    type: t.switch(), default: true, scopes: ['machine'], safetyRail: true, level: 'essential', enforcement: 'enforced',
    why: 'People work on these machines; agents click and type inside Studio with its own tools instead.',
    learnedFrom: { ref: '9b94652 (machine_input removed)' },
    agentText: "Drive a playtest only from inside Studio: user_mouse_input, user_keyboard_input, set_emulated_device and execute_luau. Never move a machine's real mouse or keyboard, click Studio's own UI, or bring a window to the front.",
    appliesTo: ['instructions', 'machine_screenshot', 'user_mouse_input', 'user_keyboard_input', 'set_emulated_device'],
    v2: 'lib/machine-control.js:8-11 (machine_input removed); lib/recorder/mac-control.swift:19-20; server.js:2711 instructions (S-161)',
  }),

  // ---------------------------------------------------------------- recordings
  defineRule({
    id: 'recordings.allowed', title: 'Agents may record video here', group,
    type: t.switch(), default: true, scopes: ['machine'], level: 'essential',
    why: 'Recording on a machine someone is using can capture their work; turn it off per machine.',
    learnedFrom: { ref: 'memory: never record on the hub PC' },
    appliesTo: ['video_capture'], v2: 'none (agent advice only; lib/video-capture.js has no check)',
  }),

  // ---------------------------------------------------------------- screenshots
  defineRule({
    id: 'screenshots.jpegQuality', title: 'JPEG quality', group,
    type: t.number({ min: 1, max: 100 }), default: 80, level: 'advanced',
    why: 'Readable text at a fraction of the size.',
    appliesTo: ['machine_screenshot'], v2: 'electron/mac-access.cjs:191',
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
    id: 'images.saveImage.allowedFolders', title: 'Where save_image may write', group,
    type: { ...t.list(), nullable: true }, default: null, safetyRail: true, level: 'advanced',
    why: 'Empty means any absolute path on the hub; a list limits where agents may write images.',
    appliesTo: ['save_image'], v2: 'lib/saved-images.js:113-121',
  }),

  // ---------------------------------------------------------------- Mac focus guard
  defineRule({
    id: 'focusGuard.enabled', title: 'Give the front window back on Macs', group,
    type: t.switch(), default: true, scopes: ['machine'], setupSpecific: true, safetyRail: true, applies: 'app-restart', level: 'essential',
    why: "When a test copy's Studio takes the front by itself, the Mac app hands it back to what the person was using.",
    learnedFrom: { ref: '9b94652' },
    appliesTo: ['open_test_copy', 'start_stop_play'], v2: 'electron/mac-access.cjs:203-249 (rag-mac-control keep-back for the app\'s lifetime); lib/recorder/mac-control.swift:103-112',
  }),

  // ---------------------------------------------------------------- Mac permissions helper
  defineRule({
    id: 'macPermissions.promptAtStart', title: 'Show the permissions window at start until granted', group,
    type: t.switch(), default: true, scopes: ['machine'], level: 'advanced',
    why: 'Screenshots need Screen Recording and the focus guard needs Accessibility; the window comes forward until both are on.',
    learnedFrom: { ref: '242c870' },
    appliesTo: ['machine_screenshot'], v2: 'electron/mac-access.cjs:124,143-151',
  }),
];
