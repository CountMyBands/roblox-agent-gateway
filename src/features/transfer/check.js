// @ts-check
// What a Studio's relay check (luau/check.luau) found, in words: whether the
// copy goes over HTTP or falls back to the inline path, why, and what a
// person can change to fix it. Only a missing SerializationService (or a check
// that could not run) stops a transfer; HTTP problems only switch that Studio
// to the slower inline path.
// v2: server.js checkProblems(), relayCause(), describeCheck().
import { TRANSFER_FIX_TEXT } from '../../constants/transfer.js';

/**
 * @typedef {object} CheckReport  what check.luau returns, plus the target
 * @property {string} target
 * @property {string} [error]
 * @property {boolean} [serializationService]
 * @property {'http'|'inline'} [mode]
 * @property {boolean} [networkCapability]
 * @property {boolean} [httpEnabled]
 * @property {boolean} [canToggleHttp]
 * @property {boolean} [gatewayReachable]
 * @property {number} [gatewayStatus]
 * @property {string} [gatewayError]
 * @property {string} [gatewayUrl]
 * @property {string} [place]
 * @property {number} [placeId]
 * @property {string[]} [triedUrls]
 *
 * @typedef {{cause: 'network'|'allowlist'|'http-off'|'unreachable', fix: string, domain?: string}} Cause
 */

/** The reason a transfer cannot run at all, or null. @param {CheckReport} check */
export function checkProblems(check) {
  if (check.error) return check.error;
  if (!check.serializationService) return `${check.target}: SerializationService is not available in this Studio (update Roblox Studio).`;
  return null;
}

/**
 * Why a Studio falls back to inline, as a cause and the fix a person can
 * make; null when HTTP works.
 * @param {CheckReport} check @param {{remote?: boolean}} [o] remote: the Studio's machine is another machine, reached through its app
 * @returns {Cause|null}
 */
export function relayCause(check, { remote = false } = {}) {
  if (check.mode === 'http') return null;
  const where = TRANSFER_FIX_TEXT;
  if (check.networkCapability === false) return { cause: 'network', fix: `Turn on Network for this place under ${where}.` };
  const denied = String(check.gatewayError ?? '').match(/domain\s+(\S+)\s+is not in the Assistant HTTP allow ?list/i);
  if (denied) return { cause: 'allowlist', domain: denied[1], fix: `Add ${denied[1]} to this place's HTTP domain allow list under ${where}.` };
  if (!check.httpEnabled && !check.canToggleHttp) return { cause: 'http-off', fix: 'Turn on Game Settings > Security > Allow HTTP Requests for this place.' };
  return { cause: 'unreachable', fix: `This Studio could not reach the relay at ${check.gatewayUrl || 'the gateway'}${remote ? '; check Tailscale is running on both machines' : ''}.` };
}

/**
 * The check with its cause, fix and a one-line modeReason added.
 * @param {CheckReport} check @param {{remote?: boolean}} [o]
 * @returns {CheckReport & {cause?: string, fix?: string, modeReason?: string}}
 */
export function describeCheck(check, o = {}) {
  if (check.error || !check.serializationService) return check;
  const cause = relayCause(check, o);
  const reasons = [];
  if (check.networkCapability === false) reasons.push('execute_luau in this Studio has no Network capability (HttpService cannot be used at all)');
  else {
    if (!check.httpEnabled && !check.canToggleHttp) reasons.push('HttpService is disabled for the place and could not be enabled from the plugin context (Game Settings > Security > Allow HTTP Requests)');
    if (check.gatewayReachable !== true) reasons.push(`this Studio could not reach the gateway relay at ${check.gatewayUrl}: ${check.gatewayError || `HTTP ${check.gatewayStatus}`}`);
  }
  return {
    ...check,
    ...(cause ? { cause: cause.cause, fix: cause.fix } : {}),
    modeReason: check.mode === 'http'
      ? 'HttpService works here: bytes go Studio <-> gateway relay over HTTP.'
      : `Inline mode: ${reasons.join('; ') || 'HttpService unusable'}. Bytes ride base64-chunked inside execute_luau (slower, still never in agent context).`,
  };
}
