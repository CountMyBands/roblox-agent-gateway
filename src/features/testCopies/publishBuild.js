// @ts-check
// publish_place: one pushed commit of a game, published as its place's live
// version, for a place the user listed in Places agents can publish
// (uploads.publish.placesAgentsCanPublish; listing it is the approval, so there
// is no card). A call:
//
//   1. checks the list, the commit (on the remote's default branch) and the
//      Publish key (universe-places:write for that game), before any work;
//   2. exports the commit (buildSource.js) and serves it with Rojo as a build
//      server of its own (the Rojo feature's addBuild: nobody else sees it);
//   3. makes a fresh test copy of the place on a playtest machine whose app can
//      hand a file back (no hub save first: no other Studio is touched), syncs
//      the build server into it once, saves it there and reads the file back;
//   4. closes the copy, then posts the file to Open Cloud Place Publishing with
//      the Publish key (launch/publish.js), and records the publish in History.
//
// Publishes to one place run one at a time (the next call waits for the one
// before it); no cap, no retry: a failure is the answer. dry_run stops right
// before the post and says what would have gone up, for a place that is not
// listed yet too. Open Cloud's Place Publishing takes no version notes, so the
// build's label, commit and linked commits are in the answer and in History.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { errorText } from '../../core/text.js';
import { baseName } from '../../machines/placeHost.js';
import { servedPlaceIds } from './project.js';
import { exportBuild as defaultExportBuild } from './buildSource.js';
import {
  TEST_COPIES_PUBLISH_BUILDS_FOLDER, TEST_COPIES_PUBLISH_SERVE_WAIT_MS, TEST_COPIES_PUBLISH_COMMIT_PATTERN, TEST_COPIES_PUBLISH_SAVED_STATUSES,
  TEST_COPIES_PUBLISH_NO_MACHINE_TEXT, TEST_COPIES_PUBLISH_NO_KEY_TEXT, TEST_COPIES_PUBLISH_LABEL_MAX_CHARS,
} from '../../constants/testCopies.js';

const RULE = 'uploads.publish.placesAgentsCanPublish';
const SHORT_SHA = 10; // not-a-rule: how many sha characters a label shows
const ID_BYTES = 4; // not-a-rule: a folder name's random part

/**
 * @typedef {import('./copies.js').TestCopies} TestCopies
 * @typedef {import('../launch/publish.js').Publisher} Publisher
 * @typedef {{find: (q: *) => {project: *}|{error: string}, addBuild: (file: string) => {project: *}|{error: string}, removeBuild: (id: string) => Promise<void>, waitRunning: (p: *, ms: number) => Promise<boolean>}} BuildServers
 * @typedef {object} PublishDeps
 * @property {import('../../rules/registry.js').Registry} rules
 * @property {import('../../core/activity.js').Activity} activity
 * @property {string} dataDir
 * @property {TestCopies} copies
 * @property {() => BuildServers|null} servers     the Rojo feature's project store (find, addBuild, removeBuild, waitRunning)
 * @property {(fullId: string) => Promise<{status: string, error?: string}>} save   save_place on the copy
 * @property {(machine: string) => *} hostFor        the launch feature's place host of a machine
 * @property {() => Publisher|null} publisher       the Publish key's Open Cloud publisher
 * @property {(placeId: number) => Promise<number|null>} universeOf
 * @property {typeof defaultExportBuild} [exportBuild]
 */

/** @param {PublishDeps} d */
export function createPublishBuild(d) {
  const { rules, activity, dataDir, copies } = d;
  const exportBuild = d.exportBuild ?? defaultExportBuild;
  /** @type {Map<number, Promise<unknown>>} the last publish asked for each place: the next one waits for it */
  const line = new Map();

  /** One publish's refusal or failure, as an answer. @param {string} error @param {Record<string, *>} [more] */
  const failed = (error, more = {}) => ({ ok: false, error, ...more });

  /**
   * @param {Record<string, *>} args {project, commit, build_label?, place_id?, linked_commits?, dry_run?}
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
    const run = before.catch(() => {}).then(() => build({ project, placeId, universeId: /** @type {number} */ (universeId), publisher, commit, label, linkedCommits, dryRun, listed, keyProblem, session: callCtx.session }));
    line.set(placeId, run);
    try { return await run; } finally { if (line.get(placeId) === run) line.delete(placeId); }
  }

  /**
   * The build and the post.
   * @param {{project: *, placeId: number, universeId: number, publisher: Publisher, commit: string, label: string, linkedCommits: Record<string, string>, dryRun: boolean, listed: boolean, keyProblem: string|null, session?: string}} o
   */
  async function build({ project, placeId, universeId, publisher, commit, label, linkedCommits, dryRun, listed, keyProblem, session }) {
    const servers = /** @type {BuildServers} */ (d.servers());
    const dest = path.join(dataDir, TEST_COPIES_PUBLISH_BUILDS_FOLDER, `${commit.slice(0, SHORT_SHA)}-${crypto.randomBytes(ID_BYTES).toString('hex')}`);
    /** @type {string|null} */
    let buildId = null;
    /** @type {string|null} */
    let target = null;
    try {
      const source = await exportBuild({ projectPath: project.projectPath, commit, dest, linkedCommits });
      if ('error' in source) return failed(`Did not publish: ${source.error}`, source.missing ? { missing: source.missing } : {});
      const sha = source.commit;
      const title = `${label ? `${label} ` : ''}${sha.slice(0, SHORT_SHA)}`;
      const added = servers.addBuild(source.projectFile);
      if ('error' in added) return failed(`Did not publish: the build's Rojo server did not start: ${added.error}`);
      buildId = added.project.id;
      if (!await servers.waitRunning(added.project, TEST_COPIES_PUBLISH_SERVE_WAIT_MS)) return failed(`Did not publish: the build's Rojo server for ${sha.slice(0, SHORT_SHA)} did not answer.`);

      // A fresh copy of the place, synced once from the build server, on a machine that can hand the file back.
      const made = /** @type {Record<string, *>} */ (await copies.open({ project: project.id, place_id: placeId, purpose: `Publish ${title}` }, {
        noHubSave: true, syncFrom: /** @type {string} */ (buildId),
        accepts: (_machine, reach) => typeof reach?.host?.readPlace === 'function',
      }));
      target = made?.opened?.target_studio_id ?? null;
      if (!made?.ok || !target) {
        const why = String(made?.error ?? made?.opened?.message ?? 'the copy did not open');
        return failed(`Did not publish: ${/can't hand a place file back/.test(why) ? TEST_COPIES_PUBLISH_NO_MACHINE_TEXT : `the build copy failed: ${why}`}`);
      }
      if (made.rojo_sync?.synced !== true) return failed(`Did not publish: the build's files were not synced into the copy (${made.rojo_sync?.error ?? made.rojo_sync?.skipped ?? 'no sync'}).`);
      // TEST_COPIES_PUBLISH_MISSING_TEXT: a sync that left changes out is a partial tree too.
      if (made.rojo_sync.not_applied) return failed(`Did not publish: Rojo could not apply part of the build in the copy: ${JSON.stringify(made.rojo_sync.not_applied)}`);
      const saved = await d.save(target);
      if (!TEST_COPIES_PUBLISH_SAVED_STATUSES.includes(saved.status)) return failed(`Did not publish: the build copy did not save (${saved.status}${saved.error ? `: ${saved.error}` : ''}).`);
      const machine = String(made.machine);
      const reach = d.hostFor(machine);
      if (!reach?.host?.readPlace) return failed(`Did not publish: ${TEST_COPIES_PUBLISH_NO_MACHINE_TEXT}`);
      /** @type {Buffer} */
      let bytes;
      try { bytes = await reach.host.readPlace(baseName(String(made.file))); } catch (e) { return failed(`Did not publish: the saved build could not be read back from '${machine}': ${errorText(e)}`); }
      await copies.closeCopy(target, 'publish_place: the build is read back');
      target = null;

      /** @type {Record<string, *>} */
      const built = {
        project: project.name, place_id: placeId, universe_id: universeId, commit: sha, branch: source.branch, build: title,
        linked: source.linked, from_folder: source.fromFolder, machine, bytes: bytes.length,
      };
      const who = session ? { session } : {};
      if (dryRun) {
        return {
          ok: true, dry_run: true, ...built,
          would_publish: listed && !keyProblem,
          ...(!listed ? { not_listed: activity.decide({ rule: RULE, action: 'other', summary: `A dry run of ${project.name} for place ${placeId}, which is not on Places agents can publish`, detail: { place: placeId } }).forAgent() } : {}),
          ...(keyProblem ? { key_problem: keyProblem } : {}),
          message: `Dry run: built ${title} (${bytes.length} bytes) for place ${placeId}; nothing was published.`,
        };
      }
      const posted = await publisher.publishBytes({ placeId, universeId, bytes });
      if (!posted.ok) {
        activity.event({ type: 'place-publish-failed', message: `Publish of ${project.name} ${title} to place ${placeId} failed: ${posted.error}`, ...built, ...who, error: posted.error });
        return failed(`Did not publish: Roblox refused it: ${posted.error}`, { ...built, ...(posted.busy ? { busy: true } : {}) });
      }
      // History: shown as an upload is (the same for anyone who called it).
      activity.event({ type: 'place-published', message: `Published ${project.name} ${title} to place ${placeId} as version ${posted.version ?? '?'}`, ...built, ...who, version: posted.version });
      return { ok: true, ...built, version: posted.version, message: `Published ${title} to place ${placeId} as version ${posted.version ?? '(Roblox gave no number)'}.` };
    } catch (e) {
      return failed(`Did not publish: ${errorText(e)}`);
    } finally {
      if (target) await copies.closeCopy(target, 'publish_place ended').catch(() => {});
      if (buildId) await servers.removeBuild(buildId).catch(() => {});
      await fs.promises.rm(dest, { recursive: true, force: true }).catch(() => {});
    }
  }

  return { publish };
}

/** @typedef {ReturnType<typeof createPublishBuild>} PublishBuild */

