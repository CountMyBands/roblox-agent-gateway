// The gateway's own Rojo plugin (src/features/rojo/plugin/, pluginApi.js):
// the generated .rbxmx is a well-formed model with the expected scripts, and
// the plugin API it talks to (on a free port, never ROJO_MANAGER_PORT) keeps
// the leases the one record of who syncs what: a sync started by hand takes
// the lease under the same rules as agents or is told to disconnect, saying
// why; Connect grants, refuses or takes over per the lease rules; Disconnect
// and a "not connected" report release. Luau can't run here, so the contract
// around it is tested. Studios, Rojo and ssh are fakes (fakes.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRojoWorld } from '../src/features/rojo/fakes.js';
import { PLUGIN_SOURCE, configSource, pluginModel } from '../src/features/rojo/plugin/model.js';
import {
  ROJO_GATEWAY_PLUGIN_CONNECT_GRACE_SECONDS, ROJO_GATEWAY_PLUGIN_FILE_NAME, ROJO_GATEWAY_PLUGIN_FOLDER, ROJO_GATEWAY_PLUGIN_REPORT_SECONDS,
  ROJO_GATEWAY_PLUGIN_VERSION, ROJO_MANAGER_PORT, ROJO_PLUGIN_FILE_NAME, ROJO_PLUGIN_MANAGED,
} from '../src/constants/rojo.js';

// ------------------------------------------------------------ the model file

/**
 * A small XML reader for the generated model: checks every tag closes in
 * order (CDATA sections skipped as text) and returns the Item tree.
 * @param {string} xml
 */
function readModel(xml) {
  const root = { cls: 'root', props: {}, children: [] };
  const stack = [{ tag: '#doc', node: root }];
  let prop = null;
  let i = 0;
  while (i < xml.length) {
    if (xml.startsWith('<![CDATA[', i)) {
      const end = xml.indexOf(']]>', i);
      assert.ok(end > 0, 'CDATA closes');
      if (prop) prop.text += xml.slice(i + 9, end);
      i = end + 3;
      continue;
    }
    if (xml[i] !== '<') {
      const next = xml.indexOf('<', i);
      const text = xml.slice(i, next < 0 ? xml.length : next);
      if (prop) prop.text += text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
      else assert.match(text, /^\s*$/, 'no stray text between tags');
      i = next < 0 ? xml.length : next;
      continue;
    }
    const end = xml.indexOf('>', i);
    const tag = xml.slice(i + 1, end);
    i = end + 1;
    if (tag.startsWith('/')) {
      const name = tag.slice(1);
      const open = stack.pop();
      assert.equal(open.tag, name, `</${name}> closes <${open.tag}>`);
      if (open.prop) { stack.at(-1).node.props[open.prop.name] = open.prop.text; prop = null; }
      continue;
    }
    const name = /^([\w:]+)/.exec(tag)[1];
    const attrs = Object.fromEntries([...tag.matchAll(/([\w:]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
    if (name === 'Item') {
      const node = { cls: attrs.class, ref: attrs.referent, props: {}, children: [] };
      stack.at(-1).node.children.push(node);
      stack.push({ tag: name, node });
    } else if (stack.at(-1).tag === 'Properties') {
      prop = { name: attrs.name, text: '' };
      stack.push({ tag: name, node: stack.at(-1).node, prop });
    } else {
      stack.push({ tag: name, node: stack.at(-1).node });
    }
  }
  assert.equal(stack.length, 1, 'every tag is closed');
  return root;
}

test('the plugin file is a well-formed Roblox XML model: one Script with its Config module, the code and this machine\'s values', () => {
  const xml = pluginModel({ port: 5871, machine: 'win' });
  assert.match(xml, /^<roblox [^>]*version="4">\n/);
  const model = readModel(xml);
  assert.equal(model.children.length, 1);
  const [script] = model.children;
  assert.equal(script.cls, 'Script');
  assert.equal(script.props.Name, ROJO_GATEWAY_PLUGIN_FOLDER);
  assert.equal(script.props.Disabled, 'false');
  assert.equal(script.props.Source, PLUGIN_SOURCE, 'the code is carried exactly');
  assert.deepEqual(script.children.map((c) => [c.cls, c.props.Name]), [['ModuleScript', 'Config']]);
  const config = script.children[0].props.Source;
  assert.equal(config, configSource({ port: 5871, machine: 'win' }));
  assert.match(config, /PORT = 5871,/);
  assert.match(config, /MACHINE = "win",/);
  assert.match(config, new RegExp(`VERSION = ${ROJO_GATEWAY_PLUGIN_VERSION},`));
  assert.match(config, new RegExp(`REPORT_SECONDS = ${ROJO_GATEWAY_PLUGIN_REPORT_SECONDS},`));
  assert.match(config, /AUTO_ACCEPT = false,/, 'a sync started by hand waits for the person\'s click');

  // What the code relies on: the Config keys it reads, the three plugin API routes, Multiplex's functions.
  for (const key of ['PORT', 'MACHINE', 'VERSION', 'FOLDER', 'ENGINE', 'TOOLBAR', 'REPORT_SECONDS', 'CONNECT_TIMEOUT', 'AUTO_ACCEPT', 'MIN_ENGINE_VERSION', 'NO_ENGINE', 'OLD_ENGINE']) {
    assert.match(PLUGIN_SOURCE, new RegExp(`Config\\.${key}\\b`), `main.luau reads Config.${key}`);
    assert.match(config, new RegExp(`\\t${key} = `), `Config has ${key}`);
  }
  for (const route of ['report', 'connect', 'disconnect']) assert.match(PLUGIN_SOURCE, new RegExp(`post\\("${route}"`));
  for (const fn of ['GetStatus', 'Connect', 'Disconnect']) assert.match(PLUGIN_SOURCE, new RegExp(`\\.${fn}:Invoke\\(`));
  assert.ok(!/\bwhile true do\b/.test(PLUGIN_SOURCE), 'the report loop ends when the plugin unloads');

  // A "]]>" or markup in a value can't break the file; a bad port is refused.
  const odd = readModel(pluginModel({ port: 1, machine: 'a]]>b<c>&"' }));
  assert.match(odd.children[0].children[0].props.Source, /MACHINE = "a\]\]>b<c>&\\"",/);
  assert.throws(() => configSource({ port: 'x', machine: 'win' }), /not a port/);
});

test('the plugin install writes Rojo Multiplex and the gateway\'s own plugin for this PC (ROJO_PLUGIN_MANAGED)', async () => {
  assert.equal(ROJO_PLUGIN_MANAGED, true, 'on in v3: the gateway\'s plugin is installed beside Rojo Multiplex');
  const w = await createRojoWorld({ managerPort: 0 });
  const bundled = path.join(w.dataDir, 'RojoMultiplex.rbxm');
  fs.writeFileSync(bundled, 'PLUGIN');
  const w2 = await createRojoWorld({ dataDir: w.dataDir, managerPort: 0, deps: { pluginFile: bundled } });
  await w2.feature.start();
  try {
    const out = await w2.feature.api.installPlugin();
    assert.equal(out.installed, path.join(w.dataDir, 'plugins', ROJO_PLUGIN_FILE_NAME));
    assert.equal(out.gatewayPlugin, path.join(w.dataDir, 'plugins', ROJO_GATEWAY_PLUGIN_FILE_NAME));
    const config = readModel(fs.readFileSync(out.gatewayPlugin, 'utf8')).children[0].children[0].props.Source;
    assert.match(config, new RegExp(`PORT = ${w2.feature.manager.port()},`), "this PC's copy asks this gateway's plugin API port");
    assert.match(config, /MACHINE = "win",/);
    assert.notEqual(w2.feature.manager.port(), ROJO_MANAGER_PORT);
  } finally {
    await w2.feature.stop();
  }
});

// ------------------------------------------------------------ the plugin API

/** @param {number} port @param {string} route @param {object} body */
function post(port, route, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: `/api/plugin/${route}`, headers: { 'content-type': 'application/json' } }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(text) }));
    });
    req.on('error', reject);
    req.end(data);
  });
}

/**
 * Hollow Game (place 555) on the hub, its user's own Studio win:harbor, a test
 * copy win:copy of the same place, and win:other (place 777); the plugin API
 * on a free port.
 */
async function world(t, o = {}) {
  const w = await createRojoWorld({ managerPort: 0, ...o });
  w.studios.add('win:harbor', { name: 'Hollow Game', placeId: 555 })
    .add('win:copy', { name: 'Hollow Game copy', placeId: 555, testCopy: true })
    .add('win:other', { name: 'Other', placeId: 777 });
  const harbor = w.feature.api.add({ projectPath: w.project('harbor', { name: 'Hollow Game', servePlaceIds: [555] }) }).project;
  await w.feature.start();
  t.after(() => w.feature.stop());
  const port = w.feature.manager.port();
  /** What a plugin in a window sends. @param {string} session @param {object} extra */
  const plugin = (session, extra = {}) => ({ session, machine: 'win', placeId: 555, place: 'Hollow Game', pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION, ...extra });
  return { ...w, harbor, port, plugin, call: w.call, post: (/** @type {string} */ route, /** @type {object} */ body) => post(port, route, body) };
}

test('a sync started by hand in Studio takes the lease (the map shows it); stopping it there releases it', async (t) => {
  const w = await world(t);
  // Nothing synced: the answer offers the place's project.
  const idle = await w.post('report', w.plugin('s-harbor', { studioId: 'win:harbor', connected: null }));
  assert.equal(idle.status, 200);
  assert.equal(idle.body.studioId, 'win:harbor');
  assert.deepEqual(idle.body.offer, { id: w.harbor.id, name: 'Hollow Game' });
  assert.equal(idle.body.action, 'keep');

  // Multiplex's own widget connected it by hand: the gateway records the lease.
  const hand = await w.post('report', w.plugin('s-harbor', { studioId: 'win:harbor', connected: w.harbor.id }));
  assert.equal(hand.body.action, 'keep');
  assert.deepEqual(hand.body.holds, { id: w.harbor.id, name: 'Hollow Game' });
  const holder = w.feature.leases.holderOf(w.harbor.id);
  assert.deepEqual({ id: holder.studioId, by: holder.by, link: holder.link }, { id: 'win:harbor', by: 'plugin', link: 'thisPC' });
  const entry = w.feature.api.map().find((e) => e.project === w.harbor.id);
  assert.equal(entry.syncing.target_studio_id, 'win:harbor', 'the map draws the line to the window');
  assert.ok(w.activity.list().some((e) => e.kind === 'event' && /win:harbor started syncing Hollow Game in Studio/.test(e.message)));

  // Disconnected there: the next report frees it.
  const off = await w.post('report', w.plugin('s-harbor', { connected: null }));
  assert.equal(off.body.studioId, 'win:harbor', 'the session is remembered');
  assert.equal(w.feature.leases.holderOf(w.harbor.id), null);
  assert.equal(w.feature.api.map().find((e) => e.project === w.harbor.id).syncing, null);
});

test('a hand sync in a second window is told to disconnect, saying who has it; takeover only when asked and allowed', async (t) => {
  const w = await world(t);
  // An agent synced the test copy (rojo_connect, which also stamps the window's id into the plugin's folder).
  const r = await w.call('rojo_connect', { target_studio_id: 'win:copy', project: 'Hollow Game' });
  assert.equal(r.isError, false, r.text);
  assert.match(w.studios.scripts.at(-1).code, new RegExp(`FindFirstChild\\("${ROJO_GATEWAY_PLUGIN_FOLDER}"\\)[\\s\\S]*SetAttribute\\("StudioId", "win:copy"\\)`));
  assert.doesNotMatch(w.studios.scripts.at(-1).code, /__[A-Z_]+__/, 'every placeholder is filled');

  // The user connects their own Studio by hand: refused (one window at a time), told why.
  const second = await w.post('report', w.plugin('s-harbor', { studioId: 'win:harbor', connected: w.harbor.id }));
  assert.equal(second.body.action, 'disconnect');
  assert.match(second.body.why, /^Synced to win label › Hollow Game copy now$/);
  assert.equal(w.feature.leases.holderOf(w.harbor.id).studioId, 'win:copy', 'the lease did not move');
  assert.ok(w.decisions().some((d) => d.constant === 'rojo.ROJO_CONNECT_EXCLUSIVE' && d.action === 'refuse'));
  // Its widget offers a takeover: the holder is a window the gateway opened.
  const offered = await w.post('report', w.plugin('s-harbor', { studioId: 'win:harbor', connected: null }));
  assert.equal(offered.body.offer.heldBy, 'win label › Hollow Game copy');
  assert.equal(offered.body.canTakeOver, true);

  // Connect without takeover is refused; with it the project moves, and the copy is disconnected.
  const no = await w.post('connect', w.plugin('s-harbor', { studioId: 'win:harbor' }));
  assert.equal(no.status, 403);
  assert.equal(no.body.ok, false);
  assert.equal(no.body.reason, 'rojo.ROJO_CONNECT_EXCLUSIVE');
  const yes = await w.post('connect', w.plugin('s-harbor', { studioId: 'win:harbor', takeover: true }));
  assert.equal(yes.status, 200, JSON.stringify(yes.body));
  assert.deepEqual({ ok: yes.body.ok, outcome: yes.body.outcome, id: yes.body.project.id, host: yes.body.project.host, port: yes.body.project.port }, { ok: true, outcome: 'takenOver', id: w.harbor.id, host: 'localhost', port: w.harbor.port });
  assert.equal(w.feature.leases.holderOf(w.harbor.id).studioId, 'win:harbor');
  await new Promise((r) => setImmediate(r));
  assert.ok(w.studios.scripts.some((s) => s.fullId === 'win:copy' && s.action === 'disconnect'), 'the previous window is told to stop');

  // Until the plugin reports the sync, a "not connected" report keeps the lease (Rojo is still connecting).
  const connecting = await w.post('report', w.plugin('s-harbor', { studioId: 'win:harbor', connected: null }));
  assert.equal(connecting.body.action, 'keep');
  assert.equal(w.feature.leases.holderOf(w.harbor.id).studioId, 'win:harbor');
  w.clock.advance((ROJO_GATEWAY_PLUGIN_CONNECT_GRACE_SECONDS + 1) * 1000);
  await w.post('report', w.plugin('s-harbor', { studioId: 'win:harbor', connected: null }));
  assert.equal(w.feature.leases.holderOf(w.harbor.id), null, 'after the grace, a window that never synced lets it go');
});

test('the plugin never takes a project from the user\'s own Studio; its Disconnect releases the lease', async (t) => {
  const w = await world(t);
  // The user's own Studio holds it (by hand).
  await w.post('report', w.plugin('s-harbor', { studioId: 'win:harbor', connected: w.harbor.id }));
  assert.equal(w.feature.leases.holderOf(w.harbor.id).studioId, 'win:harbor');
  // The copy's plugin: no takeover offered, and asking anyway is refused (ROJO_CONNECT_KEEP_USER_STUDIO).
  const copy = await w.post('report', w.plugin('s-copy', { studioId: 'win:copy', connected: null }));
  assert.equal(copy.body.canTakeOver, false);
  const taken = await w.post('connect', w.plugin('s-copy', { studioId: 'win:copy', takeover: true }));
  assert.equal(taken.status, 403);
  assert.equal(taken.body.reason, 'rojo.ROJO_CONNECT_KEEP_USER_STUDIO');
  assert.equal(taken.body.error, 'Synced to win label › Hollow Game now');
  // A window on another place gets no offer.
  const other = await w.post('report', w.plugin('s-other', { studioId: 'win:other', placeId: 777, place: 'Other', connected: null }));
  assert.equal(other.body.offer, null);
  // The user's Disconnect in the widget.
  const off = await w.post('disconnect', w.plugin('s-harbor', { studioId: 'win:harbor' }));
  assert.deepEqual(off.body, { ok: true, released: [w.harbor.id] });
  assert.equal(w.feature.leases.holderOf(w.harbor.id), null);
  // Now the copy may connect: granted, the link readied, nothing run in Studio by the gateway (the plugin connects).
  const before = w.studios.scripts.length;
  const ok = await w.post('connect', w.plugin('s-copy', { studioId: 'win:copy' }));
  assert.equal(ok.body.ok, true);
  assert.equal(ok.body.outcome, 'granted');
  assert.equal(w.studios.scripts.length, before);
});

test('a window the gateway can\'t name can\'t sync by hand (ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY); one it can is found by place', async (t) => {
  const w = await world(t);
  // Two windows with place 555 on win and no stamp: the gateway can't tell which.
  const unknown = await w.post('report', w.plugin('s-x', { connected: w.harbor.id }));
  assert.equal(unknown.body.studioId, null);
  assert.equal(unknown.body.action, 'disconnect');
  assert.match(unknown.body.why, /can't tell which Studio window this is on 'win' \(2 windows there have place 555 open\)/);
  await w.post('report', w.plugin('s-x', { connected: w.harbor.id }));
  assert.equal(w.decisions().filter((d) => d.constant === 'rojo.ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY').length, 1, 'recorded once, not every report');
  assert.equal(w.feature.leases.holderOf(w.harbor.id), null);
  const asked = await w.post('connect', w.plugin('s-x'));
  assert.equal(asked.status, 403);
  assert.equal(asked.body.reason, 'rojo.ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY');
  // The only window with place 777 is found without a stamp, and remembered by its session.
  const other = await w.post('report', w.plugin('s-o', { placeId: 777, place: 'Other', connected: null }));
  assert.equal(other.body.studioId, 'win:other');
  // An older plugin is told to restart Studio after the update.
  const old = await w.post('report', w.plugin('s-o', { pluginVersion: 0, connected: null }));
  assert.equal(old.body.update, true);
  assert.match(old.body.message, /Restart Studio/);
});
