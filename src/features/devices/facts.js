// A machine's health facts for agents: what the dashboard's machine panel once kept under its Technical fold (the user
// 2026-12-15: "remove technical stuff. just make sure agents can read it by mcp"). list_devices returns them per device,
// and /api/devices-map reads its warnings through the same helpers, so both say the same thing.

/**
 * A machine's newest asset warning from run_playtest (PLAYTESTS_SCRIPTED_ASSET_WARNING_TEXT), dropped once Studio there
 * runs as another account than the one it was read under.
 * @param {*} scripted the run_playtest feature, or null @param {string} machine @param {string|null} account
 * @returns {{game: string, text: string, account: string|null, at: string}|null}
 */
export function assetWarningOf(scripted, machine, account) {
  const w = (scripted?.assetWarnings?.() ?? []).find((/** @type {*} */ x) => x.machine === machine && (!x.account || !account || x.account === account));
  return w ? { game: w.game, text: w.text, account: w.account, at: new Date(w.at).toISOString() } : null;
}

/**
 * A machine's newest account warning from run_playtest (PLAYTESTS_SCRIPTED_ACCOUNT_WARNING_TEXT: a copy ran on another
 * account than the copy before it there), while Studio there still runs as that account.
 * @param {*} scripted the run_playtest feature, or null @param {string} machine @param {string|null} account
 * @returns {{account: string, previous: string|null, text: string, at: string}|null}
 */
export function accountWarningOf(scripted, machine, account) {
  const w = (scripted?.accountWarnings?.() ?? []).find((/** @type {*} */ x) => x.machine === machine && (!account || x.account === account));
  return w ? { account: w.account, previous: w.previous, text: w.text, at: new Date(w.at).toISOString() } : null;
}

/**
 * Everything wrong on a machine and why, for list_devices: problems (deviceHealth's list, worst first, each with the
 * gateway's own sentence, cause, since and fix), studioAccount (the account Studio there runs as and its MCP server
 * switch, with why and any read error), routes (its app's route list: each route's state, reason, url and whether it
 * ever worked), assetWarning and accountWarning (run_playtest's), load (how busy it is, overloaded when it is too busy) and
 * blender (whether agents may open Blender there, and the versions it has; null while it has not said). Each source is
 * read at call time and may be missing.
 * @param {{health?: () => *, signIn?: () => *, scripted?: () => *, devices?: () => *, load?: () => *, blender?: () => *}} src lazy getters
 * @param {string} machine
 */
export function machineFacts(src, machine) {
  const studioAccount = src.signIn?.()?.studioMcp?.summaryOf?.(machine) ?? null;
  const account = studioAccount?.account ?? null;
  const scripted = src.scripted?.() ?? null;
  // As GET /api/devices-map reads it: what the timer last worked out, worked out now when that is missing or old.
  const health = src.health?.() ?? null;
  try { health?.ensureFresh?.(); } catch { /* the list still answers */ }
  return {
    problems: health?.problemsOf?.(machine) ?? [],
    studioAccount,
    routes: src.devices?.()?.routeList?.(machine) ?? null,
    assetWarning: assetWarningOf(scripted, machine, account),
    accountWarning: accountWarningOf(scripted, machine, account),
    load: src.load?.()?.loadOf(machine) ?? null,
    blender: src.blender?.()?.machineOf(machine) ?? null,
  };
}
