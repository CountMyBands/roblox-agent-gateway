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
import { claudeArgs, claudeInput, createClaudeProvider, parseClaudeOutput } from '../src/features/uploads/providers/claude.js';
import { codexArgs, createCodexProvider, endpointArgs } from '../src/features/uploads/providers/codex.js';
import { launchLine, resolveCommand } from '../src/features/uploads/providers/program.js';
import { createScreeningProviders } from '../src/features/uploads/providers/index.js';
import { EngineMissing, runScreening, shouldFallBack } from '../src/features/uploads/screening.js';
import {
  SCREENING_CLAUDE_ARGS, SCREENING_CLAUDE_MAX_IMAGE_BYTES, SCREENING_CMD_UNSAFE_PATTERN, SCREENING_OUTPUT_SCHEMA,
  SCREENING_CODEX_ENDPOINT, SCREENING_CLAUDE_ENDPOINT, SCREENING_ENDPOINT_KEY_SECRETS,
} from '../src/constants/screening.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { checkValue } from '../src/rules/define.js';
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

test('Claude Code sees each image as an image block, labelled, before the prompt; nothing is on the command line but flags', async () => {
  const dir = tmpDir();
  const a = writePng(dir, '0-a.png');
  const { spawn, starts } = fakeSpawn((child) => {
    child.stdout.emit('data', Buffer.from('{"type":"system","subtype":"init","tools":[]}\n{"type":"assistant","message":{"content":[]}}\nnot json\n'));
    child.stdout.emit('data', Buffer.from(`${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '', structured_output: VERDICT })}\n`));
    child.emit('close', 0);
  });
  const bin = installed('claude');
  const env = { PATH: bin, CLAUDECODE: '1', ELECTRON_RUN_AS_NODE: '1', KEEP: 'y' };
  const provider = createClaudeProvider({ spawn, env, platform: 'linux', now: () => 0 });
  assert.equal(provider.name, 'claude');
  assert.equal(provider.label, 'Claude Code');
  assert.equal(provider.status().found, true);
  const job = call([a], { model: 'sonnet' });
  const out = await provider.judge(job);
  assert.equal(out.verdict, 'clear');
  assert.deepEqual(out.images, VERDICT.images);
  const [start] = starts;
  assert.equal(start.file, path.join(bin, 'claude'));
  assert.equal(start.options.cwd, job.workDir, 'runs in the empty scratch folder');
  assert.equal(start.options.env.CLAUDECODE, undefined);
  assert.equal(start.options.env.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(start.options.env.KEEP, 'y');
  assert.ok(!start.args.some((arg) => arg.includes('THE PROMPT') || arg.includes(a)), 'the prompt and images go on stdin');
  const lines = start.stdin.trim().split('\n');
  assert.equal(lines.length, 1, 'one message');
  const message = JSON.parse(lines[0]);
  assert.equal(message.type, 'user');
  const content = message.message.content;
  assert.deepEqual(content.map((c) => c.type), ['text', 'image', 'text']);
  assert.equal(content[0].text, 'Image 1: a.png');
  assert.equal(content[1].source.media_type, 'image/png');
  assert.equal(Buffer.from(content[1].source.data, 'base64').compare(fs.readFileSync(a)), 0);
  assert.equal(content[2].text, 'THE PROMPT');
});

test("Claude Code's answer is read robustly: structured output, JSON in the text, one JSON object; errors and silence throw", () => {
  const result = (o) => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, ...o });
  assert.equal(parseClaudeOutput(`${result({ structured_output: VERDICT })}\n`).verdict, 'clear');
  assert.equal(parseClaudeOutput(result({ result: `Here it is:\n\`\`\`json\n${JSON.stringify({ ...VERDICT, verdict: 'caution' })}\n\`\`\`` })).verdict, 'caution');
  assert.equal(parseClaudeOutput(result({ result: `Verdict: ${JSON.stringify({ ...VERDICT, verdict: 'violation' })} done` })).verdict, 'violation');
  assert.equal(parseClaudeOutput(`${JSON.stringify({ ...VERDICT })}`).verdict, 'clear', 'a bare verdict');
  const limit = () => parseClaudeOutput(result({ subtype: 'success', is_error: true, result: 'Claude AI usage limit reached' }));
  assert.throws(limit, /usage limit reached/);
  try { limit(); } catch (e) { assert.equal(shouldFallBack(e.message), true, 'usage spent: the fallback engine may answer'); }
  assert.throws(() => parseClaudeOutput(result({ subtype: 'error_max_structured_output_retries' })), /could not answer: error_max_structured_output_retries/);
  assert.throws(() => parseClaudeOutput(result({ result: 'I cannot judge this.' })), /did not follow the schema/);
  assert.throws(() => parseClaudeOutput(''), /no result/);
  assert.throws(() => parseClaudeOutput(result({ structured_output: { verdict: 'maybe' } })), /did not follow the schema/);
});

test('Claude Code times out like Codex (killed, a local failure), and an image too big for it is not sent', async () => {
  const { spawn, starts } = fakeSpawn(() => {}); // never answers
  const provider = createClaudeProvider({ spawn, env: { PATH: installed('claude') }, platform: 'linux' });
  const dir = tmpDir();
  await assert.rejects(provider.judge(call([writePng(dir, '0-a.png')], { timeoutMs: 20 })), (e) => /timed out after/.test(e.message) && !shouldFallBack(e.message));
  assert.equal(starts[0].killed, true);
  const big = path.join(dir, '1-huge.png');
  fs.writeFileSync(big, Buffer.alloc(SCREENING_CLAUDE_MAX_IMAGE_BYTES + 1));
  await assert.rejects(provider.judge(call([big])), (e) => /huge\.png/.test(e.message) && shouldFallBack(e.message));
  assert.equal(starts.length, 1, 'nothing started for the big one');
  assert.throws(() => claudeInput('p', [path.join(dir, 'x.bmp')]), /not an image type/);
});

test('Claude Code that exits without an answer says why, with the end of its error output', async () => {
  const { spawn } = fakeSpawn((child) => { child.stderr.emit('data', Buffer.from('error: unknown option')); child.emit('close', 1); });
  const provider = createClaudeProvider({ spawn, env: { PATH: installed('claude') }, platform: 'linux' });
  await assert.rejects(provider.judge(call([])), /no result\. \(exit 1\) error: unknown option|no result.*exit 1.*unknown option/);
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
  assert.equal(start.args[0], 'exec');
  assert.deepEqual(start.args.slice(start.args.indexOf('-m'), start.args.indexOf('-m') + 2), ['-m', 'gpt-5.6-luna']);
  assert.deepEqual(start.args.slice(-3), ['-i', a, '-']);
  assert.equal(start.stdin, 'THE PROMPT');
  assert.equal(start.options.env.ELECTRON_RUN_AS_NODE, undefined);
  assert.ok(!codexArgs({ model: '', effort: 'max', workDir: '/w', schemaPath: '/s', outputPath: '/o', images: [] }).includes('-m'), "empty model: Codex's own default");
});

// --------------------------------------------------------- finding programs

test('programs: PATH first, then the installer\'s folders; an npm .cmd shim runs through cmd.exe with the line quoted once', () => {
  const home = tmpDir();
  fs.mkdirSync(path.join(home, '.local', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(home, '.local', 'bin', 'claude'), '');
  const known = ['%HOME%/.local/bin/claude', '%NOT_SET_ANYWHERE%/claude'];
  assert.equal(path.resolve(resolveCommand('claude', { env: { PATH: '', HOME: home }, platform: 'linux', knownPaths: known })?.command ?? ''), path.join(home, '.local', 'bin', 'claude'), 'found in ~/.local/bin off PATH');
  assert.equal(resolveCommand('claude', { env: { PATH: '' }, platform: 'linux', knownPaths: known }), null, 'an unset variable is skipped');
  const shimDir = installed('claude.cmd');
  const shim = resolveCommand('claude', { env: { PATH: shimDir, PATHEXT: '.EXE;.CMD' }, platform: 'win32' });
  assert.equal(shim?.viaShell, true);
  const line = launchLine(shim, ['-p', '--tools', '', '--json-schema', '{"a":"b c"}'], { ComSpec: 'C:\\Windows\\cmd.exe' });
  assert.equal(line.file, 'C:\\Windows\\cmd.exe');
  assert.equal(line.verbatim, true);
  assert.deepEqual(line.args.slice(0, 3), ['/d', '/s', '/c']);
  assert.equal(line.args[3], `"${shim.command} -p --tools "" --json-schema "{\\"a\\":\\"b c\\"}""`);
  assert.throws(() => launchLine(shim, ['x & del'], {}), /cmd\.exe would act on/);
  assert.deepEqual(launchLine({ command: '/bin/claude', viaShell: false }, ['a'], {}), { file: '/bin/claude', args: ['a'], verbatim: false });
  const both = createScreeningProviders({ env: { PATH: '' }, platform: 'linux' });
  assert.deepEqual(Object.keys(both).sort(), ['claude', 'codex']);
});

// ------------------------------------------------- fallback across engines

/** A fake provider for one engine; found: false = its program is missing. */
const engine = (name, verdictFor, { found = true } = {}) => {
  const p = fakeProvider(verdictFor);
  return Object.assign(p, { name, label: name === 'claude' ? 'Claude Code' : 'Codex', command: name, status: () => ({ found }) });
};

test('the fallback may be the other engine, used exactly when the first fails for a reason it might not share', async () => {
  const request = { type: 'Images', files: [writePng(tmpDir(), '0-a.png')] };
  const base = { template: '{{MEDIA}}', standards: 'S', effort: 'max' };
  const spent = () => { throw new Error('Claude Code could not answer: Claude AI usage limit reached'); };
  const claude = engine('claude', spent);
  const codex = engine('codex', () => VERDICT);
  const out = await runScreening(request, { ...base, provider: claude, model: 'opus', engine: 'claude', fallback: { provider: codex, model: 'gpt-reserve', engine: 'codex' } });
  assert.equal(out.engine, 'codex');
  assert.equal(out.provider, 'codex');
  assert.equal(out.model, 'gpt-reserve');
  assert.equal(out.fellBackFrom, 'opus');
  assert.equal(out.fellBackFromEngine, 'claude');
  assert.equal(codex.calls[0].model, 'gpt-reserve');
  // No fallback for a local failure, or for the very same engine and model.
  const slow = engine('claude', () => { throw new Error('Screening timed out after 600s.'); });
  const unused = engine('codex', () => VERDICT);
  await assert.rejects(runScreening(request, { ...base, provider: slow, model: '', engine: 'claude', fallback: { provider: unused, model: '', engine: 'codex' } }), /timed out/);
  assert.equal(unused.calls.length, 0);
  const same = engine('claude', spent);
  await assert.rejects(runScreening(request, { ...base, provider: same, model: 'opus', engine: 'claude', fallback: { provider: same, model: 'opus', engine: 'claude' } }), /usage limit/);
  assert.equal(same.calls.length, 1);
  // Both fail: one message naming both.
  const down = engine('codex', () => { throw new Error('quota exceeded'); });
  await assert.rejects(runScreening(request, { ...base, provider: engine('claude', spent), model: '', engine: 'claude', fallback: { provider: down, model: '', engine: 'codex' } }),
    /Claude Code \(its default model\) could not run .* and Codex \(its default model\) could not either: quota exceeded/);
});

test('a missing program holds the request: a local failure naming the setting that chose it, never a silent pass or a fallback', async () => {
  const request = { type: 'Images', files: [writePng(tmpDir(), '0-a.png')] };
  const base = { template: '{{MEDIA}}', standards: 'S', effort: 'max' };
  const missing = engine('claude', () => VERDICT, { found: false });
  const codex = engine('codex', () => VERDICT);
  await assert.rejects(runScreening(request, { ...base, provider: missing, model: '', engine: 'claude', setting: 'screening.engine', fallback: { provider: codex, model: '', engine: 'codex' } }), (e) => {
    assert.ok(e instanceof EngineMissing);
    assert.equal(e.setting, 'screening.engine');
    assert.match(e.message, /Could not run 'claude': not found on PATH\. Claude Code is the screening engine chosen in Settings \(search for screening\) \(screening\.engine\)/);
    assert.equal(shouldFallBack(e.message), false);
    return true;
  });
  assert.equal(missing.calls.length, 0, 'never asked');
  assert.equal(codex.calls.length, 0, 'no fallback hides a wrong setting');
  // A missing fallback program names the fallback setting.
  const spent = engine('codex', () => { throw new Error('usage limit'); });
  await assert.rejects(runScreening(request, { ...base, provider: spent, model: '', engine: 'codex', fallback: { provider: engine('claude', () => VERDICT, { found: false }), model: '', engine: 'claude' } }),
    (e) => e instanceof EngineMissing && e.setting === 'screening.fallbackEngine' && /screening\.fallbackEngine/.test(e.message));
  // The real providers say the same when nothing is installed.
  const real = createScreeningProviders({ env: { PATH: '' }, platform: 'linux', spawn: () => { throw new Error('must not spawn'); } });
  for (const [name, provider] of Object.entries(real)) {
    assert.equal(provider.status().found, false);
    await assert.rejects(runScreening(request, { ...base, provider, model: '', engine: name, setting: 'screening.engine' }), (e) => e instanceof EngineMissing && e.message.includes(`'${name}'`));
  }
});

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
  const env = { PATH: shimDir, PATHEXT: '.EXE;.CMD', ComSpec: 'C:\Windows\cmd.exe' };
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
  assert.equal(start.file, 'C:\Windows\cmd.exe');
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
  const shim = { command: 'C:\npm\codex.cmd', viaShell: true };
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

test('Codex endpoint: an address Settings would refuse is a local failure (no fallback) and never runs', async () => {
  const { spawn, starts } = fakeSpawn(() => {});
  const provider = createCodexProvider({ spawn, env: { PATH: installed('codex') }, platform: 'linux', endpoint: async () => ({ url: 'https://x.example/v1&calc', key: 'k' }) });
  await assert.rejects(provider.judge(call([])), (e) => /^Could not run 'codex':.*screening\.codexEndpoint/.test(e.message) && !shouldFallBack(e.message));
  assert.equal(starts.length, 0);
  assert.deepEqual(endpointArgs('', true), [], 'empty: nothing');
});

test('Codex endpoint setting: empty or an http(s) address; anything else is refused when it is saved', () => {
  const rule = createRegistry().def('screening.codexEndpoint');
  assert.equal(rule.default, '');
  assert.equal(rule.safetyRail, true, "agents' settings_update can't point screening somewhere else");
  for (const ok of ['', '  ', 'https://proxy.example.com/v1', 'http://localhost:8317/v1']) assert.equal(checkValue(rule.type, ok), null, ok);
  for (const bad of ['proxy.example.com', 'ftp://x/v1', 'https://x/v1 y', 'https://x/v1&calc', 'https://x/"v1']) assert.ok(checkValue(rule.type, bad), bad);
});

test('the service reads the endpoint and its stored key before each screening', async () => {
  const bin = installed('codex');
  fs.writeFileSync(path.join(bin, 'codex.exe'), '');
  const { spawn, starts } = fakeSpawn((child, start) => {
    const count = start.args.filter((x) => x === '-i').length;
    fs.writeFileSync(start.args[start.args.indexOf('-o') + 1], JSON.stringify({ ...VERDICT, images: Array.from({ length: count }, (_x, i) => ({ image: i + 1, verdict: 'clear', reason: '' })) }));
    child.emit('close', 0);
  });
  const u = await makeUploads({
    deps: { screeningProvider: undefined, spawn, env: { PATH: bin, PATHEXT: '.EXE' } },
    values: { global: { 'screening.engine': 'codex', 'screening.codexEndpoint': 'https://proxy.example.com/v1', 'uploads.autoUpload.images': false } },
  });
  await u.secrets.set(SCREENING_ENDPOINT_KEY_SECRETS.codex, 'sk-stored');
  await addAccount(u);
  await u.call('upload_images', { target_studio_id: TARGET, images: [{ file: writePng(u.dataDir, 'a.png') }], model: MODEL });
  await u.feature.service.settled();
  assert.equal(u.feature.api.get(1).review.state, 'done');
  assert.ok(starts[0].args.includes(`model_providers.${SCREENING_CODEX_ENDPOINT.providerId}.base_url=https://proxy.example.com/v1`));
  assert.equal(starts[0].options.env[SCREENING_CODEX_ENDPOINT.keyEnv], 'sk-stored');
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

test('Claude Code endpoint setting: empty or an http(s) address, a safety rail, beside the Codex one', () => {
  const rule = createRegistry().def('screening.claudeEndpoint');
  assert.equal(rule.default, '');
  assert.equal(rule.safetyRail, true, "agents' settings_update can't point screening somewhere else");
  for (const ok of ['', 'https://proxy.example.com', 'http://localhost:8317']) assert.equal(checkValue(rule.type, ok), null, ok);
  for (const bad of ['proxy.example.com', 'https://x y', 'https://x&calc']) assert.match(checkValue(rule.type, bad) ?? '', /https:\/\/proxy\.example\.com \(/, bad);
});

test('the service gives each engine its own endpoint and key', async () => {
  const bin = installed('claude');
  fs.writeFileSync(path.join(bin, 'claude.exe'), '');
  const { spawn, starts } = fakeSpawn((child, start) => {
    const count = (start.stdin ?? '').split('"type":"image"').length - 1;
    child.stdout.emit('data', Buffer.from(`${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '', structured_output: { ...VERDICT, images: Array.from({ length: Math.max(count, 1) }, (_x, i) => ({ image: i + 1, verdict: 'clear', reason: '' })) } })}\n`));
    child.emit('close', 0);
  });
  const u = await makeUploads({
    deps: { screeningProvider: undefined, spawn, env: { PATH: bin, PATHEXT: '.EXE' } },
    values: { global: { 'screening.engine': 'claude', 'screening.claudeEndpoint': 'https://anthropic-proxy.example.com', 'screening.codexEndpoint': 'https://openai-proxy.example.com/v1', 'uploads.autoUpload.images': false } },
  });
  await u.secrets.set(SCREENING_ENDPOINT_KEY_SECRETS.claude, 'sk-claude');
  await u.secrets.set(SCREENING_ENDPOINT_KEY_SECRETS.codex, 'sk-codex');
  await addAccount(u);
  await u.call('upload_images', { target_studio_id: TARGET, images: [{ file: writePng(u.dataDir, 'a.png') }], model: MODEL });
  await u.feature.service.settled();
  assert.equal(u.feature.api.get(1).review.state, 'done', JSON.stringify(u.feature.api.get(1).review));
  assert.equal(starts[0].options.env[SCREENING_CLAUDE_ENDPOINT.urlEnv], 'https://anthropic-proxy.example.com');
  assert.equal(starts[0].options.env[SCREENING_CLAUDE_ENDPOINT.keyEnv], 'sk-claude');
});

// ------------------------------------------- Custom screening prompt file (screening.promptFile)

test('screening.promptFile uses the default prompt by default, reads a custom prompt file when set, and holds uploads when the selected prompt is unreadable', async () => {
  const dir = tmpDir();
  const customFile = path.join(dir, 'strict-prompt.md');
  fs.writeFileSync(customFile, 'CUSTOM_RULE_MARKER: flag every barcode and receipt address.');

  // 1. Custom prompt file reaches the screening provider (and appends standards & media automatically).
  const codex = engine('codex', () => VERDICT);
  const fallback = engine('claude', () => VERDICT);
  const u = await makeUploads({
    deps: { screeningProviders: { codex, claude: fallback } },
    values: { global: { 'screening.engine': 'codex', 'screening.fallbackEngine': 'claude', 'screening.promptFile': customFile, 'uploads.autoUpload.images': false } },
  });
  await addAccount(u);
  assert.equal(u.feature.api.list().screening.prompt.ok, true);
  assert.equal(u.feature.api.list().screening.prompt.isDefault, false);
  await u.call('upload_images', { target_studio_id: TARGET, images: [{ file: writePng(u.dataDir, 'a.png') }], model: MODEL });
  await u.feature.service.settled();
  assert.equal(u.feature.api.get(1).review.state, 'done');
  assert.match(codex.calls[0].prompt, /CUSTOM_RULE_MARKER/);
  assert.match(codex.calls[0].prompt, /Image 1: a\.png/);

  // 2. If the custom prompt file is later removed, screening refuses to run (no fallback, never auto-approves) and holds for a person.
  fs.unlinkSync(customFile);
  assert.equal(u.feature.api.list().screening.prompt.ok, false);
  const u2 = await makeUploads({
    deps: { screeningProviders: { codex: engine('codex', () => VERDICT), claude: engine('claude', () => VERDICT) } },
    values: { global: { 'screening.engine': 'codex', 'screening.fallbackEngine': 'claude', 'screening.promptFile': customFile, 'uploads.autoUpload.images': true } },
  });
  await addAccount(u2);
  await u2.call('upload_images', { target_studio_id: TARGET, images: [{ file: writePng(u2.dataDir, 'b.png') }], model: MODEL });
  await u2.feature.service.settled();
  const held = u2.feature.api.get(1);
  assert.equal(held.state, 'pending', 'held for a person, never auto-approved without a readable prompt');
  assert.equal(held.review.state, 'error');
  assert.match(held.review.error, /Could not read screening prompt file/);
  assert.match(held.banners[0].text, /screening\.promptFile/);
  const decision = u2.decisions().find((d) => d.action === 'hold' && d.rule === 'screening.promptFile');
  assert.ok(decision, 'a hold Decision naming screening.promptFile');
});
