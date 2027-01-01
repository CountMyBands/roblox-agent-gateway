// The Uploads view's model (dashboard/views/uploads.js) and the API fields it
// reads: per-image verdicts, staged choices turned into the one decision the
// server takes (approve {declineImages} or decline), History items, and
// /api/uploads' `you` (a device without devices.canApprove sees it view-only).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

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

test('staged choices become one decision only once nothing waits', () => {
  const r = request();
  assert.equal(U.decisionOf(r, new Map([[0, 'approve']])), null, 'rows still wait');
  assert.deepEqual(U.decisionOf(r, new Map([[0, 'approve'], [1, 'decline'], [2, 'decline'], [3, 'approve']])), { kind: 'approve', declineImages: [1, 2] });
  assert.deepEqual(U.decisionOf(r, new Map([[0, 'decline'], [1, 'decline'], [2, 'decline'], [3, 'decline']])), { kind: 'decline' }, 'nothing approved declines the request');
  const partial = request({ screenedOut: [{ index: 2, reason: 'gore' }] });
  assert.deepEqual(U.decisionOf(partial, new Map([[0, 'approve'], [1, 'approve'], [3, 'decline']])), { kind: 'approve', declineImages: [3] }, 'screened-out files are not sent again');
  assert.deepEqual(U.decisionOf(partial, new Map([[0, 'decline'], [1, 'decline'], [3, 'decline']])), { kind: 'decline' });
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
