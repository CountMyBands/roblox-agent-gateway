// @ts-check
// The Claude Code screening provider (screening.engine 'claude'): `claude -p`
// under the user's own Claude login, headless, with no tools at all and none
// of the user's MCP servers, plugins, hooks, CLAUDE.md or settings files
// (SCREENING_CLAUDE_ARGS). The prompt and the images go in as ONE stream-json
// user message on stdin, each image as a base64 image block labelled "Image
// n: <name>" (so the model sees them without any tool, and nothing is put on
// the command line but flags and the answer schema); the verdict comes back
// as the stream's last `result` line, validated against the schema
// (--json-schema). Tests run it with a fake spawn; it never runs with a real
// model outside the app. spawn and the environment are injectable. When
// screening.claudeEndpoint names an Anthropic-compatible address, Claude Code
// judges through it with the key the Keys page stores (SCREENING_CLAUDE_ENDPOINT),
// both in its environment only; empty, it uses the user's own Claude login.
import { spawn as nodeSpawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  SCREENING_CLAUDE_ARGS, SCREENING_CLAUDE_COMMAND, SCREENING_CLAUDE_ENDPOINT, SCREENING_CLAUDE_ENDPOINT_PATTERN_TEXT, SCREENING_ENDPOINT_PATTERN, SCREENING_CLAUDE_EFFORTS, SCREENING_CLAUDE_MAX_IMAGE_BYTES, SCREENING_CLAUDE_MEDIA_TYPES,
  SCREENING_CLAUDE_PATHS, SCREENING_CLAUDE_STDOUT_KEEP_CHARS, SCREENING_CLAUDE_STRIPPED_ENV, SCREENING_ENGINE_DEFAULT_MODEL, SCREENING_ENGINE_LABELS, SCREENING_STDERR_TAIL_CHARS,
} from '../../../constants/screening.js';
import { imageLabel } from '../screening.js';
import { isModelName, launchLine, resolveCommand, withoutEnv } from './program.js';

/** @typedef {import('../screening.js').ScreeningProvider} ScreeningProvider */
/** @typedef {import('../screening.js').RawVerdict} RawVerdict */

const VERDICTS = new Set(['clear', 'caution', 'violation']);

/** @param {NodeJS.ProcessEnv} env */
export const claudeEnv = (env) => withoutEnv(env, SCREENING_CLAUDE_STRIPPED_ENV);

/**
 * Claude Code's environment for a custom endpoint (screening.claudeEndpoint): the gateway's own Anthropic variables removed
 * (SCREENING_CLAUDE_ENDPOINT.clearedEnv), then the address and its key. With no endpoint, claudeEnv alone (the user's own login).
 * @param {NodeJS.ProcessEnv} env @param {{url: string, key: string}|null} endpoint
 */
export function claudeRunEnv(env, endpoint) {
  const base = claudeEnv(env);
  if (!endpoint) return base;
  return { ...withoutEnv(base, SCREENING_CLAUDE_ENDPOINT.clearedEnv), [SCREENING_CLAUDE_ENDPOINT.urlEnv]: endpoint.url, [SCREENING_CLAUDE_ENDPOINT.keyEnv]: endpoint.key };
}

/**
 * The command line: SCREENING_CLAUDE_ARGS, the answer schema (one line), the
 * effort, and --model unless model is '' (Claude Code's own default model).
 * @param {{model: string, effort: string, schema: string}} o
 */
export function claudeArgs({ model, effort, schema }) {
  const level = /** @type {Record<string, string>} */ (SCREENING_CLAUDE_EFFORTS)[effort] ?? effort;
  return [...SCREENING_CLAUDE_ARGS, '--json-schema', JSON.stringify(JSON.parse(schema)), '--effort', level, ...(model ? ['--model', model] : [])];
}

/**
 * The one stream-json line on stdin: for each image its label and the image,
 * then the prompt. Throws (not a local failure: the other engine may take it)
 * for an image Claude would refuse. labels: each image's name (the files
 * themselves are named by position only).
 * @param {string} prompt @param {string[]} images @param {string[]} [labels]
 */
export function claudeInput(prompt, images, labels = []) {
  /** @type {*[]} */
  const content = [];
  for (const [index, file] of images.entries()) {
    const label = labels[index] || imageLabel(file);
    const type = /** @type {Record<string, string>} */ (SCREENING_CLAUDE_MEDIA_TYPES)[path.extname(file).toLowerCase()];
    if (!type) throw new Error(`Claude Code is not shown ${label}: not an image type it takes.`);
    const data = fs.readFileSync(file);
    if (data.length > SCREENING_CLAUDE_MAX_IMAGE_BYTES) {
      throw new Error(`Claude Code is not shown ${label}: ${(data.length / 1e6).toFixed(1)} MB, over the ${SCREENING_CLAUDE_MAX_IMAGE_BYTES / 1e6} MB an image may be.`); // not-a-rule: bytes to MB for the message
    }
    content.push({ type: 'text', text: `Image ${index + 1}: ${label}` });
    content.push({ type: 'image', source: { type: 'base64', media_type: type, data: data.toString('base64') } });
  }
  content.push({ type: 'text', text: prompt });
  return `${JSON.stringify({ type: 'user', session_id: '', parent_tool_use_id: null, message: { role: 'user', content } })}\n`;
}

/** A verdict object, or null. @param {*} value @returns {RawVerdict|null} */
const asVerdict = (value) => (value && typeof value === 'object' && !Array.isArray(value) && VERDICTS.has(value.verdict) ? value : null);

/** A verdict from free text: the whole text, a fenced block, or the outermost {...}. @param {*} text @returns {RawVerdict|null} */
export function verdictFromText(text) {
  if (typeof text !== 'string') return null;
  const tries = [text.trim()];
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  if (fenced) tries.push(fenced[1].trim());
  const first = text.indexOf('{'); const last = text.lastIndexOf('}');
  if (first >= 0 && last > first) tries.push(text.slice(first, last + 1));
  for (const attempt of tries) {
    try { const verdict = asVerdict(JSON.parse(attempt)); if (verdict) return verdict; } catch { /* the next way */ }
  }
  return null;
}

/**
 * Claude Code's stream-json output read back: the last `result` line. Its
 * structured_output (the schema's shape) wins; else the result text is
 * parsed. An error result throws its own words (usage spent, model refused:
 * not local, so the fallback engine may answer).
 * @param {string} stdout @returns {RawVerdict}
 */
export function parseClaudeOutput(stdout) {
  /** @type {*} */
  let result = null;
  for (const line of String(stdout).split(/\r?\n/)) {
    const text = line.trim();
    if (!text.startsWith('{')) continue;
    try { const event = JSON.parse(text); if (event && event.type === 'result') result = event; } catch { /* a partial or foreign line */ }
  }
  if (!result) {
    // Not a stream after all (an older Claude Code printing one JSON object, or plain text).
    const single = verdictFromText(stdout);
    if (single) return single;
    throw new Error('Screening produced no verdict: Claude Code gave no result.');
  }
  if (result.is_error || (result.subtype && result.subtype !== 'success')) {
    const why = [typeof result.result === 'string' ? result.result : '', ...(Array.isArray(result.errors) ? result.errors.map(String) : [])].filter(Boolean).join(' ').trim();
    throw new Error(`Claude Code could not answer: ${why || result.subtype || 'error'}`);
  }
  const verdict = asVerdict(result.structured_output) ?? verdictFromText(result.result);
  if (!verdict) throw new Error('Screening produced no verdict: Claude Code\'s answer did not follow the schema.');
  return verdict;
}

/**
 * endpoint: read before every screening, so a change in Settings or on the Keys page applies to the next one: screening.claudeEndpoint's
 * address and its stored key, or null when none is set.
 * @param {{spawn?: typeof nodeSpawn, env?: NodeJS.ProcessEnv, platform?: string, command?: string, now?: () => number, endpoint?: () => Promise<{url: string, key: string|null}|null>}} [deps]
 * @returns {ScreeningProvider}
 */
export function createClaudeProvider({ spawn = nodeSpawn, env = process.env, platform = process.platform, command = SCREENING_CLAUDE_COMMAND, now = Date.now, endpoint } = {}) {
  /** @type {{command: string, viaShell: boolean}|null|undefined} */
  let resolved;
  const find = () => (resolved === undefined ? (resolved = resolveCommand(command, { env, platform, knownPaths: command === SCREENING_CLAUDE_COMMAND ? SCREENING_CLAUDE_PATHS : [] })) : resolved);
  return {
    name: 'claude',
    label: SCREENING_ENGINE_LABELS.claude,
    command,
    status: () => { const r = find(); return r ? { found: true, detail: r.command } : { found: false, detail: `${command} (NOT FOUND)` }; },
    async judge({ prompt, images, labels, model, effort, schema, timeoutMs, workDir }) {
      if (model !== '' && !isModelName(model)) throw new Error(`Could not run '${command}': '${model}' is not a plain model name (letters, digits and . _ : / - only). Fix the screening model in Settings (search for screening).`);
      const program = find();
      if (!program) throw new Error(`Could not run '${command}': not found on PATH.`);
      const custom = endpoint ? await endpoint() : null;
      const url = custom?.url?.trim() || null;
      const key = url ? custom?.key?.trim() || null : null;
      // A wrong address or a missing key is a local failure (no fallback hides it). Without a key Claude Code would send the user's own sign-in to the address.
      if (url && !new RegExp(SCREENING_ENDPOINT_PATTERN).test(url)) throw new Error(`Could not run '${command}': the Claude Code endpoint ${SCREENING_CLAUDE_ENDPOINT_PATTERN_TEXT}. Fix it in Settings (search for screening) (screening.claudeEndpoint).`);
      if (url && !key) throw new Error(`Could not run '${command}': the Claude Code endpoint has no key. Set it on the Keys page, or empty screening.claudeEndpoint in Settings (search for screening) to use your Claude sign-in.`);
      const input = claudeInput(prompt, images, labels);
      // An empty model setting judges with the named default (SCREENING_ENGINE_DEFAULT_MODEL), never Claude Code's own.
      const args = claudeArgs({ model: model || SCREENING_ENGINE_DEFAULT_MODEL.claude, effort, schema });
      return new Promise((resolve, reject) => {
        const started = now();
        const line = launchLine(program, args, env);
        /** @type {import('node:child_process').SpawnOptions} */
        const options = { cwd: workDir, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: claudeRunEnv(env, url && key ? { url, key } : null), windowsVerbatimArguments: line.verbatim };
        const child = spawn(line.file, line.args, options);
        let stdout = '';
        let stderr = '';
        child.stdout?.on('data', (chunk) => {
          stdout += chunk.toString();
          if (stdout.length > SCREENING_CLAUDE_STDOUT_KEEP_CHARS) stdout = stdout.slice(-SCREENING_CLAUDE_STDOUT_KEEP_CHARS);
        });
        child.stderr?.on('data', (chunk) => { stderr = (stderr + chunk.toString()).slice(-SCREENING_STDERR_TAIL_CHARS); });
        let settled = false;
        const finish = (/** @type {() => void} */ act) => { if (!settled) { settled = true; clearTimeout(timer); act(); } };
        const timer = setTimeout(() => {
          child.kill();
          finish(() => reject(new Error(`Screening timed out after ${Math.round(timeoutMs / 1000)}s.`)));
        }, timeoutMs);
        timer.unref?.();
        child.on('error', (error) => finish(() => reject(new Error(`Could not run '${program.command}': ${error.message}`))));
        child.on('close', (code) => finish(() => {
          try {
            resolve({ ...parseClaudeOutput(stdout), durationMs: now() - started });
          } catch (error) {
            const tail = stderr.trim();
            reject(new Error(`${/** @type {Error} */ (error).message}${code ? ` (exit ${code})` : ''}${tail ? ` ${tail}` : ''}`));
          }
        }));
        child.stdin?.on('error', () => {}); // a program that exits early closes its stdin; 'close' reports why
        child.stdin?.end(input);
      });
    },
  };
}
