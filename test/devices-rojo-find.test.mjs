// Which Rojo a paired machine's app runs for a project it hosts (src/devices/rojoHost.js findRojo): as the hub's old
// SSH script chose it, a Rojo on PATH or in ROJO_REMOTE_PATH's folders first (a project's Rokit pin wins), else the
// app's bundled one. Pure: the file checks and the bundled Rojo are fakes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findRojo, rojoSearchFolders } from '../src/devices/rojoHost.js';

const MAC_HOME = '/Users/someone';
const WIN_HOME = 'C:\\Users\\someone';

test('a Mac looks in Rokit, Aftman, Foreman, Cargo and Homebrew before the app\'s own PATH, each once', () => {
  const folders = rojoSearchFolders({ platform: 'darwin', home: MAC_HOME, env: { PATH: '/usr/bin:/bin:/opt/homebrew/bin' } });
  assert.deepEqual(folders, [
    `${MAC_HOME}/.rokit/bin`, `${MAC_HOME}/.aftman/bin`, `${MAC_HOME}/.foreman/bin`, `${MAC_HOME}/.cargo/bin`,
    '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin',
  ]);
});

test('Windows looks in the home folders\' toolchain managers, then its PATH; never a Mac\'s Homebrew folders', () => {
  const folders = rojoSearchFolders({ platform: 'win32', home: WIN_HOME, env: { Path: 'C:\\Windows\\System32;C:\\Tools' } });
  assert.deepEqual(folders, [
    `${WIN_HOME}\\.rokit\\bin`, `${WIN_HOME}\\.aftman\\bin`, `${WIN_HOME}\\.foreman\\bin`, `${WIN_HOME}\\.cargo\\bin`,
    'C:\\Windows\\System32', 'C:\\Tools',
  ]);
});

test('a Rokit shim wins over Homebrew and the bundled Rojo; with none anywhere the bundled one runs', () => {
  const bundled = () => '/Applications/App.app/Contents/Resources/rojo/rojo';
  const at = (...files) => (file) => files.includes(file);
  const env = { PATH: '/usr/bin' };
  assert.equal(findRojo({ dataDir: '/x', platform: 'darwin', home: MAC_HOME, env, bundled, isFile: at('/opt/homebrew/bin/rojo', `${MAC_HOME}/.rokit/bin/rojo`) }), `${MAC_HOME}/.rokit/bin/rojo`);
  assert.equal(findRojo({ dataDir: '/x', platform: 'darwin', home: MAC_HOME, env, bundled, isFile: at('/opt/homebrew/bin/rojo') }), '/opt/homebrew/bin/rojo');
  assert.equal(findRojo({ dataDir: '/x', platform: 'darwin', home: MAC_HOME, env, bundled, isFile: at() }), bundled());
  assert.equal(findRojo({ dataDir: 'C:\\x', platform: 'win32', home: WIN_HOME, env: { Path: '' }, bundled, isFile: at(`${WIN_HOME}\\.aftman\\bin\\rojo.exe`) }), `${WIN_HOME}\\.aftman\\bin\\rojo.exe`);
});
