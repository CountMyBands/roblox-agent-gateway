// @ts-check
// What the Windows and Mac place hosts share: quoting, the result marker,
// reading Studio command lines, turning a runner's answer into text or bytes,
// and the checks that keep agent input from ever reaching a shell as code
// (ids are integers, file paths travel as base64 for PowerShell and as
// single-quoted literals for sh).
// v2: lib/place-hosts.js:61-122, 181-269, 286-315.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fill } from '../../core/text.js';
import {
  SIGN_IN_ACCOUNT_LOG_HEAD_BYTES, SIGN_IN_ACCOUNT_PATTERN, SIGN_IN_ASSISTANT_SETTINGS_BACKUP_SUFFIX, SIGN_IN_LOG_START_PATTERN, SIGN_IN_LOGS_TO_SCAN,
  SIGN_IN_TOKEN_RENEWAL_LOG_HEAD_BYTES, SIGN_IN_TOKEN_RENEWAL_LOOKBACK_MS, SIGN_IN_TOKEN_RENEWED_LINE,
} from '../../constants/signIn.js';
import {
  STUDIO_HOST_ERROR_LINES, STUDIO_HOST_NO_RESULT_OUTPUT_CHARS,
  STUDIO_HOST_PLACE_FILE_NAME, STUDIO_HOST_REPLICATION_LAG_SETTING, STUDIO_HOST_RESULT_MARK, STUDIO_HOST_STDERR_NOISE_PATTERN, STUDIO_LAUNCH_PROTOCOL_TEMPLATE, STUDIO_LAUNCH_SENT_PREFIX,
} from '../../constants/launches.js';
import { RECORDINGS_SEGMENT_PATTERN } from '../../constants/capture.js';
import { TEST_COPIES_KEPT_PLACES_SUBDIR, TEST_COPIES_MACHINE_FOLDER_PURGE_DAYS } from '../../constants/testCopies.js';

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
 * The place file a `-launchIntentString` JSON names (`"localplacefile":"C:\\a\\b.rbxl"`), or null. Studio relaunches
 * itself this way after updating on start, so a copy it reopened names its file only here: escaped for JSON, and on
 * Windows its quotes escaped again for the command line (`\"localplacefile\":\"C:\\a\\b.rbxl\"`).
 * @param {string} line
 */
function launchIntentFile(line) {
  const found = /localplacefile\\*"\s*:\s*\\*"((?:\\.|[^"\\])+?)\\*"/i.exec(line);
  if (!found) return null;
  let file;
  try { file = JSON.parse(`"${found[1]}"`); } catch { file = found[1].replace(/\\(.)/g, '$1'); }
  return typeof file === 'string' && /\.rbxlx?$/i.test(file) ? file : null;
}

/**
 * The place a Studio command line names, if any: `-placeId N` (opened from
 * the start page or by the gateway), `placeId:N` (a roblox-studio: protocol
 * launch) or a .rbxl/.rbxlx path - in a `-launchIntentString` JSON (Studio's
 * relaunch after an update), quoted, bare (`-localPlaceFile /a b.rbxl`; a
 * multi-client test's Studios on Windows name C:/a/b.rbxl, with /; Studio's
 * own .exe path is never its start) or a
 * file:// URL (the Mac protocol handler's form).
 * @param {*} commandLine @returns {{placeId: number|null, universeId: number|null, file: string|null}}
 */
export function placeFromCommandLine(commandLine) {
  const line = String(commandLine ?? '');
  const id = /(?:-placeId\s+|[+:]placeId:)(\d+)/i.exec(line);
  const universe = /(?:-universeId\s+|[+:]universeId:)(\d+)/i.exec(line);
  const quoted = /"([^"]+\.rbxlx?)"/i.exec(line);
  const url = /file:\/\/(\/\S+?\.rbxlx?)(?=\s|$)/i.exec(line);
  const bare = /(?:^|\s)(?![^"]*\.exe\s)((?:[A-Za-z]:[\\/]|\/)\S[^"]*?\.rbxlx?)(?=\s+-|\s*$)/i.exec(line);
  let file = launchIntentFile(line);
  if (!file && quoted) file = quoted[1];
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

// ------------------------------------------------------------ place files in the copy folder

const DAY_MS = 24 * 60 * 60 * 1000;

/** A file's sha256, read in pieces. @param {string} file @returns {Promise<string>} */
export function hashFile(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    fs.createReadStream(file).on('error', reject).on('data', (chunk) => hash.update(chunk)).on('end', () => resolve(hash.digest('hex')));
  });
}

/** Where a place file is kept (TEST_COPIES_KEPT_PLACES_SUBDIR). @param {string} dir the copy folder @param {*} sha256 */
function keptPlace(dir, sha256) {
  if (!/^[0-9a-f]{64}$/.test(String(sha256))) throw new Error(`not a sha256: ${sha256}`); // not-a-rule: a sha256 in hex
  return path.join(dir, TEST_COPIES_KEPT_PLACES_SUBDIR, String(sha256));
}

/**
 * Deletes what was not used for TEST_COPIES_MACHINE_FOLDER_PURGE_DAYS: the kept files no copy was made from, and the
 * files open_place sent here (STUDIO_LAUNCH_SENT_PREFIX). One open in Studio can't be deleted on Windows, and is young on a Mac.
 * @param {typeof fs.promises} files @param {string} dir
 */
async function clearKept(files, dir) {
  const folder = path.join(dir, TEST_COPIES_KEPT_PLACES_SUBDIR);
  const oldest = Date.now() - TEST_COPIES_MACHINE_FOLDER_PURGE_DAYS * DAY_MS;
  const names = async (/** @type {string} */ d) => (await files.readdir(d).catch(() => /** @type {string[]} */ ([]))).map((name) => path.join(d, name));
  for (const at of [...await names(folder), ...(await names(dir)).filter((f) => path.basename(f).startsWith(STUDIO_LAUNCH_SENT_PREFIX))]) {
    const stat = await files.stat(at).catch(() => null);
    if (stat && stat.mtimeMs < oldest) await files.rm(at, { force: true }).catch(() => {});
  }
}

/** Copies a file under a name of its own, then renames it: nobody finds half of it. @param {typeof fs.promises} files @param {string} from @param {string} to @param {string} part @param {string} [sha256] what it must hold */
async function copyWhole(files, from, to, part, sha256) {
  try {
    await files.copyFile(from, part, fs.constants.COPYFILE_FICLONE);
    if (sha256 && await hashFile(part) !== sha256) throw new Error('the kept place file is not what was kept');
    // Its time is when it was last used, not its source's (clearKept).
    const used = new Date();
    await files.utimes(part, used, used);
    await files.rename(part, to);
  } catch (e) {
    await files.rm(part, { force: true }).catch(() => {});
    throw e;
  }
}

/**
 * Writes a place file into the copy folder. keepAs: its sha256, checked once it is written; it is then kept for the next
 * copy too (reusePlaceFile). Not being able to keep it fails nothing.
 * @param {{files: typeof fs.promises, dir: string, name: string, place: Buffer|{file: string}, keepAs?: string|null}} o
 * @returns {Promise<{path: string}>}
 */
export async function writePlaceFile({ files, dir, name, place, keepAs = null }) {
  checkPlaceName(name);
  const kept = keepAs ? keptPlace(dir, keepAs) : null;
  await files.mkdir(dir, { recursive: true });
  await clearKept(files, dir);
  const file = path.join(dir, name);
  if (Buffer.isBuffer(place)) await files.writeFile(`${file}.part`, place);
  else await files.copyFile(place.file, `${file}.part`);
  if (kept && await hashFile(`${file}.part`) !== keepAs) {
    await files.rm(`${file}.part`, { force: true }).catch(() => {});
    throw new Error('the place file did not arrive as it was sent');
  }
  await files.rename(`${file}.part`, file);
  if (kept) {
    try {
      await files.mkdir(path.dirname(kept), { recursive: true });
      await copyWhole(files, file, kept, `${kept}.${name}.part`);
    } catch { /* the next copy is sent again */ }
  }
  return { path: file };
}

/**
 * A new copy of a place file this machine kept, or null when it has none with this content: it is then sent again.
 * @param {{files: typeof fs.promises, dir: string, name: string, sha256: string}} o @returns {Promise<{path: string}|null>}
 */
export async function reusePlaceFile({ files, dir, name, sha256 }) {
  checkPlaceName(name);
  const kept = keptPlace(dir, sha256);
  await clearKept(files, dir);
  if (!await files.stat(kept).catch(() => null)) return null;
  const file = path.join(dir, name);
  try { await copyWhole(files, kept, file, `${file}.part`, sha256); } catch {
    await files.rm(kept, { force: true }).catch(() => {});
    return null;
  }
  const used = new Date();
  await files.utimes(kept, used, used).catch(() => {});
  return { path: file };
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
    const file = await files.readFile(path.join(settings, `${userId}.json`), 'utf8').catch((e) => {
      if (e?.code === 'ENOENT') return null;
      throw new Error(`Could not read Studio's Assistant settings for user ${userId} (${e?.code ?? 'read failed'}). Check file access before turning on MCP.`);
    });
    return { userId, log: name, settings: file };
  }
  return { userId: null, log: null, settings: null };
}

/**
 * When Studio on this computer last renewed its sign-in token (playtests.PLAYTESTS_SCRIPTED_MULTI_CLIENT_TOKEN_TURN), as
 * an ISO time, or null when no log started in the last SIGN_IN_TOKEN_RENEWAL_LOOKBACK_MS says so. Studio renews it only
 * as a Studio starts, so the logs are read newest start first (the start is in each log's name,
 * SIGN_IN_LOG_START_PATTERN), only their first SIGN_IN_TOKEN_RENEWAL_LOG_HEAD_BYTES, until one holds
 * SIGN_IN_TOKEN_RENEWED_LINE.
 * @param {{files: typeof fs.promises, logs: string, logName: RegExp, now?: number}} o
 * @returns {Promise<string|null>}
 */
export async function readLocalTokenRenewal({ files, logs, logName, now = Date.now() }) {
  const startOf = new RegExp(SIGN_IN_LOG_START_PATTERN);
  /** @type {{name: string, at: number}[]} */
  const found = [];
  for (const name of await files.readdir(logs).catch(() => /** @type {string[]} */ ([]))) {
    if (!logName.test(name)) continue;
    const m = startOf.exec(name);
    if (!m) continue;
    const [year, month, day, hour, minute, second] = m.slice(1).map(Number);
    const at = Date.UTC(year, month - 1, day, hour, minute, second);
    if (Number.isFinite(at) && at >= now - SIGN_IN_TOKEN_RENEWAL_LOOKBACK_MS) found.push({ name, at });
  }
  found.sort((a, b) => b.at - a.at);
  for (const { name } of found) {
    const handle = await files.open(path.join(logs, name), 'r').catch(() => null);
    if (!handle) continue;
    let text = '';
    try {
      const buffer = Buffer.alloc(SIGN_IN_TOKEN_RENEWAL_LOG_HEAD_BYTES);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      text = buffer.subarray(0, bytesRead).toString('utf8');
    } finally { await handle.close(); }
    const line = text.split(/\r?\n/).find((l) => l.includes(SIGN_IN_TOKEN_RENEWED_LINE));
    const at = line ? Date.parse(line.split(',')[0]) : NaN;
    if (Number.isFinite(at)) return new Date(at).toISOString();
  }
  return null;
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
