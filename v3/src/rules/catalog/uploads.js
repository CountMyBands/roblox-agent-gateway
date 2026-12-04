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
    id: 'uploads.lockedByLaunchFlag', title: 'Launch flag that forces the lock', group,
    type: t.text(), default: '--lock-uploads', safetyRail: true, level: 'platform', applies: 'app-restart',
    why: 'A hard stop for tests and demos that the dashboard and the API cannot undo (also STUDIO_GATEWAY_LOCK_UPLOADS=1).',
    agentText: 'UPLOADS ARE LOCKED by the {flag} launch flag, so nothing was sent to Roblox. Restart the gateway without the flag.',
    v2: 'lib/assets/service.js:139-140,149',
  }),
  defineRule({
    id: 'uploads.approval.waitMs', title: 'How long an upload call waits for a decision', group,
    type: t.duration('ms', { min: 10000, max: 600000 }), default: 110000, level: 'advanced',
    why: 'Kept under typical MCP client timeouts (about 120 s); after it the agent gets STILL PENDING and polls.',
    appliesTo: [...UPLOAD_TOOLS, 'asset_request_status'],
    v2: 'lib/assets/service.js:37,1546 (assets.approvalWaitMs)',
  }),
  defineRule({
    id: 'uploads.approval.ttlHours', title: 'Undecided requests expire after', group,
    type: t.duration('h', { min: 1, max: 168 }), default: 24, safetyRail: true,
    why: 'A request nobody decided must not upload days later, when it may no longer be wanted.',
    agentText: 'Request {id} expired undecided after {ttlHours}h.',
    v2: 'lib/assets/service.js:38,1547,1267; lib/assets/requests.js:241-253 (assets.requestTtlHours)',
  }),
  defineRule({
    id: 'uploads.approval.sweepMs', title: 'How often expired requests are checked', group,
    type: t.duration('ms', { min: 1000 }), default: 60000, level: 'advanced',
    why: 'Expiry is noticed within this long of the deadline.',
    v2: 'lib/assets/requests.js:30',
  }),
  defineRule({
    id: 'uploads.approval.answerInline', title: 'Answer at once when no human is needed', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'An agent whose request is auto-approved gets its asset ids from the same call instead of polling.',
    v2: 'lib/assets/service.js:1449-1452',
  }),
  defineRule({
    id: 'uploads.approval.editableFieldsOnly', title: 'Only declared fields can change at approval', group,
    type: t.switch(), default: true, safetyRail: true, level: 'advanced',
    why: 'Approving cannot be used to slip in changes the card never showed.',
    v2: 'lib/assets/requests.js:170-174',
  }),
  defineRule({
    id: 'uploads.blocked.neverApprove', title: 'Blocked requests cannot be approved', group,
    type: t.switch(), default: true, safetyRail: true, level: 'advanced',
    why: 'A request that breaks a limit Roblox enforces would only burn the upload attempt.',
    v2: 'lib/assets/requests.js:163-168',
  }),
  defineRule({
    id: 'uploads.restart.failInFlight', title: 'Uploads cut off by a restart count as failed', group,
    type: t.switch(), default: true, safetyRail: true, level: 'advanced',
    why: 'An upload that may already have reached Roblox is never run a second time.',
    agentText: 'The gateway restarted while this was uploading - check Roblox before retrying.',
    v2: 'lib/assets/requests.js:42-49',
  }),
  defineRule({
    id: 'uploads.snapshots.verifyHash', title: 'Upload exactly the bytes that were reviewed', group,
    type: t.switch(), default: true, safetyRail: true, level: 'advanced',
    why: 'Files are snapshotted and hash-checked, so a file changed after review cannot be uploaded in its place.',
    v2: 'lib/assets/snapshots.js:12-41',
  }),
  defineRule({
    id: 'uploads.snapshots.keepDays', title: 'Keep reviewed file snapshots for', group,
    type: t.duration('days', { min: 1, nullable: true }), default: null, level: 'advanced',
    why: 'Snapshots back the approval history and previews; v2 never deletes them (null = forever).',
    v2: 'lib/assets/snapshots.js (no cleanup)',
  }),
  defineRule({
    id: 'uploads.history.maxItems', title: 'Requests kept in history', group,
    type: t.number({ min: 10 }), default: 200, level: 'advanced',
    why: 'Keeps the request file small; older decided requests drop off.',
    v2: 'lib/assets/service.js:39; lib/assets/requests.js:55 (assets.maxHistory)',
  }),
  defineRule({
    id: 'uploads.history.dashboardRows', title: 'History rows sent to the dashboard', group,
    type: t.number({ min: 10 }), default: 80, level: 'advanced',
    why: 'Bounds the size of each dashboard poll.',
    appliesTo: ['Approvals'],
    v2: 'lib/assets/service.js:1489',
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
    why: 'Only images are screened, so audio, video, models, meshes, iconless passes and products and badge renames have nothing to wait for.',
    appliesTo: ['upload_audios', 'upload_videos', 'upload_models', 'upload_meshes', 'upload_game_passes', 'upload_products', 'update_game_passes', 'update_products', 'update_badges'],
    v2: 'lib/assets/service.js:33,163-168 (assets.autoDecide.approveWithoutImages)',
  }),
  defineRule({
    id: 'uploads.autoDecide.approveUnreviewable', title: 'Upload requests with nothing to see or play', group,
    type: t.switch(), default: true, safetyRail: true, level: 'advanced',
    why: 'The narrower older rule (no image, no audio, no video); it only matters when the rule above is off.',
    v2: 'lib/assets/service.js:33,166 (assets.autoDecide.approveUnreviewable)',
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
  defineRule({
    id: 'uploads.autoDecide.requireFullCoverage', title: 'Auto-approve only when every file was screened', group,
    type: t.switch(), default: true, safetyRail: true, level: 'advanced',
    why: 'The screening can only vouch for what it saw: one unscreened file sends the request to a human.',
    v2: 'lib/assets/service.js:1308; lib/assets/review.js:232-242',
  }),

  // ------------------------------------------------------------- cancel
  defineRule({
    id: 'uploads.cancel.who', title: 'Who may cancel a pending request', group,
    type: t.choice(['anyAgent', 'sameModel']), default: 'anyAgent', level: 'advanced',
    why: 'MCP calls are stateless and record no caller, so any agent may withdraw a pending request (each cancel is logged with its reason).',
    appliesTo: ['cancel_asset_request'],
    v2: 'lib/assets/service.js:1394-1398; lib/assets/requests.js:220-227',
  }),
  defineRule({
    id: 'uploads.cancel.pendingOnly', title: 'Cancel only before approval', group,
    type: t.switch(), default: true, safetyRail: true, level: 'advanced',
    why: 'Once approved or uploading, part of it may already be on Roblox.',
    appliesTo: ['cancel_asset_request'],
    v2: 'lib/assets/requests.js:227,258-270',
  }),
  defineRule({
    id: 'uploads.cancel.requireReason', title: 'A cancel needs a reason', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'The user reads the reason in History.',
    agentText: 'cancel_asset_request needs a reason; the user reads it in History.',
    appliesTo: ['cancel_asset_request'],
    v2: 'lib/assets/service.js:1401-1402',
  }),

  // ---------------------------------------------- batches and requests
  defineRule({
    id: 'uploads.batch.maxItems', title: 'Entries per request', group,
    type: t.number({ min: 1 }), default: 50, level: 'advanced',
    why: 'One approval card has to stay reviewable.',
    appliesTo: UPLOAD_TOOLS,
    v2: 'lib/assets/service.js:46,367',
  }),
  defineRule({
    id: 'uploads.batch.refuseDuplicateFiles', title: 'Refuse the same file twice in a batch', group,
    type: t.switch(), default: true, safetyRail: true, level: 'advanced',
    why: 'Uploads are permanent, so a doubled entry would create two assets.',
    v2: 'lib/assets/service.js:405-407',
  }),
  defineRule({
    id: 'uploads.batch.refuseDuplicateNames', title: 'Refuse two entries with the same name', group,
    type: t.switch(), default: true, level: 'platform',
    why: 'Roblox rejects duplicate pass, product and badge names, so the batch is refused before it reaches the queue.',
    v2: 'lib/assets/service.js:551,645,833',
  }),
  defineRule({
    id: 'uploads.batch.oneBlockerBlocksAll', title: 'One over-limit file blocks the whole request', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'A card is one decision; the agent fixes or drops the file and sends a new request.',
    v2: 'lib/assets/service.js:432-434',
  }),
  defineRule({
    id: 'uploads.naming.fromFile', title: 'Name assets after their file', group,
    type: t.switch(), default: true, level: 'advanced',
    why: "'rusty_shovel.png' becomes 'Rusty Shovel' when the agent gives no name.",
    v2: 'lib/assets/service.js:93-98',
  }),
  defineRule({
    id: 'uploads.ledger.duplicateContent', title: 'A file that was uploaded before', group,
    type: t.choice(['warn', 'block', 'off']), default: 'warn', level: 'advanced',
    why: 'The card warns "already uploaded as …" so an accidental second copy is noticed; it does not block.',
    v2: 'lib/assets/service.js:278-282; lib/assets/requests.js:279-300',
  }),
  defineRule({
    id: 'uploads.ledger.maxEntries', title: 'Uploaded-file fingerprints kept', group,
    type: t.number({ min: 100, nullable: true }), default: null, level: 'advanced',
    why: 'The duplicate warning needs the history of uploaded files; v2 never prunes it (null = no limit).',
    v2: 'lib/assets/requests.js:281-299',
  }),
  defineRule({
    id: 'uploads.placeMaxAgeMs', title: 'Re-read the place before an upload if older than', group,
    type: t.duration('ms', { min: 0 }), default: 600000, safetyRail: true, level: 'advanced',
    why: 'Which universe and creator an upload lands under must come from a fresh read of the Studio.',
    v2: 'server.js:166,901,925-927',
  }),
  defineRule({
    id: 'uploads.place.requirePublished', title: 'Refuse uploads from an unpublished place', group,
    type: t.switch(), default: true, safetyRail: true, level: 'advanced',
    why: 'The owner (user or group) comes from the published place; without it the asset would land somewhere unknown.',
    appliesTo: UPLOAD_TOOLS,
    v2: 'server.js:556-567; lib/assets/service.js:232-237',
  }),
  defineRule({
    id: 'uploads.credentials.checkAtApproval', title: 'Check keys only when approving', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'A request without working keys is still worth seeing and screening; the problem shows as a banner.',
    v2: 'lib/assets/service.js:209-221',
  }),

  // --------------------------------------------------------------- images
  defineRule({
    id: 'uploads.images.bleedAlpha', title: 'Fix dark edges on transparent PNGs', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'Bleeding colour into transparent pixels stops dark fringes when Roblox scales UI art; the preview shows exactly what uploads.',
    appliesTo: IMAGE_TOOLS,
    v2: 'lib/assets/service.js:43,309-349 (assets.bleedImages)',
  }),
  defineRule({
    id: 'uploads.limits.image.extensions', title: 'Image file types', group,
    type: t.list('string'), default: ['.png', '.jpg', '.jpeg', '.bmp', '.tga'], level: 'platform',
    why: 'The image formats Open Cloud accepts.',
    v2: 'lib/assets/media.js:12',
  }),
  defineRule({
    id: 'uploads.limits.image.maxPixels', title: 'Largest image side', group,
    type: t.number({ unit: 'px', min: 1 }), default: 8000, level: 'platform',
    why: 'Roblox refuses larger images, so the request is blocked before it is approved.',
    v2: 'lib/assets/media.js:12,387-389',
  }),
  defineRule({
    id: 'uploads.limits.maxMB', title: 'Largest file', group,
    type: t.number({ unit: 'MB', min: 1 }), default: 20, level: 'platform',
    why: "Roblox's documented upload size for every asset type.",
    v2: 'lib/assets/media.js:12-16,375-381',
  }),
  defineRule({
    id: 'uploads.limits.overSize', title: 'A file over the size limit', group,
    type: t.choice(['warn', 'block']), default: 'warn', level: 'advanced',
    why: 'Only a warning: larger files have gone through in practice (a 20.87 MB audio did).',
    v2: 'lib/assets/media.js:375-381',
  }),
  defineRule({
    id: 'uploads.limits.unreadableHeader', title: "A file whose header can't be read", group,
    type: t.choice(['warn', 'block']), default: 'warn', level: 'advanced',
    why: 'Let Roblox be the judge rather than refuse a file the probe did not understand.',
    v2: 'lib/assets/media.js:365-367',
  }),
  defineRule({
    id: 'uploads.limits.audio.extensions', title: 'Audio file types', group,
    type: t.list('string'), default: ['.mp3', '.ogg', '.wav', '.flac'], level: 'platform',
    why: 'The audio formats Open Cloud accepts.',
    v2: 'lib/assets/media.js:13',
  }),
  defineRule({
    id: 'uploads.limits.audio.maxSeconds', title: 'Longest audio', group,
    type: t.duration('s', { min: 1 }), default: 420, level: 'platform',
    why: 'Roblox refuses audio longer than 7 minutes.',
    v2: 'lib/assets/media.js:13,390-392',
  }),
  defineRule({
    id: 'uploads.limits.video.extensions', title: 'Video file types', group,
    type: t.list('string'), default: ['.mp4', '.mov'], level: 'platform',
    why: 'The video formats Open Cloud accepts.',
    v2: 'lib/assets/media.js:14',
  }),
  defineRule({
    id: 'uploads.limits.video.maxSeconds', title: 'Longest video', group,
    type: t.duration('s', { min: 1 }), default: 300, level: 'platform',
    why: 'Roblox refuses video longer than 5 minutes.',
    v2: 'lib/assets/media.js:14,393-395',
  }),
  defineRule({
    id: 'uploads.limits.video.maxWidth', title: 'Widest video', group,
    type: t.number({ unit: 'px', min: 1 }), default: 4096, level: 'platform',
    why: 'Roblox refuses video wider than 4096 px.',
    v2: 'lib/assets/media.js:14,393-395',
  }),
  defineRule({
    id: 'uploads.limits.video.maxHeight', title: 'Tallest video', group,
    type: t.number({ unit: 'px', min: 1 }), default: 2160, level: 'platform',
    why: 'Roblox refuses video taller than 2160 px.',
    v2: 'lib/assets/media.js:14,393-395',
  }),
  defineRule({
    id: 'uploads.limits.model.extensions', title: 'Model file types', group,
    type: t.list('string'), default: ['.fbx', '.gltf', '.glb', '.rbxm', '.rbxmx'], level: 'platform',
    why: 'The model formats Open Cloud accepts.',
    v2: 'lib/assets/media.js:15',
  }),
  defineRule({
    id: 'uploads.limits.mesh.extensions', title: 'Mesh file types', group,
    type: t.list('string'), default: ['.fbx', '.gltf', '.glb'], level: 'platform',
    why: 'Mesh files go up as Models (the Mesh type only takes re-uploads) and are then inserted.',
    v2: 'lib/assets/service.js:112-118',
  }),
  defineRule({
    id: 'uploads.limits.animation.extensions', title: 'Animation file types', group,
    type: t.list('string'), default: ['.rbxm', '.rbxmx'], level: 'platform',
    why: 'Only these formats round-trip an animation correctly.',
    v2: 'lib/assets/media.js:16',
  }),
  defineRule({
    id: 'uploads.meshes.defaultParent', title: 'Where uploaded meshes are inserted', group,
    type: t.text(), default: 'game.Workspace', level: 'advanced',
    why: 'A sensible place when the agent names no parent.',
    appliesTo: ['upload_meshes'],
    v2: 'lib/assets/service.js:123,389',
  }),
  defineRule({
    id: 'uploads.meshes.checkParentFirst', title: 'Check the insert parent before uploading', group,
    type: t.switch(), default: true, safetyRail: true, level: 'advanced',
    why: 'Uploads are permanent, so a bad parent is refused before anything goes to Roblox.',
    appliesTo: ['upload_meshes'],
    v2: 'lib/assets/service.js:385-395',
  }),
  defineRule({
    id: 'uploads.insert.retryAttempts', title: 'Tries to insert a new asset', group,
    type: t.number({ min: 1 }), default: 6, level: 'advanced',
    why: 'A just-uploaded asset takes a while before LoadAsset can fetch it.',
    v2: 'server.js:934-940',
  }),
  defineRule({
    id: 'uploads.insert.retryDelayMs', title: 'Wait between insert tries', group,
    type: t.duration('ms', { min: 0 }), default: 5000, level: 'advanced',
    why: 'Gives Roblox time to make the new asset loadable.',
    v2: 'server.js:934-940',
  }),

  // -------------------------------------------- passes, products, badges
  defineRule({
    id: 'uploads.monetization.createOnSale', title: 'New passes and products go on sale at once', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'Matches how a creator expects a new pass or product to behave.',
    appliesTo: ['upload_game_passes', 'upload_products'],
    v2: 'lib/assets/roblox.js:129,148',
  }),
  defineRule({
    id: 'uploads.monetization.marketplaceCut', title: "Roblox's share of a sale", group,
    type: t.number({ min: 0, max: 1 }), default: 0.3, level: 'platform',
    why: 'Used to show the net Robux on edit cards.',
    v2: 'lib/assets/roblox.js:26; lib/assets/service.js:890',
  }),
  defineRule({
    id: 'uploads.monetization.existingNameLookup', title: 'Existing items read for duplicate names', group,
    type: t.number({ min: 1 }), default: 100, level: 'advanced',
    why: 'One page of existing passes or products is read to warn about name clashes (no paging in v2).',
    v2: 'lib/assets/roblox.js:191,195; lib/assets/service.js:560-569',
  }),
  defineRule({
    id: 'uploads.badges.paidNeedsExplicitSource', title: 'Paid badges need the agent to name who pays', group,
    type: t.switch(), default: true, safetyRail: true,
    why: 'Badges past the free daily quota cost real Robux, so the request is blocked unless paid=user or paid=group is set.',
    agentText: 'Funds that pay the fee for badges past the free quota. Spends real Robux: ask the user first.',
    appliesTo: ['upload_badges'],
    v2: 'lib/assets/service.js:651-693,713,1123',
  }),
  defineRule({
    id: 'uploads.badges.createActive', title: 'New badges are active', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'Players can earn a badge as soon as it exists.',
    appliesTo: ['upload_badges'],
    v2: 'lib/assets/roblox.js:212',
  }),
  defineRule({
    id: 'uploads.badges.descriptionFromName', title: 'A badge without a description uses its name', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'Roblox needs a description.',
    appliesTo: ['upload_badges'],
    v2: 'lib/assets/service.js:648',
  }),
  defineRule({
    id: 'uploads.badges.skipFlaggedIcon', title: "Don't create a badge whose icon was flagged", group,
    type: t.switch(), default: true, safetyRail: true, level: 'advanced',
    why: 'Badges can never be deleted, and one with the default icon is not what was asked for.',
    appliesTo: ['upload_badges'],
    v2: 'lib/assets/service.js:706-708',
  }),
  defineRule({
    id: 'uploads.badges.iconNeedsCookie', title: 'Badge icons are set with the account cookie', group,
    type: t.switch(), default: true, level: 'platform',
    why: 'Open Cloud has no badge-icon API, so the icon goes through publish.roblox.com with the .ROBLOSECURITY cookie.',
    appliesTo: ['upload_badges'],
    v2: 'lib/assets/service.js:654; lib/assets/roblox.js:246-293',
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
  defineRule({
    id: 'uploads.animations.defaultDescription', title: 'Description on uploaded animations', group,
    type: t.text(), default: 'Uploaded via Roblox Agent Gateway', level: 'advanced',
    why: 'Every animation asset needs a description when the agent gives none.',
    appliesTo: ['upload_animations'],
    v2: 'server.js:989,2679',
  }),

  // ---------------------------------------------------------- attribution
  defineRule({
    id: 'uploads.attribution.enabled', title: 'Stamp the model name on every description', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'Discloses that an automation made the asset; agents cannot forge, double or remove it.',
    appliesTo: UPLOAD_TOOLS,
    v2: 'lib/assets/attribution.js:24-28',
  }),
  defineRule({
    id: 'uploads.attribution.template', title: 'Attribution line', group,
    type: t.text(), default: 'Uploaded in an automation by {model}', level: 'advanced',
    why: 'The line appended to every uploaded description.',
    v2: 'lib/assets/attribution.js:9,27',
  }),

  // ------------------------------------------------------ Roblox API client
  defineRule({
    id: 'uploads.roblox.callTimeoutMs', title: 'Roblox API call timeout', group,
    type: t.duration('ms', { min: 1000 }), default: 60000, level: 'advanced',
    why: 'Bounds every Roblox call that has no timeout of its own.',
    v2: 'lib/assets/roblox.js:57',
  }),
  defineRule({
    id: 'uploads.roblox.uploadTimeoutMs', title: 'Upload send timeout', group,
    type: t.duration('ms', { min: 1000 }), default: 300000, level: 'advanced',
    why: 'Large files take a while to send.',
    v2: 'lib/assets/roblox.js:116',
  }),
  defineRule({
    id: 'uploads.roblox.pollMs', title: 'How often a processing upload is checked', group,
    type: t.duration('ms', { min: 250 }), default: 2000, level: 'advanced',
    why: 'Roblox processes uploads asynchronously; the asset id arrives when it is done.',
    v2: 'lib/assets/roblox.js:78-95',
  }),
  defineRule({
    id: 'uploads.roblox.pollTimeoutMs', title: 'Give up waiting for an asset id after', group,
    type: t.duration('ms', { min: 1000 }), default: 300000, level: 'advanced',
    why: 'An upload still processing after this is reported as failed with its operation id.',
    v2: 'lib/assets/roblox.js:78-95',
  }),
  defineRule({
    id: 'uploads.roblox.lookupTimeoutMs', title: 'Card lookup timeout', group,
    type: t.duration('ms', { min: 1000 }), default: 15000, level: 'advanced',
    why: 'Game names, icons and quotas on a card; a failed lookup never stops the card from showing.',
    v2: 'lib/assets/roblox.js:179,191,195,202,232,298-347',
  }),
  defineRule({
    id: 'uploads.roblox.badgeIconTimeoutMs', title: 'Badge icon upload timeout', group,
    type: t.duration('ms', { min: 1000 }), default: 120000, level: 'advanced',
    why: 'The cookie-authenticated icon call is slow.',
    v2: 'lib/assets/roblox.js:279',
  }),
  defineRule({
    id: 'uploads.roblox.uploadRetries', title: 'Retries of a failed upload', group,
    type: t.number({ min: 0, max: 3 }), default: 0, safetyRail: true, level: 'advanced',
    why: 'A failed upload may still have created the asset, so it is never retried automatically.',
    v2: 'lib/assets/roblox.js:57-71',
  }),
  defineRule({
    id: 'uploads.roblox.csrfRetries', title: 'Retries after a rotated CSRF token', group,
    type: t.number({ min: 0, max: 3 }), default: 1, level: 'platform',
    why: 'Roblox rotates the token on cookie calls; one retry with the new one is enough.',
    v2: 'lib/assets/roblox.js:282-286',
  }),

  // -------------------------------------------------- what agents are told
  defineRule({
    id: 'uploads.text.approvalContract', title: 'Approval contract in every upload tool', group,
    type: t.text(), level: 'advanced',
    default: 'Opens ONE approval request (max {maxBatch} entries) and blocks until decided; on STILL PENDING poll asset_request_status, never resend. To withdraw it while pending, call cancel_asset_request.',
    why: 'Stops agents from sending a second request while the first still waits.',
    appliesTo: UPLOAD_TOOLS,
    v2: 'lib/assets/service.js:951',
  }),
  defineRule({
    id: 'uploads.text.stillPending', title: 'Still-pending answer', group,
    type: t.text(), level: 'advanced',
    default: 'STILL PENDING: nothing has been sent to Roblox. Call asset_request_status with request_id {id} to keep waiting (it long-polls). Do NOT create a second request or use another upload path. If you no longer want it, withdraw it with cancel_asset_request.',
    why: 'Tells the agent to keep waiting on the same request.',
    appliesTo: [...UPLOAD_TOOLS, 'asset_request_status'],
    v2: 'lib/assets/service.js:1289',
  }),
  defineRule({
    id: 'uploads.onDecline.agentAction', title: 'What agents do with declined items', group,
    type: t.choice(['selfFix', 'askUser', 'stop']), default: 'selfFix', enforcement: 'advised',
    why: 'Agents fix each declined or flagged item for its stated reason and upload it again themselves, never unchanged.',
    agentText: 'Fix it yourself: edit each declined item to address its reason, then upload again in a new request without asking the user first. Never resend an item unchanged.',
    appliesTo: [...UPLOAD_TOOLS, 'asset_request_status'],
    v2: 'lib/assets/service.js:955-956,1226,1252',
  }),
  defineRule({
    id: 'uploads.text.partialScreening', title: 'Flagged images in an image upload', group,
    type: t.text(), level: 'advanced',
    default: "Images the screening flags are left out (error 'screening: <reason>'; edit each one to fix that reason and upload it again yourself in a new request, never unchanged) and the rest upload, so read each item's ok/error.",
    why: 'A completed request that skipped some images is easy to misread as complete.',
    appliesTo: ['upload_images'],
    v2: 'lib/assets/service.js:955',
  }),
  defineRule({
    id: 'uploads.text.partialIcons', title: 'Flagged icons in a pass, product or badge batch', group,
    type: t.text(), level: 'advanced',
    default: "Entries whose icon the screening flags are skipped (error 'screening: <reason>'; fix each icon and resend those entries yourself in a new request, never unchanged) and the rest go through, so read each item's ok/error.",
    why: 'Entries skipped for their icon must be noticed and resent fixed.',
    appliesTo: ['upload_game_passes', 'upload_products', 'update_game_passes', 'update_products', 'upload_badges'],
    v2: 'lib/assets/service.js:956',
  }),
  defineRule({
    id: 'uploads.text.partlyUploaded', title: 'Partly uploaded result', group,
    type: t.text(), level: 'advanced',
    default: "PARTLY UPLOADED: {screened} left out because the screening flagged them (items[].error starts 'screening:'). Edit each one to fix its reason and upload it again yourself in a new request - never unchanged, and without asking the user first.",
    why: 'Names how many were left out and what to do about them.',
    v2: 'lib/assets/service.js:1226',
  }),
  defineRule({
    id: 'uploads.text.unflaggedInDeclined', title: 'Unflagged items in a declined batch', group,
    type: t.text(), level: 'advanced',
    default: 'The {count} with flagged: false were not objected to themselves; include them as they are.',
    why: 'Items declined only along with the rest should be resent unchanged.',
    v2: 'lib/assets/service.js:1253',
  }),
  defineRule({
    id: 'uploads.text.failedAfterApproval', title: 'Failed upload answer', group,
    type: t.text(), level: 'advanced',
    default: 'Approved, but the upload failed. Part of it may have gone through - check Roblox before retrying.',
    why: 'A failed upload may still have created assets; blind retries make duplicates.',
    v2: 'lib/assets/service.js:1263',
  }),
  defineRule({
    id: 'uploads.text.badgeQuota', title: 'Badge cost guidance', group,
    type: t.text(), level: 'advanced',
    default: 'Badges can never be deleted, so prefer recycling retired ones with update_badges. 5 per universe per UTC day are free; past that the request is blocked unless paid is set. Icons need a .ROBLOSECURITY cookie on the active account.',
    why: 'Steers agents away from permanent badges and unplanned Robux spending.',
    appliesTo: ['upload_badges'],
    v2: 'lib/assets/service.js:1105',
  }),
  defineRule({
    id: 'uploads.text.credentialFix', title: 'Where to fix missing keys', group,
    type: t.text(), level: 'advanced',
    default: 'Cannot upload: {problems}. Fix it on the Settings > Accounts tab and approve again.',
    why: 'Points the user at the screen that fixes the credential problem.',
    v2: 'lib/assets/service.js:213',
  }),
  defineRule({
    id: 'uploads.text.cardNote.image', title: 'Card note: images', group,
    type: t.text(), level: 'platform',
    default: 'Images are permanent - Open Cloud cannot update or replace one after upload.',
    why: 'Tells the approver the upload cannot be undone.',
    v2: 'lib/assets/service.js:101',
  }),
  defineRule({
    id: 'uploads.text.cardNote.audio', title: 'Card note: audio quota', group,
    type: t.text(), level: 'platform',
    default: "Audio cannot be updated after upload, counts against the account's monthly audio quota (100/month ID-verified, 10/month otherwise), and moderation can lag a few minutes behind the id.",
    why: "Roblox's monthly audio quota, shown so the approver knows what an upload uses up.",
    v2: 'lib/assets/service.js:102',
  }),
  defineRule({
    id: 'uploads.text.cardNote.video', title: 'Card note: video quota', group,
    type: t.text(), level: 'platform',
    default: 'Video cannot be updated after upload and is capped at 20 uploads per day for ID-verified 13+ accounts.',
    why: "Roblox's daily video cap.",
    v2: 'lib/assets/service.js:103',
  }),
  defineRule({
    id: 'uploads.text.cardNote.animation', title: 'Card note: animations', group,
    type: t.text(), level: 'platform',
    default: 'Animations must have been authored in Studio; only .rbxm/.rbxmx round-trip correctly. Animation assets cannot be deleted afterwards, only archived.',
    why: 'Animation assets are permanent and format-sensitive.',
    v2: 'lib/assets/service.js:105',
  }),
];
