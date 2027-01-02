// Permissions belong to people (src/core/people.js): whoever uses a PC has their own there, Tailscale says who that is, and
// only the hub's dashboard gives any.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPeople } from '../src/core/people.js';
import { createGateway } from '../src/core/gateway.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { MemorySecretStore } from '../src/secrets/index.js';
import { startDevice } from '../src/devices/index.js';
import { FakeClock, FakePlaceHost } from '../src/machines/placeHostFake.js';
import { DEVICES_PERMISSIONS } from '../src/constants/devices.js';
import { PEOPLE_LOGIN_HEADER, PEOPLE_POWERS } from '../src/constants/devices.js';
import { NETWORK_ADMIN_TOKEN_HEADER } from '../src/constants/network.js';
import { MOCK, mockMachine, testDeps, tmpDir, waitFor } from './helpers.mjs';

const ALEX = 'alex@example.com';
const KIM = 'kim@example.com';
const STATUS = { Self: { UserID: 1 }, User: { 1: { LoginName: ALEX, DisplayName: 'Alex' }, 2: { LoginName: KIM, DisplayName: 'Kim' }, 3: { LoginName: 'tagged-devices', DisplayName: 'Tagged' } } };
const A_PERSONS = DEVICES_PERMISSIONS.filter((p) => p !== 'devices.canRunBlender' && p !== 'devices.canWriteOtherFiles');

/** PCs paired by code beside the hub 'win', with the switches each one has. @param {Record<string, string[]>} pcs @param {*} [secrets] */
async function setUp(pcs, secrets = new MemorySecretStore()) {
  const rules = createRegistry();
  rules.useValues({ machines: Object.fromEntries(Object.entries(pcs).map(([id, on]) => [id, Object.fromEntries(on.map((p) => [p, true]))])) });
  const backends = new Map([['win', { id: 'win', machine: { transport: { kind: 'local' } } }], ...Object.keys(pcs).map((id) => /** @type {*} */ ([id, { id, machine: { transport: { kind: 'device' } } }]))]);
  const router = /** @type {*} */ ({ backends, hub: () => 'win', resolveMachine: (/** @type {string} */ id) => (backends.has(id) ? { id } : null) });
  const people = createPeople({ rules, secrets, router, activity: /** @type {*} */ ({ event: () => {} }), status: async () => STATUS });
  await people.ready;
  const may = (/** @type {string} */ pc) => DEVICES_PERMISSIONS.filter((p) => rules.get(p, { machine: pc }) === true);
  return { rules, backends, people, may, secrets, powersOf: async (/** @type {string} */ login) => (await people.all()).people.find((p) => p.login === login)?.powers };
}

test('every older permission is a person\'s, but the two for what a PC\'s agents may do on other PCs', () => {
  assert.deepEqual(Object.values(PEOPLE_POWERS).flatMap((p) => [...p.covers]).sort(), [...A_PERSONS].sort());
});

test('PCs paired before keep exactly what they had, whichever is seen first', async () => {
  const pcs = { laptop: A_PERSONS, desk: A_PERSONS, tests: ['devices.canManageRojo'], bare: [] };
  for (const order of [['laptop', 'desk', 'tests', 'bare'], ['bare', 'tests', 'desk', 'laptop']]) {
    const s = await setUp(pcs);
    for (const pc of order) await s.people.seen(pc, KIM);
    for (const [pc, had] of Object.entries(pcs)) assert.deepEqual(s.may(pc), had, pc);
    assert.deepEqual(await s.powersOf(KIM), Object.keys(PEOPLE_POWERS), 'from the PCs that had them');
    assert.deepEqual((await s.people.all()).nobody, ['tests', 'bare'], 'a PC with something else than its person is nobody\'s');
  }
});

test('someone new has nothing, on a new PC too, until the hub switches it on', async () => {
  const s = await setUp({});
  assert.deepEqual(await s.powersOf(KIM), [], 'shown, with everything off');
  s.backends.set('imac', /** @type {*} */ ({ id: 'imac', machine: { transport: { kind: 'device' } } }));
  await s.people.seen('imac', KIM);
  assert.deepEqual(s.may('imac'), []);
  await s.people.give(KIM, ['approve']);
  assert.deepEqual(s.may('imac'), ['devices.canApprove', 'devices.canReviewDeclined']);
  await s.people.seen('imac', ALEX);
  assert.deepEqual(s.may('imac'), [], 'someone else signed in there: theirs, not Kim\'s');
});

test('what the dashboard says about a PC stays, and is kept', async () => {
  const s = await setUp({ tests: [] });
  await s.people.give(KIM, ['settings']);
  await s.people.use('tests', null);
  await s.people.seen('tests', KIM);
  assert.deepEqual(s.may('tests'), []);
  await s.people.use('tests', KIM);
  const again = await setUp({ tests: [] }, s.secrets);
  assert.deepEqual(again.may('tests'), ['devices.canManageKeys', 'devices.canChangeOtherModes', 'devices.canChangeSettings']);
  await again.people.forget('tests');
  assert.deepEqual(again.may('tests'), [], 'unpaired: whoever pairs it next starts anew');
});

test('a list that can\'t be read gives nobody anything', async () => {
  const secrets = new MemorySecretStore();
  secrets.get = async () => { throw new Error('locked'); };
  assert.deepEqual((await setUp({ laptop: A_PERSONS }, secrets)).may('laptop'), []);
});

test('over the real device port: Tailscale names the person, who is really refused, and no PC gives a permission', async () => {
  const clock = new FakeClock();
  const gw = /** @type {*} */ (await createGateway({
    machines: [mockMachine('win')], dataDir: tmpDir(), port: 0, devicePort: 0, mode: 'full',
    deps: testDeps({ addMachines: { randomCode: () => '424242' }, devices: { now: clock.now, run: async () => ({ code: 0, stdout: JSON.stringify(STATUS), stderr: '' }) } }),
  }));
  /** @type {*} */ let app;
  try {
    const hub = async (/** @type {string} */ method, /** @type {string} */ route, /** @type {*} */ body) => (await fetch(`${gw.url.replace(/\/mcp$/, '')}/api${route}`, { method, headers: { [NETWORK_ADMIN_TOKEN_HEADER]: gw.adminToken(), 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })).json();
    const secrets = new MemorySecretStore();
    app = await startDevice({
      secrets, version: '3.0.0-test', hostname: 'imac', platform: 'darwin', agentMcpPort: 0, now: clock.now, log: () => {},
      placeHost: new FakePlaceHost({ machine: 'imac', os: 'mac', remote: false, clock: new FakeClock() }),
      studioMcp: { kind: 'local', command: process.execPath, args: [MOCK], env: { MOCK_NAME: 'imac-studio', MOCK_STUDIOS: '[]' } },
    });
    await hub('POST', '/devices/pairing');
    await app.client.pair({ hubUrl: gw.devices.base, code: '424242' });
    await waitFor(() => gw.backends.get('imac')?.state === 'connected', 20000, 'the paired PC');
    const { token } = JSON.parse(String(await secrets.get((await secrets.names(''))[0])));
    const pc = (/** @type {string} */ method, /** @type {string} */ route, /** @type {*} */ body = undefined, headers = {}) => fetch(`${gw.devices.base}/api${route}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });

    await pc('GET', '/you', undefined, { [PEOPLE_LOGIN_HEADER]: KIM });
    await waitFor(async () => (await hub('GET', '/people')).people.find((/** @type {*} */ p) => p.login === KIM)?.pcs.includes('imac'), 5000, 'Kim on that PC');
    const no = await pc('GET', '/keys');
    assert.equal(no.status, 403);
    assert.match((await no.json()).error, /'Change settings' is off for Kim, who uses 'imac'/);

    await hub('POST', '/people', { login: KIM, powers: ['settings'] });
    assert.equal((await pc('GET', '/keys')).status, 200);
    for (const [route, body] of /** @type {[string, *][]} */ ([['/people', { login: KIM, powers: Object.keys(PEOPLE_POWERS) }], ['/people/pcs/imac', { login: ALEX }]])) assert.equal((await pc('POST', route, body)).status, 403, route);
    assert.deepEqual((await hub('GET', '/people')).people.find((/** @type {*} */ p) => p.login === KIM).powers, ['settings']);
  } finally { await app?.stop(); await gw.close(); }
});
