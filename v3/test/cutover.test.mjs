// scripts/cutover.mjs on a small stand-in repo in a temp folder (never a git
// checkout): what it deletes, keeps, moves and flips, and what it refuses.
// The script and this test are not moved by the cut-over (V3_DROP).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixLinks, mergeGitignore, openV2TestCopies, releasePaths, rewriteRelease, v2InFlight } from '../scripts/cutover.mjs';

const SCRIPT = fileURLToPath(new URL('../scripts/cutover.mjs', import.meta.url));
const RELEASE = `on:
  push:
    branches: [main]
    paths:
      - "electron/**"
      - "lib/**"
      - "server.js"
  workflow_dispatch:
jobs:
  test:
    steps:
      - run: npm ci
      - run: npm test
  build-mac:
    steps:
      - run: sh lib/recorder/build-mac-tools.sh bin/mac-tools
`;

/** A stand-in repo: v2 at the root, v3 in v3/. @param {Record<string, string>} [extra] */
function makeRepo(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-gateway-v3-cutover-'));
  const files = {
    'package.json': JSON.stringify({ name: 'roblox-agent-gateway', scripts: { update: 'node scripts/update.mjs', 'prepare:rojo': 'node scripts/prepare-rojo.mjs', pack: 'electron-builder --dir' }, build: { appId: 'com.example', productName: 'Example' } }),
    'package-lock.json': '{}',
    'server.js': 'v2',
    'README.md': 'v2 readme',
    'lib/a.js': 'v2',
    'lib/recorder/build-mac-tools.sh': 'mac',
    'electron/main.cjs': 'v2',
    'test/mock-studio-backend.mjs': 'v2 mock',
    'scripts/update.mjs': 'update',
    'scripts/smoke-live.mjs': 'v2',
    'reference/community-standards.md': 'standards',
    'docs/REBUILD-PLAN.md': 'See [the switch](../v3/src/constants/app.js).',
    '.github/workflows/release.yml': RELEASE,
    '.gitignore': 'node_modules/\nbin/\ndist/\n',
    '.gitattributes': '*.sh text eol=lf\n',
    'v3/package.json': JSON.stringify({ name: 'agent-gateway', version: '3.0.0-dev', scripts: { test: 'node --test', 'cutover:plan': 'node scripts/cutover.mjs --plan' }, devDependencies: { 'electron-builder': '1' } }),
    'v3/package-lock.json': '{"v3":true}',
    'v3/README.md': '<!-- cut-over: from here -->\n# dev\n[plan](../docs/REBUILD-PLAN.md)\n<!-- cut-over: to here -->\n\n## Rules\n\nSee [constants](src/constants/README.md).\n',
    'v3/src/constants/app.js': 'export const GATEWAY_RELEASE = false;\n',
    'v3/src/constants/README.md': 'Plan: [here](../../../docs/REBUILD-PLAN.md)\n',
    'v3/bin/dev.mjs': 'dev',
    'v3/app/mac/build-mac-tools.sh': 'v3 mac',
    'v3/test/mock-studio-backend.mjs': 'v3 mock',
    'v3/test/cutover.test.mjs': 'this test',
    'v3/scripts/cutover.mjs': 'this script',
    'v3/docs/CUTOVER.md': 'steps',
    'v3/.gitignore': '!bin/\n',
    'v3/.gitattributes': 'src/x/** -text\n',
    'v3/node_modules/x/index.js': 'dep',
    ...extra,
  };
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text);
  }
  return dir;
}
const run = (/** @type {string[]} */ args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
const read = (/** @type {string} */ dir, /** @type {string} */ f) => fs.readFileSync(path.join(dir, f), 'utf8');
const has = (/** @type {string} */ dir, /** @type {string} */ f) => fs.existsSync(path.join(dir, f));

test('a rehearsal moves v3 to the root, deletes v2, keeps the listed files and flips the one switch', (t) => {
  const dir = makeRepo();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const r = run(['--repo', dir, '--rehearsal']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(has(dir, 'v3'), false, 'v3/ is gone, node_modules with it');
  for (const f of ['server.js', 'lib/a.js', 'electron/main.cjs', 'scripts/smoke-live.mjs']) assert.equal(has(dir, f), false, `${f} deleted`);
  for (const f of ['scripts/update.mjs', 'reference/community-standards.md', 'bin/dev.mjs', 'docs/CUTOVER.md']) assert.ok(has(dir, f), `${f} there`);
  assert.equal(has(dir, 'scripts/cutover.mjs') || has(dir, 'test/cutover.test.mjs'), false, 'the script and its test end with the cut-over');
  assert.equal(read(dir, 'test/mock-studio-backend.mjs'), 'v3 mock', "v3's file replaces v2's of the same name");
  assert.equal(read(dir, 'src/constants/app.js'), 'export const GATEWAY_RELEASE = true;\n');
  const pkg = JSON.parse(read(dir, 'package.json'));
  assert.equal(pkg.name, 'agent-gateway');
  assert.equal(pkg.version, '3.0.0');
  assert.equal(pkg.scripts.update, 'node scripts/update.mjs', 'npm run update carried from v2');
  assert.equal(pkg.scripts.pack, 'electron-builder --dir');
  assert.equal(pkg.scripts['cutover:plan'], undefined, 'a script for a dropped file goes with it');
  assert.equal(read(dir, 'package-lock.json'), '{"v3":true}');
  const readme = read(dir, 'README.md');
  assert.match(readme, /^# Roblox Agent Gateway\n/);
  assert.match(readme, /\[constants\]\(src\/constants\/README\.md\)/, 'links inside v3 unchanged');
  assert.match(read(dir, 'src/constants/README.md'), /\]\(\.\.\/\.\.\/docs\/REBUILD-PLAN\.md\)/, 'a link out of v3 loses one ../');
  assert.match(read(dir, 'docs/REBUILD-PLAN.md'), /\]\(\.\.\/src\/constants\/app\.js\)/, 'a kept doc pointing into v3 follows the move');
  const ignore = read(dir, '.gitignore');
  assert.match(ignore, /^bin\/\*\/$/m, 'bundled folders under bin/ (rojo, mac-tools, ffmpeg) stay ignored');
  assert.doesNotMatch(ignore, /^bin\/$/m, "bin/ holds v3's launchers now");
  assert.match(read(dir, '.gitattributes'), /\*\.sh text eol=lf\nsrc\/x\/\*\* -text\n/);
  const release = read(dir, '.github/workflows/release.yml');
  assert.match(release, /- "src\/\*\*"/);
  assert.doesNotMatch(release, /server\.js|"electron\/\*\*"|lib\/recorder/);
  assert.match(release, /- run: sh app\/mac\/build-mac-tools\.sh bin\/mac-tools/, "the Mac job builds v3's helper");
  assert.equal(has(dir, 'lib'), false, "v2's lib/recorder goes with lib/");
  assert.match(release, /- run: npm run check\n/);
  assert.match(r.stdout, /not ready for the real cut-over/, 'the missing app shell is reported');

  const again = run(['--repo', dir, '--rehearsal']);
  assert.equal(again.status, 1);
  assert.match(again.stderr, /no v3\/package\.json: already cut over/);
});

test('it refuses, changing nothing, on a file in neither list, a git checkout, or an unready tree without --rehearsal', (t) => {
  const dir = makeRepo({ 'mystery.txt': '?' });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const r = run(['--repo', dir, '--rehearsal']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /neither list.*mystery\.txt/);
  assert.ok(has(dir, 'v3/package.json') && has(dir, 'server.js'), 'nothing changed');

  fs.rmSync(path.join(dir, 'mystery.txt'));
  const unready = run(['--repo', dir]);
  assert.equal(unready.status, 1);
  assert.match(unready.stderr, /not ready, nothing changed/);
  assert.ok(has(dir, 'v3/package.json'));

  fs.mkdirSync(path.join(dir, '.git'));
  const git = run(['--repo', dir]);
  assert.equal(git.status, 2);
  assert.match(git.stderr, /git checkout.*--for-real/s);
  assert.equal(run(['--repo', dir, '--for-real', '--rehearsal']).status, 2, '--rehearsal never with --for-real');
  assert.ok(has(dir, 'v3/package.json') && has(dir, 'server.js'), 'still nothing changed');
});

test("v3's own files win over kept ones, and its own Mac helper replaces v2's lib/recorder", (t) => {
  const dir = makeRepo({
    'v3/reference/community-standards.md': 'v3 standards',
    'reference/screening-prompt.md': 'v2 prompt',
    'v3/scripts/update.mjs': 'v3 update',
  });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const r = run(['--repo', dir, '--rehearsal']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(read(dir, 'reference/community-standards.md'), 'v3 standards');
  assert.equal(read(dir, 'scripts/update.mjs'), 'v3 update');
  assert.equal(has(dir, 'reference/screening-prompt.md'), false, "v2's screening prompt goes (v3's wording is in constants)");
  assert.equal(has(dir, 'lib'), false, "lib/recorder goes once v3 has its own helper");
  const release = read(dir, '.github/workflows/release.yml');
  assert.match(release, /- run: sh app\/mac\/build-mac-tools\.sh bin\/mac-tools/);
  assert.doesNotMatch(release, /lib\/recorder/);

  const docs = makeRepo({ 'v3/docs/REBUILD-PLAN.md': 'clash' });
  t.after(() => fs.rmSync(docs, { recursive: true, force: true }));
  const clash = run(['--repo', docs, '--rehearsal']);
  assert.equal(clash.status, 1);
  assert.match(clash.stderr, /would overwrite the kept docs\/REBUILD-PLAN\.md/);
});

test('the pieces: release paths from build.files, the release.yml rewrite, .gitignore and link fixes', () => {
  assert.deepEqual(releasePaths(['src/**/*', 'app/*', 'package.json', '!x']), ['src/**', 'app/**', 'package.json', 'package-lock.json', '.github/workflows/release.yml']);
  const out = rewriteRelease(RELEASE.replace(/\n/g, '\r\n'), ['src/**']);
  assert.match(out, /paths:\r\n {6}- "src\/\*\*"\r\n {2}workflow_dispatch/);
  assert.throws(() => rewriteRelease('on: {}\n', []), /no 'paths:'/);
  assert.equal(mergeGitignore('a\nbin/\n', '# c\n!bin/\nnew/\n'), 'a\nbin/*/\n\n# From v3\nnew/\n');
  assert.equal(fixLinks('[x](https://e.com/a) [y](#h) [z](../docs/A.md#s)', 'v3/README.md', 'README.md'), '[x](https://e.com/a) [y](#h) [z](docs/A.md#s)');
});

test("v2's open test copies block the cut-over (parity N2): from v2's list_roblox_studios on v2's own port; no answer is a note to check by hand", async () => {
  const v2Dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cutover-v2-'));
  fs.writeFileSync(path.join(v2Dir, 'config.json'), JSON.stringify({ port: 5999 }));
  const ports = [];
  const answer = (body) => async (port) => { ports.push(port); return typeof body === 'string' ? body : JSON.stringify(body); };
  const studios = [{ target_studio_id: 'win:1' }, { target_studio_id: 'agent:2', testCopy: true }, { target_studio_id: 'agent:3', testCopy: true }];
  assert.deepEqual(await openV2TestCopies({ v2Dir, list: answer({ studios }) }), { ids: ['agent:2', 'agent:3'] });
  assert.deepEqual(ports, [5999], "v2's own port");
  assert.deepEqual(await openV2TestCopies({ v2Dir, list: answer(studios.slice(0, 1)) }), { ids: [] });
  assert.match(/** @type {*} */ (await openV2TestCopies({ v2Dir, list: answer('Studio MCP is down') })).unknown, /not JSON/);
  assert.match(/** @type {*} */ (await openV2TestCopies({ v2Dir, list: async () => { throw new Error('ECONNREFUSED'); } })).unknown, /did not answer on 5999/);
});

test("v2 must be idle (CUTOVER.md precondition 4): calls in flight, playtests and uploads waiting hold the cut-over; this check's own calls don't", async () => {
  const v2Dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cutover-v2-'));
  const status = (body) => async () => JSON.stringify(body);
  const busy = await v2InFlight({ v2Dir, status: status({
    activeCalls: [{ tool: 'start_stop_play', targetStudioId: 'agent:1' }, { tool: 'gateway_status', backend: null }],
    playtests: { 'agent:1': { holder: { label: 'run_playtest Hollow' }, waiting: [] }, 'agent:2': { holder: null, waiting: [] } },
    assets: { pending: 1, needsYou: 1 },
  }) });
  assert.deepEqual(busy, { busy: ['1 call(s) in flight (start_stop_play on agent:1)', '1 playtest(s) running or queued (agent:1: run_playtest Hollow)', '1 upload(s) waiting for approval (approve or decline them, or the agent cancels)'] });
  assert.deepEqual(await v2InFlight({ v2Dir, status: status({ activeCalls: [{ tool: 'list_roblox_studios' }], playtests: {}, assets: { pending: 0 } }) }), { busy: [] });
  assert.match(/** @type {*} */ (await v2InFlight({ v2Dir, status: async () => 'down' })).unknown, /gateway_status/);
});
