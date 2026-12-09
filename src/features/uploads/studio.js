// @ts-check
// What the uploads feature needs from a Studio, asked through the router's
// execute_luau (so every routing rule, time limit and refusal applies): which
// place it has open (the owner of every upload), where a mesh may be
// inserted, inserting it, and uploading KeyframeSequences.
// v2: server.js probePlace(), requirePlace(), validatePlaceReport(),
// resolveInsertParent(), insertAsset(), runLuauReport().
import { LUAU_CHECK_ANIMATION, LUAU_CREATE_ANIMATION, LUAU_EXPORT_ANIMATION, LUAU_INSERT_ASSET, LUAU_PLACE_INFO, LUAU_SIGNED_IN_USER, fillLuau, luauHeld, luauString, luauStringList } from './luau.js';
import { textOf } from '../../core/text.js';
import { HEALTH_PLACES_MAX_AGE_FOR_UPLOADS_MS } from '../../constants/health.js';
import { sleep as realSleep } from '../../core/sleep.js';
import { UPLOADS_INSERT_RETRY_ATTEMPTS, UPLOADS_INSERT_RETRY_DELAY_MS, UPLOADS_LUAU_ERROR_PREFIXES, UPLOADS_PLACE_REQUIRE_PUBLISHED, UPLOADS_STUDIO_IMAGE_TEXT, UPLOADS_STUDIO_IMAGE_TIMEOUT_MS } from '../../constants/uploads.js';

/**
 * @typedef {{fullId: string, machine: string, studioId: string}} Target
 * @typedef {{placeId: number, universeId: number, creatorId: number, creatorType: 'User'|'Group', name: string}} PlaceInfo
 * @typedef {{call: (name: string, args: Record<string, *>) => Promise<*>, target?: (raw: *, tool: string) => Target,
 *   forward?: (name: string, args: Record<string, *>, o?: {internal?: boolean, timeoutMs?: number}) => Promise<*>}} RouterLike
 */

const UPLOADS_LUAU_OUTPUT_PREVIEW = 500; // not-a-rule: how much unexpected script output an error message quotes (a format width), as v2

/**
 * Refuses anything that could not own an upload: a bad report is a problem, never data.
 * @param {*} report @returns {{info?: PlaceInfo, problem?: string}}
 */
export function validatePlaceReport(report) {
  const positive = (/** @type {*} */ value) => Number.isInteger(value) && value > 0;
  if (!report || typeof report !== 'object') return { problem: 'Studio returned no place report.' };
  if (UPLOADS_PLACE_REQUIRE_PUBLISHED && !positive(report.placeId)) return { problem: `this place is not published (PlaceId is ${report.placeId ?? 'unknown'}). Publish it to Roblox (File > Publish to Roblox As...) and try again.` };
  if (!positive(report.universeId)) return { problem: `Studio reported no universe for this place (GameId is ${report.universeId ?? 'unknown'}). Publish the place and reopen it from the Creator Dashboard.` };
  if (!positive(report.creatorId)) return { problem: `Studio reported creator id ${report.creatorId ?? 'unknown'} for this place, which cannot own an upload. Reopen the published place from the Creator Dashboard.` };
  if (report.creatorType !== 'User' && report.creatorType !== 'Group') return { problem: `Studio reported creator type '${report.creatorType ?? 'unknown'}' for this place; only User and Group places can own uploads.` };
  const name = typeof report.name === 'string' && report.name.trim() ? report.name.trim() : `Place ${report.placeId}`;
  return { info: { placeId: report.placeId, universeId: report.universeId, creatorId: report.creatorId, creatorType: report.creatorType, name } };
}

/** "<machine>:<studio id>", or a problem. @param {*} raw @param {string} [example] the machine the problem names as an example @returns {Target|{problem: string}} */
export function parseTarget(raw, example = 'machine') {
  const fullId = String(raw ?? '').trim();
  const colon = fullId.indexOf(':');
  // v2's words (server.js:2104), the example being this install's hub (P28).
  if (colon <= 0 || !fullId.slice(colon + 1)) return { problem: `Invalid target_studio_id '${fullId || '(missing)'}'. Call list_roblox_studios and use the full machine-prefixed id, for example '${example}:<id>'.` };
  return { fullId, machine: fullId.slice(0, colon), studioId: fullId.slice(colon + 1) };
}

/**
 * The asset id in upload_image's answer for a URL: its map {url: 'rbxassetid://N'} (as JSON text, alone or in a sentence), else
 * the only rbxassetid in it. @param {string} text @param {string} url @returns {string}
 */
export function assetIdFrom(text, url) {
  const ids = (/** @type {*} */ v) => { const m = String(v ?? '').match(/(\d+)/); return m ? m[1] : null; };
  const start = text.indexOf('{');
  if (start >= 0) {
    try {
      const map = JSON.parse(text.slice(start, text.lastIndexOf('}') + 1));
      const flat = map && typeof map === 'object' ? (map[url] ?? Object.values(map).find((v) => typeof v === 'string' && /rbxassetid:\/\//.test(v))) : null;
      const id = ids(flat);
      if (id) return id;
    } catch { /* not JSON: read the text */ }
  }
  const all = [...text.matchAll(/rbxassetid:\/\/(\d+)/g)].map((m) => m[1]);
  if (all.length === 1) return all[0];
  throw new Error(`${UPLOADS_STUDIO_IMAGE_TEXT.noAnswer}${text ? ` (Studio said: ${text.slice(0, UPLOADS_LUAU_OUTPUT_PREVIEW)})` : ''}`);
}

/**
 * @param {{router: RouterLike, now?: () => number, sleep?: (ms: number) => Promise<void>, requirePlace?: (fullId: string) => Promise<PlaceInfo>}} o
 *   requirePlace: the studios feature's shared place lookup when wired (same
 *   rules: validated, re-read past HEALTH_PLACES_MAX_AGE_FOR_UPLOADS_MS); else
 *   this module reads the place itself
 */
export function createStudioAccess({ router, now = Date.now, sleep = realSleep, requirePlace: sharedRequirePlace }) {
  /** @type {Map<string, {info: PlaceInfo, checkedAt: number}>} */
  const places = new Map();

  /**
   * Runs a gateway script and parses the JSON report it returns.
   * @param {Target} target @param {string} template @param {Record<string, string>} values @param {string} errorPrefix @param {string} [datamodel]
   * @returns {Promise<{report?: *, error?: string}>}
   */
  async function runLuauReport(target, template, values, errorPrefix, datamodel = 'Edit') {
    const result = await router.call('execute_luau', { target_studio_id: target.fullId, datamodel_type: datamodel, code: fillLuau(template, values) });
    const text = textOf(result);
    if (result?.isError) return { error: `execute_luau on '${target.fullId}' failed: ${text}` };
    const errorAt = text.indexOf(errorPrefix);
    if (errorAt >= 0) return { error: `${target.fullId}: ${text.slice(errorAt + errorPrefix.length).trim()}` };
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end <= start) return { error: `Unexpected execute_luau output from '${target.fullId}': ${text.slice(0, UPLOADS_LUAU_OUTPUT_PREVIEW)}` };
    try { return { report: JSON.parse(text.slice(start, end + 1)) }; } catch { return { error: `Could not parse the report from '${target.fullId}': ${text.slice(0, UPLOADS_LUAU_OUTPUT_PREVIEW)}` }; }
  }

  return {
    places,
    runLuauReport,

    /**
     * The place an upload from this Studio belongs to, or an Error. Only a
     * validated answer younger than HEALTH_PLACES_MAX_AGE_FOR_UPLOADS_MS is
     * used; anything else is read again live (Edit, then the Server datamodel
     * for a Studio in Play).
     * @param {Target} target @returns {Promise<PlaceInfo>}
     */
    async requirePlace(target) {
      if (sharedRequirePlace) return sharedRequirePlace(target.fullId);
      const cached = places.get(target.fullId);
      if (cached && now() - cached.checkedAt < HEALTH_PLACES_MAX_AGE_FOR_UPLOADS_MS) return cached.info;
      let run = { error: 'not read' };
      for (const datamodel of ['Edit', 'Server']) {
        run = await runLuauReport(target, LUAU_PLACE_INFO, {}, UPLOADS_LUAU_ERROR_PREFIXES.place, datamodel);
        if (!run.error) break;
      }
      if (run.error) throw new Error(`could not read the place from ${target.fullId}: ${run.error}`);
      const checked = validatePlaceReport(/** @type {*} */ (run).report);
      if (!checked.info) {
        places.delete(target.fullId);
        throw new Error(`${target.fullId}: ${checked.problem}`);
      }
      places.set(target.fullId, { info: checked.info, checkedAt: now() });
      return checked.info;
    },

    /** Where upload_meshes will put things, checked before anything is queued. @param {Target} target @param {string} parentPath */
    async resolveInsertParent(target, parentPath) {
      const run = await runLuauReport(target, LUAU_INSERT_ASSET, { ASSET_ID: 'nil', NAME: luauString(''), PARENT_PATH: luauString(parentPath) }, UPLOADS_LUAU_ERROR_PREFIXES.insert);
      if (run.error) throw new Error(`Cannot insert under '${parentPath}': ${run.error}`);
      return String(run.report.parent);
    },

    /**
     * Loads a fresh upload into the Studio. Roblox takes a while to make a new
     * asset loadable, so only a LoadAsset failure is retried.
     * @param {Target} target @param {{assetId: string, name: string, parentPath: string}} o
     */
    async insertAsset(target, { assetId, name, parentPath }) {
      let run = { error: 'not run' };
      for (let attempt = 1; attempt <= UPLOADS_INSERT_RETRY_ATTEMPTS; attempt++) {
        run = await runLuauReport(target, LUAU_INSERT_ASSET, { ASSET_ID: String(Number(assetId)), NAME: luauString(name), PARENT_PATH: luauString(parentPath) }, UPLOADS_LUAU_ERROR_PREFIXES.insert);
        if (!run.error || !/LoadAsset failed/.test(run.error) || attempt === UPLOADS_INSERT_RETRY_ATTEMPTS) break;
        await sleep(UPLOADS_INSERT_RETRY_DELAY_MS);
      }
      if (run.error) throw new Error(run.error);
      return /** @type {*} */ (run).report;
    },

    /**
     * upload_animations' check and dry run: resolves the KeyframeSequences and reads the Studio's signed-in account
     * and, with a group, its role and rank there (a non-member is refused), refusing a held account (held: KEYS_HELD_ACCOUNT_TEXT by
     * user id). Uploads nothing.
     * @param {Target} target @param {{paths: string[], groupId: string|null, held?: Record<string, string>}} o
     */
    checkAnimations(target, { paths, groupId, held }) {
      return runLuauReport(target, LUAU_CHECK_ANIMATION, { PATHS: luauStringList(paths), GROUP_ID: groupId ?? 'nil', HELD: luauHeld(held) }, UPLOADS_LUAU_ERROR_PREFIXES.animation);
    },

    /**
     * The Studio's signed-in Roblox user id, or null when it can't be read. Uploads nothing.
     * @param {Target} target @returns {Promise<{error: string}|{userId: string|null}>}
     */
    async signedInUser(target) {
      const run = await runLuauReport(target, LUAU_SIGNED_IN_USER, {}, UPLOADS_LUAU_ERROR_PREFIXES.animation);
      if (run.error) return { error: run.error };
      const id = /** @type {*} */ (run).report?.userId;
      return { userId: id ? String(id) : null };
    },

    /**
     * One KeyframeSequence as .rbxm bytes, for the Animations slot on a key (Open Cloud uploads them). Uploads nothing.
     * @param {Target} target @param {string} assetPath @returns {Promise<{error: string}|{name: string, content: Buffer}>}
     */
    async exportAnimation(target, assetPath) {
      const run = await runLuauReport(target, LUAU_EXPORT_ANIMATION, { PATHS: luauStringList([assetPath]) }, UPLOADS_LUAU_ERROR_PREFIXES.animation);
      if (run.error) return { error: run.error };
      const report = /** @type {*} */ (run).report;
      const content = Buffer.from(String(report.base64 ?? ''), 'base64');
      if (!content.length || content.length !== Number(report.bytes)) return { error: `Studio's export of '${assetPath}' came back incomplete (${content.length} of ${report.bytes} bytes); nothing was uploaded.` };
      return { name: String(report.name), content };
    },

    /**
     * Uploads KeyframeSequences as Animation assets inside the Studio, under
     * its signed-in user or a group, never a held account (held). Only ids and names come back.
     * @param {Target} target @param {{paths: string[], description: string, groupId: string|null, held?: Record<string, string>}} o
     */
    createAnimations(target, { paths, description, groupId, held }) {
      return runLuauReport(target, LUAU_CREATE_ANIMATION, { PATHS: luauStringList(paths), DESCRIPTION: luauString(description), GROUP_ID: groupId ?? 'nil', HELD: luauHeld(held) }, UPLOADS_LUAU_ERROR_PREFIXES.animation);
    },

    /**
     * Studio MCP's own upload_image for one approved image URL, as the Studio's signed-in user (the Images slot on Studio's sign-in).
     * Sent as the gateway's internal call: agents can never call upload_image themselves (TOOLS_SHADOWED). The asset id, or throws.
     * @param {Target} target @param {string} url
     */
    async uploadImage(target, url) {
      if (typeof router.forward !== 'function') throw new Error("this gateway can't send Studio's upload_image");
      const result = await router.forward('upload_image', { target_studio_id: target.fullId, imagePaths: [url] }, { internal: true, timeoutMs: UPLOADS_STUDIO_IMAGE_TIMEOUT_MS });
      const text = textOf(result);
      if (result?.isError) throw new Error(text || 'Studio refused the upload');
      return assetIdFrom(text, url);
    },
  };
}


/** @typedef {ReturnType<typeof createStudioAccess>} StudioAccess */
