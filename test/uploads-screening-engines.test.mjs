// The screening engines (Alex, 2026-12-04: "Make sure they can use claude
// code or codex"): Claude Code and Codex each build their own command line and
// read their own answer, the fallback may be the other engine, and a missing
// program holds the request for a person naming the setting. Every process
// here is a fake spawn: nothing starts, nothing reaches a model.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { claudeArgs, createClaudeProvider } from '../src/features/uploads/providers/claude.js';
import { codexArgs, createCodexProvider } from '../src/features/uploads/providers/codex.js';
import { launchLine } from '../src/features/uploads/providers/program.js';
import { shouldFallBack } from '../src/features/uploads/screening.js';
import { SCREENING_CLAUDE_ARGS, SCREENING_CMD_UNSAFE_PATTERN, SCREENING_CODEX_NO_TOOLS_ARGS, SCREENING_CODEX_SANDBOX_ARGS, SCREENING_OUTPUT_SCHEMA, SCREENING_CODEX_ENDPOINT, SCREENING_CLAUDE_ENDPOINT } from '../src/constants/screening.js';
import { tmpDir, writePng, fakeProvider, makeUploads, addAccount, TARGET, MODEL } from './uploads-fakes.mjs';

const VERDICT = { verdict: 'clear', summary: 'fine', worstCase: 'none found', concerns: [], images: [{ image: 1, verdict: 'clear', reason: '' }] };

/**
 * A fake spawn. act(child, {file, args, options, stdin}) runs on the next
 * tick and may emit stdout/stderr and close; every start is in `starts`.
 */
function fakeSpawn(act) {
  const starts = [];
  const spawn = (file, args, options) => {
    const child = new EventEmitter();
    const start = { file, args, options, stdin: '', killed: false };
    starts.push(start);
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = Object.assign(new EventEmitter(), { end: (data) => { start.stdin += data ?? ''; } });
    child.kill = () => { start.killed = true; };
    setImmediate(() => act(child, start));
    return child;
  };
  return { spawn, starts };
}

/** A folder holding a fake program file, so resolveCommand finds it. */
function installed(name) {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, name), '');
  return dir;
}

const call = (images, o = {}) => ({ prompt: 'THE PROMPT', images, model: '', effort: 'max', schema: SCREENING_OUTPUT_SCHEMA, timeoutMs: 5000, workDir: tmpDir(), ...o });

// ------------------------------------------------------------ Claude Code

test('Claude Code: headless, no tools, nothing of the user\'s setup, the schema on one line, effort mapped, model only when set', () => {
  const args = claudeArgs({ model: '', effort: 'max', schema: SCREENING_OUTPUT_SCHEMA });
  assert.deepEqual(args.slice(0, SCREENING_CLAUDE_ARGS.length), [...SCREENING_CLAUDE_ARGS]);
  for (const flag of ['-p', '--no-session-persistence', '--strict-mcp-config', '--safe-mode', '--restricted', '--disable-slash-commands']) assert.ok(args.includes(flag), flag);
  assert.equal(args[args.indexOf('--tools') + 1], '', 'no tool at all');
  assert.equal(args[args.indexOf('--permission-mode') + 1], 'dontAsk');
  assert.equal(args[args.indexOf('--input-format') + 1], 'stream-json');
  assert.equal(args[args.indexOf('--output-format') + 1], 'stream-json');
  const schema = args[args.indexOf('--json-schema') + 1];
  assert.deepEqual(JSON.parse(schema), JSON.parse(SCREENING_OUTPUT_SCHEMA));
  assert.ok(!schema.includes('\n'), 'one line');
  assert.doesNotMatch(schema, new RegExp(SCREENING_CMD_UNSAFE_PATTERN), 'the schema can pass through an npm .cmd shim');
  assert.equal(args[args.indexOf('--effort') + 1], 'max');
  assert.ok(!args.includes('--model'), "empty model: Claude Code's own default");
  assert.ok(!args.includes('--allowedTools') && !args.includes('--dangerously-skip-permissions'));
  const minimal = claudeArgs({ model: 'opus', effort: 'minimal', schema: SCREENING_OUTPUT_SCHEMA });
  assert.equal(minimal[minimal.indexOf('--effort') + 1], 'low', 'Claude Code has no minimal');
  assert.deepEqual(minimal.slice(-2), ['--model', 'opus']);
});

// ------------------------------------------------------------------- Codex

test('Codex: exec with no tools, -m only when set, images by -i, prompt on stdin; the verdict file is read', async () => {
  const dir = tmpDir();
  const a = writePng(dir, '0-a.png');
  const { spawn, starts } = fakeSpawn((child, start) => {
    fs.writeFileSync(start.args[start.args.indexOf('-o') + 1], JSON.stringify(VERDICT));
    child.emit('close', 0);
  });
  const bin = installed('codex');
  const provider = createCodexProvider({ spawn, env: { PATH: bin, ELECTRON_RUN_AS_NODE: '1' }, platform: 'linux', now: () => 0 });
  assert.equal(provider.label, 'Codex');
  const out = await provider.judge(call([a], { model: 'gpt-5.6-luna' }));
  assert.equal(out.verdict, 'clear');
  const [start] = starts;
  assert.equal(start.file, path.join(bin, 'codex'));
  const line = start.args.join(' ');
  for (const flags of [SCREENING_CODEX_SANDBOX_ARGS, SCREENING_CODEX_NO_TOOLS_ARGS]) assert.ok(line.includes(flags.join(' ')), line);
  for (const flags of ['-s read-only', '--disable shell_tool', '--disable unified_exec', '--disable plugins', '--ignore-user-config']) assert.ok(line.includes(flags), flags);
  assert.deepEqual(start.args.slice(start.args.indexOf('-m'), start.args.indexOf('-m') + 2), ['-m', 'gpt-5.6-luna']);
  assert.deepEqual(start.args.slice(-3), ['-i', a, '-']);
  assert.equal(start.stdin, 'THE PROMPT');
  assert.equal(start.options.env.ELECTRON_RUN_AS_NODE, undefined);
  assert.ok(!codexArgs({ model: '', effort: 'max', workDir: '/w', schemaPath: '/s', outputPath: '/o', images: [] }).includes('-m'), "empty model: Codex's own default");
});

// ------------------------------------------------- fallback across engines

/** A fake provider for one engine; found: false = its program is missing. */
const engine = (name, verdictFor, { found = true } = {}) => {
  const p = fakeProvider(verdictFor);
  return Object.assign(p, { name, label: name === 'claude' ? 'Claude Code' : 'Codex', command: name, status: () => ({ found }) });
};

// -------------------------------------------------------------- the service

test('the service screens with the chosen engine, falls back to the other, and holds with the setting named when one is missing', async () => {
  const spent = engine('claude', () => { throw new Error('Claude AI usage limit reached'); });
  const codex = engine('codex', (c) => ({ ...VERDICT, images: c.images.map((_f, i) => ({ image: i + 1, verdict: 'clear', reason: '' })) }));
  const u = await makeUploads({
    deps: { screeningProviders: { claude: spent, codex } },
    values: { global: { 'screening.engine': 'claude', 'screening.model': 'opus', 'screening.fallbackEngine': 'codex', 'screening.fallbackModel': 'gpt-reserve', 'uploads.autoUpload.images': false } },
  });
  await addAccount(u);
  await u.call('upload_images', { target_studio_id: TARGET, images: [{ file: writePng(u.dataDir, 'a.png') }], model: MODEL });
  await u.feature.service.settled();
  const done = u.feature.api.get(1);
  assert.equal(spent.calls[0].model, 'opus');
  assert.equal(done.review.state, 'done');
  assert.equal(done.review.engine, 'codex');
  assert.equal(done.review.model, 'gpt-reserve');
  assert.equal(done.review.fellBackFromEngine, 'claude');
  const status = u.feature.api.list().screening;
  assert.equal(status.engine, 'claude');
  assert.equal(status.found, true);
  assert.equal(status.fallback.engine, 'codex');

  const gone = await makeUploads({
    deps: { screeningProviders: { claude: engine('claude', () => VERDICT, { found: false }), codex: engine('codex', () => VERDICT) } },
    values: { global: { 'screening.engine': 'claude', 'screening.fallbackEngine': 'codex' } },
  });
  await addAccount(gone);
  await gone.call('upload_images', { target_studio_id: TARGET, images: [{ file: writePng(gone.dataDir, 'a.png') }], model: MODEL });
  await gone.feature.service.settled();
  const held = gone.feature.api.get(1);
  assert.equal(held.state, 'pending', 'held for a person, never passed');
  assert.equal(held.review.state, 'error');
  assert.match(held.review.error, /screening\.engine/);
  assert.match(held.banners[0].text, /Claude Code is the screening engine/);
  const decision = gone.decisions().find((d) => d.action === 'hold' && d.rule === 'screening.engine');
  assert.ok(decision, 'a Decision naming the setting');
  assert.equal(gone.feature.api.list().screening.found, false);
});

test('a screening that fails, or whose prompt file is gone, lets nothing through by itself: a person decides', async () => {
  for (const [provider, values, why] of [
    [fakeProvider(() => { throw new Error('model overloaded'); }), {}, /model overloaded/],
    [fakeProvider(), { 'screening.promptFile': path.join(tmpDir(), 'gone.md') }, /prompt/i],
  ]) {
    const u = await makeUploads({ provider, values: { global: { 'uploads.autoUpload.images': true, ...values } } });
    await addAccount(u);
    await u.call('upload_images', { target_studio_id: TARGET, images: [{ file: writePng(u.dataDir, 'a.png') }], model: MODEL });
    const held = u.feature.api.get(1);
    assert.deepEqual([held.state, held.review.state], ['pending', 'error']);
    assert.match(held.review.error, why);
    assert.equal(u.roblox.calls.filter((c) => c.path === '/assets/v1/assets').length, 0);
  }
});

// ------------------------------------------- G1: nothing an agent names reaches cmd.exe

/** A Codex that is only an npm .cmd shim (so it runs through cmd.exe), answering clear for every image. */
function codexShim() {
  const shimDir = installed('codex.cmd');
  const { spawn, starts } = fakeSpawn((child, start) => {
    const line = start.args[3];
    const out = /\s-o\s("[^"]*"|\S+)/.exec(line)[1].replace(/^"|"$/g, '');
    const count = (line.match(/\s-i\s/g) || []).length;
    fs.writeFileSync(out, JSON.stringify({ ...VERDICT, images: Array.from({ length: count }, (_x, i) => ({ image: i + 1, verdict: 'clear', reason: '' })) }));
    child.emit('close', 0);
  });
  const env = { PATH: shimDir, PATHEXT: '.EXE;.CMD', ComSpec: 'C:\\Windows\\cmd.exe' };
  return { spawn, starts, provider: createCodexProvider({ spawn, env, platform: 'win32', now: () => 0 }) };
}

test('G1: hostile file names reach the cmd.exe line only as their position (0.png, 1.png); people and the model still see the names', async () => {
  const { starts, provider } = codexShim();
  const u = await makeUploads({ deps: { screeningProviders: { codex: provider, claude: provider } }, values: { global: { 'uploads.autoUpload.images': false } } });
  await addAccount(u);
  const names = ['a&calc.png', '%PATH%.png', 'x^y!z.png'];
  // A transparent one too, so the backdrop copy (screening.js) is made and named.
  const images = names.map((name, i) => ({ file: writePng(u.dataDir, name, 4, 4, () => [200, 40, 40, i === 2 ? 0 : 255]) }));
  const made = await u.call('upload_images', { target_studio_id: TARGET, images, model: MODEL });
  assert.equal(made.data.state, 'pending', JSON.stringify(made.data));
  await u.feature.service.settled();
  const request = u.feature.api.get(1);
  assert.equal(request.review.state, 'done', JSON.stringify(request.review));
  assert.equal(starts.length, 1, 'Codex ran once, through cmd.exe');
  const [start] = starts;
  assert.equal(start.file, 'C:\\Windows\\cmd.exe');
  assert.equal(start.options.windowsVerbatimArguments, true);
  const line = start.args[3];
  for (const bad of ['calc', '%PATH%', '&', '^', '!']) assert.ok(!line.includes(bad), `${bad} never reaches the command line: ${line}`);
  const shown = [...line.matchAll(/\s-i\s("[^"]*"|\S+)/g)].map((m) => path.basename(m[1].replace(/^"|"$/g, '')));
  assert.deepEqual(shown, ['0.png', '1.png', 'backdrop-3.png']);
  assert.deepEqual(request.files.map((f) => path.basename(f)), ['0.png', '1.png', '2.png'], 'snapshots are named by position');
  assert.deepEqual(request.fileLabels, names, 'the names are kept apart');
  assert.deepEqual(request.batch.map((row) => row.fileName), names, 'the card shows the real names, bled PNGs included');
  for (const name of names) assert.ok(start.stdin.includes(`: ${name}`), `the prompt (stdin) names ${name}`);
  assert.deepEqual(request.review.images.map((e) => e.label), names);
});

test('G1: a hostile model setting is refused with a clear reason and never run; a shim argument cmd.exe would act on is refused', async () => {
  const { starts, provider } = codexShim();
  await assert.rejects(provider.judge(call([], { model: 'gpt&calc' })), /'gpt&calc' is not a plain model name .*Settings \(search for screening\)/);
  await assert.rejects(provider.judge(call([], { model: '%COMSPEC%' })), /not a plain model name/);
  assert.equal(starts.length, 0, 'nothing started');
  const u = await makeUploads({ deps: { screeningProviders: { codex: provider, claude: provider } }, values: { global: { 'screening.model': 'x" & calc', 'uploads.autoUpload.images': false } } });
  await addAccount(u);
  await u.call('upload_images', { target_studio_id: TARGET, images: [{ file: writePng(u.dataDir, 'a.png') }], model: MODEL });
  await u.feature.service.settled();
  const held = u.feature.api.get(1);
  assert.equal(held.state, 'pending', 'held for a person');
  assert.match(held.review.error, /is not a plain model name/);
  assert.equal(starts.length, 0, 'never run');
  const shim = { command: 'C:\\npm\\codex.cmd', viaShell: true };
  assert.doesNotThrow(() => launchLine(shim, ['-i', 'y.png'], {}));
  for (const bad of ['x"^|y.png', 'a&b', '%PATH%', 'line\nbreak', 'tab\x1bescape', 'bang!']) assert.throws(() => launchLine(shim, ['-i', bad], {}), /cmd\.exe would act on/, JSON.stringify(bad));
});

// ------------------------------------------- Codex custom endpoint (screening.codexEndpoint)

test("Codex endpoint: none set, Codex's own sign-in (no provider args); set, its own model provider with the key only in the environment", async () => {
  const dir = tmpDir();
  const a = writePng(dir, '0-a.png');
  const { spawn, starts } = fakeSpawn((child, start) => {
    fs.writeFileSync(start.args[start.args.indexOf('-o') + 1], JSON.stringify(VERDICT));
    child.emit('close', 0);
  });
  const bin = installed('codex');
  let endpoint = null;
  const env = { PATH: bin, [SCREENING_CODEX_ENDPOINT.keyEnv]: 'FROM-THE-GATEWAY-ENV' };
  const provider = createCodexProvider({ spawn, env, platform: 'linux', now: () => 0, endpoint: async () => endpoint });

  await provider.judge(call([a]));
  assert.ok(!starts[0].args.some((x) => /model_provider/.test(x)), 'no endpoint: Codex uses its own sign-in');
  assert.equal(starts[0].options.env[SCREENING_CODEX_ENDPOINT.keyEnv], undefined, "the gateway's own environment never carries a key to Codex");

  endpoint = { url: 'https://proxy.example.com/v1', key: 'sk-secret' };
  await provider.judge(call([a]));
  const { args, options } = starts[1];
  const id = SCREENING_CODEX_ENDPOINT.providerId;
  const set = (k) => args[args.indexOf(k) - 1] === '-c';
  for (const want of [`model_provider=${id}`, `model_providers.${id}.base_url=https://proxy.example.com/v1`, `model_providers.${id}.wire_api=responses`, `model_providers.${id}.env_key=${SCREENING_CODEX_ENDPOINT.keyEnv}`]) {
    assert.ok(args.includes(want) && set(want), want);
  }
  assert.ok(!args.some((x) => x.includes('sk-secret')), 'the key is never on the command line');
  assert.equal(options.env[SCREENING_CODEX_ENDPOINT.keyEnv], 'sk-secret');
  assert.ok(args.indexOf(`model_provider=${id}`) < args.indexOf('--output-schema'), 'the provider args come before the prompt');

  endpoint = { url: 'http://localhost:8317/v1', key: null };
  await provider.judge(call([a]));
  assert.ok(!starts[2].args.some((x) => x.includes('env_key')), 'no key stored: no env_key, Codex sends none');
  assert.equal(starts[2].options.env[SCREENING_CODEX_ENDPOINT.keyEnv], undefined);
});

// ------------------------------------------- Claude Code custom endpoint (screening.claudeEndpoint)

const claudeAnswers = () => fakeSpawn((child) => {
  child.stdout.emit('data', Buffer.from(`${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '', structured_output: VERDICT })}\n`));
  child.emit('close', 0);
});

test("Claude Code endpoint: none set, the user's own sign-in (environment untouched); set, the address and key only in its environment", async () => {
  const dir = tmpDir();
  const a = writePng(dir, '0-a.png');
  const { spawn, starts } = claudeAnswers();
  let endpoint = null;
  const env = { PATH: installed('claude'), ANTHROPIC_API_KEY: 'GATEWAY-API-KEY', ANTHROPIC_BASE_URL: 'https://elsewhere.example', CLAUDE_CODE_USE_BEDROCK: '1', KEEP: 'y' };
  const provider = createClaudeProvider({ spawn, env, platform: 'linux', now: () => 0, endpoint: async () => endpoint });

  await provider.judge(call([a]));
  assert.equal(starts[0].options.env.ANTHROPIC_API_KEY, 'GATEWAY-API-KEY', 'no endpoint: nothing about Claude Code changes');
  assert.equal(starts[0].options.env[SCREENING_CLAUDE_ENDPOINT.keyEnv], undefined);

  endpoint = { url: 'https://proxy.example.com', key: 'sk-secret' };
  await provider.judge(call([a]));
  const { args, options } = starts[1];
  assert.equal(options.env[SCREENING_CLAUDE_ENDPOINT.urlEnv], 'https://proxy.example.com');
  assert.equal(options.env[SCREENING_CLAUDE_ENDPOINT.keyEnv], 'sk-secret');
  for (const gone of ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_USE_BEDROCK']) assert.equal(options.env[gone], undefined, `${gone}: only the setting and the stored key decide`);
  assert.equal(options.env.KEEP, 'y');
  assert.ok(!args.some((x) => x.includes('sk-secret') || x.includes('proxy.example.com')), 'nothing about the endpoint is on the command line');
  assert.deepEqual(args, starts[0].args, 'the same flags either way');
});

test('Claude Code endpoint: a bad address or no stored key is a local failure (no fallback) and never runs; the sign-in never goes to the address', async () => {
  for (const [custom, why] of [[{ url: 'https://x.example&calc', key: 'k' }, /screening\.claudeEndpoint/], [{ url: 'https://proxy.example.com', key: null }, /has no key.*Keys page/], [{ url: 'https://proxy.example.com', key: '  ' }, /has no key/]]) {
    const { spawn, starts } = claudeAnswers();
    const provider = createClaudeProvider({ spawn, env: { PATH: installed('claude') }, platform: 'linux', endpoint: async () => custom });
    await assert.rejects(provider.judge(call([])), (e) => /^Could not run 'claude':/.test(e.message) && why.test(e.message) && !shouldFallBack(e.message), JSON.stringify(custom));
    assert.equal(starts.length, 0);
  }
});
