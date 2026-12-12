// @ts-check
// pluginSecrets.js: the hash cache never refuses a secret the secret store has (the hub, 2026-12-11: two
// installs right after a restart each read the store into a map of their own, the later map replaced the earlier,
// and the hub's new secret was refused for four hours, until the next restart).
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemorySecretStore } from '../src/secrets/index.js';
import { createPluginSecrets } from '../src/features/rojo/pluginSecrets.js';

/** A store that reads its names when asked and answers a moment later, as the hub's keychain file store does (read at the call, answered after an await). */
class SlowStore extends MemorySecretStore {
  /** @param {string} [prefix] */
  async names(prefix = '') {
    const now = await super.names(prefix);
    await new Promise((r) => setTimeout(r, 5));
    return now;
  }
}

/** @param {import('../src/secrets/index.js').SecretStore} secrets */
function make(secrets) {
  const events = /** @type {*[]} */ ([]);
  const activity = /** @type {*} */ ({ event: (/** @type {*} */ e) => { events.push(e); }, decide: () => ({}) });
  const s = createPluginSecrets({ secrets, activity, machines: () => ['win', 'agent'] });
  return { s, events };
}

test('two installs at once right after a restart: both secrets work at once (one read of the store, however many wait for it)', async () => {
  const { s } = make(new SlowStore());
  const [hub, other] = await Promise.all([s.issue('win'), s.issue('agent')]);
  assert.equal(await s.machineOf(hub), 'win');
  assert.equal(await s.machineOf(other), 'agent');
});

test('a secret the store has but the gateway did not (written by another process) is accepted, and said once', async () => {
  const store = new MemorySecretStore();
  const { s: writer } = make(store);
  const { s, events } = make(store);
  const before = await writer.issue('win');
  assert.equal(await s.machineOf(before), 'win', 'read with the store');
  const later = await writer.issue('win');
  assert.equal(await s.machineOf(later), 'win', 'the store is the record');
  assert.equal(await s.machineOf(later), 'win');
  assert.equal(events.filter((e) => /in the secret store but not in the gateway's memory/.test(e.message)).length, 1);
  assert.equal(await s.machineOf('cd'.repeat(32)), null, 'a secret nobody issued is still refused');
});
