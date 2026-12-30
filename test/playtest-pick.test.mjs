// Where test copies go (src/core/playtestPick.js) and what a copy is named
// (src/core/testCopy.js). Pure functions: no machines, no gateway.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Decision } from '../src/rules/decision.js';
import { pickPlaytestMachines, pickedText } from '../src/core/playtestPick.js';
import { refusalFault } from '../src/core/fault.js';
import { purposeFrom } from '../src/core/testCopy.js';
import { TEST_COPIES_PURPOSE_MAX_CHARS } from '../src/constants/testCopies.js';

const up = (id, extra = {}) => ({ id, label: `${id} label`, enabled: true, state: 'connected', ...extra });
const MACHINES = [up('win'), up('agent'), up('igloo'), up('mac2')];

/** A registry with rule values: {global: {...}, machines: {m: {...}}}. */
function rules(values = {}) {
  const r = createRegistry();
  r.useValues(values);
  return r;
}
const allow = (...ids) => Object.fromEntries(ids.map((id) => [id, { 'machines.mode': 'both' }]));
const pick = (r, o = {}) => pickPlaytestMachines({ rules: r, machines: MACHINES, hub: 'win', ...o });
const said = (r, init) => new Decision(r, init).forAgent();

test("with no machine allowed, nothing plays and a named machine is refused too; Playtests here alone decides, the hub like any machine (Alex 2026-12-07: \"It's win or Kim's PC\" is not a separate rule)", () => {
  const r = rules();
  for (const asked of [undefined, 'win', 'igloo']) {
    const p = pick(r, { asked });
    assert.equal(p.mode, undefined, 'no hub mode any more');
    assert.deepEqual(p.candidates, []);
    assert.equal(p.refusal.rule, 'machines.mode');
    assert.equal(p.refusal.action, 'refuse');
    assert.equal(said(r, p.refusal), "No machine is in Playtest or Both mode, so no test copy was opened. Tell the user to set a machine's Mode to Playtest or Both (Devices, or Settings > the machine), or report the test as untested. (rule: Mode)");
  }
  assert.equal(pick(r, { hub: null }).refusal.rule, 'machines.mode');
  // The hub and Kim's PC play when Playtests here is on for them, as for any machine; a named one too.
  assert.deepEqual(pick(rules({ machines: allow('win') })).candidates, ['win']);
  assert.deepEqual(pick(rules({ machines: allow('win', 'igloo') }), { asked: 'igloo' }).candidates, ['igloo']);
  assert.deepEqual(pick(rules({ machines: allow('igloo', 'agent') })).candidates, ['agent', 'igloo']);
  // The hub is checked as any machine is: down, it is passed over with the same reason.
  const hubDown = pick(rules({ machines: allow('win') }), { machines: [up('win', { state: 'down' })] });
  assert.match(said(rules(), hubDown.refusal), /^'win' allows playtests but is not connected right now\. .*Do not playtest on any other machine\./);
});

test("Alex's import (agent allowed) sends every copy to agent and refuses the hub and other PCs", () => {
  const r = rules({ machines: allow('agent') });
  assert.deepEqual(pick(r), { candidates: ['agent'], skipped: [] });
  for (const other of ['win', 'igloo']) {
    const p = pick(r, { asked: other });
    assert.equal(p.refusal.rule, 'machines.mode');
    const where = other === 'win' ? 'the hub' : `'${other}'`;
    assert.equal(said(r, p.refusal), `Playtests are not allowed on '${other}'. They go to 'agent': leave out machine and open_test_copy picks one. If something can only be tested on ${where}, list it as untested and tell the user. (rule: Mode)`);
  }
  // agent down: no fallback to the hub, and v2's wording
  const down = pick(r, { machines: [up('win'), up('agent', { state: 'down' })] });
  assert.deepEqual(down.candidates, []);
  assert.equal(down.refusal.rule, 'machines.mode');
  assert.match(said(r, down.refusal), /^'agent' allows playtests but is not connected right now\. .*Do not playtest on any other machine\./);
  // allowed but turned off: none allowed, and the hub never steps in
  const off = pick(r, { machines: [up('win'), up('agent', { enabled: false, state: 'disabled' })] });
  assert.deepEqual(off.candidates, []);
  assert.equal(off.refusal.rule, 'machines.mode');
  assert.match(said(r, off.refusal), /^No machine is in Playtest or Both mode/);
});

test('several allowed machines: only usable ones are candidates, fewest copies then shortest queue first', () => {
  const r = rules({ machines: { ...allow('agent', 'igloo', 'mac2'), igloo: { 'machines.mode': 'both', 'tools.disabled': ['open_test_copy'] }, mac2: { 'machines.mode': 'both', 'testCopies.maxPerMachine': 2 } } });
  const machines = [up('win'), up('agent', { copies: 2, queue: 0 }), up('igloo'), up('mac2', { copies: 1, queue: 3 }), up('spare', { copies: 0 })];
  const p = pick(r, { machines: [...machines, up('mac3', { copies: 1, queue: 1 })] });
  assert.deepEqual(p.candidates, ['mac2', 'agent'], 'igloo has open_test_copy off; mac3 does not allow playtests');
  assert.deepEqual(p.skipped.map((s) => [s.machine, s.decision.rule, s.decision.action]), [['igloo', 'tools.disabled', 'skip']]);

  const r2 = rules({ machines: allow('agent', 'mac2') });
  const tied = pick(r2, { machines: [up('win'), up('agent', { copies: 1, queue: 2 }), up('mac2', { copies: 1, queue: 0 })] });
  assert.deepEqual(tied.candidates, ['mac2', 'agent']);
  // A named allowed machine is still checked: igloo's open_test_copy is off
  assert.equal(pick(r, { machines, asked: 'igloo' }).refusal.rule, 'tools.disabled');
  assert.deepEqual(pick(r, { machines, asked: 'mac2' }).candidates, ['mac2']);
});

test("a machine where agents may not press Play (start_stop_play turned off) never takes a copy; none left refuses with the setting, and never says to wait", () => {
  const off = { 'machines.mode': 'both', 'tools.disabled': ['start_stop_play'] };
  const machines = [up('win'), up('agent', { copies: 1 }), up('igloo'), up('mac2')];
  const some = rules({ machines: { ...allow('agent'), igloo: off } });
  const p = pick(some, { machines });
  assert.deepEqual(p.candidates, ['agent'], 'igloo has fewer copies, but nothing could be playtested there');
  assert.deepEqual(p.skipped.map((s) => [s.machine, s.decision.rule]), [['igloo', 'tools.disabled']]);
  // Named, or the only one: its setting, once.
  const named = pick(some, { machines, asked: 'igloo' });
  assert.equal(named.refusal.rule, 'tools.disabled');
  assert.match(said(some, named.refusal), /^Agents may not press Play on 'igloo' \(setting: the tool start_stop_play, turned off for machine 'igloo'\), so no test copy was opened.*do not wait or retry/);
  const both = rules({ machines: { igloo: off, mac2: off } });
  assert.match(said(both, pick(both, { machines }).refusal), /^Agents may not press Play on 'igloo', 'mac2' \(setting: the tool start_stop_play, turned off for machine 'igloo'; the tool start_stop_play, turned off for machine 'mac2'\)/);
  const everywhere = rules({ global: { 'tools.disabled': ['start_stop_play'] }, machines: allow('agent', 'igloo') });
  assert.match(said(everywhere, pick(everywhere, { machines }).refusal), /\(setting: the tool start_stop_play, turned off for every machine\)/);
  // One of them only down: waiting may help, and the setting is still named.
  const mixed = pick(some, { machines: [up('win'), up('agent', { state: 'down' }), up('igloo')] });
  assert.match(said(some, mixed.refusal), /'agent' is not connected; agents may not press Play on 'igloo' \(the tool start_stop_play, turned off for machine 'igloo'\)/);
});

test('playtests.order (Alex 2026-12-07): the first machine in the order comes first however many copies it has; a full one drops out, so the next takes the copy; unlisted machines come last', () => {
  const machines = [up('win'), up('agent', { copies: 0 }), up('home', { copies: 2 }), up('edu', { copies: 0 })];
  const allowed = { ...allow('agent', 'edu'), home: { 'machines.mode': 'both', 'testCopies.maxPerMachine': 3 } };
  const ordered = rules({ global: { 'playtests.order': ['home', 'agent', 'edu'] }, machines: allowed });
  assert.deepEqual(pick(ordered, { machines }).candidates, ['home', 'agent', 'edu']);
  // home full: the Mac, next in the order.
  const full = pick(ordered, { machines: machines.map((m) => (m.id === 'home' ? { ...m, copies: 3 } : m)) });
  assert.deepEqual(full.candidates, ['agent', 'edu']);
  assert.deepEqual(full.skipped.map((s) => [s.machine, s.decision.rule]), [['home', 'testCopies.maxPerMachine']]);
  // Only edu listed: edu, then the rest by fewest copies (spread), as before.
  assert.deepEqual(pick(rules({ global: { 'playtests.order': ['edu'] }, machines: allowed }), { machines }).candidates, ['edu', 'agent', 'home']);
  // No order: fewest copies first, as before.
  assert.deepEqual(pick(rules({ machines: allowed }), { machines }).candidates, ['agent', 'edu', 'home']);
  assert.equal(pickedText('home', ['home', 'agent'], 2, 4), 'picked home (priority 1, 2 of 4 free)');
  assert.equal(pickedText('edu', ['home'], 1, 2), 'picked edu (not in Playtest order, 1 of 2 free)');
});

test('an overloaded machine comes after the others in the same place, never out of the pick, and never ahead of or behind the order the user set', () => {
  const machines = [up('agent', { overloaded: true }), up('home', { copies: 1 }), up('edu', { copies: 2 })];
  const allowed = allow('agent', 'home', 'edu');
  // No order: after the rest, though it has the fewest copies.
  assert.deepEqual(pick(rules({ machines: allowed }), { machines }), { candidates: ['home', 'edu', 'agent'], skipped: [] });
  // Listed first, it stays first; left off the list, it is the last of those left off.
  assert.deepEqual(pick(rules({ global: { 'playtests.order': ['agent'] }, machines: allowed }), { machines }).candidates, ['agent', 'home', 'edu']);
  assert.deepEqual(pick(rules({ global: { 'playtests.order': ['edu'] }, machines: allowed }), { machines }).candidates, ['edu', 'home', 'agent']);
  // The only one, all of them, or asked for by name: it takes the copy.
  assert.deepEqual(pick(rules({ machines: allow('agent') }), { machines }).candidates, ['agent']);
  assert.deepEqual(pick(rules({ machines: allowed }), { machines: machines.map((m) => ({ ...m, overloaded: true })) }).candidates, ['agent', 'home', 'edu']);
  assert.deepEqual(pick(rules({ machines: allowed }), { machines, asked: 'agent' }).candidates, ['agent']);
});

test('each machine passed over gets a Decision naming its rule; none left refuses with every reason', () => {
  const r = rules({ machines: { ...allow('agent', 'mac2'), mac2: { 'machines.mode': 'both', 'testCopies.maxPerMachine': 1 } } });
  const machines = [up('win'), up('agent', { signIn: 'signed_out' }), up('mac2', { copies: 1 })];
  const p = pick(r, { machines });
  assert.deepEqual(p.candidates, []);
  assert.deepEqual(p.skipped.map((s) => [s.machine, s.decision.rule ?? s.decision.constant]), [['agent', 'signIn.SIGN_IN_REFUSE_LAUNCHES'], ['mac2', 'testCopies.maxPerMachine']]);
  for (const s of p.skipped) assert.doesNotThrow(() => new Decision(r, s.decision));
  assert.equal(p.refusal.rule, 'machines.mode');
  assert.equal(said(r, p.refusal), "No machine that allows playtests can take a test copy right now: 'agent' is signed out of Studio; 'mac2' has 1 of 1 test copies open. Wait a minute and try again; if it stays this way, tell the user. Do not playtest on any other machine. (rule: Mode)");
  assert.match(said(r, p.skipped[0].decision), /^Studio on agent is signed out: sign in\. Nothing was launched/);
});

test('the hub never steps in for unavailable allowed machines (PLAYTESTS_MACHINE_DOWN_TEXT)', () => {
  const machines = [up('win'), up('agent', { state: 'down' }), up('mac2', { state: 'connecting' })];
  const r = rules({ machines: allow('agent', 'mac2') });
  const p = pick(r, { machines });
  assert.deepEqual(p.candidates, []);
  assert.equal(p.skipped.length, 2);
  assert.equal(p.refusal.rule, 'machines.mode');
  assert.match(said(r, p.refusal), /Do not playtest on any other machine/);
  // a named machine that is not allowed is still refused
  assert.equal(pick(r, { machines, asked: 'win' }).refusal.rule, 'machines.mode');
});

test('a connected machine whose Studio tools are not listed yet is passed over, never sent copies (PLAYTESTS_MACHINE_NEEDS_TOOL, home 2026-12-07)', () => {
  const r = rules({ machines: allow('agent', 'home') });
  const p = pick(r, { machines: [up('win'), up('agent', { studioTools: true, copies: 2 }), up('home', { studioTools: false })] });
  assert.deepEqual(p.candidates, ['agent']);
  assert.deepEqual(p.skipped.map((s) => [s.machine, s.decision.constant, s.reason]), [['home', 'playtests.PLAYTESTS_MACHINE_NEEDS_TOOL', "'home' lists no execute_luau yet (its Studio tools are not listed)"]]);
  assert.doesNotThrow(() => new Decision(r, p.skipped[0].decision));
  const named = pick(r, { machines: [up('win'), up('home', { studioTools: false })], asked: 'home' });
  assert.equal(named.refusal.constant, 'playtests.PLAYTESTS_MACHINE_NEEDS_TOOL');
  assert.match(said(r, named.refusal), /'home' lists no execute_luau yet/);
  // Unknown (a caller that does not say) is not held against a machine.
  assert.deepEqual(pick(r, { machines: [up('win'), up('home')] }).candidates, ['home']);
});

test('a machine that lists no tools at all (no Studio open there) takes a copy, after the machines that list theirs (edu 2026-12-25)', () => {
  const r = rules({ machines: allow('agent', 'home') });
  const p = pick(r, { machines: [up('win'), up('home', { studioTools: null }), up('agent', { studioTools: true, copies: 2 })] });
  assert.deepEqual(p.candidates, ['agent', 'home']);
  assert.deepEqual(p.skipped, []);
  assert.deepEqual(pick(r, { machines: [up('win'), up('home', { studioTools: null })], asked: 'home' }).candidates, ['home']);
});

test('a named machine that does not exist or is off is refused naming machines.enabled', () => {
  const r = rules({ machines: allow('agent') });
  assert.equal(pick(r, { asked: 'ghost' }).refusal.rule, 'machines.enabled');
  assert.equal(pick(rules(), { asked: 'off', machines: [up('win'), up('off', { enabled: false })] }).refusal.rule, 'machines.enabled');
  assert.match(said(r, pick(r, { asked: 'ghost' }).refusal), /Machine 'ghost' is not enabled/);
});

test("a test copy's purpose: explicit purpose or label, else the intent, one line, cut to the fixed length", () => {
  assert.equal(purposeFrom({ purpose: '  Edge cleanup verify ', intent: 'Check edges' }), 'Edge cleanup verify');
  assert.equal(purposeFrom({ label: 'Lobby suite', intent: 'Run the lobby suite' }), 'Lobby suite');
  assert.equal(purposeFrom({ purpose: '   ', intent: 'Verify the\n  door opens' }), 'Verify the door opens');
  assert.equal(purposeFrom({ project: 'x' }), null);
  assert.equal(purposeFrom(undefined), null);
  const max = TEST_COPIES_PURPOSE_MAX_CHARS;
  const long = purposeFrom({ intent: 'word '.repeat(60) });
  assert.ok(long.length <= max && long.endsWith('…'), long);
  assert.equal(purposeFrom({ intent: 'x'.repeat(max) }), 'x'.repeat(max), 'exactly the limit is kept whole');
  assert.equal(purposeFrom({ intent: 'Check the door opens' }, 10), 'Check the…');
});

test("a machine whose tool switches turn open_test_copy off never takes a copy, picked or named (TOOLS_MACHINE_ARGUMENT)", () => {
  const r = rules({ machines: { ...allow('agent', 'igloo'), agent: { 'machines.mode': 'both', 'tools.disabled': ['open_test_copy'] } } });
  const p = pick(r);
  assert.deepEqual(p.candidates, ['igloo']);
  assert.deepEqual(p.skipped.map((s) => [s.machine, s.decision.rule, s.decision.detail.tool]), [['agent', 'tools.disabled', 'open_test_copy']]);
  const named = pick(r, { asked: 'agent' });
  assert.equal(named.refusal.rule, 'tools.disabled');
  assert.match(named.refusal.summary, /'agent' has open_test_copy turned off/);
  const everywhere = rules({ global: { 'tools.disabled': ['open_test_copy'] }, machines: allow('agent', 'igloo') });
  assert.deepEqual(pick(everywhere).skipped.map((x) => x.decision.rule), ['tools.disabled', 'tools.disabled'], 'off everywhere: no machine takes one');
  assert.equal(pick(everywhere).refusal.rule, 'machines.mode');
});

test('DEVICES_UNANSWERED_SKIPS_PLAYTESTS (DE, 2026-12-12): a machine whose app let a request time out is passed over and the copy goes to another; asked for by name, the refusal names the call it did not answer', () => {
  const r = rules({ machines: allow('agent', 'mac2') });
  const machines = [up('agent', { unanswered: { method: 'host.listStudioProcesses', at: '2026-12-12T18:14:55.000Z' } }), up('mac2')];
  const p = pick(r, { machines });
  assert.deepEqual(p.candidates, ['mac2']);
  const skip = p.skipped.find((x) => x.machine === 'agent');
  assert.equal(skip.decision.constant, 'devices.DEVICES_UNANSWERED_SKIPS_PLAYTESTS');
  assert.equal(said(r, { ...skip.decision }), "'agent' did not answer host.listStudioProcesses the last time the gateway asked: test copies go to other machines until it answers again (fixed in code: devices.DEVICES_UNANSWERED_SKIPS_PLAYTESTS)");
  const asked = pick(r, { machines, asked: 'agent' });
  assert.deepEqual(asked.candidates, []);
  assert.equal(asked.refusal.constant, 'devices.DEVICES_UNANSWERED_SKIPS_PLAYTESTS');
  assert.deepEqual(pick(r, { machines: [up('agent', { unanswered: null }), up('mac2')] }).candidates, ['agent', 'mac2'], 'answering again, it takes copies again');
});

test("a refused pick says whose fault it is: a down machine the gateway's, only signed-out machines the user's, a wrong name the caller's", () => {
  const r = rules({ machines: allow('agent', 'mac2') });
  const fault = (p) => refusalFault(p.refusal, said(r, p.refusal));
  const out = { signIn: 'signed_out' };
  assert.equal(fault(pick(r, { asked: 'agent', machines: [up('win'), up('agent', { state: 'down' }), up('mac2')] })), 'gateway');
  assert.equal(fault(pick(r, { asked: 'agent', machines: [up('win'), up('agent', out), up('mac2')] })), 'user');
  assert.equal(fault(pick(r, { machines: [up('win'), up('agent', out), up('mac2', out)] })), 'user');
  assert.equal(fault(pick(r, { machines: [up('win'), up('agent', out), up('mac2', { state: 'down' })] })), 'gateway');
  assert.equal(fault(pick(r, { asked: 'nowhere' })), 'yours');
  assert.equal(fault(pick(r, { asked: 'igloo' })), 'user', "its Mode is the user's choice");
});

test('playtests.takeOutFailingMachines: a machine out of the pool is passed over; asked for by name, the refusal says why and when its trial is; its own trial may go there', () => {
  const r = rules({ machines: allow('igloo', 'agent') });
  const outOfPool = { why: '2 test copies in a row did not open there', when: 'its next trial is at 12:10Z' };
  const machines = [up('igloo', { outOfPool }), up('agent')];
  assert.deepEqual(pick(r, { machines }).candidates, ['agent']);
  const asked = pick(r, { machines, asked: 'igloo' });
  assert.deepEqual([asked.candidates, asked.passing, asked.refusal.rule], [[], true, 'playtests.takeOutFailingMachines']);
  assert.match(said(r, asked.refusal), /'igloo' is out of the playtest pool: 2 test copies in a row did not open there\. .*once a trial passes there \(its next trial is at 12:10Z\)/);
  // Away as well: that is the reason given, since no trial can run either.
  assert.equal(pick(r, { machines: [up('igloo', { state: 'down', outOfPool })], asked: 'igloo' }).refusal.rule, 'machines.mode');
  assert.deepEqual(pick(r, { machines: [up('igloo', { outOfPool: null })] }).candidates, ['igloo']);
});

test('DEVICES_UPDATES_WAIT_FOR_TESTS: a machine whose app is about to update takes no new copy; asked for by name, the answer says so and that waiting helps', () => {
  const r = rules({ machines: allow('igloo', 'agent') });
  const machines = [up('igloo', { updating: { version: '3.2.0' } }), up('agent')];
  assert.deepEqual(pick(r, { machines }).candidates, ['agent']);
  const asked = pick(r, { machines, asked: 'igloo' });
  assert.deepEqual([asked.candidates, asked.passing], [[], true]);
  assert.match(said(r, asked.refusal), /'igloo' is about to update its app to 3\.2\.0: it installs when the playtests there end, and test copies go to other machines until it is back/);
});
