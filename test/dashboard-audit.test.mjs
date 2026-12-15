// The 2026-12-08 dashboard audit: bugs where one view's copy of shared logic drifted, and polling that fetched the same
// data again and again. Each test names what it pins.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const U = await import('../dashboard/ui.js');
const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');

test('listSig: a capped log still changes when a new entry pushes the oldest out (its length alone does not)', () => {
  const full = [{ at: 't1', type: 'call' }, { at: 't2', type: 'call' }];
  const next = [{ at: 't2', type: 'call' }, { at: 't3', type: 'call' }];
  assert.equal(full.length, next.length);
  assert.notEqual(U.listSig(full), U.listSig(next));
  assert.equal(U.listSig(full), U.listSig([...full]));
  assert.equal(U.listSig([]), U.listSig(null));
});

test('Activity and Devices redraw on listSig, never on the log length alone', () => {
  assert.match(read('../dashboard/views/activity.js'), /listSig\(S\.entries\)/);
  const dev = read('../dashboard/views/devices.js');
  assert.match(dev, /listSig\(activityEntries\)/);
  assert.doesNotMatch(dev, /activityEntries\.length/);
});

test('Devices reads the activity log only while a panel shows its Last action, and only its calls', () => {
  const dev = read('../dashboard/views/devices.js');
  assert.doesNotMatch(dev, /get\('\/activity'\)/, 'never the whole log');
  assert.match(dev, /wantsActivity\(\) \? get\('\/activity\?kind=call'\)/);
  assert.match(dev, /if \(wantsActivity\(\)\) void loadActivity\(\);/, 'read at once when such a panel opens');
});

test('Keys: the poll redraws only on a change, and never under the user\'s typing (the hold reason lost focus)', () => {
  const keys = read('../dashboard/views/keys.js');
  assert.match(keys, /sig !== refreshSig && !typing/);
  assert.match(keys, /content\.contains\(document\.activeElement\)/);
});

test('the project panel\'s reads run from the host\'s poll, not only on a redraw', () => {
  assert.match(read('../dashboard/views/projectPanel.js'), /tick\(now = Date\.now\(\)\) \{ ensureLoads\(now\); \}/);
  assert.match(read('../dashboard/views/projects.js'), /panel\.tick\(\);/);
  assert.match(read('../dashboard/views/devices.js'), /projPanel\.tick\(\);/);
});

test('one read per endpoint: the shell and the open page share /devices-map and /keys; the badge reads /tray', () => {
  const api = read('../dashboard/api.js');
  assert.match(api, /export function getShared\(p\)/);
  assert.match(api, /shared\.clear\(\); return api\(p, \{ method: 'POST'/, 'a write starts fresh');
  const app = read('../dashboard/app.js');
  assert.match(app, /getShared\('\/devices-map'\)/);
  assert.match(app, /get\('\/tray'\)/);
  assert.doesNotMatch(app, /get\('\/uploads'\)/, 'never all of Uploads for one count');
  for (const f of ['devices.js', 'projects.js', 'activity.js']) assert.match(read(`../dashboard/views/${f}`), /getShared\('\/devices-map'\)/, f);
  assert.match(read('../dashboard/views/keys.js'), /getShared\('\/keys'\)/);
  assert.match(read('../dashboard/views/activity.js'), /\/playtests\?only=copies/);
});

test('poll reads at once when the tab shows again, and never runs two reads at once', () => {
  const ui = read('../dashboard/ui.js');
  assert.match(ui, /addEventListener\('visibilitychange', onShow\)/);
  assert.match(ui, /if \(stopped \|\| running\) return;/);
});

test('Activity: a gateway decision reads without its raw launch key, and with machine names (no paths or ids)', async () => {
  globalThis.location ??= /** @type {*} */ ({ hash: '', pathname: '/', search: '' });
  globalThis.sessionStorage ??= /** @type {*} */ ({ getItem: () => null, setItem() {} });
  const A = await import('../dashboard/views/activity.js');
  const names = new Map([['mac_book', 'MacBook']]);
  assert.equal(A.plainSummary("mac_book|file:/Users/tester/.rag/places/fort-20261208.v3.rbxl: waiting 4s after the previous launch on 'mac_book' (launches that close together sign Studio out)", names),
    'waiting 4s after the previous launch on MacBook (launches that close together sign Studio out)');
  assert.equal(A.plainSummary('pc|place:123: not launched - already open', names), 'not launched - already open');
  assert.equal(A.plainSummary("Refused to open x on 'other'", names), "Refused to open x on 'other'", 'an unknown id stays');
});

test('Keys: a missing scope reads in words (no raw scope codes on screen)', async () => {
  globalThis.location ??= /** @type {*} */ ({ hash: '', pathname: '/', search: '' });
  globalThis.sessionStorage ??= /** @type {*} */ ({ getItem: () => null, setItem() {} });
  const K = await import('../dashboard/views/keys.js');
  const slot = { use: 'audio', keyId: 'k', keyLabel: 'main', needs: [{ name: 'asset', operation: 'write' }], missing: [{ name: 'asset', operation: 'write' }], grantNeeds: [{ name: 'asset-permissions', operation: 'write' }], grantMissing: [{ name: 'asset-permissions', operation: 'write' }] };
  const words = K.scopeParts(slot, [slot]).filter((x) => x.miss).map((x) => x.w);
  assert.ok(words.includes('Assets write'), words.join());
  assert.ok(words.includes('Asset permissions write (to let games use them)'), words.join());
  assert.match(read('../dashboard/views/keys.js'), /`Needs \$\{x\.w \?\? x\.t\}`/);
});

test('no hover tooltips: h() drops title and data-tip, nothing sets a title by hand, no tooltip code is left', () => {
  assert.match(read('../dashboard/ui.js'), /if \(k === 'title' \|\| k === 'data-tip'\) continue;/);
  const files = ['../dashboard/app.js', ...fs.readdirSync(new URL('../dashboard/views/', import.meta.url)).filter((f) => f.endsWith('.js')).map((f) => `../dashboard/views/${f}`)];
  for (const f of files) assert.doesNotMatch(read(f), /(?<!document)\.title = |setAttribute\('(?:title|data-tip)'/, f);
  assert.doesNotMatch(read('../dashboard/app.js'), /initTooltips/);
  assert.doesNotMatch(read('../dashboard/theme.css'), /\.rag-tip/);
});

test('one filter control, one empty state, one set of alert tints', () => {
  for (const f of ['activity.js', 'projects.js', 'uploads.js']) assert.match(read(`../dashboard/views/${f}`), /segmented\(\[/, f);
  const css = ['../dashboard/theme.css', ...fs.readdirSync(new URL('../dashboard/views/', import.meta.url)).filter((f) => f.endsWith('.css')).map((f) => `../dashboard/views/${f}`)];
  for (const f of css) {
    const s = read(f).replace(/--(?:warn|crit)-(?:bg|tint|line):[^;]*;/g, '');
    const shades = s.match(/color-mix\(in srgb, var\(--(?:warn|warning|critical)\) \d+%, var\(--(?:page|panel|raised|line-2)\)\)/g) ?? [];
    assert.deepEqual(shades, [], `${f} mixes its own alert shade: use --warn-/--crit-bg, -tint, -line`);
    assert.doesNotMatch(s, /\.(?:set-empty|apr-none|hr-none|rl-empty)\b/, f);
  }
});

test('one wording table per problem: PROBLEMS holds the tag, the heading and what to do; no view keeps its own copy', () => {
  assert.equal(U.problemWord('mcpOff'), 'MCP off');
  assert.equal(U.problemTitle('mcpOff'), 'Studio MCP is off');
  assert.equal(U.problemTitle('pluginOld'), 'Old plugin', 'the heading falls back to the tag');
  assert.equal(U.problemTodo('mcpOff'), 'Turn on Studio MCP');
  assert.equal(U.problemTodo('mcpOff', { inline: true }), 'turn on Studio MCP');
  assert.equal(U.problemTodo('mcpDisconnected', { inline: true }), 'Studio isn’t answering', 'a name keeps its capital');
  assert.equal(U.problemTodo('rojoFailed', { inline: true }), 'Rojo failed');
  assert.equal(U.problemWord('somethingNew'), 'Needs attention');
  assert.equal(U.problemTodo('somethingNew'), null);
  for (const f of ['../dashboard/app.js', '../dashboard/views/devices.js']) assert.doesNotMatch(read(f), /HEALTH_WORDS|HEALTH_TITLES|NEEDS_LINE|HEALTH_TRIAGE/, f);
});

test('one window namer: Devices, Activity and the shell all name windows and copies through names.js', () => {
  assert.match(read('../dashboard/views/devices.js'), /from '\.\.\/names\.js'/);
  assert.match(read('../dashboard/views/activity.js'), /from '\.\.\/names\.js'/);
  assert.match(read('../dashboard/app.js'), /from '\.\/names\.js'/);
  for (const f of ['../dashboard/app.js', '../dashboard/views/activity.js']) {
    const s = read(f);
    assert.doesNotMatch(s, /purpose \|\| 'Test copy'|'Studio window'|const RAW_STUDIO_ID|const PLACE_ID_SUFFIX/, f);
  }
});

test('Keys, Uploads and Settings errors show their problem\'s own icon, never a bare red dot', () => {
  for (const f of ['keys.js', 'uploads.js', 'settings.js']) assert.doesNotMatch(read(`../dashboard/views/${f}`), /class: 'dot bad'/, f);
  for (const k of ['keyHeld', 'keyOnHold', 'keyInvalid', 'keyCheckFailed', 'scopeMissing', 'cookieInvalid', 'uploadBlocked', 'uploadFailed', 'actionFailed']) assert.ok(U.PROBLEMS[k], k);
  assert.equal(U.PROBLEMS.keyOnHold.level, 'fixing', 'a hold you set is grey, not an error');
  assert.match(read('../dashboard/theme.css'), /\.st\.ic\.lv\.critical, \.st\.ic\.lv\.critical svg \{ color: var\(--critical\); \}/, 'the colours work on every page');
});

test('one focus trap: Tab stays inside the topmost open dialog, whichever view opened it', () => {
  const el = (name) => ({ name, getClientRects: () => [1], focus() { globalThis.document.activeElement = this; } });
  const a = el('a'); const b = el('b'); const outside = el('page');
  const box = { querySelectorAll: () => [a, b], contains: (x) => x === a || x === b };
  globalThis.document = /** @type {*} */ ({ activeElement: b, querySelectorAll: (q) => (q === '[aria-modal="true"]' ? [box] : []) });
  const key = (shiftKey = false) => ({ key: 'Tab', shiftKey, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } });
  assert.equal(U.trapDialogTab(/** @type {*} */ (key())), true); assert.equal(document.activeElement, a, 'Tab on the last wraps to the first');
  assert.equal(U.trapDialogTab(/** @type {*} */ (key(true))), true); assert.equal(document.activeElement, b, 'Shift+Tab on the first wraps to the last');
  document.activeElement = outside;
  assert.equal(U.trapDialogTab(/** @type {*} */ (key())), true); assert.equal(document.activeElement, a, 'focus outside comes back in');
  document.activeElement = a;
  assert.equal(U.trapDialogTab(/** @type {*} */ (key())), false, 'inside, Tab moves as usual');
  globalThis.document = /** @type {*} */ ({ activeElement: null, querySelectorAll: () => [] });
  assert.equal(U.trapDialogTab(/** @type {*} */ (key())), false, 'no dialog: nothing to do');
  assert.match(read('../dashboard/app.js'), /if \(trapDialogTab\(e\)\) return;/);
  assert.doesNotMatch(read('../dashboard/views/settings.js'), /function trapTab/);
});

test('one panel route: Devices and Projects push when a panel opens and replace when it closes', () => {
  for (const f of ['devices.js', 'projects.js']) {
    const s = read(`../dashboard/views/${f}`);
    assert.match(s, /panelRoute\(/, f);
    assert.doesNotMatch(s, /history\.(?:push|replace)State/, f);
  }
});

test('shared helpers: "just now / N ago" and the dialog X each have one copy; no Technical fold anywhere (the user 2026-12-15: "remove technical stuff")', () => {
  assert.equal(U.agoWords('now'), 'just now');
  assert.equal(U.agoWords('5 min'), '5 min ago');
  const views = ['../dashboard/ui.js', ...fs.readdirSync(new URL('../dashboard/views/', import.meta.url)).filter((f) => f.endsWith('.js')).map((f) => `../dashboard/views/${f}`)];
  const all = views.map((f) => read(f)).join('\n');
  assert.equal((all.match(/'just now'/g) ?? []).length, 1, 'only agoWords says it');
  assert.equal((all.match(/class: 'wdlg-x'/g) ?? []).length, 1, 'only closeButton draws the X');
  assert.equal((all.match(/Technical ▸|techFold|tech-fold/g) ?? []).length, 0, 'no Technical fold');
  assert.match(read('../dashboard/views/activity.js'), /const more = Boolean\(r\.failed \|\| /, 'an Activity row with nothing more to say does not open onto empty space');
});
