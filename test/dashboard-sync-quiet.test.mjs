// Alex (2026-12-06): "why are these warnings tho what if i just dont want to sync right now". A dropped Rojo sync is
// quiet (grey "Not syncing", a Reconnect button, no banner, border or header alert) unless the gateway really is
// reconnecting it and keeps failing, or an agent's run needs it; never red, and "Reconnecting" only while retrying.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const U = await import('../dashboard/ui.js');
const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');

test('syncDownLoud: quiet unless retrying with several failed tries, or needed', () => {
  assert.equal(U.syncDownLoud(null), null);
  assert.equal(U.syncDownLoud({ retrying: false, tries: 0 }), null, 'a pick-only drop (never retried) is quiet');
  assert.equal(U.syncDownLoud({ retrying: false, tries: 5 }), null, 'gave up: quiet, not red');
  assert.equal(U.syncDownLoud({ retrying: true, tries: U.SYNC_RETRY_WARN_TRIES - 1 }), null, 'a first few tries stay grey');
  assert.equal(U.syncDownLoud({ retrying: true, tries: U.SYNC_RETRY_WARN_TRIES }), 'warn');
  assert.equal(U.syncDownLoud({ retrying: false, tries: 0, needed: true }), 'warn', 'nothing reconnects it and a copy was made since: Alex reconnects it');
  // Alex 2026-12-07: "Why does it say it needs to sync if its already syncing" (Hollow Game on igloo, waiting for Play
  // to end after a deploy, while run_playtest copies of Hollow Game were made): amber only when Alex has to act.
  assert.equal(U.syncDownLoud({ retrying: true, tries: 0, needed: true, waitingPlay: true }), null, 'paused for Play: the gateway reconnects it in Edit');
  assert.equal(U.syncDownLoud({ retrying: true, tries: 1, needed: true }), null, 'the gateway is still reconnecting it');
  assert.equal(U.syncDownLoud({ retrying: true, tries: U.SYNC_RETRY_WARN_TRIES, waitingPlay: true }), null);
});

test('syncDownStatus: "Resumes after Play" in grey while the reconnect waits for Edit; amber tips say what to do', () => {
  assert.deepEqual(U.syncDownStatus({ retrying: true, tries: 0, needed: true, waitingPlay: true }, 'Hollow Game'),
    { word: 'Resumes after Play', key: 'resumesAfterPlay', tip: 'The sync with Hollow Game is paused while the window is in Play; it reconnects by itself in Edit', tone: 'idle' });
  assert.match(U.syncDownStatus({ retrying: false, needed: true }, 'x').tip, /Reconnect the sync with x$/);
  assert.match(U.syncDownStatus({ retrying: true, tries: 4 }, 'x').tip, /Reconnect it by hand/);
  for (const sd of [{ retrying: false, needed: true }, { retrying: true, tries: 4 }]) assert.doesNotMatch(U.syncDownStatus(sd, 'x').tip, /agent's run/, 'never blames a run Alex cannot act on');
});

test('syncDownStatus: grey words when quiet, "Reconnecting" only while retrying, never crit', () => {
  assert.deepEqual(U.syncDownStatus({ retrying: false, tries: 0 }, 'its too soon for that'),
    { word: 'Not syncing', state: 'notSyncing', tip: 'Not syncing with its too soon for that', tone: 'idle' });
  assert.equal(U.syncDownStatus({ retrying: true, tries: 1 }, 'x').word, 'Reconnecting');
  assert.equal(U.syncDownStatus({ retrying: true, tries: 1 }, 'x').tone, 'idle');
  assert.equal(U.syncDownStatus({ retrying: true, tries: 4 }, 'x').word, 'Sync retrying');
  assert.equal(U.syncDownStatus({ retrying: false, needed: true }, 'x').word, 'Sync needed');
  for (const sd of [{ retrying: false }, { retrying: true, tries: 9 }, { needed: true }]) assert.notEqual(U.syncDownStatus(sd, 'x').tone, 'crit');
});

test('no red "Sync down" anywhere, and the header alert waits for syncDownLoud', () => {
  for (const f of ['../dashboard/views/devices.js', '../dashboard/views/projects.js', '../dashboard/app.js']) {
    const js = read(f);
    assert.ok(!/'Sync down'|sync down`|dropped · retrying/.test(js), `${f} still says Sync down`);
  }
  const app = read('../dashboard/app.js');
  assert.match(app, /else if \(syncDownLoud\(r\.syncDown\)\)/);
  assert.doesNotMatch(app, /r\.syncDown && !r\.syncDown\.retrying/, 'a dropped sync is not a broken device');
});
