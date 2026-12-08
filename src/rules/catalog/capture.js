// @ts-check
// Seeing what Studio shows, and the Mac focus guard. Recording video on a
// machine is the video_capture tool switch there (tools.disabled, per
// machine). Its own rule, recordings.allowed, was retired 2026-12-04 (the
// user: "remove settings that are already other settings"); store.js migrates
// a stored "off" onto the switch. Where save_image may copy saved images to is
// a setting below. That agents never use a machine's real mouse or keyboard,
// screenshots, the rest of saved images and the permissions window are fixed
// in src/constants/capture.js.
import { defineRule, t } from '../define.js';

const group = 'capture';

export default [
  // Read by src/features/images/saved.js (saveImage). Was the constant IMAGES_SAVE_IMAGE_ALLOWED_FOLDERS (null: anywhere
  // on the hub) until the user made it a setting with the gateway's own image folder as the default (the user, 2026-12-08).
  defineRule({
    id: 'capture.saveImage.allowedFolders', title: 'Folders save_image may write', group,
    type: t.list('folder'), default: [], safetyRail: true, level: 'advanced',
    why: "Agents may copy saved images with save_image only into these folders on the hub (links, '..' and letter case resolved); the gateway's own image folder is always allowed, and with none listed it is the only one.",
    agentText: "'{path}' is outside the folders save_image may write into: {folders}. The user can add a folder in Settings > Agents.",
    appliesTo: ['save_image'], v2: 'lib/saved-images.js:113-121 (v2 wrote to any absolute path; no setting)',
  }),

  // Read by the Mac app (app/macAccess.js focus guard, through app/shell.js) for its own machine.
  defineRule({
    id: 'capture.focusGuard', title: 'Keep test copies in the background', group,
    type: t.switch(), default: true, scopes: ['machine'], safetyRail: true,
    why: "On a Mac, a test copy's Studio can take the front window when Play starts or stops; the app hands it straight back to what the person was using. Off: test copies may come to the front.",
    learnedFrom: { ref: '9b94652' },
    applies: 'immediately', level: 'advanced',
    appliesTo: ['open_test_copy', 'start_stop_play'],
    v2: 'electron/mac-access.cjs:203-249 (focusGuard.enabled)',
  }),
];
