// Keeps the app on a Mac signed with that Mac's own identity
// (electron/mac/sign-app.sh), so the privacy permissions macOS gives
// "Roblox Agent Gateway" survive every update. A release is ad-hoc signed;
// the first time a version starts unsigned-by-us, it hands itself to a small
// detached script that waits for it to quit, signs the bundle, and opens it
// again. The updater signs each new version before opening it, so normally
// this happens once, on the first start of the first version that has it.
const { execFile, spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const SIGN_SOURCE = path.join(__dirname, "mac", "sign-app.sh");
// One try per build per half hour: a Mac that cannot sign keeps running
// ad-hoc (and says so in its Permissions window) instead of restarting forever.
const RETRY_MS = 30 * 60 * 1000;

const shQuote = (text) => `'${String(text).replace(/'/g, `'\\''`)}'`;

const signingDir = (dataRoot) => path.join(dataRoot, "signing");

// The .app bundle this process runs from, or null outside one.
function bundleOf(execPath = process.execPath) {
  const bundle = execPath.split("/Contents/MacOS/")[0];
  return bundle.endsWith(".app") ? bundle : null;
}

// The script lives in app.asar, which /bin/sh cannot read; a copy in the
// signing folder is what runs (and what the updater's swap script calls).
function installSignScript(dataRoot) {
  const dir = signingDir(dataRoot);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = path.join(dir, "sign-app.sh");
  fs.writeFileSync(target, fs.readFileSync(SIGN_SOURCE), { mode: 0o700 });
  return target;
}

function designatedRequirement(bundle) {
  return new Promise((resolve) => {
    execFile("codesign", ["-d", "-r-", bundle], { timeout: 20_000 }, (_error, stdout, stderr) => {
      const match = /designated => (.*)/.exec(`${stdout}\n${stderr}`);
      resolve(match ? match[1].trim() : null);
    });
  });
}

// Whether a designated requirement is this Mac's identity's.
function isStable(requirement, identity) {
  if (!requirement || !identity) return false;
  const hash = identity.trim().toLowerCase();
  return /certificate (leaf|root) = H"([0-9a-f]+)"/i.test(requirement) && requirement.toLowerCase().includes(`h"${hash}"`);
}

async function signatureStatus({ dataRoot, bundle = bundleOf() }) {
  if (!bundle) return { stable: false, bundle: null, requirement: null, detail: "not running from an app bundle" };
  let identity = null;
  try { identity = fs.readFileSync(path.join(signingDir(dataRoot), "identity.sha1"), "utf8").trim(); } catch {}
  const requirement = await designatedRequirement(bundle);
  const stable = isStable(requirement, identity);
  return {
    stable,
    bundle,
    identity,
    requirement,
    detail: stable
      ? "Signed with this Mac's own identity: permissions stay granted across updates."
      : /cdhash/.test(requirement || "") ? "Ad-hoc signed: macOS would forget its permissions at the next update." : "Not signed with this Mac's identity yet.",
  };
}

// The script that signs the bundle once this process (pid) has quit, then
// opens it again.
function resignScript({ pid, bundle, signScript, dir, log }) {
  return `#!/bin/sh
exec >>${shQuote(log)} 2>&1
echo "[$(date)] waiting for pid ${pid} to quit, then signing ${bundle}"
while kill -0 ${pid} 2>/dev/null; do sleep 0.5; done
sh ${shQuote(signScript)} ${shQuote(bundle)} ${shQuote(dir)}
open ${shQuote(bundle)} --args --hidden
`;
}

// Call before anything else starts. Answers { restarting: true } when the
// caller must quit at once (the script signs and reopens the app), else the
// signature's status.
async function ensureStableSignature({ app, dataRoot, log = () => {} }) {
  if (process.platform !== "darwin" || !app.isPackaged) return { stable: false, skipped: true };
  let signScript;
  try { signScript = installSignScript(dataRoot); }
  catch (error) { log(`could not install sign-app.sh: ${error.message}`); return { stable: false, error: error.message }; }
  const status = await signatureStatus({ dataRoot });
  if (status.stable || !status.bundle) return status;

  const dir = signingDir(dataRoot);
  const attemptFile = path.join(dir, "attempt.json");
  let attempt = null;
  try { attempt = JSON.parse(fs.readFileSync(attemptFile, "utf8")); } catch {}
  // The same code as last time means that try failed (signing changes the
  // requirement); a new build, even of the same version, gets its own try.
  if (attempt?.requirement === status.requirement && Date.now() - Number(attempt.at) < RETRY_MS) {
    log(`still not signed with this Mac's identity after a try at ${new Date(attempt.at).toISOString()}; see ${path.join(dir, "sign.log")}`);
    return { ...status, failed: true };
  }
  fs.writeFileSync(attemptFile, JSON.stringify({ version: app.getVersion(), requirement: status.requirement, at: Date.now() }));
  const script = path.join(dir, "resign.sh");
  fs.writeFileSync(script, resignScript({ pid: process.pid, bundle: status.bundle, signScript, dir, log: path.join(dir, "sign.log") }), { mode: 0o700 });
  spawn("/bin/sh", [script], { detached: true, stdio: "ignore" }).unref();
  log(`signing ${status.bundle} with this Mac's own identity (it was: ${status.requirement}); the app reopens by itself`);
  return { ...status, restarting: true };
}

module.exports = { ensureStableSignature, signatureStatus, installSignScript, isStable, resignScript, bundleOf, signingDir };
