// @ts-check
// What the Windows and Mac place hosts share: quoting, the result marker,
// reading Studio command lines, turning a runner's answer into text or bytes,
// and the checks that keep agent input from ever reaching a shell as code
// (ids are integers, file paths travel as base64 for PowerShell and as
// single-quoted literals for sh).
// v2: lib/place-hosts.js:61-122, 181-269, 286-315.
import fs from 'node:fs';
import path from 'node:path';
import { fill } from '../../core/text.js';
import { SIGN_IN_ACCOUNT_LOG_HEAD_BYTES, SIGN_IN_ACCOUNT_PATTERN, SIGN_IN_ASSISTANT_SETTINGS_BACKUP_SUFFIX, SIGN_IN_LOGS_TO_SCAN } from '../../constants/signIn.js';
import {
  STUDIO_HOST_BASE64_LINE_BYTES, STUDIO_HOST_ERROR_LINES, STUDIO_HOST_NO_RESULT_OUTPUT_CHARS, STUDIO_HOST_NO_SSH_ARGS_MESSAGE,
  STUDIO_HOST_PLACE_FILE_NAME, STUDIO_HOST_REPLICATION_LAG_SETTING, STUDIO_HOST_RESULT_MARK, STUDIO_HOST_STDERR_NOISE_PATTERN, STUDIO_LAUNCH_PROTOCOL_TEMPLATE,
} from '../../constants/launches.js';
import { RECORDINGS_SEGMENT_PATTERN } from '../../constants/capture.js';

/**
 * @typedef {object} RunOptions
 * @property {Buffer} [input]       bytes fed on stdin, in chunks, with a stall watchdog
 * @property {number} [timeoutMs]   kill it after this; the answer's problem says so
 * @property {number} [stallMs]     with input: kill it when nothing more is taken off stdin for this long
 * @property {boolean} [binary]     stdout as raw bytes
 * @property {boolean} [detached]   start it outside the gateway and don't wait: answers {pid}
 *
 * @typedef {{code: number|null, stdout: string|Buffer, stderr: string, problem?: string|null}} RunResult
 *   problem: why the runner killed it (timeout, stall), else absent
 * @typedef {(command: string, args: string[], o?: RunOptions) => Promise<RunResult & {pid?: number}>} Run
 *   the one way a place host starts a process (hosts/run.js; tests pass a fake)
 */

export const MARK = STUDIO_HOST_RESULT_MARK;

/** @param {*} text */
export const b64 = (text) => Buffer.from(String(text), 'utf8').toString('base64');
/** A PowerShell expression that decodes to text, so the text is never parsed as code. @param {*} text */
export const psDecode = (text) => `[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64(text)}'))`;
/** A script as -EncodedCommand wants it: UTF-16LE base64. @param {string} script */
export const encodePowerShell = (script) => Buffer.from(script, 'utf16le').toString('base64');
/** The script inside an -EncodedCommand argument (tests and diagnostics). @param {string} encoded */
export const decodePowerShell = (encoded) => Buffer.from(encoded, 'base64').toString('utf16le');
/** A single-quoted sh literal. @param {*} text */
export const shQuote = (text) => `'${String(text).replace(/'/g, `'\\''`)}'`;

/** The last line starting with the marker, as JSON. @param {*} stdout */
export function extractResult(stdout) {
  const text = String(stdout ?? '');
  const line = text.split(/\r?\n/).reverse().find((l) => l.startsWith(MARK));
  if (!line) throw new Error(`no result in output: ${text.trim().slice(0, STUDIO_HOST_NO_RESULT_OUTPUT_CHARS) || '(empty)'}`);
  return JSON.parse(line.slice(MARK.length));
}

/** Whether the output says `<MARK>true`. @param {*} stdout */
export const saidTrue = (stdout) => String(stdout ?? '').includes(`${MARK}true`);

/**
 * @typedef {{userId: string|null, log: string|null, settings: string|null}} StudioAccount
 *   the account the machine's newest Studio log names, and that account's
 *   AssistantSettings file (null: no such file)
 */

/** A Roblox user id, as digits only (it becomes a file name). @param {*} userId */
export function checkUserId(userId) {
  const id = String(userId ?? '');
  if (!/^[0-9]{1,20}$/.test(id)) throw new Error(`not a Roblox user id: ${id.slice(0, 40)}`); // not-a-rule: digits only, a 64-bit id fits
  return id;
}

/** The user id at the end of an account-pattern match. @param {string|null|undefined} match */
export const userIdIn = (match) => /([0-9]+)(?:\.ini)?$/.exec(String(match ?? ''))?.[1] ?? null; // not-a-rule: a regex digit class

/**
 * A host's account scan: `LOG <name>`, `USER <id>`, `FILE yes` then the
 * file's text, or `FILE no`, then the result mark.
 * @param {string} stdout @returns {StudioAccount}
 */
export function parseAccountScan(stdout) {
  const text = String(stdout ?? '');
  const end = text.lastIndexOf(`${MARK}true`);
  if (end < 0) throw new Error(`the account check did not finish: ${text.slice(0, 200)}`); // not-a-rule: characters quoted
  const body = text.slice(0, end);
  const log = /^LOG (.+)$/m.exec(body)?.[1]?.trim() ?? null;
  const userId = /^USER ([0-9]+)\s*$/m.exec(body)?.[1] ?? null; // not-a-rule: a regex digit class
  const fileAt = body.search(/^FILE yes\r?\n/m);
  const settings = fileAt >= 0 ? body.slice(body.indexOf('\n', fileAt) + 1) : null;
  return { userId, log, settings };
}

// ------------------------------------------------------------ Studio command lines

/**
 * [[dd-]hh:]mm:ss, as `ps -o etime` prints it, in seconds.
 * @param {*} text @returns {number|null}
 */
export function parseElapsed(text) {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(String(text ?? '').trim());
  if (!match) return null;
  const [, days = 0, hours = 0, minutes, secs] = match;
  return ((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 + Number(secs);
}

/**
 * The place a Studio command line names, if any: `-placeId N` (opened from
 * the start page or by the gateway), `placeId:N` (a roblox-studio: protocol
 * launch) or a .rbxl/.rbxlx path - quoted, bare (`-localPlaceFile /a b.rbxl`)
 * or a file:// URL (the Mac protocol handler's form).
 * @param {*} commandLine @returns {{placeId: number|null, universeId: number|null, file: string|null}}
 */
export function placeFromCommandLine(commandLine) {
  const line = String(commandLine ?? '');
  const id = /(?:-placeId\s+|[+:]placeId:)(\d+)/i.exec(line);
  const universe = /(?:-universeId\s+|[+:]universeId:)(\d+)/i.exec(line);
  const quoted = /"([^"]+\.rbxlx?)"/i.exec(line);
  const url = /file:\/\/(\/\S+?\.rbxlx?)(?=\s|$)/i.exec(line);
  const bare = /(?:^|\s)((?:[A-Za-z]:\\|\/)\S[^"]*?\.rbxlx?)(?=\s+-|\s*$)/i.exec(line);
  let file = quoted ? quoted[1] : null;
  if (!file && url) { try { file = decodeURIComponent(url[1]); } catch { file = url[1]; } }
  if (!file && bare) file = bare[1];
  return { placeId: id ? Number(id[1]) : null, universeId: universe ? Number(universe[1]) : null, file };
}

/**
 * The roblox-studio: link that opens a published place (no +universeId part
 * without a universe id, as in v2).
 * @param {{placeId?: number, universeId?: number|null}} spec
 */
export function protocolLaunch({ placeId, universeId }) {
  const id = Number(placeId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error(`not a place id: ${placeId}`);
  const universe = universeId ? Number(universeId) : null;
  if (universe !== null && (!Number.isSafeInteger(universe) || universe < 0)) throw new Error(`not a universe id: ${universeId}`);
  const template = universe ? STUDIO_LAUNCH_PROTOCOL_TEMPLATE : STUDIO_LAUNCH_PROTOCOL_TEMPLATE.replace(/\+universeId:\{universeId\}/, '');
  return fill(template, { placeId: id, universeId: universe ?? '' });
}

/**
 * A place file path a launch may pass on: no quotes or control characters,
 * so it can never close the quotes around it (open_place checks the same first).
 * @param {*} file
 */
export function checkLaunchFile(file) {
  const f = String(file ?? '');
  // eslint-disable-next-line no-control-regex
  if (!f || /["\u0000-\u001f]/.test(f)) throw new Error(`not a place file path: ${JSON.stringify(f)}`);
  return f;
}

/** A pid as an integer, never text. @param {*} pid */
export function checkPid(pid) {
  const p = Number(pid);
  if (!Number.isSafeInteger(p) || p <= 0) throw new Error(`not a process id: ${pid}`);
  return p;
}

const PLACE_NAME = new RegExp(STUDIO_HOST_PLACE_FILE_NAME);
/** A test copy's file name, never a path. @param {*} name */
export function checkPlaceName(name) {
  if (!PLACE_NAME.test(String(name))) throw new Error(`not a place file name: ${name}`);
  return String(name);
}

const SEGMENT = new RegExp(RECORDINGS_SEGMENT_PATTERN);
/**
 * A file's path below Studio's capture folder, as checked segments: a string
 * ("mcp/<uuid>/wob-1.mp4", either slash) or an array of segments.
 * @param {string|string[]} relative @returns {string[]}
 */
export function captureSegments(relative) {
  const parts = Array.isArray(relative) ? relative.map(String) : String(relative ?? '').split(/[\\/]/);
  if (!parts.length || parts.some((part) => !SEGMENT.test(part) || part === '.' || part === '..')) {
    throw new Error(`not a capture file path: ${Array.isArray(relative) ? relative.join('/') : relative}`);
  }
  return parts;
}

/**
 * Bytes as base64 lines, each decodable by itself: what PowerShell over ssh
 * can read, since it reads stdin only through $input, line by line.
 * @param {Buffer} bytes
 */
export function base64Lines(bytes) {
  /** @type {string[]} */
  const lines = [];
  for (let i = 0; i < bytes.length; i += STUDIO_HOST_BASE64_LINE_BYTES) lines.push(bytes.subarray(i, i + STUDIO_HOST_BASE64_LINE_BYTES).toString('base64'));
  return Buffer.from(lines.join('\n') + '\n', 'ascii');
}

/**
 * What writePlace answers: the file's path there, checked against its size.
 * @param {string} stdout @param {Buffer} bytes @returns {{path: string}}
 */
export function writtenPlace(stdout, bytes) {
  const result = extractResult(stdout);
  if (result.error) throw new Error(result.error);
  if (Number(result.size) !== bytes.length) throw new Error(`the copy at ${result.path} has ${result.size} bytes, not ${bytes.length}.`);
  return { path: String(result.path) };
}

// ------------------------------------------------------------ running commands

const NOISE = new RegExp(STUDIO_HOST_STDERR_NOISE_PATTERN);
/** The last few readable stderr lines. @param {*} stderr */
const lastLines = (stderr) => String(stderr ?? '').trim().split(/\r?\n/).filter((l) => l && !NOISE.test(l)).slice(-STUDIO_HOST_ERROR_LINES).join(' ');

/** Why a command failed, from what the runner answered. @param {RunResult} r */
export const failure = (r) => new Error([r.problem, lastLines(r.stderr)].filter(Boolean).join('; ') || `exited with code ${r.code}`);

/**
 * Text and byte commands over a runner. A text command fails only when it
 * failed and printed no result (a script may exit non-zero after answering).
 * @param {Run} run
 */
export function commands(run) {
  return {
    /** @param {string} command @param {string[]} args @param {import('./common.js').RunOptions} [o] @returns {Promise<string>} */
    async text(command, args, o = {}) {
      const r = await run(command, args, o);
      const stdout = Buffer.isBuffer(r.stdout) ? r.stdout.toString('utf8') : String(r.stdout ?? '');
      if ((r.code !== 0 || r.problem) && !stdout.includes(MARK)) throw failure(r);
      return stdout;
    },
    /** @param {string} command @param {string[]} args @param {import('./common.js').RunOptions} [o] @returns {Promise<Buffer>} */
    async bytes(command, args, o = {}) {
      const r = await run(command, args, { ...o, binary: true });
      if (r.code !== 0 || r.problem) throw failure(r);
      return Buffer.isBuffer(r.stdout) ? r.stdout : Buffer.from(String(r.stdout ?? ''), 'binary');
    },
    /** @param {string} command @param {string[]} args @returns {Promise<number>} the pid */
    async detached(command, args) {
      const r = await run(command, args, { detached: true });
      return checkPid(r.pid);
    },
  };
}

/**
 * How a remote machine's commands go over ssh: its own ssh command and
 * arguments with the remote command (the last argument) swapped, so no extra
 * credentials exist.
 * @param {import('../backend.js').Machine} machine
 * @returns {(remoteCommand: string) => [string, string[]]}
 */
export function sshVia(machine) {
  const args = machine.transport?.args ?? [];
  if (!machine.transport?.command || args.length < 2) {
    const message = fill(STUDIO_HOST_NO_SSH_ARGS_MESSAGE, { machine: machine.id });
    return () => { throw new Error(message); };
  }
  return (remoteCommand) => [machine.transport.command, [...args.slice(0, -1), remoteCommand]];
}

/**
 * A folder constant written as %LOCALAPPDATA%\x or ~/x, as the part below it.
 * @param {string} folder @param {'%LOCALAPPDATA%\\'|'~/'} root
 */
export function below(folder, root) {
  if (!folder.startsWith(root)) throw new Error(`${folder} is not below ${root}`);
  return folder.slice(root.length);
}

// ------------------------------------------------------------ local account files (Mac or Windows)

/**
 * The account check on this computer: the newest Studio logs (only their
 * start), then that account's Assistant settings file.
 * @param {{files: typeof fs.promises, logs: string, settings: string, logName: RegExp}} o
 * @returns {Promise<import('./common.js').StudioAccount>}
 */
export async function readLocalAccount({ files, logs, settings, logName }) {
  const pattern = new RegExp(SIGN_IN_ACCOUNT_PATTERN, 'g');
  /** @type {{name: string, at: number}[]} */
  const found = [];
  for (const name of await files.readdir(logs).catch(() => /** @type {string[]} */ ([]))) {
    if (!logName.test(name)) continue;
    const stat = await files.stat(path.join(logs, name)).catch(() => null);
    if (stat) found.push({ name, at: stat.mtimeMs });
  }
  found.sort((a, b) => b.at - a.at);
  for (const { name } of found.slice(0, SIGN_IN_LOGS_TO_SCAN)) {
    const handle = await files.open(path.join(logs, name), 'r').catch(() => null);
    if (!handle) continue;
    let text = '';
    try {
      const buffer = Buffer.alloc(SIGN_IN_ACCOUNT_LOG_HEAD_BYTES);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      text = buffer.subarray(0, bytesRead).toString('utf8');
    } finally { await handle.close(); }
    const userId = userIdIn(text.match(pattern)?.at(-1));
    if (!userId) continue;
    const file = await files.readFile(path.join(settings, `${userId}.json`), 'utf8').catch(() => null);
    return { userId, log: name, settings: file };
  }
  return { userId: null, log: null, settings: null };
}

/**
 * Writes an account's Assistant settings on this computer: the old file
 * copied beside it, the new one written next to it and moved into place.
 * @param {{files: typeof fs.promises, folder: string, userId: string, text: string}} o
 */
export async function writeLocalSettings({ files, folder, userId, text }) {
  const file = path.join(folder, `${checkUserId(userId)}.json`);
  await files.mkdir(folder, { recursive: true });
  await files.copyFile(file, `${file}${SIGN_IN_ASSISTANT_SETTINGS_BACKUP_SUFFIX}`).catch((e) => { if (e?.code !== 'ENOENT') throw e; });
  await files.writeFile(`${file}.part`, text, 'utf8');
  await files.rename(`${file}.part`, file);
}

// ------------------------------------------------------------ Studio's network emulation setting (Mac or Windows)

/**
 * @typedef {{found: boolean, value: number|null}} LagSwap  what the machine's Studio settings file held
 *   (launches.STUDIO_HOST_GLOBAL_SETTINGS_FILES) before a replicationLag call: found false when it has no such file or line
 */

/** The setting's line in Studio's settings file: its opening tag, its value, its closing tag. */
export const LAG_LINE_PATTERN = `(<double name="${STUDIO_HOST_REPLICATION_LAG_SETTING}">)([^<]*)(</double>)`;
const LAG_LINE = new RegExp(LAG_LINE_PATTERN);

/** A delay in seconds as the file and Luau take it; throws on anything but a number of seconds. @param {*} value */
export function lagLiteral(value) {
  const n = Number(value);
  if (typeof value === 'boolean' || value === null || value === '' || !Number.isFinite(n) || n < 0) throw new Error(`not a number of seconds: ${String(value).slice(0, 40)}`); // not-a-rule: characters quoted
  return String(n);
}

/** The delay a settings file's text holds, or null when it has none. @param {*} text */
export function replicationLagIn(text) {
  const m = LAG_LINE.exec(String(text ?? ''));
  if (!m) return null;
  const n = Number(m[2]);
  return Number.isFinite(n) ? n : null;
}

/** The text with the delay set to value (null: the text has no such line). @param {string} text @param {number} value */
export function withReplicationLag(text, value) {
  if (!LAG_LINE.test(text)) return null;
  const literal = lagLiteral(value);
  return text.replace(LAG_LINE, (_, open, _old, close) => `${open}${literal}${close}`);
}

/**
 * A host's answer to a replicationLag script: {found, value} after the result mark (value as the file wrote it).
 * @param {string} stdout @returns {LagSwap}
 */
export function parseLagSwap(stdout) {
  const raw = extractResult(stdout);
  if (raw?.error) throw new Error(String(raw.error));
  if (!raw?.found) return { found: false, value: null };
  const n = Number(raw.value);
  return Number.isFinite(n) ? { found: true, value: n } : { found: false, value: null };
}

/**
 * On this computer: what Studio's settings file holds, and with value (not null) the delay set to it, the file
 * replaced in one move.
 * @param {{files: typeof fs.promises, file: string, value: number|null}} o @returns {Promise<LagSwap>}
 */
export async function swapLocalReplicationLag({ files, file, value }) {
  /** @type {string} */
  let text;
  try { text = await files.readFile(file, 'utf8'); } catch (e) {
    if (/** @type {*} */ (e)?.code === 'ENOENT') return { found: false, value: null };
    throw e;
  }
  const before = replicationLagIn(text);
  if (before === null) return { found: false, value: null };
  if (value !== null) {
    await files.writeFile(`${file}.part`, /** @type {string} */ (withReplicationLag(text, value)), 'utf8');
    await files.rename(`${file}.part`, file);
  }
  return { found: true, value: before };
}
