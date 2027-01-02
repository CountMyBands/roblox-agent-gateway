// @ts-check
// Requests from the hub that may take long (files.*, share.*): answered within holdMs, or with {waiting: true, why}, and the hub
// sends the same request with the same `ask` again. A Mac that asks a person to click Allow stops neither the link nor another call.
import { DEVICES_FILES_ANSWER_HOLD_MS, DEVICES_FILES_MAC_WAITS_TEXT, DEVICES_LINK_PIECES_ABANDONED_MS } from '../constants/devices.js';

/** @param {{platform?: string, holdMs?: number, now?: () => number}} [o] */
export function createHeld({ platform = process.platform, holdMs = DEVICES_FILES_ANSWER_HOLD_MS, now = Date.now } = {}) {
  /** @type {Map<string, {answer: Promise<*>, at: number}>} requests that were answered "still waiting", by their ask */
  const asks = new Map();
  return {
    /** What nobody asked about again. */
    sweep() { const before = now() - DEVICES_LINK_PIECES_ABANDONED_MS; for (const [ask, a] of asks) if (a.at < before) asks.delete(ask); },
    /**
     * A request answered within holdMs, or {waiting, why}: the same `ask` again then waits for the same work.
     * @param {(p: *) => Promise<*>} work @returns {(p: *) => Promise<*>}
     */
    held: (work) => async (p) => {
      const ask = String(p.ask ?? '');
      if (!ask) return work(p);
      const known = asks.get(ask) ?? { answer: work(p), at: now() };
      known.at = now();
      asks.set(ask, known);
      known.answer.catch(() => {}); // told to whoever asks next, or to nobody when the hub gave up
      /** @type {NodeJS.Timeout|undefined} */
      let timer;
      const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), holdMs); });
      try {
        // Kept until the hub has it: asking again must not do a write twice.
        const first = await Promise.race([known.answer.then((answer) => ({ answer }), (error) => ({ error })), late]);
        if (!first) return { waiting: true, ...(platform === 'darwin' ? { why: DEVICES_FILES_MAC_WAITS_TEXT } : {}) };
        asks.delete(ask);
        if ('error' in first) throw first.error;
        return first.answer;
      } finally { clearTimeout(timer); }
    },
  };
}
