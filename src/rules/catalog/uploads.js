// @ts-check
// The asset upload service: the kill switch and, per asset type, what may be
// uploaded without a person approving it. The rest of the approval gate (request lifetimes,
// what screening verdicts decline, notifications, attribution, Roblox's
// limits, what agents are told) is fixed in src/constants/uploads.js.
// v2: lib/assets/*, plus upload_animations in server.js.
import { defineRule, t } from '../define.js';

const group = 'uploads';
const UPLOAD_TOOLS = ['upload_images', 'upload_audios', 'upload_videos', 'upload_models', 'upload_meshes', 'upload_game_passes', 'upload_products', 'update_game_passes', 'update_products', 'upload_badges', 'update_badges'];

/**
 * The asset types an upload can be, each with its own "goes up on its own"
 * switch (uploads.autoUpload.<key>), in the order Settings shows them.
 * screened: the screening looks at it first. A pass, product or badge
 * request is an icon when it carries an image, else a pass/product edit.
 */
export const UPLOAD_TYPES = Object.freeze([
  { key: 'images', rule: 'uploads.autoUpload.images', title: 'Images upload without asking', screened: true, tools: ['upload_images'],
    why: 'Harmless art does not stall agents waiting for a person; only a clear verdict on every image qualifies.',
    v2: 'lib/assets/service.js:33,1308-1312 (assets.autoDecide.approveClear)' },
  { key: 'icons', rule: 'uploads.autoUpload.icons', title: 'Badge, pass and product icons upload without asking', screened: true, tools: ['upload_badges', 'upload_game_passes', 'upload_products', 'update_game_passes', 'update_products'],
    why: 'A new badge, pass or product with an icon, or a new icon: it goes up on its own when the screening calls the icon clear.',
    v2: 'lib/assets/service.js:33,1308-1312 (assets.autoDecide.approveClear)' },
  { key: 'audio', rule: 'uploads.autoUpload.audio', title: 'Audio uploads without asking', screened: false, tools: ['upload_audios'],
    why: 'Only images are screened, so audio has nothing to wait for unless you want to hear it first.',
    v2: 'lib/assets/service.js:33,163-168 (assets.autoDecide.approveWithoutImages)' },
  { key: 'video', rule: 'uploads.autoUpload.video', title: 'Video uploads without asking', screened: false, tools: ['upload_videos'],
    why: 'Only images are screened, so video has nothing to wait for unless you want to watch it first.',
    v2: 'lib/assets/service.js:33,163-168 (assets.autoDecide.approveWithoutImages)' },
  { key: 'meshes', rule: 'uploads.autoUpload.meshes', title: 'Meshes upload without asking', screened: false, tools: ['upload_meshes'],
    why: 'Only images are screened, so meshes have nothing to wait for unless you want to look first.',
    v2: 'lib/assets/service.js:33,163-168 (assets.autoDecide.approveWithoutImages)' },
  { key: 'models', rule: 'uploads.autoUpload.models', title: 'Models upload without asking', screened: false, tools: ['upload_models'],
    why: 'Only images are screened, so models have nothing to wait for unless you want to look first.',
    v2: 'lib/assets/service.js:33,163-168 (assets.autoDecide.approveWithoutImages)' },
  { key: 'animations', rule: 'uploads.autoUpload.animations', title: 'Animations upload without asking', screened: false, tools: ['upload_animations'],
    why: 'upload_animations runs CreateAssetAsync inside Studio as its signed-in user; off puts each one through the approval queue first.',
    v2: 'server.js:978-1010,2676 (no switch in v2: animations never waited)' },
  { key: 'passEdits', rule: 'uploads.autoUpload.passEdits', title: 'Pass and product edits upload without asking', screened: false, tools: ['upload_game_passes', 'upload_products', 'update_game_passes', 'update_products', 'update_badges'],
    why: 'A badge, pass or product change with no icon (a rename, a new price) has nothing to screen.',
    v2: 'lib/assets/service.js:33,163-168 (assets.autoDecide.approveWithoutImages)' },
]);

/**
 * The type of an upload request, by its tool and whether it carries an image.
 * @param {string} tool @param {boolean} withImage @returns {typeof UPLOAD_TYPES[number]|null}
 */
export function uploadTypeOf(tool, withImage) {
  const icon = UPLOAD_TYPES.find((x) => x.key === 'icons');
  if (icon?.tools.includes(tool)) return withImage ? icon : UPLOAD_TYPES.find((x) => x.key === 'passEdits') ?? null;
  return UPLOAD_TYPES.find((x) => x.tools.includes(tool)) ?? null;
}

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

  // ------------------------------------------------- what goes up on its own
  // One switch per asset type (the user, 2026-12-05: Settings › Uploads & screening's
  // two lists, "Goes up on its own" / "Waits for you"). On = that type uploads
  // without a person; off = it waits in Uploads. Screened types (images, icons)
  // go up on their own only when the screening calls every image clear; a
  // flagged image always waits (UPLOADS_AUTO_DECIDE_CAUTION). Until 2026-12-05
  // these were three switches (store.js schema 5 splits their values).
  ...UPLOAD_TYPES.map((x) => defineRule({
    id: x.rule, title: x.title, group,
    type: t.switch(), default: true, safetyRail: true,
    why: x.why, appliesTo: x.tools, v2: x.v2,
  })),
];
