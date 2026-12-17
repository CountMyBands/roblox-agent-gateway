// @ts-check
// The Codex CLI screening provider (screening.engine 'codex'; v2's only one):
// `codex exec` under the user's own Codex login (or, when the setting
// screening.codexEndpoint names one, through that endpoint with the key the
// Keys page stores: SCREENING_CODEX_ENDPOINT), with every tool that can
// start a process switched off (SCREENING_CODEX_NO_TOOLS_ARGS) and the user's
// Codex config not loaded. Tests run it with a fake spawn; it never runs with
// a real model outside the app. spawn and the environment are injectable.
// The other engine is providers/claude.js; what both share is program.js.
// v2: lib/assets/review.js resolveCommand(), codexArgs(), runChunk().
import { spawn as nodeSpawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  SCREENING_CODEX_ENDPOINT, SCREENING_CODEX_ENDPOINT_PATTERN, SCREENING_CODEX_ENDPOINT_PATTERN_TEXT,
  SCREENING_CODEX_NO_TOOLS_ARGS, SCREENING_CODEX_PATHS, SCREENING_CODEX_SANDBOX_ARGS, SCREENING_CODEX_STRIPPED_ENV, SCREENING_COMMAND,
  SCREENING_ENGINE_DEFAULT_MODEL, SCREENING_ENGINE_LABELS, SCREENING_STDERR_TAIL_CHARS,
} from '../../../constants/screening.js';
import { isModelName, launchLine, resolveCommand as findProgram, withoutEnv } from './program.js';

/** @typedef {import('../screening.js').ScreeningProvider} ScreeningProvider */

export { isModelName };

/** @param {NodeJS.ProcessEnv} env */
export const childEnv = (env) => withoutEnv(env, SCREENING_CODEX_STRIPPED_ENV);

/**
 * The -c arguments that point Codex at a custom endpoint (screening.codexEndpoint, SCREENING_CODEX_ENDPOINT): a model provider of its
 * own, its key read from SCREENING_CODEX_ENDPOINT.keyEnv when there is one. None when no endpoint is set: Codex uses its own sign-in.
 * @param {string|null|undefined} url @param {boolean} withKey
 */
export function endpointArgs(url, withKey) {
  if (!url) return [];
  const { providerId: id, providerName, wireApi, keyEnv } = SCREENING_CODEX_ENDPOINT;
  return [
    '-c', `model_provider=${id}`, '-c', `model_providers.${id}.name=${providerName}`, '-c', `model_providers.${id}.base_url=${url}`,
    '-c', `model_providers.${id}.wire_api=${wireApi}`, ...(withKey ? ['-c', `model_providers.${id}.env_key=${keyEnv}`] : []),
  ];
}

/**
 * model '' (screening.model left empty) leaves -m out, so Codex uses its own default model. endpoint: screening.codexEndpoint's address,
 * or none for Codex's own sign-in; endpointKey: whether its key is in the environment.
 * @param {{model: string, effort: string, workDir: string, schemaPath: string, outputPath: string, images: string[], endpoint?: string|null, endpointKey?: boolean}} o
 */
export function codexArgs({ model, effort, workDir, schemaPath, outputPath, images, endpoint = null, endpointKey = false }) {
  const [exec, ...sandbox] = SCREENING_CODEX_SANDBOX_ARGS;
  const args = [exec, ...sandbox, '-C', workDir, ...SCREENING_CODEX_NO_TOOLS_ARGS, ...endpointArgs(endpoint, endpointKey), ...(model ? ['-m', model] : []), '-c', `model_reasoning_effort=${effort}`, '--output-schema', schemaPath, '-o', outputPath];
  for (const image of images) args.push('-i', image);
  args.push('-'); // the prompt arrives on stdin
  return args;
}

/** Finds Codex (or another program, for tests): PATH first, then SCREENING_CODEX_PATHS. @param {string} command @param {{env: NodeJS.ProcessEnv, platform: string}} o */
export const resolveCommand = (command, { env, platform }) => findProgram(command, { env, platform, knownPaths: command === SCREENING_COMMAND ? SCREENING_CODEX_PATHS : [] });

/**
 * endpoint: read before every screening, so a change in Settings or on the Keys page applies to the next one: screening.codexEndpoint's
 * address and its stored key, or null when none is set.
 * @param {{spawn?: typeof nodeSpawn, env?: NodeJS.ProcessEnv, platform?: string, command?: string, now?: () => number, endpoint?: () => Promise<{url: string, key: string|null}|null>}} [deps]
 * @returns {ScreeningProvider}
 */
export function createCodexProvider({ spawn = nodeSpawn, env = process.env, platform = process.platform, command = SCREENING_COMMAND, now = Date.now, endpoint } = {}) {
  /** @type {{command: string, viaShell: boolean}|null|undefined} */
  let resolved;
  const find = () => (resolved === undefined ? (resolved = resolveCommand(command, { env, platform })) : resolved);
  return {
    name: 'codex',
    label: SCREENING_ENGINE_LABELS.codex,
    command,
    status: () => { const r = find(); return r ? { found: true, detail: r.command } : { found: false, detail: `${command} (NOT FOUND)` }; },
    async judge({ prompt, images, model, effort, schema, timeoutMs, workDir }) {
      if (model !== '' && !isModelName(model)) throw new Error(`Could not run '${command}': '${model}' is not a plain model name (letters, digits and . _ : / - only). Fix the screening model in Settings > Uploads & screening.`);
      const program = find();
      if (!program) throw new Error(`Could not run '${command}': not found on PATH.`);
      const custom = endpoint ? await endpoint() : null;
      const url = custom?.url?.trim() || null;
      // A wrong address is a local failure (no fallback hides it); Settings refuses one when it is saved, this catches a hand-edited file.
      if (url && !new RegExp(SCREENING_CODEX_ENDPOINT_PATTERN).test(url)) throw new Error(`Could not run '${command}': the Codex endpoint ${SCREENING_CODEX_ENDPOINT_PATTERN_TEXT}. Fix it in Settings > Uploads & screening (screening.codexEndpoint).`);
      const key = url ? custom?.key?.trim() || null : null;
      const schemaPath = path.join(workDir, 'schema.json');
      const outputPath = path.join(workDir, 'verdict.json');
      fs.writeFileSync(schemaPath, schema);
      // An empty model setting judges with the named default (SCREENING_ENGINE_DEFAULT_MODEL), never Codex's built-in one.
      const args = codexArgs({ model: model || SCREENING_ENGINE_DEFAULT_MODEL.codex, effort, workDir, schemaPath, outputPath, images, endpoint: url, endpointKey: Boolean(key) });
      return new Promise((resolve, reject) => {
        const started = now();
        const line = launchLine(program, args, env);
        // The endpoint's key only in the child's environment, never on its command line.
        const runEnv = key ? { ...childEnv(env), [SCREENING_CODEX_ENDPOINT.keyEnv]: key } : childEnv(env);
        /** @type {import('node:child_process').SpawnOptions} */
        const options = { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true, env: runEnv, windowsVerbatimArguments: line.verbatim };
        const child = spawn(line.file, line.args, options);
        let stderr = '';
        child.stderr?.on('data', (chunk) => { stderr += chunk.toString(); });
        const timer = setTimeout(() => {
          child.kill();
          reject(new Error(`Screening timed out after ${Math.round(timeoutMs / 1000)}s.`));
        }, timeoutMs);
        timer.unref?.();
        child.on('error', (error) => { clearTimeout(timer); reject(new Error(`Could not run '${program.command}': ${error.message}`)); });
        child.on('close', (code) => {
          clearTimeout(timer);
          try {
            const verdict = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
            resolve({ ...verdict, durationMs: now() - started });
          } catch {
            reject(new Error(`Screening produced no verdict (exit ${code}). ${stderr.trim().slice(-SCREENING_STDERR_TAIL_CHARS)}`));
          }
        });
        child.stdin?.on('error', () => {}); // a program that exits early closes its stdin; 'close' reports why
        child.stdin?.end(prompt);
      });
    },
  };
}
