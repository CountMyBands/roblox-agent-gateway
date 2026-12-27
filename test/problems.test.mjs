// Problems with the gateway itself (src/features/problems): what agents report with report_gateway_problem, kept in
// <data>/problems.json and read at GET /api/problems.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { appMachine, mockMachine, startGateway, tmpDir, waitFor } from './helpers.mjs';
import { createToldFailures, ranOutOfMemory } from '../app/failures.js';
import { readStore } from '../src/core/files.js';
import { SecretsUnreadable } from '../src/secrets/errors.js';
import { VERSION } from '../src/core/gateway.js';
import { createProblemStore } from '../src/features/problems/store.js';
import { PROBLEMS_FILE, PROBLEMS_REPORTS_KEPT, PROBLEMS_TEXT_CHARS } from '../src/constants/app.js';

const text = (/** @type {*} */ r) => r.content.map((/** @type {*} */ c) => c.text).join('');

/** A store on a clock that moves a second per look. @param {string} [dataDir] */
function storeIn(dataDir = tmpDir()) {
  let t = Date.parse('2026-12-27T10:00:00.000Z');
  return { dataDir, store: createProblemStore({ dataDir, now: () => (t += 1000) }) };
}

test('the same problem again is one row with a count; other words, another tool or another machine is its own; it survives a restart', () => {
  const { dataDir, store } = storeIn();
  const first = store.report({ text: 'close_studio said closed, the window is still open', tool: 'close_studio', machine: 'win', client: 'Claude Code', gateway: '3.0.0' });
  store.report({ text: 'Another thing', gateway: '3.0.0' });
  const again = store.report({ text: '  Close_studio said closed,\n the window is still open ', tool: 'close_studio', machine: 'win', client: 'Codex', gateway: '3.0.1' });
  assert.equal(again.id, first.id);
  assert.deepEqual([again.count, again.client, again.gateway, again.at], [2, 'Codex', '3.0.1', first.at]);
  store.report({ text: first.text, tool: 'close_studio', machine: 'igloo', gateway: '3.0.1' });
  store.report({ text: first.text, tool: 'save_place', machine: 'win', gateway: '3.0.1' });
  assert.deepEqual(store.reports().map((r) => [r.machine ?? null, r.tool ?? null, r.count]), [['win', 'save_place', 1], ['igloo', 'close_studio', 1], ['win', 'close_studio', 2], [null, null, 1]], 'the newest first');

  const next = createProblemStore({ dataDir });
  assert.deepEqual(next.reports(), store.reports());
  next.clear(first.id);
  next.clear(first.id);
  assert.equal(next.reports().length, 3);
  assert.equal(next.report({ text: first.text, tool: 'close_studio', machine: 'win', gateway: '3.0.1' }).count, 1, 'reported after it was cleared: it starts over');
});

test('secrets are cut out of a report, a long one is cut, and the list never grows for ever', () => {
  const { dataDir, store } = storeIn();
  store.report({ text: `The window opened at http://127.0.0.1:4000/#admin=abc123 with Bearer xyz789. ${'x'.repeat(PROBLEMS_TEXT_CHARS)}`, tool: 'token=qwe456', gateway: '3.0.0' });
  const raw = fs.readFileSync(path.join(dataDir, PROBLEMS_FILE), 'utf8');
  assert.doesNotMatch(raw, /abc123|xyz789|qwe456/);
  assert.equal(store.reports()[0].text.length, PROBLEMS_TEXT_CHARS);
  for (let i = 0; i < PROBLEMS_REPORTS_KEPT; i++) store.report({ text: `problem ${i}`, gateway: '3.0.0' });
  assert.equal(store.reports().length, PROBLEMS_REPORTS_KEPT);
  assert.equal(store.reports().at(-1)?.text, 'problem 0', 'the oldest went');
});

test('an unreadable file is left as it is: a report says it was not saved, Activity says why', async () => {
  const dataDir = tmpDir();
  const file = path.join(dataDir, PROBLEMS_FILE);
  fs.writeFileSync(file, '{broken');
  const g = await startGateway([mockMachine('win')], { dataDir });
  try {
    const r = await g.call('report_gateway_problem', { intent: 'test', problem: 'It hung' });
    assert.equal(r.isError, true);
    assert.match(text(r), /^The report was not saved: Could not read .*will not overwrite/);
    assert.equal(fs.readFileSync(file, 'utf8'), '{broken');
    assert.ok(g.gw.activity.list().some((e) => e.type === 'problems' && e.message.includes(file)));
    const { reports, failures } = (await g.api('GET', '/problems')).body;
    assert.deepEqual(reports, []);
    assert.deepEqual(failures.map((f) => [f.kind, f.machine, f.text.includes(file)]), [['file', 'win', true]], 'and the user is told, though it cannot be saved');
  } finally { await g.close(); }
});

test('report_gateway_problem: the gateway adds who, when and the versions; it is no Needs you; the user clears it', async () => {
  const g = await startGateway([mockMachine('win')]);
  try {
    const tool = (await g.client.listTools()).tools.find((t) => t.name === 'report_gateway_problem');
    assert.deepEqual(tool?.inputSchema.required, ['problem', 'intent']);

    const said = await g.call('report_gateway_problem', { intent: 'test', problem: 'The copy never opened', tool: 'open_test_copy', where: 'win:gone' });
    assert.equal(Boolean(said.isError), false, text(said));
    assert.equal(text(said), 'Reported. The user reads it later in Activity; carry on with your task.');
    assert.match(text(await g.call('report_gateway_problem', { intent: 'test', problem: 'the copy never opened', tool: 'open_test_copy', where: 'win' })), /^Reported \(reported 2 times now\)\./);

    const { reports } = (await g.api('GET', '/problems')).body;
    assert.equal(reports.length, 1);
    const [r] = reports;
    assert.deepEqual([r.machine, r.tool, r.gateway, r.app, r.count], ['win', 'open_test_copy', VERSION, VERSION, 2]);
    assert.ok(r.client && r.at <= r.lastAt);
    assert.equal(g.gw.activity.list().some((e) => e.kind === 'decision' && /report_gateway_problem|never opened/.test(JSON.stringify(e))), false, 'no decision, so nothing for Needs you to count');

    for (const [args, re] of /** @type {[Record<string, *>, RegExp][]} */ ([[{ problem: ' ' }, /Say what went wrong/], [{ problem: 'x', where: 'nope:1' }, /No machine 'nope' in the gateway\. Machines: 'win'/]])) {
      const refused = await g.call('report_gateway_problem', { intent: 'test', ...args });
      assert.equal(refused.isError, true);
      assert.match(text(refused), re);
    }
    assert.deepEqual((await g.api('DELETE', `/problems/${r.id}`)).body, { reports: [], failures: [] });
  } finally { await g.close(); }
});

test('an event marked serious is kept once, across restarts, and not again after it was cleared; an ordinary one is not kept', () => {
  const { dataDir, store } = storeIn();
  const crash = { kind: 'event', type: 'app-error', message: 'The app hit an error: it ended', serious: { kind: 'ended', id: 'run-1', detail: 'it ended' } };
  store.record(crash);
  store.record(crash);
  store.record({ kind: 'event', type: 'app-error', message: 'The app hit an error: something small' });
  store.record({ kind: 'event', type: 'app-error', message: 'x', serious: { kind: 'nonsense', id: '1' } });
  store.record({ ...crash, machine: 'igloo', serious: { kind: 'memory', id: 'run-1' } });
  assert.deepEqual(store.failures().map((f) => [f.kind, f.machine ?? null, f.detail]), [['memory', 'igloo', 'The app hit an error: it ended'], ['ended', null, 'it ended']]);
  store.clear(store.failures()[1].id);
  const next = createProblemStore({ dataDir });
  next.record(crash);
  assert.deepEqual(next.failures().map((f) => f.kind), ['memory'], 'cleared: the same one is not listed again');
  next.record({ ...crash, serious: { ...crash.serious, id: 'run-2' } });
  assert.deepEqual(next.failures().map((f) => f.kind), ['ended', 'memory'], 'the next crash is another one');
});

test('a saved file that cannot be read is one serious failure, however often it is read; broken again later, another', () => {
  const file = path.join(tmpDir(), 'some.json');
  fs.writeFileSync(file, '{broken');
  const read = () => readStore(file, () => true).error?.serious;
  assert.equal(read()?.kind, 'file');
  assert.deepEqual(read(), read());
  const first = read();
  fs.utimesSync(file, new Date(0), new Date(0));
  assert.notDeepEqual(read(), first);
  assert.equal(new SecretsUnreadable(file, new Error('EBUSY')).serious.kind, 'file');
});

test('every place that tells of an unreadable saved file marks it serious', () => {
  const src = path.join(import.meta.dirname, '..', 'src');
  const files = fs.readdirSync(src, { recursive: true }).map(String).filter((f) => f.endsWith('.js'));
  // rename.js runs before there is an Activity; core/files.js is readStore itself; accounts.js and requests.js are told by service.js.
  const elsewhere = /machines.rename\.js$|core.files\.js$|uploads.(?:accounts|requests)\.js$/;
  const missing = files.filter((f) => {
    const code = fs.readFileSync(path.join(src, f), 'utf8');
    return /\breadStore\(/.test(code) && !elsewhere.test(f) && !/serious: [\w.]*rror\.serious/.test(code) && !f.endsWith(path.join('problems', 'store.js'));
  });
  assert.deepEqual(missing, []);
});

test("a paired machine's app that ran out of memory reaches the hub's tray answer and Activity's Problems with what to do", async () => {
  const g = await startGateway([mockMachine('win'), appMachine('igloo')]);
  try {
    g.apps[0].reportError('RangeError: Failed to allocate memory', { kind: 'memory', id: 'run-1' });
    g.apps[0].reportError('RangeError: Failed to allocate memory', { kind: 'memory', id: 'run-1' });
    g.apps[0].reportError('something small');
    await waitFor(() => g.gw.activity.list().filter((e) => e.type === 'app-error').length === 3, 5000, "the app's errors");
    const { failures } = (await g.api('GET', '/tray')).body;
    assert.equal(failures.length, 1);
    assert.equal(failures[0].title, 'Out of memory');
    assert.match(failures[0].text, /^igloo label ran out of memory\. Close Studios/);
    const listed = (await g.api('GET', '/problems')).body.failures[0];
    assert.deepEqual([listed.id, listed.machine, listed.detail], [failures[0].id, 'igloo', 'RangeError: Failed to allocate memory']);
    await g.api('DELETE', `/problems/${encodeURIComponent(listed.id)}`);
    assert.deepEqual((await g.api('GET', '/tray')).body.failures, []);
  } finally { await g.close(); }
});

test('ranOutOfMemory: the words of V8, Node and the system; not an error that only came through such a function', () => {
  for (const e of [new RangeError('Failed to allocate memory'), new RangeError('Array buffer allocation failed'), Object.assign(new Error('Worker terminated'), { code: 'ERR_WORKER_OUT_OF_MEMORY' }), Object.assign(new Error('spawn ENOMEM'), { code: 'ENOMEM' }), 'out of memory']) assert.equal(ranOutOfMemory(e), true, String(e));
  const other = new Error('boom');
  other.stack = 'Error: boom\n    at outOfMemoryGuard (x.js:1:1) out of memory';
  for (const e of [other, null, undefined, 'timeout']) assert.equal(ranOutOfMemory(e), false, String(e));
});

test('an app tells each failure once, also after a restart; a machine that just joined is not told what was there before', () => {
  const file = path.join(tmpDir(), 'told.json');
  const make = (/** @type {boolean} */ quietFirst, f = file) => createToldFailures({ file: f, quietFirst, log: () => {} });
  const [a, b, c] = ['a', 'b', 'c'].map((id) => ({ id }));
  const hub = make(false);
  assert.deepEqual(hub.news([a]), [a]);
  assert.deepEqual(hub.news([a]), []);
  assert.deepEqual(make(false).news([a, b]), [b], 'after a restart: only the new one');
  assert.deepEqual(make(false).news([b, c]), [c], 'a was cleared');

  const joined = path.join(tmpDir(), 'told.json');
  assert.deepEqual(make(true, joined).news([a]), [], 'there before it joined');
  assert.deepEqual(make(true, joined).news([a, b]), [b], 'while its app was closed');
  const empty = path.join(tmpDir(), 'told.json');
  make(true, empty).news([]);
  assert.deepEqual(make(true, empty).news([a]), [a], 'joined with nothing there: the first one is news');
});
