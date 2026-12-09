// @ts-check
// Keeps a long tool call's answer stream alive (NETWORK_MCP_KEEPALIVE_MS).
// An MCP client over Streamable HTTP reads the answer as an SSE stream and
// gives up on one that stays silent for 300 s, even while the call is still
// working (a queued run_playtest). So every tick while the call runs, one
// notification goes out on that call's own stream: notifications/progress
// against the client's progressToken when it sent one (the client resets its
// own timeout on those), else a debug notifications/message, which any client
// may ignore but which still moves bytes. The text says what the call is doing
// (the tool sets it through callCtx.progress), else how long it has run.
import { NETWORK_MCP_KEEPALIVE_MS } from '../constants/network.js';

const SECOND = 1000; // not-a-rule: ms per second
const LOGGER = 'agent-gateway'; // not-a-rule: the logger name on log notifications

/**
 * @param {{
 *   tool: string,
 *   progressToken?: string|number,
 *   send: (notification: {method: string, params: Record<string, *>}) => Promise<void>,
 *   everyMs?: number,
 *   now?: () => number,
 *   setInterval?: typeof globalThis.setInterval,
 *   clearInterval?: typeof globalThis.clearInterval,
 * }} o
 * @returns {{say: (text: string) => void, push: (text: string) => void, stop: () => void}}
 */
export function keepAlive({ tool, progressToken, send, everyMs = NETWORK_MCP_KEEPALIVE_MS, now = Date.now, setInterval: every = globalThis.setInterval, clearInterval: clear = globalThis.clearInterval }) {
  const started = now();
  /** @type {string|null} */
  let latest = null;
  let ticks = 0;
  let stopped = false;
  const hasToken = typeof progressToken === 'string' || typeof progressToken === 'number';
  const tick = () => {
    if (stopped) return;
    sendNow();
  };
  /** One notification now, with the latest text. */
  const sendNow = () => {
    if (stopped) return;
    ticks += 1;
    const seconds = Math.round((now() - started) / SECOND);
    const message = `${tool} still running (${seconds} s)${latest ? `: ${latest}` : ''}`;
    const notification = hasToken
      ? { method: 'notifications/progress', params: { progressToken, progress: ticks, message } }
      : { method: 'notifications/message', params: { level: 'debug', logger: LOGGER, data: message } };
    // A stream that is already gone just ends the keep-alive; the call itself goes on.
    send(notification).catch(() => stop());
  };
  const timer = every(tick, everyMs);
  /** @type {*} */ (timer).unref?.();
  function stop() {
    if (stopped) return;
    stopped = true;
    clear(timer);
  }
  return {
    /** What the call is doing now, for the next notification. @param {string} text */
    say(text) { if (typeof text === 'string' && text) latest = text; },
    /** What the call is doing now, sent at once (a tool reporting its own progress every few seconds). @param {string} text */
    push(text) { if (typeof text === 'string' && text) latest = text; sendNow(); },
    stop,
  };
}
