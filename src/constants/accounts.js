// @ts-check
// Fixed values for accounts: constants nobody tunes, so the app does not show
// them (the user, 2026-12-04: "If you can't change the settings, we shouldn't show
// them"). The settings a person can change are in src/rules/catalog/accounts.js.
// Each constant says what it is, why it has this value and where it lived in
// v2. Conventions: README.md.

// ------------------------------------------------------------ accounts

/**
 * Which account uploads.
 *
 * Why: Exactly one account is active; whatever is active when you approve is who the upload is signed as.
 * v2: lib/assets/accounts.js:10-12,80-90
 * Applies to: Approvals, Accounts
 * Was the fixed rule accounts.activeScope.
 * Doc-only: the only mode: src/features/uploads/accounts.js keeps exactly one active account.
 */
export const ACCOUNTS_ACTIVE_SCOPE = 'oneActiveForAll';

/**
 * The first account added becomes active.
 *
 * Why: With one account there is nothing to choose.
 * v2: lib/assets/accounts.js:66,135,143
 * Was the fixed rule accounts.firstBecomesActive.
 */
export const ACCOUNTS_FIRST_BECOMES_ACTIVE = true;

/**
 * What a key can be marked for.
 *
 * Why: Open Cloud keys carry their own permissions, so each key is marked with the kinds of request it may sign ("place" = place downloads for test copies and Publish's read, "publish" = the window panel's Publish; split 2026-12-06, the user: a download-only fallback must never publish). No video: videos are uploaded by hand (UPLOADS_VIDEOS_BY_HAND_TEXT).
 * v2: lib/assets/accounts.js:21-32
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule accounts.keys.uses.
 */
export const ACCOUNTS_KEYS_USES = Object.freeze(['image', 'audio', 'model', 'animation', 'gamepass', 'product', 'badge', 'place', 'publish']);

/**
 * Which key signs a request: only the key in that use's slot. An empty slot signs nothing and the request is refused, saying why; nothing
 * falls through to another slot or key. (Place downloads alone may borrow a download-only key: TEST_COPIES_DOWNLOAD_FALLBACK_KEYS.)
 *
 * Why: the user (2026-12-06): the Generic Open Cloud slot is gone, and a key never lands anywhere by itself. It was ['scoped', 'generic'].
 * v2: lib/assets/accounts.js:149-155 (scoped, general, legacyApiKey)
 * Was the fixed rule accounts.keys.pickOrder.
 */
export const ACCOUNTS_KEYS_PICK_ORDER = Object.freeze(['scoped']);

/**
 * A blank secret field keeps the stored one.
 *
 * Why: Saving a form whose password fields were left empty must not wipe a key or cookie.
 * v2: lib/assets/accounts.js:92-130
 * Was the fixed rule accounts.blankKeepsSecret.
 */
export const ACCOUNTS_BLANK_KEEPS_SECRET = true;

/**
 * Strip quotes around pasted secrets.
 *
 * Why: Values copied from a .env file often arrive in quotes.
 * v2: lib/assets/accounts.js:107
 * Was the fixed rule accounts.stripPastedQuotes.
 */
export const ACCOUNTS_STRIP_PASTED_QUOTES = true;

// -------------------------------------------------------------- cookie

/**
 * Check who a cookie belongs to.
 *
 * Why: The account is labelled from Roblox (users/authenticated), not from a typed name, and a dead cookie is marked as such.
 * v2: lib/assets/service.js:1567-1577,1614-1622
 * Was the fixed rule accounts.cookie.verifyOnSave.
 */
export const ACCOUNTS_COOKIE_VERIFY_ON_SAVE = true;

/**
 * Browser identity on cookie calls.
 *
 * Why: Roblox rejects cookie calls from unusual user agents.
 * v2: lib/assets/roblox.js:252,273,317; lib/test-copies.js:148
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule accounts.cookie.userAgent.
 */
export const ACCOUNTS_COOKIE_USER_AGENT = 'Mozilla/5.0';

// ------------------------------------------------- added by the uploads feature (v3 build)

/**
 * Which kind of request each key use signs.
 *
 * Why: A request picks its key by kind: a key marked for that use first (ACCOUNTS_KEYS_PICK_ORDER).
 * v2: lib/assets/accounts.js:36-50 (USE_FOR_TYPE)
 */
export const ACCOUNTS_USE_FOR_TYPE = Object.freeze({
  Images: 'image', Audios: 'audio', Models: 'model', Meshes: 'model', Animations: 'animation',
  Gamepasses: 'gamepass', 'Gamepass edits': 'gamepass', Products: 'product', 'Product edits': 'product', Badges: 'badge', 'Badge edits': 'badge',
});

/**
 * Labels of the key uses, for the Accounts card.
 *
 * Why: The card names what each key may sign in words, not ids.
 * v2: lib/assets/accounts.js:24-33 (KEY_USES)
 */
export const ACCOUNTS_KEY_USE_LABELS = Object.freeze({
  image: 'Images', audio: 'Audio', model: 'Models', animation: 'Animations',
  gamepass: 'Gamepasses', product: 'Developer products', badge: 'Badges', place: 'Place downloads', publish: 'Publish',
});

/**
 * Account changes only from the hub's own dashboard.
 *
 * Why: Keys and cookies are full-account credentials; a paired device may view accounts but never add, replace or remove one.
 * v2: lib/request-guard.js:19-34 (account routes need the hub's dashboard token)
 * Safety rail: protects the Roblox account.
 * Agents are told: ACCOUNTS_CHANGE_ONLY_FROM_HUB_TEXT.
 */
export const ACCOUNTS_CHANGE_ONLY_FROM_HUB = true;

/**
 * What a caller is told when ACCOUNTS_CHANGE_ONLY_FROM_HUB acts.
 */
export const ACCOUNTS_CHANGE_ONLY_FROM_HUB_TEXT = 'Accounts can only be changed from the dashboard on the hub PC.';

/**
 * Secrets are never sent to the dashboard.
 *
 * Why: A stored key or cookie shows as "set 2 days ago" and can be replaced or tested, never read back (rebuild plan 3.3). This replaces v2's eye icon.
 * v2: lib/assets/service.js:1601-1616 (reveal routes, removed in v3)
 * Safety rail: protects the Roblox account.
 * Doc-only: always: no route answers a stored secret (src/features/uploads/accounts.js).
 */
export const ACCOUNTS_SECRETS_NEVER_SHOWN = true;

/**
 * Agents may add an Open Cloud key with set_key (the key goes in, never comes back out).
 *
 * Why: The user 2026-12-07 (onboarding Q3, answer A): an agent doing the setup can add the key the person gives it. The key is input only: no tool result, Activity line or page shows it (ACCOUNTS_SECRETS_NEVER_SHOWN); each add is an Activity line naming set_key, and the key shows on the Keys page like any other. Off: set_key refuses and only the Keys page adds keys.
 * v2: none (v2 had no key tool)
 * Safety rail: protects the Roblox account.
 */
export const KEYS_AGENTS_MAY_ADD = true;

// ------------------------------------------- settings cut on 2026-12-04
// The user: "If everyone would have it on, or everyone would have it off, it
// isn't a setting." Each of these was an editable rule until then.

/**
 * Where keys and cookies are stored.
 *
 * Why: Keys and session cookies are full-account credentials, so they live in the OS credential store (Keychain, Windows Credential Manager) rather than a JSON file.
 * Same for everyone: keys and cookies always live in the OS credential store; plaintext is never wanted.
 * v2: lib/assets/accounts.js:71-74 (plaintext JSON accounts.json, mode 0600)
 * Learned from: 2026-12-04 The one deliberate security change approved for v3; v2 kept them in plaintext accounts.json (mode 0600, which Windows ignores).
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Was the rule secrets.store (a setting until 2026-12-04).
 */
export const SECRETS_STORE = 'osKeychain';

/**
 * Allow a .ROBLOSECURITY cookie.
 *
 * Why: Badge icons and cookie place downloads need it, but a cookie is the whole account, so it can be refused outright.
 * Same for everyone: a person who does not want a cookie used simply does not add one.
 * v2: lib/assets/service.js:202,654; lib/test-copies.js:147
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: upload_badges, open_test_copy, run_playtest, Accounts
 * Was the rule accounts.cookie.allowed (a setting until 2026-12-04).
 */
export const ACCOUNTS_COOKIE_ALLOWED = true;

// ------------------------------------------------------------ the Keys tab
// One home for every secret the gateway uses (the user, 2026-12-05: "We need a
// keys tab"). Values are never shown (ACCOUNTS_SECRETS_NEVER_SHOWN).

/**
 * Open Cloud key introspection: what an API key may do, and whose it is.
 *
 * Why: "Check permissions" shows each key's real permissions (green chips) instead of what someone remembers ticking on the Creator Dashboard.
 * v2: none: v2 showed only "Saved · N characters"
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: Keys (POST /api/keys/:id/check)
 */
export const KEYS_INTROSPECT_URL = 'https://apis.roblox.com/api-keys/v1/introspect';

/**
 * Longest wait for a key check (ms).
 *
 * Why: Roblox answers introspection in well under a second; fifteen seconds covers a slow line without leaving the button spinning.
 * v2: none
 * Applies to: Keys (POST /api/keys/:id/check)
 */
export const KEYS_CHECK_TIMEOUT_MS = 15_000;

/**
 * The Open Cloud permissions each slot's key needs (scope name and operation, as introspection names them): GET /api/keys slots[].needs,
 * the key cards' "missing <scope>" chips, and the slot pickers' warnings all read this one list.
 *
 * Why: A key in a slot but missing its permission fails only when an upload is approved; the Keys tab warns before the pick and flags the slot after.
 * v2: none
 * Platform fact (Studio, Roblox or the OS): Roblox's scopes reference (create.roblox.com/docs/cloud/reference/scopes, read 2026-12-06):
 * POST /assets/v1/assets is asset:write and reading the asset back asset:read; game passes game-pass:read/write; developer products
 * developer-product:read/write; POST /legacy-badges/v1/universes/{id}/badges (and its PATCH) legacy-universe.badge:manage-and-spend-robux;
 * GET /asset-delivery-api/v1/assetId/{id} legacy-asset:manage; POST /universes/v1/{u}/places/{p}/versions universe-places:write.
 * Animations go up through the same Assets API as .rbxm (assetType Animation, model/x-rbxm; create.roblox.com/docs/cloud/guides/usage-assets,
 * read 2026-12-08), so their key needs asset:read and asset:write; on Studio's sign-in (the default) they take no key.
 * Applies to: Keys
 */
export const KEYS_SCOPES_FOR_USE = Object.freeze({
  image: [['asset', 'read'], ['asset', 'write']],
  audio: [['asset', 'read'], ['asset', 'write']],
  model: [['asset', 'read'], ['asset', 'write']],
  animation: [['asset', 'read'], ['asset', 'write']],
  gamepass: [['game-pass', 'read'], ['game-pass', 'write']],
  product: [['developer-product', 'read'], ['developer-product', 'write']],
  badge: [['legacy-universe.badge', 'manage-and-spend-robux']],
  place: [['legacy-asset', 'manage']],
  publish: [['universe-places', 'write']],
});

/**
 * The slots whose key also grants the place's experience "Use" of what it uploads when the key is an alt's (UPLOADS_ALT_KEY_GRANT_TYPES):
 * GET /api/keys slots[].grantNeeds is UPLOADS_ALT_KEY_GRANT_SCOPE on these. Lacking it, the upload still goes; the card says the owner must grant it.
 *
 * Why: the user (2026-12-06): show the grant's scope under the slots that need it, apart from the scopes every upload needs.
 * Platform fact (Studio, Roblox or the OS): PATCH /asset-permissions-api/v1/assets/permissions is asset-permissions:write.
 * Applies to: Keys
 */
export const KEYS_GRANT_USES = Object.freeze(['audio', 'model']);

/**
 * The gateway's own secrets the Keys tab lists, read-only: the secret's name (or, ending in '.', its prefix) and what it is.
 *
 * Why: the user wants one place that shows every secret; these are made and rotated by the gateway itself, so they show only what they are and when they were set.
 * v2: none
 * Applies to: Keys
 */
export const KEYS_GATEWAY_SECRETS = Object.freeze([
  { name: 'gateway.adminToken', what: 'Dashboard key for this PC' },
  { name: 'gateway.hubCertKey', what: 'Hub certificate key' },
  { name: 'devices.token.', what: 'Paired device' },
  { name: 'transfer:relayToken', what: 'Model transfer relay' },
  { name: 'device.pairing', what: 'Pairing with the hub' },
]);

/**
 * The Keys slot picker's value for "Studio's sign-in" (POST /api/keys/uses/:use {keyId: 'studio'}; GET /api/keys slots[].studio).
 *
 * Why: the user's rule (2026-12-05): never use the Roblox Studio MCP's own upload tools unless that asset type's slot is set to Studio's sign-in;
 * a slot with a key uses the key, a slot with nothing refuses. Only the uses in KEYS_STUDIO_SIGN_IN_USES (fixed) and KEYS_STUDIO_SIGN_IN_OPTIONAL
 * (a choice) may take it; an agent calling Studio's own upload_image is still refused whatever the slots say (TOOLS_SHADOWED), so the approval gate stays on.
 * Learned from: 2026-12-05, the user's answer 3 (orchestrator)
 * Applies to: Keys, upload_animations, upload_images
 */
export const KEYS_STUDIO_SIGN_IN = 'studio';

/**
 * A key whose upload or place download Roblox refused with 403 "User is moderated" is held: nothing signs with it (no upload, no
 * open_cloud_invoke, no place download) until a person lifts the hold (Clear hold on its Keys card, POST /api/keys/:id/clear-hold). Never on
 * a timer, and never because a check of the key succeeds (KEYS_HOLD_CLEARS_ON_CHECK). Its slots stay on it, refused: never another key
 * or Studio's sign-in instead. Place downloads alone may borrow a download-only key (TEST_COPIES_DOWNLOAD_FALLBACK_KEYS); Publish never does.
 *
 * Why: Roblox moderated the account behind one key mid-upload (request 932, 2026-12-05 23:12Z: 7 of 10 went up, 3 got 403). Each further
 * upload with it can only fail, or add to that account's moderation record; only its owner can clear the notice on roblox.com.
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Learned from: 2026-12-05, request 932 (orchestrator, urgent)
 * Applies to: every upload tool, open_cloud_invoke, Keys
 */
export const KEYS_HOLD_MODERATED = true;

/** The words in Roblox's 403 that mean the key's account is moderated (KEYS_HOLD_MODERATED), matched without case. */
export const KEYS_MODERATED_MATCH = 'User is moderated';

/**
 * A person may put a key on hold by hand from Keys (Hold on its card, POST /api/keys/:id/hold {reason?}): it then works exactly like a
 * KEYS_HOLD_MODERATED hold (nothing signs with it, its slots refuse, Place downloads borrow a download-only key, and only Clear hold
 * lifts it), but is marked source 'manual' so the card can say "On hold (you)" rather than "Account moderated". Refusals say this.
 * {label} is the key's, {reason} the person's words (or nothing).
 *
 * Why: the user (2026-12-06): "let me add holds myself".
 * Learned from: 2026-12-06, the user via the orchestrator
 * Applies to: Keys, every upload tool, Publish, place downloads
 */
export const KEYS_MANUAL_HOLD_TEXT = "the key '{label}' is on hold (put on hold in Keys{reason}), so nothing signs with it until the hold is cleared on the key in Keys (Clear hold)";

/** What a held key's uploads and calls are refused with (KEYS_HOLD_MODERATED); {label} is the key's. */
export const KEYS_MODERATED_TEXT = "the Roblox account behind the key '{label}' is moderated, so nothing signs with it until its owner says the moderation is over and the hold is cleared on the key in Keys (Clear hold)";

/**
 * A held key (KEYS_HOLD_MODERATED, or held by hand) holds the Roblox account behind it (its owner in the key's last check), not only
 * the key: nothing goes up as that account by any route. Another key of the same account signs nothing (its slots refuse), Studio's
 * sign-in uploads (Animations, and Images on Studio's sign-in) are refused when the Studio is signed in as it, inside the Studio's own
 * upload script too, and badge icons are refused when the cookie is its. Place downloads never borrow its keys. Lifted with the key's
 * hold (Clear hold), never otherwise. {who} is KEYS_HELD_ACCOUNT_WHO's, {userId} the account's, {label} the held key's.
 *
 * Why: the key hold covered only that one key; the account behind it could still be used through Studio's sign-in (an Animations slot
 * on Studio's sign-in uploads as whoever that Studio is signed in as) or the badge-icon cookie (the Jungle Base orchestrator,
 * 2026-12-09: an account one strike from a permanent ban, signed in to Studio, must get nothing).
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Learned from: 2026-12-09, the orchestrator (upload routing check)
 * Applies to: every upload tool, Publish, place downloads, Keys, asset_context
 */
export const KEYS_HELD_ACCOUNT_TEXT = "{who} is Roblox user {userId}, the account behind the held key '{label}', so nothing goes up as it (by any key, Studio's sign-in or the cookie) until that key's hold is cleared in Keys (Clear hold)";

/** Who KEYS_HELD_ACCOUNT_TEXT names: another key of the held account ({label} is that key's), the Studio's signed-in account, or the cookie's. */
export const KEYS_HELD_ACCOUNT_WHO = Object.freeze({ key: "the key '{label}''s account", studio: "this Studio's signed-in account", cookie: "the .ROBLOSECURITY cookie's account" });

/**
 * Whether a key check that succeeds (Refresh) lifts a KEYS_HOLD_MODERATED hold. Off: Roblox still accepts a moderated account's key in a
 * check, so a check says nothing about the ban; only a person clears it.
 *
 * Why: an upload account was banned for 3 days on 2026-12-05; a Refresh (or the automatic first check) would have let uploads sign with it again.
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Learned from: 2026-12-05, an upload account's ban (orchestrator: "don't auto-clear it on a timer", held until it is said to be cleared)
 * Applies to: Keys
 */
export const KEYS_HOLD_CLEARS_ON_CHECK = false;

/** What the Keys slot picker calls Studio's sign-in (KEYS_STUDIO_SIGN_IN). */
export const KEYS_STUDIO_SIGN_IN_LABEL = "Studio's sign-in";

/**
 * The upload uses that go only through Studio's sign-in: their slot shows KEYS_STUDIO_SIGN_IN, fixed, and takes no key. None now.
 *
 * Why: Animations were here until 2026-12-08: Open Cloud's Assets API now takes them as .rbxm, so their slot takes a key too
 * (KEYS_STUDIO_SIGN_IN_OPTIONAL), and a group-owned key uploads them as that group with no Studio account in the group.
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: Keys, upload_animations
 */
export const KEYS_STUDIO_SIGN_IN_USES = /** @type {readonly string[]} */ (Object.freeze([]));

/**
 * The slots on Studio's sign-in until a key is picked for them: a fresh install starts them there, and an existing one is moved
 * there once (keys.json notes it in "defaults"), so nothing changes until someone picks a key.
 *
 * Why: Animations always went through Studio's sign-in (AssetService:CreateAssetAsync); when their slot began to take a key
 * (2026-12-08), it had to keep doing that until a key is chosen.
 * Applies to: Keys, upload_animations
 */
export const KEYS_STUDIO_SIGN_IN_DEFAULT_USES = Object.freeze(['animation']);

/**
 * The uses whose slot may be set to Studio's sign-in instead of a key (KEYS_STUDIO_SIGN_IN), as a choice beside the keys.
 *
 * Why: Images: Studio MCP's upload_image uploads from a URL as the Studio's signed-in user, so an approved image can go up with no key
 * (UPLOADS_STUDIO_IMAGE_URL_TTL_MS); still screened and approval-gated. Place downloads and Publish are left out
 * (KEYS_STUDIO_SIGN_IN_TEXT.place, .publish): Studio can do neither without a dialog, a window or a save.
 * Platform fact (Studio, Roblox or the OS).
 * Animations: upload_animations' AssetService:CreateAssetAsync in the Studio, as its signed-in user or a group it is in; a key
 * instead uploads them through Open Cloud (the Studio only serializes them).
 * Learned from: 2026-12-06, the user: "Studio's sign-in only where it truly works"
 * Applies to: Keys, upload_images, upload_animations
 */
export const KEYS_STUDIO_SIGN_IN_OPTIONAL = Object.freeze(['image', 'animation']);

/** Why a key can't go in a Studio-only slot (KEYS_STUDIO_SIGN_IN_USES), or Studio's sign-in in a key slot; {label} is the use's. place and publish say why those two can't (GET /api/keys slots[].studioWhy). */
export const KEYS_STUDIO_SIGN_IN_TEXT = Object.freeze({
  onlyStudio: "{label} upload only through Studio's sign-in: the gateway makes them inside the Studio, so no key signs them.",
  noStudio: "Studio has no upload tool for {label}, so its slot takes a key, or nothing (uploads are then refused).",
  place: "Studio can't hand over a place file by itself: getting one means opening the place in a window (which takes focus) or saving it out through a dialog, so place downloads take a key (or the cookie).",
  publish: "Studio publishes only through its Publish dialog, in the window, so Publish takes a key.",
});
