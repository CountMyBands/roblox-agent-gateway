// Who syncs each Rojo project (src/core/rojoLease.js) and which machines may
// host and sync (src/core/rojoAccess.js). Pure: no Studios, no gateway.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry } from '../src/rules/catalog/index.js';
import { RojoLeases } from '../src/core/rojoLease.js';
import { maySync, syncRefusal } from '../src/core/rojoAccess.js';
import { ROJO_CONNECT_RELEASE_AFTER_GONE_MS } from '../src/constants/rojo.js';

/** A registry with rule values: {global: {...}, machines: {m: {...}}}. */
function rules(values = {}) {
  const r = createRegistry();
  r.useValues(values);
  return r;
}
const WIN = { id: 'win:a1', machine: 'win', label: 'Hollow Game' };
const MAC = { id: 'agent:b2', machine: 'agent', label: 'Hollow Game' };
const T0 = Date.parse('2026-12-04T10:00:00Z');

test('a window that is gone keeps its project for ROJO_CONNECT_RELEASE_AFTER_GONE_MS, then the project is freed', () => {
  const after = ROJO_CONNECT_RELEASE_AFTER_GONE_MS;
  const leases = new RojoLeases({ rules: rules() });
  leases.acquire('hollow-game', WIN, { now: T0 });
  assert.deepEqual(leases.onStudioGone('win:a1', T0 + 1000), []);
  assert.equal(leases.list()[0].holder.goneAt, T0 + 1000);
  assert.equal(leases.acquire('hollow-game', MAC, { now: T0 + 20000 }).detail.holderGone, true, 'still held during the grace period');
  // back in the list: the clock resets
  leases.onStudioSeen('win:a1');
  assert.deepEqual(leases.onStudioGone('win:a1', T0 + 40000), []);
  assert.deepEqual(leases.onStudioGone('win:a1', T0 + 40000 + after - 1), []);
  const freed = leases.onStudioGone('win:a1', T0 + 40000 + after);
  assert.equal(freed.length, 1);
  assert.equal(freed[0].constant, 'rojo.ROJO_CONNECT_RELEASE_AFTER_GONE_MS');
  assert.equal(freed[0].valueFrom, 'constant');
  assert.match(freed[0].forAgent(), new RegExp(`freed from Studio Hollow Game \\(win:a1\\) on 'win': the window was gone for ${after / 1000} s`));
  assert.deepEqual(leases.list(['hollow-game']), [{ project: 'hollow-game', holder: null, also: [] }]);
  assert.equal(leases.acquire('hollow-game', MAC, { now: T0 + 40000 + after + 1 }).detail.outcome, 'granted');
});

test('per-machine rules let any machine sync, but across machines only over an allowed link', () => {
  const machines = ['win', 'agent', 'igloo'];
  const r = rules({ global: { 'rojo.links.allowed': ['thisPC'] }, machines: { agent: { 'rojo.maySync': 'yes' }, igloo: { 'rojo.mayHost': 'yes' }, win: { 'rojo.maySync': 'no' } } });
  assert.deepEqual(machines.filter((m) => maySync(r, m, 'win')), ['agent', 'igloo']);
  const winRefused = syncRefusal({ rules: r, machines, hub: 'win', machine: 'win', host: 'win', project: 'p' });
  assert.equal(winRefused.rule, 'rojo.maySync');
  assert.equal(winRefused.detail.syncMachines, "'agent' or 'igloo'");
  const noLink = syncRefusal({ rules: r, machines, hub: 'win', machine: 'agent', host: 'igloo', project: 'p' });
  assert.equal(noLink.rule, 'rojo.links.allowed');
  const r2 = rules({ global: { 'rojo.links.allowed': ['thisPC', 'sshTunnel'] }, machines: { agent: { 'rojo.maySync': 'yes' } } });
  assert.equal(syncRefusal({ rules: r2, machines, hub: 'win', machine: 'agent', host: 'win', project: 'p' }), null);
  assert.equal(syncRefusal({ rules: r2, machines, hub: 'win', machine: 'agent', host: 'igloo', project: 'p' }).rule, 'rojo.mayHost');
});
