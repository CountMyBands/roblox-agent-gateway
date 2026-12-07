// The decisions behind `npm run release` (scripts/release.mjs), kept apart from its git, SSH and
// electron-builder calls so they can be tested (test/release-local.test.mjs).

/** What goes into the app (package.json build.files): a commit that changes none of these ships the same app. */
export const SHIPPABLE_PATHS = Object.freeze(["app", "src", "dashboard", "reference", "package.json", "package-lock.json", "LICENSE"]);

/** Every platform a release carries. */
export const PLATFORMS = Object.freeze(["win32-x64", "darwin-arm64"]);

/** @param {string} version @param {string} platform */
export const zipName = (version, platform) => `RAG-${version}-${platform}.zip`;

/** "3.0.184" from "v3.0.184", or null. @param {string} tag */
export function tagVersion(tag) {
  const m = /^v(\d+\.\d+\.\d+)$/.exec(String(tag || "").trim());
  return m ? m[1] : null;
}

/** Part by part as numbers. @param {string} a @param {string} b */
export function compareVersions(a, b) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  return 0;
}

/**
 * The next release version: one past the highest <base>.N among the tags (local and on GitHub), or <base>.1.
 * base is package.json's major.minor ("3.0").
 * @param {Iterable<string>} tags @param {string} base
 */
export function nextVersion(tags, base) {
  if (!/^\d+\.\d+$/.test(base)) throw new Error(`not a major.minor base: ${base}`);
  let top = 0;
  for (const tag of tags) {
    const v = tagVersion(tag);
    if (v && v.startsWith(`${base}.`)) top = Math.max(top, Number(v.split(".")[2]));
  }
  return `${base}.${top + 1}`;
}

/** The highest release version among the tags on one commit, or null. @param {Iterable<string>} tags */
export function highestTagVersion(tags) {
  const versions = [...tags].map(tagVersion).filter((v) => v !== null);
  return versions.sort(compareVersions).at(-1) ?? null;
}

/**
 * What a release run does for a commit.
 *  reuse: the commit already has a release tag; build only what is not staged yet (nothing when all is).
 *  skip:  nothing that goes into the app changed since the last release; the hub keeps that version.
 *  new:   a new version.
 * @param {{headVersion: string|null, lastVersion: string|null, shippableChanged: boolean, force?: boolean, next: () => string}} o
 * @returns {{action: 'reuse'|'skip'|'new', version: string}}
 */
export function planRelease({ headVersion, lastVersion, shippableChanged, force = false, next }) {
  if (headVersion) return { action: "reuse", version: headVersion };
  if (lastVersion && !shippableChanged && !force) return { action: "skip", version: lastVersion };
  return { action: "new", version: next() };
}

/**
 * The platforms still to build: the wanted ones minus those a staged manifest already lists.
 * @param {string[]} wanted @param {{assets?: {platform: string}[]}|null} staged
 */
export function missingPlatforms(wanted, staged) {
  const have = new Set((staged?.assets ?? []).map((asset) => asset.platform));
  return wanted.filter((platform) => !have.has(platform));
}

/**
 * The staged release folders to delete: all but the newest `keep`, never those in `protect` (the one just staged,
 * the one the live hub runs: after a rollback that may be older than the newest).
 * @param {string[]} versions @param {number} keep @param {string|(string|null)[]} protect
 */
export function pruneList(versions, keep, protect) {
  const sorted = versions.filter((v) => /^\d+\.\d+\.\d+$/.test(v)).sort(compareVersions);
  const kept = new Set([...sorted.slice(-Math.max(1, keep)), ...[protect].flat()]);
  return sorted.filter((v) => !kept.has(v));
}

/**
 * The SSH command for a machine in machines.json without its remote command (the last argument, StudioMCP),
 * so release.mjs can run its own command with the gateway's own key and options.
 * @param {{id: string, transport?: {kind?: string, command?: string, args?: string[]}}|undefined} machine
 * @returns {{command: string, args: string[]}}
 */
export function sshFor(machine) {
  const t = machine?.transport;
  if (!machine || t?.kind !== "ssh" || !t.command || !Array.isArray(t.args) || t.args.length < 2) {
    throw new Error(`machine '${machine?.id ?? "?"}' is not reached over SSH in machines.json`);
  }
  return { command: t.command, args: t.args.slice(0, -1) };
}

/**
 * The Mac to build on: the machine named `wanted`, else the first machine in machines.json reached over
 * SSH whose Studio MCP command is a Mac app (or that says it is a Mac). Undefined when there is none.
 * @param {{id: string, os?: string, transport?: {kind?: string, command?: string, args?: string[]}}[]} machines
 * @param {string|null} [wanted]
 */
export function macBuilder(machines, wanted = null) {
  if (wanted) return machines.find((m) => m.id === wanted);
  const isMac = (/** @type {*} */ m) => m.os === "mac" || /\.app\/|\/Applications\//.test(String(m.transport?.args?.at(-1) ?? ""));
  return machines.find((m) => m.transport?.kind === "ssh" && isMac(m));
}

/**
 * The line `npm run release` prints when it is done, for the deploy and its log.
 * @param {{action: string, version: string, staged: string|null, uploaded: boolean|null, seconds: number}} o
 */
export function summaryLine({ action, version, staged, uploaded, seconds }) {
  const parts = [`${action === "skip" ? "nothing new to release; the hub stays on" : action === "reuse" ? "release" : "released"} ${version}`];
  if (staged) parts.push(`staged for devices in ${staged}`);
  if (uploaded === true) parts.push("archived on GitHub");
  if (uploaded === false) parts.push("NOT archived on GitHub (see above)");
  parts.push(`${seconds} s`);
  return parts.join("; ");
}
