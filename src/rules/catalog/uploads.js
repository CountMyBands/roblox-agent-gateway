// @ts-check
// The asset upload service: the kill switch, per asset type what may be
// uploaded without a person approving it, how long an undecided request lasts,
// and what a new upload is on Roblox (on sale, active, its description line,
// the Use grant for another account's upload), and which places agents may
// publish a build to (publish_place). The rest of the approval gate
// (what screening verdicts decline, notifications, Roblox's limits, what
// agents are told) is fixed in src/constants/uploads.js.
// v2: lib/assets/*, plus upload_animations in server.js.
import { defineRule, t } from '../define.js';

const group = 'uploads';
const UPLOAD_TOOLS = ['upload_images', 'upload_audios', 'upload_models', 'upload_meshes', 'upload_game_passes', 'upload_products', 'update_game_passes', 'update_products', 'upload_badges', 'update_badges'];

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

  // ------------------------------------------------------------ publish_place
  defineRule({
    id: 'uploads.publish.placesAgentsCanPublish', title: 'Places agents can publish', group,
    type: t.list('placeId'), default: [], scopes: ['global'], safetyRail: true, level: 'essential',
    why: "Places publish_place may publish a build to, by place id, with no approval card: putting a place here is your approval. A publish updates the live game, so only list a place nobody plays for real yet, such as a dev place. Only you change this list, here.",
    learnedFrom: { date: '2026-12-14', ref: 'the user 2026-12-14: "automatically publish builds as they come in ... It should just be published to this place" (a dev place, never the live game)' },
    applies: 'immediately',
    agentText: "Place {place} is not on Places agents can publish in Settings › Uploads & screening, so publish_place does not publish it.",
    appliesTo: ['publish_place'],
    v2: 'new in v3',
  }),

  // ------------------------------------------------- what goes up on its own
  // One switch per asset type (the user, 2026-12-05: Settings › Uploads & screening's
  // two lists, "Goes up on its own" / "Waits for you"). On = that type uploads
  // without a person; off = it waits in Uploads. Screened types (images, icons)
  // go up on their own only when the screening calls every image clear; a
  // flagged image always waits (UPLOADS_AUTO_DECIDE_CAUTION). Until 2026-12-05
  // these were three switches.
  ...UPLOAD_TYPES.map((x) => defineRule({
    id: x.rule, title: x.title, group,
    type: t.switch(), default: true, safetyRail: true,
    why: x.why, appliesTo: x.tools, v2: x.v2,
  })),
  defineRule({
    id: 'uploads.approvalExpiryHours', title: 'Undecided uploads expire after', group,
    type: t.duration('h', { min: 1, max: 720 }), default: 24, safetyRail: true, level: 'advanced',
    why: 'An upload request nobody approves or declines this long expires, and its agent is told so; nothing is sent to Roblox. It keeps a request from uploading days later, when it may no longer be wanted.',
    learnedFrom: { date: '2026-12-08', ref: 'was the constant UPLOADS_APPROVAL_TTL_HOURS; the user 2026-12-08: a setting' },
    agentText: 'Request {id} expired undecided after {ttlHours}h.',
    appliesTo: [...UPLOAD_TOOLS, 'Approvals'], v2: 'lib/assets/service.js (assets.requestTtlHours)',
  }),

  // ------------------------------------------------- what an upload makes on Roblox
  defineRule({
    id: 'uploads.monetization.createOnSale', title: 'New passes and products go on sale', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'A game pass or developer product the gateway creates is put on sale at its price at once. Off: it is created off sale, and someone puts it on sale on Creator Hub.',
    learnedFrom: { date: '2026-12-08', ref: 'was the constant UPLOADS_MONETIZATION_CREATE_ON_SALE; the user 2026-12-08: a setting' },
    appliesTo: ['upload_game_passes', 'upload_products'], v2: 'lib/assets/roblox-client.js (isForSale: true)',
  }),
  defineRule({
    id: 'uploads.badges.createActive', title: 'New badges are active', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'A badge the gateway creates can be awarded at once. Off: it is created inactive, and someone turns it on on Creator Hub.',
    learnedFrom: { date: '2026-12-08', ref: 'was the constant UPLOADS_BADGES_CREATE_ACTIVE; the user 2026-12-08: a setting' },
    appliesTo: ['upload_badges'], v2: 'lib/assets/roblox-client.js (isActive: true)',
  }),
  defineRule({
    id: 'uploads.attribution', title: 'Line added to descriptions', group,
    type: t.text(), default: 'Uploaded in an automation by {model}', safetyRail: true, level: 'advanced',
    why: "The gateway adds this line to every description it sends to Roblox, with {model} replaced by the agent's model name, so anyone can see an automation made the asset. Agents can't forge, double or remove it. Empty adds no line.",
    learnedFrom: { date: '2026-12-08', ref: 'was the constants UPLOADS_ATTRIBUTION_ENABLED and UPLOADS_ATTRIBUTION_TEMPLATE; the user 2026-12-08: a setting agents cannot change' },
    appliesTo: UPLOAD_TOOLS, v2: 'lib/assets/attribution.js:9,24-28 (uploads.attribution.enabled, uploads.attribution.template)',
  }),
  defineRule({
    id: 'uploads.altKey.grantUse', title: "Let your game use another account's uploads", group,
    type: t.switch(), default: true, safetyRail: true, level: 'advanced',
    why: "When an upload is made with another account's key, that account owns the audio, animation or model, and your game can't use it until it is granted Use. On: approving the upload grants it, when the key may. A grant can't be undone. Off: the card says the key's owner must grant it on Creator Hub.",
    learnedFrom: { date: '2026-12-08', ref: 'alt-account keys 2026-12-05; was always on (UPLOADS_ALT_KEY_GRANT_TYPES); the user 2026-12-08: a setting agents cannot change' },
    appliesTo: ['upload_audios', 'upload_animations', 'upload_models', 'Approvals'], v2: 'new in v3',
  }),
];
