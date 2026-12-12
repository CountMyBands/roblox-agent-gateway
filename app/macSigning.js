// @ts-check
// Keeps the app on a Mac signed with that Mac's own identity
// (MAC_SIGNING_MODE 'localIdentity'; mac/sign-app.sh), so the privacy
// permissions macOS gives "Roblox Agent Gateway" survive every update. A
// release is ad-hoc signed; the first time a version starts unsigned-by-us,
// it hands itself to a small detached script that waits for it to quit, signs
// the bundle, and opens it again (hidden: MAC_SIGNING_REOPEN_HIDDEN). The
// updater signs each new version before opening it, so normally this happens
// once. A build that could not be signed gets one try per
// MAC_SIGNING_RETRY_MINUTES, so a Mac that cannot sign keeps running instead
// of restarting for ever. A release its builder Mac signed with a Developer ID
// (and Apple notarized) is stable as it is, on every Mac, and never re-signed
// (isDeveloperId; sign-app.sh leaves it alone too).
//
// codesign and the scripts start through the injected runner
// (src/machines/hosts/run.js; main.js passes the real one).
// v2: electron/mac-signing.cjs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAC_SIGNING_CODESIGN_TIMEOUT_MS, MAC_SIGNING_MODE, MAC_SIGNING_REOPEN_HIDDEN, MAC_SIGNING_RETRY_MINUTES } from '../src/constants/app.js';
import { DATA_V2_FOLDER_NAME } from '../src/constants/data.js';

/** v2's data folder on this Mac, where a Mac that ran v2 keeps its signing identity (DATA_V2_FOLDER_NAME). @param {string} [home] */
export const defaultV2Folder = (home = os.homedir()) => path.join(home, 'Library', 'Application Support', DATA_V2_FOLDER_NAME);

/** The signing script in this package; a copy in the data folder is what runs (app.asar cannot be read by /bin/sh). */
export const SIGN_SOURCE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'mac', 'sign-app.sh');
const MINUTE = 60 * 1000; // not-a-rule: ms per minute
const OWNER_ONLY = 0o700; // not-a-rule: POSIX mode (owner only)

/** @param {string} text */
const shQuote = (text) => `'${String(text).replace(/'/g, `'\\''`)}'`;

/** The files that make an identity (sign-app.sh): all three, none empty. */
const IDENTITY_FILES = ['identity.sha1', 'keychain-password', 'rag-signing.keychain-db'];
/** @param {string} dir */
export const hasIdentity = (dir) => IDENTITY_FILES.every((name) => { try { return fs.statSync(path.join(dir, name)).size > 0; } catch { return false; } });

/**
 * The folder with this Mac's signing identity. v2's (<v2 data>/signing) wins when it holds one: macOS keeps each
 * privacy grant with the certificate the app was signed with, so the grants a person gave v2 work only while v3 signs
 * with that same certificate. v3 once made its own identity beside its own data and every grant went Off
 * at the cut-over. A Mac that never ran v2 makes one in <data>/signing.
 * @param {string} dataDir @param {{v2Dir?: string}} [o]
 */
export function signingDir(dataDir, { v2Dir = defaultV2Folder() } = {}) {
  const v2 = path.join(v2Dir, 'signing');
  return hasIdentity(v2) ? v2 : path.join(dataDir, 'signing');
}

/** The .app bundle this process runs from, or null outside one. @param {string} [execPath] */
export function bundleOf(execPath = process.execPath) {
  const bundle = execPath.split('/Contents/MacOS/')[0];
  return bundle.endsWith('.app') ? bundle : null;
}

/** Copies sign-app.sh into the signing folder and answers its path. @param {string} dataDir */
export function installSignScript(dataDir, { v2Dir = defaultV2Folder() } = {}) {
  const dir = signingDir(dataDir, { v2Dir });
  fs.mkdirSync(dir, { recursive: true, mode: OWNER_ONLY });
  const target = path.join(dir, 'sign-app.sh');
  fs.writeFileSync(target, fs.readFileSync(SIGN_SOURCE), { mode: OWNER_ONLY });
  return target;
}

/**
 * Whether a designated requirement is a Developer ID's (scripts/release-build-mac.sh signs a release with one when its
 * builder Mac holds one): Apple's anchor and the team (certificate leaf[subject.OU]), the same for every version, so
 * macOS keeps the grants across updates and the app is left as Apple notarized it (re-signing would undo that).
 * @param {string|null} requirement
 */
export function isDeveloperId(requirement) {
  return Boolean(requirement && /anchor apple generic/.test(requirement) && /certificate leaf\[subject\.OU\]/.test(requirement));
}

/** Whether a designated requirement is this Mac's identity's, or a Developer ID's. @param {string|null} requirement @param {string|null} identity */
export function isStable(requirement, identity) {
  if (isDeveloperId(requirement)) return true;
  if (!requirement || !identity) return false;
  const hash = identity.trim().toLowerCase();
  return /certificate (leaf|root) = H"([0-9a-f]+)"/i.test(requirement) && requirement.toLowerCase().includes(`h"${hash}"`);
}

/**
 * @param {import('../src/machines/hosts/common.js').Run} run @param {string} bundle @returns {Promise<string|null>}
 */
async function designatedRequirement(run, bundle) {
  try {
    const r = await run('codesign', ['-d', '-r-', bundle], { timeoutMs: MAC_SIGNING_CODESIGN_TIMEOUT_MS });
    const match = /designated => (.*)/.exec(`${r.stdout}\n${r.stderr}`);
    return match ? match[1].trim() : null;
  } catch { return null; }
}

/**
 * @param {{dataDir: string, run: import('../src/machines/hosts/common.js').Run, bundle?: string|null, v2Dir?: string}} o
 */
export async function signatureStatus({ dataDir, run, bundle = bundleOf(), v2Dir = defaultV2Folder() }) {
  if (!bundle) return { stable: false, bundle: null, requirement: null, detail: 'not running from an app bundle' };
  // Opened where it was unzipped, macOS runs a read-only copy (App Translocation): signing can never write it, so
  // "restart to fix" would never fix it (GUALA 2026-12-12). The app has to be moved first.
  if (/\/AppTranslocation\//.test(bundle)) {
    return { stable: false, translocated: true, bundle, requirement: null, detail: `macOS runs this app from a read-only copy (App Translocation) because it was opened where it was unzipped; move ${path.basename(bundle)} into Applications and open it from there.` };
  }
  let identity = null;
  try { identity = fs.readFileSync(path.join(signingDir(dataDir, { v2Dir }), 'identity.sha1'), 'utf8').trim(); } catch { /* not made yet */ }
  const requirement = await designatedRequirement(run, bundle);
  const stable = isStable(requirement, identity);
  return {
    stable, bundle, identity, requirement,
    detail: isDeveloperId(requirement)
      ? 'Signed by its developer and notarized by Apple: permissions stay granted across updates.'
      : stable
      ? "Signed with this Mac's own identity: permissions stay granted across updates."
      : /cdhash/.test(requirement || '') ? 'Ad-hoc signed: macOS would forget its permissions at the next update.' : "Not signed with this Mac's identity yet.",
  };
}

/**
 * The script that signs the bundle once this process (pid) has quit, then opens it again.
 * @param {{pid: number, bundle: string, signScript: string, dir: string, log: string}} o
 */
export function resignScript({ pid, bundle, signScript, dir, log }) {
  return [
    '#!/bin/sh',
    `exec >>${shQuote(log)} 2>&1`,
    `echo "[$(date)] waiting for pid ${pid} to quit, then signing ${bundle}"`,
    `while kill -0 ${pid} 2>/dev/null; do sleep 0.5; done`,
    `sh ${shQuote(signScript)} ${shQuote(bundle)} ${shQuote(dir)}`,
    `open ${shQuote(bundle)}${MAC_SIGNING_REOPEN_HIDDEN ? ' --args --hidden' : ''}`,
    '',
  ].join('\n');
}

/**
 * Call before anything else starts. Answers {restarting: true} when the caller must quit at once (the script signs
 * and reopens the app), else the signature's status.
 * @param {{app: {isPackaged: boolean, getVersion: () => string}, dataDir: string, run: import('../src/machines/hosts/common.js').Run, log?: (line: string) => void, platform?: string, pid?: number, bundle?: string|null, now?: () => number, v2Dir?: string}} o
 */
export async function ensureStableSignature({ app, dataDir, run, log = () => {}, platform = process.platform, pid = process.pid, bundle = bundleOf(), now = Date.now, v2Dir = defaultV2Folder() }) {
  if (platform !== 'darwin' || !app.isPackaged || MAC_SIGNING_MODE !== 'localIdentity') return { stable: false, skipped: true };
  let signScript;
  try { signScript = installSignScript(dataDir, { v2Dir }); } catch (e) { log(`could not install sign-app.sh: ${/** @type {Error} */ (e).message}`); return { stable: false, error: /** @type {Error} */ (e).message }; }
  const status = await signatureStatus({ dataDir, run, bundle, v2Dir });
  if (status.stable || !status.bundle) return status;
  // A read-only copy can't be signed: no quit-and-sign that can only fail; the window says to move the app.
  if (status.translocated) { log(`not signing: ${status.detail}`); return status; }

  const dir = signingDir(dataDir, { v2Dir });
  const attemptFile = path.join(dir, 'attempt.json');
  let attempt = null;
  try { attempt = JSON.parse(fs.readFileSync(attemptFile, 'utf8')); } catch { /* first try */ }
  // The same code as last time means that try failed (signing changes the requirement); a new build gets its own try.
  if (attempt?.requirement === status.requirement && now() - Number(attempt.at) < MAC_SIGNING_RETRY_MINUTES * MINUTE) {
    log(`still not signed with this Mac's identity after a try at ${new Date(attempt.at).toISOString()}; see ${path.join(dir, 'sign.log')}`);
    return { ...status, failed: true };
  }
  fs.writeFileSync(attemptFile, JSON.stringify({ version: app.getVersion(), requirement: status.requirement, at: now() }));
  const script = path.join(dir, 'resign.sh');
  fs.writeFileSync(script, resignScript({ pid, bundle: status.bundle, signScript, dir, log: path.join(dir, 'sign.log') }), { mode: OWNER_ONLY });
  await run('/bin/sh', [script], { detached: true });
  log(`signing ${status.bundle} with this Mac's own identity (it was: ${status.requirement}); the app reopens by itself`);
  return { ...status, restarting: true };
}
