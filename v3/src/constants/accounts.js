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
