// @ts-check
// The asset upload service: the kill switch and what may be uploaded without
// a person approving it. The rest of the approval gate (request lifetimes,
// what screening verdicts decline, notifications, attribution, Roblox's
// limits, what agents are told) is fixed in src/constants/uploads.js.
// v2: lib/assets/*, plus upload_animations in server.js.
import { defineRule, t } from '../define.js';

const group = 'uploads';
const UPLOAD_TOOLS = ['upload_images', 'upload_audios', 'upload_videos', 'upload_models', 'upload_meshes', 'upload_game_passes', 'upload_products', 'update_game_passes', 'update_products', 'upload_badges', 'update_badges'];
const IMAGE_TOOLS = ['upload_images', 'upload_game_passes', 'upload_products', 'update_game_passes', 'update_products', 'upload_badges'];

export default [
  // ------------------------------------------------------------ the gate
  defineRule({
    id: 'uploads.locked', title: 'Lock all uploads', group,
    type: t.switch(), default: false, safetyRail: true,
    why: 'A kill switch: approvals are still recorded, but nothing is sent to Roblox.',
    agentText: 'UPLOADS ARE LOCKED in the Assets settings, so nothing was sent to Roblox. Unlock it there when you are ready to upload for real.',
    appliesTo: [...UPLOAD_TOOLS, 'Approvals'],
    v2: 'lib/assets/service.js:41,148-151 (assets.uploadsLocked)',
  }),

  // ------------------------------------------------- automatic approvals
  defineRule({
    id: 'uploads.autoDecide.approveClear', title: 'Upload images the screening calls clear', group,
    type: t.switch(), default: true, safetyRail: true,
    why: 'Harmless art does not stall agents waiting for a human; only a clear verdict on every file qualifies.',
    appliesTo: IMAGE_TOOLS,
    v2: 'lib/assets/service.js:33,1308-1312 (assets.autoDecide.approveClear)',
  }),
  defineRule({
    id: 'uploads.autoDecide.approveWithoutImages', title: 'Upload requests with no image without asking', group,
    type: t.switch(), default: true, safetyRail: true,
    why: 'Only images are screened, so audio, video, models, meshes, iconless passes and products and badge renames have nothing to wait for. It also covers requests with nothing to see or play at all.',
    appliesTo: ['upload_audios', 'upload_videos', 'upload_models', 'upload_meshes', 'upload_game_passes', 'upload_products', 'update_game_passes', 'update_products', 'update_badges'],
    v2: 'lib/assets/service.js:33,163-168 (assets.autoDecide.approveWithoutImages); merged in: lib/assets/service.js:33,166 (assets.autoDecide.approveUnreviewable, the narrower older rule that only mattered with this one off)',
  }),
  defineRule({
    id: 'uploads.animations.requireApproval', title: 'Animation uploads wait for approval', group,
    type: t.switch(), default: false, safetyRail: true,
    why: 'Today upload_animations runs CreateAssetAsync inside Studio as its signed-in user with no approval card; turn on to put them through the queue.',
    appliesTo: ['upload_animations'],
    learnedFrom: { ref: '3c6e053' },
    v2: 'server.js:978-1010,2676',
  }),
];
