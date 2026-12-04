// @ts-check
// The Codex CLI screening provider, v2's only one: `codex exec` under the
// user's own Codex login, with every tool that can start a process switched
// off (SCREENING_CODEX_NO_TOOLS_ARGS) and the user's Codex config not loaded.
// Not exercised by the tests (they use a fake provider), and never run with a
// real model outside the app. spawn and the environment are injectable.
// v2: lib/assets/review.js resolveCommand(), codexArgs(), runChunk().
import { spawn as nodeSpawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  SCREENING_CODEX_NO_TOOLS_ARGS, SCREENING_CODEX_PATHS, SCREENING_CODEX_SANDBOX_ARGS, SCREENING_CODEX_STRIPPED_ENV, SCREENING_COMMAND,
  SCREENING_MODEL_NAME_PATTERN, SCREENING_STDERR_TAIL_CHARS,
} from '../../../constants/screening.js';

/** @typedef {import('../screening.js').ScreeningProvider} ScreeningProvider */

const MODEL_NAME = new RegExp(SCREENING_MODEL_NAME_PATTERN);

/** A model name goes onto a command line that can pass through cmd.exe. @param {*} value */
export const isModelName = (value) => typeof value === 'string' && MODEL_NAME.test(value);

/** @param {NodeJS.ProcessEnv} env */
export function childEnv(env) {
  const out = { ...env };
  for (const key of SCREENING_CODEX_STRIPPED_ENV) delete out[key];
  return out;
}

/** model '' (screening.model left empty) leaves -m out, so Codex uses its own default model. @param {{model: string, effort: string, workDir: string, schemaPath: string, outputPath: string, images: string[]}} o */
export function codexArgs({ model, effort, workDir, schemaPath, outputPath, images }) {
  const [exec, ...sandbox] = SCREENING_CODEX_SANDBOX_ARGS;
  const args = [exec, ...sandbox, '-C', workDir, ...SCREENING_CODEX_NO_TOOLS_ARGS, ...(model ? ['-m', model] : []), '-c', `model_reasoning_effort=${effort}`, '--output-schema', schemaPath, '-o', outputPath];
  for (const image of images) args.push('-i', image);
  args.push('-'); // the prompt arrives on stdin
  return args;
}

/**
 * Finds the program. Windows will not spawn the .cmd shim on PATH, so a real
 * executable is preferred and the shim runs through cmd.exe only as a last resort.
 * @param {string} command @param {{env: NodeJS.ProcessEnv, platform: string}} o
 * @returns {{command: string, viaShell: boolean}|null}
 */
export function resolveCommand(command, { env, platform }) {
  const direct = (/** @type {string} */ file) => { try { return fs.statSync(file).isFile() ? file : null; } catch { return null; } };
  let found = null;
  if (command.includes('/') || command.includes('\\')) found = direct(command);
  else if (platform !== 'win32') {
    for (const dir of (env.PATH || '').split(path.delimiter)) { found = direct(path.join(dir, command)); if (found) break; }
  } else {
    const all = (env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
    const extensions = (env.PATHEXT || '.EXE;.CMD;.BAT').split(';').filter(Boolean);
    // A stale package-local shim in node_modules/.bin must not shadow the installed CLI.
    const local = (/** @type {string} */ dir) => /[\\/]node_modules[\\/]\.bin[\\/]?$/i.test(dir);
    for (const dir of [...all.filter((d) => !local(d)), ...all.filter(local)]) {
      for (const extension of extensions) {
        found = direct(path.join(dir, command + extension.toLowerCase())) || direct(path.join(dir, command + extension));
        if (found) break;
      }
      if (found) break;
    }
    if (!found && command === SCREENING_COMMAND) {
      for (const candidate of SCREENING_CODEX_PATHS) {
        found = direct(candidate.replace(/%(\w+)%/g, (_m, name) => env[name] || ''));
        if (found) break;
      }
    }
  }
  return found ? { command: found, viaShell: /\.(cmd|bat)$/i.test(found) } : null;
}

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
    status: () => { const r = find(); return r ? { found: true, detail: r.command } : { found: false, detail: `${command} (NOT FOUND)` }; },
    async judge({ prompt, images, model, effort, schema, timeoutMs, workDir }) {
      if (model !== '' && !isModelName(model)) throw new Error(`Could not run '${command}': '${model}' is not a plain model name.`);
      const program = find();
      if (!program) throw new Error(`Could not run '${command}': not found on PATH.`);
      const schemaPath = path.join(workDir, 'schema.json');
      const outputPath = path.join(workDir, 'verdict.json');
      fs.writeFileSync(schemaPath, schema);
      const args = codexArgs({ model, effort, workDir, schemaPath, outputPath, images });
      return new Promise((resolve, reject) => {
        const started = now();
        /** @type {import('node:child_process').SpawnOptions} */
        const options = { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true, env: childEnv(env) };
        const child = program.viaShell ? spawn(env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', program.command, ...args], options) : spawn(program.command, args, options);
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
        child.stdin?.end(prompt);
      });
    },
  };
}
