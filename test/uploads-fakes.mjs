// Fakes for the uploads tests: a fake Roblox API (an injectable fetch), a
// fake screening provider, a fake Studio behind the real Router, and a
// feature built on them. Nothing here reaches Roblox, OpenAI, a Studio or
// the network.
import './temp.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { Router } from '../src/core/router.js';
import { createFeature } from '../src/features/uploads/index.js';
import { MemorySecretStore } from '../src/secrets/index.js';
import { encode } from '../src/features/uploads/png.js';

export const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agent-gateway-v3-uploads-'));

/** A PNG file of width x height; pixel(x, y) gives [r, g, b, a]. */
export function writePng(dir, name, width = 4, height = 4, pixel = () => [200, 40, 40, 255]) {
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(pixel(x, y), (y * width + x) * 4);
  const file = path.join(dir, name);
  fs.writeFileSync(file, encode({ width, height, data }));
  return file;
}

/** A minimal 16-bit PCM WAV of the given seconds. */
export function writeWav(dir, name, seconds = 1) {
  const rate = 8000;
  const dataBytes = rate * 2 * seconds;
  const b = Buffer.alloc(44 + dataBytes);
  b.write('RIFF', 0, 'latin1'); b.writeUInt32LE(36 + dataBytes, 4); b.write('WAVE', 8, 'latin1');
  b.write('fmt ', 12, 'latin1'); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36, 'latin1'); b.writeUInt32LE(dataBytes, 40);
  const file = path.join(dir, name);
  fs.writeFileSync(file, b);
  return file;
}

const json = (body, status = 200, headers = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

/**
 * A fake Roblox: every call is logged in `calls`; `state` holds what exists.
 * Override any route with `routes` ({name: (req) => Response}).
 */
export function fakeRoblox({ quota = 5, price = 100, cookieUser = { id: 111, name: 'tester', displayName: 'Tester' } } = {}) {
  const calls = [];
  const state = { nextAsset: 5000, nextPass: 700, nextProduct: 800, nextBadge: 900, quota, price, passes: [], products: [], badges: new Map(), failAssets: new Set() };
  const routes = {};
  async function doFetch(url, init = {}) {
    const u = new URL(url);
    const method = init.method || 'GET';
    const body = init.body;
    const text = Buffer.isBuffer(body) ? body.toString('latin1') : String(body ?? '');
    const field = (name) => { const m = new RegExp(`name="${name}"\\r\\n(?:Content-Type: [^\\r]*\\r\\n)?\\r\\n([^\\r]*)`).exec(text); return m ? m[1] : undefined; };
    const call = { method, host: u.host, path: u.pathname, query: u.search, headers: init.headers || {}, text, field };
    calls.push(call);
    for (const [name, handler] of Object.entries(routes)) {
      const out = handler(call);
      if (out) { void name; return out; }
    }
    const p = u.pathname;
    if (u.host === 'apis.roblox.com' && p === '/assets/v1/assets' && method === 'POST') {
      const req = JSON.parse(field('request'));
      if (state.failAssets.has(req.displayName)) return json({ message: `moderation rejected ${req.displayName}` }, 400);
      const id = state.nextAsset++;
      return json({ path: `operations/${id}` });
    }
    if (u.host === 'apis.roblox.com' && p.startsWith('/assets/v1/operations/')) return json({ done: true, response: { assetId: p.split('/').pop() } });
    let m;
    if ((m = /^\/game-passes\/v1\/universes\/(\d+)\/game-passes$/.exec(p)) && method === 'POST') {
      const id = state.nextPass++;
      state.passes.push({ gamePassId: id, name: field('name'), description: field('description'), price: Number(field('price')), isForSale: true });
      return json({ gamePassId: id });
    }
    if ((m = /^\/game-passes\/v1\/universes\/(\d+)\/game-passes\/(\d+)\/creator$/.exec(p))) {
      const pass = state.passes.find((x) => String(x.gamePassId) === m[2]);
      return pass ? json({ ...pass, priceInformation: { defaultPriceInRobux: pass.price } }) : json({ message: 'not found' }, 404);
    }
    if ((m = /^\/game-passes\/v1\/universes\/(\d+)\/game-passes\/(\d+)$/.exec(p)) && method === 'PATCH') {
      const pass = state.passes.find((x) => String(x.gamePassId) === m[2]);
      if (field('name') !== undefined) pass.name = field('name');
      if (field('price') !== undefined) pass.price = Number(field('price'));
      if (field('isForSale') !== undefined) pass.isForSale = field('isForSale') === 'true';
      return new Response(null, { status: 204 });
    }
    if ((m = /^\/developer-products\/v2\/universes\/(\d+)\/developer-products$/.exec(p)) && method === 'POST') {
      const id = state.nextProduct++;
      state.products.push({ productId: id, name: field('name'), price: Number(field('price')) });
      return json({ productId: id });
    }
    if (/^\/developer-products\/v2\/universes\/\d+\/developer-products\/creator$/.test(p)) return json({ developerProducts: state.products });
    if (u.host === 'games.roblox.com' && /\/game-passes$/.test(p)) return json({ data: state.passes.map((x) => ({ id: x.gamePassId, name: x.name })) });
    if (u.host === 'games.roblox.com' && p === '/v1/games') return json({ data: [{ name: 'Fake Game', playing: 3, visits: 10 }] });
    if (u.host === 'thumbnails.roblox.com') return json({ data: [{ imageUrl: 'https://example.invalid/icon.png' }] });
    if (u.host === 'groups.roblox.com') return json({ name: 'Fake Group' });
    if (u.host === 'users.roblox.com' && p === '/v1/users/authenticated') {
      const cookie = String(call.headers.Cookie || '');
      return cookie.includes('GOOD') ? json(cookieUser) : json({ message: 'unauthorized' }, 401);
    }
    if (u.host === 'users.roblox.com') return json({ name: 'someone', displayName: 'Someone' });
    if (u.host === 'badges.roblox.com' && /free-badges-quota$/.test(p)) return json(state.quota);
    if (u.host === 'badges.roblox.com' && p === '/v1/badges/metadata') return json({ badgeCreationPrice: state.price });
    if (u.host === 'badges.roblox.com' && (m = /^\/v1\/badges\/(\d+)$/.exec(p))) {
      const badge = state.badges.get(m[1]);
      return badge ? json(badge) : json({ message: 'no badge' }, 404);
    }
    if ((m = /^\/legacy-badges\/v1\/universes\/(\d+)\/badges$/.exec(p)) && method === 'POST') {
      const id = String(state.nextBadge++);
      state.badges.set(id, { id, name: field('name'), description: field('description') });
      if (state.quota > 0) state.quota -= 1;
      return json({ id });
    }
    if ((m = /^\/legacy-badges\/v1\/badges\/(\d+)$/.exec(p)) && method === 'PATCH') {
      const patch = JSON.parse(text);
      state.badges.set(m[1], { ...(state.badges.get(m[1]) || { id: m[1] }), ...patch });
      return new Response(null, { status: 204 });
    }
    if (u.host === 'auth.roblox.com') return new Response('', { status: 403, headers: { 'x-csrf-token': 'TOKEN-1' } });
    if (u.host === 'publish.roblox.com') return json({ targetId: 4242 });
    return json({ message: `fake Roblox has no route for ${method} ${u.host}${p}` }, 404);
  }
  return { fetch: doFetch, calls, state, routes };
}

/** A fake screening provider: verdictFor(call) returns the raw verdict, or throws. */
export function fakeProvider(verdictFor = (call) => ({ verdict: 'clear', summary: 'fine', worstCase: 'none found', concerns: [], images: call.images.map((_f, i) => ({ image: i + 1, verdict: 'clear', reason: '' })) })) {
  const calls = [];
  return {
    name: 'fake',
    calls,
    status: () => ({ found: true, detail: 'fake' }),
    async judge(call) { calls.push(call); return verdictFor(call); },
  };
}

/** Per-image verdicts by file label: {'bad.png': 'violation'}; the rest clear. */
export const verdictsByLabel = (byLabel, reason = 'shows something bad') => (call) => {
  const labels = call.prompt.match(/Image \d+: (.+)/g).map((l) => l.replace(/^Image \d+: /, ''));
  const images = labels.map((label, i) => ({ image: i + 1, verdict: byLabel[label] || 'clear', reason: byLabel[label] ? reason : '' }));
  const worst = images.some((x) => x.verdict === 'violation') ? 'violation' : images.some((x) => x.verdict === 'caution') ? 'caution' : 'clear';
  return { verdict: worst, summary: `verdict ${worst}`, worstCase: 'none found', concerns: [], images };
};

/**
 * A fake Studio machine for the real Router: execute_luau answers the
 * gateway's own scripts (place info, insert, animation upload).
 */
export function fakeStudio({ id = 'win', place = { placeId: 123, universeId: 456, creatorId: 999, creatorType: 'Group', name: 'Fake Place' } } = {}) {
  const log = [];
  const studio = {
    place,
    log,
    badParents: new Set(['game.Nowhere']),
    insertFails: false,
    // The Studio's signed-in user and the groups it is in ({id: {role, rank}}), for upload_animations' account check.
    userId: 2001,
    groups: { 42: { role: 'Admin', rank: 254 } },
    animation: (paths) => ({ creatorType: 'User', total: paths.length, uploaded: paths.length, failed: 0, items: paths.map((p, i) => ({ asset: p, name: p.split('.').pop(), ok: true, id: 7000 + i, reference: `rbxassetid://${7000 + i}` })) }),
  };
  const text = (value, isError = false) => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }], isError });
  const backend = {
    id, label: `${id} label`, enabled: true, remote: false, state: 'connected', generation: 1,
    tools: [{ name: 'execute_luau', description: 'run', inputSchema: { type: 'object', properties: { code: { type: 'string' }, datamodel_type: { type: 'string' }, studio_id: { type: 'string' } } } }],
    summary() { return { name: id }; },
    async answersPing() { return true; },
    async restartIfSilent() { return 'answers'; },
    async call(name, args) {
      log.push({ name, args });
      const code = String(args.code || '');
      if (code.includes('gateway:place-info')) return text(studio.place);
      if (code.includes('gateway:insert-asset')) {
        const parent = JSON.parse(/local PARENT_PATH = (".*")/.exec(code)[1]);
        if (studio.badParents.has(parent)) return text(`INSERT_ERROR: 'game' has no child 'Nowhere' (while resolving ${parent})`);
        if (/local ASSET_ID = nil/.test(code)) return text({ parent });
        if (studio.insertFails) return text('INSERT_ERROR: LoadAsset failed: HTTP 403');
        const name = JSON.parse(/local NAME = (".*")/.exec(code)[1]);
        return text({ parent, path: `${parent}.${name}`, className: 'Model', meshParts: 2 });
      }
      // The check (no CreateAssetAsync in it): the account and, with a group, its membership; it uploads nothing.
      if (code.includes('gateway:animation-check')) {
        const paths = JSON.parse(`[${/local PATHS = \{(.*)\}/.exec(code)[1]}]`);
        const group = /local GROUP_ID = (\d+)/.exec(code)?.[1] ?? null;
        const member = group ? studio.groups[group] : null;
        if (group && !member) return text(`UPLOAD_ERROR: Studio's account (user ${studio.userId}) is not a member of group ${group}, so it can't create assets for it; nothing was uploaded.`);
        return text({ place: 'Fake Place', creatorType: group ? 'Group' : 'User', creatorId: group ? Number(group) : studio.userId, account: { userId: studio.userId, group: member ? { id: Number(group), name: 'Fake Group', ...member } : null }, total: paths.length, items: paths.map((p) => ({ asset: p, name: p.split('.').pop(), keyframes: 3 })) });
      }
      // The Animations slot on a key: one KeyframeSequence's .rbxm bytes (fake ones here); it uploads nothing.
      if (code.includes('gateway:animation-export')) {
        const [assetPath] = JSON.parse(`[${/local PATHS = \{(.*)\}/.exec(code)[1]}]`);
        if (studio.exportFails) return text(`UPLOAD_ERROR: Studio could not serialize '${assetPath}' (SerializationService): no; nothing was uploaded.`);
        const name = assetPath.split('.').pop();
        const bytes = Buffer.from(`<roblox!${name}`, 'latin1');
        return text({ asset: assetPath, name, bytes: bytes.length, base64: bytes.toString('base64') });
      }
      // The Studio's signed-in user (the hold check before Studio's own upload_image).
      if (code.includes('gateway:signed-in-user')) return text({ userId: studio.userId });
      if (code.includes('gateway:upload-animation')) {
        // As the real script: a held account (HELD, by user id) is refused before CreateAssetAsync.
        if ((/local HELD = (\{.*\})/.exec(code)?.[1] ?? '').includes(`["${studio.userId}"]`)) return text(`UPLOAD_ERROR: held ${studio.userId}; nothing was uploaded.`);
        const paths = JSON.parse(`[${/local PATHS = \{(.*)\}/.exec(code)[1]}]`);
        return text(studio.animation(paths));
      }
      return text('unknown script', true);
    },
  };
  return { backend, studio };
}

/** How long a poll waits for a decision: never reached when a test passes, and its timer keeps nothing running. */
const DECISION_WAIT_MS = 30_000;

/**
 * An upload call answers as soon as its screening is over, where the real one waits minutes for a person: what a test
 * reads is then always past the screening, however busy the PC is. Only the first wait of a request made here; an
 * asset_request_status poll waits for the decision as in the gateway. A test that gives its own approvalWaitMs gets
 * the gateway's own wait.
 * @param {*} service
 */
function answerOnceScreened(service) {
  const { queue } = service;
  const create = queue.create.bind(queue);
  const wait = queue.wait.bind(queue);
  const fresh = new Set();
  queue.create = (...args) => { const request = create(...args); fresh.add(request.id); return request; };
  queue.wait = (id, ...args) => {
    const decided = wait(id, ...args);
    return fresh.delete(id) ? Promise.race([decided, service.settled().then(() => queue.get(id))]) : decided;
  };
}

/**
 * The uploads feature on fakes. values: rule values ({global, machines}).
 * Returns the feature plus its fakes and helpers.
 */
export async function makeUploads({ values = {}, deps = {}, provider = fakeProvider(), roblox = fakeRoblox(), place, now, dataDir = tmpDir() } = {}) {
  const rules = createRegistry();
  rules.useValues(values);
  const activity = new Activity(rules);
  const { backend, studio } = fakeStudio({ place });
  // The router forwards execute_luau only in full mode (GATEWAY_MODE is observe until the cut-over).
  const router = new Router({ rules, activity, backends: [backend], mode: 'full' });
  const secrets = deps.secrets ?? new MemorySecretStore({ now });
  const feature = createFeature({
    rules, activity, router, dataDir, now,
    deps: { fetch: roblox.fetch, sleep: async () => {}, secrets, screeningProvider: provider, standards: () => 'THE STANDARDS', argv: [], env: {}, approvalWaitMs: DECISION_WAIT_MS, ...deps },
  });
  if (deps.approvalWaitMs === undefined) answerOnceScreened(feature.service);
  const call = async (name, args) => {
    const tool = feature.tools.find((t) => t.name === name);
    if (!tool) throw new Error(`no tool ${name}`);
    const res = await tool.handler(args);
    return { ...res, data: res.structuredContent ?? JSON.parse(res.content[0].text) };
  };
  const hub = { caller: { hub: true } };
  return { feature, rules, activity, router, studio, roblox, provider, secrets, dataDir, call, hub, decisions: () => activity.list().filter((e) => e.kind === 'decision') };
}

/** The key slots an account's key fills here (Animations start on Studio's sign-in, KEYS_STUDIO_SIGN_IN_DEFAULT_USES). */
export const ALL_KEY_SLOTS = ['image', 'audio', 'model', 'gamepass', 'product', 'badge', 'place', 'publish'];

/** An account with one Open Cloud key in every key slot (a key in no slot signs nothing), and optionally a cookie. */
export async function addAccount(u, { key = 'KEY-GENERAL', cookie, userId = '111', label = 'Main', uses = ALL_KEY_SLOTS } = {}) {
  return u.feature.api.accounts.save({ label, userId, ...(cookie ? { cookie } : {}), key: { value: key, uses } }, u.hub);
}

export const TARGET = 'win:studio-1';
export const MODEL = 'Claude Test 1';
