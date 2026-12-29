// The Keys tab in a real headless Chrome on a real gateway (QA pass, 2026-12-06): the cookie's Check and
// Remove buttons say a refusal in one plain toast and never leave an uncaught error behind.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openBrowser, chromePath } from './browser.mjs';
import { startDashboardServer } from './dashboard-server.mjs';
import { mockMachine, startGateway } from './helpers.mjs';

const NO_CHROME = chromePath() ? false : 'Chrome is not installed (set RAG_TEST_CHROME)';

/** @type {*} */ let g; /** @type {*} */ let srv; /** @type {*} */ let b;

before(async () => {
  if (NO_CHROME) return;
  g = await startGateway([mockMachine('win', {}, { label: 'Windows PC' })], { mode: 'full' });
  const set = await g.api('POST', '/keys/cookie', { value: '_|WARNING:-test-cookie' });
  assert.equal(set.status, 200, set.text);
  srv = await startDashboardServer({ upstream: { base: g.base, token: g.gw.adminToken() } });
  b = await openBrowser();
});
after(async () => { await b?.close(); await srv?.close(); await g?.close(); });

const clickIn = (/** @type {string} */ label) => b.eval(`(() => { const x = [...document.querySelectorAll('section[aria-label="Roblox cookie"] button')].find((y) => y.textContent.trim() === ${JSON.stringify(label)}); if (!x) return 'missing'; x.click(); return 'clicked'; })()`);

test("the cookie's Check and Remove: a refusal is one plain toast, never an uncaught error", { skip: NO_CHROME }, async () => {
  await b.goto(`${srv.base}/?n=1#/keys&admin=test`);
  await b.waitFor(`[...document.querySelectorAll('section[aria-label="Roblox cookie"] button')].some((y) => y.textContent.trim() === 'Check')`, 15000, 'the cookie row with Check');
  srv.setMode('api500');
  assert.equal(await clickIn('Check'), 'clicked');
  await b.waitFor(`/broken on purpose/.test(document.getElementById('toast')?.textContent ?? '')`, 5000, 'the refusal as a toast');
  assert.equal(await clickIn('Remove'), 'clicked');
  assert.equal(await clickIn('Remove cookie'), 'clicked');
  await b.waitFor(`!!document.querySelector('section[aria-label="Roblox cookie"] .inline-ask')`, 5000, 'the confirm stays while the removal failed');
  srv.setMode('up');
  assert.deepEqual(b.errors, [], 'no uncaught errors');
  assert.equal(b.consoleErrors.filter((t) => /a page hit an error/.test(t)).length, 0, 'the app never logged a page error');
});

test("removing a key: a refusal is one plain toast, and the ask stays so it can be tried again", { skip: NO_CHROME }, async () => {
  const added = await g.api('POST', '/keys', { label: 'spare', value: 'test-open-cloud-key' });
  assert.equal(added.status, 200, added.text);
  await b.goto(`${srv.base}/?n=2#/keys&admin=test`);
  const inCard = (/** @type {string} */ label) => `[...document.querySelectorAll('.ky-key-card button')].find((x) => x.textContent.trim() === ${JSON.stringify(label)})`;
  await b.waitFor(`!!${inCard('Remove')}`, 15000, "the key's card");
  await b.eval(`${inCard('Remove')}.click()`);
  // Refused before the gateway gets it: answered after, the key was already gone, and its card only went with the page's
  // next refresh about 5 s later, right at the limit below (2026-12-29).
  srv.refuse(({ method, path }) => (method === 'DELETE' && path.startsWith('/keys/') ? { status: 500, json: { error: 'The keychain is locked.' } } : null));
  await b.eval(`${inCard('Remove key')}.click()`);
  await b.waitFor(`/keychain is locked/.test(document.getElementById('toast')?.textContent ?? '')`, 5000, 'the refusal as a toast');
  srv.refuse(null);
  await b.waitFor(`${inCard('Remove key')}?.disabled === false`, 5000, 'the ask, ready again');
  await b.eval(`${inCard('Remove key')}.click()`);
  await b.waitFor(`!document.querySelector('.ky-key-card')`, 5000, 'the key gone');
  assert.deepEqual(b.errors, [], 'no uncaught errors');
});
