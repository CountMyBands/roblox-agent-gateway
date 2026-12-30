// One namer for every Studio window and test copy on the dashboard (the 2026-12-08 audit: Devices, Activity, the
// "N need you" list and search each named them their own way): a copy's purpose, else "<game> test copy"; a window's
// place, else its own name; never a raw id, a .rbxl file name or "Unidentified Studio (test copy)".
// Its own module, so a view that must not import devices.js (Activity: a broken view never breaks another) shares it.

/** Raw machine-prefixed Studio id (e.g. "agent:84261289-..."), never shown as a window title. */
export const RAW_TARGET_ID = /^[a-z0-9_.-]+:[0-9a-f]{6,}(?:-[0-9a-f]+)*$/i;
export const GENERIC_DATAMODEL_NAME = /^(?:place\d*|game)$/i;
export const PLACE_ID_SUFFIX = /\s*\(placeId:\s*\d+\)\s*$/i;
/** What agents call a test copy (TEST_COPIES_AGENT_NAME): "<game> (test copy)[: <purpose>]". */
export const AGENT_COPY_NAME = /^(.*?)\s*\(test copy\)(?::\s*(.+))?$/i;
/** A test copy's own .rbxl file name (v3 "<slug>-<yyyymmdd>-<hhmmss>.v3.rbxl", v2 without ".v3"): never a game name. */
export const COPY_FILE_NAME = /-\d{8}-\d{6}(?:\.v3)?\.rbxlx?$/i;
/** A name that says nothing about the game ("Unidentified Studio", "Opening Studio", a .rbxl file). */
export const NO_GAME_NAME = /^(?:unidentified|unresponsive|opening) studio\b|\.rbxlx?$/i;

/**
 * A plain game name from one candidate, or null when it is an id, a file,
 * "Unidentified Studio" or the agents' "<game> (test copy)" (its game part is kept).
 * @param {*} v @returns {string|null}
 */
export function gameNameFrom(v) {
  if (typeof v !== 'string') return null;
  let t = v.trim().replace(PLACE_ID_SUFFIX, '').trim();
  // An older map's "Place <name>" fallback glued onto a real name (the user 2026-12-06: "Place Chrono Game").
  if (/^Place \D/.test(t)) t = t.slice(6).trim();
  const agent = AGENT_COPY_NAME.exec(t);
  if (agent) t = agent[1].trim();
  if (!t || RAW_TARGET_ID.test(t) || GENERIC_DATAMODEL_NAME.test(t) || NO_GAME_NAME.test(t) || COPY_FILE_NAME.test(t) || /^\d+$/.test(t) || /^Place \d+$/.test(t)) return null;
  return t;
}

/**
 * The game a test copy was made from, for people: its record's project name,
 * else the name of a window or Rojo project on its place, else whatever its own
 * window says (never "Unidentified Studio" or its file name). null when nothing knows.
 * @param {*} c the copy (map.testCopies record and/or the grouped entry) @param {*} map /api/devices-map @param {*} [s] its window's studios row
 * @returns {string|null}
 */
export function copyGame(c, map, s = null) {
  const keys = [c?.placeId, s?.place?.id, c?.project].filter((x) => x != null && x !== '').map(String);
  const copyTargets = new Set((map?.testCopies ?? []).map((/** @type {*} */ x) => x.target).filter(Boolean));
  for (const key of keys) {
    // A window of the same place (the user's own, never another copy: Studio names a copy after its file).
    for (const w of map?.studios ?? []) {
      if (w.kind === 'testCopy' || copyTargets.has(w.id)) continue;
      if (String(w.place?.id ?? '') === key || String(w.project ?? '') === key) { const n = gameNameFrom(w.place?.name) ?? gameNameFrom(w.name); if (n) return n; }
    }
    const r = (map?.rojo ?? []).find((/** @type {*} */ x) => x.project === key || (x.placeIds ?? []).map(String).includes(key));
    const rn = gameNameFrom(r?.name);
    if (rn) return rn;
  }
  // The copy's project is only the agent's label unless the copy came from a known place: a copy of another file
  // ("Pyramid reference captures", project "Chrono Game") never claims that game (the user 2026-12-06).
  return (c?.placeId ? gameNameFrom(c?.project) : null) ?? gameNameFrom(s?.place?.name) ?? gameNameFrom(s?.name) ?? null;
}

/**
 * A test copy's title: its purpose, else "<game> test copy", else "Test copy".
 * Never "Unidentified Studio (test copy)" (the user, 2026-12-06: three Jungle Base copies said that).
 * @param {*} c @param {*} map @param {*} [s] @returns {string}
 */
export function copyTitle(c, map, s = null) {
  if (isReferenceCopy(c, map)) return referenceName(c, s);
  const purpose = typeof c?.purpose === 'string' ? c.purpose.trim() : '';
  if (purpose && !RAW_TARGET_ID.test(purpose)) return purpose;
  const agent = AGENT_COPY_NAME.exec(String(s?.name ?? '').trim());
  if (agent?.[2]) return agent[2].trim();
  const game = copyGame(c, map, s);
  return game ? `${game} test copy` : 'Test copy';
}

/**
 * Plain human-readable name for a Studio window, never a raw agent:<uuid> id.
 * @param {*} studio @param {string} id @returns {string}
 */
export function readableStudioName(studio, id) {
  const clean = (/** @type {*} */ v) => {
    if (typeof v !== 'string') return null;
    const trimmed = v.trim();
    if (!trimmed || trimmed === id || RAW_TARGET_ID.test(trimmed)) return null;
    const t = trimmed.replace(PLACE_ID_SUFFIX, '').trim();
    // The agents' "<game> (test copy)[: purpose]": the purpose, else "<game> test copy", never "Unidentified Studio (test copy)".
    const agent = AGENT_COPY_NAME.exec(t);
    if (agent) return agent[2]?.trim() || (gameNameFrom(agent[1]) ? `${agent[1].trim()} test copy` : 'Test copy');
    if (COPY_FILE_NAME.test(t)) return 'Test copy';
    return t || null;
  };
  // An empty Studio waiting for the next test copy: its own name, so it never reads as a window someone opened.
  if (studio?.prewarmed) return 'Prewarmed Studio';
  const place = clean(studio?.place?.name);
  const own = clean(studio?.name);
  if (place && !GENERIC_DATAMODEL_NAME.test(place)) return place;
  if (own && !GENERIC_DATAMODEL_NAME.test(own)) return own;
  if (place) return place;
  if (own) return own;
  const owner = studio?.owner ?? studio?.kind ?? null;
  if (owner === 'startPage' || studio?.noPlaceOpen) return 'Studio Start Page';
  if (owner === 'playSession' || studio?.playSession) {
    const role = studio?.playSession?.role;
    const num = studio?.playSession?.playerNumber;
    if (role === 'server') return 'Playtest server';
    if (role === 'client') return num ? `Playtest player ${num}` : 'Playtest client';
    return 'Playtest window';
  }
  return 'Unidentified Studio';
}

/**
 * A copy of a place file that is not one of its project's own places (the user 2026-12-06: the "Build the Pyramid"
 * reference file): just a place opened on that machine, so it sits under Studio windows, not Tasks, and does
 * not count in the box's "N of max". Only the gateway says so (295b834: kind 'reference', the referenceCopies list,
 * a studios row of kind 'reference'); never guessed from a missing place id (a place_file copy of the project's own
 * place, "Saved 20261205.rbxl", is a test copy).
 * @param {*} c a copy record, grouped copy entry or studios row @param {*} [map] /api/devices-map
 */
export function isReferenceCopy(c, map = null) {
  if (!c) return false;
  if (c.kind === 'reference') return true;
  if (typeof c.kind === 'string') return false;
  return (map?.referenceCopies ?? []).some((/** @type {*} */ x) => (x?.target && x.target === (c.target ?? c.id)) || (x?.file && x.file === c.file));
}

/** A reference copy's name: the gateway's `reference` (the place file's name), else what the agent called it. @param {*} c @param {*} [s] */
export function referenceName(c, s = null) {
  if (typeof c?.reference === 'string' && c.reference.trim()) return c.reference.trim();
  if (s?.kind === 'reference' && typeof s.name === 'string' && s.name.trim()) return s.name.trim();
  const purpose = typeof c?.purpose === 'string' && c.purpose.trim() ? c.purpose.trim() : null;
  return purpose ?? (s?.place?.name || 'Place file');
}

/** A gateway id for a Studio nobody could identify: "agent:84261289-fca0-…" (a machine, then a long hex id). */
export const RAW_STUDIO_ID = /^[\w.-]+:[0-9a-f]{6,}(?:-[0-9a-f]+)*$/i;

/**
 * A Studio window's human name, never a raw id (the user, 2026-12-05): a copy's
 * purpose, else its place, else its window name; "Unidentified Studio" when
 * all the gateway has is an id.
 * @param {{target_studio_id?: string, name?: string, kind?: string}} w @param {*} [s] its /api/devices-map studio row
 */
export function studioName(w, s, map = null) {
  const id = String(w.target_studio_id ?? s?.id ?? '');
  const rec = id ? (map?.testCopies ?? []).find((/** @type {*} */ c) => c.target === id) ?? null : null;
  if (w.kind === 'testCopy' || s?.kind === 'testCopy' || rec) {
    return copyTitle({ ...(rec ?? {}), purpose: rec?.purpose ?? s?.purpose ?? null }, map, { ...(s ?? {}), name: s?.name ?? w.name });
  }
  return readableStudioName({ ...(s ?? {}), name: s?.name ?? w.name }, id);
}
