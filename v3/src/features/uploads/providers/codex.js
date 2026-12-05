// @ts-check
// The Codex CLI screening provider (screening.engine 'codex'; v2's only one):
// `codex exec` under the user's own Codex login, with every tool that can
// start a process switched off (SCREENING_CODEX_NO_TOOLS_ARGS) and the user's
// Codex config not loaded. Tests run it with a fake spawn; it never runs with
// a real model outside the app. spawn and the environment are injectable.
// The other engine is providers/claude.js; what both share is program.js.
// v2: lib/assets/review.js resolveCommand(), codexArgs(), runChunk().
import { spawn as nodeSpawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  SCREENING_CODEX_NO_TOOLS_ARGS, SCREENING_CODEX_PATHS, SCREENING_CODEX_SANDBOX_ARGS, SCREENING_CODEX_STRIPPED_ENV, SCREENING_COMMAND,
  SCREENING_ENGINE_DEFAULT_MODEL, SCREENING_ENGINE_LABELS, SCREENING_STDERR_TAIL_CHARS,
} from '../../../constants/screening.js';
import { isModelName, launchLine, resolveCommand as findProgram, withoutEnv } from './program.js';

/** @typedef {import('../screening.js').ScreeningProvider} ScreeningProvider */

export { isModelName };

/** @param {NodeJS.ProcessEnv} env */
export const childEnv = (env) => withoutEnv(env, SCREENING_CODEX_STRIPPED_ENV);

/** model '' (screening.model left empty) leaves -m out, so Codex uses its own default model. @param {{model: string, effort: string, workDir: string, schemaPath: string, outputPath: string, images: string[]}} o */
export function codexArgs({ model, effort, workDir, schemaPath, outputPath, images }) {
  const [exec, ...sandbox] = SCREENING_CODEX_SANDBOX_ARGS;
  const args = [exec, ...sandbox, '-C', workDir, ...SCREENING_CODEX_NO_TOOLS_ARGS, ...(model ? ['-m', model] : []), '-c', `model_reasoning_effort=${effort}`, '--output-schema', schemaPath, '-o', outputPath];
  for (const image of images) args.push('-i', image);
  args.push('-'); // the prompt arrives on stdin
  return args;
}

/** Finds Codex (or another program, for tests): PATH first, then SCREENING_CODEX_PATHS. @param {string} command @param {{env: NodeJS.ProcessEnv, platform: string}} o */
export const resolveCommand = (command, { env, platform }) => findProgram(command, { env, platform, knownPaths: command === SCREENING_COMMAND ? SCREENING_CODEX_PATHS : [] });

/**
 * @param {{spawn?: typeof nodeSpawn, env?: NodeJS.ProcessEnv, platform?: string, command?: string, now?: () => number}} [deps]
 * @returns {ScreeningProvider}
 */
export function createCodexProvider({ spawn = nodeSpawn, env = process.env, platform = process.platform, command = SCREENING_COMMAND, now = Date.now } = {}) {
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
      const schemaPath = path.join(workDir, 'schema.json');
      const outputPath = path.join(workDir, 'verdict.json');
      fs.writeFileSync(schemaPath, schema);
      // An empty model setting judges with the named default (SCREENING_ENGINE_DEFAULT_MODEL), never Codex's built-in one.
      const args = codexArgs({ model: model || SCREENING_ENGINE_DEFAULT_MODEL.codex, effort, workDir, schemaPath, outputPath, images });
      return new Promise((resolve, reject) => {
        const started = now();
        const line = launchLine(program, args, env);
        /** @type {import('node:child_process').SpawnOptions} */
        const options = { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true, env: childEnv(env), windowsVerbatimArguments: line.verbatim };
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
