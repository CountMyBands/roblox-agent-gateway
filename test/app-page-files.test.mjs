// What the app asks a loaded dashboard page (app/pageFiles.js), in a real headless Chrome on the real dashboard files:
// which of its own scripts and stylesheets it did not get. Nothing missing must say nothing, or the window would reload
// a dashboard that works.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { MISSING_FILES_SCRIPT, missingFilesLine } from '../app/pageFiles.js';
import { serveDashboard } from '../src/core/server.js';
import { openBrowser, chromePath } from './browser.mjs';

const NO_CHROME = chromePath() ? false : 'Chrome is not installed (set RAG_TEST_CHROME)';

/** @type {*} */ let server; /** @type {*} */ let b; let base = '';
/** Path → what the hub does with it: an HTTP status, or 'cut' (the connection closes unanswered). @type {Record<string, number|'cut'>} */
let broken = {};
let n = 0;

before(async () => {
  if (NO_CHROME) return;
  const app = express();
  app.use((req, res, next) => {
    const how = broken[req.path];
    if (how === 'cut') req.socket.destroy();
    else if (how) res.status(how).send('no');
    else if (req.path.startsWith('/api/')) res.json({});
    else next();
  });
  serveDashboard(app);
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  b = await openBrowser();
});
after(async () => { await b?.close(); server?.closeAllConnections(); server?.close(); });

/** @param {Record<string, number|'cut'>} how @param {string} [as] the window's fragment: the hub's or a device's */
async function missingWith(how, as = 'admin') {
  broken = how;
  await b.goto(`${base}/?n=${++n}#${as}=test`);
  return b.eval(MISSING_FILES_SCRIPT);
}

test('a dashboard that got all its files misses nothing, on the hub and on a device, the second time (cached) too', { skip: NO_CHROME }, async () => {
  for (const as of ['admin', 'device', 'admin', 'device']) assert.deepEqual(await missingWith({}, as), [], as);
});

test('a script, a stylesheet or a script app.js imports that got an error is named with its status; a cut connection is 0', { skip: NO_CHROME }, async () => {
  assert.deepEqual(await missingWith({ '/app.js': 404 }), [{ file: '/app.js', status: 404 }]);
  assert.deepEqual(await missingWith({ '/app.js': 'cut' }), [{ file: '/app.js', status: 0 }]);
  assert.deepEqual(await missingWith({ '/theme.css': 500 }), [{ file: '/theme.css', status: 500 }]);
  for (const as of ['admin', 'device']) assert.deepEqual(await missingWith({ '/ui.js': 404 }, as), [{ file: '/ui.js', status: 404 }], as);
});

test("a view's script that fails is the dashboard's own to retry, never a reload of the window", { skip: NO_CHROME }, async () => {
  await missingWith({ '/views/devices.js': 404 });
  await b.waitFor("performance.getEntriesByType('resource').some((r) => r.name.includes('/views/devices.js'))");
  assert.deepEqual(await b.eval(MISSING_FILES_SCRIPT), []);
});

test('missingFilesLine: one reason per file', () => {
  assert.equal(missingFilesLine([{ file: '/app.js', status: 404 }, { file: '/theme.css', status: 0 }]), "/app.js answered HTTP 404, /theme.css didn't arrive");
});
