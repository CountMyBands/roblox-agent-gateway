// @ts-check
// The app's main process runs the gateway and owns the window: while its
// thread is busy, the window cannot repaint or take a click and Windows soon
// shows it as "Not Responding" (a frozen frame, its icon swapped for a plain
// one), yet nothing in the renderer is wrong, so Electron's 'unresponsive'
// never fires. This watch notices such a stretch after the fact (a timer that
// fired late) and says how long it was (APP_MAIN_STALL_LOG_MS).

/**
 * @param {{now: () => number, everyMs: number, logAfterMs: number, onStall: (busyMs: number, startedAt: number) => void}} o
 * @returns {{tick: () => void}} call tick() every everyMs
 */
export function createStallWatch({ now, everyMs, logAfterMs, onStall }) {
  let last = now();
  return {
    tick() {
      const t = now();
      const busy = t - last - everyMs;
      last = t;
      if (busy >= logAfterMs) onStall(busy, t - busy);
    },
  };
}
