// The Uploads view's model (dashboard/views/uploads.js) and the API fields it
// reads: per-image verdicts, staged choices turned into the one decision the
// server takes (approve {declineImages} or decline), History items, and
// /api/uploads' `you` (a device without devices.canApprove sees it view-only).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mockMachine, startGateway } from './helpers.mjs';

// The dashboard modules expect a browser; the model functions need none of it.
globalThis.location ??= /** @type {*} */ ({ hash: '', pathname: '/', search: '' });
const U = await import('../dashboard/views/uploads.js');

const request = (over = {}) => ({
  id: 7, state: 'pending', title: 'Upload 4 images', createdAt: new Date().toISOString(),
  project: { name: 'Hollow Game', game: { name: 'Hollow Game' } },
  batch: [0, 1, 2, 3].map((i) => ({ index: i, name: `icon_${i}`, fileName: `icon_${i}.png`, kind: 'image', mimeType: 'image/png', url: `/api/uploads/requests/7/file?i=${i}` })),
  review: { state: 'done', verdict: 'violation', summary: 'one is bad', images: [
    { index: 0, label: 'icon_0.png', verdict: 'clear', reason: '' },
    { index: 1, label: 'icon_1.png', verdict: 'caution', reason: 'a skull' },
    { index: 2, label: 'icon_2.png', verdict: 'violation', reason: 'gore' },
    { index: 3, label: 'icon_3.png', verdict: 'clear', reason: '' },
  ] },
  ...over,
});

test('verdicts and notes come per image from the screening', () => {
  const r = request();
  assert.deepEqual([0, 1, 2, 3].map((i) => U.verdictOf(r, i)), ['clear', 'caution', 'violation', 'clear']);
  assert.equal(U.noteOf(r, 1), 'a skull');
  assert.equal(U.noteOf(r, 0), '');
  assert.equal(U.verdictOf({ ...r, review: { state: 'running' } }, 1), null, 'no verdict while it runs');
  assert.match(U.noteOf({ ...r, review: { state: 'running' } }, 1), /still looking/);
  assert.equal(U.verdictOf({ ...r, review: { state: 'done', verdict: 'clear' } }, 2), 'clear', 'a clear request without per-image verdicts is clear everywhere');
  const orOnly = request({ review: { state: 'done', verdict: 'violation', summary: 'generic summary', images: [] }, ownerReview: { verdict: 'violation', reason: 'summary', flagged: [{ index: 2, label: 'icon_2.png', reason: 'Dense blood splatter' }] } });
  assert.equal(U.noteOf(orOnly, 2), 'Dense blood splatter', 'falls back to ownerReview.flagged reason for tiles and inspector');
});

test('partial upload: images that went up on their own leave the grid and the counts, and show as uploaded', () => {
  const r = request({ screenedOut: [{ index: 2, label: 'icon_2.png', reason: 'gore' }], partial: { at: '2026-12-05T10:00:00.000Z', byIndex: { 0: { index: 0, ok: true, id: '555' }, 3: { index: 3, ok: true, id: '556' } } } });
  assert.deepEqual(U.waitingRows(r).map((x) => x.i), [1], 'only the caution one waits');
  const c = U.countsOf(r);
  assert.deepEqual([c.total, c.waiting, c.flagged, c.uploaded, c.decided], [2, 1, 1, 2, 1], 'the uploaded two are off the card; the left-out one counts as decided');
  const declined = { ...r, state: 'denied', decidedAt: '2026-12-05T10:05:00.000Z' };
  const hist = U.historyItems([declined]);
  // The two early uploads (10:00) are older than the decline (10:05): newest first.
  assert.deepEqual(hist.map((x) => [x.i, x.decision, x.assetId]), [[1, 'Declined', null], [2, 'Declined', null], [0, 'Uploaded', '555'], [3, 'Uploaded', '556']]);
  assert.deepEqual([hist[2].by, hist[2].how], ['Screening (clear)', 'On its own']);
  assert.equal(hist[1].how, 'gore', 'a left-out file says why');
  assert.equal(hist.every((x) => x.reviewable === false), true);
  assert.equal(U.historyItems([{ ...declined, ownerReviewable: true }]).every((x) => x.reviewable), true, 'History offers "Review it myself" on a request the screening declined (UPLOADS_OWNER_REVIEW)');
});

test('History holds what went up too (Alex, 2026-12-05): early uploads of waiting requests and the uploaded files of finished ones, newest first, with who asked', () => {
  const waiting = request({ id: 8, model: 'Claude Opus 5.5', partial: { at: '2026-12-05T10:00:00.000Z', byIndex: { 0: { index: 0, ok: true, id: '555' } } } });
  const done = request({
    id: 6, state: 'completed', model: 'Codex', decidedBy: 'user', approvedBy: 'hub', finishedAt: '2026-12-05T11:00:00.000Z', screenedOut: [{ index: 2, reason: 'gore' }],
    result: { items: [{ index: 0, ok: true, id: '700' }, { index: 1, ok: true, id: '701' }, { index: 2, ok: false, error: 'screening: gore' }, { index: 3, ok: false, error: 'HTTP 400' }] },
  });
  const items = U.historyItems([done], [waiting]);
  assert.deepEqual(items.map((x) => [x.id, x.i, x.decision, x.assetId, x.asked]),
    [[6, 0, 'Uploaded', '700', 'Codex'], [6, 1, 'Uploaded', '701', 'Codex'], [6, 2, 'Declined', null, 'Codex'], [6, 3, 'Failed', null, 'Codex'], [8, 0, 'Uploaded', '555', 'Claude Opus 5.5']]);
  assert.deepEqual(items.map((x) => x.how), ['You approved', 'You approved', 'gore', 'HTTP 400', 'On its own'], 'each says plainly how it got there');
  assert.equal(items.filter((x) => x.id === 8).length, 1, 'a waiting file that has not gone up is not history yet');
  assert.equal(U.historyItems([], []).length, 0);
  const cancelled = request({ id: 5, state: 'cancelled', cancelReason: 'Fixed the knife; re-uploaded', decidedAt: '2026-12-05T09:00:00.000Z' });
  assert.deepEqual(U.historyItems([cancelled]).map((x) => [x.decision, x.how])[0], ['Cancelled', 'Fixed the knife; re-uploaded']);
  // Nothing went up, so nobody uploaded it (QA 2026-12-06: "Uploaded as Someone" on a Cancelled item).
  assert.equal(U.historyItems([{ ...cancelled, account: 'Someone', signer: { label: 'Someone' } }])[0].uploadedAs, '');
});

test("History times are each record's own: decided, else finished, else asked; an expired one reads when it was asked; never now", () => {
  const items = U.historyItems([
    request({ id: 1, state: 'completed', createdAt: '2026-12-05T07:00:00.000Z', decidedAt: '2026-12-05T07:01:00.000Z', finishedAt: '2026-12-05T07:03:00.000Z', result: { items: [{ ok: true, id: 1 }] } }),
    request({ id: 2, state: 'failed', createdAt: '2026-12-05T06:00:00.000Z', decidedAt: null, finishedAt: '2026-12-05T06:05:00.000Z' }),
    // Carried over from v2 unfinished: expired at import time, which is not its own time.
    request({ id: 3, state: 'expired', createdAt: '2026-12-04T20:00:00.000Z', decidedAt: null, finishedAt: '2026-12-05T10:09:00.000Z' }),
    request({ id: 4, state: 'denied', createdAt: null, decidedAt: 'not a date', finishedAt: undefined }),
  ]);
  const at = Object.fromEntries(items.filter((x) => x.i === 0).map((x) => [x.id, x.at]));
  assert.deepEqual(at, { 1: '2026-12-05T07:01:00.000Z', 2: '2026-12-05T06:05:00.000Z', 3: '2026-12-04T20:00:00.000Z', 4: null });
  const early = U.historyItems([], [request({ id: 5, createdAt: '2026-12-05T05:00:00.000Z', partial: { at: '2026-12-05T05:02:00.000Z', byIndex: { 0: { index: 0, ok: true, id: '9' } } } })]);
  assert.equal(early[0].at, '2026-12-05T05:02:00.000Z', 'an early upload reads when it went up');
});

test('the grid puts flagged first (red, then amber, then the rest), each in request order (Alex, 2026-12-04)', () => {
  assert.deepEqual(U.waitingRows(request()).map((x) => x.i), [2, 1, 0, 3]);
  assert.deepEqual(['violation', 'caution', 'clear', null].map(U.flagRank), [0, 1, 2, 2]);
});

test("the detail shows v2's flag text: severity, category, image label, then the reason", () => {
  const concerns = [{ image: 'Image 2: icon_1.png', area: 'Intellectual Property Violations', detail: 'looks like a known brand', severity: 'medium', index: 1 },
    { image: 'Image 3: icon_2.png', area: 'Violent Content and Gore', detail: 'gore', severity: 'high', index: 2 }];
  const r = request({ review: { ...request().review, concerns } });
  assert.deepEqual(U.concernsOf(r, 1), [{ severity: 'medium', area: 'Intellectual Property Violations', image: 'Image 2: icon_1.png', detail: 'looks like a known brand' }], "only this image's concerns");
  assert.deepEqual(U.concernsOf(request(), 1), [{ severity: 'caution', area: '', image: 'icon_1.png', detail: 'a skull' }], 'no concern of its own: its verdict and reason');
  assert.deepEqual(U.concernsOf(r, 0), [], 'a clear image has none');
  assert.deepEqual(U.concernsOf({ ...r, review: { state: 'running' } }, 1), [], 'nothing while it runs');
});

test('some went up on their own (the user 2026-12-08: "why does it say upload 3 images when theres only one"): the head leads with what waits, All counts every image, the chips add up', () => {
  const r = { ...request({ partial: { at: '2026-12-05T10:00:00.000Z', byIndex: { 0: { index: 0, ok: true, id: '555' }, 3: { index: 3, ok: true, id: '556' } } } }), type: 'Images' };
  const c = U.countsOf(r);
  assert.equal(U.leadTitle(r, c), '2 images waiting', 'not "Upload 4 images"');
  assert.deepEqual([c.count, c.waiting, c.flaggedAll, c.clearAll], [4, 2, 2, 2], 'All 4 = Flagged 2 + Clear 2; Waiting 2');
  assert.deepEqual(U.doneRows(r).map((x) => [x.i, x.done]), [[0, 'Uploaded'], [3, 'Uploaded']], 'shown in All, done, in grey');
  const one = { ...r, partial: { at: r.partial.at, byIndex: { 0: { index: 0, ok: true, id: '555' }, 2: { index: 2, ok: false, error: 'x' }, 3: { index: 3, ok: true, id: '556' } } } };
  assert.equal(U.leadTitle(one), '1 image waiting');
  assert.equal(U.leadTitle(request()), 'Upload 4 images', 'nothing done yet: its own title');
  assert.equal(U.nounOf({ type: 'Meshes' }, 1), 'mesh');
  const src = fs.readFileSync(new URL('../dashboard/views/uploads.js', import.meta.url), 'utf-8');
  assert.match(src, /h\('h2', null, leadTitle\(request, c\)\)/, 'the head');
  assert.match(src, /\[gameOf\(r\), leadTitle\(r, c\)\]/, 'the list row');
  // The list row's line under the title says how many are flagged (how many wait when none is), not how many went up (the user 2026-12-20).
  assert.match(src, /`\$\{c\.flagged \? `\$\{c\.flagged\} flagged` : `\$\{c\.waiting\} waiting`\}/, 'the list row says what is flagged');
  assert.doesNotMatch(src, /\$\{c\.uploaded\} uploaded · /, 'not what already went up');
  // The screening's words are never cut off, and the big preview's chip says Expand (the user 2026-12-20: "I want to see the whole thing", "they should say expand").
  const css = fs.readFileSync(new URL('../dashboard/views/uploads.css', import.meta.url), 'utf-8');
  for (const cls of ['up-tile-why', 'up-scr-sum', 'up-unscreened', 'up-q-t']) {
    const rule = css.match(new RegExp(`^\\.${cls} \\{[^}]*\\}`, 'm'))?.[0] ?? '';
    assert.ok(rule, `${cls} has a rule`);
    assert.doesNotMatch(rule, /line-clamp|text-overflow|nowrap|overflow: hidden/, `${cls} shows all of its words`);
  }
  assert.doesNotMatch(src, /up-scr-more|verdictOpen/, 'no More / Less: the whole reason is always there');
  assert.doesNotMatch(src, /zoomIcon\(\), 'Space'/, 'the chip names what it does');
  assert.match(src, /zoomIcon\(\), 'Expand'/);
  assert.match(src, /\['waiting', `Waiting \(\$\{c\.waiting\}\)`\], .*\['all', `All \(\$\{c\.count\}\)`\]/, 'the chips');
});

test('counts: flagged = caution or violation; screened-out and staged images leave the grid', () => {
  const r = request();
  assert.deepEqual(U.countsOf(r), { total: 4, waiting: 4, flagged: 2, clear: 2, count: 4, done: 0, flaggedAll: 2, clearAll: 2, leftOut: 0, staged: 0, decided: 0, uploaded: 0, screening: false, screened: true });
  const partial = request({ screenedOut: [{ index: 2, label: 'icon_2.png', reason: 'gore' }] });
  const staged = new Map([[0, 'approve']]);
  assert.deepEqual(U.waitingRows(partial, staged).map((x) => x.i), [1, 3], 'only what still waits is shown');
  const c = U.countsOf(partial, staged);
  assert.equal(c.decided, 2);
  assert.equal(c.waiting, 2);
  assert.equal(c.leftOut, 1);
});

test('staged choices become one decision only once nothing waits', () => {
  const r = request();
  assert.equal(U.decisionOf(r, new Map([[0, 'approve']])), null, 'rows still wait');
  assert.deepEqual(U.decisionOf(r, new Map([[0, 'approve'], [1, 'decline'], [2, 'decline'], [3, 'approve']])), { kind: 'approve', declineImages: [1, 2] });
  assert.deepEqual(U.decisionOf(r, new Map([[0, 'decline'], [1, 'decline'], [2, 'decline'], [3, 'decline']])), { kind: 'decline' }, 'nothing approved declines the request');
  const partial = request({ screenedOut: [{ index: 2, reason: 'gore' }] });
  assert.deepEqual(U.decisionOf(partial, new Map([[0, 'approve'], [1, 'approve'], [3, 'decline']])), { kind: 'approve', declineImages: [3] }, 'screened-out files are not sent again');
  assert.deepEqual(U.decisionOf(partial, new Map([[0, 'decline'], [1, 'decline'], [3, 'decline']])), { kind: 'decline' });
});

test('History: one item per file with the decision, who decided, when and the asset id', () => {
  const done = request({
    state: 'completed', decidedBy: 'user', approvedBy: 'hub', decidedAt: '2026-12-04T11:02:00.000Z',
    screenedOut: [{ index: 2, label: 'icon_2.png', reason: 'gore' }, { index: 1, label: 'icon_1.png', reason: 'no', by: 'user' }],
    result: { items: [{ ok: true, id: 111 }, { ok: false, error: 'declined: no' }, { ok: false, error: 'screened out: gore' }, { ok: false, error: 'HTTP 500' }] },
  });
  const auto = { ...request({ id: 8, state: 'completed', decidedBy: 'screening', result: { items: [{ ok: true, id: 222 }] } }), batch: [{ index: 0, name: 'a', fileName: 'a.png', kind: 'image' }] };
  const denied = { ...request({ id: 9, state: 'denied', declinedBy: 'agent' }), batch: [{ index: 0, name: 'b', fileName: 'b.png', kind: 'image' }] };
  const items = U.historyItems([done, auto, denied]);
  const by = Object.fromEntries(items.map((x) => [x.key, x]));
  assert.deepEqual([by['7:0'].decision, by['7:0'].by, by['7:0'].how, by['7:0'].assetId], ['Uploaded', 'You', 'You approved', '111']);
  assert.deepEqual([by['7:1'].decision, by['7:1'].by], ['Declined', 'You']);
  assert.deepEqual([by['7:2'].decision, by['7:2'].by, by['7:2'].assetId], ['Declined', 'Screening (flagged)', null]);
  assert.equal(by['7:3'].decision, 'Failed');
  assert.equal(by['7:3'].bad, true);
  assert.equal(by['7:0'].at, '2026-12-04T11:02:00.000Z');
  assert.deepEqual([by['8:0'].by, by['8:0'].how, by['8:0'].assetId], ['Screening (clear)', 'On its own', '222']);
  assert.deepEqual([by['9:0'].decision, by['9:0'].by], ['Declined', 'From agent']);
});

test('/api/uploads says who is looking: the hub may approve, a device only with devices.canApprove', async () => {
  const g = await startGateway([mockMachine('win'), mockMachine('agent')]);
  try {
    const hub = await g.api('GET', '/uploads');
    assert.equal(hub.status, 200);
    assert.deepEqual(hub.body.you, { hub: true, device: null, canApprove: true });
    assert.ok(Array.isArray(hub.body.pending) && Array.isArray(hub.body.history));
    const counting = await g.api('GET', '/uploads?history=0');
    assert.deepEqual([counting.status, counting.body.history], [200, []], "the app shell's poll asks for no history, only what waits");
    const token = (await g.api('POST', '/devices/agent/tokens')).body.token;
    const before = await g.api('GET', '/uploads', undefined, { as: token });
    assert.equal(before.status, 200, 'a device may read the queue');
    assert.deepEqual(before.body.you, { hub: false, device: 'agent', canApprove: false });
    g.gw.store.set({ by: 'test', rule: 'devices.canApprove', scope: 'machine', target: 'agent', value: true });
    const after = await g.api('GET', '/uploads', undefined, { as: token });
    assert.equal(after.body.you.canApprove, true);
  } finally {
    await g.close();
  }
});

test('not screened (the user 2026-12-14: "it didnt scan", while the page read Flagged (0) Clear (14)): no image counts as Clear, one grey line says why', () => {
  const raw = "Claude Code sonnet could not run (Claude Code can't use your Claude subscription, usually because a payment is past due) and Codex gpt-reserve could not either: ERROR: You've hit your usage limit.";
  const failed = request({ review: { state: 'error', error: raw } });
  const c = U.countsOf(failed);
  assert.deepEqual([c.screened, c.flagged, c.clear, c.flaggedAll, c.clearAll, c.waiting], [false, 0, 0, 0, 0, 4], 'four wait, none clear');
  assert.deepEqual(U.screeningOf(failed), { screened: false, line: 'Not screened: subscription unpaid, usage limit reached' });
  assert.equal(U.screeningOf(request({ review: { state: 'error', error: 'exit 1' } })).line, 'Not screened: it could not run');
  assert.equal(U.screeningOf(request({ review: undefined })).line, 'Not screened', 'never asked');
  assert.deepEqual(U.screeningOf(request({ review: { state: 'running' } })), { screened: false, line: 'Screening…' });
  assert.equal(U.countsOf(request({ review: { state: 'running' } })).clear, 0, 'nothing is clear while it screens');
  assert.equal(U.screeningOf(request()).screened, true);
  const src = fs.readFileSync(new URL('../dashboard/views/uploads.js', import.meta.url), 'utf-8');
  assert.match(src, /: c\.screened \? \[\s*h\('div', \{ class: 'seg up-filter'/, 'the chips only once screened');
  assert.match(src, /h\('span', \{ class: 'up-unscreened', role: 'status' \}, screeningOf\(request\)\.line\)/, 'else the grey line');
  assert.doesNotMatch(src, /\['Screening', request\.review/, 'the raw error is asset_request_status\' screening_error, never shown (the user 2026-12-15)');
});

test('the head\'s facts go on a second line instead of running into each other (the user 2026-12-14: a long game name ran into the model)', () => {
  const css = fs.readFileSync(new URL('../dashboard/views/uploads.css', import.meta.url), 'utf-8');
  assert.match(css, /\.up-head-sub \.meta \{[^}]*flex-wrap: wrap;/);
  assert.match(css, /\.up-head-sub \.meta-row \{ white-space: nowrap; flex: 0 1 auto; max-width: 100%; \}/, 'one longer than the line stays inside it');
  assert.match(css, /\.up-head-sub \.meta-row \.meta-t \{ overflow: hidden; text-overflow: ellipsis;/);
});

test('History names who a file really went up as, and says the game grant in words', () => {
  const done = request({ id: 9, state: 'completed', account: 'Main key', signer: { label: 'Main key' }, decidedAt: '2026-12-05T10:00:00.000Z', result: { items: [{ index: 0, ok: true, id: '700' }] } });
  const one = (/** @type {*} */ extra) => U.historyItems([{ ...done, ...extra }])[0];
  assert.equal(one({ uploadedAs: { userId: '333', name: 'Kim', keyLabel: 'Alt key' } }).uploadedAs, 'Kim', 'the record made at upload, not the key asked for then');
  assert.equal(one({ uploadedAs: { userId: null, name: null, keyLabel: "Studio's sign-in", studio: true } }).uploadedAs, "Studio's sign-in");
  assert.equal(one({}).uploadedAs, 'Main key', 'a record from before that note');
  assert.equal(one({ grant: { universeId: '1', ok: true } }).grant, 'The game can use it');
  assert.equal(one({ grant: { universeId: '1', ok: false, error: 'the key may not grant' } }).grant, "The game can't use it yet: the key may not grant");
  assert.equal(one({ grant: { needed: true, universeId: '1', auto: true, text: 'plan' } }).grant, '', 'a plan is not an outcome');
  assert.equal(one({ grant: null }).grant, '');
});
