// @ts-check
// Fixed values for uploads: constants nobody tunes, so the app does not show
// them (the user, 2026-12-04: "If you can't change the settings, we shouldn't show
// them"). The settings a person can change are in src/rules/catalog/uploads.js.
// Each constant says what it is, why it has this value and where it lived in
// v2. Conventions: README.md.

// ------------------------------------------------------------ the gate

/**
 * Launch flag that forces the lock.
 *
 * Why: A hard stop for tests and demos that the dashboard and the API cannot undo (also STUDIO_GATEWAY_LOCK_UPLOADS=1).
 * v2: lib/assets/service.js:139-140,149
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Platform fact (Studio, Roblox or the OS).
 * Agents are told: UPLOADS_LOCKED_BY_LAUNCH_FLAG_TEXT.
 * Was the fixed rule uploads.lockedByLaunchFlag.
 */
export const UPLOADS_LOCKED_BY_LAUNCH_FLAG = '--lock-uploads';

/**
 * What agents are told when UPLOADS_LOCKED_BY_LAUNCH_FLAG acts; {placeholders} are filled in at runtime.
 * Was the agentText of the fixed rule uploads.lockedByLaunchFlag.
 */
export const UPLOADS_LOCKED_BY_LAUNCH_FLAG_TEXT = 'UPLOADS ARE LOCKED by the {flag} launch flag, so nothing was sent to Roblox. Restart the gateway without the flag.';

/**
 * How long an upload call waits for a decision (ms).
 *
 * Why: Kept under typical MCP client timeouts (about 120 s); after it the agent gets STILL PENDING and polls.
 * v2: lib/assets/service.js:37,1546 (assets.approvalWaitMs)
 * Applies to: upload_images, upload_audios, upload_videos, upload_models, upload_meshes, upload_game_passes, upload_products, update_game_passes, update_products, upload_badges, update_badges, asset_request_status
 * Was the fixed rule uploads.approval.waitMs.
 */
export const UPLOADS_APPROVAL_WAIT_MS = 110_000;

/**
 * How often expired requests are checked (ms).
 *
 * Why: Expiry is noticed within this long of the deadline.
 * v2: lib/assets/requests.js:30
 * Was the fixed rule uploads.approval.sweepMs.
 */
export const UPLOADS_APPROVAL_SWEEP_MS = 60_000;

/**
 * Answer at once when no human is needed.
 *
 * Why: An agent whose request is auto-approved gets its asset ids from the same call instead of polling.
 * v2: lib/assets/service.js:1449-1452
 * Was the fixed rule uploads.approval.answerInline.
 */
export const UPLOADS_APPROVAL_ANSWER_INLINE = true;

/**
 * Only declared fields can change at approval.
 *
 * Why: Approving cannot be used to slip in changes the card never showed.
 * v2: lib/assets/requests.js:170-174
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Was the fixed rule uploads.approval.editableFieldsOnly.
 */
export const UPLOADS_APPROVAL_EDITABLE_FIELDS_ONLY = true;

/**
 * Blocked requests cannot be approved.
 *
 * Why: A request that breaks a limit Roblox enforces would only burn the upload attempt.
 * v2: lib/assets/requests.js:163-168
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Was the fixed rule uploads.blocked.neverApprove.
 */
export const UPLOADS_BLOCKED_NEVER_APPROVE = true;

/**
 * Uploads cut off by a restart count as failed.
 *
 * Why: An upload that may already have reached Roblox is never run a second time.
 * v2: lib/assets/requests.js:42-49
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Agents are told: UPLOADS_RESTART_FAIL_IN_FLIGHT_TEXT.
 * Was the fixed rule uploads.restart.failInFlight.
 */
export const UPLOADS_RESTART_FAIL_IN_FLIGHT = true;

/**
 * What agents are told when UPLOADS_RESTART_FAIL_IN_FLIGHT acts; {placeholders} are filled in at runtime.
 * Was the agentText of the fixed rule uploads.restart.failInFlight.
 */
export const UPLOADS_RESTART_FAIL_IN_FLIGHT_TEXT = 'The gateway restarted while this was uploading - check Roblox before retrying.';

/**
 * Upload exactly the bytes that were reviewed.
 *
 * Why: Files are snapshotted and hash-checked, so a file changed after review cannot be uploaded in its place.
 * v2: lib/assets/snapshots.js:12-41
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Was the fixed rule uploads.snapshots.verifyHash.
 */
export const UPLOADS_SNAPSHOTS_VERIFY_HASH = true;

/**
 * Keep reviewed file snapshots for (days). null = none / off.
 *
 * Why: Snapshots back the approval history and previews; v2 never deletes them (null = forever).
 * v2: lib/assets/snapshots.js (no cleanup)
 * Was the fixed rule uploads.snapshots.keepDays.
 * Doc-only: null is the only value: src/features/uploads/snapshots.js never deletes snapshots.
 */
export const UPLOADS_SNAPSHOTS_KEEP_DAYS = null;

/**
 * Requests kept in history.
 *
 * Why: Keeps the request file small; older decided requests drop off.
 * v2: lib/assets/service.js:39; lib/assets/requests.js:55 (assets.maxHistory)
 * Was the fixed rule uploads.history.maxItems.
 */
export const UPLOADS_HISTORY_MAX_ITEMS = 200;

/**
 * History rows sent to the dashboard.
 *
 * Why: Bounds the size of each dashboard poll.
 * v2: lib/assets/service.js:1489
 * Applies to: Approvals
 * Was the fixed rule uploads.history.dashboardRows.
 */
export const UPLOADS_HISTORY_DASHBOARD_ROWS = 80;

// ------------------------------------------------- automatic decisions

/**
 * Auto-approve only when every file was screened.
 *
 * Why: The screening can only vouch for what it saw: one unscreened file sends the request to a human.
 * v2: lib/assets/service.js:1308; lib/assets/review.js:232-242
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Was the fixed rule uploads.autoDecide.requireFullCoverage.
 */
export const UPLOADS_AUTO_DECIDE_REQUIRE_FULL_COVERAGE = true;

// ------------------------------------------------------------- cancel

/**
 * Who may cancel a pending request.
 *
 * Why: MCP calls are stateless and record no caller, so any agent may withdraw a pending request (each cancel is logged with its reason).
 * v2: lib/assets/service.js:1394-1398; lib/assets/requests.js:220-227
 * Applies to: cancel_asset_request
 * Was the fixed rule uploads.cancel.who.
 * Doc-only: 'anyAgent' is the only value: cancel_asset_request (src/features/uploads/service.js) records no caller.
 */
export const UPLOADS_CANCEL_WHO = 'anyAgent';

/**
 * Cancel only before approval.
 *
 * Why: Once approved or uploading, part of it may already be on Roblox.
 * v2: lib/assets/requests.js:227,258-270
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: cancel_asset_request
 * Was the fixed rule uploads.cancel.pendingOnly.
 */
export const UPLOADS_CANCEL_PENDING_ONLY = true;

/**
 * A cancel needs a reason.
 *
 * Why: The user reads the reason in History.
 * v2: lib/assets/service.js:1401-1402
 * Applies to: cancel_asset_request
 * Agents are told: UPLOADS_CANCEL_REQUIRE_REASON_TEXT.
 * Was the fixed rule uploads.cancel.requireReason.
 */
export const UPLOADS_CANCEL_REQUIRE_REASON = true;

/**
 * What agents are told when UPLOADS_CANCEL_REQUIRE_REASON acts; {placeholders} are filled in at runtime.
 * Was the agentText of the fixed rule uploads.cancel.requireReason.
 */
export const UPLOADS_CANCEL_REQUIRE_REASON_TEXT = 'cancel_asset_request needs a reason; the user reads it in History.';

// ---------------------------------------------- batches and requests

/**
 * Entries per request.
 *
 * Why: One approval card has to stay reviewable.
 * v2: lib/assets/service.js:46,367
 * Applies to: upload_images, upload_audios, upload_videos, upload_models, upload_meshes, upload_game_passes, upload_products, update_game_passes, update_products, upload_badges, update_badges
 * Was the fixed rule uploads.batch.maxItems.
 */
export const UPLOADS_BATCH_MAX_ITEMS = 50;

/**
 * Refuse the same file twice in a batch.
 *
 * Why: Uploads are permanent, so a doubled entry would create two assets.
 * v2: lib/assets/service.js:405-407
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Was the fixed rule uploads.batch.refuseDuplicateFiles.
 */
export const UPLOADS_BATCH_REFUSE_DUPLICATE_FILES = true;

/**
 * Refuse two entries with the same name.
 *
 * Why: Roblox rejects duplicate pass, product and badge names, so the batch is refused before it reaches the queue.
 * v2: lib/assets/service.js:551,645,833
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule uploads.batch.refuseDuplicateNames.
 */
export const UPLOADS_BATCH_REFUSE_DUPLICATE_NAMES = true;

/**
 * One over-limit file blocks the whole request.
 *
 * Why: A card is one decision; the agent fixes or drops the file and sends a new request.
 * v2: lib/assets/service.js:432-434
 * Was the fixed rule uploads.batch.oneBlockerBlocksAll.
 */
export const UPLOADS_BATCH_ONE_BLOCKER_BLOCKS_ALL = true;

/**
 * Name assets after their file.
 *
 * Why: 'rusty_shovel.png' becomes 'Rusty Shovel' when the agent gives no name.
 * v2: lib/assets/service.js:93-98
 * Was the fixed rule uploads.naming.fromFile.
 */
export const UPLOADS_NAMING_FROM_FILE = true;

/**
 * Uploaded-file fingerprints kept. null = none / off.
 *
 * Why: The duplicate warning needs the history of uploaded files; v2 never prunes it (null = no limit).
 * v2: lib/assets/requests.js:281-299
 * Was the fixed rule uploads.ledger.maxEntries.
 */
export const UPLOADS_LEDGER_MAX_ENTRIES = null;

/**
 * Refuse uploads from an unpublished place.
 *
 * Why: The owner (user or group) comes from the published place; without it the asset would land somewhere unknown.
 * v2: server.js:556-567; lib/assets/service.js:232-237
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: upload_images, upload_audios, upload_videos, upload_models, upload_meshes, upload_game_passes, upload_products, update_game_passes, update_products, upload_badges, update_badges
 * Was the fixed rule uploads.place.requirePublished.
 */
export const UPLOADS_PLACE_REQUIRE_PUBLISHED = true;

/**
 * Check keys only when approving.
 *
 * Why: A request without working keys is still worth seeing and screening; the problem shows as a banner.
 * v2: lib/assets/service.js:209-221
 * Was the fixed rule uploads.credentials.checkAtApproval.
 */
export const UPLOADS_CREDENTIALS_CHECK_AT_APPROVAL = true;

// --------------------------------------------------------------- images

/**
 * Image file types.
 *
 * Why: The image formats Open Cloud accepts.
 * v2: lib/assets/media.js:12
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule uploads.limits.image.extensions.
 */
export const UPLOADS_LIMITS_IMAGE_EXTENSIONS = Object.freeze(['.png', '.jpg', '.jpeg', '.bmp', '.tga']);

/**
 * Largest image side (px).
 *
 * Why: Roblox refuses larger images, so the request is blocked before it is approved.
 * v2: lib/assets/media.js:12,387-389
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule uploads.limits.image.maxPixels.
 */
export const UPLOADS_LIMITS_IMAGE_MAX_PIXELS = 8000;

/**
 * Largest file (MB).
 *
 * Why: Roblox's documented upload size for every asset type.
 * v2: lib/assets/media.js:12-16,375-381
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule uploads.limits.maxMB.
 */
export const UPLOADS_LIMITS_MAX_MB = 20;

/**
 * A file over the size limit.
 *
 * Why: Only a warning: larger files have gone through in practice (a 20.87 MB audio did).
 * v2: lib/assets/media.js:375-381
 * Was the fixed rule uploads.limits.overSize.
 */
export const UPLOADS_LIMITS_OVER_SIZE = 'warn';

/**
 * A file whose header can't be read.
 *
 * Why: Let Roblox be the judge rather than refuse a file the probe did not understand.
 * v2: lib/assets/media.js:365-367
 * Was the fixed rule uploads.limits.unreadableHeader.
 */
export const UPLOADS_LIMITS_UNREADABLE_HEADER = 'warn';

/**
 * Audio file types.
 *
 * Why: The audio formats Open Cloud accepts.
 * v2: lib/assets/media.js:13
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule uploads.limits.audio.extensions.
 */
export const UPLOADS_LIMITS_AUDIO_EXTENSIONS = Object.freeze(['.mp3', '.ogg', '.wav', '.flac']);

/**
 * Longest audio (s).
 *
 * Why: Roblox refuses audio longer than 7 minutes.
 * v2: lib/assets/media.js:13,390-392
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule uploads.limits.audio.maxSeconds.
 */
export const UPLOADS_LIMITS_AUDIO_MAX_SECONDS = 420;

/**
 * Video file types.
 *
 * Why: The video formats Open Cloud accepts.
 * v2: lib/assets/media.js:14
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule uploads.limits.video.extensions.
 */
export const UPLOADS_LIMITS_VIDEO_EXTENSIONS = Object.freeze(['.mp4', '.mov']);

/**
 * Longest video (s).
 *
 * Why: Roblox refuses video longer than 5 minutes.
 * v2: lib/assets/media.js:14,393-395
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule uploads.limits.video.maxSeconds.
 */
export const UPLOADS_LIMITS_VIDEO_MAX_SECONDS = 300;

/**
 * Widest video (px).
 *
 * Why: Roblox refuses video wider than 4096 px.
 * v2: lib/assets/media.js:14,393-395
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule uploads.limits.video.maxWidth.
 */
export const UPLOADS_LIMITS_VIDEO_MAX_WIDTH = 4096;

/**
 * Tallest video (px).
 *
 * Why: Roblox refuses video taller than 2160 px.
 * v2: lib/assets/media.js:14,393-395
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule uploads.limits.video.maxHeight.
 */
export const UPLOADS_LIMITS_VIDEO_MAX_HEIGHT = 2160;

/**
 * Model file types.
 *
 * Why: The model formats Open Cloud accepts.
 * v2: lib/assets/media.js:15
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule uploads.limits.model.extensions.
 */
export const UPLOADS_LIMITS_MODEL_EXTENSIONS = Object.freeze(['.fbx', '.gltf', '.glb', '.rbxm', '.rbxmx']);

/**
 * Mesh file types.
 *
 * Why: Mesh files go up as Models (the Mesh type only takes re-uploads) and are then inserted.
 * v2: lib/assets/service.js:112-118
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule uploads.limits.mesh.extensions.
 */
export const UPLOADS_LIMITS_MESH_EXTENSIONS = Object.freeze(['.fbx', '.gltf', '.glb']);

/**
 * Animation file types.
 *
 * Why: Only these formats round-trip an animation correctly.
 * v2: lib/assets/media.js:16
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule uploads.limits.animation.extensions.
 */
export const UPLOADS_LIMITS_ANIMATION_EXTENSIONS = Object.freeze(['.rbxm', '.rbxmx']);

/**
 * Check the insert parent before uploading.
 *
 * Why: Uploads are permanent, so a bad parent is refused before anything goes to Roblox.
 * v2: lib/assets/service.js:385-395
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: upload_meshes
 * Was the fixed rule uploads.meshes.checkParentFirst.
 */
export const UPLOADS_MESHES_CHECK_PARENT_FIRST = true;

/**
 * Tries to insert a new asset.
 *
 * Why: A just-uploaded asset takes a while before LoadAsset can fetch it.
 * v2: server.js:934-940
 * Was the fixed rule uploads.insert.retryAttempts.
 */
export const UPLOADS_INSERT_RETRY_ATTEMPTS = 6;

/**
 * Wait between insert tries (ms).
 *
 * Why: Gives Roblox time to make the new asset loadable.
 * v2: server.js:934-940
 * Was the fixed rule uploads.insert.retryDelayMs.
 */
export const UPLOADS_INSERT_RETRY_DELAY_MS = 5000;

// -------------------------------------------- passes, products, badges

/**
 * New passes and products go on sale at once.
 *
 * Why: Matches how a creator expects a new pass or product to behave.
 * v2: lib/assets/roblox.js:129,148
 * Applies to: upload_game_passes, upload_products
 * Was the fixed rule uploads.monetization.createOnSale.
 */
export const UPLOADS_MONETIZATION_CREATE_ON_SALE = true;

/**
 * Roblox's share of a sale.
 *
 * Why: Used to show the net Robux on edit cards.
 * v2: lib/assets/roblox.js:26; lib/assets/service.js:890
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule uploads.monetization.marketplaceCut.
 */
export const UPLOADS_MONETIZATION_MARKETPLACE_CUT = 0.3;

/**
 * Existing items read for duplicate names.
 *
 * Why: One page of existing passes or products is read to warn about name clashes (no paging in v2).
 * v2: lib/assets/roblox.js:191,195; lib/assets/service.js:560-569
 * Was the fixed rule uploads.monetization.existingNameLookup.
 */
export const UPLOADS_MONETIZATION_EXISTING_NAME_LOOKUP = 100;

/**
 * Paid badges need the agent to name who pays.
 *
 * Why: Badges past the free daily quota cost real Robux, so the request is blocked unless paid=user or paid=group is set.
 * v2: lib/assets/service.js:651-693,713,1123
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: upload_badges
 * Agents are told: UPLOADS_BADGES_PAID_NEEDS_EXPLICIT_SOURCE_TEXT.
 * Was the fixed rule uploads.badges.paidNeedsExplicitSource.
 */
export const UPLOADS_BADGES_PAID_NEEDS_EXPLICIT_SOURCE = true;

/**
 * What agents are told when UPLOADS_BADGES_PAID_NEEDS_EXPLICIT_SOURCE acts; {placeholders} are filled in at runtime.
 * Was the agentText of the fixed rule uploads.badges.paidNeedsExplicitSource.
 */
export const UPLOADS_BADGES_PAID_NEEDS_EXPLICIT_SOURCE_TEXT = 'Funds that pay the fee for badges past the free quota. Spends real Robux: ask the user first.';

/**
 * New badges are active.
 *
 * Why: Players can earn a badge as soon as it exists.
 * v2: lib/assets/roblox.js:212
 * Applies to: upload_badges
 * Was the fixed rule uploads.badges.createActive.
 */
export const UPLOADS_BADGES_CREATE_ACTIVE = true;

/**
 * A badge without a description uses its name.
 *
 * Why: Roblox needs a description.
 * v2: lib/assets/service.js:648
 * Applies to: upload_badges
 * Was the fixed rule uploads.badges.descriptionFromName.
 */
export const UPLOADS_BADGES_DESCRIPTION_FROM_NAME = true;

/**
 * Don't create a badge whose icon was flagged.
 *
 * Why: Badges can never be deleted, and one with the default icon is not what was asked for.
 * v2: lib/assets/service.js:706-708
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: upload_badges
 * Was the fixed rule uploads.badges.skipFlaggedIcon.
 */
export const UPLOADS_BADGES_SKIP_FLAGGED_ICON = true;

/**
 * Badge icons are set with the account cookie.
 *
 * Why: Open Cloud has no badge-icon API, so the icon goes through publish.roblox.com with the .ROBLOSECURITY cookie.
 * v2: lib/assets/service.js:654; lib/assets/roblox.js:246-293
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: upload_badges
 * Was the fixed rule uploads.badges.iconNeedsCookie.
 */
export const UPLOADS_BADGES_ICON_NEEDS_COOKIE = true;

// ---------------------------------------------------------- animations

/**
 * Description on uploaded animations.
 *
 * Why: Every animation asset needs a description when the agent gives none.
 * v2: server.js:989,2679
 * Applies to: upload_animations
 * Was the fixed rule uploads.animations.defaultDescription.
 */
export const UPLOADS_ANIMATIONS_DEFAULT_DESCRIPTION = 'Uploaded via Roblox Agent Gateway';

// ---------------------------------------------------------- attribution

/**
 * Attribution line.
 *
 * Why: The line appended to every uploaded description.
 * v2: lib/assets/attribution.js:9,27
 * Was the fixed rule uploads.attribution.template.
 */
export const UPLOADS_ATTRIBUTION_TEMPLATE = 'Uploaded in an automation by {model}';

// ------------------------------------------------------ Roblox API client

/**
 * Roblox API call timeout (ms).
 *
 * Why: Bounds every Roblox call that has no timeout of its own.
 * v2: lib/assets/roblox.js:57
 * Was the fixed rule uploads.roblox.callTimeoutMs.
 */
export const UPLOADS_ROBLOX_CALL_TIMEOUT_MS = 60_000;

/**
 * Upload send timeout (ms).
 *
 * Why: Large files take a while to send.
 * v2: lib/assets/roblox.js:116
 * Was the fixed rule uploads.roblox.uploadTimeoutMs.
 */
export const UPLOADS_ROBLOX_UPLOAD_TIMEOUT_MS = 300_000;

/**
 * How often a processing upload is checked (ms).
 *
 * Why: Roblox processes uploads asynchronously; the asset id arrives when it is done.
 * v2: lib/assets/roblox.js:78-95
 * Was the fixed rule uploads.roblox.pollMs.
 */
export const UPLOADS_ROBLOX_POLL_MS = 2000;

/**
 * Give up waiting for an asset id after (ms).
 *
 * Why: An upload still processing after this is reported as failed with its operation id.
 * v2: lib/assets/roblox.js:78-95
 * Was the fixed rule uploads.roblox.pollTimeoutMs.
 */
export const UPLOADS_ROBLOX_POLL_TIMEOUT_MS = 300_000;

/**
 * Card lookup timeout (ms).
 *
 * Why: Game names, icons and quotas on a card; a failed lookup never stops the card from showing.
 * v2: lib/assets/roblox.js:179,191,195,202,232,298-347
 * Was the fixed rule uploads.roblox.lookupTimeoutMs.
 */
export const UPLOADS_ROBLOX_LOOKUP_TIMEOUT_MS = 15_000;

/**
 * Badge icon upload timeout (ms).
 *
 * Why: The cookie-authenticated icon call is slow.
 * v2: lib/assets/roblox.js:279
 * Was the fixed rule uploads.roblox.badgeIconTimeoutMs.
 */
export const UPLOADS_ROBLOX_BADGE_ICON_TIMEOUT_MS = 120_000;

/**
 * Retries of a failed upload.
 *
 * Why: A failed upload may still have created the asset, so it is never retried automatically.
 * v2: lib/assets/roblox.js:57-71
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Was the fixed rule uploads.roblox.uploadRetries.
 * Doc-only: 0 is the only value: src/features/uploads/ never retries an upload.
 */
export const UPLOADS_ROBLOX_UPLOAD_RETRIES = 0;

/**
 * Retries after a rotated CSRF token.
 *
 * Why: Roblox rotates the token on cookie calls; one retry with the new one is enough.
 * v2: lib/assets/roblox.js:282-286
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule uploads.roblox.csrfRetries.
 */
export const UPLOADS_ROBLOX_CSRF_RETRIES = 1;

// -------------------------------------------------- what agents are told

/**
 * Approval contract in every upload tool.
 *
 * Why: Stops agents from sending a second request while the first still waits.
 * v2: lib/assets/service.js:951
 * Applies to: upload_images, upload_audios, upload_videos, upload_models, upload_meshes, upload_game_passes, upload_products, update_game_passes, update_products, upload_badges, update_badges
 * Was the fixed rule uploads.text.approvalContract.
 */
export const UPLOADS_TEXT_APPROVAL_CONTRACT = 'Opens ONE approval request (max {maxBatch} entries) and blocks until decided; on STILL PENDING poll asset_request_status, never resend. To withdraw it while pending, call cancel_asset_request.';

/**
 * Still-pending answer.
 *
 * Why: Tells the agent to keep waiting on the same request.
 * v2: lib/assets/service.js:1289
 * Applies to: upload_images, upload_audios, upload_videos, upload_models, upload_meshes, upload_game_passes, upload_products, update_game_passes, update_products, upload_badges, update_badges, asset_request_status
 * Was the fixed rule uploads.text.stillPending.
 */
export const UPLOADS_TEXT_STILL_PENDING = 'STILL PENDING: nothing has been sent to Roblox. Call asset_request_status with request_id {id} to keep waiting (it long-polls). Do NOT create a second request or use another upload path. If you no longer want it, withdraw it with cancel_asset_request.';

/**
 * Flagged images in an image upload.
 *
 * Why: A completed request that skipped some images is easy to misread as complete.
 * v2: lib/assets/service.js:955
 * Applies to: upload_images
 * Was the fixed rule uploads.text.partialScreening.
 */
export const UPLOADS_TEXT_PARTIAL_SCREENING = "Images the screening calls clear upload at once; flagged and unscreened ones wait for a person, and the call answers as soon as that is known, with items[].status per image: uploaded (id), flagged (severity, category, reason) or waiting. A violation is left out for good (left_out). Then either wait (asset_request_status) or fix the flagged ones, upload them as a new request and cancel_asset_request the old one. Never resend an image unchanged.";

/**
 * Flagged icons in a pass, product or badge batch.
 *
 * Why: Entries skipped for their icon must be noticed and resent fixed.
 * v2: lib/assets/service.js:956
 * Applies to: upload_game_passes, upload_products, update_game_passes, update_products, upload_badges
 * Was the fixed rule uploads.text.partialIcons.
 */
export const UPLOADS_TEXT_PARTIAL_ICONS = "Entries whose icon the screening flags are skipped (error 'screening: <reason>'; fix each icon and resend those entries yourself in a new request, never unchanged) and the rest go through, so read each item's ok/error.";

/**
 * Partly uploaded result.
 *
 * Why: Names how many were left out and what to do about them.
 * v2: lib/assets/service.js:1226
 * Was the fixed rule uploads.text.partlyUploaded.
 */
export const UPLOADS_TEXT_PARTLY_UPLOADED = "PARTLY UPLOADED: {screened} left out because the screening flagged them (items[].error starts 'screening:'). Edit each one to fix its reason and upload it again yourself in a new request - never unchanged, and without asking the user first.";

/**
 * A request held for a person after some images went up or were flagged; {tally} is e.g. '3 uploaded, 2 flagged, 1 waiting'.
 *
 * Why: The agent learns at once what went up, what was flagged and why, instead of a bare STILL PENDING (the user 2026-12-05).
 * Applies to: upload_images, asset_request_status
 */
export const UPLOADS_TEXT_HELD = 'WAITING FOR A PERSON: {tally}; items[].status says which. Uploaded ones are permanent.';

/**
 * The agent's two choices when images were flagged.
 *
 * Why: the user: the agent decides whether to wait for them or fix the images and re-upload; cancelling the old request keeps duplicates off their queue.
 * Applies to: upload_images, asset_request_status
 */
export const UPLOADS_TEXT_HELD_CHOICES = "Choose: wait for the person (call asset_request_status with request_id {id}; it long-polls), or fix each flagged image for its reason, upload the fixed ones as a new request, then cancel_asset_request {id} so the person sees no duplicates. Cancelling withdraws everything still waiting on {id}, so put any 'waiting' ones in the new request too. Never resend an image unchanged.";

/**
 * Held with nothing flagged (the rest was not screened, or waits by rule).
 *
 * Why: Nothing to fix, so the only choice is to keep waiting on the same request.
 * Applies to: upload_images, asset_request_status
 */
export const UPLOADS_TEXT_HELD_WAIT = 'The rest waits for a person: call asset_request_status with request_id {id} to keep waiting (it long-polls). Do NOT resend them.';

/**
 * asset_request_status's description.
 *
 * Why: Agents keep polling the same request, never resend, and read the per-image status while it is held.
 * v2: lib/assets/service.js (asset_request_status)
 * Applies to: asset_request_status
 */
export const UPLOADS_TEXT_STATUS_TOOL = "Wait on an approval request (long-polls); call it again while it is pending - never create a second request. Returns the original tool's result. While pending after screening, items[].status says per image: uploaded (id), flagged (severity, category, reason; left_out = never uploads) or waiting for a person. Finished results can be PARTLY UPLOADED: read each item's ok/error. state is pending, approved/running (uploading), completed, failed, denied (declined by the user or the screening; items[].error says why), expired or cancelled.";

/**
 * cancel_asset_request's description.
 *
 * Why: Agents withdraw what they no longer want themselves, including the flagged leftovers of a request they fixed and re-uploaded, so the user never sees duplicates.
 * v2: lib/assets/service.js (cancel_asset_request)
 * Applies to: cancel_asset_request
 */
export const UPLOADS_TEXT_CANCEL_TOOL = "Withdraw an approval request that is still pending (from any upload_* or update_* tool) when you no longer want it: the user rejected the file, or you fixed its flagged images and uploaded them as a new request. Cancel it yourself instead of asking the user to decline it. What still waits on it never reaches Roblox and leaves the user's queue; images it already uploaded stay. History shows it cancelled with your reason. Refused once it is approved or uploading, or already decided. Cancel only requests you made.";

/**
 * Images that went up early on a request that then was declined, cancelled, expired or failed.
 *
 * Why: "Nothing was sent to Roblox" would be false; the early ones are permanent and must not be uploaded again.
 * Applies to: upload_images, asset_request_status, cancel_asset_request
 */
export const UPLOADS_TEXT_EARLY_KEPT = '{count} clear image(s) were already uploaded and are permanent (items with ok: true, or status uploaded, carry the id); do not upload them again. Nothing else was sent to Roblox.';

/**
 * Unflagged items in a declined batch.
 *
 * Why: Items declined only along with the rest should be resent unchanged.
 * v2: lib/assets/service.js:1253
 * Was the fixed rule uploads.text.unflaggedInDeclined.
 */
export const UPLOADS_TEXT_UNFLAGGED_IN_DECLINED = 'The {count} with flagged: false were not objected to themselves; include them as they are.';

/**
 * Failed upload answer.
 *
 * Why: A failed upload may still have created assets; blind retries make duplicates.
 * v2: lib/assets/service.js:1263
 * Was the fixed rule uploads.text.failedAfterApproval.
 */
export const UPLOADS_TEXT_FAILED_AFTER_APPROVAL = 'Approved, but the upload failed. Part of it may have gone through - check Roblox before retrying.';

/**
 * Badge cost guidance.
 *
 * Why: Steers agents away from permanent badges and unplanned Robux spending.
 * v2: lib/assets/service.js:1105
 * Applies to: upload_badges
 * Was the fixed rule uploads.text.badgeQuota.
 */
export const UPLOADS_TEXT_BADGE_QUOTA = 'Badges can never be deleted, so prefer recycling retired ones with update_badges. 5 per universe per UTC day are free; past that the request is blocked unless paid is set. Icons need a .ROBLOSECURITY cookie on the active account.';

/**
 * What to fix when keys are missing.
 *
 * Why: Says what fixes the credential problem. v3 has no Accounts page yet, so it names no screen (bug hunt G12).
 * v2: lib/assets/service.js:213
 * Was the fixed rule uploads.text.credentialFix.
 */
export const UPLOADS_TEXT_CREDENTIAL_FIX = "Cannot upload: {problems}. Fix the upload account's key or cookie, then approve again.";





// ------------------------------------------------- added by the uploads feature (v3 build)

/**
 * Environment variable that forces the lock, like UPLOADS_LOCKED_BY_LAUNCH_FLAG.
 *
 * Why: The same hard stop for a gateway started by a script, where adding a flag is awkward.
 * v2: lib/assets/service.js:139 (STUDIO_GATEWAY_LOCK_UPLOADS=1)
 * Safety rail: protects the approval gate.
 */
export const UPLOADS_LOCKED_BY_ENV = 'STUDIO_GATEWAY_LOCK_UPLOADS';

/**
 * Where meshes are inserted when the agent names no parent.
 *
 * Why: The Workspace is where a new prop is expected to appear.
 * v2: lib/assets/service.js:123 (DEFAULT_INSERT_PARENT)
 * Applies to: upload_meshes
 */
export const UPLOADS_INSERT_DEFAULT_PARENT = 'game.Workspace';

/**
 * Prefix of an item's error when the screening left it out.
 *
 * Why: Agents tell a screening skip from an upload failure by this exact prefix, and the tool descriptions name it.
 * v2: lib/assets/service.js:51 (SCREENED_OUT)
 * Applies to: every upload tool, asset_request_status
 */
export const UPLOADS_SCREENED_OUT_PREFIX = 'screening: ';

/**
 * Prefix of an item's error when a person declined the request.
 *
 * Why: Tells the agent the user declined it rather than the screening.
 * v2: lib/assets/service.js:66 (DECLINED)
 * Applies to: every upload tool, asset_request_status
 */
export const UPLOADS_DECLINED_PREFIX = 'declined: ';

/**
 * Longest card subtitle (characters).
 *
 * Why: The subtitle lists the entries' names; a 50-entry batch would otherwise fill the card.
 * v2: lib/assets/service.js:442,581,682,769,874 (.slice(0, 120))
 */
export const UPLOADS_CARD_SUBTITLE_MAX_CHARS = 120;

/**
 * Address of a request file's preview, for the dashboard; {id} and {index} are filled in.
 *
 * Why: Cards show the snapshot (exactly what uploads), never the agent's file.
 * v2: lib/assets/service.js:352 (/api/assets/requests/:id/file?i=)
 */
export const UPLOADS_FILE_URL_TEMPLATE = '/api/uploads/requests/{id}/file?i={index}';

/**
 * Response headers for a request file served to the dashboard.
 *
 * Why: The file is an agent's: on the dashboard's origin it must stay a picture or a sound, never a page that runs.
 * v2: lib/assets/service.js:1499-1502
 * Safety rail: protects the approval gate.
 */
export const UPLOADS_FILE_PREVIEW_HEADERS = Object.freeze({
  'Content-Security-Policy': "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox",
  'X-Content-Type-Options': 'nosniff',
});

/**
 * Tries to remove a staged (bled) image copy.
 *
 * Why: On Windows a virus scanner can hold a just-written copy open for a moment; a leftover copy must never fail a request that was already created.
 * v2: lib/assets/service.js:300-306; lib/assets/snapshots.js:38
 */
export const UPLOADS_STAGING_REMOVE_RETRIES = 5;

/**
 * Wait between tries to remove a staged copy (ms).
 *
 * Why: Long enough for a scanner to let go of the file.
 * v2: lib/assets/service.js:302; lib/assets/snapshots.js:38
 */
export const UPLOADS_STAGING_REMOVE_RETRY_DELAY_MS = 100;

/**
 * Roblox's payment source codes for paid badges.
 *
 * Why: The legacy badges API takes the payer as a number: 1 = the user's funds, 2 = the group's.
 * v2: lib/assets/roblox.js:24 (PAYMENT_SOURCES)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: upload_badges
 */
export const UPLOADS_BADGES_PAYMENT_SOURCES = Object.freeze({ user: 1, group: 2 });

/**
 * Longest Roblox error detail kept in a message (characters).
 *
 * Why: Roblox sometimes answers with a whole HTML page; the start of it is enough to diagnose.
 * v2: lib/assets/roblox.js:66
 */
export const UPLOADS_ROBLOX_ERROR_DETAIL_CHARS = 300;

/**
 * Longest badge-icon error detail kept in a message (characters).
 *
 * Why: As UPLOADS_ROBLOX_ERROR_DETAIL_CHARS, for the cookie-authenticated icon call.
 * v2: lib/assets/roblox.js:290
 */
export const UPLOADS_ROBLOX_ICON_ERROR_DETAIL_CHARS = 200;

/**
 * Timeout of a cookie call to Roblox (ms): the CSRF token harvest.
 *
 * Why: A cookie call is quick when the cookie works; a hung one must not hold up an approved upload.
 * v2: lib/assets/roblox.js:254
 */
export const UPLOADS_ROBLOX_CSRF_TIMEOUT_MS = 30_000;

/**
 * Timeout of the "who is this cookie" call (ms).
 *
 * Why: Labels an account from Roblox when a cookie is saved or checked; a failure just means "not verified".
 * v2: lib/assets/roblox.js:318
 */
export const UPLOADS_ROBLOX_WHO_AM_I_TIMEOUT_MS = 20_000;

/**
 * Size of the game icon on a card.
 *
 * Why: The thumbnail size the card shows next to the game's name.
 * v2: lib/assets/roblox.js:302
 * Platform fact (Studio, Roblox or the OS).
 */
export const UPLOADS_ROBLOX_GAME_ICON_SIZE = '128x128';

/**
 * Size of an account's avatar on the Accounts card.
 *
 * Why: The thumbnail size the Accounts card shows.
 * v2: lib/assets/roblox.js:332
 * Platform fact (Studio, Roblox or the OS).
 */
export const UPLOADS_ROBLOX_HEADSHOT_SIZE = '48x48';

/**
 * Keep a found avatar picture for (ms).
 *
 * Why: The Accounts card is polled; a picture rarely changes, so it is asked for at most every few hours.
 * v2: lib/assets/roblox.js:326-336
 */
export const UPLOADS_ROBLOX_HEADSHOT_CACHE_MS = 21_600_000;

/**
 * Ask again for a missing avatar picture after (ms).
 *
 * Why: Roblox sometimes has no picture yet; asking again soon fills it in without hammering the API.
 * v2: lib/assets/roblox.js:334
 */
export const UPLOADS_ROBLOX_HEADSHOT_RETRY_MS = 300_000;

/**
 * Prefix of a Luau error line in a gateway script's output, per script.
 *
 * Why: The gateway's own Studio scripts report a failure as one line starting with this, so it is told apart from a JSON report.
 * v2: server.js:894,936,946,998 (PLACE_ERROR:, INSERT_ERROR:, UPLOAD_ERROR:)
 * Platform fact (Studio, Roblox or the OS).
 */
export const UPLOADS_LUAU_ERROR_PREFIXES = Object.freeze({ place: 'PLACE_ERROR:', insert: 'INSERT_ERROR:', animation: 'UPLOAD_ERROR:' });

/**
 * Partial-results line in an upload tool's description.
 *
 * Why: Said on every upload tool whose results can be partial for reasons other than the screening.
 * v2: lib/assets/service.js:953 (PARTIAL)
 * Applies to: upload_audios, upload_videos, upload_models, upload_meshes, update_badges
 */
export const UPLOADS_TEXT_PARTIAL = "Read each item's ok/error: results can be partial.";

/**
 * Some entries failed for other reasons than the screening; {failed} is the count.
 *
 * Why: The ones that worked are permanent, so only the failures may be resent.
 * v2: lib/assets/service.js:1228
 */
export const UPLOADS_TEXT_SOME_FAILED = '{failed} failed; see items[].error. The rest are permanent - resend only the failures.';

/**
 * Only screening skips, everything else went through.
 *
 * Why: Says plainly that nothing else needs resending.
 * v2: lib/assets/service.js:1229
 */
export const UPLOADS_TEXT_REST_PERMANENT = 'Every other entry went through and is permanent.';

/**
 * Meshes that uploaded but did not insert; {count} is how many.
 *
 * Why: The upload is permanent, so the agent inserts by id instead of uploading again.
 * v2: lib/assets/service.js:1230
 */
export const UPLOADS_TEXT_NOT_INSERTED = '{count} uploaded but not inserted; see items[].inserted.error. Insert by id - do not upload again.';

/**
 * Nothing was sent to Roblox.
 *
 * Why: Opens the answer for a declined or expired request, so the agent knows nothing is half-done.
 * v2: lib/assets/service.js:1251,1268
 */
export const UPLOADS_TEXT_NOTHING_SENT = 'Nothing was sent to Roblox.';

/**
 * How to read a declined request's items; {screened} and {declined} are the two prefixes.
 *
 * Why: Tells the agent which items the screening declined and which the user did.
 * v2: lib/assets/service.js:1252
 */
export const UPLOADS_TEXT_DECLINED_REASONS = "items[].error says why each one was declined - the screening's reasons ('{screened}' = it declined them, '{declined}' = the user did).";

/**
 * Answer for a request withdrawn with cancel_asset_request.
 *
 * Why: Anyone waiting on it learns it is gone and that nothing was sent.
 * v2: lib/assets/service.js:1276
 */
export const UPLOADS_TEXT_CANCELLED_NOTE = 'Cancelled before approval with cancel_asset_request; nothing was sent to Roblox.';

/**
 * Answer to the agent that just cancelled a request.
 *
 * Why: Confirms it is off the user's queue and when a new request is still wanted.
 * v2: lib/assets/service.js:1418
 */
export const UPLOADS_TEXT_CANCEL_DONE = "Cancelled: nothing was sent to Roblox and it is off the user's queue. Submit a new request only if you still need the upload.";

/**
 * Answer while an approved request uploads; {id} is the request.
 *
 * Why: It can no longer be cancelled, so the agent only waits for the result.
 * v2: lib/assets/service.js:1284
 */
export const UPLOADS_TEXT_APPROVED_UPLOADING = 'APPROVED AND UPLOADING: it can no longer be cancelled. Call asset_request_status with request_id {id} for the result.';

/**
 * Note when every animation uploaded.
 *
 * Why: Animation assets are permanent; agents need to know how to use the ids.
 * v2: server.js:1007
 * Applies to: upload_animations
 */
export const UPLOADS_TEXT_ANIMATIONS_OK = 'Use each reference as Animation.AnimationId. Animation assets cannot be deleted, only archived on the Creator Dashboard.';

/**
 * Note when some animations failed.
 *
 * Why: Names the usual causes, all fixable by the user or agent.
 * v2: server.js:1008
 * Applies to: upload_animations
 */
export const UPLOADS_TEXT_ANIMATIONS_FAILED = 'Some uploads failed; see items[].error. Typical causes: Studio is not logged in, the account lacks upload rights for the group, moderation rejected the name, or the place is not published.';

/**
 * What upload_animations says about approval while uploads.autoUpload.animations is on.
 *
 * Why: Today animation uploads run in Studio as its signed-in user with no approval card, so the agent must confirm bulk uploads with the user itself.
 * v2: server.js:2676
 * Applies to: upload_animations
 */
export const UPLOADS_TEXT_ANIMATIONS_NO_APPROVAL = "Upload KeyframeSequences from a Studio (Edit mode) as Animation assets, without an approval step, by running AssetService:CreateAssetAsync in that Studio under its logged-in user or group_id (or, with a key in the Keys tab's Animations slot, through Open Cloud with that key; that route is not yet proven by a real upload, so prefer Studio's sign-in) - don't hand-roll it in execute_luau. Each is named after its KeyframeSequence; returns per-entry id and reference (rbxassetid://) or error. Animations can't be deleted, only archived: confirm bulk uploads with the user.";

/**
 * What upload_animations says while uploads.autoUpload.animations is off; {contract} is UPLOADS_TEXT_APPROVAL_CONTRACT.
 *
 * Why: With the rule on, animation uploads wait on the approval card like every other upload.
 * v2: none (v2 never put animations through the queue)
 * Applies to: upload_animations
 */
export const UPLOADS_TEXT_ANIMATIONS_WITH_APPROVAL = "Upload KeyframeSequences from a Studio (Edit mode) as Animation assets by running AssetService:CreateAssetAsync in that Studio under its logged-in user or group_id (or, with a key in the Keys tab's Animations slot, through Open Cloud with that key; that route is not yet proven by a real upload, so prefer Studio's sign-in), once the user approves - don't hand-roll it in execute_luau. Each is named after its KeyframeSequence; returns per-entry id and reference (rbxassetid://) or error. Animations can't be deleted, only archived. {contract}";

/**
 * Only the hub's own dashboard may approve when a caller names no device.
 *
 * Why: An approval with no caller could come from anything on the network; a paired device names itself and needs devices.canApprove.
 * v2: lib/request-guard.js:98 (approve/deny need the dashboard token)
 * Safety rail: protects the approval gate.
 * Agents are told: UPLOADS_APPROVE_NEEDS_CALLER_TEXT.
 */
export const UPLOADS_APPROVE_NEEDS_CALLER = true;

/**
 * What a caller is told when UPLOADS_APPROVE_NEEDS_CALLER acts; {action} is approve or decline.
 */
export const UPLOADS_APPROVE_NEEDS_CALLER_TEXT = 'Only the hub dashboard, or a device allowed to approve uploads, may {action} a request.';

/**
 * What a caller is told when a paired device without devices.canApprove tries to approve or decline; {device} and {action} are filled in.
 *
 * Why: devices.canApprove has no agent text of its own (it lives with the device settings), so the uploads feature says it.
 * v2: lib/request-guard.js:98
 */
export const UPLOADS_DEVICE_CANNOT_APPROVE_TEXT = "'{device}' may not {action} uploads: turn on \"Can approve uploads\" for it on the hub.";

// ------------------------------------------- settings cut on 2026-12-04
// The user: "If everyone would have it on, or everyone would have it off, it
// isn't a setting." Each of these was an editable rule until then.

/**
 * Undecided requests expire after (h).
 *
 * Why: A request nobody decided must not upload days later, when it may no longer be wanted.
 * Same for everyone: an undecided request must not upload days later; a day suits everyone.
 * v2: lib/assets/service.js:38,1547,1267; lib/assets/requests.js:241-253 (assets.requestTtlHours)
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Agents are told: UPLOADS_APPROVAL_TTL_HOURS_TEXT.
 * Was the rule uploads.approval.ttlHours (a setting until 2026-12-04).
 */
export const UPLOADS_APPROVAL_TTL_HOURS = 24;

/**
 * What agents are told when UPLOADS_APPROVAL_TTL_HOURS acts; {placeholders} are filled in at runtime.
 * Was the agentText of the rule uploads.approval.ttlHours.
 */
export const UPLOADS_APPROVAL_TTL_HOURS_TEXT = 'Request {id} expired undecided after {ttlHours}h.';

/**
 * Approval notification plays a sound.
 *
 * Why: A waiting upload holds up an agent, so the notification asks for attention.
 * Same for everyone: Windows and macOS already let a person silence the app's notifications.
 * v2: lib/assets/service.js:40; electron/main.cjs:331 (assets.notify.sound)
 * Was the rule uploads.notify.sound (a setting until 2026-12-04).
 */
export const UPLOADS_NOTIFY_SOUND = true;

/**
 * Open the window for a new approval.
 *
 * Why: Interrupting is opt-in; by default the taskbar button flashes instead.
 * Same for everyone: the window never jumps in front of a person's work; the taskbar flashes instead.
 * v2: lib/assets/service.js:40; electron/main.cjs:338 (assets.notify.bringToFront)
 * Was the rule uploads.notify.bringToFront (a setting until 2026-12-04).
 */
export const UPLOADS_NOTIFY_BRING_TO_FRONT = false;

/**
 * Decline images the screening calls a violation.
 *
 * Why: Protects the account: art that would breach the Community Standards never reaches Roblox.
 * Same for everyone: art the screening calls a violation never reaches Roblox; turning that off risks the account.
 * v2: lib/assets/service.js:33,1314-1339 (assets.autoDecide.denyViolations)
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: upload_images, upload_game_passes, upload_products, update_game_passes, update_products, upload_badges
 * Was the rule uploads.autoDecide.declineViolations (a setting until 2026-12-04).
 */
export const UPLOADS_AUTO_DECIDE_DECLINE_VIOLATIONS = true;

/**
 * The owner may review a request the screening declined themselves: the hub's History offers "Review it myself" on it, which reopens it as pending in Waiting (same files, no re-file), the screening's verdict and reasons in red. Approving it then asks UPLOADS_OWNER_REVIEW_CONFIRM_TEXT once and is a Decision with the user as the decider. Per request, never a switch: the decline rail stays on for everything else.
 *
 * Why: The screening called the user's own blood decals (request 929) a violation and declined them, with no way for them to judge them themselves short of turning screening off for everything.
 * Same for everyone: only the hub's dashboard can reopen or approve over the screening; no agent tool reaches it.
 * Applies to: upload_images, upload_audios, upload_videos (media batches the screening declined whole; a batch that inserts into Studio is filed again instead)
 * Learned from: 2026-12-05, the user via the orchestrator (request 929)
 */
export const UPLOADS_OWNER_REVIEW = true;

/** The one confirm before approving a request reopened over the screening (UPLOADS_OWNER_REVIEW). */
export const UPLOADS_OWNER_REVIEW_CONFIRM_TEXT = 'The screening called this a violation. Upload anyway?';

/** The red banner on a reopened request: the screening's verdict and why ({verdict}, {reason}) (UPLOADS_OWNER_REVIEW). */
export const UPLOADS_OWNER_REVIEW_BANNER_TEXT = 'The screening called this a {verdict} and declined it: {reason} Reopened for review.';

/**
 * Leave out only the flagged images.
 *
 * Why: One bad image should not block the other 49; the whole request is declined only when nothing would be left.
 * Same for everyone: one bad image never blocks the other 49.
 * v2: lib/assets/service.js:1315-1338
 * Was the rule uploads.autoDecide.splitViolations (a setting until 2026-12-04).
 */
export const UPLOADS_AUTO_DECIDE_SPLIT_VIOLATIONS = true;

/**
 * Upload the clear images of a batch at once.
 *
 * Why: the user (batch 8, 2026-12-05): pass ones go, the rest stay queued. Images the screening called clear one by one upload as soon as it has spoken (under the setting uploads.autoUpload.images); flagged and unscreened ones wait for a person. Image batches only; a pass, product or badge waits whole.
 * Same for everyone: a clear image needs no person while clear images are approved without asking; turning that setting off holds them all.
 * Applies to: upload_images
 */
export const UPLOADS_UPLOAD_CLEAR_AT_ONCE = true;

/**
 * What happens on a caution verdict.
 *
 * Why: Caution exists for judgement calls, so it always goes to a person.
 * Same for everyone: a caution verdict is a judgement call, so a person always decides.
 * v2: lib/assets/service.js:1293-1294 (hard-coded)
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Was the rule uploads.autoDecide.caution (a setting until 2026-12-04).
 * Doc-only: always: src/features/uploads/service.js sends a caution verdict to a person.
 */
export const UPLOADS_AUTO_DECIDE_CAUTION = 'human';

/**
 * A file that was uploaded before.
 *
 * Why: The card warns "already uploaded as …" so an accidental second copy is noticed; it does not block.
 * Same for everyone: a re-upload is worth a warning, never a block.
 * v2: lib/assets/service.js:278-282; lib/assets/requests.js:279-300
 * Was the rule uploads.ledger.duplicateContent (a setting until 2026-12-04).
 */
export const UPLOADS_LEDGER_DUPLICATE_CONTENT = 'warn';

/**
 * Fix dark edges on transparent PNGs.
 *
 * Why: Bleeding colour into transparent pixels stops dark fringes when Roblox scales UI art; the preview shows exactly what uploads.
 * Same for everyone: dark fringes on scaled UI art are never wanted.
 * v2: lib/assets/service.js:43,309-349 (assets.bleedImages)
 * Applies to: upload_images, upload_game_passes, upload_products, update_game_passes, update_products, upload_badges
 * Was the rule uploads.images.bleedAlpha (a setting until 2026-12-04).
 * Doc-only: always on: src/features/uploads/service.js bleeds every PNG headed for Roblox.
 */
export const UPLOADS_IMAGES_BLEED_ALPHA = true;

/**
 * Stamp the model name on every description.
 *
 * Why: Discloses that an automation made the asset; agents cannot forge, double or remove it.
 * Same for everyone: the disclosure that automation made an asset is always on, and agents can't remove it.
 * v2: lib/assets/attribution.js:24-28
 * Applies to: upload_images, upload_audios, upload_videos, upload_models, upload_meshes, upload_game_passes, upload_products, update_game_passes, update_products, upload_badges, update_badges
 * Was the rule uploads.attribution.enabled (a setting until 2026-12-04).
 */
export const UPLOADS_ATTRIBUTION_ENABLED = true;

/**
 * What agents do with declined items.
 *
 * Why: Agents fix each declined or flagged item for its stated reason and upload it again themselves, never unchanged.
 * Same for everyone: every re-upload waits for approval again, so agents fixing declined items themselves is always safe.
 * v2: lib/assets/service.js:955-956,1226,1252
 * Only told to agents; the gateway does not enforce it.
 * Applies to: upload_images, upload_audios, upload_videos, upload_models, upload_meshes, upload_game_passes, upload_products, update_game_passes, update_products, upload_badges, update_badges, asset_request_status
 * Agents are told: UPLOADS_ON_DECLINE_AGENT_ACTION_TEXT.
 * Was the rule uploads.onDecline.agentAction (a setting until 2026-12-04).
 * Doc-only: the only value: src/features/uploads/service.js tells agents to fix each item and upload it again.
 */
export const UPLOADS_ON_DECLINE_AGENT_ACTION = 'selfFix';

/**
 * What agents are told when UPLOADS_ON_DECLINE_AGENT_ACTION acts; {placeholders} are filled in at runtime.
 * Was the agentText of the rule uploads.onDecline.agentAction.
 */
export const UPLOADS_ON_DECLINE_AGENT_ACTION_TEXT = 'Fix it yourself: edit each declined item to address its reason, then upload again in a new request without asking the user first. Never resend an item unchanged.';

// ------------------------------------------------------------ open_cloud_invoke (src/features/uploads/openCloud.js)

/**
 * open_cloud_invoke never makes what the approval-queued upload tools make: these Open Cloud calls are refused (the rest go through Studio's sign-in, the only way open_cloud_invoke signs), naming the gateway tool to use instead.
 *
 * Why: the user's standing rule is that every upload waits for their approval. Studio's own open_cloud_invoke can send files and create or change assets, developer products, game passes, badges and place versions directly, with no card, so the gateway refuses those shapes. One entry per endpoint family: method list, path pattern (without the query) and the tool to name; adding a family is one entry.
 * v2: none (v2 forwarded open_cloud_invoke untouched)
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Learned from: 2026-12-05, the Generic Open Cloud key design (orchestrator: "go with A and A")
 * Applies to: open_cloud_invoke
 */
export const UPLOADS_OPEN_CLOUD_GATED = Object.freeze([
  Object.freeze({ family: 'assets', methods: Object.freeze(['POST']), path: '^/assets/v1/assets/?$', tool: 'by-asset-type' }),
  Object.freeze({ family: 'asset updates', methods: Object.freeze(['PATCH', 'PUT']), path: '^/assets/v1/assets/[^/]+/?$', tool: 'none' }),
  Object.freeze({ family: 'developer products', methods: Object.freeze(['POST']), path: 'developer-?products', tool: 'upload_products' }),
  Object.freeze({ family: 'developer products', methods: Object.freeze(['PATCH', 'PUT']), path: 'developer-?products', tool: 'update_products' }),
  Object.freeze({ family: 'game passes', methods: Object.freeze(['POST']), path: 'game-?passes', tool: 'upload_game_passes' }),
  Object.freeze({ family: 'game passes', methods: Object.freeze(['PATCH', 'PUT']), path: 'game-?passes', tool: 'update_game_passes' }),
  Object.freeze({ family: 'badges', methods: Object.freeze(['POST']), path: '/badges(/|$)', tool: 'upload_badges' }),
  Object.freeze({ family: 'badges', methods: Object.freeze(['PATCH', 'PUT']), path: '/badges(/|$)', tool: 'update_badges' }),
  Object.freeze({ family: 'place versions', methods: Object.freeze(['POST']), path: '/places/[^/]+/versions', tool: 'none' }),
]);

/**
 * What upload_videos answers: the gateway does not upload videos. The tool is not listed; a call gets this one line (and a Decision).
 *
 * Why: the user (2026-12-06): "I don't need anyone to upload videos, I do that manually, plus the API is broken."
 * Applies to: upload_videos, Keys (no Video slot), open_cloud_invoke (a Video asset names no tool)
 */
export const UPLOADS_VIDEOS_BY_HAND_TEXT = 'Videos are uploaded by hand: the gateway does not upload them.';

/** The gateway upload tool for each Assets API assetType, named when open_cloud_invoke is refused (UPLOADS_OPEN_CLOUD_GATED); 'none': it has none (videos: UPLOADS_VIDEOS_BY_HAND_TEXT). */
export const UPLOADS_OPEN_CLOUD_TOOL_FOR_ASSET_TYPE = Object.freeze({
  Decal: 'upload_images', Image: 'upload_images', Audio: 'upload_audios', Video: 'none',
  Model: 'upload_models', Mesh: 'upload_meshes', MeshPart: 'upload_meshes', Animation: 'upload_animations',
});

/**
 * What agents are told when UPLOADS_OPEN_CLOUD_GATED acts; {placeholders} are filled in at runtime.
 */
export const UPLOADS_OPEN_CLOUD_GATED_TEXT = "open_cloud_invoke can't {what}: on this gateway that goes through an approval card. {use}";

/**
 * open_cloud_invoke always goes to Studio and signs with Studio's sign-in; the gateway never signs it with a key. Each call that
 * changes something (or fails) is one Activity line: method, endpoint, outcome and who signed, never its body.
 *
 * Why: the user (2026-12-06): the Generic Open Cloud slot is gone ("open_cloud_invoke always signs with Studio's sign-in").
 * v2: none (v2 forwarded open_cloud_invoke untouched)
 * Applies to: open_cloud_invoke
 */
export const UPLOADS_OPEN_CLOUD_SIGNED_BY = "Studio's sign-in";

/**
 * How long an approved image waits at its one-time address for Studio's upload_image to fetch it (ms), when the Images slot is set to
 * Studio's sign-in (KEYS_STUDIO_SIGN_IN_OPTIONAL). Each file is served once, at an unguessable address on the hub's loopback port, then
 * forgotten; one never fetched is forgotten when this runs out.
 *
 * Why: Studio MCP's upload_image takes image URLs, not files. Two minutes covers Studio fetching a batch; nothing stays reachable after.
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Learned from: 2026-12-06, the user: Images may use Studio's sign-in, "still screened and approval-gated"
 * Applies to: upload_images
 */
export const UPLOADS_STUDIO_IMAGE_URL_TTL_MS = 120_000;

/** Bytes of randomness in a one-time image address (UPLOADS_STUDIO_IMAGE_URL_TTL_MS): unguessable. */
export const UPLOADS_STUDIO_IMAGE_TOKEN_BYTES = 32;

/** Longest wait for Studio's upload_image on one approved batch (ms): Studio fetches and uploads each image in turn. */
export const UPLOADS_STUDIO_IMAGE_TIMEOUT_MS = 300_000;

/** Why an Images request can't use Studio's sign-in; {placeholders} are filled in at runtime. */
export const UPLOADS_STUDIO_IMAGE_TEXT = Object.freeze({
  notHub: "Images are set to Studio's sign-in in Keys, and only a Studio on the hub PC ({hub}) can fetch the approved images from the gateway; this request's Studio is on '{machine}'. Upload from a hub Studio, or put a key in the Images slot.",
  noPort: "the gateway's own address isn't known yet, so Studio can't fetch the images; try again in a moment",
  noAnswer: "Studio's upload_image gave no asset id for this image",
  signer: "Studio's sign-in",
});

/**
 * A key whose owner is not the user who owns the place (an alt's key) creates image, audio, video, model, mesh and animation assets as its owner.
 *
 * Why: An Open Cloud key can only create assets as its own user (or a group that user manages), so creating them as the place's owner fails. The user wants an alt's key to upload for their games, so the asset is the alt's, and the card says so (signer, creator).
 * v2: none (v2 refused, ACCOUNTS_USER_PLACE_NEEDS_SAME_USER)
 * Platform fact (Studio, Roblox or the OS).
 * Learned from: 2026-12-05, alt-account keys (orchestrator: "The user wants an alt account's key used instead of their main one")
 * Applies to: upload_images, upload_audios, upload_videos, upload_models, upload_meshes, upload_animations
 */
export const UPLOADS_ALT_KEY_CREATES_AS_OWNER = true;

/**
 * The asset kinds (request types) an experience can't use when another user owns them, until that owner grants it "Use".
 *
 * Why: Roblox keeps audio, video, animations and models (when loaded at runtime) to their owner's experiences; images, decals and meshes are open use. An alt's upload of these needs a grant to the user's experience.
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: upload_audios, upload_videos, upload_animations, upload_models
 */
export const UPLOADS_ALT_KEY_GRANT_TYPES = Object.freeze(['Audios', 'Animations', 'Models']);

/** Open Cloud's asset permissions call that grants an experience "Use" of an asset (it can't be undone). */
export const UPLOADS_ALT_KEY_GRANT_URL = 'https://apis.roblox.com/asset-permissions-api/v1/assets/permissions';

/** The key scope that grant needs: [name, operation]. */
export const UPLOADS_ALT_KEY_GRANT_SCOPE = Object.freeze(['asset-permissions', 'write']);

/**
 * A game pass, product, badge or place request signed by a key whose owner is not the user who owns the place gets a warning on its card, never a refusal.
 *
 * Why: Those are made inside the experience, so the key's owner needs rights there; the gateway can't see collaborator rights, so it warns (the user's Q3 = A) and Roblox's own answer decides.
 * Learned from: 2026-12-05, alt-account keys (orchestrator: "Q3 = A")
 * Applies to: upload_game_passes, upload_products, upload_badges, update_game_passes, update_products, update_badges
 */
export const UPLOADS_ALT_KEY_WARN_EXPERIENCE = true;

/**
 * What a card's warning says about an alt's key; {placeholders} are filled in at runtime.
 */
export const UPLOADS_ALT_KEY_TEXT = Object.freeze({
  ungranted: "{owner} will own it, so {experience} can't use it until {owner} grants it on Creator Hub ({why}).",
  granted: "Grants {experience} use (can't be undone)",
  grantScope: 'its key lacks asset-permissions:write',
  experience: "The key's owner, {owner}, is not {creator}, who owns {experience}: Roblox refuses this unless {owner} has rights in that experience.",
});

/** Keep a key owner's or creator's Roblox name for the approval card (ms); the card is read often and names rarely change. */
export const UPLOADS_ALT_KEY_NAME_CACHE_MS = 3_600_000;
