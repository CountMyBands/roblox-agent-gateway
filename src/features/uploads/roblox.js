// @ts-check
// Every Roblox call the uploads feature makes, behind an injectable fetch so
// tests never reach Roblox. The write paths are v2's (same endpoints, same
// multipart shapes, same operation polling). The read paths only enrich an
// approval card, so they fail soft: a card must still render when a lookup
// times out. v2: lib/assets/roblox.js.
import crypto from 'node:crypto';
import path from 'node:path';
import { mimeFor } from './media.js';
import {
  UPLOADS_MONETIZATION_EXISTING_NAME_PAGE_SIZE,
  UPLOADS_ALT_KEY_GRANT_URL, UPLOADS_ROBLOX_BADGE_ICON_TIMEOUT_MS, UPLOADS_ROBLOX_CALL_TIMEOUT_MS, UPLOADS_ROBLOX_CSRF_RETRIES, UPLOADS_ROBLOX_CSRF_TIMEOUT_MS,
  UPLOADS_ROBLOX_ERROR_DETAIL_CHARS, UPLOADS_ROBLOX_GAME_ICON_SIZE, UPLOADS_ROBLOX_HEADSHOT_CACHE_MS, UPLOADS_ROBLOX_HEADSHOT_RETRY_MS,
  UPLOADS_ROBLOX_HEADSHOT_SIZE, UPLOADS_ROBLOX_ICON_ERROR_DETAIL_CHARS, UPLOADS_ROBLOX_LOOKUP_TIMEOUT_MS, UPLOADS_ROBLOX_POLL_MS,
  UPLOADS_ROBLOX_POLL_TIMEOUT_MS, UPLOADS_ROBLOX_UPLOAD_TIMEOUT_MS, UPLOADS_ROBLOX_WHO_AM_I_TIMEOUT_MS,
} from '../../constants/uploads.js';
import { ACCOUNTS_COOKIE_USER_AGENT } from '../../constants/accounts.js';
import { sleep as realSleep } from '../../core/sleep.js';

const ASSETS_URL = 'https://apis.roblox.com/assets/v1/assets';
const OPERATION_URL = 'https://apis.roblox.com/assets/v1';
const GAMEPASS_URL = (/** @type {*} */ universeId) => `https://apis.roblox.com/game-passes/v1/universes/${universeId}/game-passes`;
const PRODUCT_URL = (/** @type {*} */ universeId) => `https://apis.roblox.com/developer-products/v2/universes/${universeId}/developer-products`;
const BADGE_CREATE_URL = (/** @type {*} */ universeId) => `https://apis.roblox.com/legacy-badges/v1/universes/${universeId}/badges`;
const BADGE_PATCH_URL = (/** @type {*} */ badgeId) => `https://apis.roblox.com/legacy-badges/v1/badges/${badgeId}`;
const BADGE_QUOTA_URL = (/** @type {*} */ universeId) => `https://badges.roblox.com/v1/universes/${universeId}/free-badges-quota`;
const BADGE_METADATA_URL = 'https://badges.roblox.com/v1/badges/metadata';
const BADGE_ICON_URL = (/** @type {*} */ badgeId) => `https://publish.roblox.com/v1/badges/${badgeId}/icon`;
const CSRF_URL = 'https://auth.roblox.com/v2/logout';
const WHO_AM_I_URL = 'https://users.roblox.com/v1/users/authenticated';
const FORBIDDEN = 403; // not-a-rule: HTTP status
const OK = 200; // not-a-rule: HTTP status
const GATEWAY_TIMEOUT = 504; // not-a-rule: HTTP status
const BOUNDARY_RANDOM_BYTES = 12; // not-a-rule: multipart boundary entropy, as v2

export class RobloxError extends Error {
  /** @param {string} message @param {number} status @param {*} body */
  constructor(message, status, body) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

/** @typedef {{name: string, filename?: string, contentType?: string, data: *}} Part */

/** @param {Part[]} parts */
export function multipart(parts) {
  const boundary = `----RbxAssetGateway${crypto.randomBytes(BOUNDARY_RANDOM_BYTES).toString('hex')}`;
  /** @type {Buffer[]} */
  const chunks = [];
  for (const part of parts) {
    let header = `--${boundary}\r\nContent-Disposition: form-data; name="${part.name}"`;
    if (part.filename) header += `; filename="${part.filename}"`;
    header += '\r\n';
    if (part.contentType) header += `Content-Type: ${part.contentType}\r\n`;
    chunks.push(Buffer.from(`${header}\r\n`, 'utf8'));
    chunks.push(Buffer.isBuffer(part.data) ? part.data : Buffer.from(String(part.data), 'utf8'));
    chunks.push(Buffer.from('\r\n', 'utf8'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));
  return { body: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` };
}

/** @param {*} response */
async function readBody(response) {
  const text = await response.text();
  try { return { text, json: JSON.parse(text) }; } catch { return { text, json: null }; }
}

/** Node reports every network failure as a bare "fetch failed"; fold the cause in. @param {*} error @param {string} url @param {string} method */
function networkError(error, url, method) {
  if (!(error instanceof TypeError)) return error;
  const cause = error.cause;
  const reasons = cause ? (Array.isArray(cause.errors) && cause.errors.length ? cause.errors : [cause]).map((c) => c?.message || c?.code || String(c)) : [];
  let target = url;
  try { const u = new URL(url); target = `${u.host}${u.pathname}`; } catch { /* keep the raw url */ }
  return new Error(`${method} ${target} failed: ${[...new Set(reasons)].join('; ') || error.message}`, { cause });
}

/**
 * @param {{fetch?: typeof fetch, sleep?: (ms: number) => Promise<void>, now?: () => number}} [deps]
 */
export function createRobloxClient({ fetch: doFetch = globalThis.fetch, sleep = realSleep, now = Date.now } = {}) {
  /** @param {string} url @param {{method?: string, headers?: Record<string, string>, body?: *, timeoutMs?: number}} [o] */
  async function call(url, { method = 'GET', headers = {}, body, timeoutMs = UPLOADS_ROBLOX_CALL_TIMEOUT_MS } = {}) {
    let response;
    let parsed;
    try {
      response = await doFetch(url, { method, headers, body, signal: AbortSignal.timeout(timeoutMs) });
      parsed = await readBody(response);
    } catch (error) {
      throw networkError(error, url, method);
    }
    if (!response.ok) {
      const detail = parsed.json?.message || parsed.json?.errors?.[0]?.message || parsed.text.slice(0, UPLOADS_ROBLOX_ERROR_DETAIL_CHARS);
      throw new RobloxError(`HTTP ${response.status} from ${new URL(url).pathname}: ${detail}`, response.status, parsed.json ?? parsed.text);
    }
    return parsed.json ?? parsed.text;
  }

  /** Read-only enrichment: never let a failure take down an approval card. @template T @param {Promise<T>} promise @returns {Promise<T|null>} */
  const soft = async (promise) => { try { return await promise; } catch { return null; } };
  const lookup = (/** @type {string} */ url, /** @type {Record<string, string>} */ headers = {}) => call(url, { headers, timeoutMs: UPLOADS_ROBLOX_LOOKUP_TIMEOUT_MS });
  const cookieHeaders = (/** @type {string} */ cookie) => ({ Cookie: `.ROBLOSECURITY=${cookie}`, 'User-Agent': ACCOUNTS_COOKIE_USER_AGENT, Accept: 'application/json' });

  /** @param {string} apiKey @param {string} operationPath @param {{onTick?: (attempt: number) => void}} [o] */
  async function pollOperation(apiKey, operationPath, { onTick } = {}) {
    const deadline = now() + UPLOADS_ROBLOX_POLL_TIMEOUT_MS;
    let attempt = 0;
    for (;;) {
      const data = await call(`${OPERATION_URL}/${operationPath}`, { headers: { 'x-api-key': apiKey } });
      if (data.done) {
        if (data.response?.assetId) return String(data.response.assetId);
        throw new RobloxError(`Upload finished without an asset id: ${JSON.stringify(data.error ?? data)}`, OK, data);
      }
      if (now() > deadline) throw new RobloxError(`Upload is still processing after ${Math.round(UPLOADS_ROBLOX_POLL_TIMEOUT_MS / 1000)}s (operation ${operationPath}).`, GATEWAY_TIMEOUT, null);
      attempt += 1;
      onTick?.(attempt);
      await sleep(UPLOADS_ROBLOX_POLL_MS);
    }
  }

  /** @param {{apiKey: string, assetType: string, displayName: string, description: string, creator: {type: string, id: string}, filePath: string, fileContent: Buffer, onTick?: (attempt: number) => void}} o */
  async function createAsset({ apiKey, assetType, displayName, description, creator, filePath, fileContent, onTick }) {
    const request = {
      assetType,
      displayName,
      description,
      creationContext: { creator: creator.type === 'group' ? { groupId: String(creator.id) } : { userId: String(creator.id) } },
    };
    const { body, contentType } = multipart([
      { name: 'request', contentType: 'application/json', data: JSON.stringify(request) },
      { name: 'fileContent', filename: path.basename(filePath), contentType: mimeFor(filePath), data: fileContent },
    ]);
    const started = await call(ASSETS_URL, { method: 'POST', headers: { 'x-api-key': apiKey, 'Content-Type': contentType }, body, timeoutMs: UPLOADS_ROBLOX_UPLOAD_TIMEOUT_MS });
    if (!started.path) throw new RobloxError(`Upload did not return an operation path: ${JSON.stringify(started)}`, OK, started);
    return pollOperation(apiKey, started.path, { onTick });
  }

  /**
   * onSale: on sale at once (the caller passes uploads.monetization.createOnSale).
   * @param {string} url @param {string} idField @param {{apiKey: string, name: string, description: string, price: number, onSale: boolean, iconPath?: string, iconContent?: Buffer}} o
   */
  async function createMonetization(url, idField, { apiKey, name, description, price, onSale, iconPath, iconContent }) {
    const { body, contentType } = multipart([
      { name: 'name', data: name },
      { name: 'description', data: description },
      { name: 'isForSale', data: String(onSale !== false) },
      { name: 'price', data: String(price) },
      ...(iconPath ? [{ name: 'file', filename: path.basename(iconPath), contentType: mimeFor(iconPath), data: iconContent }] : []),
    ]);
    const result = await call(url, { method: 'POST', headers: { 'x-api-key': apiKey, 'Content-Type': contentType, Accept: 'application/json' }, body });
    if (!result[idField]) throw new RobloxError(`No ${idField} in response: ${JSON.stringify(result)}`, OK, result);
    return String(result[idField]);
  }

  /** Only the fields sent change; Roblox answers with no body, so callers read the item back. @param {string} url @param {Record<string, *>} o */
  function updateMonetization(url, { apiKey, name, description, price, isForSale, iconPath, iconContent }) {
    const { body, contentType } = multipart([
      ...(name != null ? [{ name: 'name', data: name }] : []),
      ...(description != null ? [{ name: 'description', data: description }] : []),
      ...(price != null ? [{ name: 'price', data: String(price) }] : []),
      ...(isForSale != null ? [{ name: 'isForSale', data: String(isForSale) }] : []),
      ...(iconPath ? [{ name: 'imageFile', filename: path.basename(iconPath), contentType: mimeFor(iconPath), data: iconContent }] : []),
    ]);
    return call(url, { method: 'PATCH', headers: { 'x-api-key': apiKey, 'Content-Type': contentType, Accept: 'application/json' }, body });
  }

  /** Open Cloud has no badge-icon route, so this one call uses the cookie and a CSRF token. Never log the cookie. @param {string} cookie */
  async function csrfToken(cookie) {
    let response;
    try {
      response = await doFetch(CSRF_URL, { method: 'POST', headers: cookieHeaders(cookie), signal: AbortSignal.timeout(UPLOADS_ROBLOX_CSRF_TIMEOUT_MS) });
    } catch (error) {
      throw networkError(error, CSRF_URL, 'POST');
    }
    const token = response.headers.get('x-csrf-token');
    if (!token) throw new RobloxError('Could not harvest an X-CSRF-TOKEN - the ROBLOSECURITY cookie is probably expired.', response.status, null);
    return token;
  }

  /** @param {{cookie: string, badgeId: string, filePath: string, fileContent: Buffer, token?: string, retries?: number}} o @returns {Promise<{assetId: string, token: string}>} */
  async function setBadgeIcon({ cookie, badgeId, filePath, fileContent, token, retries = UPLOADS_ROBLOX_CSRF_RETRIES }) {
    const activeToken = token || (await csrfToken(cookie));
    const boundary = '----RbxAssetGatewayIcon';
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="request"; filename="${path.basename(filePath)}"\r\nContent-Type: image/png\r\n\r\n`, 'utf8'),
      fileContent,
      Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'),
    ]);
    const url = BADGE_ICON_URL(badgeId);
    let response;
    try {
      response = await doFetch(url, {
        method: 'POST',
        headers: { ...cookieHeaders(cookie), 'Content-Type': `multipart/form-data; boundary=${boundary}`, 'X-CSRF-TOKEN': activeToken },
        body,
        signal: AbortSignal.timeout(UPLOADS_ROBLOX_BADGE_ICON_TIMEOUT_MS),
      });
    } catch (error) {
      throw networkError(error, url, 'POST');
    }
    // A rotated token comes back attached to the rejection; retry with it.
    const fresh = response.headers.get('x-csrf-token');
    if (response.status === FORBIDDEN && fresh && fresh !== activeToken && retries > 0) {
      return setBadgeIcon({ cookie, badgeId, filePath, fileContent, token: fresh, retries: retries - 1 });
    }
    const parsed = await readBody(response);
    if (!response.ok) throw new RobloxError(`Badge icon upload failed: HTTP ${response.status} ${parsed.text.slice(0, UPLOADS_ROBLOX_ICON_ERROR_DETAIL_CHARS)}`, response.status, parsed.json);
    return { assetId: String(parsed.json?.targetId ?? ''), token: activeToken };
  }

  /** @type {Map<string, {at: number, ttl: number, value: Promise<string|null>}>} */
  const headshots = new Map();

  /**
   * Every item of a paged list, UPLOADS_MONETIZATION_EXISTING_NAME_PAGE_SIZE a page, with no total cap. Stops at the last
   * page (no next cursor, or a short page), at an empty page, and when Roblox hands back a cursor or a page it gave before.
   * @param {(at: {cursor: string|null, page: number}) => Promise<{items: *[], cursor: string|null, last?: boolean}>} fetchPage
   */
  async function allPages(fetchPage) {
    /** @type {*[]} */
    const items = [];
    const seen = new Set();
    /** @type {string|null} */
    let cursor = null;
    for (let page = 1; ; page += 1) {
      const got = await fetchPage({ cursor, page });
      const first = got.items.length ? JSON.stringify(got.items[0]) : null;
      if (first === null || seen.has(`item:${first}`)) break;
      seen.add(`item:${first}`);
      items.push(...got.items);
      if (got.cursor) {
        if (seen.has(`cursor:${got.cursor}`)) break;
        seen.add(`cursor:${got.cursor}`);
        cursor = got.cursor;
      } else if (got.last || got.items.length < UPLOADS_MONETIZATION_EXISTING_NAME_PAGE_SIZE || cursor !== null) break;
    }
    return items;
  }

  const groupInfo = (/** @type {*} */ groupId) => soft(lookup(`https://groups.roblox.com/v1/groups/${groupId}`));
  const userInfo = (/** @type {*} */ userId) => soft(lookup(`https://users.roblox.com/v1/users/${userId}`));

  return {
    call,
    createAsset,
    createGamePass: (/** @type {*} */ o) => createMonetization(GAMEPASS_URL(o.universeId), 'gamePassId', o),
    createDeveloperProduct: (/** @type {*} */ o) => createMonetization(PRODUCT_URL(o.universeId), 'productId', o),
    updateGamePass: (/** @type {*} */ { universeId, gamePassId, ...fields }) => updateMonetization(`${GAMEPASS_URL(universeId)}/${gamePassId}`, fields),
    updateDeveloperProduct: (/** @type {*} */ { universeId, productId, ...fields }) => updateMonetization(`${PRODUCT_URL(universeId)}/${productId}`, fields),
    getGamePass: (/** @type {string} */ apiKey, /** @type {*} */ universeId, /** @type {*} */ id) => lookup(`${GAMEPASS_URL(universeId)}/${id}/creator`, { 'x-api-key': apiKey, Accept: 'application/json' }),
    getDeveloperProduct: (/** @type {string} */ apiKey, /** @type {*} */ universeId, /** @type {*} */ id) => lookup(`${PRODUCT_URL(universeId)}/${id}/creator`, { 'x-api-key': apiKey, Accept: 'application/json' }),
    listGamePasses: (/** @type {*} */ universeId) => soft(allPages(async ({ cursor }) => {
      const page = await lookup(`https://games.roblox.com/v1/games/${universeId}/game-passes?limit=${UPLOADS_MONETIZATION_EXISTING_NAME_PAGE_SIZE}&sortOrder=Asc${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      return { items: page?.data || [], cursor: page?.nextPageCursor || null };
    })),
    listDeveloperProducts: (/** @type {string} */ apiKey, /** @type {*} */ universeId) => soft(allPages(async ({ cursor, page: n }) => {
      const page = await lookup(`${PRODUCT_URL(universeId)}/creator?pageSize=${UPLOADS_MONETIZATION_EXISTING_NAME_PAGE_SIZE}${cursor ? `&pageToken=${encodeURIComponent(cursor)}` : `&pageNumber=${n}`}`, { 'x-api-key': apiKey, Accept: 'application/json' });
      return { items: page?.developerProducts || page?.data || [], cursor: page?.nextPageToken || null, last: page?.FinalPage === true };
    })),

    badgeQuota: (/** @type {*} */ universeId) => lookup(BADGE_QUOTA_URL(universeId)),
    badgeCreationPrice: () => lookup(BADGE_METADATA_URL).then((data) => data.badgeCreationPrice),
    /** active: awardable at once (the caller passes uploads.badges.createActive). @param {{apiKey: string, universeId: *, name: string, description: string, paymentSource: number, expectedCost: number, active: boolean}} o */
    async createBadge({ apiKey, universeId, name, description, paymentSource, expectedCost, active }) {
      const { body, contentType } = multipart([
        { name: 'name', data: name },
        { name: 'description', data: description },
        { name: 'paymentSourceType', data: String(paymentSource) },
        { name: 'expectedCost', data: String(expectedCost) },
        { name: 'isActive', data: String(active !== false) },
      ]);
      const result = await call(BADGE_CREATE_URL(universeId), { method: 'POST', headers: { 'x-api-key': apiKey, 'Content-Type': contentType, Accept: 'application/json' }, body });
      if (!result.id) throw new RobloxError(`No badge id in response: ${JSON.stringify(result)}`, OK, result);
      return String(result.id);
    },
    /** Text runs through moderation; callers read the badge back. @param {{apiKey: string, badgeId: string, name?: string, description?: string}} o */
    updateBadge: ({ apiKey, badgeId, name, description }) => call(BADGE_PATCH_URL(badgeId), {
      method: 'PATCH',
      headers: { 'x-api-key': apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ ...(name != null ? { name } : {}), ...(description != null ? { description } : {}) }),
    }),
    getBadge: (/** @type {*} */ badgeId) => lookup(`https://badges.roblox.com/v1/badges/${badgeId}`),
    /**
     * Grants an experience "Use" of assets (UPLOADS_ALT_KEY_GRANT_URL; the key needs asset-permissions:write). It can't
     * be undone. Throws when Roblox refuses any of them. @param {{apiKey: string, universeId: *, assetIds: string[]}} o
     */
    async grantUse({ apiKey, universeId, assetIds }) {
      const result = await call(UPLOADS_ALT_KEY_GRANT_URL, {
        method: 'PATCH',
        headers: { 'x-api-key': apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ subjectType: 'Universe', subjectId: String(universeId), action: 'Use', requests: assetIds.map((assetId) => ({ assetId: String(assetId), grantToDependencies: true })) }),
      });
      const errors = Array.isArray(result?.errors) ? result.errors : [];
      if (errors.length) throw new RobloxError(`Roblox refused the grant: ${errors.map((/** @type {*} */ e) => `${e.assetId ?? ''} ${e.code ?? e.message ?? ''}`.trim()).join(', ')}`, OK, result);
      return result;
    },
    setBadgeIcon,

    gameInfo: (/** @type {*} */ universeId) => soft(lookup(`https://games.roblox.com/v1/games?universeIds=${universeId}`).then((page) => page.data?.[0] || null)),
    gameIcon: (/** @type {*} */ universeId) => soft(lookup(`https://thumbnails.roblox.com/v1/games/icons?universeIds=${universeId}&size=${UPLOADS_ROBLOX_GAME_ICON_SIZE}&format=Png&isCircular=false`).then((page) => page.data?.[0]?.imageUrl || null)),
    userInfo,
    groupInfo,
    /** @param {{type: string, id: string}|null} creator */
    async creatorLabel(creator) {
      if (!creator) return null;
      if (creator.type === 'group') {
        const group = await groupInfo(creator.id);
        return group?.name ? `${group.name} (group ${creator.id})` : `group ${creator.id}`;
      }
      const user = await userInfo(creator.id);
      return user?.name ? `${user.displayName || user.name} @${user.name} (user ${creator.id})` : `user ${creator.id}`;
    },
    /** Who a .ROBLOSECURITY cookie belongs to, or null. @param {string} cookie */
    async whoAmI(cookie) {
      try {
        const response = await doFetch(WHO_AM_I_URL, { headers: cookieHeaders(cookie), signal: AbortSignal.timeout(UPLOADS_ROBLOX_WHO_AM_I_TIMEOUT_MS) });
        if (!response.ok) return null;
        const data = await response.json();
        return { id: String(data.id), name: data.name, displayName: data.displayName };
      } catch {
        return null;
      }
    },
    /** An account's picture: kept for hours once found, asked again soon when missing. @param {string} userId */
    avatarHeadshot(userId) {
      const hit = headshots.get(userId);
      if (hit && now() - hit.at < hit.ttl) return hit.value;
      const entry = { at: now(), ttl: UPLOADS_ROBLOX_HEADSHOT_CACHE_MS, value: /** @type {Promise<string|null>} */ (Promise.resolve(null)) };
      entry.value = soft(lookup(`https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${userId}&size=${UPLOADS_ROBLOX_HEADSHOT_SIZE}&format=Png&isCircular=true`).then((page) => page.data?.[0]?.imageUrl || null))
        .then((url) => { if (!url) entry.ttl = UPLOADS_ROBLOX_HEADSHOT_RETRY_MS; return url; });
      headshots.set(userId, entry);
      return entry.value;
    },
  };
}

/** priceInformation is typed `any` in the Open Cloud spec; read it defensively. @param {*} item */
export const priceOf = (item) => item?.priceInformation?.defaultPriceInRobux ?? item?.priceInRobux ?? item?.price ?? null;

/** @typedef {ReturnType<typeof createRobloxClient>} RobloxClient */
