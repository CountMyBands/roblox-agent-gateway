// MACHINES_DISPLAY_ASLEEP_SKIPS: a playtest machine whose display Studio logged as off takes no new test copies (a
// Decision), and Devices shows a grey note, until Studio logs it on again. Fake hosts only: never a real machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { Displays, displayStateFrom, parseDisplayScan } from '../src/machines/display.js';
import { pickPlaytestMachines } from '../src/core/playtestPick.js';
import { MACHINES_DISPLAY_ASLEEP_NOTE, MACHINES_DISPLAY_FIRST_SCAN_WAIT_MS, MACHINES_DISPLAY_OFF_HOLDS_MS } from '../src/constants/machines.js';
import { FakeClock, FakePlaceHost } from '../src/machines/placeHostFake.js';
import { mockMachine, startGateway, waitFor } from './helpers.mjs';
import { macDisplayScan } from '../src/machines/hosts/mac.js';
import { psDisplayScan } from '../src/machines/hosts/windows.js';

const OFF = '[FLog::StudioHardwareSleepListenerLog] onMonitorOff';
const ON = '[FLog::StudioHardwareSleepListenerLog] onMonitorOn';
const T0 = Date.parse('2030-01-01T10:00:00.000Z');
/** @param {number} ms @param {string} what */
const line = (ms, what) => `${new Date(T0 + ms).toISOString()},12.5,1a2b,6 ${what}`;

test('parseDisplayScan: the newest display line across every log wins, with the Studio count', () => {
  const scan = parseDisplayScan(['STUDIOS 2', 'LOG a_last.log', line(5_000, OFF), 'LOG b_last.log', line(1_000, ON), 'LOG c_last.log', `${'MARK'}true`].join('\r\n'));
  assert.equal(scan.studios, 2);
  assert.deepEqual(scan.last, { at: T0 + 5_000, on: false });
  assert.deepEqual(parseDisplayScan('STUDIOS 0\nLOG a_last.log\n'), { studios: 0, last: null });
});

test('displayStateFrom: off while a Studio runs; with none running, off only for MACHINES_DISPLAY_OFF_HOLDS_MS', () => {
  const off = { at: T0, on: false };
  assert.equal(displayStateFrom({ studios: 1, last: off }, T0 + 10 * MACHINES_DISPLAY_OFF_HOLDS_MS).state, 'asleep');
  assert.equal(displayStateFrom({ studios: 0, last: off }, T0 + MACHINES_DISPLAY_OFF_HOLDS_MS - 1).state, 'asleep');
  assert.equal(displayStateFrom({ studios: 0, last: off }, T0 + MACHINES_DISPLAY_OFF_HOLDS_MS + 1).state, 'unknown');
  assert.equal(displayStateFrom({ studios: 1, last: { at: T0, on: true } }, T0).state, 'awake');
  assert.equal(displayStateFrom({ studios: 3, last: null }, T0).state, 'unknown');
});

function world() {
  const rules = createRegistry();
  const activity = new Activity(rules);
  /** @type {Record<string, string>} */
  const scans = { home: '', edu: '' };
  let t = T0 + 60_000;
  let changed = 0;
  const hostFor = (/** @type {string} */ m) => ({ host: /** @type {*} */ ({ os: 'windows', scanDisplay: async () => scans[m] ?? '' }) });
  const displays = new Displays({ hostFor, machines: () => ['home', 'edu'], activity, now: () => t, changed: () => { changed += 1; }, timers: false });
  return { activity, scans, displays, advance: (/** @type {number} */ ms) => { t += ms; }, changes: () => changed };
}

/** @param {Activity} activity */
const asleepDecisions = (activity) => activity.list().filter((e) => e.kind === 'decision' && /** @type {*} */ (e).constant === 'machines.MACHINES_DISPLAY_ASLEEP_SKIPS');

test('MACHINES_DISPLAY_ASLEEP_SKIPS: a logged "display off" marks the machine once (a Decision and a grey note); "on" clears it', async () => {
  const w = world();
  w.scans.home = ['STUDIOS 3', 'LOG x_last.log', line(0, OFF)].join('\n');
  w.scans.edu = ['STUDIOS 1', 'LOG y_last.log', line(0, ON)].join('\n');
  await w.displays.tick();
  await w.displays.tick();
  assert.equal(w.displays.isAsleep('home'), true);
  assert.equal(w.displays.isAsleep('edu'), false);
  const decided = asleepDecisions(w.activity);
  assert.equal(decided.length, 1, 'one Decision per fall asleep, not one per check');
  assert.equal(/** @type {*} */ (decided[0]).action, 'skip');
  assert.match(/** @type {*} */ (decided[0]).summary, /^'home''s display is asleep .*new test copies go to other machines until it wakes$/);
  const note = w.displays.noteOf('home');
  assert.equal(note?.card, MACHINES_DISPLAY_ASLEEP_NOTE.card);
  assert.equal(note?.since, new Date(T0).toISOString());
  assert.equal(w.displays.noteOf('edu'), null);
  assert.equal(w.changes(), 2, 'the playtest line looks again when a machine falls asleep, and on each first scan');
  w.scans.home = ['STUDIOS 3', 'LOG x_last.log', line(30_000, ON)].join('\n');
  await w.displays.tick();
  assert.equal(w.displays.isAsleep('home'), false);
  assert.equal(w.changes(), 3, 'and when it wakes');
  assert.ok(w.activity.list().some((e) => /** @type {*} */ (e).message === "'home''s display is on again: it takes test copies again"));
  assert.deepEqual(w.displays.summary().home.display, 'awake');
});

test('MACHINES_DISPLAY_ASLEEP_SKIPS: with no Studio left there to log a wake, the mark lifts after MACHINES_DISPLAY_OFF_HOLDS_MS', async () => {
  const w = world();
  w.scans.home = ['STUDIOS 0', 'LOG x_last.log', line(0, OFF)].join('\n');
  await w.displays.tick();
  assert.equal(w.displays.isAsleep('home'), true);
  w.advance(MACHINES_DISPLAY_OFF_HOLDS_MS);
  await w.displays.tick();
  assert.equal(w.displays.isAsleep('home'), false);
  assert.equal(w.displays.summary().home.display, 'unknown');
});

test('MACHINES_DISPLAY_ASLEEP_SKIPS: a failed scan keeps the last state; a machine no longer watched drops it', async () => {
  const rules = createRegistry();
  const activity = new Activity(rules);
  let fail = false;
  let watched = ['home'];
  const host = { scanDisplay: async () => { if (fail) throw new Error('ssh down'); return `STUDIOS 1\n${line(0, OFF)}`; } };
  const displays = new Displays({ hostFor: () => ({ host: /** @type {*} */ (host) }), machines: () => watched, activity, now: () => T0, timers: false });
  await displays.tick();
  fail = true;
  await displays.tick();
  assert.equal(displays.isAsleep('home'), true);
  watched = [];
  await displays.tick();
  assert.equal(displays.isAsleep('home'), false);
  assert.equal(displays.noteOf('home'), null);
});

test('MACHINES_DISPLAY_ASLEEP_SKIPS: the test copy pick passes a sleeping machine over, with a Decision naming the constant', () => {
  const rules = createRegistry();
  rules.useValues({ machines: { edu: { 'playtests.allowed': true }, home: { 'playtests.allowed': true } } });
  const machines = [
    { id: 'edu', enabled: true, state: /** @type {const} */ ('connected'), studioTools: true, displayAsleep: true },
    { id: 'home', enabled: true, state: /** @type {const} */ ('connected'), studioTools: true },
  ];
  const pick = pickPlaytestMachines({ rules, machines, hub: 'win' });
  assert.deepEqual(pick.candidates, ['home']);
  const skipped = pick.skipped.find((s) => s.machine === 'edu');
  assert.equal(/** @type {*} */ (skipped?.decision).constant, 'machines.MACHINES_DISPLAY_ASLEEP_SKIPS');
  assert.equal(skipped?.reason, "'edu''s display is asleep");
});

test('MACHINES_DISPLAY_ASLEEP_SKIPS: the hosts\' scans read only, print the Studio count first, and end with the mark', () => {
  for (const script of [psDisplayScan(), macDisplayScan()]) {
    assert.match(script, /STUDIOS/);
    assert.match(script, /onMonitorO\(ff\|n\)/);
    assert.doesNotMatch(script, /Add-Type|Set-Content|Remove-Item|New-Item|powercfg|\brm\b|caffeinate/);
  }
});

test('MACHINES_DISPLAY_FIRST_SCAN_WAIT_MS: a machine not scanned yet is pending and its scan starts; the line looks again once it lands; a scan that never answers stops holding it', async () => {
  const rules = createRegistry();
  const activity = new Activity(rules);
  let t = T0 + 60_000;
  let changed = 0;
  /** @type {(v: string) => void} */
  let answer = () => {};
  let scans = 0;
  const host = { scanDisplay: () => { scans += 1; return new Promise((resolve) => { answer = resolve; }); } };
  const displays = new Displays({ hostFor: () => ({ host: /** @type {*} */ (host) }), machines: () => ['home'], activity, now: () => t, changed: () => { changed += 1; }, timers: false });
  assert.equal(displays.pending('win'), false, 'only the watched playtest machines');
  assert.equal(displays.pending('home'), true);
  assert.equal(displays.pending('home'), true);
  assert.equal(scans, 1, 'one scan on its way, not one per look');
  answer(`STUDIOS 2\n${line(0, ON)}`);
  await new Promise((r) => setImmediate(r));
  assert.equal(displays.pending('home'), false);
  assert.equal(displays.isAsleep('home'), false);
  assert.equal(changed, 1, 'its first scan wakes the line even when awake');

  const stuck = new Displays({ hostFor: () => ({ host: /** @type {*} */ ({ scanDisplay: () => new Promise(() => {}) }) }), machines: () => ['home'], activity, now: () => t, timers: false });
  assert.equal(stuck.pending('home'), true);
  t += MACHINES_DISPLAY_FIRST_SCAN_WAIT_MS;
  assert.equal(stuck.pending('home'), false, 'never held past MACHINES_DISPLAY_FIRST_SCAN_WAIT_MS');
});

test('MACHINES_DISPLAY_PICK_WAIT_MS: ready() waits for the first scan; a scanned machine answers at once; the pick passes a pending machine over', async () => {
  const rules = createRegistry();
  const activity = new Activity(rules);
  const displays = new Displays({ hostFor: () => ({ host: /** @type {*} */ ({ scanDisplay: async () => `STUDIOS 1\n${line(0, OFF)}` }) }), machines: () => ['home'], activity, now: () => T0 + 60_000, timers: false });
  await displays.ready('home', 5_000);
  assert.equal(displays.isAsleep('home'), true, 'read before the pick');
  await displays.ready('home', 5_000);

  rules.useValues({ machines: { edu: { 'playtests.allowed': true }, home: { 'playtests.allowed': true } } });
  const pick = pickPlaytestMachines({ rules, machines: [
    { id: 'edu', enabled: true, state: /** @type {const} */ ('connected'), studioTools: true, displayPending: true },
    { id: 'home', enabled: true, state: /** @type {const} */ ('connected'), studioTools: true },
  ], hub: 'win' });
  assert.deepEqual(pick.candidates, ['home']);
  assert.equal(/** @type {*} */ (pick.skipped.find((s) => s.machine === 'edu')?.decision).constant, 'machines.MACHINES_DISPLAY_FIRST_SCAN_WAIT_MS');
});

test('MACHINES_DISPLAY_ASLEEP_SKIPS end to end: right after a gateway start, a machine whose display is asleep is never picked, before any interval passes', async (t) => {
  const hosts = new Map();
  const g = await startGateway([mockMachine('win'), mockMachine('home')], {
    mode: 'full',
    values: [{ rule: 'playtests.allowed', scope: 'machine', target: 'home', value: true }, { rule: 'playtests.allowed', scope: 'machine', target: 'win', value: true }],
    deps: { placeHost: (/** @type {string} */ machine) => {
      if (!hosts.has(machine)) {
        const host = new FakePlaceHost({ machine, clock: new FakeClock() });
        host.displayScan = machine === 'home' ? `STUDIOS 2\nLOG a_last.log\n${line(0, OFF)}` : `STUDIOS 1\nLOG b_last.log\n${line(0, ON)}`;
        hosts.set(machine, host);
      }
      return hosts.get(machine);
    } },
  });
  t.after(() => g.close());
  const router = g.gw.router;
  // The very first look, with no scan yet: home is passed over while its scan runs, never picked.
  const first = router.pickPlaytestMachines({});
  assert.ok(!first.candidates.includes('home'), `home was offered before its display was read: ${JSON.stringify(first.candidates)}`);
  await waitFor(() => g.gw.features.displays.states.has('home'), 5000, 'home\'s first display scan');
  const later = router.pickPlaytestMachines({});
  assert.ok(!later.candidates.includes('home'), 'asleep once read');
  assert.ok(later.candidates.includes('win'), 'an awake machine is offered');
});
