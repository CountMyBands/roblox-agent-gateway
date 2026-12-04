// @ts-check
// The asset upload service: the approval gate, what may be decided without a
// human, request lifetimes, Roblox's limits, the Roblox API client and what
// agents are told about uploads. v2: lib/assets/*, plus upload_animations and
// the place-identity check in server.js.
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
  defineRule({
    id: 'uploads.approval.ttlHours', title: 'Undecided requests expire after', group,
    type: t.duration('h', { min: 1, max: 168 }), default: 24, safetyRail: true,
    why: 'A request nobody decided must not upload days later, when it may no longer be wanted.',
    agentText: 'Request {id} expired undecided after {ttlHours}h.',
    v2: 'lib/assets/service.js:38,1547,1267; lib/assets/requests.js:241-253 (assets.requestTtlHours)',
  }),

  // ------------------------------------------------------ notifications
  defineRule({
    id: 'uploads.notify.sound', title: 'Approval notification plays a sound', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'A waiting upload holds up an agent, so the notification asks for attention.',
    v2: 'lib/assets/service.js:40; electron/main.cjs:331 (assets.notify.sound)',
  }),
  defineRule({
    id: 'uploads.notify.bringToFront', title: 'Open the window for a new approval', group,
    type: t.switch(), default: false, level: 'advanced',
    why: 'Interrupting is opt-in; by default the taskbar button flashes instead.',
    v2: 'lib/assets/service.js:40; electron/main.cjs:338 (assets.notify.bringToFront)',
  }),

  // ------------------------------------------------- automatic decisions
  defineRule({
    id: 'uploads.autoDecide.approveClear', title: 'Upload images the screening calls clear', group,
    type: t.switch(), default: true, safetyRail: true,
    why: 'Harmless art does not stall agents waiting for a human; only a clear verdict on every file qualifies.',
    appliesTo: IMAGE_TOOLS,
    v2: 'lib/assets/service.js:33,1308-1312 (assets.autoDecide.approveClear)',
  }),
  defineRule({
    id: 'uploads.autoDecide.declineViolations', title: 'Decline images the screening calls a violation', group,
    type: t.switch(), default: true, safetyRail: true,
    why: 'Protects the account: art that would breach the Community Standards never reaches Roblox.',
    appliesTo: IMAGE_TOOLS,
    v2: 'lib/assets/service.js:33,1314-1339 (assets.autoDecide.denyViolations)',
  }),
  defineRule({
    id: 'uploads.autoDecide.approveWithoutImages', title: 'Upload requests with no image without asking', group,
    type: t.switch(), default: true, safetyRail: true,
    why: 'Only images are screened, so audio, video, models, meshes, iconless passes and products and badge renames have nothing to wait for. It also covers requests with nothing to see or play at all.',
    appliesTo: ['upload_audios', 'upload_videos', 'upload_models', 'upload_meshes', 'upload_game_passes', 'upload_products', 'update_game_passes', 'update_products', 'update_badges'],
    v2: 'lib/assets/service.js:33,163-168 (assets.autoDecide.approveWithoutImages); merged in: lib/assets/service.js:33,166 (assets.autoDecide.approveUnreviewable, the narrower older rule that only mattered with this one off)',
  }),
  defineRule({
    id: 'uploads.autoDecide.splitViolations', title: 'Leave out only the flagged images', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'One bad image should not block the other 49; the whole request is declined only when nothing would be left.',
    v2: 'lib/assets/service.js:1315-1338',
  }),
  defineRule({
    id: 'uploads.autoDecide.caution', title: 'What happens on a caution verdict', group,
    type: t.choice(['human', 'approve', 'decline']), default: 'human', safetyRail: true, level: 'advanced',
    why: 'Caution exists for judgement calls, so it always goes to a person.',
    v2: 'lib/assets/service.js:1293-1294 (hard-coded)',
  }),

  // ---------------------------------------------- batches and requests
  defineRule({
    id: 'uploads.ledger.duplicateContent', title: 'A file that was uploaded before', group,
    type: t.choice(['warn', 'block', 'off']), default: 'warn', level: 'advanced',
    why: 'The card warns "already uploaded as …" so an accidental second copy is noticed; it does not block.',
    v2: 'lib/assets/service.js:278-282; lib/assets/requests.js:279-300',
  }),

  // --------------------------------------------------------------- images
  defineRule({
    id: 'uploads.images.bleedAlpha', title: 'Fix dark edges on transparent PNGs', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'Bleeding colour into transparent pixels stops dark fringes when Roblox scales UI art; the preview shows exactly what uploads.',
    appliesTo: IMAGE_TOOLS,
    v2: 'lib/assets/service.js:43,309-349 (assets.bleedImages)',
  }),

  // ---------------------------------------------------------- animations
  defineRule({
    id: 'uploads.animations.requireApproval', title: 'Animation uploads wait for approval', group,
    type: t.switch(), default: false, safetyRail: true,
    why: 'Today upload_animations runs CreateAssetAsync inside Studio as its signed-in user with no approval card; turn on to put them through the queue.',
    appliesTo: ['upload_animations'],
    learnedFrom: { ref: '3c6e053' },
    v2: 'server.js:978-1010,2676',
  }),

  // ---------------------------------------------------------- attribution
  defineRule({
    id: 'uploads.attribution.enabled', title: 'Stamp the model name on every description', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'Discloses that an automation made the asset; agents cannot forge, double or remove it.',
    appliesTo: UPLOAD_TOOLS,
    v2: 'lib/assets/attribution.js:24-28',
  }),

  // -------------------------------------------------- what agents are told
  defineRule({
    id: 'uploads.onDecline.agentAction', title: 'What agents do with declined items', group,
    type: t.choice(['selfFix', 'askUser', 'stop']), default: 'selfFix', enforcement: 'advised',
    why: 'Agents fix each declined or flagged item for its stated reason and upload it again themselves, never unchanged.',
    agentText: 'Fix it yourself: edit each declined item to address its reason, then upload again in a new request without asking the user first. Never resend an item unchanged.',
    appliesTo: [...UPLOAD_TOOLS, 'asset_request_status'],
    v2: 'lib/assets/service.js:955-956,1226,1252',
  }),
];
