// @ts-check
// A stand-in process runner for tests: records every command a place host
// would run (with a PowerShell -EncodedCommand decoded back to its script)
// and answers with canned output. It never starts a process.
import { decodePowerShell } from './common.js';

/**
 * @typedef {import('./common.js').RunOptions} RunOptions
 * @typedef {import('./common.js').RunResult} RunResult
 * @typedef {{command: string, args: string[], options: RunOptions, script: string|null, input: Buffer|null}} FakeCall
 *   script: the decoded PowerShell script, or the sh script (the last argument) when there is no encoded one
 * @typedef {string|Buffer|Partial<RunResult & {pid: number}>|Error} FakeAnswer  a string or Buffer is stdout with exit code 0
 */

/**
 * The script a call runs: the -EncodedCommand argument (local) or the end of
 * the remote command (over ssh), decoded; else the last argument.
 * @param {string[]} args @returns {string|null}
 */
export function scriptOf(args) {
  const at = args.indexOf('-EncodedCommand');
  if (at >= 0) return decodePowerShell(String(args[at + 1]));
  const last = String(args.at(-1) ?? '');
  const remote = /-EncodedCommand (\S+)$/.exec(last);
  if (remote) return decodePowerShell(remote[1]);
  return args.length ? last : null;
}

/**
 * @param {FakeAnswer[] | ((call: FakeCall) => FakeAnswer|Promise<FakeAnswer>)} answers
 *   in call order, or a function of the call; an Error makes the call reject (the process could not start)
 */
export function createFakeRunner(answers = []) {
  /** @type {FakeCall[]} */
  const calls = [];
  /** @type {import('./common.js').Run} */
  const run = async (command, args, options = {}) => {
    const call = { command, args: [...args], options: { ...options }, script: scriptOf(args), input: options.input ?? null };
    calls.push(call);
    const answer = typeof answers === 'function' ? await answers(call) : answers.shift();
    if (answer instanceof Error) throw answer;
    if (answer === undefined) throw new Error(`the fake runner has no answer for: ${command} ${args.join(' ').slice(0, 200)}`); // not-a-rule: message width
    if (typeof answer === 'string' || Buffer.isBuffer(answer)) return { code: 0, stdout: answer, stderr: '' };
    return { code: 0, stdout: '', stderr: '', ...answer };
  };
  return { run, calls };
}
