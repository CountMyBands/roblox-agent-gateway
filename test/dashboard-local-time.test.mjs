// Every time a person sees is in their own time zone (the user 2026-12-08: "make sure that everything in the app is
// in local time"): one set of helpers in dashboard/ui.js; stored data and agents' results stay UTC ISO.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const { localTime, localClock, localDateTime, localizeTimes } = await import('../dashboard/ui.js');
const HM = { hour: 'numeric', minute: '2-digit' };
const HMS = { ...HM, second: '2-digit' };

test('localTime / localClock: the viewer\'s clock, nothing for no time', () => {
  const iso = '2026-12-08T01:36:28.000Z';
  assert.equal(localTime(iso), new Date(iso).toLocaleTimeString([], HM));
  assert.equal(localClock(iso), new Date(iso).toLocaleTimeString([], HMS));
  assert.equal(localTime(null), '');
  assert.equal(localClock('not a time'), '');
});

test('localDateTime: Today / Yesterday / a short date', () => {
  const now = Date.now();
  assert.match(localDateTime(now), /^Today, /);
  assert.match(localDateTime(now - 24 * 3600 * 1000), /^Yesterday, /);
  assert.doesNotMatch(localDateTime('2020-03-04T10:00:00Z'), /^(Today|Yesterday)/);
});

test('localizeTimes: the gateway\'s UTC times in a text become local; other text is untouched', () => {
  const at = '2026-12-08T01:40:00.000Z';
  assert.equal(localizeTimes('paused since 01:36:28Z for Play', at), `paused since ${new Date('2026-12-08T01:36:28Z').toLocaleTimeString([], HMS)} for Play`);
  assert.equal(localizeTimes('started 01:36Z', at), `started ${new Date('2026-12-08T01:36:00Z').toLocaleTimeString([], HM)}`);
  assert.equal(localizeTimes('uploaded on 2026-12-08T01:36:28.511Z as Image', at), `uploaded on ${localDateTime('2026-12-08T01:36:28.511Z')} as Image`);
  assert.equal(localizeTimes('a clock time just before midnight UTC, said just after it: 23:59Z', '2026-12-08T00:01:00Z'),
    `a clock time just before midnight UTC, said just after it: ${new Date('2026-12-07T23:59:00Z').toLocaleTimeString([], HM)}`);
  assert.equal(localizeTimes('port 34872, build 3.0.12'), 'port 34872, build 3.0.12');
  assert.equal(localizeTimes(undefined), undefined);
});

test('no view formats a clock time itself: they use the ui.js helpers', () => {
  for (const f of fs.readdirSync(new URL('../dashboard/views/', import.meta.url)).filter((n) => n.endsWith('.js'))) {
    const src = fs.readFileSync(new URL(`../dashboard/views/${f}`, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /toLocaleTimeString|getHours\(\)|toISOString\(\)\.slice\(11/, `${f} formats a time itself`);
  }
});
