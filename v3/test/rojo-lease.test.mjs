// Who syncs each Rojo project (src/core/rojoLease.js) and which machines may
// host and sync (src/core/rojoAccess.js). Pure: no Studios, no gateway.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry } from '../src/rules/catalog/index.js';
import { RuleRefusal } from '../src/rules/decision.js';
import { RojoLeases } from '../src/core/rojoLease.js';
import { mayHost, maySync, syncRefusal } from '../src/core/rojoAccess.js';
import { HEALTH_CONNECT_TIMEOUT_MS, HEALTH_RECONNECT_MAX_MS } from '../src/constants/health.js';

/** A registry with rule values: {global: {...}, machines: {m: {...}}}. */
function rules(values = {}) {
  const r = createRegistry();
  r.useValues(values);
  return r;
}
const WIN = { id: 'win:a1', machine: 'win', label: 'Hollow Game' };
const MAC = { id: 'agent:b2', machine: 'agent', label: 'Hollow Game' };
const MAC2 = { id: 'agent:c3', machine: 'agent' };
const T0 = Date.parse('2026-12-04T10:00:00Z');

test('the first window is granted a project and the map draws one holder', () => {
  const leases = new RojoLeases({ rules: rules() });
  const d = leases.acquire('hollow-game', WIN, { by: 'agent-1', now: T0 });
  assert.equal(d.action, 'approve');
  assert.equal(d.rule, 'rojo.connect.exclusive');
  assert.equal(d.detail.outcome, 'granted');
  assert.match(d.forAgent(), /^Rojo project 'hollow-game' now syncs to Hollow Game \(win:a1\) on 'win'/);
  assert.deepEqual(leases.list(['hollow-game', 'sim']), [
    { project: 'hollow-game', holder: { project: 'hollow-game', studioId: 'win:a1', machine: 'win', label: 'Hollow Game', since: T0, by: 'agent-1', goneAt: null }, also: [] },
    { project: 'sim', holder: null, also: [] },
  ]);
  // asking again from the same window is not a conflict
  assert.equal(leases.acquire('hollow-game', WIN, { now: T0 + 5 }).detail.outcome, 'already');
  assert.equal(leases.holderOf('hollow-game').since, T0);
});

test('a second window is refused, naming the holder, its machine and how to take over', () => {
  const r = rules();
  const leases = new RojoLeases({ rules: r });
  leases.acquire('hollow-game', WIN, { now: T0 });
  const d = leases.acquire('hollow-game', MAC, { now: T0 + 1000 });
  assert.equal(d.action, 'refuse');
  assert.equal(d.rule, 'rojo.connect.exclusive');
  assert.equal(d.detail.outcome, 'refused');
  assert.equal(d.forAgent(), "Rojo project 'hollow-game' is already syncing to Studio Hollow Game (win:a1) on 'win' (since 2026-12-04T10:00:00.000Z), and a project syncs to one Studio window at a time. To move it to this window, call rojo_connect again with takeover: true; Hollow Game (win:a1) then stops syncing it. (rule: A project syncs to one Studio window at a time)");
  assert.throws(() => { throw new RuleRefusal(d); }, /takeover: true/);
  assert.equal(leases.holderOf('hollow-game').studioId, 'win:a1', 'the holder keeps it');
});

test('an explicit takeover moves the project and names the previous holder', () => {
  const leases = new RojoLeases({ rules: rules() });
  leases.acquire('hollow-game', WIN, { by: 'user', now: T0 });
  const d = leases.acquire('hollow-game', MAC, { takeover: true, by: 'agent-2', now: T0 + 1000 });
  assert.equal(d.action, 'other');
  assert.equal(d.rule, 'rojo.connect.takeover');
  assert.equal(d.detail.outcome, 'takenOver');
  assert.equal(d.detail.previousId, 'win:a1');
  assert.equal(d.detail.previousBy, 'user');
  assert.match(d.forAgent(), /^Took Rojo project 'hollow-game' over from Studio Hollow Game \(win:a1\) on 'win'; that window no longer syncs it\./);
  const [entry] = leases.list();
  assert.equal(entry.holder.studioId, 'agent:b2');
  assert.equal(entry.holder.by, 'agent-2');
  assert.deepEqual(entry.also, []);
});

test('with takeover set to refuse, even an explicit takeover is refused, and the text does not offer one', () => {
  const r = rules({ global: { 'rojo.connect.takeover': 'refuse' } });
  const leases = new RojoLeases({ rules: r });
  leases.acquire('hollow-game', WIN, { now: T0 });
  const asked = leases.acquire('hollow-game', MAC, { takeover: true, now: T0 + 1 });
  assert.equal(asked.action, 'refuse');
  assert.equal(asked.rule, 'rojo.connect.takeover');
  assert.equal(asked.valueFrom, 'user');
  assert.match(asked.forAgent(), /syncing to Studio Hollow Game \(win:a1\) on 'win'.*taking a project over is turned off\. Disconnect it there first \(rojo_connect action disconnect on win:a1\)/);
  assert.doesNotMatch(asked.forAgent(), /takeover: true/);
  const plain = leases.acquire('hollow-game', MAC, { now: T0 + 2 });
  assert.equal(plain.rule, 'rojo.connect.exclusive');
  assert.doesNotMatch(plain.forAgent(), /takeover: true/);
  assert.equal(leases.holderOf('hollow-game').studioId, 'win:a1');
});

test('a window that is gone keeps its project for releaseAfterGoneMs, then the project is freed', () => {
  const r = rules({ machines: { win: { 'rojo.connect.releaseAfterGoneMs': 30000 } } });
  const leases = new RojoLeases({ rules: r });
  leases.acquire('hollow-game', WIN, { now: T0 });
  assert.deepEqual(leases.onStudioGone('win:a1', T0 + 1000), []);
  assert.equal(leases.list()[0].holder.goneAt, T0 + 1000);
  assert.equal(leases.acquire('hollow-game', MAC, { now: T0 + 20000 }).detail.holderGone, true, 'still held during the grace period');
  // back in the list: the clock resets
  leases.onStudioSeen('win:a1');
  assert.deepEqual(leases.onStudioGone('win:a1', T0 + 40000), []);
  const freed = leases.onStudioGone('win:a1', T0 + 70000);
  assert.equal(freed.length, 1);
  assert.equal(freed[0].rule, 'rojo.connect.releaseAfterGoneMs');
  assert.equal(freed[0].valueFrom, 'machine');
  assert.match(freed[0].forAgent(), /freed from Studio Hollow Game \(win:a1\) on 'win': the window was gone for 30 s/);
  assert.deepEqual(leases.list(['hollow-game']), [{ project: 'hollow-game', holder: null, also: [] }]);
  assert.equal(leases.acquire('hollow-game', MAC, { now: T0 + 70001 }).detail.outcome, 'granted');
});

test('an expired holder never blocks a new window, and the default delay outlasts a machine reconnect', () => {
  const r = rules();
  const after = r.get('rojo.connect.releaseAfterGoneMs');
  assert.ok(after > HEALTH_RECONNECT_MAX_MS + HEALTH_CONNECT_TIMEOUT_MS);
  const leases = new RojoLeases({ rules: r });
  leases.acquire('hollow-game', WIN, { now: T0 });
  leases.onStudioGone('win:a1', T0);
  assert.equal(leases.acquire('hollow-game', MAC, { now: T0 + after - 1 }).action, 'refuse');
  assert.equal(leases.acquire('hollow-game', MAC, { now: T0 + after }).detail.outcome, 'granted');
  leases.release('hollow-game', 'agent:b2');
  assert.equal(leases.holderOf('hollow-game'), null);
  assert.equal(leases.release('hollow-game', 'agent:b2'), false);
});

test('with exclusive off, two windows sync one project and the Decision says so', () => {
  const r = rules({ global: { 'rojo.connect.exclusive': false } });
  const leases = new RojoLeases({ rules: r });
  leases.acquire('hollow-game', WIN, { now: T0 });
  const d = leases.acquire('hollow-game', MAC, { now: T0 + 1 });
  assert.equal(d.action, 'approve');
  assert.equal(d.rule, 'rojo.connect.exclusive');
  assert.equal(d.value, false);
  assert.equal(d.detail.outcome, 'shared');
  assert.deepEqual(d.detail.sharedWith, ['win:a1']);
  assert.match(d.forAgent(), /as well as Hollow Game \(win:a1\) on 'win': one window per project is off/);
  const [entry] = leases.list();
  assert.equal(entry.holder.studioId, 'win:a1');
  assert.deepEqual(entry.also.map((l) => l.studioId), ['agent:b2']);
});

test('a window granted a second project drops its first (one project per Studio)', () => {
  const leases = new RojoLeases({ rules: rules() });
  leases.acquire('hollow-game', MAC2, { now: T0 });
  const d = leases.acquire('sim', MAC2, { now: T0 + 1 });
  assert.deepEqual(d.detail.released, ['hollow-game']);
  assert.deepEqual(leases.list(['hollow-game', 'sim']).map((e) => [e.project, e.holder?.studioId ?? null]), [['hollow-game', null], ['sim', 'agent:c3']]);
});

test("the defaults are today's behaviour: the hub hosts, only hub Studios sync, nothing assumes which machine is the hub", () => {
  const machines = ['win', 'agent', 'igloo'];
  const r = rules();
  assert.deepEqual(machines.filter((m) => mayHost(r, m, 'win')), ['win']);
  assert.deepEqual(machines.filter((m) => maySync(r, m, 'win')), ['win']);
  assert.deepEqual(machines.filter((m) => maySync(r, m, 'igloo')), ['igloo'], 'auto follows whichever machine is the hub');
  assert.deepEqual(machines.filter((m) => maySync(r, m, null)), []);
  const no = syncRefusal({ rules: r, machines, hub: 'win', machine: 'agent', host: 'win', project: 'hollow-game' });
  assert.equal(no.rule, 'rojo.maySync');
  assert.equal(syncRefusal({ rules: r, machines, hub: 'win', machine: 'win', host: 'win', project: 'hollow-game' }), null);
});

test('per-machine rules let any machine sync, but across machines only over an allowed link', () => {
  const machines = ['win', 'agent', 'igloo'];
  const r = rules({ machines: { agent: { 'rojo.maySync': 'yes' }, igloo: { 'rojo.mayHost': 'yes' }, win: { 'rojo.maySync': 'no' } } });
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
