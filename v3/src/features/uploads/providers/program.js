// @ts-check
// What every screening engine's provider shares: finding its program (on PATH,
// then in the places its installer uses), a clean environment, and starting it
// on Windows when it is only an npm .cmd shim. spawn is always injected by the
// provider, so tests never start anything.
// v2: lib/assets/review.js resolveCommand() (Codex only).
import fs from 'node:fs';
import path from 'node:path';
import { SCREENING_CMD_UNSAFE_PATTERN, SCREENING_MODEL_NAME_PATTERN } from '../../../constants/screening.js';

const MODEL_NAME = new RegExp(SCREENING_MODEL_NAME_PATTERN);
const CMD_UNSAFE = new RegExp(SCREENING_CMD_UNSAFE_PATTERN);

/** A model name goes onto a command line that can pass through cmd.exe. @param {*} value */
export const isModelName = (value) => typeof value === 'string' && MODEL_NAME.test(value);

/** The environment without the variables a provider strips. @param {NodeJS.ProcessEnv} env @param {readonly string[]} stripped */
export function withoutEnv(env, stripped) {
  const out = { ...env };
  for (const key of stripped) delete out[key];
  return out;
}

/**
 * Finds the program. Windows will not spawn the .cmd shim on PATH, so a real
 * executable is preferred and the shim runs through cmd.exe only as a last
 * resort. knownPaths are tried after PATH, on every platform; %NAME% is an
 * environment variable, and a path whose variable is unset is skipped.
 * @param {string} command @param {{env: NodeJS.ProcessEnv, platform: string, knownPaths?: readonly string[]}} o
 * @returns {{command: string, viaShell: boolean}|null}
 */
export function resolveCommand(command, { env, platform, knownPaths = [] }) {
  const direct = (/** @type {string} */ file) => { try { return fs.statSync(file).isFile() ? file : null; } catch { return null; } };
  let found = null;
  if (command.includes('/') || command.includes('\\')) found = direct(command);
  else if (platform !== 'win32') {
    for (const dir of (env.PATH || '').split(path.delimiter)) { if (!dir) continue; found = direct(path.join(dir, command)); if (found) break; }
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
  }
  if (!found) {
    for (const candidate of knownPaths) {
      let unset = false;
      const file = candidate.replace(/%(\w+)%/g, (_m, name) => { const value = env[name]; if (!value) unset = true; return value || ''; });
      if (unset) continue;
      found = direct(file);
      if (found) break;
    }
  }
  return found ? { command: found, viaShell: /\.(cmd|bat)$/i.test(found) } : null;
}

/** An argument quoted for a Windows command line (the C runtime's rules). @param {string} arg */
function quoteArg(arg) {
  if (arg !== '' && !/[\s"]/.test(arg)) return arg;
  return `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
}

/**
 * How to start a program: directly, or a .cmd shim through cmd.exe with the
 * whole line quoted once (as Node's own shell option does). An argument
 * cmd.exe would act on is refused before anything starts.
 * @param {{command: string, viaShell: boolean}} program @param {string[]} args @param {NodeJS.ProcessEnv} env
 * @returns {{file: string, args: string[], verbatim: boolean}}
 */
export function launchLine(program, args, env) {
  if (!program.viaShell) return { file: program.command, args, verbatim: false };
  const bad = [program.command, ...args].find((arg) => CMD_UNSAFE.test(arg));
  if (bad !== undefined) throw new Error(`Could not run '${program.command}': it is a .cmd shim, and an argument holds a character cmd.exe would act on. Install the program's own .exe.`);
  return { file: env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', `"${[program.command, ...args].map(quoteArg).join(' ')}"`], verbatim: true };
}
