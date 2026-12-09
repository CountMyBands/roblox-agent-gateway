// A local Windows machine follows Studio updates (MACHINES_FOLLOW_STUDIO_UPDATES):
// a command naming an old Roblox\Versions\version-* folder is swapped at every
// (re)connect for the current Studio's StudioMCP.exe. The registry is only
// ever read through a fake runner and the folders through a fake fs.
import test from 'node:test';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { Backend, studioMcpTransport } from '../src/machines/backend.js';
import { createFakeRunner } from '../src/machines/hosts/fakeRun.js';
import { createStudioMcpResolver, isVersionedStudioMcp, newestStudioMcp, registeredStudioExe } from '../src/machines/studioMcpPath.js';
import { MACHINES_STUDIO_PROTOCOL_REGISTRY_KEY, MACHINES_STUDIO_REGISTRY_TIMEOUT_MS } from '../src/constants/machines.js';
import { MOCK } from './helpers.mjs';

const VERSIONS = 'C:\\Users\\someone\\AppData\\Local\\Roblox\\Versions';
const OLD = `${VERSIONS}\\version-old\\StudioMCP.exe`;
const MID = `${VERSIONS}\\version-mid\\StudioMCP.exe`;
const NEW = `${VERSIONS}\\version-new\\StudioMCP.exe`;
const REG_OUT = (dir) => `\r\nHKEY_CURRENT_USER\\Software\\Classes\\roblox-studio\\shell\\open\\command\r\n    (Default)    REG_SZ    "${dir}\\RobloxStudioBeta.exe" %1\r\n`;

/**
 * A fake fs: files (lower-cased full paths) with their mtime, folders listed from them.
 * @param {Record<string, number>} files
 */
function fakeFs(files) {
  const lc = Object.fromEntries(Object.entries(files).map(([f, t]) => [f.toLowerCase(), t]));
  return {
    readdirSync(dir) {
      const prefix = `${dir.toLowerCase()}\\`;
      const names = new Set(Object.keys(files).filter((f) => f.toLowerCase().startsWith(prefix)).map((f) => f.slice(prefix.length).split('\\')[0]));
      if (!names.size) throw Object.assign(new Error(`ENOENT ${dir}`), { code: 'ENOENT' });
      return [...names, 'not-a-version'];
    },
    statSync(file) {
      const t = lc[file.toLowerCase()];
      if (t === undefined) throw Object.assign(new Error(`ENOENT ${file}`), { code: 'ENOENT' });
      return { mtimeMs: t };
    },
    existsSync: (file) => lc[file.toLowerCase()] !== undefined,
  };
}

test('only a StudioMCP.exe inside a Roblox Versions folder is followed', () => {
  assert.equal(isVersionedStudioMcp(OLD), true);
  assert.equal(isVersionedStudioMcp('C:/Users/x/AppData/Local/Roblox/Versions/version-abc/StudioMCP.exe'), true);
  assert.equal(isVersionedStudioMcp('ssh'), false);
  assert.equal(isVersionedStudioMcp('C:\\Tools\\StudioMCP.exe'), false);
  assert.equal(isVersionedStudioMcp('/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP'), false);
});

test('the registry is read through the runner only, with its time limit', async () => {
  assert.equal(await registeredStudioExe(null), null);
  const run = createFakeRunner([REG_OUT(`${VERSIONS}\\version-new`)]);
  assert.equal(await registeredStudioExe(run.run), `${VERSIONS}\\version-new\\RobloxStudioBeta.exe`);
  const calls = run.calls;
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, 'reg');
  assert.deepEqual(calls[0].args, ['query', MACHINES_STUDIO_PROTOCOL_REGISTRY_KEY, '/ve']);
  assert.equal(calls[0].options.timeoutMs, MACHINES_STUDIO_REGISTRY_TIMEOUT_MS);
  const failed = createFakeRunner([{ code: 1, stdout: '', stderr: 'ERROR: The system was unable to find the specified registry key' }]);
  assert.equal(await registeredStudioExe(failed.run), null);
  const broken = createFakeRunner([new Error('spawn reg ENOENT')]);
  assert.equal(await registeredStudioExe(broken.run), null);
});

test('the newest version folder with a StudioMCP.exe wins, by the file time', () => {
  const fs = fakeFs({ [OLD]: 1, [NEW]: 3, [MID]: 2, [`${VERSIONS}\\version-empty\\RobloxStudioBeta.exe`]: 9 });
  assert.equal(newestStudioMcp(VERSIONS, fs), NEW);
  assert.equal(newestStudioMcp('C:\\nowhere', fs), null);
});

test('resolver: registry first, then the newest folder, then the configured path', async () => {
  const fs = fakeFs({ [OLD]: 1, [MID]: 2, [NEW]: 3 });
  // The protocol points at version-mid (say, the newest folder is a half-installed update).
  const fromRegistry = createStudioMcpResolver({ run: runner([REG_OUT(`${VERSIONS}\\version-mid`)]), fs });
  assert.deepEqual(await fromRegistry(OLD), { command: MID, changed: true, from: OLD });
  // The registry names a folder without StudioMCP.exe: the newest folder.
  const stale = createStudioMcpResolver({ run: runner([REG_OUT(`${VERSIONS}\\version-gone`)]), fs });
  assert.deepEqual(await stale(OLD), { command: NEW, changed: true, from: OLD });
  // No runner: never the registry, only the folders.
  assert.deepEqual(await createStudioMcpResolver({ fs })(OLD), { command: NEW, changed: true, from: OLD });
  // Already current (any case): unchanged.
  assert.deepEqual(await createStudioMcpResolver({ fs })(NEW.toUpperCase()), { command: NEW.toUpperCase(), changed: false });
  // Nothing found: the configured path, as a last resort.
  assert.deepEqual(await createStudioMcpResolver({ fs: fakeFs({}) })(OLD), { command: OLD, changed: false });
  // Any other command is left alone, and nothing is read for it.
  const untouched = runner([]);
  assert.deepEqual(await createStudioMcpResolver({ run: untouched, fs })('C:\\Tools\\mcp.cmd'), { command: 'C:\\Tools\\mcp.cmd', changed: false });
  assert.equal(untouched.calls.length, 0);
  // MACHINES_FOLLOW_STUDIO_UPDATES off: the configured path.
  assert.deepEqual(await createStudioMcpResolver({ fs, follow: false })(OLD), { command: OLD, changed: false });
});

/** A fake runner usable as a Run, with its calls. @param {*} answers */
function runner(answers) {
  const { run, calls } = createFakeRunner(answers);
  return Object.assign(run, { calls });
}

test('a local machine runs the current Studio at every connect; Activity records each change once', async (t) => {
  const rules = createRegistry();
  const activity = new Activity(rules);
  // The configured command names an old version folder; the resolver answers
  // the node running the mock Studio MCP server, standing in for the current StudioMCP.exe.
  let current = process.execPath;
  /** @type {string[]} */
  const asked = [];
  const studioMcp = async (/** @type {string} */ command) => { asked.push(command); return command === current ? { command, changed: false } : { command: current, changed: true, from: command }; };
  const machine = { id: 'win', transport: { kind: /** @type {const} */ ('local'), command: OLD, args: [MOCK], env: { MOCK_NAME: 'win' } } };
  const b = new Backend(machine, { rules, activity, studioMcp });
  t.after(() => b.stop({ disabled: true }));
  assert.equal(await b.connect(), true, b.lastError ?? '');
  assert.ok(b.tools.length > 0);
  const followed = () => activity.list().filter((e) => e.kind === 'decision' && e.constant === 'machines.MACHINES_FOLLOW_STUDIO_UPDATES');
  assert.equal(followed().length, 1);
  assert.equal(followed()[0].machine, 'win');
  assert.match(followed()[0].summary, /current Studio's MCP server/);
  assert.equal(followed()[0].detail.configured, OLD);

  // A reconnect that finds the same Studio logs nothing new.
  assert.equal(await b.restart('test'), true);
  assert.equal(followed().length, 1);
  assert.deepEqual(asked, [OLD, OLD]);

  // Studio updates again: one more entry.
  // Studio updates again (the same node under another spelling of its path): one more entry.
  current = `${path.dirname(process.execPath)}${path.sep}.${path.sep}${path.basename(process.execPath)}`;
  assert.equal(await b.restart('test'), true);
  assert.equal(followed().length, 2);
  assert.equal(followed()[1].detail.command, current);
});

test('a machine paired by code never asks the resolver', async (t) => {
  const rules = createRegistry();
  const activity = new Activity(rules);
  let asked = 0;
  const studioMcp = async (/** @type {string} */ command) => { asked++; return { command, changed: false }; };
  // Its app's link is the mock Studio MCP server's pipes (deviceLink.js gives the real one).
  const deviceLink = /** @type {*} */ ({ transport: () => studioMcpTransport({ kind: 'local', command: process.execPath, args: [MOCK], env: {} }) });
  const b = new Backend({ id: 'mac', transport: { kind: 'device', command: '', args: [], env: {} } }, { rules, activity, studioMcp, deviceLink });
  t.after(() => b.stop({ disabled: true }));
  assert.equal(await b.connect(), true, b.lastError ?? '');
  assert.equal(asked, 0);
});
