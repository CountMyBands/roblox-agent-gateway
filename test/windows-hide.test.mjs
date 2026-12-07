// Every child process passes windowsHide (scripts/check-windows-hide.mjs): a windowless parent on Windows (the tray app,
// a detached supervisor such as the live demo's) otherwise flashes a console window for each git, tailscale or taskkill
// it runs (2026-12-07).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { missingWindowsHide } from '../scripts/check-windows-hide.mjs';

const script = fileURLToPath(new URL('../scripts/check-windows-hide.mjs', import.meta.url));

test('the check flags a child process without windowsHide and passes one with it', () => {
  const head = "import { spawn, spawnSync as run } from 'node:child_process';\n";
  assert.deepEqual(missingWindowsHide(`${head}spawnSync('git', ['fetch'], { cwd });\n`).length, 0, 'spawnSync was not imported under that name');
  assert.deepEqual(missingWindowsHide(`${head}run('git', ['fetch'], { cwd });\n`).map((b) => b.line), [2]);
  assert.deepEqual(missingWindowsHide(`${head}const c = spawn('tailscale', [\n  'ip',\n], { stdio: 'ignore', windowsHide: true });\n`), []);
  assert.deepEqual(missingWindowsHide(`${head}spawn(cmd, args, opts); // windows-hide: opts sets it\n`), []);
  assert.deepEqual(missingWindowsHide("const m = /x/.exec(s); exec('a');\n"), [], 'no child_process, no check');
  assert.deepEqual(missingWindowsHide("import cp from 'node:child_process';\ncp.execFile('ps', [], () => {});\n").map((b) => b.line), [2]);
});

test('every child process in app/, src/, scripts/ and bin/ passes windowsHide', () => {
  const r = spawnSync(process.execPath, [script], { encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
});
