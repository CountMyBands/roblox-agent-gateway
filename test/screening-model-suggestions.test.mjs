// The model dropdowns in Settings (the user, 2026-12-04): each model setting offers
// the models of the engine it belongs to, from one documented constant, and
// every offered name is one the gateway would accept on a command line.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry } from '../src/rules/catalog/index.js';
import { SCREENING_MODEL_SUGGESTIONS, SCREENING_MODEL_NAME_PATTERN, SCREENING_ENGINE_LABELS, SCREENING_ENGINE_DEFAULT_MODEL } from '../src/constants/screening.js';

test('screening model settings suggest models by their own engine, from SCREENING_MODEL_SUGGESTIONS', () => {
  const r = createRegistry();
  assert.deepEqual(r.def('screening.model').type.suggest, { by: 'screening.engine', values: SCREENING_MODEL_SUGGESTIONS, defaults: SCREENING_ENGINE_DEFAULT_MODEL });
  assert.deepEqual(r.def('screening.fallbackModel').type.suggest, { by: 'screening.fallbackEngine', values: SCREENING_MODEL_SUGGESTIONS, defaults: SCREENING_ENGINE_DEFAULT_MODEL });
  assert.equal(r.get('screening.model'), '', 'empty (engine default) stays the default');
  assert.equal(r.def('screening.model').type.kind, 'text', 'free text still works');
});

test('every engine has suggestions, and every suggestion passes the model-name check', () => {
  const ok = new RegExp(SCREENING_MODEL_NAME_PATTERN);
  for (const engine of Object.keys(SCREENING_ENGINE_LABELS)) {
    const list = SCREENING_MODEL_SUGGESTIONS[engine];
    assert.ok(list?.length, `${engine} has suggestions`);
    for (const m of list) assert.ok(ok.test(m), `${m} is a valid model name`);
  }
});

test("the dropdown shows a saved model the list doesn't carry as its own selected option", async () => {
  const src = await import('node:fs').then((fs) => fs.readFileSync(new URL('../dashboard/views/settings.js', import.meta.url), 'utf8'));
  assert.match(src, /cur !== '' && !listed\.includes\(cur\) \? \[cur, \.\.\.listed\] : listed/);
  assert.doesNotMatch(src, /custom = customOpen\.has\(rule\.id\) \|\|/, 'an unlisted saved name no longer forces the Other… box open');
});

test('an empty model judges with the named default: Haiku for Claude Code (the user, 2026-12-04), and each default is a listed, valid name', () => {
  assert.equal(SCREENING_ENGINE_DEFAULT_MODEL.claude, 'claude-haiku-5-5');
  for (const [engine, model] of Object.entries(SCREENING_ENGINE_DEFAULT_MODEL)) {
    assert.ok(SCREENING_MODEL_SUGGESTIONS[engine].includes(model), `${model} is one of ${engine}'s listed models`);
    assert.ok(new RegExp(SCREENING_MODEL_NAME_PATTERN).test(model));
  }
});
