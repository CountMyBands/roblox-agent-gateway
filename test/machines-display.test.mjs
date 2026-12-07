// MACHINES_DISPLAY_ASLEEP_SKIPS: a Windows playtest machine whose display Studio logged as off takes no new test
// copies (a Decision), and Devices shows a grey note, until Studio logs it on again. Fail closed
// (MACHINES_DISPLAY_UNREAD_TAKES_NONE): one not read yet, or whose read failed, takes none either. Fake hosts only:
// never a real machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { Displays, displayStateFrom, parseDisplayScan } from '../src/machines/display.js';
import { pickPlaytestMachines } from '../src/core/playtestPick.js';
import { MACHINES_DISPLAY_ASLEEP_NOTE, MACHINES_DISPLAY_RETRY_MS, MACHINES_DISPLAY_SCAN_TIMEOUT_MS, MACHINES_DISPLAY_UNREAD_NOTE } from '../src/constants/machines.js';
import { psDisplayScan } from '../src/machines/hosts/windows.js';
import { FakeClock, FakePlaceHost } from '../src/machines/placeHostFake.js';
import { mockMachine, startGateway, waitFor } from './helpers.mjs';

const OFF = '[FLog::StudioHardwareSleepListenerLog] onMonitorOff';
const ON = '[FLog::StudioHardwareSleepListenerLog] onMonitorOn';
const T0 = Date.parse('2030-01-01T10:00:00.000Z');
const HOUR = 60 * 60_000;
/** @param {number} ms @param {string} what */
const line = (ms, what) => `${new Date(T0 + ms).toISOString()},12.5,1a2b,6 ${what}`;
const settle = () => new Promise((r) => setImmediate(r));

test('parseDisplayScan: the newest display line across every log wins, with the Studio count', () => {
  const scan = parseDisplayScan(['STUDIOS 2', 'LOG a_last.log', line(5_000, OFF), 'LOG b_last.log', line(1_000, ON), 'LOG c_last.log', 'GATEWAY_JSON:true'].join('\r\n'));
  assert.equal(scan.studios, 2);
  assert.deepEqual(scan.last, { at: T0 + 5_000, on: false });
  assert.deepEqual(parseDisplayScan('STUDIOS 0\nLOG a_last.log\n'), { studios: 0, last: null, monitors: [] });
});

test('MACHINES_DISPLAY_FROM_WINDOWS: Windows saying a monitor is on makes it awake; Windows never makes it asleep (Studio\'s line decides)', () => {
  const scan = (/** @type {string[]} */ monitors, /** @type {string} */ studio) => displayStateFrom(parseDisplayScan(['STUDIOS 0', ...monitors, 'LOG a_last.log', studio].join('\r\n')));
  // home 2026-12-07: Studio's last line said off, and Windows said 8 (Off Line): Studio's line decides.
  assert.deepEqual(scan(['MONITOR 8 DISPLAY\\VIZ0043\\5&22865EC3&0&UID4352'], line(0, OFF)), { state: 'asleep', at: T0, via: 'studio' });
  // edu 2026-12-07: its Studios logged the display on while Windows still said 8: awake, never held by Windows.
  assert.deepEqual(scan(['MONITOR 8 DISPLAY\\SDC4164\\4&38654ACC&0&UID8388688'], line(0, ON)), { state: 'awake', at: T0, via: 'studio' });
  // The screen woken with no Studio open: Studio's old "off" no longer holds it.
  assert.deepEqual(scan(['MONITOR 3 DISPLAY\\VIZ0043\\5&22865EC3&0&UID4352'], line(0, OFF)), { state: 'awake', at: null, via: 'windows' });
  // Any monitor on is enough; monitors all off or in power save say nothing.
  assert.equal(scan(['MONITOR 8 DISPLAY\\A\\1', 'MONITOR 3 DISPLAY\\B\\2'], line(0, OFF)).state, 'awake');
  assert.deepEqual(scan(['MONITOR 8 DISPLAY\\A\\1', 'MONITOR 15 DISPLAY\\B\\2'], line(0, ON)), { state: 'awake', at: T0, via: 'studio' });
  // Windows saying neither (no monitor listed, no value, or another value): Studio's line decides.
  assert.deepEqual(scan([], line(0, OFF)), { state: 'asleep', at: T0, via: 'studio' });
  assert.deepEqual(scan(['MONITOR  DISPLAY\\A\\1'], line(0, ON)), { state: 'awake', at: T0, via: 'studio' });
  assert.deepEqual(scan(['MONITOR 2 DISPLAY\\A\\1'], line(0, OFF)), { state: 'asleep', at: T0, via: 'studio' });
  assert.equal(scan(['MONITOR 2 DISPLAY\\A\\1'], '').state, 'unknown');
});

test('MACHINES_DISPLAY_FROM_WINDOWS: a machine held asleep is let go at the next read once Windows says a monitor is on, with no Studio open', async () => {
  const w = world();
  w.scans.home = ['STUDIOS 0', 'MONITOR 8 DISPLAY\\A\\1', 'LOG x_last.log', line(0, OFF)].join('\n');
  w.scans.edu = ['STUDIOS 0', 'MONITOR 3 DISPLAY\\B\\2'].join('\n');
  await w.displays.tick();
  assert.equal(w.displays.isAsleep('home'), true);
  assert.equal(w.displays.isAsleep('edu'), false);
  assert.match(String(decisions(w.activity, 'machines.MACHINES_DISPLAY_ASLEEP_SKIPS')[0]?.summary), /Studio logged it at/);
  w.scans.home = ['STUDIOS 0', 'MONITOR 3 DISPLAY\\A\\1', 'LOG x_last.log', line(0, OFF)].join('\n');
  w.advance(60_000);
  await w.displays.tick();
  assert.equal(w.displays.isAsleep('home'), false);
  assert.equal(w.displays.noteOf('home'), null);
  assert.ok(w.activity.list().some((e) => /home''s display is on again \(Windows says a monitor is on\)/.test(String(/** @type {*} */ (e).message ?? ''))));
});

test('displayStateFrom: the newest line stands, even hours later with no Studio running (nothing could have seen it wake)', () => {
  assert.equal(displayStateFrom({ studios: 0, last: { at: T0, on: false } }).state, 'asleep');
  assert.equal(displayStateFrom({ studios: 3, last: { at: T0, on: true } }).state, 'awake');
  assert.equal(displayStateFrom({ studios: 3, last: null }).state, 'unknown', 'no Studio there ever logged it');
});

/** @param {{os?: string}} [o] */
function world({ os = 'windows' } = {}) {
  const rules = createRegistry();
  const activity = new Activity(rules);
  /** @type {Record<string, string|Error|null>} null: never answers */
  const scans = { home: '', edu: '' };
  let t = T0 + 60_000;
  let changed = 0;
  let reads = 0;
  const hostFor = (/** @type {string} */ m) => ({ host: /** @type {*} */ ({ os, scanDisplay: () => { reads += 1; const s = scans[m]; return s === null ? new Promise(() => {}) : s instanceof Error ? Promise.reject(s) : Promise.resolve(s ?? ''); } }) });
  const displays = new Displays({ hostFor, machines: () => ['home', 'edu'], activity, now: () => t, changed: () => { changed += 1; }, timers: false });
  return { activity, scans, displays, advance: (/** @type {number} */ ms) => { t += ms; }, changes: () => changed, reads: () => reads };
}

/** @param {Activity} activity @param {string} constant */
const decisions = (activity, constant) => activity.list().filter((e) => e.kind === 'decision' && /** @type {*} */ (e).constant === constant);

test('MACHINES_DISPLAY_ASLEEP_SKIPS: a logged "display off" marks the machine once (a Decision and a grey note); "on" clears it', async () => {
  const w = world();
  w.scans.home = ['STUDIOS 3', 'LOG x_last.log', line(0, OFF)].join('\n');
  w.scans.edu = ['STUDIOS 1', 'LOG y_last.log', line(0, ON)].join('\n');
  await w.displays.tick();
  await w.displays.tick();
  assert.equal(w.displays.isAsleep('home'), true);
  assert.equal(w.displays.isAsleep('edu'), false);
  const decided = decisions(w.activity, 'machines.MACHINES_DISPLAY_ASLEEP_SKIPS');
  assert.equal(decided.length, 1, 'one Decision per fall asleep, not one per read');
  assert.match(/** @type {*} */ (decided[0]).summary, /^'home''s display is asleep .*new test copies go to other machines until it wakes$/);
  assert.equal(w.displays.noteOf('home')?.card, MACHINES_DISPLAY_ASLEEP_NOTE.card);
  assert.equal(w.displays.noteOf('home')?.since, new Date(T0).toISOString());
  assert.equal(w.displays.noteOf('edu'), null);
  assert.equal(w.changes(), 2, 'the line looks again when a machine falls asleep, and on each first read');
  w.scans.home = ['STUDIOS 3', 'LOG x_last.log', line(30_000, ON)].join('\n');
  await w.displays.tick();
  assert.equal(w.displays.isAsleep('home'), false);
  assert.equal(w.changes(), 3, 'and when it wakes');
  assert.ok(w.activity.list().some((e) => /** @type {*} */ (e).message === "'home''s display is on again: it takes test copies again"));
});

test('MACHINES_DISPLAY_UNREAD_TAKES_NONE: an old "off" with no Studio left stays asleep (3.0.194 let it fade and home took copies)', async () => {
  const w = world();
  w.scans.home = ['STUDIOS 0', 'LOG x_last.log', line(0, OFF)].join('\n');
  w.advance(5 * HOUR);
  await w.displays.tick();
  assert.equal(w.displays.isAsleep('home'), true);
  assert.equal(w.displays.pending('home'), false);
});

test('MACHINES_DISPLAY_UNREAD_TAKES_NONE: a machine not read yet is held and its read starts; a failed or timed-out read keeps it held, says why once, and retries', async () => {
  const w = world();
  w.scans.home = new Error('ssh: connect timed out');
  assert.equal(w.displays.pending('home'), true, 'never read: held');
  assert.equal(w.displays.pending('home'), true);
  assert.equal(w.reads(), 1, 'one read on its way, not one per look');
  await settle();
  assert.equal(w.displays.pending('home'), true, 'a failed read keeps it held');
  assert.equal(w.displays.noteOf('home')?.card, MACHINES_DISPLAY_UNREAD_NOTE.card, 'Devices says why');
  const failed = decisions(w.activity, 'machines.MACHINES_DISPLAY_UNREAD_TAKES_NONE');
  assert.equal(failed.length, 1);
  assert.match(/** @type {*} */ (failed[0]).summary, /^Could not read 'home''s display \(ssh: connect timed out\): it takes no new test copies until a read says it is awake/);
  assert.equal(w.reads(), 1, 'not read again before MACHINES_DISPLAY_RETRY_MS');
  w.advance(MACHINES_DISPLAY_RETRY_MS);
  w.scans.home = ['STUDIOS 1', 'LOG x_last.log', line(0, ON)].join('\n');
  assert.equal(w.displays.pending('home'), true);
  await settle();
  assert.equal(w.reads(), 2);
  assert.equal(w.displays.pending('home'), false, 'read as awake: it takes copies again');
  assert.equal(decisions(w.activity, 'machines.MACHINES_DISPLAY_UNREAD_TAKES_NONE').length, 1, 'said once per spell, not per failed read');
});

test('MACHINES_DISPLAY_SCAN_TIMEOUT_MS: a read that never answers counts as failed', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const w = world();
  w.scans.home = null;
  const read = w.displays.check('home');
  t.mock.timers.tick(MACHINES_DISPLAY_SCAN_TIMEOUT_MS);
  const s = await read;
  assert.equal(s?.state, 'unread');
  assert.match(s?.error ?? '', /no answer in \d+ s/);
  assert.equal(w.displays.pending('home'), true);
});

test('MACHINES_DISPLAY_UNREAD_TAKES_NONE: a Mac (no display lines in its Studio logs) is never held or marked', async () => {
  const w = world({ os: 'mac' });
  w.scans.home = '';
  assert.equal(w.displays.pending('home'), false);
  await w.displays.tick();
  assert.equal(w.displays.isAsleep('home'), false);
  assert.equal(w.reads(), 0, 'nothing read on a Mac');
});

test('MACHINES_DISPLAY_PICK_WAIT_MS: ready() waits for the read; a read machine answers at once; the pick passes a held machine over with a Decision', async () => {
  const w = world();
  w.scans.home = `STUDIOS 1\n${line(0, OFF)}`;
  await w.displays.ready('home', 5_000);
  assert.equal(w.displays.isAsleep('home'), true, 'read before the pick');
  await w.displays.ready('home', 5_000);
  assert.equal(w.reads(), 1);

  const rules = createRegistry();
  rules.useValues({ machines: { edu: { 'playtests.allowed': true }, home: { 'playtests.allowed': true } } });
  const pick = pickPlaytestMachines({ rules, machines: [
    { id: 'edu', enabled: true, state: /** @type {const} */ ('connected'), studioTools: true, displayPending: true },
    { id: 'home', enabled: true, state: /** @type {const} */ ('connected'), studioTools: true },
  ], hub: 'win' });
  assert.deepEqual(pick.candidates, ['home']);
  const skipped = pick.skipped.find((s) => s.machine === 'edu');
  assert.equal(/** @type {*} */ (skipped?.decision).constant, 'machines.MACHINES_DISPLAY_UNREAD_TAKES_NONE');
  assert.match(skipped?.reason ?? '', /waiting for its display read/);

  const asleep = pickPlaytestMachines({ rules, machines: [
    { id: 'edu', enabled: true, state: /** @type {const} */ ('connected'), studioTools: true, displayAsleep: true },
    { id: 'home', enabled: true, state: /** @type {const} */ ('connected'), studioTools: true },
  ], hub: 'win' });
  assert.equal(/** @type {*} */ (asleep.skipped.find((s) => s.machine === 'edu')?.decision).constant, 'machines.MACHINES_DISPLAY_ASLEEP_SKIPS');
});

test("the Windows read only reads: the Studio count first, each log's last display line, then the mark", () => {
  const script = psDisplayScan();
  assert.match(script, /STUDIOS/);
  assert.match(script, /onMonitorO\(ff\|n\)/);
  // MACHINES_DISPLAY_FROM_WINDOWS: each real monitor's power state, read only (no Add-Type, no P/Invoke).
  assert.match(script, /Get-CimInstance Win32_DesktopMonitor\|\?\{\$_\.PNPDeviceID -like 'DISPLAY\\\*'\}/);
  assert.doesNotMatch(script, /Add-Type|DllImport|Set-Content|Remove-Item|New-Item|powercfg|Invoke-CimMethod|Set-CimInstance/);
});

/** A gateway whose home logged its display off hours ago and has no Studio open now (21:44Z, 2026-12-07). @param {*} t @param {(m: string) => FakePlaceHost} [made] */
async function restarted(t, made) {
  const hosts = new Map();
  const g = await startGateway([mockMachine('win'), mockMachine('home')], {
    mode: 'full',
    values: [{ rule: 'playtests.allowed', scope: 'machine', target: 'home', value: true }, { rule: 'playtests.allowed', scope: 'machine', target: 'win', value: true }],
    deps: { placeHost: (/** @type {string} */ machine) => {
      if (!hosts.has(machine)) {
        const host = made?.(machine) ?? new FakePlaceHost({ machine, clock: new FakeClock() });
        if (!made) host.displayScan = machine === 'home' ? `STUDIOS 0\nLOG a_last.log\n${line(-5 * HOUR, OFF)}` : `STUDIOS 1\nLOG b_last.log\n${line(0, ON)}`;
        hosts.set(machine, host);
      }
      return hosts.get(machine);
    } },
  });
  t.after(() => g.close());
  return { g, hosts };
}

test('MACHINES_DISPLAY_UNREAD_TAKES_NONE end to end: right after a gateway start, a sleeping home with no Studio open is never offered, before or after its read', async (t) => {
  const { g } = await restarted(t);
  const router = g.gw.router;
  const first = router.pickPlaytestMachines({});
  assert.ok(!first.candidates.includes('home'), `home was offered before its display was read: ${JSON.stringify(first.candidates)}`);
  await waitFor(() => g.gw.features.displays.states.has('home'), 5000, "home's first display read");
  const later = router.pickPlaytestMachines({});
  assert.ok(!later.candidates.includes('home'), 'an old "off" with no Studio running still holds it');
  assert.ok(later.candidates.includes('win'), 'an awake machine is offered');
});

test('MACHINES_DISPLAY_UNREAD_TAKES_NONE end to end: a home whose read keeps failing is never offered', async (t) => {
  const { g } = await restarted(t, (machine) => {
    const host = new FakePlaceHost({ machine, clock: new FakeClock() });
    if (machine === 'home') host.failures.scanDisplay = new Error('ssh: connect timed out');
    else host.displayScan = `STUDIOS 1\nLOG b_last.log\n${line(0, ON)}`;
    return host;
  });
  assert.ok(!g.gw.router.pickPlaytestMachines({}).candidates.includes('home'), 'held before its read');
  await waitFor(() => g.gw.features.displays.states.get('home')?.state === 'unread', 5000, "home's failed read");
  const pick = g.gw.router.pickPlaytestMachines({});
  assert.ok(!pick.candidates.includes('home'));
  assert.ok(pick.candidates.includes('win'));
});
