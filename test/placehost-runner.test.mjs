// The real process runner (src/machines/hosts/run.js), tried only on node
// itself (never PowerShell, ps, open or kill), and how the real place
// hosts are chosen and wired: realPlaceHosts, the resolver, the stubs when no
// runner is passed, and the Studio process lister for the studios feature.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createProcessRunner } from '../src/machines/hosts/run.js';
import { createFakeRunner } from '../src/machines/hosts/fakeRun.js';
import { placeHostResolver, realPlaceHosts } from '../src/machines/placeHost.js';
import { createFakeWorld } from '../src/machines/placeHostFake.js';

const node = process.execPath;
const run = createProcessRunner();

test('realPlaceHosts picks each machine\'s adapter by its OS', async () => {
  const w = await createFakeWorld({ machines: [{ id: 'win' }, { id: 'agent', os: 'mac', remote: true }, { id: 'odd', remote: true }] });
  // The fake world's machines say no OS; agent says it is a Mac, as a machine paired by code does when it is added.
  w.router.backends.get('agent').machine.os = 'mac';
  w.rules.useValues({ machines: { win: { 'machines.os': 'windows' } } });
  const fake = createFakeRunner((call) => (call.command === '/bin/sh' ? '88520 12:34 /Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio -placeId 9' : 'GATEWAY_JSON:[]'));
  const resolve = placeHostResolver({ router: w.router, rules: w.rules, make: realPlaceHosts({ rules: w.rules, run: fake.run }) });

  const win = resolve('win');
  assert.ok('host' in win);
  assert.equal(win.host.os, 'windows');
  assert.equal(win.host.remote, false);
  assert.deepEqual(await win.host.listStudioProcesses(), []);
  assert.equal(fake.calls[0].command, 'powershell.exe');

  const agent = resolve('agent');
  assert.ok('host' in agent);
  assert.equal(agent.host.os, 'mac');
  assert.deepEqual((await agent.host.listStudioProcesses()).map((p) => [p.pid, p.placeId]), [[88520, 9]]);
  assert.deepEqual([fake.calls[1].command, ...fake.calls[1].args], ['/bin/sh', '-c', 'ps -axww -o pid=,etime=,command=']);

  const odd = resolve('odd');
  assert.equal('problem' in odd && odd.problem.rule, 'machines.os', 'an OS it cannot tell is the machines.os problem, as before');

  // The resolver's own fallback takes the runner too.
  const direct = placeHostResolver({ router: w.router, rules: w.rules, run: fake.run });
  const again = direct('win');
  assert.ok('host' in again);
  await again.host.fileExists('C:\\a.rbxl').catch(() => {});
  assert.equal(fake.calls.at(-1)?.command, 'powershell.exe');
});
