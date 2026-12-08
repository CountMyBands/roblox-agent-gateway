// @ts-check
// The waits between retries, one formula for every retry loop (the 2026-12-08 audit: each loop doubled its own):
// the wait doubles after each failure, up to a cap.

/** The wait after `ms`: twice as long, at most `max`. @param {number} ms @param {number} max */
export const doubled = (ms, max) => Math.min(ms * 2, max);

/** The wait after the `failures`-th failure in a row (1 = the first): `min`, doubling each time, at most `max`. @param {number} failures @param {number} min @param {number} max */
export const backoffFor = (failures, min, max) => Math.min(min * 2 ** Math.max(0, failures - 1), max);
