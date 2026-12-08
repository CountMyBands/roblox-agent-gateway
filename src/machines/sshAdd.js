// @ts-check
// Add a machine > SSH: the person gives user@host (and a name if they like);
// the gateway checks the input, then tests the connection with the hub's own
// SSH setup (MACHINES_SSH_REUSE_KEY: never a pasted key), tells a Mac from a
// Windows PC, checks whether Studio is there, and adds the machine with SSH
// reach (registry.js). The first contact trusts an unknown host's key and
// records it (MACHINES_SSH_TRUST_ON_FIRST_USE); every later connection is
// strict (MACHINES_SSH_OPTIONS), and a changed key is refused
// (MACHINES_SSH_HOST_KEY_CHANGED). The key's SHA256 fingerprint, read from
// ssh's own -v line, comes back with the add and goes to Activity. A machine
// without Studio is added with a warning (MACHINES_ADD_WITHOUT_STUDIO). Every
// process goes through the injected runner (tests: a fake), and the API puts
// the test behind full(), since it reaches another machine. A failed test
// answers one plain line from MACHINES_SSH_FAILURES.
// v2: server.js:3236-3252 (POST /api/backends); dashboard Add device (docs/rebuild/inventory-screens.md A8.1).
import { fill } from '../core/text.js';
import { encodePowerShell, extractResult, MARK, psDecode, shQuote } from './hosts/common.js';
import { STUDIO_HOST_POWERSHELL_ARGS, STUDIO_HOST_POWERSHELL_REMOTE } from '../constants/launches.js';
import {
  MACHINES_ADD_LABEL_PATTERN, MACHINES_ADD_ONE_PER_ADDRESS_TEXT, MACHINES_ADD_OS_TEXT, MACHINES_ADD_UNIQUE_NAMES_TEXT, MACHINES_ADD_WITHOUT_STUDIO,
  MACHINES_ADD_WITHOUT_STUDIO_TEXT, MACHINES_SSH_COMMAND, MACHINES_SSH_FAILURES, MACHINES_SSH_FAILURES_TEXT, MACHINES_SSH_HOST_KEY_CHANGED,
  MACHINES_SSH_HOST_KEY_CHANGED_TEXT, MACHINES_SSH_HOST_PATTERN, MACHINES_SSH_OPTIONS, MACHINES_SSH_REMOTE_MAC, MACHINES_SSH_REMOTE_WINDOWS,
  MACHINES_SSH_REUSE_KEY, MACHINES_SSH_TEST_TIMEOUT_MS, MACHINES_SSH_TRUST_ON_FIRST_USE, MACHINES_SSH_USER_PATTERN, MACHINES_SSH_WINDOWS_STUDIO_FILE,
} from '../constants/machines.js';
import { hostLabel, nameFrom, nameFromHost, plainError } from './registry.js';

/**
 * @typedef {import('./hosts/common.js').Run} Run
 * @typedef {import('./hosts/common.js').RunResult} RunResult
 * @typedef {import('./registry.js').MachineRegistry} MachineRegistry
 * @typedef {import('../core/router.js').Router} Router
 * @typedef {import('../core/activity.js').Activity} Activity
 * @typedef {{user: string, host: string, address: string, id: string, label: string}} SshInput
 * @typedef {{type: string, fingerprint: string, recorded: boolean}|null} HostKey  the host key ssh checked on first contact; recorded: this contact added it to known_hosts
 */

const BAD_REQUEST = 400; // not-a-rule: HTTP status
const CONFLICT = 409; // not-a-rule: HTTP status
const UNAVAILABLE = 503; // not-a-rule: HTTP status
const SSH_FAILED = 255; // not-a-rule: ssh's own exit code when it could not connect

const HOST = new RegExp(MACHINES_SSH_HOST_PATTERN);
const USER = new RegExp(MACHINES_SSH_USER_PATTERN);
const LABEL = new RegExp(MACHINES_ADD_LABEL_PATTERN);

/** A refusal of the input, naming the field the person should fix. @param {string} message @param {string} field @param {number} [status] @param {string} [reason] */
const inputError = (message, field, status = BAD_REQUEST, reason) => Object.assign(plainError(message, status, reason), { field });

/** What ssh printed, without its -v debug lines and version banner (so they never match a failure pattern). @param {string} text */
const withoutDebug = (text) => String(text ?? '').split(/\r?\n/).filter((l) => !/^\s*(debug\d?:|OpenSSH_)/.test(l)).join('\n');

/**
 * The one line that says what to fix, from what ssh printed. A changed host
 * key comes first and names MACHINES_SSH_HOST_KEY_CHANGED.
 * @param {string} text @param {{user: string, host: string}} vars @returns {{line: string, pattern: string|null, constant: string}}
 */
export function sshFailureLine(text, vars) {
  const said = withoutDebug(text);
  if (new RegExp(MACHINES_SSH_HOST_KEY_CHANGED, 'i').test(said)) return { line: fill(MACHINES_SSH_HOST_KEY_CHANGED_TEXT, vars), pattern: MACHINES_SSH_HOST_KEY_CHANGED, constant: 'machines.MACHINES_SSH_HOST_KEY_CHANGED' };
  for (const [pattern, line] of MACHINES_SSH_FAILURES) if (new RegExp(pattern, 'i').test(said)) return { line: fill(line, vars), pattern, constant: 'machines.MACHINES_SSH_FAILURES' };
  return { line: fill(MACHINES_SSH_FAILURES_TEXT, vars), pattern: null, constant: 'machines.MACHINES_SSH_FAILURES' };
}

/**
 * The host key ssh checked, from its -v output ("debug1: Server host key:
 * ssh-ed25519 SHA256:…"), and whether this contact recorded it in
 * known_hosts ("Warning: Permanently added …"). Null when ssh printed none.
 * @param {string} stderr @returns {{type: string, fingerprint: string, recorded: boolean}|null}
 */
export function hostKeyOf(stderr) {
  const text = String(stderr ?? '');
  const m = /Server host key:\s+(\S+)\s+(SHA256:[A-Za-z0-9+/=]+)/.exec(text); // not-a-rule: ssh -v's output format (SHA256 names the hash)
  if (!m) return null;
  return { type: m[1], fingerprint: m[2], recorded: /Permanently added/i.test(text) };
}

/** The first-contact options: MACHINES_SSH_OPTIONS with its strict host-key check swapped for MACHINES_SSH_TRUST_ON_FIRST_USE. */
export function firstContactOptions() {
  /** @type {string[]} */
  const out = [];
  for (let i = 0; i < MACHINES_SSH_OPTIONS.length; i++) {
    if (MACHINES_SSH_OPTIONS[i] === '-o' && /^StrictHostKeyChecking=/i.test(MACHINES_SSH_OPTIONS[i + 1] ?? '')) { i++; continue; }
    out.push(MACHINES_SSH_OPTIONS[i]);
  }
  return [...out, ...MACHINES_SSH_TRUST_ON_FIRST_USE];
}

/**
 * The hub's SSH setup to reuse: the newest SSH machine's ssh program and its
 * key options (-i, -F, IdentitiesOnly), or plain MACHINES_SSH_COMMAND.
 * @param {Router} router @returns {{command: string, keyArgs: string[]}}
 */
export function hubSsh(router) {
  const newest = [...router.backends.values()].filter((b) => b.machine.transport?.kind === 'ssh' && b.machine.transport.command).at(-1);
  if (!MACHINES_SSH_REUSE_KEY || !newest) return { command: MACHINES_SSH_COMMAND, keyArgs: [] };
  const args = newest.machine.transport.args ?? [];
  /** @type {string[]} */
  const keyArgs = [];
  // The last argument is the remote command; everything before it are ssh's options and the target.
  for (let i = 0; i < args.length - 1; i++) {
    const a = args[i];
    const next = args[i + 1];
    if ((a === '-i' || a === '-F') && i + 1 < args.length - 1) { keyArgs.push(a, next); i++; } else if (/^-[iF]\S/.test(a)) keyArgs.push(a);
    else if (a === '-o' && /^IdentitiesOnly=/i.test(next)) { keyArgs.push(a, next); i++; }
  }
  return { command: newest.machine.transport.command, keyArgs };
}

// The checks the test runs. A Mac answers the sh one; anything else falls through to PowerShell.
const MAC_PROBE = `uname -s; if test -x ${shQuote(MACHINES_SSH_REMOTE_MAC)}; then echo ${shQuote(`${MARK}{"studio":true}`)}; else echo ${shQuote(`${MARK}{"studio":false}`)}; fi`;
const WINDOWS_PROBE = `${STUDIO_HOST_POWERSHELL_REMOTE} ${[...STUDIO_HOST_POWERSHELL_ARGS, encodePowerShell([
  `$f = Join-Path $env:LOCALAPPDATA (${psDecode(MACHINES_SSH_WINDOWS_STUDIO_FILE)})`,
  `Write-Output ('${MARK}' + (@{ os = 'windows'; studio = [bool](Test-Path -LiteralPath $f) } | ConvertTo-Json -Compress))`,
].join('\n'))].join(' ')}`;

/**
 * @param {{registry: MachineRegistry, router: Router, activity: Activity, run?: Run|null}} o
 *   run: the process runner (hosts/run.js; tests a fake). Without one, adding refuses and nothing starts.
 */
export function createSshAdd({ registry, router, activity, run = null }) {
  /**
   * The input, checked: user@host in address (or host and user), and an
   * optional name, which becomes the label and gives the machine its name.
   * Reaches nothing; the dashboard's dry check.
   * @param {*} body @returns {SshInput}
   */
  function check(body) {
    const b = body ?? {};
    let host = typeof b.host === 'string' ? b.host.trim() : '';
    let user = typeof b.user === 'string' ? b.user.trim() : '';
    const address = typeof b.address === 'string' ? b.address.trim() : '';
    if (address) {
      const at = address.lastIndexOf('@');
      if (at >= 0) { user ||= address.slice(0, at); host ||= address.slice(at + 1); } else host ||= address;
    }
    if (!host) throw inputError('Enter the address: you@host.', 'address');
    if (!HOST.test(host)) throw inputError('Check the address: a host name or an IP.', 'address', BAD_REQUEST, 'machines.MACHINES_SSH_HOST_PATTERN');
    if (!user) throw inputError('Add the user name: you@host.', 'address');
    if (!USER.test(user)) throw inputError('Check the user name before the @.', 'address', BAD_REQUEST, 'machines.MACHINES_SSH_USER_PATTERN');
    const typed = typeof b.name === 'string' ? b.name.trim() : '';
    if (typed && !LABEL.test(typed)) throw inputError('Keep the name to one short line.', 'name', BAD_REQUEST, 'machines.MACHINES_ADD_LABEL_PATTERN');
    const id = typed ? nameFrom(typed) : nameFromHost(host);
    if (!id) throw inputError('Use letters or digits in the name.', typed ? 'name' : 'address', BAD_REQUEST, 'machines.MACHINES_NAME_PATTERN');
    const taken = registry.named(id);
    if (taken) throw inputError(fill(MACHINES_ADD_UNIQUE_NAMES_TEXT, { name: taken }), 'name', CONFLICT, 'machines.MACHINES_ADD_UNIQUE_NAMES');
    const target = `${user}@${host}`.toLowerCase();
    const same = [...router.backends.values()].find((x) => x.machine.transport?.kind === 'ssh' && (x.machine.transport.args ?? []).some((a) => String(a).toLowerCase() === target));
    if (same) throw inputError(fill(MACHINES_ADD_ONE_PER_ADDRESS_TEXT, { address: `${user}@${host}`, name: same.label }), 'address', CONFLICT, 'machines.MACHINES_ADD_ONE_PER_ADDRESS');
    // No name typed: the machine is labelled with its host name, its id made from that (MACHINES_ID_FROM_NAME).
    return { user, host, address: `${user}@${host}`, id, label: typed || hostLabel(host) };
  }

  /**
   * Tests the connection and tells the OS and whether Studio is there. The
   * first attempt is the first contact (MACHINES_SSH_TRUST_ON_FIRST_USE: an
   * unknown key is recorded, a changed one refused) and reads the host key;
   * the Windows check after it is strict, as the machine will be.
   * @param {Run} runner @param {SshInput} c @param {{command: string, keyArgs: string[]}} ssh
   * @returns {Promise<{os: 'mac'|'windows', studio: boolean, key: HostKey}|{failed: 'reach', text: string}|{failed: 'os', key: HostKey}>}
   */
  async function probe(runner, c, ssh) {
    /** @param {string} remote @param {readonly string[]} options @returns {Promise<RunResult & {startFailed?: boolean}>} */
    const attempt = async (remote, options) => {
      try { return await runner(ssh.command, [...options, ...ssh.keyArgs, c.address, remote], { timeoutMs: MACHINES_SSH_TEST_TIMEOUT_MS }); } catch (e) { return { code: null, stdout: '', stderr: e instanceof Error ? `${/** @type {*} */ (e).code ?? ''} ${e.message}` : String(e), startFailed: true }; }
    };
    /** @param {RunResult & {startFailed?: boolean}} r */
    const broke = (r) => r.startFailed || r.code === SSH_FAILED || Boolean(r.problem);
    /** @param {RunResult} r */
    const why = (r) => [r.problem, r.stderr].filter(Boolean).join(' ');
    /** @param {RunResult} r */
    const studioIn = (r) => { try { return extractResult(r.stdout).studio === true; } catch { return false; } };

    const sh = await attempt(MAC_PROBE, firstContactOptions());
    if (broke(sh)) return { failed: 'reach', text: why(sh) };
    const key = hostKeyOf(sh.stderr);
    const first = String(sh.stdout ?? '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? '';
    if (/^Darwin$/i.test(first)) return { os: 'mac', studio: studioIn(sh), key };
    // A Unix shell that is not a Mac's (Linux) is no Studio machine; Git Bash or Cygwin on Windows falls through.
    if (sh.code === 0 && first && !/MINGW|MSYS|CYGWIN|Windows/i.test(first)) return { failed: 'os', key };
    const ps = await attempt(WINDOWS_PROBE, MACHINES_SSH_OPTIONS);
    if (broke(ps)) return { failed: 'reach', text: why(ps) };
    try {
      const answer = extractResult(ps.stdout);
      if (answer.os === 'windows') return { os: 'windows', studio: answer.studio === true, key };
    } catch { /* not PowerShell: no Windows PC */ }
    return { failed: 'os', key };
  }

  /**
   * Tests user@host and adds it. Answers the new machine, the checks, the
   * host key ({type, fingerprint, recorded} or null) and any warnings (Studio
   * not found: added anyway, MACHINES_ADD_WITHOUT_STUDIO); or throws a plain
   * one-line error with the step that failed ('reach' or 'os').
   * @param {*} body
   */
  async function add(body) {
    const c = check(body);
    if (!run) throw plainError('This gateway has no process runner, so it cannot run ssh.', UNAVAILABLE);
    const ssh = hubSsh(router);
    const vars = { user: c.user, host: c.host };
    const r = await probe(run, c, ssh);
    /** @param {string} constant @param {string} line @param {string} step @param {Record<string, *>} [detail] @returns {never} */
    const refuse = (constant, line, step, detail = {}) => {
      activity.decide({ constant, action: 'refuse', agentText: line, summary: `Didn't add ${c.address}: ${line}`, detail: { address: c.address, step, ...detail } });
      throw Object.assign(plainError(line, BAD_REQUEST, constant), { step });
    };
    if ('failed' in r && r.failed === 'reach') {
      const { line, pattern, constant } = sshFailureLine(r.text, vars);
      refuse(constant, line, 'reach', { matched: pattern });
    }
    if ('failed' in r) refuse('machines.MACHINES_ADD_OS', fill(MACHINES_ADD_OS_TEXT, vars), 'os', r.key ? { hostKey: r.key.fingerprint } : {});
    const found = /** @type {{os: 'mac'|'windows', studio: boolean, key: HostKey}} */ (r);
    const osWord = found.os === 'mac' ? 'Mac' : 'Windows';
    if (found.key?.recorded) {
      activity.decide({
        constant: 'machines.MACHINES_SSH_TRUST_ON_FIRST_USE', action: 'approve', machine: c.id,
        summary: `Trusted ${c.host}'s SSH key on first contact: ${found.key.fingerprint}`,
        detail: { address: c.address, hostKeyType: found.key.type, hostKey: found.key.fingerprint },
      });
    }
    if (!found.studio && !MACHINES_ADD_WITHOUT_STUDIO) throw Object.assign(plainError(fill(MACHINES_ADD_WITHOUT_STUDIO_TEXT, vars), BAD_REQUEST, 'machines.MACHINES_ADD_WITHOUT_STUDIO'), { step: 'studio' });
    const machine = {
      id: c.id, label: c.label, enabled: true,
      transport: { kind: /** @type {const} */ ('ssh'), command: ssh.command, args: [...MACHINES_SSH_OPTIONS, ...ssh.keyArgs, c.address, found.os === 'mac' ? MACHINES_SSH_REMOTE_MAC : MACHINES_SSH_REMOTE_WINDOWS], env: {} },
    };
    const keyNote = found.key ? `, host key ${found.key.fingerprint}` : '';
    registry.add(machine, { how: `over SSH (${osWord}) from the dashboard${keyNote}${found.studio ? '' : ', Roblox Studio not found'}` });
    /** @type {{step: string, text: string, reason: string}[]} */
    const warnings = [];
    if (!found.studio) {
      const text = fill(MACHINES_ADD_WITHOUT_STUDIO_TEXT, vars);
      activity.decide({
        constant: 'machines.MACHINES_ADD_WITHOUT_STUDIO', action: 'other', machine: c.id, agentText: text,
        summary: `Added ${c.id} without Roblox Studio: ${text}`,
        detail: { address: c.address, os: found.os, looked: found.os === 'mac' ? MACHINES_SSH_REMOTE_MAC : MACHINES_SSH_WINDOWS_STUDIO_FILE },
      });
      warnings.push({ step: 'studio', text, reason: 'machines.MACHINES_ADD_WITHOUT_STUDIO' });
    }
    return {
      machine: { id: c.id, label: c.label || c.id, os: found.os, reach: 'ssh' },
      steps: { reach: true, os: found.os, studio: found.studio },
      hostKey: found.key,
      warnings,
    };
  }

  return { check, add };
}

/** @typedef {ReturnType<typeof createSshAdd>} SshAdd */
