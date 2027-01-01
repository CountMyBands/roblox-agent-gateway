// Saved History (src/core/history.js): agent calls survive a restart, only
// agent calls are saved, text is clipped, and the file is rotated when big.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { createCallHistory, HISTORY_FILE } from '../src/core/history.js';
import { DATA_HISTORY_LIMIT, DATA_HISTORY_MAX_FILE_BYTES, DATA_HISTORY_MAX_TEXT_CHARS } from '../src/constants/data.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agent-gateway-v3-history-'));
const call = (n, extra = {}) => ({ type: 'call', tool: 'execute_luau', machine: 'pc', studio: 'pc:a', intent: `call ${n}`, ms: 5, isError: false, message: `execute_luau on pc:a #${n}`, ...extra });

test('agent calls are saved and read back after a restart; decisions and other events are not', async () => {
  const dataDir = tmp();
  const rules = createRegistry();
  const history = createCallHistory({ dataDir });
  const a = new Activity(rules, { history });
  a.event(call(1));
  a.event({ type: 'machine', machine: 'pc', message: 'connected' });
  a.decide({ constant: 'tools.GATEWAY_MODE', action: 'refuse', summary: 'refused something' });
  a.event(call(2, { isError: true, intent: 'x'.repeat(DATA_HISTORY_MAX_TEXT_CHARS + 50) }));
  await history.flush();
  assert.deepEqual(a.calls().map((c) => c.message), ['execute_luau on pc:a #1', 'execute_luau on pc:a #2']);

  const again = new Activity(rules, { history: createCallHistory({ dataDir }) });
  const calls = again.calls();
  assert.deepEqual(calls.map((c) => c.message), ['execute_luau on pc:a #1', 'execute_luau on pc:a #2'], 'History survived the restart');
  assert.equal(calls[1].isError, true);
  assert.equal(calls[1].intent, `${'x'.repeat(DATA_HISTORY_MAX_TEXT_CHARS)}… (${DATA_HISTORY_MAX_TEXT_CHARS + 50} chars)`);
  assert.deepEqual(again.list().map((e) => e.type), ['call', 'call'], 'the feed starts with the saved calls');
});

test('only the newest DATA_HISTORY_LIMIT calls are kept; a file past DATA_HISTORY_MAX_FILE_BYTES is moved to .old', async () => {
  const dataDir = tmp();
  const file = path.join(dataDir, HISTORY_FILE);
  fs.writeFileSync(file, Array.from({ length: DATA_HISTORY_LIMIT + 3 }, (_, i) => JSON.stringify({ kind: 'event', ...call(i) })).join('\n') + '\n{"torn":');
  const h = createCallHistory({ dataDir });
  assert.equal(h.list().length, DATA_HISTORY_LIMIT);
  assert.equal(h.list().at(-1).message, `execute_luau on pc:a #${DATA_HISTORY_LIMIT + 2}`);
  fs.writeFileSync(file, 'x'.repeat(DATA_HISTORY_MAX_FILE_BYTES + 1));
  const fresh = createCallHistory({ dataDir });
  assert.deepEqual(fresh.list(), []);
  assert.ok(fs.existsSync(`${file}.old`));
});

test('without a data folder History is kept in memory only', () => {
  const a = new Activity(createRegistry(), { history: createCallHistory({ dataDir: null }) });
  a.event(call(1));
  assert.equal(a.calls().length, 1);
  assert.equal(new Activity(createRegistry()).calls().length, 0);
});
