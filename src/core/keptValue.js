// @ts-check
// One value of the gateway's own kept whole in the secret store: read once at the start, changed one edit after another, each
// saved before it counts. A value that can't be read is never saved over.
import { errorText } from './text.js';

/**
 * @template T
 * @param {{secrets: Pick<import('../secrets/index.js').SecretStore, 'get'|'set'>, name: string, empty: () => T, unreadable: (why: string) => void}} o
 *   empty: the value before anything was kept, saved at once if it can be; unreadable: told why it could not be read
 */
export function createKeptValue({ secrets, name, empty, unreadable }) {
  let value = empty();
  /** @type {string|null} */
  let unread = 'not read yet';
  const ready = (async () => {
    try {
      const was = await secrets.get(name);
      if (was) value = JSON.parse(was);
      unread = null;
      // Not saved now: it is with the first change.
      if (!was) await secrets.set(name, JSON.stringify(value)).catch(() => {});
    } catch (e) {
      unread = errorText(e);
      unreadable(unread);
    }
  })();
  let turn = Promise.resolve();
  return {
    ready,
    get value() { return value; },
    /** Why it could not be read, or null. */
    get unread() { return unread; },
    /** @param {(next: T) => void} change */
    edit(change) {
      const run = turn.then(async () => {
        await ready;
        if (unread) throw new Error(`What is kept could not be read (${unread}).`);
        const next = structuredClone(value);
        change(next);
        await secrets.set(name, JSON.stringify(next));
        value = next;
      });
      turn = run.then(() => {}, () => {});
      return run;
    },
  };
}
