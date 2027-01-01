// build/installer.nsh: the Windows uninstaller quits the app with --quit
// (doorway included) before electron-builder's stock "close the running app"
// check. Read-only: nothing here builds or runs an installer.
import './temp.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { LIFECYCLE } from '../app/shell.js';
import { NETWORK_GATEWAY_DRAIN_MS } from '../src/constants/network.js';
import { APP_QUIT_FORCE_EXIT_MS } from '../src/constants/app.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const NSH = fs.readFileSync(path.join(ROOT, 'build', 'installer.nsh'), 'utf8');
const code = NSH.split(/\r?\n/).filter((l) => !l.trim().startsWith(';')).join('\n');
const MS_PER_S = 1000; // not-a-rule: unit conversion

test('installer.nsh: the uninstaller runs the app with --quit, then the stock check', () => {
  assert.ok(LIFECYCLE.includes('--quit'), 'the app still takes --quit');
  const body = code.match(/!macro customCheckAppRunning([\s\S]*?)!macroend/)?.[1] ?? '';
  assert.ok(body, 'customCheckAppRunning is defined');
  const unOnly = body.match(/!ifdef BUILD_UNINSTALLER([\s\S]*?)!endif/)?.[1] ?? '';
  assert.match(unOnly, /\$\{ifNot\} \$\{isUpdated\}/, 'an update (old uninstaller with --updated) does not quit the app');
  assert.match(unOnly, /^\s*Exec '"\$INSTDIR\\\$\{APP_EXECUTABLE_FILENAME\}" --quit'/m);
  assert.doesNotMatch(unOnly, /ExecWait/, 'an uncapped wait could hang the uninstall if the app never exits');
  assert.match(unOnly, /FIND_PROCESS "\$\{APP_EXECUTABLE_FILENAME\}"/, 'it waits for the app to exit');
  assert.ok(body.indexOf('IS_POWERSHELL_AVAILABLE') < body.indexOf('FIND_PROCESS'), 'FIND_PROCESS needs IS_POWERSHELL_AVAILABLE first');
  assert.ok(body.trimEnd().endsWith('!insertmacro _CHECK_APP_RUNNING'), 'the stock check still runs last');
});

test('installer.nsh: the wait covers the app draining its calls before it exits', () => {
  const secs = Number(code.match(/!define RAG_QUIT_WAIT_SECONDS (\d+)/)?.[1]);
  assert.ok(secs * MS_PER_S >= NETWORK_GATEWAY_DRAIN_MS + APP_QUIT_FORCE_EXIT_MS, `${secs} s < drain + force exit`);
});

test("installer.nsh: what defining customCheckAppRunning drops from electron-builder's templates is put back", () => {
  const require = createRequire(import.meta.url);
  const lib = path.dirname(require.resolve('app-builder-lib/package.json'));
  const stock = fs.readFileSync(path.join(lib, 'templates', 'nsis', 'include', 'allowOnlyOneInstallerInstance.nsh'), 'utf8');
  // The stock file includes getProcessInfo.nsh and declares $pid only without a customCheckAppRunning.
  assert.match(stock, /!ifmacrondef customCheckAppRunning\s+!include "getProcessInfo.nsh"\s+Var pid/);
  assert.match(code, /!include "getProcessInfo.nsh"/);
  assert.match(code, /^Var pid$/m);
  for (const macro of ['IS_POWERSHELL_AVAILABLE', 'FIND_PROCESS', '_CHECK_APP_RUNNING']) assert.match(stock, new RegExp(`!macro ${macro}\\b`), `${macro} still exists`);
  // electron-builder finds build/installer.nsh by itself (nsis.include defaults to it in buildResources).
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.build.directories?.buildResources ?? 'build', 'build');
  assert.equal(pkg.build.nsis?.include ?? 'build/installer.nsh', 'build/installer.nsh');
});
