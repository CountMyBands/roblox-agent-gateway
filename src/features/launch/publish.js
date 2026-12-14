// @ts-check
// Publishing a place from the dashboard (the window panel's Publish button,
// launch/userActions.js). Studio has no publish tool and the plugin can't
// publish, so the gateway does it the way Open Cloud allows:
//
//   1. the window is saved first (save_place, in userActions.js), so Roblox's
//      latest saved version is what the window shows;
//   2. that version is downloaded (the test copies' download: the active
//      upload account's place key, else its cookie);
//   3. it is posted to Open Cloud Place Publishing as a Published version,
//      signed with the Keys tab's Publish key (universe-places:write) and
//      nothing else: never a download fallback, never a held key.
//
// Before the button is offered, the key is asked what it may do (Open Cloud's
// key introspection); a key without universe-places:write disables Publish
// with the reason. A key that can't be asked (offline, Roblox down) leaves
// the button on: Roblox's own refusal is the answer then.
import { fill, errorText } from '../../core/text.js';
import {
  STUDIO_PUBLISH_URL, STUDIO_PUBLISH_KEY_CHECK_URL, STUDIO_PUBLISH_SCOPE,
  STUDIO_PUBLISH_TIMEOUT_MS, STUDIO_PUBLISH_ERROR_CHARS, STUDIO_USER_ACTION_TEXTS, STUDIO_PUBLISH_BUSY_STATUSES,
} from '../../constants/launches.js';

const UNAUTHORIZED = 401; // not-a-rule: HTTP status
const FORBIDDEN = 403; // not-a-rule: HTTP status
/** Enough of a place file's start to tell binary from XML. */
const HEAD_BYTES = 16; // not-a-rule: file format

/**
 * What an introspected key may do about publishing (STUDIO_PUBLISH_SCOPE):
 * 'yes', 'no' (no universe-places Write at all), 'notThisGame' (Write limited
 * to other games: the scope's universeIds, where '*' means every game), or
 * 'off' (the key is disabled or expired). Roblox omits universeIds on scopes
 * that are not limited. Scopes may come as objects ({name, operations}) or as
 * 'name:operation' strings.
 * @param {*} body the introspection answer @param {number|string|null} [universeId] the game to publish; unknown checks the permission only
 * @returns {'yes'|'no'|'notThisGame'|'off'}
 */
export function keyMayPublish(body, universeId = null) {
  if (body?.enabled === false || body?.expired === true) return 'off';
  const scopes = Array.isArray(body?.scopes) ? body.scopes : [];
  const { name, operation } = STUDIO_PUBLISH_SCOPE;
  const writes = scopes.filter((/** @type {*} */ s) => (typeof s === 'string'
    ? s === `${name}:${operation}`
    : s?.name === name && (Array.isArray(s.operations) ? s.operations.includes(operation) : s.operation === operation)));
  if (!writes.length) return 'no';
  if (universeId == null) return 'yes';
  const covers = (/** @type {*} */ s) => typeof s === 'string' || !Array.isArray(s.universeIds) || s.universeIds.some((/** @type {*} */ u) => u === '*' || String(u) === String(universeId));
  return writes.some(covers) ? 'yes' : 'notThisGame';
}

/** Roblox's error detail, short. @param {Response} response */
async function errorOf(response) {
  const text = await response.text().catch(() => '');
  let detail = text.slice(0, STUDIO_PUBLISH_ERROR_CHARS);
  try { const json = JSON.parse(text); detail = json.errors?.[0]?.message || json.message || detail; } catch { /* not JSON */ }
  return `HTTP ${response.status}${detail ? `: ${detail}` : ''}`;
}

/**
 * @param {object} o
 * @param {typeof fetch} [o.fetch]
 * @param {() => Promise<string|{apiKey: string, why?: string}>} o.key the Publish slot's key ('' when none; {apiKey: '', why} when it can't sign, e.g. held)
 * @param {(placeId: number) => Promise<{bytes: Buffer}>} o.download Roblox's latest saved version of a place
 */
export function createPublisher({ fetch: doFetch = globalThis.fetch, key, download }) {
  /** The Publish key now, and why there is none. */
  const keyNow = async () => {
    const k = await key();
    return typeof k === 'string' ? { apiKey: k, why: k ? null : STUDIO_USER_ACTION_TEXTS.publishNoKey } : { apiKey: k?.apiKey ?? '', why: k?.apiKey ? null : k?.why || STUDIO_USER_ACTION_TEXTS.publishNoKey };
  };

  /**
   * keyMayPublish's answer from Open Cloud, asked now (never an earlier answer, so a permission just added shows at once),
   * null when it could not be asked. @param {string} apiKey @param {number|null} universeId
   */
  async function mayPublish(apiKey, universeId) {
    try {
      const response = await doFetch(STUDIO_PUBLISH_KEY_CHECK_URL, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ apiKey }),
        signal: AbortSignal.timeout(STUDIO_PUBLISH_TIMEOUT_MS),
      });
      if (!response.ok) return null;
      const answer = await response.json();
      return keyMayPublish({ enabled: answer?.enabled, expired: answer?.expired, scopes: answer?.scopes }, universeId);
    } catch {
      return null;
    }
  }

  return {
    /**
     * Why Publish can't be used on a game now, or null. Asks Open Cloud each
     * time: the panel asks when a window is selected, and Publish asks again.
     * @param {number|null} [universeId] @returns {Promise<string|null>}
     */
    async whyNot(universeId = null) {
      const { apiKey, why } = await keyNow();
      if (!apiKey) return why;
      const may = await mayPublish(apiKey, universeId);
      return may === 'no' ? STUDIO_USER_ACTION_TEXTS.publishNeedsScope
        : may === 'notThisGame' ? STUDIO_USER_ACTION_TEXTS.publishNotThisGame
          : may === 'off' ? STUDIO_USER_ACTION_TEXTS.publishKeyOff
            : null;
    },

    /**
     * Downloads the place's latest saved version and publishes it.
     * @param {{placeId: number, universeId: number}} o
     * busy: Roblox answered busy (STUDIO_PUBLISH_BUSY_STATUSES); nothing was published.
     * @returns {Promise<{ok: true, version: number|null, bytes: number}|{ok: false, error: string, busy?: boolean}>}
     */
    async publish({ placeId, universeId }) {
      const { apiKey, why } = await keyNow();
      if (!apiKey) return { ok: false, error: why ?? STUDIO_USER_ACTION_TEXTS.publishNoKey };
      /** @type {Buffer} */
      let bytes;
      try {
        ({ bytes } = await download(placeId));
      } catch (e) {
        return { ok: false, error: `its saved version could not be downloaded (${errorText(e)})` };
      }
      return post({ apiKey, placeId, universeId, bytes });
    },

    /**
     * Publishes a place file as the place's Published version (publish_place's build): the same key and Open Cloud
     * call as publish(), with the bytes given instead of the latest saved version.
     * @param {{placeId: number, universeId: number, bytes: Buffer}} o
     * @returns {Promise<{ok: true, version: number|null, bytes: number}|{ok: false, error: string, busy?: boolean}>}
     */
    async publishBytes({ placeId, universeId, bytes }) {
      const { apiKey, why } = await keyNow();
      if (!apiKey) return { ok: false, error: why ?? STUDIO_USER_ACTION_TEXTS.publishNoKey };
      return post({ apiKey, placeId, universeId, bytes });
    },
  };

  /**
   * One post of a place file to Open Cloud Place Publishing.
   * @param {{apiKey: string, placeId: number, universeId: number, bytes: Buffer}} o
   * @returns {Promise<{ok: true, version: number|null, bytes: number}|{ok: false, error: string, busy?: boolean}>}
   */
  async function post({ apiKey, placeId, universeId, bytes }) {
    // A place file is binary (.rbxl, starts "<roblox!") unless it is XML (.rbxlx, "<roblox " or "<roblox xmlns").
    const head = bytes.subarray(0, HEAD_BYTES).toString('latin1').trimStart();
    const xml = head.startsWith('<roblox') && !head.startsWith('<roblox!');
    try {
      const response = await doFetch(fill(STUDIO_PUBLISH_URL, { universeId, placeId }), {
        method: 'POST',
        headers: { 'x-api-key': apiKey, 'content-type': xml ? 'application/xml' : 'application/octet-stream' },
        body: new Uint8Array(bytes),
        signal: AbortSignal.timeout(STUDIO_PUBLISH_TIMEOUT_MS),
      });
      if (!response.ok) {
        const error = await errorOf(response);
        if (STUDIO_PUBLISH_BUSY_STATUSES.includes(response.status)) return { ok: false, error, busy: true };
        return { ok: false, error: response.status === UNAUTHORIZED || response.status === FORBIDDEN ? `${error} (${STUDIO_USER_ACTION_TEXTS.publishNeedsScope})` : error };
      }
      const body = await response.json().catch(() => ({}));
      return { ok: true, version: Number.isInteger(body?.versionNumber) ? body.versionNumber : null, bytes: bytes.length };
    } catch (e) {
      return { ok: false, error: errorText(e) };
    }
  }
}

/** @typedef {ReturnType<typeof createPublisher>} Publisher */
