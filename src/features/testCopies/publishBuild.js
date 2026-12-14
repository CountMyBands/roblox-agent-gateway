// @ts-check
// publish_place: one pushed commit of a game, published as its place's live version, for a place the user listed in
// Places agents can publish (uploads.publish.placesAgentsCanPublish; listing it is the approval, so there is no
// card). Everything runs on the hub; no Studio is involved. A call:
//
//   1. checks the list, the commit and the Publish key (universe-places:write for that game), before any work;
//   2. downloads the place's current version (the test copies' download);
//   3. exports the commit (buildSource.js), builds it with Rojo and reads its build server's tree; the same build for
//      the commit publish_place last published to the place (the record), for the drift and removal checks;
//   4. merges the build into the download with Lune (placeMerge.js): the Rojo-managed trees are synced as the Rojo
//      plugin would sync them, everything else stays as it was;
//   5. lists what Lune can't write of the place, on which instances (TEST_COPIES_PUBLISH_LOST_TEXT; it publishes
//      anyway); refuses when a snapshot property could not be set, when the place's code drifted from the last published commit
//      (TEST_COPIES_PUBLISH_DRIFT_REFUSES), or when the merge removes more than the commit does
//      (TEST_COPIES_PUBLISH_REMOVALS_REFUSE); a dry run stops here and answers the change list;
//   6. posts the merged file to Open Cloud Place Publishing with the Publish key (launch/publish.js), records the
//      commit for the next publish's checks, and answers the change list, the versions and the timings.
//
// Publishes to one place run one at a time (the next call waits for the one before it); no cap, no retry: a failure
// is the answer. Open Cloud's Place Publishing takes no version notes, so the build's label, commit and linked commits
// are in the answer and in History.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { errorText, fill } from '../../core/text.js';
import { servedPlaceIds } from './project.js';
import { exportBuild as defaultExportBuild } from './buildSource.js';
import { readTree as defaultReadTree } from './placeMerge.js';
import { lossText } from './placeFile.js';
import {
  TEST_COPIES_PUBLISH_BUILDS_FOLDER, TEST_COPIES_PUBLISH_SERVE_WAIT_MS, TEST_COPIES_PUBLISH_COMMIT_PATTERN,
  TEST_COPIES_PUBLISH_NO_KEY_TEXT, TEST_COPIES_PUBLISH_LABEL_MAX_CHARS, TEST_COPIES_PUBLISH_RECORD_FILE,
  TEST_COPIES_PUBLISH_LOST_TEXT, TEST_COPIES_PUBLISH_DRIFT_REFUSES,
  TEST_COPIES_PUBLISH_DRIFT_TEXT, TEST_COPIES_PUBLISH_REMOVALS_REFUSE, TEST_COPIES_PUBLISH_REMOVES_TEXT, TEST_COPIES_PUBLISH_ACCEPT_REMOVALS_TEXT,
  TEST_COPIES_PUBLISH_LIVE_CHECK_TEXT,
} from '../../constants/testCopies.js';

const RULE = 'uploads.publish.placesAgentsCanPublish';
const SHORT_SHA = 10; // not-a-rule: how many sha characters a label shows
const ID_BYTES = 4; // not-a-rule: a folder name's random part
const SECOND = 1000; // not-a-rule: ms per second
const TENTHS = 10; // not-a-rule: seconds shown to a tenth

/**
 * @typedef {import('./copies.js').TestCopies} TestCopies
 * @typedef {import('../launch/publish.js').Publisher} Publisher
 * @typedef {import('./placeMerge.js').PlaceMerge} PlaceMerge
 * @typedef {{find: (q: *) => {project: *}|{error: string}, addBuild: (file: string) => {project: *}|{error: string}, removeBuild: (id: string) => Promise<void>, waitRunning: (p: *, ms: number) => Promise<boolean>}} BuildServers
 * @typedef {{commit: string, linked: {repo: string, commit: string}[], version: number|null, at: string}} Published
 * @typedef {object} PublishDeps
 * @property {import('../../rules/registry.js').Registry} rules
 * @property {import('../../core/activity.js').Activity} activity
 * @property {string} dataDir
 * @property {Pick<TestCopies, 'downloadPlace'>} copies
 * @property {() => BuildServers|null} servers     the Rojo feature's project store (find, addBuild, removeBuild, waitRunning)
 * @property {PlaceMerge} merger                    rojo build and the Lune merge (placeMerge.js)
 * @property {() => Publisher|null} publisher       the Publish key's Open Cloud publisher
 * @property {(placeId: number) => Promise<number|null>} universeOf
 * @property {typeof defaultExportBuild} [exportBuild]
 * @property {typeof defaultReadTree} [readTree]
 * @property {() => number} [now]
 */

/** A list from Lune's JSON, where an empty list comes as {}. @param {*} x @returns {*[]} */
const list = (x) => (Array.isArray(x) ? x : []);

/**
 * What two lists of removals do not share, entry by entry (a path removed twice is two entries).
 * @param {string[]} removed what the build removes, unexplained @param {string[]} accepted accept_removals
 * @returns {{missing: string[], extra: string[]}}
 */
export function difference(removed, accepted) {
  const left = [...accepted];
  /** @type {string[]} */
  const missing = [];
  for (const r of removed) {
    const at = left.indexOf(r);
    if (at < 0) missing.push(r); else left.splice(at, 1);
  }
  return { missing, extra: left };
}

/** @param {PublishDeps} d */
export function createPublishBuild(d) {
  const { rules, activity, dataDir, copies, merger } = d;
  const exportBuild = d.exportBuild ?? defaultExportBuild;
  const readTree = d.readTree ?? defaultReadTree;
  const now = d.now ?? Date.now;
  const recordFile = path.join(dataDir, TEST_COPIES_PUBLISH_RECORD_FILE);
  /** @type {Map<number, Promise<unknown>>} the last publish asked for each place: the next one waits for it */
  const line = new Map();

  /** A publish's refusal or failure, as an answer. @param {string} error @param {Record<string, *>} [more] */
  const failed = (error, more = {}) => ({ ok: false, error, ...more });

  /** @returns {Record<string, Published>} */
  function records() {
    try { return JSON.parse(fs.readFileSync(recordFile, 'utf8')); } catch { return {}; }
  }

  /**
   * The commit publish_place last published to a place: its record, else the last publish in History.
   * @param {number} placeId @returns {Published|null}
   */
  function lastPublished(placeId) {
    const own = records()[String(placeId)];
    if (own?.commit) return own;
    const entries = activity.list().filter((/** @type {*} */ e) => e.kind === 'event' && e.type === 'place-published' && Number(e.place_id) === placeId && e.commit);
    const last = /** @type {*} */ (entries[entries.length - 1]);
    return last ? { commit: String(last.commit), linked: list(last.linked), version: Number.isInteger(last.version) ? last.version : null, at: String(last.at ?? '') } : null;
  }

  /** @param {number} placeId @param {Published} p */
  function record(placeId, p) {
    const all = records();
    all[String(placeId)] = p;
    fs.mkdirSync(path.dirname(recordFile), { recursive: true });
    fs.writeFileSync(`${recordFile}.tmp`, JSON.stringify(all, null, 2));
    fs.renameSync(`${recordFile}.tmp`, recordFile);
  }

  /**
   * @param {Record<string, *>} args {project, commit, build_label?, place_id?, linked_commits?, dry_run?, accept_removals?}
   * @param {{session?: string}} [callCtx] the call's MCP session: History names who called next to the publish
   */
  async function publish(args = {}, callCtx = {}) {
    const servers = d.servers();
    if (!servers) return failed('This gateway has no Rojo feature to build with.');
    const found = servers.find(args.project);
    if ('error' in found) return failed(found.error);
    const project = found.project;
    // The build is read from the game's repo on the hub; a project served from another machine has its files there.
    if (project.host) return failed(`${project.name} is served from '${project.host}', so its repo is not on the hub: publish_place builds from a repo on the hub. Add the game's project on the hub (rojo_projects), then publish it.`);
    const served = servedPlaceIds(project);
    const asked = args.place_id == null ? null : Number(args.place_id);
    const placeId = asked ?? (served.length === 1 ? served[0] : null);
    if (!placeId || (served.length && !served.includes(placeId))) {
      return failed(served.length > 1 && asked == null
        ? `${project.name} serves ${served.length} places (${served.join(', ')}); name the one to publish in place_id.`
        : `${project.name} does not serve place ${asked ?? '(none)'}; publish_place publishes a project's own place (its servePlaceIds: ${served.join(', ') || 'none'}).`);
    }
    const commit = String(args.commit ?? '').trim();
    if (!new RegExp(TEST_COPIES_PUBLISH_COMMIT_PATTERN).test(commit)) return failed(`commit must be a pushed commit's sha (7 to 40 hex characters), got '${commit}'.`);
    const label = String(args.build_label ?? '').trim().slice(0, TEST_COPIES_PUBLISH_LABEL_MAX_CHARS);
    const linkedCommits = /** @type {Record<string, string>} */ (args.linked_commits && typeof args.linked_commits === 'object' ? args.linked_commits : {});
    const dryRun = args.dry_run === true;
    const accept = args.accept_removals ?? [];
    if (!Array.isArray(accept) || accept.some((x) => typeof x !== 'string')) return failed('accept_removals must be a list of removals, each exactly as a dry run\'s unexplained_removals names it.');

    // Places agents can publish: listing the place is the approval. A dry run never posts, so it goes on and says so.
    const listed = /** @type {string[]} */ (rules.get(RULE) ?? []).includes(String(placeId));
    if (!listed && !dryRun) {
      const decision = activity.decide({ rule: RULE, action: 'refuse', summary: `Refused to publish ${project.name} to place ${placeId}: it is not on Places agents can publish`, detail: { place: placeId } });
      return failed(decision.forAgent(), { refused: true });
    }
    const publisher = d.publisher();
    if (!publisher) return failed(TEST_COPIES_PUBLISH_NO_KEY_TEXT);
    /** @type {number|null} */
    let universeId = null;
    try { universeId = await d.universeOf(placeId); } catch (e) { return failed(`Could not look up place ${placeId}'s game: ${errorText(e)}`); }
    if (!universeId) return failed(`Place ${placeId} has no game Roblox can find, so it can't be published.`);
    const keyProblem = await publisher.whyNot(universeId);
    if (keyProblem && !dryRun) return failed(`${keyProblem} ${TEST_COPIES_PUBLISH_NO_KEY_TEXT}`);

    // One at a time per place: this call starts when the one before it ended (however it ended).
    const before = line.get(placeId) ?? Promise.resolve();
    const run = before.catch(() => {}).then(() => build({ project, placeId, universeId: /** @type {number} */ (universeId), publisher, commit, label, linkedCommits, dryRun, listed, keyProblem, accept, session: callCtx.session }));
    line.set(placeId, run);
    try { return await run; } finally { if (line.get(placeId) === run) line.delete(placeId); }
  }

  /**
   * A build server's tree for an export: served on its own, read, ended.
   * @param {BuildServers} servers @param {string} projectFile
   */
  async function treeOf(servers, projectFile) {
    const added = servers.addBuild(projectFile);
    if ('error' in added) throw new Error(`the build's Rojo server did not start: ${added.error}`);
    try {
      if (!await servers.waitRunning(added.project, TEST_COPIES_PUBLISH_SERVE_WAIT_MS)) throw new Error("the build's Rojo server did not answer");
      return await readTree(added.project.port);
    } finally {
      await servers.removeBuild(added.project.id).catch(() => {});
    }
  }

  /**
   * The build, the merge, the checks and the post.
   * @param {{project: *, placeId: number, universeId: number, publisher: Publisher, commit: string, label: string, linkedCommits: Record<string, string>, dryRun: boolean, listed: boolean, keyProblem: string|null, accept: string[], session?: string}} o
   */
  async function build({ project, placeId, universeId, publisher, commit, label, linkedCommits, dryRun, listed, keyProblem, accept, session }) {
    const servers = /** @type {BuildServers} */ (d.servers());
    const dest = path.join(dataDir, TEST_COPIES_PUBLISH_BUILDS_FOLDER, `${commit.slice(0, SHORT_SHA)}-${crypto.randomBytes(ID_BYTES).toString('hex')}`);
    /** @type {Record<string, number>} seconds each step took */
    const timings = {};
    const started = now();
    const seconds = (/** @type {number} */ ms) => Math.round(ms / SECOND * TENTHS) / TENTHS;
    /** @template T @param {string} step @param {() => Promise<T>} task @returns {Promise<T>} */
    const timed = async (step, task) => {
      const at = now();
      try { return await task(); } finally { timings[`${step}_s`] = seconds(now() - at); }
    };
    try {
      await fs.promises.mkdir(dest, { recursive: true });
      /** @type {Buffer} */
      let download;
      try { ({ bytes: download } = await timed('download', () => copies.downloadPlace(placeId))); } catch (e) { return failed(`Did not publish: place ${placeId}'s current version could not be downloaded: ${errorText(e)}`, { timings }); }

      const source = await timed('export', () => exportBuild({ projectPath: project.projectPath, commit, dest: path.join(dest, 'build'), linkedCommits }));
      if ('error' in source) return failed(`Did not publish: ${source.error}`, source.missing ? { missing: source.missing } : {});
      const sha = source.commit;
      const title = `${label ? `${label} ` : ''}${sha.slice(0, SHORT_SHA)}`;
      const previous = lastPublished(placeId);
      /** @type {string|null} */
      let prevBuild = null;
      if (previous) {
        const pins = Object.fromEntries(list(previous.linked).map((l) => [String(l.repo), String(l.commit)]));
        const old = await timed('export_previous', () => exportBuild({ projectPath: project.projectPath, commit: previous.commit, dest: path.join(dest, 'previous'), linkedCommits: pins }));
        if ('error' in old) return failed(`Did not publish: ${previous.commit.slice(0, SHORT_SHA)} (the last commit publish_place published to place ${placeId}) could not be exported for the drift check: ${old.error}`, { timings });
        prevBuild = await timed('build_previous', () => merger.build(old.projectFile, path.join(dest, 'previous.rbxl')));
      }
      const built = await timed('build', () => merger.build(source.projectFile, path.join(dest, 'build.rbxl')));
      const tree = await timed('tree', () => treeOf(servers, source.projectFile));
      const merged = await timed('merge', () => merger.merge({ dir: dest, download, build: built, tree, prevBuild }));
      const r = merged.report;

      /** @type {Record<string, *>} */
      const answer = {
        project: project.name, place_id: placeId, universe_id: universeId, commit: sha, branch: source.branch, build: title,
        linked: source.linked, from_folder: source.fromFolder,
        changes: {
          scripts: { added: list(r.scripts?.added), changed: list(r.scripts?.changed), removed: list(r.scripts?.removed) },
          instances: r.instances,
          removed: list(r.removed).map((x) => `${x.path} (${x.class})`),
          properties_set: r.properties ?? {},
          properties_not_read: r.skipped ?? {},
        },
        drift: previous
          ? { against: previous.commit, scripts_checked: r.drift?.checked ?? 0, changed: list(r.drift?.changed), missing: list(r.drift?.missing) }
          : 'not checked: publish_place has no earlier publish of this place on record',
        lost: merged.losses,
        ...(merged.losses.length ? { lost_note: fill(TEST_COPIES_PUBLISH_LOST_TEXT, { list: merged.losses.map(lossText).join('; ') }) } : {}),
        bytes: merged.bytes?.length ?? null,
        version_before: previous?.version ?? null,
        timings,
      };
      const problems = list(r.problems);
      if (problems.length || !merged.bytes) return failed(`Did not publish: the merge failed: ${problems.join('; ') || 'no merged file'}`, answer);
      const notSet = list(r.notSet);
      if (notSet.length) return failed(`Did not publish: Lune could not set part of the build: ${notSet.map((x) => `${x.path}.${x.property} (${x.error})`).join('; ')}`, answer);
      const drifted = [...list(r.drift?.changed).map((p) => `${p} (changed)`), ...list(r.drift?.missing).map((p) => `${p} (missing)`)];
      if (TEST_COPIES_PUBLISH_DRIFT_REFUSES && previous && drifted.length) {
        return failed(fill(TEST_COPIES_PUBLISH_DRIFT_TEXT, { commit: previous.commit.slice(0, SHORT_SHA), list: drifted.join(', ') }), answer);
      }
      const unexplained = list(r.removed).filter((x) => !x.explained).map((x) => `${x.path} (${x.class})`);
      if (TEST_COPIES_PUBLISH_REMOVALS_REFUSE && accept.length) {
        const { missing, extra } = difference(unexplained, accept);
        if (missing.length || extra.length) {
          return failed(fill(TEST_COPIES_PUBLISH_ACCEPT_REMOVALS_TEXT, { missing: missing.join(', ') || 'none', extra: extra.join(', ') || 'none' }), { ...answer, unexplained_removals: unexplained, accept_removals: { missing, extra } });
        }
        answer.accepted_removals = [...accept];
      } else if (TEST_COPIES_PUBLISH_REMOVALS_REFUSE && unexplained.length) {
        return failed(fill(TEST_COPIES_PUBLISH_REMOVES_TEXT, { list: unexplained.join(', ') }), { ...answer, unexplained_removals: unexplained });
      }

      const bytes = merged.bytes;
      const who = session ? { session } : {};
      if (dryRun) {
        timings.total_s = seconds(now() - started);
        return {
          ok: true, dry_run: true, ...answer,
          would_publish: listed && !keyProblem,
          ...(!listed ? { not_listed: activity.decide({ rule: RULE, action: 'other', summary: `A dry run of ${project.name} for place ${placeId}, which is not on Places agents can publish`, detail: { place: placeId } }).forAgent() } : {}),
          ...(keyProblem ? { key_problem: keyProblem } : {}),
          message: `Dry run: merged ${title} into place ${placeId}'s current version (${bytes.length} bytes); nothing was published.`,
        };
      }
      const posted = await timed('post', () => publisher.publishBytes({ placeId, universeId, bytes }));
      timings.total_s = seconds(now() - started);
      const facts = {
        project: project.name, place_id: placeId, universe_id: universeId, commit: sha, branch: source.branch, build: title, linked: source.linked, from_folder: source.fromFolder, bytes: bytes.length,
        ...(answer.accepted_removals ? { accepted_removals: answer.accepted_removals } : {}),
        ...(merged.losses.length ? { lost: merged.losses } : {}),
      };
      const acceptedText = (answer.accepted_removals ? `, deleting ${answer.accepted_removals.length} instance(s) the user accepted: ${answer.accepted_removals.join(', ')}` : '')
        + (answer.lost_note ? `. ${answer.lost_note}` : '');
      if (!posted.ok) {
        activity.event({ type: 'place-publish-failed', message: `Publish of ${project.name} ${title} to place ${placeId} failed: ${posted.error}`, ...facts, ...who, error: posted.error });
        return failed(`Did not publish: Roblox refused it: ${posted.error}`, { ...answer, ...(posted.busy ? { busy: true } : {}) });
      }
      record(placeId, { commit: sha, linked: source.linked.map((l) => ({ repo: l.repo, commit: l.commit })), version: posted.version, at: new Date(now()).toISOString() });
      // History: shown as an upload is (the same for anyone who called it).
      activity.event({ type: 'place-published', message: `Published ${project.name} ${title} to place ${placeId} as version ${posted.version ?? '?'}${acceptedText}`, ...facts, ...who, version: posted.version });
      return {
        ok: true, ...answer, version: posted.version, live_check: TEST_COPIES_PUBLISH_LIVE_CHECK_TEXT,
        message: `Published ${title} to place ${placeId} as version ${posted.version ?? '(Roblox gave no number)'}.`,
      };
    } catch (e) {
      return failed(`Did not publish: ${errorText(e)}`, { timings });
    } finally {
      await fs.promises.rm(dest, { recursive: true, force: true }).catch(() => {});
    }
  }

  return { publish, lastPublished };
}

/** @typedef {ReturnType<typeof createPublishBuild>} PublishBuild */
