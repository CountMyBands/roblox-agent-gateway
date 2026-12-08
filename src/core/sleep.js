// @ts-check
// The one plain wait (the audit: seven modules each wrote their own). Modules take it as their default `sleep`, so tests
// still pass a fake one. A wait that can be cut short by an AbortSignal is launch/launcher.js realSleep.

/** Resolves after `ms` milliseconds. @param {number} ms @returns {Promise<void>} */
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
