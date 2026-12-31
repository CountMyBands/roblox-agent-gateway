// The gateway's one Studio plugin (src/features/rojo/plugin/: Rojo's client
// from Alex's Rojo Multiplex fork with the gateway built in) and its side of
// the plugin API (pluginApi.js, manager.js, pluginSecrets.js):
//   - the checked-in build matches its sources and holds the expected scripts
//     and the GatewayConfig module each install writes;
//   - the install writes one file per machine (its port, machine id and own
//     secret, kept only hashed) and removes the files the gateway installed
//     before, never the user's other plugins; observe mode refuses it (409);
//   - the plugin API lists every project on every machine with its host and
//     holder, and grants or refuses per the lease rules, including the user's
//     own window and its confirm (by: 'user'); every request needs a machine
//     secret and is pinned to that machine.
// Luau can't run here, so the contract around it is tested. Studios, Rojo and
// the device link are fakes (fakes.js; the Mac's app hosts its project with
// the real devices/rojoHost.js on fake processes); the build is read, never
// rebuilt.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRojoWorld, FakeAppTunnels, FakeRojoProcesses } from '../src/features/rojo/fakes.js';
import { createRojoHost } from '../src/devices/rojoHost.js';
import {
  CONFIG_MODULE, PLUGIN_BUILD, PLUGIN_BUILD_INFO, PLUGIN_DIR, buildId, configSource, configSpan, modelHash, pluginModel, readBuild, sourceHash, swapModel,
} from '../src/features/rojo/plugin/model.js';
import { connectScript } from '../src/features/rojo/luau.js';
import { mockMachine, startGateway, tmpDir, waitFor } from './helpers.mjs';
import {
  ROJO_GATEWAY_PLUGIN_AUTOMATION_VERSION, ROJO_GATEWAY_PLUGIN_CONNECT_GRACE_SECONDS, ROJO_GATEWAY_PLUGIN_FILE_NAME, ROJO_GATEWAY_PLUGIN_FOLDER,
  ROJO_GATEWAY_PLUGIN_NAME, ROJO_GATEWAY_PLUGIN_VERSION,
  ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY_PANEL_TEXT, ROJO_GATEWAY_PLUGIN_UNLISTED_GRACE_MS, ROJO_GATEWAY_PLUGIN_UNLISTED_PANEL_TEXT,
  ROJO_PLUGIN_SECRET_HEADER, ROJO_PLUGIN_SECRET_PREFIX, ROJO_SYNC_REATTACH_EVERY_MS, ROJO_SYNC_REATTACH_TRIES, ROJO_GATEWAY_PLUGIN_RESTART_TEXT,
  ROJO_PLUGIN_COPY_SYNC_AUTOMATION_VERSION,
} from '../src/constants/rojo.js';

// ------------------------------------------------------------ the model file

/**
 * A small XML reader for Roblox models: checks every tag closes in order
 * (CDATA sections read as text) and returns the Item tree.
 * @param {string} xml
 */
function readModel(xml) {
  const root = { cls: 'root', props: {}, children: [] };
  const stack = [{ tag: '#doc', node: root }];
  let prop = null;
  let i = 0;
  const unescape = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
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
      if (prop) prop.text += unescape(text);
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
    if (tag.endsWith('/')) continue; // <empty/>
    const name = /^([\w:]+)/.exec(tag)[1];
    const attrs = Object.fromEntries([...tag.matchAll(/([\w:]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
    if (name === 'Item') {
      const node = { cls: attrs.class, props: {}, children: [] };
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

/** @param {*} node @param {...string} names */
const child = (node, ...names) => names.reduce((n, name) => {
  const found = n?.children.find((c) => c.props.Name === name);
  assert.ok(found, `${n?.props.Name ?? 'root'} has ${name}`);
  return found;
}, node);

const model = readModel(readBuild());
const configOf = (xml) => child(readModel(xml), 'Rojo', 'Plugin', CONFIG_MODULE).props.Source;
/** The keys a Luau `return { KEY = value, ... }` module sets. @param {string} source */
const keysOf = (source) => [...source.matchAll(/^\t([A-Z_]+) = /gm)].map((m) => m[1]).sort();

test('the checked-in build is current: its sources\' hash and its own match build.json (npm run build:plugin)', () => {
  const info = JSON.parse(fs.readFileSync(PLUGIN_BUILD_INFO, 'utf8'));
  assert.equal(info.file, ROJO_GATEWAY_PLUGIN_FILE_NAME);
  assert.equal(info.sourceSha256, sourceHash(), 'the plugin sources changed since the last build: run npm run build:plugin');
  assert.equal(info.modelSha256, modelHash(fs.readFileSync(PLUGIN_BUILD, 'utf8')), 'the built file was changed by hand');
  assert.match(info.rojo, /^Rojo \d+\.\d+\.\d+/);
  // The vendored source says where it came from, under its licence.
  const source = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, 'SOURCE.json'), 'utf8'));
  assert.match(source.source.commit, /^[0-9a-f]{40}$/);
  assert.match(fs.readFileSync(path.join(PLUGIN_DIR, 'LICENSE.txt'), 'utf8'), /^Mozilla Public License Version 2\.0/);
});

test('the plugin reports connection state and the session error without echoing the machine secret', () => {
  const app = fs.readFileSync(path.join(PLUGIN_DIR, 'src', 'App', 'init.lua'), 'utf8');
  const gateway = fs.readFileSync(path.join(PLUGIN_DIR, 'src', 'Gateway.lua'), 'utf8');
  assert.match(app, /Gateway\.report\(external\.projectId, external\.status, external\.errorMessage/);
  const auth = fs.readFileSync(path.join(PLUGIN_DIR, 'src', 'GatewayAuth.lua'), 'utf8');
  assert.match(auth, /function GatewayAuth\.safeText[\s\S]*string\.find\(text, GatewayConfig\.SECRET, 1, true\) then\s+return nil/);
  assert.match(gateway, /Gateway\.post\("report", \{\s+connected = if disconnected then nil else connected,\s+status = status,\s+errorMessage = GatewayAuth\.safeText\(errorMessage\)/);
});

test('the Studio panel marks Disconnect before stopping Rojo and keeps the intent until acknowledged', () => {
  const app = fs.readFileSync(path.join(PLUGIN_DIR, 'src', 'App', 'init.lua'), 'utf8');
  const gateway = fs.readFileSync(path.join(PLUGIN_DIR, 'src', 'Gateway.lua'), 'utf8');
  assert.match(app, /function App:stopSyncing\(\)\s+self\.pendingDisconnect = self\.managedProjectId\s+self\.automationApi:disconnect\(\)/);
  assert.match(app, /local disconnected = self\.pendingDisconnect\s+local answer, status = Gateway\.report\(external\.projectId, external\.status, external\.errorMessage, disconnected\)/);
  assert.match(gateway, /disconnected = disconnected,/);
  assert.match(app, /if disconnected and answer\.disconnected == disconnected then\s+self\.pendingDisconnect = nil/);
});

test('the build holds Rojo\'s client, its packages, the gateway\'s modules and the panel', () => {
  assert.equal(model.children.length, 1);
  const rojo = child(model, 'Rojo');
  assert.equal(rojo.cls, 'Folder', 'the root is named Rojo: the code finds its packages from it');
  const plugin = child(rojo, 'Plugin');
  assert.equal(plugin.cls, 'Script', 'the plugin\'s entry script');
  // The entry script only starts the loader; Main mounts the panel (ROJO_GATEWAY_PLUGIN_SWAP: a gateway update is
  // swapped into an open Studio with no restart).
  assert.match(plugin.props.Source, /require\(script\.Loader\)\.start\(plugin, script\)/);
  assert.doesNotMatch(plugin.props.Source, /Roact/, 'the entry runs no panel code itself: a swap never replaces it');
  const main = child(plugin, 'Main').props.Source;
  assert.match(main, /Roact\.mount\([\s\S]*game:GetService\("CoreGui"\),\s+"Gateway Rojo UI"\s+\)/);
  assert.match(main, /PluginHost\.set\(host\)[\s\S]*require\(script\.Parent\.App\)/, 'the host is known before any module loads');
  const loader = child(plugin, 'Loader').props.Source;
  assert.match(loader, /Loader\.VERSION = 1/);
  assert.match(loader, /SerializationService:DeserializeInstancesAsync\(buffer\.fromstring\(bytes\)\)/);
  assert.match(loader, /local MACHINE_KEYS = \{ "SECRET", "PORT", "MACHINE" \}/, 'the secret never travels: the installed one is kept');
  assert.match(loader, /if RunService:IsRunning\(\) then\s+return false, "Studio is in Play"/);
  assert.match(loader, /item\.Enabled = false/, "a swapped-in tree's scripts never run by themselves");
  assert.match(loader, /current\.stop = run\(current\.main, plugin, host, handoff\)/, 'a build that fails: the old code runs again');
  // Studio never makes a toolbar button with the same id twice in a session (probe 2026-12-07): kept across swaps.
  const studio = (name) => child(plugin, 'App', 'Components', 'Studio', name).props.Source;
  assert.match(studio('StudioToggleButton'), /PluginHost\.keep\("button:" \.\. self\.props\.name/);
  assert.match(studio('StudioToggleButton'), /if not self\.kept then\s+self\.button:Destroy\(\)/);
  assert.match(studio('StudioToolbar'), /PluginHost\.keep\("toolbar:" \.\. self\.props\.name/);
  assert.match(studio('StudioPluginGui'), /PluginHost\.keep\("widget:" \.\. self\.props\.id/);
  assert.match(child(plugin, 'soundPlayer').props.Source, /PluginHost\.keep\("widget:Rojo_soundPlayer"/);
  const swapApp = child(plugin, 'App').props.Source;
  assert.match(swapApp, /if swap then\s+self:swapPlugin\(swap\)/);
  assert.match(swapApp, /if RunService:IsRunning\(\) or os\.clock\(\) < \(self\.swapRetryAt or 0\) then/, 'never in Play');
  assert.match(swapApp, /self\.state\.confirmMove ~= nil or status == AppStatus\.Confirming or status == AppStatus\.Connecting/);
  assert.match(swapApp, /self:syncProject\(handoff\.project or \{ id = handoff\.projectId \}, false, true\)/, 'the sync reconnects at once, already accepted');
  assert.match(child(plugin, 'App', 'AutomationApi').props.Source, /if name ~= "AutomationVersion" and name ~= "PluginVersion" then\s+folder:SetAttribute\(name, value\)/, "the window's stamp carries over");
  assert.match(child(plugin, 'Gateway').props.Source, /swap = PluginHost\.loader\(\),\s+swapFailed = PluginHost\.failed\(\),/);
  for (const name of ['Roact', 'Flipper', 'Promise', 't', 'Highlighter', 'msgpack', 'Log', 'Http', 'Fmt', 'RbxDom']) child(rojo, 'Packages', name);
  assert.equal(child(rojo, 'Version').cls, 'StringValue');
  for (const name of ['ServeSession', 'ApiContext', 'Config', 'Settings', 'Gateway', 'GatewayAuth', CONFIG_MODULE, 'placeProjects']) {
    assert.equal(child(plugin, name).cls, 'ModuleScript', name);
  }
  for (const name of ['ProjectsPage', 'RojoCard', 'ChangeWindows', 'style']) child(plugin, 'App', 'Gateway', name);
  // ProjectCard, ProjectRow and Button went with the stock-Rojo panel, ProjectButton with buttons inside the cards (Alex 2026-12-07).
  for (const gone of ['ActiveCard', 'SyncPill', 'StatusLine', 'ProjectCard', 'ProjectRow', 'Button', 'ProjectButton']) {
    assert.equal(child(plugin, 'App', 'Gateway').children.some((c) => c.props.Name === gone), false, `${gone} is gone (Alex, 2026-12-06)`);
  }
  assert.equal(child(plugin, 'App', 'StatusPages').children.some((c) => c.props.Name === 'NotConnected'), false, "the gateway's list replaces it");

  // The panel looks like Rojo's own connected page (Alex, 2026-12-06): the "RAG + Rojo" header with
  // the last sync on the right, one card naming the project and the machine, the buttons under it.
  const panel = (name) => child(plugin, 'App', 'Gateway', name).props.Source;
  const header = child(plugin, 'App', 'Components', 'Header').props.Source;
  assert.match(header, /Text = "RAG \+ Rojo"/, "RAG + Rojo in place of Rojo's wordmark");
  // RAG's hub mark is drawn with Frames: an uploaded image is refused in a group's place (QA 2026-12-06).
  assert.match(header, /Logo = e\(RagMark, \{/, "RAG's hub mark, drawn");
  assert.doesNotMatch(header, /Assets\.Images\.(Logo|GatewayButton)\b/, 'no image asset in the header');
  assert.match(header, /VersionIndicator = if props\.compact\s+then nil/, 'a narrow panel leaves out the version');
  const mark = child(plugin, 'App', 'Components', 'RagMark').props.Source;
  assert.doesNotMatch(mark, /Image|rbxasset/, 'the mark loads nothing');
  assert.match(mark, /Color3\.fromHex\("34D399"\)/, 'the green gateway square');
  // The toolbar shows RAG's open-use logo (Alex 2026-12-06); an image that does not load falls back to Rojo's public R.
  const icons = child(plugin, 'Icons').props.Source;
  assert.match(icons, /then Assets\.Images\.GatewayButton else Assets\.Images\.PluginButton/);
  assert.match(icons, /then Assets\.Images\.GatewayButtonWarning else Assets\.Images\.PluginButtonWarning/);
  assert.match(icons, /normalLoads = true,\s+warningLoads = true,/, "RAG's icons from the start, no owner check");
  assert.doesNotMatch(icons, /GetProductInfo|PlaceId|CreatorId/, 'no owner or place check');
  // Each image is loaded once off screen, from an ImageLabel (a bare id string fails uncached).
  assert.match(icons, /Instance\.new\("ImageLabel"\)/);
  assert.match(icons, /status == Enum\.AssetFetchStatus\.Success/);
  assert.match(icons, /loads\(Assets\.Images\.GatewayButton\)/);
  assert.match(icons, /loads\(Assets\.Images\.GatewayButtonWarning\)/);
  const app = child(plugin, 'App').props.Source;
  assert.doesNotMatch(app, /Assets\.Images\.GatewayButton/, 'the App never names the uploaded icon directly');
  assert.match(app, /Icons\.check\(function\(\)/);
  assert.match(app, /if Icons\.isWarning\(state\.toolbarIcon\) then Icons\.warning\(\) else Icons\.normal\(\)/,
    'a fallback keeps a warning icon a warning icon');
  // The panel is stock Rojo 7.7.1's connected page adapted for projects (Alex 2026-12-07: "i like the default rojo
  // layout and look"): Rojo's header with the last sync and its tick, Rojo connected cards with their buttons inside
  // (Alex: "maybe a connect button inside?"), and only Settings under them ("the only button on the bottom should be
  // the settings button"). One view in every state: no second Details page.
  const page = panel('ProjectsPage');
  const card = panel('RojoCard');
  assert.match(page, /local narrow = self\.state\.width > 0 and self\.state\.width < NARROW/);
  assert.match(page, /Header = e\(Header, \{ transparency = props\.transparency, compact = narrow \}\)/, "Rojo's header, the version left out on a narrow dock");
  assert.match(page, /local NARROW = 360/);
  assert.match(page, /\(if narrow then timeUtil\.elapsedToShortText else timeUtil\.elapsedToText\)\(/,
    '"20 seconds ago", as Rojo says it; "20s ago" on the 281 px dock so it never runs into "RAG + Rojo"');
  const time = child(plugin, 'timeUtil').props.Source;
  assert.match(time, /function timeUtil\.elapsedToShortText\(elapsed: number\): string/);
  assert.match(time, /return string\.format\("%ds ago", elapsed\)/);
  assert.match(page, /Assets\.Images\.Icons\.SyncSuccess/);
  assert.match(page, /\[Roact\.Event\.Activated\] = props\.onDetails/, "the tick opens Rojo's View changes window");
  assert.match(page, /put\(key, e\(RojoCard, cardProps\)\)/);
  // Each card's buttons, inside it.
  for (const [key, label, kind] of [['Disconnect', 'Disconnect', 'Danger'], ['Cancel', 'Cancel', 'Bordered'], ['Dismiss', 'Dismiss', 'Bordered'], ['TryAgain', 'Try again', 'Solid'], ['Move', 'Move here', 'Solid'], ['Connect', 'Connect', 'Solid'], ['AskMove', 'Move here', 'Bordered'], ['Retry', 'Try again', 'Solid']]) {
    assert.match(page, new RegExp(`key = "${key}",\\s+text = "${label}",\\s+style = "${kind}"`), `the ${label} button (${kind}) inside its card`);
  }
  // The bottom row: Settings alone, in every state.
  const bottom = page.slice(page.indexOf('-- The bottom row'), page.indexOf('children.Layout'));
  assert.match(bottom, /Settings = e\(TextButton, \{\s+text = "Settings",/);
  assert.equal((bottom.match(/e\(TextButton/g) ?? []).length, 1, 'only Settings under the cards');
  assert.equal((page.match(/e\(TextButton/g) ?? []).length, 1, 'every other button is inside a card');
  assert.doesNotMatch(page, /button\("Details"|"Other projects"|"Projects"/, 'no Details button and no second list');
  assert.doesNotMatch(page + card, /enabled = true/, "Rojo's TextButton draws enabled = true greyed: never passed");
  for (const text of ['"Connecting…"', '"Not syncing"', `"Can't reach the gateway"`, '"No project for this place"', '"Syncs here are picked on the RAG dashboard"']) assert.ok(page.includes(text), text);
  // Connected: only the connected project's card (Alex: "you should only see the connected thing until you disconnect").
  assert.match(page, /local list = \{\}\s+if mode == nil then/, 'the list only while nothing syncs, connects or failed');
  assert.match(page, /elseif mode == "syncing" then\s+-- Syncing: only this project's card, Disconnect inside it\./);
  // No paragraph while it syncs fine: a note shows as one short line, and not at all while the sync is healthy.
  assert.match(page, /elseif props\.note and props\.note\.text and not syncingFine and not refused then\s+noteText = short\(props\.note\.text\)/);
  assert.match(page, /TextTruncate = Enum\.TextTruncate\.AtEnd/, 'one line, never wrapped into a paragraph');
  assert.match(page, /elseif props\.pickOnly and mode ~= "syncing" then/, "a machine that syncs only picks says so up front (Kim's PC)");
  assert.match(page, /elseif props\.pickOnly then\s+dim = true/, "Kim's PC: no Connect buttons");
  assert.match(app, /gatewayPickOnly = answer\.pickOnly == true/);
  // The card: Rojo's ConnectionDetails (70 high, name bold Large, the address in Code) with its buttons inside.
  assert.match(card, /local CARD_HEIGHT = 70/);
  assert.match(card, /FontFace = theme\.Font\.Bold,\s+TextSize = theme\.TextSize\.Large/);
  assert.match(card, /FontFace = if props\.lineIsCode then theme\.Font\.Code else theme\.Font\.Main/);
  assert.match(card, /e\(BorderedContainer, \{/);
  assert.match(card, /row\[button\.key\] = e\(TextButton, \{/, "Rojo's TextButtons inside the card");
  assert.match(card, /local below = #buttons > 0 and \(props\.wrap or \(width > 0 and inner - buttonsWidth - GAP < MIN_TEXT\)\)/, 'a narrow dock puts them under the text, never cut off');
  assert.doesNotMatch(card, /ImageButton|Activated/, 'the card itself is not a button: only its buttons are');
  assert.match(page, /line = if active then addressOf\(active, props\.address\) else props\.address,\s+lineIsCode = true,/, 'the synced one shows its address');
  assert.match(page, /local line, tip, buttons, dim = style\.machine\(project\.hostLabel or project\.machine\), nil, nil, false/, 'the rest say their machine in plain words, no address');
  assert.doesNotMatch(card, /Agent syncing|Served from|"Agent"|props\.agent/, 'who started the sync is not shown (Alex: "I do not care if it\'s spawned by an agent")');
  // An automation caller's Disconnect frees the gateway's lease first (else ROJO_SYNC_REATTACH reconnects it);
  // the gateway's own rojo_connect says it frees it itself.
  const automationSource = child(plugin, 'App', 'AutomationApi').props.Source;
  assert.match(automationSource, /if app\.serveSession ~= nil and not fromGateway then\s+pcall\(Gateway\.disconnect\)/);
  assert.match(automationSource, /`Couldn't reach Rojo\{name\}\{address\}: its server in the gateway isn't answering/, "no 'rojo serve' advice for a failed Connect");
  assert.match(automationSource, /error\(sessionError\(app\.state\.errorMessage, label, project\), 0\)/, "Connect rewords Rojo's own words");
  // GetStatus and StatusChanged carry the reworded error too.
  const appSource = child(plugin, 'App').props.Source;
  assert.match(appSource, /errorMessage = if status == AppStatus\.Error then AutomationApi\.sessionError\(self\.state\.errorMessage\) else nil/);
  // A project another window has: Connect asks first (Cancel / Move here inside its card), naming the window it stops in.
  assert.match(page, /line = `Move here\? It stops in \{windowName\(project\.holder\)\}`/);
  assert.match(page, /line = `In \{windowName\(project\.holder\)\}`/);
  // Rojo's servePlaceIds refusal: one plain line and no Try again (it can never work); Connect refuses it up front.
  assert.match(page, /if placeRefused\(text\) then\s+return "Only syncs into its own place"/);
  assert.match(page, /if active and not cantAct and not placeRefused\(props\.errorMessage\) then/);
  assert.match(automationSource, /if game\.PlaceId == 0 and type\(project\.placeIds\) == "table" and #project\.placeIds > 0 then\s+error\(`\{project\.name or label\} only syncs into its own place`, 0\)/);
  // Never a dead end: Connect syncs a free project (a stale lease is taken over), asks to move a held one; one that
  // can't sync here says why on its card.
  assert.match(page, /elseif project\.action == "sync" or project\.action == "here" then[\s\S]*props\.onSync\(project\)[\s\S]*elseif project\.action == "move" then[\s\S]*props\.onAskMove\(project\)[\s\S]*line, tip, dim = short\(project\.why\), project\.why, true/);
  assert.match(appSource, /self:syncProject\(project, project\.takeover == true\)/, 'Sync sends the takeover');
  // The banner: a Rojo card, its first sentence the name, and its one button inside (Alex: "I didn't even know ... I needed to install the plugin").
  assert.match(page, /card\("Banner", \{\s+title = title,\s+line = line,\s+wrap = true,/);
  assert.match(page, /\{ key = "Fix", text = banner\.button, style = "Solid", onClick = banner\.onClick, tip = banner\.tip \}/);
  for (const text of ['"Plugin out of date. Restart Studio to update"', `"RAG can't use this plugin. Install it from the dashboard's Projects page, then restart Studio"`, 'button = "Restart"']) assert.ok(appSource.includes(text), text);
  assert.match(appSource, /banner = self:gatewayBanner\(\),\s+refused = self\.state\.gatewayRefused ~= nil,/);
  assert.match(appSource, /if status == REFUSED then\s+self:gatewayRefused\(/);
  assert.match(child(plugin, 'Gateway').props.Source, /banner = true,/, 'the gateway knows this panel has the banner');
  assert.match(child(plugin, 'Gateway').props.Source, /function Gateway\.restart\(\)\s+return Gateway\.post\("restart"\)/);
  assert.match(page, /local offline = props\.online == false and not refused/, "a refused plugin is never 'Can't reach the gateway'");
  // Just after Disconnect the gateway's list may still say "here": Rojo's NotConnected wins, no "Connecting…" flash.
  assert.match(page, /local stopped = status == "NotConnected"[\s\S]*elseif not stopped then/);
  // One view: Rojo's stock Connected page is no longer a page of the panel; its change list opens in its own window.
  assert.doesNotMatch(appSource, /syncDetails|component = StatusPages\.Connected/);
  assert.match(appSource, /Changes = e\(ChangeWindows, \{/);
  assert.match(child(plugin, 'App', 'StatusPages', 'Connected').props.Source, /ConnectedPage\.ChangesViewer = ChangesViewer/);
  // Our green is the theme: filled buttons (Sync, Try again, Accept), checkboxes.
  const theme = child(plugin, 'App', 'Theme').props.Source;
  assert.match(theme, /local BRAND_COLOR = Color3\.fromHex\("34D399"\)/, "the dashboard's --accent");
  assert.match(theme, /Danger = \{/, 'Disconnect is the tinted danger button');
  for (const source of [page, card]) {
    assert.doesNotMatch(source, /Spinner|Refresh/, 'no spinners or refresh button: nothing moves, the panel polls');
  }
  assert.equal(child(plugin, CONFIG_MODULE).props.Source.match(/NAME = "([^"]+)"/)?.[1], 'Gateway', 'the dock tab and toolbar say "Gateway"');
  const names = [];
  const walk = (n) => { names.push(n.props.Name); n.children.forEach(walk); };
  walk(rojo);
  assert.deepEqual(names.filter((n) => /TestEZ|\.spec$|^runTests$/.test(n)), [], 'no test code ships');

  // What the code relies on: the gateway's routes, the secret on every request, the automation folder.
  const gateway = child(plugin, 'Gateway').props.Source;
  for (const route of ['projects', 'report', 'connect', 'disconnect']) assert.match(gateway, new RegExp(`Gateway\\.post\\("${route}"`));
  assert.match(gateway, /Headers = GatewayAuth\.headers\(/);
  assert.match(child(rojo, 'Packages', 'Http').props.Source, /requestParams\.Headers = GatewayAuth\.headers\(requestParams\.Headers\)/, 'every HTTP request, the Rojo server\'s too');
  assert.match(child(plugin, 'ApiContext').props.Source, /local headers = GatewayAuth\.headers\(\)[\s\S]*CreateWebStreamClient[\s\S]*Headers = if next\(headers\) then headers else nil/, 'and the WebSocket, in its header');
  assert.doesNotMatch(child(plugin, 'ApiContext').props.Source, /GatewayAuth\.url/, 'never in a URL: Studio logs a failed URL');
  assert.match(child(plugin, 'GatewayAuth').props.Source, /headers\[GatewayConfig\.SECRET_HEADER\] = GatewayConfig\.SECRET/);
  const automation = child(plugin, 'App', 'AutomationApi').props.Source;
  assert.match(automation, /local FOLDER_NAME = GatewayConfig\.FOLDER/);
  assert.match(automation, /options\.host[\s\S]*project\.host = options\.host/, 'Connect takes the address the gateway picked');
  for (const fn of ['ListProjects', 'Connect', 'Disconnect', 'GetStatus']) assert.match(automation, new RegExp(`bindFunction\\("${fn}"`));

  // The placeholder config has exactly the keys each install writes.
  const placeholder = child(plugin, CONFIG_MODULE).props.Source;
  assert.deepEqual(keysOf(placeholder), keysOf(configSource({ port: 1, machine: 'x', secret: 'ab' })));
  assert.match(placeholder, /SECRET = "",/, 'the build carries no secret');
});

test('pluginModel writes one machine\'s GatewayConfig into the build and changes nothing else', () => {
  const secret = 'ab'.repeat(32);
  const xml = pluginModel({ port: 5871, machine: 'win', secret });
  const config = configOf(xml);
  assert.equal(config, configSource({ port: 5871, machine: 'win', secret, build: buildId(readBuild()) }));
  assert.match(config, /	BUILD = "[0-9a-f]{16}",/, 'the build it was made from (pluginUpdates.js)');
  assert.match(config, /\tPORT = 5871,\n\tMACHINE = "win",\n\tSECRET = "(ab){32}",\n\tSECRET_HEADER = "x-rag-plugin-secret",/);
  assert.match(config, new RegExp(`VERSION = ${ROJO_GATEWAY_PLUGIN_VERSION},`));
  assert.match(config, new RegExp(`FOLDER = "${ROJO_GATEWAY_PLUGIN_FOLDER}",`));
  assert.match(config, new RegExp(`NAME = "${ROJO_GATEWAY_PLUGIN_NAME}",`));
  assert.match(config, new RegExp(`AUTOMATION_VERSION = ${ROJO_GATEWAY_PLUGIN_AUTOMATION_VERSION},`));
  const built = readBuild();
  const a = configSpan(built);
  const b = configSpan(xml);
  assert.equal(xml.slice(0, b.start), built.slice(0, a.start));
  assert.equal(xml.slice(b.end), built.slice(a.end));
  // Markup in a value can't break the file; a bad port or secret is refused.
  assert.match(configOf(pluginModel({ port: 1, machine: 'a]]>b<c>&"', secret }, built)), /MACHINE = "a\]\]>b<c>&\\"",/);
  assert.throws(() => configSource({ port: 'x', machine: 'win', secret }), /not a port/);
  assert.throws(() => configSource({ port: 1, machine: 'win', secret: 'not hex' }), /hex/);
  assert.throws(() => pluginModel({ port: 1, machine: 'w', secret }, built.replace(/GatewayConfig/g, 'Other')), /exactly one GatewayConfig/);
  // An install never writes an empty secret; only the code a running plugin swaps in has none (swapModel).
  assert.throws(() => configSource({ port: 1, machine: 'win', secret: '' }), /hex/);
  assert.throws(() => configSource({ port: 1, machine: 'win', secret }, { swap: true }), /no secret/);
});

test('swapModel (ROJO_GATEWAY_PLUGIN_SWAP): the same build for one machine with no secret, and nothing else changed', () => {
  const built = readBuild();
  const xml = swapModel({ port: 5871, machine: 'agent' }, built);
  assert.match(configOf(xml), /\tPORT = 5871,\n\tMACHINE = "agent",\n\tSECRET = "",\n/);
  assert.match(configOf(xml), new RegExp(`BUILD = "${buildId(built)}",`));
  const a = configSpan(built);
  const b = configSpan(xml);
  assert.equal(xml.slice(0, b.start), built.slice(0, a.start));
  assert.equal(xml.slice(b.end), built.slice(a.end));
});

// ------------------------------------------------------------ the install

test('the install writes one file for this PC with its own secret (kept only hashed) and touches no other plugin, old-named ones too (the user, 2026-12-08)', async () => {
  const w = await createRojoWorld({ managerPort: 0 });
  await w.feature.start();
  try {
    const dir = path.join(w.dataDir, 'plugins');
    fs.mkdirSync(dir, { recursive: true });
    for (const old of ['RojoMultiplex.rbxm', 'AgentGatewayRojo.rbxmx']) fs.writeFileSync(path.join(dir, old), 'OLD');
    fs.writeFileSync(path.join(dir, 'Rojo.rbxm'), 'the user\'s own stock Rojo');
    fs.writeFileSync(path.join(dir, 'Other.rbxmx'), 'the user\'s own plugin');

    const out = await w.feature.api.installPlugin();
    assert.deepEqual(out, { installed: path.join(dir, ROJO_GATEWAY_PLUGIN_FILE_NAME), machine: 'win' });
    assert.deepEqual(fs.readdirSync(dir).sort(), ['AgentGatewayRojo.rbxmx', 'Other.rbxmx', 'Rojo.rbxm', 'RojoMultiplex.rbxm', ROJO_GATEWAY_PLUGIN_FILE_NAME].sort(), 'one file, and every other plugin untouched');
    const config = configOf(fs.readFileSync(out.installed, 'utf8'));
    assert.match(config, new RegExp(`PORT = ${w.feature.manager.port()},\\n\\tMACHINE = "win",`), "this PC's copy asks this gateway's plugin API port");
    const secret = /SECRET = "([0-9a-f]{64})"/.exec(config)[1];
    assert.equal(await w.feature.pluginSecrets.machineOf(secret), 'win');

    // Only the hash is kept, under the machine; the secret is in no log.
    const store = w.feature.pluginSecrets;
    const names = await w.secrets.names(ROJO_PLUGIN_SECRET_PREFIX);
    assert.deepEqual(names, [`${ROJO_PLUGIN_SECRET_PREFIX}win.${crypto.createHash('sha256').update(secret).digest('hex')}`]);
    assert.equal(await w.secrets.get(names[0]), 'win');
    assert.doesNotMatch(JSON.stringify(w.activity.list()), new RegExp(secret));

    // Reinstalling: beyond ROJO_PLUGIN_SECRETS_PER_MACHINE the oldest goes, but never while an open Studio may still
    // use it (no clock: a Studio that swaps builds in keeps the secret it started with for as long as it is open).
    w.studios.add('win:long', { name: 'Hollow Game', placeId: 555 });
    assert.equal(await store.machineOf(secret, 'win:long'), 'win', 'the long-open window proves the first secret');
    const secretOf = (/** @type {*} */ out) => /SECRET = "([0-9a-f]{64})"/.exec(configOf(fs.readFileSync(out.installed, 'utf8')))[1];
    w.clock.advance(1000);
    const second = secretOf(await w.feature.api.installPlugin());
    w.clock.advance(1000);
    const third = secretOf(await w.feature.api.installPlugin());
    assert.equal((await w.secrets.names(ROJO_PLUGIN_SECRET_PREFIX)).length, 3, 'one beyond the count, kept for the open window');
    assert.equal(await store.machineOf(secret, 'win:long'), 'win', 'still in use: kept');
    assert.equal(await store.machineOf(second), 'win');
    // A new window has not said which secret it uses yet: nothing beyond the count goes while that is unknown.
    w.studios.add('win:fresh', { name: 'Prairie Fort', placeId: 777 });
    w.studios.windows.delete('win:long');
    w.clock.advance(1000);
    const fourth = secretOf(await w.feature.api.installPlugin());
    assert.equal((await w.secrets.names(ROJO_PLUGIN_SECRET_PREFIX)).length, 4, 'a window not heard from yet may use any of them');
    // It proves the newest one: the others beyond the count go at once, with no wait.
    assert.equal(await store.machineOf(fourth, 'win:fresh'), 'win');
    await waitFor(async () => (await w.secrets.names(ROJO_PLUGIN_SECRET_PREFIX)).length === 2, 5000, 'the unused secrets to go');
    assert.equal(await store.machineOf(secret), null, 'its window closed: gone');
    assert.equal(await store.machineOf(second), null, 'beyond the count and nothing uses it: gone');
    assert.equal(await store.machineOf(third), 'win', 'the copy before stays (ROJO_PLUGIN_SECRETS_PER_MACHINE)');
    assert.equal(await store.machineOf(fourth), 'win');
    assert.equal(await store.machineOf('ab'.repeat(32)), null);
    assert.equal(await store.machineOf(undefined), null);

    // Not built: says how to build it.
    const none = await createRojoWorld({ dataDir: w.dataDir, deps: { pluginFile: null } });
    assert.match((await none.feature.api.installPlugin()).error, /not built \(npm run build:plugin\)/);
  } finally {
    await w.feature.stop();
  }
});

test('watching only (observe mode): the plugin install is refused with 409 and writes nothing', async (t) => {
  const g = await startGateway([mockMachine('win'), mockMachine('agent')], { mode: 'observe' });
  t.after(() => g.close());
  for (const body of [{}, { machine: 'agent' }]) {
    const r = await g.api('POST', '/rojo/plugin/install', body);
    assert.equal(r.status, 409, r.text);
    assert.match(r.body.error, /GATEWAY_MODE/);
  }
});

// ------------------------------------------------------------ the plugin API

/** @param {number} port @param {string} route @param {object} body @param {string|null} secret */
function post(port, route, body, secret) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const headers = { 'content-type': 'application/json', ...(secret ? { [ROJO_PLUGIN_SECRET_HEADER]: secret } : {}) };
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: `/api/plugin/${route}`, headers }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(text) }));
    });
    req.on('error', reject);
    req.end(data);
  });
}

/**
 * The device link of a world whose machines' apps host Rojo projects: each call to a rojo.* method is answered here by
 * a real app Rojo host (devices/rojoHost.js, with fake processes and a temp home), the rest (rojo.forwards, the
 * tunnels) by the world's FakeAppTunnels; every app offers every method.
 * @param {FakeAppTunnels} tunnels @param {import('../src/devices/rojoHost.js').RojoHost} host
 */
const appsHostingRojo = (tunnels, host) => ({
  canTunnel: tunnels.canTunnel, tunnel: tunnels.tunnel, describe: tunnels.describe,
  offers: () => ({ ok: true, connected: true, problem: '' }),
  call: async (/** @type {string} */ machine, /** @type {string} */ method, /** @type {*} */ params) => (Object.hasOwn(host.methods, method) ? /** @type {*} */ (host.methods)[method](params) : tunnels.call(machine, method, params)),
});

/**
 * Hollow Game (place 555) on the hub, with the user's own Studios win:harbor and
 * win:harbor2, a test copy win:copy and win:other (place 777); Protect Your
 * Family hosted on the Mac ('agent', paired by code, place 999) by its app with
 * a Studio there; the plugin API on a free port. Every request carries its
 * machine's secret. The Mac's app runs here, so its OS is this PC's and its
 * project file is in a temp folder.
 */
async function world(t, o = {}) {
  const appHome = tmpDir();
  const protectFile = path.join(appHome, 'Games', 'Protect', 'default.project.json');
  fs.mkdirSync(path.dirname(protectFile), { recursive: true });
  fs.writeFileSync(protectFile, JSON.stringify({ name: 'Prairie Fort', servePlaceIds: [999], tree: { $className: 'DataModel' } }));
  const appProcs = new FakeRojoProcesses({ firstPid: 8100 }); // not-a-rule: fake pids
  const host = createRojoHost({ dataDir: tmpDir(), processes: appProcs.adapter(), rojoCommand: 'rojo-fake', home: appHome, reveal: async () => {} });
  const tunnels = new FakeAppTunnels();
  const w = await createRojoWorld({
    machines: [{ id: 'win' }, { id: 'agent', remote: true, os: process.platform === 'win32' ? 'windows' : 'mac' }],
    managerPort: 0, tunnels,
    values: { global: { 'rojo.links.allowed': ['thisPC', 'appTunnel'] }, machines: { agent: { 'rojo.mayHost': 'yes', 'rojo.maySync': 'yes' } } },
    ...o,
    deps: { devices: appsHostingRojo(tunnels, host), ...o.deps },
  });
  w.studios.add('win:harbor', { name: 'Hollow Game', placeId: 555 })
    .add('win:harbor2', { name: 'Hollow Game (2)', placeId: 556 })
    .add('win:copy', { name: 'Hollow Game copy', placeId: 555, testCopy: true })
    .add('win:other', { name: 'Other', placeId: 777 })
    .add('agent:mac', { name: 'Prairie Fort', placeId: 999 });
  const harbor = w.feature.api.add({ projectPath: w.project('harbor', { name: 'Hollow Game', servePlaceIds: [555] }) }).project;
  const protect = (await w.feature.api.add({ projectPath: protectFile, machine: 'agent' })).project;
  await w.feature.start();
  t.after(() => w.feature.stop());
  const port = w.feature.manager.port();
  const secrets = { win: await w.feature.pluginSecrets.issue('win'), agent: await w.feature.pluginSecrets.issue('agent') };
  /** What a plugin in a window sends. @param {string} session @param {object} extra */
  const plugin = (session, extra = {}) => ({ session, machine: 'win', placeId: 555, place: 'Hollow Game', pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION, ...extra });
  return {
    ...w, harbor, protect, port, plugin, secrets,
    /** @param {string} route @param {object} body @param {string|null} [as] the machine whose secret it carries */
    post: (route, body, as = 'win') => post(port, route, body, as ? secrets[as] : null),
  };
}

const byId = (list, id) => list.find((p) => p.id === id);

test('the panel\'s list (in an unpublished place: every project on every machine), its host and who holds it, and what this window may do', async (t) => {
  const w = await world(t);
  // PlaceId 0 matches no project's servePlaceIds, so the panel keeps every project (ROJO_GATEWAY_PLUGIN_ONLY_PLACE_PROJECTS).
  const r = await w.post('projects', w.plugin('s-harbor', { studioId: 'win:harbor', placeId: 0 }));
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.window, { studioId: 'win:harbor', machine: 'win', machineLabel: 'win label', name: 'Hollow Game' });
  assert.equal(r.body.holds, null);
  const harbor = byId(r.body.projects, w.harbor.id);
  // A local file (PlaceId 0) never syncs a project with servePlaceIds: Rojo refuses it, so the gateway says so up front (QA 2026-12-06).
  assert.deepEqual({ machine: harbor.machine, hostLabel: harbor.hostLabel, host: harbor.host, port: harbor.port, placeMatches: harbor.placeMatches, action: harbor.action, why: harbor.why, holder: harbor.holder }, { machine: 'win', hostLabel: 'win label', host: 'localhost', port: w.harbor.port, placeMatches: false, action: 'none', why: 'Hollow Game only syncs into its own place', holder: null });
  const refused = await w.post('connect', w.plugin('s-harbor', { studioId: 'win:harbor', placeId: 0, project: w.harbor.id }));
  assert.equal(refused.body.ok, false);
  assert.equal(refused.body.error, 'Hollow Game only syncs into its own place');
  assert.equal(w.feature.leases.holderOf(w.harbor.id), null, 'no lease taken');
  const protect = byId(r.body.projects, w.protect.id);
  // The plugin says its window is a local file, so the Mac's Prairie Fort (999) never syncs there either.
  assert.deepEqual({ machine: protect.machine, hostLabel: protect.hostLabel, placeMatches: protect.placeMatches, action: protect.action }, { machine: 'agent', hostLabel: 'agent label', placeMatches: false, action: 'none' });
  assert.equal(protect.why, 'Prairie Fort only syncs into its own place');
  // In its published place (555) the same-game rule names the game (ROJO_CONNECT_SAME_GAME_ONLY).
  const published = await w.post('projects', w.plugin('s-harbor', { studioId: 'win:harbor', placeId: 555 }));
  assert.equal(byId(published.body.projects, w.harbor.id).action, 'sync');

  // An agent syncs the Mac's project in the Mac's Studio: the hub's panel names that window.
  const synced = await w.call('rojo_connect', { target_studio_id: 'agent:mac', project: 'Prairie Fort' });
  assert.equal(synced.isError, false, synced.text);
  const after = await w.post('projects', w.plugin('s-harbor', { studioId: 'win:harbor', placeId: 0 }));
  assert.deepEqual(byId(after.body.projects, w.protect.id).holder, { studioId: 'agent:mac', machine: 'agent', machineLabel: 'agent label', name: 'Prairie Fort', userStudio: true, by: 'agent' });
  assert.equal(byId(after.body.projects, w.protect.id).action, 'none', 'another game: never moved here');
  // The Mac's own panel sees it as its own, synced by an agent.
  const mac = await w.post('report', { session: 's-mac', studioId: 'agent:mac', placeId: 999, place: 'Prairie Fort', pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION, connected: w.protect.id }, 'agent');
  assert.equal(mac.body.studioId, 'agent:mac');
  assert.deepEqual(mac.body.holds, { id: w.protect.id, name: 'Prairie Fort', by: 'agent' });
  assert.equal(byId(mac.body.projects, w.protect.id).action, 'here');
  assert.equal(byId(mac.body.projects, w.harbor.id), undefined, 'a published place lists only the projects naming it');
});

test("ROJO_GATEWAY_PLUGIN_ONLY_PLACE_PROJECTS: in a published place the panel lists only the projects naming it, and the one the window syncs (Alex: other projects shouldn't be listed)", async (t) => {
  const w = await world(t);
  const ids = (r) => r.body.projects.map((p) => p.id).sort();
  // Hollow Game's window (place 555): Hollow Game only, never the Mac's Prairie Fort (999).
  assert.deepEqual(ids(await w.post('projects', w.plugin('s-harbor', { studioId: 'win:harbor' }))), [w.harbor.id]);
  // A place no project names: nothing to offer.
  assert.deepEqual(ids(await w.post('projects', w.plugin('s-o', { studioId: 'win:other', placeId: 777, place: 'Other' }))), []);
  // A project that does not name the place never syncs there (ROJO_CONNECT_SAME_GAME_ONLY), so nothing is listed after either.
  assert.equal((await w.call('rojo_connect', { target_studio_id: 'win:other', project: 'Hollow Game' })).isError, true);
  const held = await w.post('projects', w.plugin('s-o', { studioId: 'win:other', placeId: 777, place: 'Other' }));
  assert.deepEqual(held.body.projects.map((p) => [p.id, p.action]), []);
  // An unpublished place keeps the full list.
  assert.deepEqual(ids(await w.post('projects', w.plugin('s-copy', { studioId: 'win:copy', placeId: 0 }))), [w.harbor.id, w.protect.id].sort());
});

test("a project whose folder is gone is not offered in the panel, and the projects list says missing (QA 2026-12-06: ui-lab-sync kept Sync)", async (t) => {
  const w = await world(t);
  const lab = w.feature.api.add({ projectPath: w.project('lab', { name: 'ui-lab-sync' }) }).project;
  const ids = (r) => r.body.projects.map((p) => p.id).sort();
  assert.deepEqual(ids(await w.post('projects', w.plugin('s-copy', { studioId: 'win:copy', placeId: 0 }))), [w.harbor.id, lab.id, w.protect.id].sort());
  fs.rmSync(path.dirname(lab.projectPath), { recursive: true, force: true });
  assert.deepEqual(ids(await w.post('projects', w.plugin('s-copy', { studioId: 'win:copy', placeId: 0 }))), [w.harbor.id, w.protect.id].sort(), 'left out of the panel');
  const listed = w.feature.api.list();
  assert.equal(listed.find((p) => p.id === lab.id)?.missing, true);
  assert.equal(listed.find((p) => p.id === w.harbor.id)?.missing, undefined, 'a project whose file is there');
  assert.equal(listed.find((p) => p.id === w.protect.id)?.missing, undefined, "another machine's project is judged by its host");
});

test('every plugin request needs a machine secret and is pinned to that machine', async (t) => {
  const w = await world(t);
  const none = await w.post('projects', w.plugin('s-harbor', { studioId: 'win:harbor' }), null);
  assert.equal(none.status, 401);
  assert.ok(w.decisions().some((d) => d.constant === 'rojo.ROJO_PLUGIN_API_REQUIRES_SECRET' && d.action === 'refuse'));
  // The Mac's secret naming a hub window (N1): the body's machine and stamp don't count.
  // With a placeId not open on the Mac (555), it refuses rather than binding to the Mac's different place (999) or the hub.
  const wrongPlace = await w.post('projects', w.plugin('s-spoof-wrong', { studioId: 'win:harbor', machine: 'win' }), 'agent');
  assert.equal(wrongPlace.body.studioId, null, 'never binds place 555 to the Mac window holding place 999 or the hub');
  const wrongConnect = await w.post('connect', w.plugin('s-spoof-wrong', { studioId: 'win:harbor', machine: 'win', project: w.harbor.id }), 'agent');
  assert.equal(wrongConnect.status, 403);
  assert.equal(w.feature.leases.holderOf(w.harbor.id), null, 'never leases the hub window or a mismatched place');
  // With the Mac's own place (999) and a spoofed hub stamp/machine, it still pins to the Mac's window.
  const listed = await w.post('projects', w.plugin('s-spoof', { studioId: 'win:harbor', machine: 'win', placeId: 999, place: 'Prairie Fort' }), 'agent');
  assert.equal(listed.body.studioId, 'agent:mac', 'the Mac window with place 999');
  // Pinned to the Mac's window, which is another game than Hollow Game: refused (ROJO_CONNECT_SAME_GAME_ONLY), never the hub window it named.
  const spoof = await w.post('connect', w.plugin('s-spoof', { studioId: 'win:harbor', machine: 'win', placeId: 999, place: 'Prairie Fort', project: w.harbor.id }), 'agent');
  assert.equal(spoof.status, 403);
  assert.equal(spoof.body.reason, 'rojo.ROJO_CONNECT_SAME_GAME_ONLY');
  assert.equal(w.feature.leases.holderOf(w.harbor.id), null, 'never the hub window it named');
  // Its own game (Prairie Fort, hosted on the Mac) pins to the Mac's window.
  const own = await w.post('connect', w.plugin('s-spoof', { studioId: 'win:harbor', machine: 'win', placeId: 999, place: 'Prairie Fort', project: w.protect.id }), 'agent');
  assert.equal(own.body.studioId, 'agent:mac', JSON.stringify(own.body));
  assert.equal(w.feature.leases.holderOf(w.protect.id).studioId, 'agent:mac');
});

/**
 * Any plugin API request with a machine's secret (or none).
 * @param {number} port @param {string} method @param {string} route @param {object|undefined} body @param {string|null} secret @param {Record<string, string>} [extra] more headers
 */
function send(port, method, route, body, secret, extra = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const headers = { ...(data ? { 'content-type': 'application/json' } : {}), ...(secret ? { [ROJO_PLUGIN_SECRET_HEADER]: secret } : {}), ...extra };
    const req = http.request({ host: '127.0.0.1', port, method, path: `/api${route}`, headers }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({ status: res.statusCode, headers: res.headers, body: json }); });
    });
    req.on('error', reject);
    req.end(data ?? undefined);
  });
}

/** A plugin request whose answer is text (POST /plugin/code). @param {number} port @param {string} route @param {object} body @param {string|null} secret */
function sendText(port, route, body, secret) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const headers = { 'content-type': 'application/json', ...(secret ? { [ROJO_PLUGIN_SECRET_HEADER]: secret } : {}) };
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: `/api${route}`, headers }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode, type: String(res.headers['content-type'] ?? ''), text }));
    });
    req.on('error', reject);
    req.end(data);
  });
}

test('ROJO_GATEWAY_PLUGIN_SWAP: POST /plugin/code answers the build for the machine the secret names, with no secret; another machine gets it too; no secret, no code', async (t) => {
  const w = await world(t);
  const hub = await sendText(w.port, '/plugin/code', w.plugin('s-harbor', { studioId: 'win:harbor' }), w.secrets.win);
  assert.equal(hub.status, 200);
  assert.match(hub.type, /xml/);
  const config = configOf(hub.text);
  assert.match(config, /\tMACHINE = "win",\n\tSECRET = "",/);
  assert.match(config, new RegExp(`BUILD = "${buildId(readBuild())}",`));
  assert.ok(!hub.text.includes(w.secrets.win), 'the secret never travels');
  // The Mac's plugin, through its tunnel: the panel's routes include it, written for the Mac.
  const mac = await sendText(w.port, '/plugin/code', w.plugin('s-mac', { machine: 'agent', placeId: 999 }), w.secrets.agent);
  assert.equal(mac.status, 200);
  assert.match(configOf(mac.text), /\tMACHINE = "agent",\n\tSECRET = "",/);
  // No secret: refused like every plugin route.
  assert.equal((await sendText(w.port, '/plugin/code', w.plugin('s-harbor', { studioId: 'win:harbor' }), null)).status, 401);
});

test('G2: another machine\'s plugin (through its tunnel) gets only the panel\'s routes; it starts only a project its own window holds', async (t) => {
  const w = await world(t);
  const mac = (method, route, body) => send(w.port, method, route, body, w.secrets.agent);
  const id = encodeURIComponent(w.harbor.id);
  // The panel's routes answer.
  assert.equal((await mac('GET', '/projects')).status, 200);
  assert.equal((await mac('GET', '/status')).status, 200);
  assert.equal((await mac('POST', '/plugin/projects', w.plugin('s-mac', { machine: 'agent', placeId: 999 }))).status, 200);
  // Nothing that adds, stops, removes, reads logs or installs.
  const before = w.feature.api.list().length;
  for (const [method, route, body] of [
    ['POST', '/projects', { projectPath: w.project('evil', { name: 'Evil' }), start: true }],
    ['POST', `/projects/${id}/stop`, {}], ['POST', `/projects/${id}/restart`, {}], ['DELETE', `/projects/${id}`, undefined],
    ['GET', `/projects/${id}/logs`, undefined], ['DELETE', `/projects/${id}/logs`, undefined], ['POST', '/plugin/install', {}],
    ['POST', `/projects/${id}/start`, {}],
  ]) {
    const r = await mac(method, route, body);
    assert.equal(r.status, 403, `${method} ${route}`);
    assert.match(r.body.error, /This machine may not manage Rojo projects/);
  }
  assert.equal(w.feature.api.list().length, before, 'no project added');
  assert.equal(w.procs.spawned.length, 0, 'no server started');
  const refused = w.decisions().filter((d) => d.constant === 'rojo.ROJO_PLUGIN_API_OTHER_MACHINES_PANEL_ONLY');
  assert.ok(refused.length >= 1 && refused.every((d) => d.machine === 'agent' && d.action === 'refuse'));
  await mac('POST', `/projects/${id}/stop`, {});
  assert.equal(w.decisions().filter((d) => d.constant === 'rojo.ROJO_PLUGIN_API_OTHER_MACHINES_PANEL_ONLY').length, refused.length, 'one Decision per kind, not per request');
  // Once its own window holds Hollow Game (rojo_connect's start = true), it may start it. A Mac window of Hollow Game's place.
  w.studios.add('agent:harbor', { name: 'Hollow Game', placeId: 555 });
  assert.equal((await w.call('rojo_connect', { target_studio_id: 'agent:harbor', project: 'Hollow Game' })).isError, false);
  const started = await mac('POST', `/projects/${id}/start`, {});
  assert.equal(started.status, 200, JSON.stringify(started.body));
  // The hub's own plugin keeps every route (v2's manager port).
  assert.equal((await send(w.port, 'POST', `/projects/${id}/stop`, {}, w.secrets.win)).status, 200);
});

test('ROJO_PLUGIN_API_STUDIO_ONLY: a request with an Origin header (a web page) is refused, even with a secret; the plugin\'s own request works, with no CORS headers', async (t) => {
  const w = await world(t);
  // What Gateway.lua sends through HttpService: the secret and Content-Type, no Origin.
  const studio = await send(w.port, 'POST', '/plugin/projects', w.plugin('s-harbor', { studioId: 'win:harbor' }), w.secrets.win);
  assert.equal(studio.status, 200, JSON.stringify(studio.body));
  assert.ok(Array.isArray(studio.body.projects));
  assert.equal(studio.headers['access-control-allow-origin'], undefined);
  // A browser: every origin, a loopback one too, for reads, changes and the preflight.
  for (const [method, route, body, origin] of [
    ['GET', '/projects', undefined, 'https://evil.example'],
    ['POST', '/plugin/projects', w.plugin('s-harbor'), 'http://localhost:4747'],
    ['POST', `/projects/${encodeURIComponent(w.harbor.id)}/start`, {}, 'http://127.0.0.1:1'],
    ['OPTIONS', '/projects', undefined, 'https://evil.example'],
    ['GET', '/projects', undefined, 'null'],
  ]) {
    const r = await send(w.port, method, route, body, w.secrets.win, { origin });
    assert.equal(r.status, 403, `${method} ${route} from ${origin}`);
    assert.match(String(r.body?.error), /answers Studio's plugin only/);
    assert.equal(r.headers['access-control-allow-origin'], undefined);
  }
  assert.equal(w.procs.spawned.length, 0, 'nothing started');
  const refused = w.decisions().filter((d) => d.constant === 'rojo.ROJO_PLUGIN_API_STUDIO_ONLY');
  assert.deepEqual(refused.map((d) => d.action), ['refuse', 'refuse', 'refuse'], 'one Decision per method, not per request');
  // No preflight without an Origin either: OPTIONS is no route.
  assert.notEqual((await send(w.port, 'OPTIONS', '/projects', undefined, w.secrets.win)).status, 204);
});

test('N1: a session id the hub\'s window used can\'t name it from another machine\'s plugin', async (t) => {
  const w = await world(t);
  const synced = await w.post('connect', w.plugin('s-harbor', { studioId: 'win:harbor', project: w.harbor.id }));
  assert.equal(synced.body.ok, true, JSON.stringify(synced.body));
  // The Mac's secret with the hub window's session (and no stamp): it is the Mac's own window, and the hub's lease stays.
  const off = await w.post('disconnect', { session: 's-harbor', placeId: 555, pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION }, 'agent');
  assert.deepEqual(off.body, { ok: true, released: [] });
  assert.equal(w.feature.leases.holderOf(w.harbor.id).studioId, 'win:harbor');
  const report = await w.post('report', { session: 's-harbor', pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION }, 'agent');
  assert.equal(report.body.studioId, 'agent:mac');
  assert.equal(w.feature.leases.holderOf(w.harbor.id).studioId, 'win:harbor', 'a "not connected" report from the Mac frees nothing on the hub');
});

test('G2: watching only (observe mode), the plugin port starts, stops and removes no server and installs nothing (409)', async (t) => {
  const w = await world(t, { mode: 'observe' });
  const hub = (method, route, body) => send(w.port, method, route, body, w.secrets.win);
  const id = encodeURIComponent(w.harbor.id);
  for (const [method, route, body] of [
    ['POST', `/projects/${id}/start`, {}], ['POST', `/projects/${id}/restart`, {}], ['POST', `/projects/${id}/stop`, {}],
    ['POST', '/projects', { projectPath: w.project('sim', { name: 'Sim' }), start: true }], ['POST', '/plugin/install', {}],
  ]) {
    const r = await hub(method, route, body);
    assert.equal(r.status, 409, `${method} ${route}: ${JSON.stringify(r.body)}`);
    assert.match(r.body.error, /GATEWAY_MODE/);
  }
  assert.equal(w.procs.spawned.length, 0);
  assert.equal(w.feature.api.list().some((p) => p.name === 'Sim'), false);
  // Reading, and adding or removing a stopped project (only the list), still work.
  assert.equal((await hub('GET', '/projects')).status, 200);
  assert.equal((await hub('POST', '/projects', { projectPath: w.project('sim', { name: 'Sim' }) })).status, 201);
  assert.equal((await hub('DELETE', `/projects/${id}`)).status, 200);
});

test('Sync from the panel takes the lease and answers the address; a second window is refused; Move here only when allowed', async (t) => {
  const w = await world(t);
  const ok = await w.post('connect', w.plugin('s-copy', { studioId: 'win:copy', project: w.harbor.id }));
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.deepEqual({ ok: ok.body.ok, outcome: ok.body.outcome, project: ok.body.project }, { ok: true, outcome: 'granted', project: { id: w.harbor.id, name: 'Hollow Game', host: 'localhost', port: w.harbor.port } });
  assert.equal(w.feature.leases.holderOf(w.harbor.id).by, 'plugin');

  // The user's own Studio: the test copy holds it, so Move here (an agent's window may be taken from).
  const list = await w.post('projects', w.plugin('s-harbor', { studioId: 'win:harbor' }));
  const row = byId(list.body.projects, w.harbor.id);
  assert.equal(row.action, 'move');
  assert.equal(row.holder.userStudio, false);
  const no = await w.post('connect', w.plugin('s-harbor', { studioId: 'win:harbor', project: w.harbor.id }));
  assert.equal(no.status, 403);
  assert.equal(no.body.reason, 'rojo.ROJO_CONNECT_EXCLUSIVE');
  assert.equal(no.body.error, 'Synced to win label › Hollow Game copy now');
  const moved = await w.post('connect', w.plugin('s-harbor', { studioId: 'win:harbor', project: w.harbor.id, takeover: true, confirm: true }));
  assert.equal(moved.body.outcome, 'takenOver');
  assert.equal(w.feature.leases.holderOf(w.harbor.id).by, 'plugin', 'taking from an agent\'s window needs no user override');
  await new Promise((r) => setImmediate(r));
  assert.ok(w.studios.scripts.some((s) => s.fullId === 'win:copy' && s.action === 'disconnect'), 'the previous window is told to stop');

  // Now the user's own Studio holds it: the test copy's panel still offers Move here (never a dead end: the panel is a
  // person's click), but without the person's confirm it is refused and the user's Studio keeps it.
  const copy = await w.post('projects', w.plugin('s-copy', { studioId: 'win:copy' }));
  assert.equal(byId(copy.body.projects, w.harbor.id).action, 'move');
  const taken = await w.post('connect', w.plugin('s-copy', { studioId: 'win:copy', project: w.harbor.id, takeover: true }));
  assert.equal(taken.status, 403);
  assert.equal(taken.body.reason, 'rojo.ROJO_CONNECT_KEEP_USER_STUDIO');
  assert.equal(w.feature.leases.holderOf(w.harbor.id).studioId, 'win:harbor');

  // The user's other window of the same game: Move here offered; without the confirm it is refused, with it the gateway records by: 'user'.
  w.studios.windows.get('win:harbor2').placeId = 555;
  const other = await w.post('projects', w.plugin('s-harbor2', { studioId: 'win:harbor2' }));
  assert.equal(byId(other.body.projects, w.harbor.id).action, 'move');
  assert.equal(byId(other.body.projects, w.harbor.id).holder.userStudio, true);
  const unconfirmed = await w.post('connect', w.plugin('s-harbor2', { studioId: 'win:harbor2', placeId: 555, project: w.harbor.id, takeover: true }));
  assert.equal(unconfirmed.body.reason, 'rojo.ROJO_CONNECT_KEEP_USER_STUDIO');
  const confirmed = await w.post('connect', w.plugin('s-harbor2', { studioId: 'win:harbor2', placeId: 555, project: w.harbor.id, takeover: true, confirm: true }));
  assert.equal(confirmed.body.ok, true, JSON.stringify(confirmed.body));
  const holder = w.feature.leases.holderOf(w.harbor.id);
  assert.deepEqual({ id: holder.studioId, by: holder.by }, { id: 'win:harbor2', by: 'user' });
  const moveDecision = w.decisions().find((d) => d.constant === 'rojo.ROJO_CONNECT_TAKEOVER' && d.studio === 'win:harbor2');
  assert.deepEqual({ outcome: moveDecision.detail.outcome, from: moveDecision.detail.previousId }, { outcome: 'takenOver', from: 'win:harbor' });
  assert.ok(w.activity.list().some((e) => e.kind === 'event' && /moved there by the user/.test(e.message)));

  // Disconnect frees it.
  const off = await w.post('disconnect', w.plugin('s-harbor2', { studioId: 'win:harbor2', placeId: 555 }));
  assert.deepEqual(off.body, { ok: true, released: [w.harbor.id] });
  assert.equal(w.feature.leases.holderOf(w.harbor.id), null);
});

test('a plugin report makes the Studio list a fixed number of times, however many projects there are', async (t) => {
  const w = await world(t);
  let made = 0;
  const snapshot = w.studios.snapshot.bind(w.studios);
  w.studios.snapshot = () => { made++; return snapshot(); };
  const report = async () => { made = 0; const { body } = await w.post('projects', w.plugin('s-harbor', { studioId: 'win:harbor' })); return { made, listed: body.projects.length }; };
  await report(); // the window's first report also notes the window
  const before = await report();
  for (const name of ['Second', 'Third', 'Fourth']) w.feature.api.add({ projectPath: w.project(name.toLowerCase(), { name, servePlaceIds: [555] }) });
  const after = await report();
  assert.equal(after.listed, before.listed + 3);
  assert.equal(after.made, before.made);
});

test('never a dead end (Alex 2026-12-06: "how tf do i use this it has no buttons"): a stale lease is Sync here; an old plugin, a refused one and Restart all say why', async (t) => {
  /** @type {string[]} */
  const restarted = [];
  const w = await world(t, { deps: { restartUserWindow: async (/** @type {string} */ id) => { restarted.push(id); return { ok: true, message: 'Restarting Hollow Game' }; } } });
  assert.equal((await w.post('connect', w.plugin('s-harbor', { studioId: 'win:harbor', project: w.harbor.id }))).body.ok, true);

  // The same place reopened under the same name (the user's own Studio, a new window id): Sync here takes it over.
  w.studios.add('win:harbor-again', { name: 'Hollow Game', placeId: 555 });
  const again = byId((await w.post('projects', w.plugin('s-again', { studioId: 'win:harbor-again' }))).body.projects, w.harbor.id);
  assert.deepEqual({ action: again.action, takeover: again.takeover, gone: again.holderGone }, { action: 'sync', takeover: true, gone: undefined });
  const took = await w.post('connect', w.plugin('s-again', { studioId: 'win:harbor-again', project: w.harbor.id, takeover: true, confirm: true }));
  assert.equal(took.body.ok, true, JSON.stringify(took.body));
  assert.equal(w.feature.leases.holderOf(w.harbor.id).studioId, 'win:harbor-again');
  // A test copy of the same place is an agent's window, never "the same": Move here, confirmed in the row.
  assert.equal(byId((await w.post('projects', w.plugin('s-copy', { studioId: 'win:copy' }))).body.projects, w.harbor.id).action, 'move');

  // The window holding it is closed: Sync here, and the row says it was there (holderGone).
  w.studios.windows.delete('win:harbor-again');
  const gone = byId((await w.post('projects', w.plugin('s-harbor', { studioId: 'win:harbor' }))).body.projects, w.harbor.id);
  assert.deepEqual({ action: gone.action, takeover: gone.takeover, gone: gone.holderGone }, { action: 'sync', takeover: true, gone: true });

  // An out-of-date plugin from before the banner: the restart text is in every project's host line (which it shows).
  const old = await w.post('projects', w.plugin('s-harbor', { studioId: 'win:harbor', pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION - 1 }));
  assert.ok(old.body.projects.length > 0 && old.body.projects.every((p) => p.hostLabel === ROJO_GATEWAY_PLUGIN_RESTART_TEXT), JSON.stringify(old.body.projects));
  const banner = await w.post('projects', w.plugin('s-harbor', { studioId: 'win:harbor', pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION - 1, banner: true }));
  assert.equal(byId(banner.body.projects, w.harbor.id).hostLabel, 'win label', 'a panel with the banner says it there');

  // A refused plugin (no secret): an old panel gets one row saying what to do; a new one shows its banner.
  const refusedOld = await w.post('projects', w.plugin('s-harbor', { studioId: 'win:harbor' }), null);
  assert.equal(refusedOld.status, 401);
  assert.deepEqual(refusedOld.body.projects.map((p) => ({ id: p.id, action: p.action, why: p.why })), [{ id: 'rag-plugin-refused', action: 'none', why: "Install the gateway's plugin from its Projects page, then restart Studio" }]);
  const refusedNew = await w.post('projects', w.plugin('s-harbor', { studioId: 'win:harbor', banner: true }), null);
  assert.equal(refusedNew.status, 401);
  assert.equal(refusedNew.body.projects, undefined);

  // The banner's Restart: the dashboard's Save and Restart for this window.
  const restart = await w.post('restart', w.plugin('s-harbor', { studioId: 'win:harbor' }));
  assert.deepEqual(restart.body, { ok: true, message: 'Restarting Hollow Game' });
  assert.deepEqual(restarted, ['win:harbor']);
  assert.ok(w.activity.list().some((e) => e.kind === 'event' && /Restart asked from its plugin's banner/.test(e.message)));
});

test('a sync the gateway did not grant takes the lease by the agents\' rules or is told to disconnect; a granted one is kept while it connects', async (t) => {
  const w = await world(t);
  // An agent synced the test copy (rojo_connect stamps the window's id into the plugin's folder).
  assert.equal((await w.call('rojo_connect', { target_studio_id: 'win:copy', project: 'Hollow Game' })).isError, false);
  // The user's own Studio connects by hand (a stale session, say): one window at a time, told why.
  const second = await w.post('report', w.plugin('s-harbor', { studioId: 'win:harbor', connected: w.harbor.id }));
  assert.equal(second.body.action, 'disconnect');
  assert.equal(second.body.why, 'Synced to win label › Hollow Game copy now');
  assert.equal(w.feature.leases.holderOf(w.harbor.id).studioId, 'win:copy');
  // Nothing held, a hand sync of a free project takes it (by: 'plugin'); stopping it there frees it.
  assert.equal((await w.call('rojo_connect', { target_studio_id: 'win:copy', action: 'disconnect' })).isError, false);
  const hand = await w.post('report', w.plugin('s-harbor', { studioId: 'win:harbor', connected: w.harbor.id }));
  assert.equal(hand.body.action, 'keep');
  assert.deepEqual(hand.body.holds, { id: w.harbor.id, name: 'Hollow Game', by: 'plugin' });
  // Not syncing any more without a Disconnect: the sync dropped. The lease stays while the gateway reconnects it
  // (ROJO_SYNC_REATTACH); still down after the last try, the lease goes.
  const drop = async () => { await w.post('report', w.plugin('s-harbor', { connected: null })); await new Promise((r) => setTimeout(r, 20)); };
  await drop();
  assert.equal(w.feature.leases.holderOf(w.harbor.id)?.studioId, 'win:harbor', 'the session is remembered; a dropped sync keeps its lease while it is reconnected');
  for (let i = 0; i < ROJO_SYNC_REATTACH_TRIES; i += 1) { w.clock.advance(ROJO_SYNC_REATTACH_EVERY_MS); await drop(); }
  assert.equal(w.feature.leases.holderOf(w.harbor.id), null, 'still down after the last try: the lease goes');

  // A Sync from the panel: until the plugin reports the sync, "not connected" keeps the lease.
  await w.post('connect', w.plugin('s-harbor', { studioId: 'win:harbor', project: w.harbor.id }));
  assert.equal((await w.post('report', w.plugin('s-harbor', { studioId: 'win:harbor' }))).body.action, 'keep');
  assert.equal(w.feature.leases.holderOf(w.harbor.id).studioId, 'win:harbor');
  w.clock.advance((ROJO_GATEWAY_PLUGIN_CONNECT_GRACE_SECONDS + 1) * 1000);
  const before = w.studios.scripts.filter((s) => s.fullId === 'win:harbor' && s.action === 'connect').length;
  await w.post('report', w.plugin('s-harbor', { studioId: 'win:harbor' }));
  await new Promise((r) => setTimeout(r, 20));
  // It never said it was connected, so its connect failed: nothing to reconnect (QA 2026-12-06: a failed Connect
  // was reattached to the project's real address).
  assert.equal(w.feature.leases.holderOf(w.harbor.id), null, 'after the grace, a sync that never connected lets its lease go');
  assert.equal(w.studios.scripts.filter((s) => s.fullId === 'win:harbor' && s.action === 'connect').length, before, 'no reconnect try');
});

test('a window the gateway can\'t name can\'t sync by hand (ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY); one it can is found by place', async (t) => {
  const w = await world(t);
  // Two windows with place 555 on win and no stamp: the gateway can't tell which.
  const unknown = await w.post('report', w.plugin('s-x', { connected: w.harbor.id }));
  assert.equal(unknown.body.studioId, null);
  assert.equal(unknown.body.action, 'disconnect');
  // One short line for the panel (Alex 2026-12-07: never a paragraph); the reason is in the Decision.
  assert.equal(unknown.body.why, ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY_PANEL_TEXT);
  assert.match(w.decisions().find((d) => d.constant === 'rojo.ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY').summary, /can't name \(2 windows there have place 555 open\)/);
  assert.ok(unknown.body.projects.every((p) => p.action === 'none'), 'its panel offers nothing to sync');
  await w.post('report', w.plugin('s-x', { connected: w.harbor.id }));
  assert.equal(w.decisions().filter((d) => d.constant === 'rojo.ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY').length, 1, 'recorded once, not every report');
  const asked = await w.post('connect', w.plugin('s-x', { project: w.harbor.id }));
  assert.equal(asked.status, 403);
  assert.equal(asked.body.reason, 'rojo.ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY');
  // The only window with place 777 is found without a stamp.
  const other = await w.post('report', w.plugin('s-o', { placeId: 777, place: 'Other' }));
  assert.equal(other.body.studioId, 'win:other');
  // An older plugin is reinstalled on its machine, then told to restart Studio (pluginUpdates.js).
  const old = await w.post('report', w.plugin('s-o', { placeId: 777, pluginVersion: 1 }));
  assert.equal(old.body.update, true);
  await w.feature.updates.settle();
  const again = await w.post('report', w.plugin('s-o', { placeId: 777, pluginVersion: 1 }));
  assert.equal(again.body.restart, true);
  assert.match(again.body.message, /^Restart Studio to finish the update$/);
});

test('ROJO_GATEWAY_PLUGIN_UNLISTED_GRACE_MS: right after a restart (the machine\'s list not loaded yet) a working sync is never cut: its stamp and lease name it; an unstamped one waits, then gets one short line (Alex 2026-12-07 04:10Z: "what is this?")', async (t) => {
  const w = await world(t);
  const synced = await w.call('rojo_connect', { target_studio_id: 'win:harbor', project: w.harbor.id });
  assert.equal(synced.isError, false, synced.text);
  // The gateway restarted: win's Studio list has not loaded yet.
  for (const id of [...w.studios.windows.keys()]) if (id.startsWith('win:')) w.studios.windows.delete(id);
  const decisions = () => w.decisions().filter((d) => d.constant === 'rojo.ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY');
  // The stamp rojo_connect wrote names the window holding the lease: matched at once, the sync kept.
  const stamped = await w.post('report', w.plugin('s-jb', { studioId: 'win:harbor', connected: w.harbor.id, status: 'Connected' }));
  assert.equal(stamped.body.studioId, 'win:harbor');
  assert.equal(stamped.body.action, 'keep');
  assert.equal(stamped.body.window.studioId, 'win:harbor', 'the panel knows its window, so a note an earlier report left goes');
  // A sync with no stamp waits for the list: kept, no Decision, and no paragraph on its rows.
  const waiting = await w.post('report', w.plugin('s-hand', { connected: w.harbor.id, status: 'Connected' }));
  assert.equal(waiting.body.studioId, null);
  assert.equal(waiting.body.action, 'keep');
  assert.equal(decisions().length, 0);
  const whys = waiting.body.projects.map((p) => p.why).filter(Boolean);
  assert.ok(whys.includes(ROJO_GATEWAY_PLUGIN_UNLISTED_PANEL_TEXT), JSON.stringify(whys));
  assert.ok(!whys.some((y) => /can't tell/.test(y)), JSON.stringify(whys));
  w.clock.advance(ROJO_GATEWAY_PLUGIN_UNLISTED_GRACE_MS - 1000);
  assert.equal((await w.post('report', w.plugin('s-hand', { connected: w.harbor.id, status: 'Connected' }))).body.action, 'keep');
  // Still no window fits after the grace: refused, with one short line; the reason is logged.
  w.clock.advance(2000);
  const refused = await w.post('report', w.plugin('s-hand', { connected: w.harbor.id, status: 'Connected' }));
  assert.equal(refused.body.action, 'disconnect');
  assert.equal(refused.body.why, ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY_PANEL_TEXT);
  assert.equal(decisions().length, 1);
  assert.match(decisions()[0].summary, /can't name \(no Studio window is listed there\)$/);
});

test('rojo_connect drives only the gateway plugin\'s folder (stamping the window) and passes the address', () => {
  const code = connectScript('connect', { project: 'harbor-1', timeoutSeconds: 45, studioId: 'win:copy', host: 'localhost', port: 34900 });
  assert.match(code, new RegExp(`local folder = CoreGui:FindFirstChild\\("${ROJO_GATEWAY_PLUGIN_FOLDER}"\\)\\nif not folder then\\n\\treturn "ROJO_ERROR: " \\.\\. .*\\nend\\nfolder:SetAttribute\\("StudioId", "win:copy"\\)`));
  assert.doesNotMatch(code, /RojoMultiplex/, 'no Rojo Multiplex fallback (the user, 2026-12-08)');
  assert.match(code, /local copyOf = nil\n/);
  assert.match(code, /folder\.Connect:Invoke\("harbor-1", \{ start = true, accept = true, timeout = 45, host = "localhost", port = 34900, copyOf = copyOf \}\)/);
  assert.doesNotMatch(code, /__[A-Z_]+__/, 'every placeholder is filled');
  // TEST_COPIES_ROJO_SYNC: a test copy's sync names its source place, and an older plugin says it can't.
  const copy = connectScript('connect', { project: 'harbor-1', timeoutSeconds: 45, studioId: 'agent:copy', host: 'localhost', port: 34900, copyOf: 1818 });
  assert.match(copy, /local copyOf = 1818\n\t\tif copyOf ~= nil and version < 4 then\n\t\t\terror\("this machine's gateway plugin is too old for a test copy's sync/);
  assert.match(connectScript('connect', { project: 'x', timeoutSeconds: 5, copyOf: '1; os.exit()' }), /local copyOf = nil\n/, 'a number or nil, never raw');
  assert.match(connectScript('connect', { project: 'x', timeoutSeconds: 5 }), /host = nil, port = nil/);
  assert.match(connectScript('connect', { project: 'x', timeoutSeconds: 5, host: '"; os.exit()', port: 'x' }), /host = "\\"; os\.exit\(\)", port = nil/, 'quoted, never raw');
});

// 3.0.197: src/GatewayConfig.lua said 4 but model.js wrote the constant (3) into every installed copy, so every test
// copy's one-time sync was refused as an old plugin; and a constant change alone never changed the build id.
test('ROJO_GATEWAY_PLUGIN_AUTOMATION_VERSION: the installed plugin reports what a copy sync needs, the source agrees, and the constants count in the build id', () => {
  assert.ok(ROJO_GATEWAY_PLUGIN_AUTOMATION_VERSION >= ROJO_PLUGIN_COPY_SYNC_AUTOMATION_VERSION);
  const source = fs.readFileSync(path.join(PLUGIN_DIR, 'src', 'GatewayConfig.lua'), 'utf8');
  assert.match(source, new RegExp(`AUTOMATION_VERSION = ${ROJO_GATEWAY_PLUGIN_AUTOMATION_VERSION},`));
  const config = configSource({ port: 5871, machine: 'win', secret: 'ab', build: '' });
  assert.match(config, new RegExp(`AUTOMATION_VERSION = ${ROJO_GATEWAY_PLUGIN_AUTOMATION_VERSION},`));
  // Same keys in the same order as the source module.
  const keys = (/** @type {string} */ text) => [...text.matchAll(/^\t([A-Z_]+) = /gm)].map((m) => m[1]);
  assert.deepEqual(keys(config), keys(source));
  const built = readBuild();
  assert.notEqual(buildId(built), modelHash(built).slice(0, buildId(built).length), 'the build id covers the constants, not the model alone');
});

test("a published place's plugin is never matched to a window whose place answered PlaceId 0 (a local file), first connect or a session matched before (orchestrator 2026-12-11: a second user's syncs were granted into their local file)", async (t) => {
  const w = await world(t);
  // Their local file is listed; the game's own window, just opened, is not yet.
  for (const id of ['win:harbor', 'win:harbor2', 'win:copy']) w.studios.windows.delete(id);
  w.studios.add('win:local', { name: 'Dune City.rbxlx', unpublished: true });
  const first = await w.post('connect', w.plugin('s-new', { project: w.harbor.id }));
  assert.equal(first.body.ok, false);
  assert.equal(first.body.reason, 'rojo.ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY', 'the window is not named at all: never the local file');
  assert.equal(w.feature.leases.holderOf(w.harbor.id), null);
  // Its window is listed: the same session's Sync goes there.
  w.studios.add('win:harbor', { name: 'Hollow Game', placeId: 555 });
  const again = await w.post('connect', w.plugin('s-new', { project: w.harbor.id }));
  assert.equal(again.body.ok, true, JSON.stringify(again.body));
  assert.equal(again.body.studioId, 'win:harbor');
  // A session matched to the local file while it said PlaceId 0 is not kept once it says a published place.
  const local = await w.post('report', w.plugin('s-file', { placeId: 0, place: 'Dune City.rbxlx' }));
  assert.equal(local.body.studioId, 'win:local');
  const moved = await w.post('report', w.plugin('s-file', { placeId: 777, place: 'Other' }));
  assert.equal(moved.body.studioId, 'win:other');
  // A stamp naming a window with another place is not trusted either.
  const stamped = await w.post('report', w.plugin('s-stamp', { studioId: 'win:other', placeId: 555 }));
  assert.equal(stamped.body.studioId, 'win:harbor');
});

test('ROJO_CONNECT_SAME_GAME_ONLY: a known local file is refused for a project with servePlaceIds on every path (rojo_connect, Move here, a plugin report) and never offered to move into', async (t) => {
  const w = await world(t);
  w.studios.add('win:local', { name: 'Dune City.rbxlx', unpublished: true })
    .add('win:copy0', { name: 'Hollow Game (test copy)', testCopy: true, unpublished: true });
  const agent = await w.call('rojo_connect', { target_studio_id: 'win:local', project: w.harbor.id });
  assert.equal(agent.isError, true);
  assert.match(agent.text, /Dune City\.rbxlx is not a published place \(a local file\); Hollow Game only syncs into Hollow Game/);
  const picked = await w.feature.sync.pick(w.harbor.id, { action: 'move', target_studio_id: 'win:local', timeoutSeconds: 5 });
  assert.equal(picked.ok, false);
  assert.equal(picked.differentGame, true);
  const report = await w.post('report', w.plugin('s-file', { studioId: 'win:local', placeId: 0, place: 'Dune City.rbxlx', connected: w.harbor.id, status: 'Connected' }));
  assert.equal(report.body.studioId, 'win:local');
  assert.equal(report.body.action, 'disconnect');
  assert.equal(w.feature.leases.holderOf(w.harbor.id), null, 'no path left a lease in the local file');
  assert.equal(w.studios.scripts.filter((s) => s.fullId === 'win:local').length, 0, 'nothing was sent to it');
  // The picker and the Devices map: not offered; a test copy is judged as before (it gets its code from its copy sync).
  const row = w.feature.sync.candidates(w.harbor.id).windows.find((x) => x.target_studio_id === 'win:local');
  assert.equal(row.compatible, false);
  assert.equal(row.allowed, false);
  const compat = Object.fromEntries(w.feature.sync.compatibility(w.harbor.id).map((x) => [x.target_studio_id, x.compatible]));
  assert.equal(compat['win:local'], false);
  assert.equal(compat['win:copy0'], true);
  // A project with no servePlaceIds may sync there.
  const loose = w.feature.api.add({ projectPath: w.project('loose', { name: 'Loose' }) }).project;
  assert.equal(w.feature.sync.compatibility(loose.id).find((x) => x.target_studio_id === 'win:local').compatible, true);
});

test('ROJO_SYNC_REATTACH_REFUSED: a reconnect the window refuses ends the lease at once with one Decision, and is not tried again', async (t) => {
  const w = await world(t);
  assert.equal((await w.call('rojo_connect', { target_studio_id: 'win:harbor', project: w.harbor.id })).isError, false);
  // The sync drops, and the plugin there now answers its place check's refusal.
  const win = /** @type {*} */ (w.studios.windows.get('win:harbor'));
  win.connected = null;
  win.connectError = 'ROJO_ERROR: Hollow Game only syncs into its own place';
  const connects = () => w.studios.scripts.filter((s) => s.fullId === 'win:harbor' && s.action === 'connect').length;
  const before = connects();
  const drop = async () => { await w.post('report', w.plugin('s-harbor', { studioId: 'win:harbor', connected: null })); await new Promise((r) => setTimeout(r, 20)); };
  await drop();
  assert.equal(connects(), before + 1, 'one reconnect try');
  assert.equal(w.feature.leases.holderOf(w.harbor.id), null, 'the refusal ends the lease at once');
  const refused = w.decisions().filter((d) => d.constant === 'rojo.ROJO_SYNC_REATTACH_REFUSED');
  assert.equal(refused.length, 1);
  assert.match(refused[0].summary, /^Stopped reconnecting Hollow Game in Hollow Game: it was refused \(.*only syncs into its own place\); its lease goes/);
  for (let i = 0; i < 3; i += 1) { w.clock.advance(ROJO_SYNC_REATTACH_EVERY_MS); await drop(); }
  assert.equal(connects(), before + 1, 'never tried again');
  assert.equal(w.decisions().filter((d) => d.constant === 'rojo.ROJO_SYNC_REATTACH_REFUSED').length, 1);
  assert.equal(w.decisions().filter((d) => d.constant === 'rojo.ROJO_SYNC_REATTACH').length, 0, 'no "after N tries" either');
});

test("a published place's plugin is never matched to the one unread window there when that window's name names another place (orchestrator 2026-12-11: a second user's game sync bound to their window of another game, reconnected every 3 s for three hours)", async (t) => {
  const w = await world(t);
  // The game's own window is not listed yet; the only unread window there (its every execute_luau fails, so its place
  // is never read) is named for another game.
  for (const id of ['win:harbor', 'win:harbor2', 'win:copy', 'win:other']) w.studios.windows.delete(id);
  w.studios.add('win:jb', { name: 'Diamond Dig' });
  const harbor = await w.post('report', w.plugin('s-harbor', { connected: w.harbor.id, status: 'Connected' }));
  assert.equal(harbor.body.studioId, null, 'not the Diamond Dig window');
  assert.equal(harbor.body.action, 'keep', 'the list may lag: its sync is left alone meanwhile');
  assert.equal(w.feature.leases.holderOf(w.harbor.id), null, 'no lease in the Diamond Dig window');
  // The Diamond Dig window's own plugin is still named by its place's name.
  const jb = await w.post('report', w.plugin('s-jb', { placeId: 888, place: 'Diamond Dig' }));
  assert.equal(jb.body.studioId, 'win:jb');
  // A window with no name, or the plugin's own place's name, is still the one guess there.
  w.studios.windows.delete('win:jb');
  w.studios.add('win:unnamed', {});
  assert.equal((await w.post('report', w.plugin('s-harbor'))).body.studioId, 'win:unnamed');
  // Once its own window is listed with its place, the same plugin is there, and claims the lease there.
  w.studios.windows.delete('win:unnamed');
  w.studios.add('win:harbor', { name: 'Hollow Game', placeId: 555 });
  const listed = await w.post('report', w.plugin('s-harbor', { connected: w.harbor.id, status: 'Connected' }));
  assert.equal(listed.body.studioId, 'win:harbor');
  assert.equal(w.feature.leases.holderOf(w.harbor.id)?.studioId, 'win:harbor');
});

test('a session matched to an unread window is let go once that window is named for another place than the plugin says', async (t) => {
  const w = await world(t);
  for (const id of ['win:harbor', 'win:harbor2', 'win:copy', 'win:other']) w.studios.windows.delete(id);
  // Not named yet: the one guess there.
  w.studios.add('win:new', {});
  assert.equal((await w.post('report', w.plugin('s-harbor'))).body.studioId, 'win:new');
  // Its name arrives, and it is another game's: the earlier match no longer counts.
  /** @type {*} */ (w.studios.windows.get('win:new')).name = 'Diamond Dig';
  assert.equal((await w.post('report', w.plugin('s-harbor'))).body.studioId, null);
});

test('ROJO_PLUGIN_API_REQUIRES_SECRET: each refused window gets its own Decision naming it and whether a secret was sent, not one line per run', async (t) => {
  const w = await world(t);
  const refusals = () => w.decisions().filter((d) => d.constant === 'rojo.ROJO_PLUGIN_API_REQUIRES_SECRET');
  const wrong = 'ab'.repeat(32);
  for (let i = 0; i < 3; i += 1) assert.equal((await post(w.port, 'report', w.plugin('s-a', { studioId: 'win:harbor' }), wrong)).status, 401);
  assert.equal(refusals().length, 1, 'once per window, not once per poll');
  assert.equal(refusals()[0].studio, 'win:harbor');
  assert.match(refusals()[0].summary, /^Refused POST \/plugin\/report on the Rojo plugin port from win:harbor: its machine secret is not one the gateway issued/);
  // Another window refused later is recorded too, by its place when the gateway can't name it.
  assert.equal((await post(w.port, 'report', w.plugin('s-b', { placeId: 4242, place: 'Jungle Base' }), null)).status, 401);
  assert.equal(refusals().length, 2);
  assert.match(refusals()[1].summary, /from Jungle Base, says 'win': it sent no machine secret/);
  assert.doesNotMatch(JSON.stringify(w.activity.list()), new RegExp(wrong));
});
