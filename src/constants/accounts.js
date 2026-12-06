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
 * Why: Open Cloud keys carry their own permissions, so each key is marked with the kinds of request it may sign ("place" = test-copy downloads).
 * v2: lib/assets/accounts.js:21-32
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule accounts.keys.uses.
 */
export const ACCOUNTS_KEYS_USES = Object.freeze(['image', 'audio', 'video', 'model', 'animation', 'gamepass', 'product', 'badge', 'place']);

/**
 * Which key signs a request.
 *
 * Why: One slot per job (the user): the key in that use's slot, else none (the upload is refused, saying why). No other key signs; the Generic
 * Open Cloud slot that once covered the gaps is gone (KEYS_GENERIC_SLOT, the user 2026-12-05), and a key in no slot signs nothing.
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
  Images: 'image', Audios: 'audio', Videos: 'video', Models: 'model', Meshes: 'model', Animations: 'animation',
  Gamepasses: 'gamepass', 'Gamepass edits': 'gamepass', Products: 'product', 'Product edits': 'product', Badges: 'badge', 'Badge edits': 'badge',
});

/**
 * Labels of the key uses, for the Accounts card.
 *
 * Why: The card names what each key may sign in words, not ids.
 * v2: lib/assets/accounts.js:24-33 (KEY_USES)
 */
export const ACCOUNTS_KEY_USE_LABELS = Object.freeze({
  image: 'Images', audio: 'Audio', video: 'Video', model: 'Models', animation: 'Animations',
  gamepass: 'Gamepasses', product: 'Developer products', badge: 'Badges', place: 'Place downloads',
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

// ------------------------------------------- settings cut on 2026-12-04
// the user: "If everyone would have it on, or everyone would have it off, it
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
 * The Open Cloud permissions each use of a key needs (scope name and operation, as introspection names them).
 *
 * Why: A key marked for an upload kind but missing its permission fails only when an upload is approved; the Keys tab shows the missing one as a grey chip first.
 * v2: none
 * Platform fact (Studio, Roblox or the OS): Roblox's scopes reference (create.roblox.com/docs/cloud/reference/scopes): asset uploads need asset write (and read for the operation), game passes game-pass write, developer products developer-product write, badges legacy-universe.badge write, place downloads legacy-asset manage, publishing universe-places write.
 * Applies to: Keys
 */
export const KEYS_SCOPES_FOR_USE = Object.freeze({
  image: [['asset', 'read'], ['asset', 'write']],
  audio: [['asset', 'read'], ['asset', 'write']],
  video: [['asset', 'read'], ['asset', 'write']],
  model: [['asset', 'read'], ['asset', 'write']],
  animation: [['asset', 'read'], ['asset', 'write']],
  gamepass: [['game-pass', 'write']],
  product: [['developer-product', 'write']],
  badge: [['legacy-universe.badge', 'write']],
  place: [['legacy-asset', 'manage'], ['universe-places', 'write']],
});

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
 * The Keys tab's Generic Open Cloud slot: a key pinned to it signs agents' Open Cloud calls (open_cloud_invoke) and every upload whose own slot is empty; empty, those Open Cloud calls keep Studio's own sign-in.
 *
 * Why: the user (2026-12-05): "we can just have a generic Open Cloud key option that you can drag into each of the things we'd use keys for". Order for every use: its own slot, then this one, then (non-upload Open Cloud calls only) Studio's sign-in (ACCOUNTS_KEYS_PICK_ORDER).
 * v2: none
 * Applies to: Keys, open_cloud_invoke
 */
export const KEYS_GENERIC_USE = 'openCloud';

/**
 * Whether the Keys tab has the Generic Open Cloud slot (KEYS_GENERIC_USE). Off: open_cloud_invoke always signs with Studio's sign-in (its
 * upload gate, UPLOADS_OPEN_CLOUD_GATED, and the Activity line per write stay), an empty upload slot refuses with no fall-through, and a key
 * stored in the Generic slot is taken out of it at start (Activity says so) and signs nothing until it is dropped on a slot.
 *
 * Why: the user (2026-12-05) had the row removed: one key per slot, nothing signing in the gaps.
 * Learned from: 2026-12-05, the user's Keys screenshot (orchestrator)
 * Applies to: Keys, open_cloud_invoke, every upload tool
 */
export const KEYS_GENERIC_SLOT = false;

/**
 * A key in no slot goes into the Generic Open Cloud slot when that slot is empty: v2's "marked for everything" key and the first key added.
 * Off with KEYS_GENERIC_SLOT (the user 2026-12-05): a new key lands in no slot by itself.
 *
 * Why: Only a slot's key signs (ACCOUNTS_KEYS_PICK_ORDER), so a key in no slot would sign nothing; this keeps the keys carried from v2 and a first pasted key working, and shows it where the user can drag it out.
 * v2: lib/assets/accounts.js:149-155 (the general key)
 * Applies to: Keys, uploads
 */
export const KEYS_UNSLOTTED_KEY_FILLS_GENERIC = false;

/**
 * The generic slot's name in the Keys tab.
 *
 * Why: the user's words for it.
 * v2: none
 * Applies to: Keys
 */
export const KEYS_GENERIC_LABEL = 'Generic Open Cloud';

/**
 * The Keys slot picker's value for "Studio's sign-in" (POST /api/keys/slots/:use {keyId: 'studio'}; GET /api/keys slots[].studio).
 *
 * Why: the user's rule (2026-12-05): never use the Roblox Studio MCP's own upload tools unless that asset type's slot is set to Studio's sign-in;
 * a slot with a key uses the key, a slot with nothing refuses. Only the uses in KEYS_STUDIO_SIGN_IN_USES may take it, since Studio has no
 * upload tool for the rest; an agent calling Studio's own upload_image is refused whatever the slots say (TOOLS_SHADOWED), so the approval gate stays on.
 * Learned from: 2026-12-05, the user's answer 3 (orchestrator)
 * Applies to: Keys, upload_animations, upload_image
 */
export const KEYS_STUDIO_SIGN_IN = 'studio';

/**
 * A key whose upload or place download Roblox refused with 403 "User is moderated" is held: nothing signs with it (no upload, no
 * open_cloud_invoke, no place download) until a person lifts the hold (Clear hold on its Keys card, POST /api/keys/:id/clear-hold). Never on
 * a timer, and never because a check of the key succeeds (KEYS_HOLD_CLEARS_ON_CHECK). Its slots stay on it, refused: never the Generic key
 * or Studio's sign-in instead. Place downloads alone may fall back (TEST_COPIES_DOWNLOAD_FALLBACK_KEYS).
 *
 * Why: Roblox moderated the account behind mainaccount' key mid-upload (request 932, 2026-12-05 23:12Z: 7 of 10 went up, 3 got 403). Each further
 * upload with it can only fail, or add to that account's moderation record; only its owner can clear the notice on roblox.com.
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Learned from: 2026-12-05, request 932 (orchestrator, urgent)
 * Applies to: every upload tool, open_cloud_invoke, Keys
 */
export const KEYS_HOLD_MODERATED = true;

/** The words in Roblox's 403 that mean the key's account is moderated (KEYS_HOLD_MODERATED), matched without case. */
export const KEYS_MODERATED_MATCH = 'User is moderated';

/** What a held key's uploads and calls are refused with (KEYS_HOLD_MODERATED); {label} is the key's. */
export const KEYS_MODERATED_TEXT = "the Roblox account behind the key '{label}' is moderated, so nothing signs with it until its owner says the moderation is over and the hold is cleared on the key in Keys (Clear hold)";

/**
 * Whether a key check that succeeds (Refresh) lifts a KEYS_HOLD_MODERATED hold. Off: Roblox still accepts a moderated account's key in a
 * check, so a check says nothing about the ban; only a person clears it.
 *
 * Why: mainaccount was banned for 3 days on 2026-12-05; a Refresh (or the automatic first check) would have let uploads sign with it again.
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Learned from: 2026-12-05, the mainaccount ban (orchestrator: "don't auto-clear it on a timer", held until it is said to be cleared)
 * Applies to: Keys
 */
export const KEYS_HOLD_CLEARS_ON_CHECK = false;

/** What the Keys slot picker calls Studio's sign-in (KEYS_STUDIO_SIGN_IN). */
export const KEYS_STUDIO_SIGN_IN_LABEL = "Studio's sign-in";

/**
 * The upload uses that go only through Studio's sign-in: their slot shows KEYS_STUDIO_SIGN_IN, fixed, and takes no key.
 *
 * Why: upload_animations turns KeyframeSequences that live in the Studio into Animation assets with AssetService:CreateAssetAsync, as the
 * Studio's signed-in user (or a group); no key ever signed them, though the slot used to take one.
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: Keys, upload_animations
 */
export const KEYS_STUDIO_SIGN_IN_USES = Object.freeze(['animation']);

/** Why a key can't go in a Studio-only slot (KEYS_STUDIO_SIGN_IN_USES), or Studio's sign-in in a key slot; {label} is the use's. */
export const KEYS_STUDIO_SIGN_IN_TEXT = Object.freeze({
  onlyStudio: "{label} upload only through Studio's sign-in: the gateway makes them inside the Studio, so no key signs them.",
  noStudio: "Studio has no upload tool for {label}, so its slot takes a key, or nothing (uploads are then refused).",
});

/**
 * An approved upload an alt's key made (audio, video, animation or model) is granted "Use" in the place's experience, always: there is no
 * switch (the Keys tab's "Let my game use what an alt uploads" row is gone, and keys.json no longer keeps options).
 *
 * Why: the user chose it on (his answer 4 = A): an alt's audio, video, animation or model is useless in his game until it is granted. Then he had
 * the switch removed (2026-12-05). The grant can't be undone, so the approval card says so ("Grants <game> use (can't be undone)",
 * UPLOADS_ALT_KEY_TEXT.granted), and it happens only when he approves.
 * Learned from: 2026-12-05, alt-account keys (the user's answer 4 = A; his Keys screenshot: the row removed)
 * Applies to: uploads
 */
export const KEYS_AUTO_GRANT = true;
