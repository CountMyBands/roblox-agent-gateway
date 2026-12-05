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
 * Why: A key marked for that kind of request first, then a key marked for everything, then the old single key.
 * v2: lib/assets/accounts.js:149-155
 * Was the fixed rule accounts.keys.pickOrder.
 */
export const ACCOUNTS_KEYS_PICK_ORDER = Object.freeze(['scoped', 'general', 'legacyApiKey']);

/**
 * A user's place needs that user's key.
 *
 * Why: An Open Cloud key can only publish as its own user, so a user-owned place is refused while another user is active.
 * v2: lib/assets/service.js:203-205
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule accounts.userPlaceNeedsSameUser.
 */
export const ACCOUNTS_USER_PLACE_NEEDS_SAME_USER = true;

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
