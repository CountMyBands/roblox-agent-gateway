// PLAYTESTS_AGENT_TESTS_TAKE_TURN: a multi-client test an agent starts itself with execute_luau waits its turn as
// run_playtest's does, so its Studios never sign the machine's account out.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mockMachine, startGateway, textOf } from './helpers.mjs';

const START = 'task.spawn(function() game:GetService("StudioTestService"):ExecuteMultiplayerTestAsync(2, {}) end) return "started"';

// Through the real gateway: the router hands an agent's execute_luau over, and the test counts as a Studio start there.
let g;
/** @type {{machine: string, label: string, o: *}[]} the launcher's windows taken */
const windows = [];
before(async () => {
  g = await startGateway([mockMachine('main-pc', {})], {
    deps: { features: { scripted: { sleep: async () => {}, quietWindow: async (machine, task, label, o) => { windows.push({ machine, label, o }); return task(); } } } },
  });
});
after(async () => { await g?.close(); });

test("through the gateway: an agent's multi-client test takes the launcher's window for its machine, counted as a start there; other Luau does not", async () => {
  const plain = await g.call('execute_luau', { target_studio_id: 'main-pc:alpha', code: 'return 1', datamodel_type: 'Edit', intent: 'Add up' });
  assert.equal(plain.isError, false, textOf(plain));
  assert.deepEqual(windows, []);
  const started = await g.call('execute_luau', { target_studio_id: 'main-pc:alpha', code: START, datamodel_type: 'Edit', intent: 'Start two players' });
  assert.equal(started.isError, false, textOf(started));
  assert.deepEqual(windows, [{ machine: 'main-pc', label: "an agent's multiplayer test in main-pc:alpha", o: { starts: true } }]);
});
