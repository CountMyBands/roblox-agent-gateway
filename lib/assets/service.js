// The approval side of the gateway: every tool that would make something
// permanent on Roblox becomes a request in the queue and waits for a human.
// Roblox is only ever reached through roblox.js, and only RequestQueue runs an
// upload - which is where the upload lock is checked, at the last moment.
//
// Every tool is a batch, and every batch belongs to ONE open Studio: the
// caller names it with target_studio_id, and the gateway reads the place id,
// the universe and the creator (game.CreatorType / game.CreatorId) out of that
// Studio. Uploads are created under that creator - the group when the place is
// a group's, the user otherwise - signed by whichever account is active.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import express from "express";

import * as roblox from "./roblox.js";
import { ASSET_LIMITS, canPreview, formatBytes, probeFile } from "./media.js";
import { DefinitionError, applyId, readDefinition, rewritePreview, uploadName } from "./luafile.js";
import { Ledger, RequestQueue } from "./requests.js";
import { AttributionError, withAttribution } from "./attribution.js";
import { AccountStore, KEY_USES, USE_FOR_TYPE } from "./accounts.js";
import { DEFAULT_REVIEW, REVIEW_EFFORTS, REVIEW_TIMEOUT_MS, isModelName, resolveCommand, runReview, hasCompleteCoverage, screeningSplit, worthScreening } from "./review.js";
import { importLegacyState } from "./migrate.js";
import { bleedPng } from "./bleed.js";

export class ToolError extends Error {}

// approveClear / denyViolations act on a screening verdict. approveWithoutImages
// sends anything that carries no image at all straight through - only images
// are ever screened, so a request without one has nothing to wait for.
// approveUnreviewable is the narrower older rule: nothing to see AND nothing to
// play. Any request that carries an image always needs a verdict or a human.
const DEFAULT_AUTO_DECIDE = { approveClear: true, denyViolations: true, approveWithoutImages: true, approveUnreviewable: true };
const IMAGE_EXTENSIONS = new Set(ASSET_LIMITS.Image.extensions);
const isImageFile = (file) => IMAGE_EXTENSIONS.has(path.extname(file).toLowerCase());
export const DEFAULT_ASSET_CONFIG = {
  approvalWaitMs: 110000,
  requestTtlHours: 24,
  maxHistory: 200,
  notify: { sound: true, bringToFront: false },
  uploadsLocked: false,
  // chipng-style alpha bleeding on every PNG before it goes up.
  bleedImages: true,
};

const MAX_BATCH = 50;
const errorText = (error) => (error instanceof Error ? error.message : String(error));

// The screening left this file out of the upload: the error its entry reports,
// or null. Every runner checks it before sending an entry's file anywhere.
const SCREENED_OUT = "screening: ";
const screenedOut = (request, fileIndex) => {
  const entry = fileIndex >= 0 ? (request.screenedOut || []).find((item) => item.index === fileIndex) : null;
  return entry ? `${SCREENED_OUT}${entry.reason}` : null;
};
// Which file a batch row carries: a media row is its own file, the others point
// at their icon (or -1 for none).
const rowFile = (row) => row.fileIndex ?? row.index ?? -1;
const robux = (amount) => `${Number(amount).toLocaleString("en-US")} Robux`;
const isRecord = (value) => value && typeof value === "object" && !Array.isArray(value);

// A file name is usually already the asset name - "rusty_shovel.png" and
// "RustyShovel.png" both want to read "Rusty Shovel" on the card.
export const nameFromFile = (file) => path.basename(file, path.extname(file))
  .replace(/[_-]+/g, " ")
  .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
  .replace(/\s+/g, " ")
  .trim()
  .replace(/\b[a-z][a-z0-9]*\b/g, (word) => word[0].toUpperCase() + word.slice(1));

const ASSET_NOTES = {
  Image: "Images are permanent - Open Cloud cannot update or replace one after upload.",
  Audio: "Audio cannot be updated after upload, counts against the account's monthly audio quota (100/month ID-verified, 10/month otherwise), and moderation can lag a few minutes behind the id.",
  Video: "Video cannot be updated after upload and is capped at 20 uploads per day for ID-verified 13+ accounts.",
  Model: "Models import as a Model container of MeshParts and upload as a package.",
  Animation: "Animations must have been authored in Studio; only .rbxm/.rbxmx round-trip correctly. Animation assets cannot be deleted afterwards, only archived.",
};

// Each media tool: the request type on the card, the Open Cloud asset type,
// and the argument that carries the batch. Open Cloud's own Mesh type only
// takes re-uploads from Asset Delivery, so a mesh file goes up as a Model -
// Roblox's importer turns it into MeshParts - and is then inserted.
const MEDIA_TOOLS = {
  upload_images: { type: "Images", assetType: "Image", itemsKey: "images", noun: "image" },
  upload_audios: { type: "Audios", assetType: "Audio", itemsKey: "audios", noun: "audio file" },
  upload_videos: { type: "Videos", assetType: "Video", itemsKey: "videos", noun: "video" },
  upload_models: { type: "Models", assetType: "Model", itemsKey: "models", noun: "model" },
  upload_meshes: { type: "Meshes", assetType: "Model", itemsKey: "meshes", noun: "mesh", plural: "meshes", extensions: [".fbx", ".gltf", ".glb"], insert: true },
};
const plural = (spec) => spec.plural || `${spec.noun}s`;
const extensionsFor = (spec) => spec.extensions || ASSET_LIMITS[spec.assetType].extensions;
const DEFAULT_INSERT_PARENT = "game.Workspace";

export function createAssetService({ dataRoot, config, saveConfig, log, events, studio, endpoint, importLegacy = true }) {
  fs.mkdirSync(dataRoot, { recursive: true });

  // Anything the standalone asset gateway left behind comes across once.
  const imported = importLegacy ? importLegacyState(dataRoot, { log }) : null;
  if (imported?.config) for (const [key, value] of Object.entries(imported.config)) if (config[key] === undefined) config[key] = value;
  for (const [key, value] of Object.entries(DEFAULT_ASSET_CONFIG)) if (config[key] === undefined) config[key] = structuredClone(value);
  config.review = { ...DEFAULT_REVIEW, ...(config.review || {}) };
  config.autoDecide = { ...DEFAULT_AUTO_DECIDE, ...(config.autoDecide || {}) };
  if (imported) config.migratedFrom = imported.source;
  saveConfig();

  // A launch flag, not a setting: --lock-uploads forces the lock on for the
  // whole run and cannot be turned off from the UI or the API.
  const FORCED_LOCK = process.argv.includes("--lock-uploads") || process.env.STUDIO_GATEWAY_LOCK_UPLOADS === "1";
  if (FORCED_LOCK) config.uploadsLocked = true;

  const queue = new RequestQueue({ dataDir: dataRoot, maxHistory: config.maxHistory, ttlHours: config.requestTtlHours });
  const ledger = new Ledger(dataRoot);
  const accounts = new AccountStore(dataRoot);

  // When locked, an approval still records the decision but nothing is sent to
  // Roblox. Checked at the last possible moment, inside the queue.
  queue.beforeRun = () => {
    if (FORCED_LOCK) throw new Error("UPLOADS ARE LOCKED by the --lock-uploads launch flag, so nothing was sent to Roblox. Restart the gateway without the flag.");
    if (config.uploadsLocked) throw new Error("UPLOADS ARE LOCKED in the Assets settings, so nothing was sent to Roblox. Unlock it there when you are ready to upload for real.");
  };

  const willScreen = (request) => Boolean(config.review?.enabled) && worthScreening(request);
  const hasReviewableMedia = (request) => (request.files || []).some(canPreview);
  const hasImages = (request) => (request.files || []).some(isImageFile);
  // An image - an upload, or an icon on a pass, product or badge - always
  // needs the screening's verdict or a human's eyes, even in a format the
  // model cannot be shown. Anything without one has nothing to wait for when
  // approveWithoutImages is on: audio, video, models, iconless passes and
  // products, badge renames. The narrower approveUnreviewable rule passes only
  // what has nothing to see AND nothing to play. Holding those in a queue just
  // stalls the agent.
  const autoApproveReason = (request) => {
    if (hasImages(request) || willScreen(request)) return null;
    if (config.autoDecide?.approveWithoutImages) return "no-images";
    if (config.autoDecide?.approveUnreviewable && !hasReviewableMedia(request)) return "nothing-to-review";
    return null;
  };
  const willAutoApprove = (request) => autoApproveReason(request) !== null;
  const announceIfWaiting = (request) => { if (request.state === "pending") events.emit("request", request); };

  queue.on("created", (request) => {
    log({ type: "assets", id: request.id, tool: request.tool, message: `request #${request.id} created: ${request.title}` });
    if (!willScreen(request) && !willAutoApprove(request)) announceIfWaiting(request);
  });
  queue.on("changed", (request) => { if (request) events.emit("changed", request); });

  // ------------------------------------------------------------ credentials

  // Who SIGNS the upload is the active account. Who OWNS the asset is the
  // place's creator - a group or a user - read out of the target Studio.
  function credentialsNow(place, kind) {
    const account = accounts.active();
    const described = account ? accounts.describe(account) : null;
    const use = kind ? USE_FOR_TYPE[kind] || null : null;
    const creator = place ? { type: place.creatorType === "Group" ? "group" : "user", id: String(place.creatorId) } : null;
    return {
      accountId: account?.id || null,
      label: described?.label || "no account selected",
      userId: described?.userId ? String(described.userId) : null,
      apiKey: accounts.keyFor(account, use),
      cookie: account?.cookie || "",
      creator,
    };
  }

  // What is missing, phrased for a human. A request you cannot upload yet is
  // still worth seeing, so this is never thrown at request time.
  function credentialProblems(credentials, { cookie = false } = {}) {
    const problems = [];
    if (!credentials.apiKey) problems.push("no Open Cloud API key on the active account for this kind of asset");
    if (cookie && !credentials.cookie) problems.push("no .ROBLOSECURITY cookie on the active account (badge icons need one)");
    if (credentials.creator?.type === "user" && credentials.userId && credentials.creator.id !== credentials.userId) {
      problems.push(`the place belongs to user ${credentials.creator.id} but the active account is user ${credentials.userId} - an Open Cloud key can only publish as its own user, so switch to that user's account`);
    }
    return problems;
  }

  // Only ever called at approval time, when something is actually about to leave.
  function requireCredentials(place, kind, needs = {}) {
    const credentials = credentialsNow(place, kind);
    const problems = credentialProblems(credentials, needs);
    if (problems.length) throw new Error(`Cannot upload: ${problems.join("; ")}. Fix it on the Assets > Accounts tab and approve again.`);
    return credentials;
  }

  function credentialBanner(credentials, needs) {
    const problems = credentialProblems(credentials, needs);
    if (!problems.length) return null;
    return { level: "warn", text: `This cannot be uploaded yet: ${problems.join("; ")}. The request is still here, and the screening still runs.` };
  }

  async function accountsView() {
    const list = accounts.list();
    await Promise.all(list.map(async (account) => {
      const userId = account.identity?.id || account.userId;
      if (userId) account.avatar = await roblox.avatarHeadshot(userId);
    }));
    return { accounts: list, active: list.find((account) => account.isActive) || null };
  }

  // ----------------------------------------------------- the target Studio

  // Which Studio, which place, which creator. The Studio is the unit of
  // everything here: an unpublished place, or one whose creator cannot be
  // read, is refused before anything is queued.
  async function targetContext(args, kind, needs = {}) {
    const target = studio.parseTargetStudioId(args.target_studio_id);
    if (target.problem) throw new ToolError(`Every asset tool needs target_studio_id: the open Studio whose place this belongs to. ${target.problem}`);
    const place = await studio.requirePlace(target);
    const credentials = credentialsNow(place, kind);
    const [game, icon, creatorLabel] = await Promise.all([
      roblox.gameInfo(place.universeId),
      roblox.gameIcon(place.universeId),
      roblox.creatorLabel(credentials.creator),
    ]);
    const project = {
      target: target.fullId,
      machine: target.machine,
      placeId: place.placeId,
      universeId: place.universeId,
      name: place.name,
      creatorType: place.creatorType,
      creatorId: place.creatorId,
      game: { name: game?.name || place.name, icon, playing: game?.playing, visits: game?.visits },
    };
    const fields = [
      { label: "Studio", value: target.fullId, mono: true },
      { label: "Place", value: `${place.name} (${place.placeId})`, strong: true },
      { label: "Universe", value: String(place.universeId), mono: true },
      { label: "Creator", value: `${creatorLabel || `${place.creatorType.toLowerCase()} ${place.creatorId}`} · from the place` },
      { label: "Uploads as", value: credentials.label },
    ];
    return { target, place, credentials, project, fields, credentialWarning: credentialBanner(credentials, needs) };
  }

  const requestBase = (tool, type, context, args) => ({
    tool,
    type,
    account: context.credentials.label,
    accountId: context.credentials.accountId,
    model: args.model,
    target: context.target.fullId,
    project: context.project,
    editable: {},
  });

  function ledgerBanner(hash, name) {
    const previous = ledger.lookup(hash);
    if (!previous) return null;
    return { level: "warn", text: `${name}: this exact file was already uploaded on ${new Date(previous.at).toLocaleString()} as ${previous.assetType} ${previous.assetId}. Approving creates a second copy.` };
  }

  // ------------------------------------------------------- alpha bleeding

  // With bleedImages on, every PNG headed for Roblox - uploads and icons alike -
  // is bled first into a staged copy, and that copy is what gets probed and
  // snapshotted. The card, the screening and the ledger all see exactly the
  // bytes that will be uploaded. The copies only live until the queue has
  // snapshotted them, so dispose() runs once the request exists (or failed to).
  //
  // Removal is best effort. On Windows a scanner (Bitdefender, Defender) can
  // still hold a just-written copy open, which leaves it delete-pending and its
  // directory ENOTEMPTY for a moment: rmSync retries that, and anything still
  // left is logged and swept on the next start. A leftover copy must never turn
  // a request that was already created into a reported failure - the agent
  // would retry it and upload everything twice.
  const stagingRoot = path.join(dataRoot, "staging");
  const removeStaged = (directory) => {
    try {
      fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch (error) {
      log({ type: "assets", message: `could not remove staged copies in ${directory}: ${errorText(error)}` });
    }
  };
  // Staged copies only live while a request is being built, so any here now
  // were left by an earlier run.
  if (fs.existsSync(stagingRoot)) for (const entry of fs.readdirSync(stagingRoot)) removeStaged(path.join(stagingRoot, entry));
  function imageStage() {
    const directories = [];
    const skipped = [];
    let seen = 0;
    let bled = 0;
    return {
      prepare(file) {
        const resolved = path.resolve(file);
        if (!config.bleedImages || path.extname(resolved).toLowerCase() !== ".png" || !fs.existsSync(resolved)) return resolved;
        seen += 1;
        let output;
        try {
          const input = fs.readFileSync(resolved);
          // Past the pixel cap the card blocks it anyway; do not decode it.
          const side = ASSET_LIMITS.Image.maxPixels;
          if (input.length >= 24 && (input.readUInt32BE(16) > side || input.readUInt32BE(20) > side)) return resolved;
          output = bleedPng(input);
        } catch (error) {
          skipped.push(`${path.basename(resolved)} (${errorText(error)})`);
          return resolved;
        }
        if (!output) return resolved;
        const directory = path.join(stagingRoot, crypto.randomUUID());
        fs.mkdirSync(directory, { recursive: true });
        directories.push(directory);
        const target = path.join(directory, path.basename(resolved));
        fs.writeFileSync(target, output);
        bled += 1;
        return target;
      },
      banners() {
        const banners = [];
        if (bled) banners.push({ level: "info", text: `Transparent edges were bled on ${bled} of ${seen} PNG${seen === 1 ? "" : "s"} (chipng), so they will not go dark when Roblox scales them. The preview is exactly what uploads. Turn this off under Assets > Settings.` });
        if (skipped.length) banners.push({ level: "warn", text: `Could not bleed the edges of ${skipped.join(", ")} - uploading as-is.` });
        return banners;
      },
      dispose() {
        for (const directory of directories) removeStaged(directory);
      },
    };
  }

  const fileUrl = (requestId, index) => `/api/assets/requests/${requestId}/file?i=${index}`;
  const previewKind = (file) => (file.mimeType.startsWith("audio") ? "audio" : file.mimeType.startsWith("video") ? "video" : file.mimeType.startsWith("image") ? "image" : "file");

  // ------------------------------------------------------- list arguments

  function batchItems(args, key, { allowFolder = false, extensions = [] } = {}) {
    let items = Array.isArray(args[key]) ? args[key] : null;
    if (!items && allowFolder && args.folder) {
      const folder = path.resolve(String(args.folder));
      if (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) throw new ToolError(`No such folder: ${folder}`);
      const accepted = new Set(extensions);
      items = fs.readdirSync(folder).filter((entry) => accepted.has(path.extname(entry).toLowerCase())).sort().map((entry) => ({ file: path.join(folder, entry) }));
      if (!items.length) throw new ToolError(`No ${extensions.join("/")} files in ${folder}.`);
    }
    if (!items) throw new ToolError(allowFolder ? `Give '${key}' (a list) or 'folder' (a directory).` : `'${key}' must be a list with at least one entry.`);
    if (!items.length) throw new ToolError(`'${key}' is empty - nothing to do.`);
    if (items.length > MAX_BATCH) throw new ToolError(`${items.length} entries is too many for one approval; split it into batches of ${MAX_BATCH} or fewer.`);
    return items.map((item, index) => {
      if (typeof item === "string") return { file: item };
      if (!isRecord(item)) throw new ToolError(`'${key}[${index}]' must be an object.`);
      return item;
    });
  }

  // ------------------------------------------------------- media uploads

  // One card, one decision, every file on it.
  async function mediaBatchRequest(tool, args) {
    const spec = MEDIA_TOOLS[tool];
    const { assetType } = spec;
    const extensions = extensionsFor(spec);
    const context = await targetContext(args, spec.type);
    const rawItems = batchItems(args, spec.itemsKey, { allowFolder: true, extensions });

    // Where inserted meshes go, resolved in the Studio now: a bad path is
    // refused here rather than discovered after a permanent upload.
    let insertParent = null;
    if (spec.insert) {
      const parentPath = String(args.parent ?? DEFAULT_INSERT_PARENT).trim() || DEFAULT_INSERT_PARENT;
      try {
        insertParent = { path: parentPath, resolved: await studio.resolveInsertParent(context.target, parentPath) };
      } catch (error) {
        throw new ToolError(errorText(error));
      }
    }

    const seen = new Set();
    const items = [];
    for (const [index, item] of rawItems.entries()) {
      const file = item.file ? path.resolve(String(item.file)) : null;
      if (!file) throw new ToolError(`'${spec.itemsKey}[${index}]' needs a file.`);
      const asset = file;
      const defaultName = nameFromFile(file);
      if (!extensions.includes(path.extname(file).toLowerCase())) throw new ToolError(`${file} is not accepted for ${spec.type.toLowerCase()}: the gateway uploads ${extensions.join(", ")}.`);
      const dedupe = file.toLowerCase();
      if (seen.has(dedupe)) throw new ToolError(`${file} is listed twice in this batch.`);
      seen.add(dedupe);
      items.push({ file, asset, name: String(item.name || defaultName).trim(), description: item.description });
      if (!items.at(-1).name) throw new ToolError(`'${spec.itemsKey}[${index}]' needs a name.`);
    }

    const stage = imageStage();
    try {
      const probed = await Promise.all(items.map((item) => probeFile(assetType === "Image" ? stage.prepare(item.file) : item.file, assetType)));
      const jobs = items.map((item, index) => ({
        ...item,
        description: withAttribution(item.description ?? args.description, args.model),
        probe: probed[index],
      }));
      const shared = withAttribution(args.description, args.model);

      const banners = [];
      if (context.credentialWarning) banners.push(context.credentialWarning);
      banners.push(...stage.banners());
      for (const job of jobs) {
        const duplicate = ledgerBanner(job.probe.hash, job.name);
        if (duplicate) banners.unshift(duplicate);
        for (const warning of job.probe.warnings) {
          banners.unshift({ level: job.probe.blocking.includes(warning) ? "danger" : "warn", text: `${job.name}: ${warning}` });
        }
      }
      // One unapprovable file blocks the batch: it is a single decision, and
      // the rest can be sent again without it.
      const blockers = jobs.flatMap((job) => job.probe.blocking.map((text) => `${job.name}: ${text}`));
      const totalBytes = jobs.reduce((sum, job) => sum + job.probe.bytes, 0);
      const place = context.place;

      const request = queue.create({
        ...requestBase(tool, spec.type, context, args),
        title: `Upload ${jobs.length} ${jobs.length === 1 ? spec.noun : plural(spec)}`,
        subtitle: jobs.map((job) => job.name).join(", ").slice(0, 120),
        fields: [
          { label: spec.type, value: String(jobs.length), strong: true },
          ...context.fields,
          ...(insertParent ? [{ label: "Inserts into", value: insertParent.resolved, mono: true }] : []),
          { label: "Total size", value: formatBytes(totalBytes) },
          { label: "Description", value: shared, block: true },
        ],
        banners,
        files: jobs.map((job) => job.probe.path),
        fileHashes: jobs.map((job) => job.probe.hash),
        blocked: blockers.length > 0,
        blockedReason: blockers[0] || null,
        batchKind: "media",
        batch: jobs.map((job, index) => ({
          index,
          name: job.name,
          asset: job.asset,
          fileName: path.basename(job.probe.path),
          kind: previewKind(job.probe),
          mimeType: job.probe.mimeType,
          dimensions: job.probe.width ? `${job.probe.width} x ${job.probe.height}` : "",
          duration: job.probe.durationLabel || "",
          bytesLabel: job.probe.bytesLabel,
          description: job.description,
          url: null,
        })),
        preview: null,
      }, async (approved, progress, media) => {
        const now = requireCredentials(place, spec.type);
        const results = [];
        for (const [index, job] of jobs.entries()) {
          const skipped = screenedOut(approved, index);
          if (skipped) { results.push({ asset: job.asset, name: job.name, ok: false, error: skipped }); continue; }
          progress(`Uploading ${index + 1} of ${jobs.length} as ${now.label}: ${job.name}`);
          try {
            const assetId = await roblox.createAsset({
              apiKey: now.apiKey,
              assetType,
              displayName: job.name,
              description: job.description,
              creator: now.creator,
              filePath: approved.files[index],
              fileContent: media[index],
              onTick: (attempt) => progress(`${job.name}: waiting for Roblox to finish processing (${attempt * 2}s)...`),
            });
            ledger.record(job.probe.hash, { assetId, assetType, name: job.name, universeId: place.universeId, creatorType: place.creatorType, creatorId: place.creatorId });
            const entry = { asset: job.asset, name: job.name, ok: true, id: assetId, reference: `rbxassetid://${assetId}` };
            // The upload is permanent whatever happens next, so a failed
            // insert is reported on the entry, never as a failed upload.
            if (insertParent) {
              progress(`Inserting ${job.name} into ${insertParent.resolved} in ${context.target.fullId}...`);
              try {
                const inserted = await studio.insertAsset(context.target, { assetId, name: job.name, parentPath: insertParent.path });
                entry.inserted = { ok: true, path: inserted.path, className: inserted.className, meshParts: inserted.meshParts };
              } catch (error) {
                entry.inserted = { ok: false, error: errorText(error) };
              }
            }
            results.push(entry);
          } catch (error) {
            results.push({ asset: job.asset, name: job.name, ok: false, error: errorText(error) });
          }
        }
        return summarize(results, now.label);
      });

      for (const row of request.batch) row.url = fileUrl(request.id, row.index);
      const kinds = new Set(request.batch.map((row) => row.kind));
      if (kinds.has("image") && kinds.size === 1) request.preview = { kind: "gallery", urls: request.batch.map((row) => row.url) };
      else if (request.batch[0].kind === "audio" || request.batch[0].kind === "video") request.preview = { kind: request.batch[0].kind, url: request.batch[0].url, mimeType: request.batch[0].mimeType };
      return request;
    } finally {
      stage.dispose();
    }
  }

  // Every one failing is a failure; some failing is a result you still need,
  // because the ones that worked are permanent and must be reported back.
  function summarize(results, account) {
    const failed = results.filter((entry) => !entry.ok);
    if (results.length && failed.length === results.length) {
      // The screening's skips are not why the rest failed.
      const first = failed.find((entry) => !String(entry.error).startsWith(SCREENED_OUT)) || failed[0];
      const error = new Error(`All ${results.length} failed. First error: ${first.error}`);
      error.items = results;
      throw error;
    }
    return { items: results, uploaded: results.length - failed.length, failed: failed.length, account };
  }

  // -------------------------------------------------- passes and products

  async function monetizationRequest(tool, args) {
    const isPass = tool === "upload_game_passes";
    const kind = isPass ? "gamepass" : "product";
    const type = isPass ? "Gamepasses" : "Products";
    const noun = isPass ? "gamepass" : "developer product";
    const itemsKey = isPass ? "game_passes" : "products";
    const context = await targetContext(args, type);
    const rawItems = batchItems(args, itemsKey);

    const stage = imageStage();
    try {
      const jobs = [];
      for (const [index, item] of rawItems.entries()) {
        if (!item.definition) throw new ToolError(`'${itemsKey}[${index}]' needs a definition (.lua file path).`);
        const option = String(item.option || "Default");
        const definition = readDefinition(String(item.definition), { kind, option });
        if (kind === "product" && item.price == null) throw new ToolError(`${path.basename(definition.path)}: price is required for a developer product.`);
        const price = item.price ?? definition.price;
        if (price == null) throw new ToolError(`${path.basename(definition.path)}: no price given and no Price = N in the definition.`);
        if (!Number.isInteger(Number(price)) || Number(price) < 0) throw new ToolError(`${path.basename(definition.path)}: price must be a whole number of Robux.`);
        const name = uploadName(definition.name, option);
        if (jobs.some((job) => job.name.toLowerCase() === name.toLowerCase())) throw new ToolError(`"${name}" appears twice in this batch.`);
        jobs.push({
          definition, option, name,
          price: Number(price),
          description: withAttribution(item.description ?? definition.description, args.model),
          icon: item.icon ? await probeFile(stage.prepare(String(item.icon)), "Image") : null,
        });
      }

      const place = context.place;
      const existing = isPass
        ? await roblox.listGamePasses(place.universeId)
        : await roblox.listDeveloperProducts(context.credentials.apiKey, place.universeId);
      const taken = new Set((existing || []).map((entry) => String(entry.name).toLowerCase()));

      const banners = [];
      if (context.credentialWarning) banners.push(context.credentialWarning);
      banners.push(...stage.banners());
      for (const job of jobs) {
        if (taken.has(job.name.toLowerCase())) banners.unshift({ level: "danger", text: `A ${noun} named "${job.name}" already exists in this universe. Roblox rejects duplicate names, so that one will fail.` });
        for (const warning of job.icon?.warnings || []) banners.unshift({ level: job.icon.blocking.includes(warning) ? "danger" : "warn", text: `${job.name} icon: ${warning}` });
      }
      const blockers = jobs.flatMap((job) => (job.icon?.blocking || []).map((text) => `${job.name} icon: ${text}`));
      const files = jobs.filter((job) => job.icon).map((job) => job.icon);
      const fileIndex = (job) => (job.icon ? files.indexOf(job.icon) : -1);
      const total = jobs.reduce((sum, job) => sum + job.price, 0);

      const request = queue.create({
        ...requestBase(tool, type, context, args),
        title: `Create ${jobs.length} ${noun}${jobs.length === 1 ? "" : "s"}`,
        subtitle: jobs.map((job) => `${job.name} · ${robux(job.price)}`).join(", ").slice(0, 120),
        fields: [
          { label: type, value: String(jobs.length), strong: true },
          ...context.fields,
          { label: "Prices", value: jobs.map((job) => `${job.name}: ${robux(job.price)}`).join("\n"), block: true },
          { label: "You receive", value: `${robux(Math.floor(total * (1 - roblox.MARKETPLACE_CUT)))} per full set sold (after Roblox's 30% cut)` },
        ],
        banners,
        files: files.map((file) => file.path),
        fileHashes: files.map((file) => file.hash),
        blocked: blockers.length > 0,
        blockedReason: blockers[0] || null,
        batchKind: "monetization",
        batch: jobs.map((job) => ({
          name: job.name,
          asset: job.definition.path,
          option: job.option,
          price: job.price,
          priceLabel: robux(job.price),
          net: robux(Math.floor(job.price * (1 - roblox.MARKETPLACE_CUT))),
          description: job.description,
          duplicate: taken.has(job.name.toLowerCase()),
          rewrite: rewritePreview(job.definition),
          fileIndex: fileIndex(job),
          url: null,
        })),
      }, async (approved, progress, media) => {
        const now = requireCredentials(place, type);
        const results = [];
        for (const [index, job] of jobs.entries()) {
          const at = fileIndex(job);
          const skipped = screenedOut(approved, at);
          if (skipped) { results.push({ asset: job.definition.path, name: job.name, ok: false, error: skipped }); continue; }
          progress(`Creating ${index + 1} of ${jobs.length} as ${now.label}: ${job.name}`);
          try {
            const iconArgs = at >= 0 ? { iconPath: approved.files[at], iconContent: media[at] } : {};
            const id = isPass
              ? await roblox.createGamePass({ apiKey: now.apiKey, universeId: place.universeId, name: job.name, description: job.description, price: job.price, ...iconArgs })
              : await roblox.createDeveloperProduct({ apiKey: now.apiKey, universeId: place.universeId, name: job.name, description: job.description, price: job.price, ...iconArgs });
            const rewrite = applyId(job.definition, id);
            results.push({ asset: job.definition.path, name: job.name, ok: true, id, price: job.price, rewrite, icon: job.icon ? path.basename(job.icon.path) : null });
          } catch (error) {
            results.push({ asset: job.definition.path, name: job.name, ok: false, error: errorText(error) });
          }
        }
        return summarize(results, now.label);
      });

      for (const row of request.batch) if (row.fileIndex >= 0) row.url = fileUrl(request.id, row.fileIndex);
      const shown = request.batch.filter((row) => row.url);
      if (shown.length) request.preview = shown.length === 1 ? { kind: "image", url: shown[0].url } : { kind: "gallery", urls: shown.map((row) => row.url) };
      return request;
    } finally {
      stage.dispose();
    }
  }

  // -------------------------------------------------------------- badges

  async function badgesRequest(args) {
    const context = await targetContext(args, "Badges");
    const rawItems = batchItems(args, "badges");
    const stage = imageStage();
    try {
      const jobs = [];
      for (const [index, item] of rawItems.entries()) {
        if (!item.definition) throw new ToolError(`'badges[${index}]' needs a definition (.lua file path).`);
        const definition = readDefinition(String(item.definition), { kind: "badge" });
        if (jobs.some((job) => job.definition.name.toLowerCase() === definition.name.toLowerCase())) throw new ToolError(`"${definition.name}" appears twice in this batch.`);
        jobs.push({
          definition,
          name: definition.name,
          description: withAttribution(item.description ?? definition.description ?? definition.name, args.model),
          icon: item.icon ? await probeFile(stage.prepare(String(item.icon)), "Image") : null,
        });
      }
      const paid = args.paid ? String(args.paid) : null;
      if (paid && !["user", "group"].includes(paid)) throw new ToolError("paid must be 'user' or 'group'.");
      const place = context.place;
      const needsCookie = jobs.some((job) => job.icon);
      const credentialWarning = credentialBanner(context.credentials, { cookie: needsCookie });

      // Every universe gets five free badge creations per UTC day; past that each
      // one costs the live creation price and needs explicit authorisation.
      const quota = await roblox.badgeQuota(place.universeId);
      const price = quota >= jobs.length ? 0 : await roblox.badgeCreationPrice();
      const paidCount = Math.max(0, jobs.length - Math.max(0, quota));
      const cost = paidCount * price;

      const banners = [
        ...(credentialWarning ? [credentialWarning] : []),
        ...stage.banners(),
        { level: "info", text: "Badges can never be deleted. Retired badges are renamed and recycled instead of replaced." },
        { level: "info", text: "Names and descriptions pass through moderation - a rejected one comes back as an error with that badge uncreated." },
      ];
      if (paidCount === 0) banners.unshift({ level: "info", text: `${quota} free badge creation${quota === 1 ? "" : "s"} left in this universe today - all ${jobs.length} are free.` });
      else if (paid) banners.unshift({ level: "danger", text: `Only ${Math.max(0, quota)} free creation${quota === 1 ? "" : "s"} left today. Approving SPENDS ${robux(cost)} from ${paid} funds for the other ${paidCount}.` });
      else banners.unshift({ level: "danger", text: `Only ${Math.max(0, quota)} free creation${quota === 1 ? "" : "s"} left today and the caller did not authorise payment, so this cannot proceed. Deny it, send fewer badges, or re-run with paid="user" or paid="group" to spend ${robux(cost)}.` });
      for (const job of jobs) for (const warning of job.icon?.warnings || []) banners.unshift({ level: job.icon.blocking.includes(warning) ? "danger" : "warn", text: `${job.name} icon: ${warning}` });
      const blockers = jobs.flatMap((job) => (job.icon?.blocking || []).map((text) => `${job.name} icon: ${text}`));
      const files = jobs.filter((job) => job.icon).map((job) => job.icon);
      const fileIndex = (job) => (job.icon ? files.indexOf(job.icon) : -1);

      const request = queue.create({
        ...requestBase("upload_badges", "Badges", context, args),
        title: `Create ${jobs.length} badge${jobs.length === 1 ? "" : "s"}`,
        subtitle: paidCount === 0 ? "free (within daily quota)" : paid ? `${robux(cost)} from ${paid} funds` : "blocked - not enough quota, no payment authorisation",
        fields: [
          { label: "Badges", value: String(jobs.length), strong: true },
          ...context.fields,
          { label: "Free quota left today", value: String(quota) },
          { label: "Cost", value: cost ? robux(cost) : "free", strong: cost > 0 },
          { label: "Payment source", value: paid ? `${paid} funds` : "not authorised" },
        ],
        banners,
        files: files.map((file) => file.path),
        fileHashes: files.map((file) => file.hash),
        blocked: (paidCount > 0 && !paid) || blockers.length > 0,
        blockedReason: paidCount > 0 && !paid ? `Not enough free badge quota (${Math.max(0, quota)} left, ${jobs.length} requested) and no payment source was authorised.` : blockers[0] || null,
        batchKind: "badges",
        batch: jobs.map((job) => ({
          name: job.name,
          asset: job.definition.path,
          description: job.description,
          rewrite: rewritePreview(job.definition),
          fileIndex: fileIndex(job),
          url: null,
        })),
      }, async (approved, progress, media) => {
        const now = requireCredentials(place, "Badges", { cookie: needsCookie });
        const results = [];
        for (const [index, job] of jobs.entries()) {
          // A badge whose icon was flagged is not created at all: badges can
          // never be deleted, and one with the default icon is not what was asked.
          const skipped = screenedOut(approved, fileIndex(job));
          if (skipped) { results.push({ asset: job.definition.path, name: job.name, ok: false, error: skipped }); continue; }
          progress(`Creating badge ${index + 1} of ${jobs.length} as ${now.label}: ${job.name}`);
          try {
            const currentQuota = await roblox.badgeQuota(place.universeId);
            const expectedCost = currentQuota > 0 ? 0 : await roblox.badgeCreationPrice();
            if (expectedCost > 0 && !paid) throw new Error(`Free quota ran out and no payment source was authorised (would cost ${robux(expectedCost)}).`);
            const id = await roblox.createBadge({
              apiKey: now.apiKey,
              universeId: place.universeId,
              name: job.name,
              description: job.description,
              paymentSource: roblox.PAYMENT_SOURCES[paid || "user"],
              expectedCost,
            });
            const rewrite = applyId(job.definition, id);
            // Badges are created with the default icon; setting the real one is
            // a separate, cookie-authenticated call that must not undo the creation.
            let icon = null;
            const at = fileIndex(job);
            if (at >= 0) {
              try {
                progress(`Setting the icon for ${job.name}...`);
                const outcome = await roblox.setBadgeIcon({ cookie: now.cookie, badgeId: id, filePath: approved.files[at], fileContent: media[at] });
                icon = { ok: true, assetId: outcome.assetId };
              } catch (error) {
                icon = { ok: false, error: errorText(error) };
              }
            }
            results.push({ asset: job.definition.path, name: job.name, ok: true, id, cost: expectedCost, rewrite, icon });
          } catch (error) {
            results.push({ asset: job.definition.path, name: job.name, ok: false, error: errorText(error) });
          }
        }
        return summarize(results, now.label);
      });

      for (const row of request.batch) if (row.fileIndex >= 0) row.url = fileUrl(request.id, row.fileIndex);
      const shown = request.batch.filter((row) => row.url);
      if (shown.length) request.preview = shown.length === 1 ? { kind: "image", url: shown[0].url } : { kind: "gallery", urls: shown.map((row) => row.url) };
      return request;
    } finally {
      stage.dispose();
    }
  }

  async function badgeUpdatesRequest(args) {
    const context = await targetContext(args, "Badge edits");
    const items = batchItems(args, "badges");
    const jobs = [];
    for (const [index, item] of items.entries()) {
      const badgeId = String(item.badge_id ?? "").trim();
      if (!/^\d+$/.test(badgeId)) throw new ToolError(`'badges[${index}]': badge_id must be numeric, got '${item.badge_id ?? "(missing)"}'.`);
      if (item.name == null && item.description == null) throw new ToolError(`'badges[${index}]' (badge ${badgeId}): give a new name, a new description, or both.`);
      const badge = await roblox.getBadge(badgeId).catch(() => null);
      jobs.push({ badgeId, current: badge, name: item.name != null ? String(item.name) : null, description: item.description != null ? String(item.description) : null });
    }
    const place = context.place;

    const request = queue.create({
      ...requestBase("update_badges", "Badge edits", context, args),
      title: jobs.length === 1 ? `Edit badge: ${jobs[0].current?.name || jobs[0].badgeId}` : `Edit ${jobs.length} badges`,
      subtitle: jobs.map((job) => job.current?.name || job.badgeId).join(", ").slice(0, 120),
      fields: [{ label: "Badges", value: String(jobs.length), strong: true }, ...context.fields],
      banners: [
        ...(context.credentialWarning ? [context.credentialWarning] : []),
        { level: "info", text: "Text runs through moderation; a rejected name comes back as an error and leaves that badge unchanged. The gateway reads each badge back afterwards to confirm what landed." },
      ],
      files: [],
      batchKind: "badge-edits",
      batch: jobs.map((job) => ({
        badgeId: job.badgeId,
        name: job.current?.name || job.badgeId,
        asset: job.badgeId,
        nameBefore: job.current?.name || "unknown",
        nameAfter: job.name,
        descriptionBefore: job.current?.description || "",
        descriptionAfter: job.description,
      })),
    }, async (_approved, progress) => {
      const now = requireCredentials(place, "Badge edits");
      const results = [];
      for (const [index, job] of jobs.entries()) {
        progress(`Patching badge ${index + 1} of ${jobs.length} as ${now.label}: ${job.current?.name || job.badgeId}`);
        try {
          await roblox.updateBadge({ apiKey: now.apiKey, badgeId: job.badgeId, name: job.name ?? undefined, description: job.description ?? undefined });
          const after = await roblox.getBadge(job.badgeId).catch(() => null);
          results.push({ asset: job.badgeId, badge_id: job.badgeId, ok: true, id: job.badgeId, name: after?.name ?? job.name, description: after?.description ?? job.description });
        } catch (error) {
          results.push({ asset: job.badgeId, badge_id: job.badgeId, ok: false, error: errorText(error) });
        }
      }
      return summarize(results, now.label);
    });
    return request;
  }

  // ------------------------------------------- gamepass and product edits

  async function monetizationUpdatesRequest(tool, args) {
    const isPass = tool === "update_game_passes";
    const type = isPass ? "Gamepass edits" : "Product edits";
    const noun = isPass ? "gamepass" : "developer product";
    const Noun = isPass ? "Gamepass" : "Developer product";
    const itemsKey = isPass ? "game_passes" : "products";
    const idKey = isPass ? "game_pass_id" : "product_id";
    const context = await targetContext(args, type);
    const items = batchItems(args, itemsKey);
    const place = context.place;
    const apiKey = context.credentials.apiKey;
    const read = (key, id) => (isPass ? roblox.getGamePass(key, place.universeId, id) : roblox.getDeveloperProduct(key, place.universeId, id));
    const stage = imageStage();
    try {
      const jobs = [];
      for (const [index, item] of items.entries()) {
        const id = String(item[idKey] ?? "").trim();
        if (!/^\d+$/.test(id)) throw new ToolError(`'${itemsKey}[${index}]': ${idKey} must be numeric, got '${item[idKey] ?? "(missing)"}'.`);
        const where = `'${itemsKey}[${index}]' (${noun} ${id})`;
        if (jobs.some((job) => job.id === id)) throw new ToolError(`${Noun} ${id} appears twice in this batch.`);
        if (item.name == null && item.description == null && item.price == null && item.is_for_sale == null && !item.icon) {
          throw new ToolError(`${where}: give at least one of name, description, price, is_for_sale or icon.`);
        }
        if (item.name != null && !String(item.name).trim()) throw new ToolError(`${where}: name cannot be empty.`);
        if (item.price != null && (!Number.isInteger(Number(item.price)) || Number(item.price) < 0)) throw new ToolError(`${where}: price must be a whole number of Robux.`);
        if (item.is_for_sale != null && typeof item.is_for_sale !== "boolean") throw new ToolError(`${where}: is_for_sale must be true or false.`);
        const name = item.name != null ? String(item.name).trim() : null;
        if (name && jobs.some((job) => job.name?.toLowerCase() === name.toLowerCase())) throw new ToolError(`"${name}" appears twice in this batch.`);
        jobs.push({
          id,
          current: apiKey ? await read(apiKey, id).catch(() => null) : null,
          name,
          description: item.description != null ? withAttribution(item.description, args.model) : null,
          price: item.price != null ? Number(item.price) : null,
          isForSale: item.is_for_sale ?? null,
          icon: item.icon ? await probeFile(stage.prepare(String(item.icon)), "Image") : null,
        });
      }

      // Renaming onto another item's name is rejected by Roblox, so check
      // against everything in the universe except the one being renamed.
      const existing = isPass
        ? await roblox.listGamePasses(place.universeId)
        : apiKey ? await roblox.listDeveloperProducts(apiKey, place.universeId) : null;
      const takenBy = new Map((existing || []).map((entry) => [String(entry.name).toLowerCase(), String(entry.productId ?? entry.gamePassId ?? entry.id)]));
      const duplicate = (job) => Boolean(job.name) && takenBy.has(job.name.toLowerCase()) && takenBy.get(job.name.toLowerCase()) !== job.id;
      const label = (job) => job.current?.name || job.id;
      const priceLabel = (price) => (price == null ? null : robux(price));
      const saleLabel = (value) => (value == null ? null : value ? "on sale" : "off sale");

      const banners = [];
      if (context.credentialWarning) banners.push(context.credentialWarning);
      banners.push(...stage.banners());
      banners.push({ level: "info", text: `Only the fields shown change. Text runs through moderation; the gateway reads each ${noun} back afterwards to confirm what landed.` });
      for (const job of jobs) {
        if (apiKey && !job.current) banners.unshift({ level: "warn", text: `${Noun} ${job.id} could not be read in this universe - it may not exist or may belong to another game, in which case that one will fail.` });
        if (job.current?.isImmutable) banners.unshift({ level: "danger", text: `${label(job)} is immutable (for example a commerce product), so Roblox will refuse to change it.` });
        if (duplicate(job)) banners.unshift({ level: "danger", text: `Another ${noun} is already named "${job.name}". Roblox rejects duplicate names, so that one will fail.` });
        if (job.isForSale === false) banners.unshift({ level: "warn", text: `${label(job)} is being taken OFF SALE - ${isPass ? "players can no longer buy it" : "in-game purchases of it will stop working"}.` });
        for (const warning of job.icon?.warnings || []) banners.unshift({ level: job.icon.blocking.includes(warning) ? "danger" : "warn", text: `${label(job)} icon: ${warning}` });
      }
      const blockers = jobs.flatMap((job) => (job.icon?.blocking || []).map((text) => `${label(job)} icon: ${text}`));
      const files = jobs.filter((job) => job.icon).map((job) => job.icon);
      const fileIndex = (job) => (job.icon ? files.indexOf(job.icon) : -1);

      const request = queue.create({
        ...requestBase(tool, type, context, args),
        title: jobs.length === 1 ? `Edit ${noun}: ${label(jobs[0])}` : `Edit ${jobs.length} ${noun}s`,
        subtitle: jobs.map(label).join(", ").slice(0, 120),
        fields: [{ label: isPass ? "Gamepasses" : "Products", value: String(jobs.length), strong: true }, ...context.fields],
        banners,
        files: files.map((file) => file.path),
        fileHashes: files.map((file) => file.hash),
        blocked: blockers.length > 0,
        blockedReason: blockers[0] || null,
        batchKind: "monetization-edits",
        batch: jobs.map((job) => ({
          id: job.id,
          name: label(job),
          asset: job.id,
          nameBefore: job.current?.name || "unknown",
          nameAfter: job.name,
          duplicate: duplicate(job),
          priceBefore: priceLabel(roblox.priceOf(job.current)) || "unknown",
          priceAfter: priceLabel(job.price),
          net: job.price != null ? robux(Math.floor(job.price * (1 - roblox.MARKETPLACE_CUT))) : null,
          descriptionBefore: job.current?.description || "",
          descriptionAfter: job.description,
          saleBefore: saleLabel(job.current?.isForSale) || "unknown",
          saleAfter: saleLabel(job.isForSale),
          fileIndex: fileIndex(job),
          url: null,
        })),
      }, async (approved, progress, media) => {
        const now = requireCredentials(place, type);
        const results = [];
        for (const [index, job] of jobs.entries()) {
          // A flagged icon skips the whole edit, so no half of it lands.
          const at = fileIndex(job);
          const skipped = screenedOut(approved, at);
          if (skipped) { results.push({ asset: job.id, [idKey]: job.id, ok: false, error: skipped }); continue; }
          progress(`Patching ${noun} ${index + 1} of ${jobs.length} as ${now.label}: ${label(job)}`);
          try {
            const fields = {
              apiKey: now.apiKey,
              universeId: place.universeId,
              name: job.name ?? undefined,
              description: job.description ?? undefined,
              price: job.price ?? undefined,
              isForSale: job.isForSale ?? undefined,
              ...(at >= 0 ? { iconPath: approved.files[at], iconContent: media[at] } : {}),
            };
            await (isPass ? roblox.updateGamePass({ ...fields, gamePassId: job.id }) : roblox.updateDeveloperProduct({ ...fields, productId: job.id }));
            const after = await read(now.apiKey, job.id).catch(() => null);
            results.push({
              asset: job.id,
              [idKey]: job.id,
              ok: true,
              id: job.id,
              name: after?.name ?? job.name ?? job.current?.name ?? null,
              description: after?.description ?? job.description ?? job.current?.description ?? null,
              price: roblox.priceOf(after) ?? job.price ?? roblox.priceOf(job.current),
              is_for_sale: after?.isForSale ?? job.isForSale ?? job.current?.isForSale ?? null,
              icon: job.icon ? path.basename(job.icon.path) : null,
            });
          } catch (error) {
            results.push({ asset: job.id, [idKey]: job.id, ok: false, error: errorText(error) });
          }
        }
        return summarize(results, now.label);
      });

      for (const row of request.batch) if (row.fileIndex >= 0) row.url = fileUrl(request.id, row.fileIndex);
      const shown = request.batch.filter((row) => row.url);
      if (shown.length) request.preview = shown.length === 1 ? { kind: "image", url: shown[0].url } : { kind: "gallery", urls: shown.map((row) => row.url) };
      return request;
    } finally {
      stage.dispose();
    }
  }

  // ------------------------------------------------------- MCP interface

  const TARGET_ARG = { type: "string", description: "The open Studio this belongs to, machine-prefixed, from list_roblox_studios (e.g. 'win:<id>'). The gateway reads the place, universe and creator (group or user) out of that Studio and uploads under that creator. The place must be published." };
  const MODEL_ARG = { type: "string", description: "Official name of the model making the request, e.g. 'Claude Opus 5'. The gateway appends 'Uploaded in an automation by <model>' to every description itself - never write that line yourself." };
  // Said on every tool whose images are screened, because a completed request
  // that skipped some entries is easy to misread as a complete one.
  const PARTIAL_SCREENING = "If the screening flags only some images, those are left out and the rest still upload: the request completes PARTLY UPLOADED, each flagged entry coming back ok: false with error 'screening: <reason>' and counted in failed. Always read every item's ok. The whole request is denied only when every image is flagged.";
  const PARTIAL_ICONS = "If the screening flags only some icons, the entries with those icons are skipped entirely and the rest still go through: the request completes partly done, each skipped entry coming back ok: false with error 'screening: <reason>' and counted in failed. Always read every item's ok. The whole request is denied only when nothing would be left.";
  const DESCRIPTION_ARG = { type: "string", description: "Optional. The Roblox description of the assets themselves (what a player would see), shared by every entry without its own. Do NOT explain what you need the asset for or what you are doing - this is not a message to the user, and the gateway appends the automation attribution itself." };

  const mediaSchema = (spec) => ({
    type: "object",
    properties: {
      target_studio_id: TARGET_ARG,
      [spec.itemsKey]: {
        type: "array",
        description: `The ${plural(spec)} to upload. Each entry is {file, name?, description?}; name defaults to the file name tidied up ('rusty_shovel.png' becomes 'Rusty Shovel').`,
        items: {
          type: "object",
          properties: {
            file: { type: "string", description: `Absolute path to the ${spec.noun} (${extensionsFor(spec).join(", ")}).` },
            name: { type: "string", description: "Display name on Roblox. Defaults to the file (or KeyframeSequence) name." },
            description: { type: "string", description: "Optional Roblox description for this one entry (what a player would see); falls back to the shared 'description'. Not a place to explain your task." },
          },
          additionalProperties: false,
        },
      },
      folder: { type: "string", description: `Instead of '${spec.itemsKey}': a directory whose ${spec.noun} files are all uploaded, named from their file names.` },
      ...(spec.insert ? { parent: { type: "string", description: `DataModel path in the target Studio that receives each inserted ${spec.noun}, e.g. 'game.Workspace.Props' or 'game.ReplicatedStorage.Assets'. Defaults to ${DEFAULT_INSERT_PARENT}. Checked before anything is uploaded.` } } : {}),
      description: DESCRIPTION_ARG,
      model: MODEL_ARG,
    },
    required: ["target_studio_id", "model"],
    additionalProperties: false,
  });

  // update_game_passes and update_products take the same edits.
  const editSchema = ({ itemsKey, idKey, noun, offSale }) => ({
    type: "object",
    properties: {
      target_studio_id: TARGET_ARG,
      [itemsKey]: {
        type: "array",
        description: `The edits to make. Each entry needs ${idKey} and at least one field to change.`,
        items: {
          type: "object",
          properties: {
            [idKey]: { type: "string", description: `Id of the ${noun} to edit.` },
            name: { type: "string", description: `New ${noun} name.` },
            description: { type: "string", description: `New ${noun} description (what a player would see).` },
            price: { type: "integer", description: "New price in Robux.", minimum: 0 },
            is_for_sale: { type: "boolean", description: `Put the ${noun} on sale (true) or take it off sale (false). ${offSale}` },
            icon: { type: "string", description: "Optional new icon image (.png/.jpg/.bmp, max 512x512 recommended)." },
          },
          required: [idKey],
          additionalProperties: false,
        },
      },
      model: MODEL_ARG,
    },
    required: ["target_studio_id", itemsKey, "model"],
    additionalProperties: false,
  });

  const TOOLS = [
    {
      name: "upload_images",
      description: `Request ONE approval for a batch of images/decals/textures (${ASSET_LIMITS.Image.extensions.join(", ")}, max 8000x8000, max 20 MB each). The user sees every image on a single card, the artwork is screened against the Roblox Community Standards, and on approval the gateway uploads them one after another under the target place's creator. Returns per-image results: asset, name, id (rbxassetid), or error. ${PARTIAL_SCREENING} Max 50 per request. Images cannot be updated after upload. With the gateway's edge-bleed setting on (the default), PNGs are alpha-bled first so transparent edges do not go dark when scaled; nothing visible changes.`,
      inputSchema: mediaSchema(MEDIA_TOOLS.upload_images),
    },
    {
      name: "upload_audios",
      description: `Request ONE approval for a batch of audio files (${ASSET_LIMITS.Audio.extensions.join(", ")}, max 7 minutes, max 20 MB each). The approval card plays each file so a human can hear it first, with duration, codec, sample rate and channels. Counts against the account's monthly audio quota; cannot be updated after upload. Returns per-file results with the asset id or error.`,
      inputSchema: mediaSchema(MEDIA_TOOLS.upload_audios),
    },
    {
      name: "upload_videos",
      description: `Request ONE approval for a batch of videos (${ASSET_LIMITS.Video.extensions.join(", ")}, max 5 minutes, max 4096x2160, max 20 MB each). The approval card plays each video. Limited to 20 uploads per day. Returns per-file results with the asset id or error.`,
      inputSchema: mediaSchema(MEDIA_TOOLS.upload_videos),
    },
    {
      name: "upload_models",
      description: `Request ONE approval for a batch of 3D models (${ASSET_LIMITS.Model.extensions.join(", ")}, max 20 MB each). Each imports as a Model container of MeshParts and uploads as a package. Returns per-file results with the asset id or error.`,
      inputSchema: mediaSchema(MEDIA_TOOLS.upload_models),
    },
    {
      name: "upload_meshes",
      description: `Upload a batch of 3D mesh files from disk (${MEDIA_TOOLS.upload_meshes.extensions.join(", ")}, max 20 MB each) and put each one into the game. Roblox's importer turns each file into a Model of MeshParts (uploaded as a package) under the target place's creator; the gateway then loads it into the target Studio with InsertService:LoadAsset, parents it under 'parent' (default ${DEFAULT_INSERT_PARENT}), names it, selects it, and records one undo step. Opens ONE approval request like the other upload tools. Studio must be in Edit mode. Returns per-file results: asset, name, id (rbxassetid) and inserted {ok, path, className, meshParts} or inserted.error - a failed insert never undoes the upload, so the id is still returned.`,
      inputSchema: mediaSchema(MEDIA_TOOLS.upload_meshes),
    },
    {
      name: "upload_game_passes",
      description: `Request ONE approval to create a batch of gamepasses in the target Studio's universe, each from a .lua definition file containing Name and either Ids = { Default = 0 } or a legacy Id = 0. Pass an icon per entry; icons are screened against the Roblox Community Standards and a batch with no icons is approved automatically. The card shows every price, the net after Roblox's 30% cut, a duplicate-name check, and the exact line the gateway would rewrite. On approval each definition is rewritten in place with its new id. Gamepasses go on sale immediately. Returns per-entry results: asset (definition path), name, id, rewrite, or error. ${PARTIAL_ICONS}`,
      inputSchema: {
        type: "object",
        properties: {
          target_studio_id: TARGET_ARG,
          game_passes: {
            type: "array",
            description: "The gamepasses to create.",
            items: {
              type: "object",
              properties: {
                definition: { type: "string", description: "Path to the .lua definition file. The target id must still be 0." },
                option: { type: "string", description: "Which Ids key to fill: Default, Discount, Plus, ... Non-Default options upload under a suffixed Roblox name. Defaults to Default." },
                price: { type: "integer", description: "Price in Robux. Falls back to Price = N in the definition file.", minimum: 0 },
                description: { type: "string", description: "Optional override for the definition's Description." },
                icon: { type: "string", description: "Optional icon image (.png/.jpg/.bmp, max 512x512 recommended)." },
              },
              required: ["definition"],
              additionalProperties: false,
            },
          },
          model: MODEL_ARG,
        },
        required: ["target_studio_id", "game_passes", "model"],
        additionalProperties: false,
      },
    },
    {
      name: "upload_products",
      description: `Request ONE approval to create a batch of developer products in the target Studio's universe, each from a .lua definition file whose target id is 0. Price is required per entry; an icon is optional, is screened against the Roblox Community Standards when given, and a batch with no icons is approved automatically. Same checks as gamepasses: prices, net after the 30% cut, duplicate names, and the line that would be rewritten. Products go on sale immediately. Returns per-entry results: asset (definition path), name, id, rewrite, or error. ${PARTIAL_ICONS}`,
      inputSchema: {
        type: "object",
        properties: {
          target_studio_id: TARGET_ARG,
          products: {
            type: "array",
            description: "The developer products to create.",
            items: {
              type: "object",
              properties: {
                definition: { type: "string", description: "Path to the .lua definition file. The target id must still be 0." },
                option: { type: "string", description: "Which Ids key to fill: Default, Discount, Plus, ... Defaults to Default." },
                price: { type: "integer", description: "Price in Robux. Required.", minimum: 0 },
                description: { type: "string", description: "Optional override for the definition's Description." },
                icon: { type: "string", description: "Optional icon image (.png/.jpg/.bmp, max 512x512 recommended)." },
              },
              required: ["definition", "price"],
              additionalProperties: false,
            },
          },
          model: MODEL_ARG,
        },
        required: ["target_studio_id", "products", "model"],
        additionalProperties: false,
      },
    },
    {
      name: "update_products",
      description: `Request ONE approval to edit a batch of existing developer products in the target Studio's universe: name, description, price, on-sale state and/or icon. Only the fields given change. The card diffs the live values against the new ones, flags a name another product already uses, and warns when a product is taken off sale. A new icon is screened against the Roblox Community Standards; a batch with no icons is approved automatically. The gateway reads each product back afterwards to report what actually landed. Returns per-product results with the final name, description, price and is_for_sale, or error. ${PARTIAL_ICONS}`,
      inputSchema: editSchema({ itemsKey: "products", idKey: "product_id", noun: "developer product", offSale: "Off sale breaks in-game purchases of it." }),
    },
    {
      name: "update_game_passes",
      description: `Request ONE approval to edit a batch of existing gamepasses in the target Studio's universe: name, description, price, on-sale state and/or icon. Only the fields given change. The card diffs the live values against the new ones, flags a name another gamepass already uses, and warns when a gamepass is taken off sale. A new icon is screened against the Roblox Community Standards; a batch with no icons is approved automatically. The gateway reads each gamepass back afterwards to report what actually landed. Returns per-gamepass results with the final name, description, price and is_for_sale, or error. ${PARTIAL_ICONS}`,
      inputSchema: editSchema({ itemsKey: "game_passes", idKey: "game_pass_id", noun: "gamepass", offSale: "Off sale means players can no longer buy it." }),
    },
    {
      name: "upload_badges",
      description: `Request ONE approval to create a batch of badges in the target Studio's universe, each from a .lua definition file containing Id = 0 and a Name, with an optional icon (screened against the Roblox Community Standards; set after creation via the cookie route, so the active account needs a .ROBLOSECURITY cookie). A batch with no icons is approved automatically. The gateway checks the universe's live free-badge quota (5 per UTC day) against the batch size and the live creation price, and the card says plainly which are free and what the rest would cost. Past the quota the request is blocked unless paid is set. Badges can never be deleted. Returns per-entry results: asset (definition path), name, id, rewrite, icon outcome, or error. ${PARTIAL_ICONS}`,
      inputSchema: {
        type: "object",
        properties: {
          target_studio_id: TARGET_ARG,
          badges: {
            type: "array",
            description: "The badges to create.",
            items: {
              type: "object",
              properties: {
                definition: { type: "string", description: "Path to the .lua definition file containing Id = 0." },
                description: { type: "string", description: "Optional override for the definition's Description." },
                icon: { type: "string", description: "Optional icon image for the badge." },
              },
              required: ["definition"],
              additionalProperties: false,
            },
          },
          paid: { type: "string", enum: ["user", "group"], description: "Authorises paying the creation fee from user or group funds for every badge past the daily free quota. Ask the user before setting this - it spends real Robux." },
          model: MODEL_ARG,
        },
        required: ["target_studio_id", "badges", "model"],
        additionalProperties: false,
      },
    },
    {
      name: "update_badges",
      description: "Request ONE approval to rename and/or re-describe a batch of existing badges. The card diffs the live values against the new ones. Text runs through moderation, and the gateway reads each badge back afterwards to report what actually landed. Use this to recycle retired badges instead of burning new creations. Returns per-badge results with the final name and description, or error.",
      inputSchema: {
        type: "object",
        properties: {
          target_studio_id: TARGET_ARG,
          badges: {
            type: "array",
            description: "The edits to make.",
            items: {
              type: "object",
              properties: {
                badge_id: { type: "string", description: "Badge id to edit." },
                name: { type: "string", description: "New badge name." },
                description: { type: "string", description: "New badge description." },
              },
              required: ["badge_id"],
              additionalProperties: false,
            },
          },
          model: MODEL_ARG,
        },
        required: ["target_studio_id", "badges", "model"],
        additionalProperties: false,
      },
    },
    {
      name: "asset_request_status",
      description: "Check or keep waiting on an approval request. Long-polls by default, so calling it repeatedly is the correct way to wait for a decision - never create a second request for the same thing. Returns the same structured result the original tool would have, including a request the screening let through PARTLY UPLOADED - read every item's ok.",
      inputSchema: {
        type: "object",
        properties: {
          request_id: { type: "integer", description: "Id from the pending result." },
          wait: { type: "boolean", description: "Block until the request is decided or the wait window elapses. Defaults to true." },
        },
        required: ["request_id"],
        additionalProperties: false,
      },
    },
    {
      name: "asset_context",
      description: "Resolve what an upload for this Studio would do, without creating any request: the place id, universe and game name, the creator (group or user) assets would be created under, whether the active account has an Open Cloud key for each kind of asset and a ROBLOSECURITY cookie, and the universe's remaining free badge quota. Read-only - call this first when anything is uncertain. Refuses an unpublished place.",
      inputSchema: {
        type: "object",
        properties: { target_studio_id: TARGET_ARG },
        required: ["target_studio_id"],
        additionalProperties: false,
      },
    },
  ];
  const toolNames = new Set(TOOLS.map((tool) => tool.name));

  // Compact on the wire: the text block exists for clients that ignore
  // structuredContent, so indentation would only be paid for twice.
  const result = (value, isError = false) => ({
    content: [{ type: "text", text: JSON.stringify(value) }],
    structuredContent: value,
    isError,
  });
  const failure = (message) => result({ ok: false, error: message }, true);

  // How a request reads back to the agent. Only what it did not already send
  // or know: the agent chose the Studio and the files, so neither is echoed
  // back, and a note appears only when there is something to act on -
  // decided_by already says whether a human or a rule approved it.
  function describeOutcome(request) {
    if (!request) return failure("That request no longer exists.");
    const base = {
      request_id: request.id,
      tool: request.tool,
      state: request.state,
      decided_by: request.decidedBy || (request.state === "pending" ? null : "user"),
      account: request.result?.account || request.account || null,
      creator: request.project ? `${request.project.creatorType} ${request.project.creatorId}` : null,
    };
    const items = request.result?.items;
    if (request.state === "completed") {
      const list = items || [];
      const failed = request.result?.failed ?? list.filter((entry) => !entry.ok).length;
      const notInserted = list.filter((entry) => entry.inserted && !entry.inserted.ok).length;
      const screened = list.filter((entry) => !entry.ok && String(entry.error || "").startsWith(SCREENED_OUT)).length;
      const notes = [];
      if (screened) notes.push(`PARTLY UPLOADED: ${screened} left out because the screening flagged them (items[].error starts '${SCREENED_OUT.trim()}'). Do not resend those unchanged; replace the artwork or ask the user.`);
      if (failed - screened > 0) notes.push(`${failed - screened} failed; see items[].error. The rest are permanent - resend only the failures.`);
      else if (screened) notes.push("Every other entry went through and is permanent.");
      if (notInserted) notes.push(`${notInserted} uploaded but not inserted; see items[].inserted.error. Insert by id - do not upload again.`);
      return result({
        ok: true,
        ...base,
        uploaded: request.result?.uploaded ?? list.filter((entry) => entry.ok).length,
        failed,
        items: list,
        ...(notes.length ? { note: notes.join(" ") } : {}),
      });
    }
    if (request.state === "denied") {
      return result({
        ok: false,
        ...base,
        deny_reason: request.denyReason || null,
        note: "Nothing was sent to Roblox. Do not resubmit unchanged; fix what was objected to or ask the user.",
      }, true);
    }
    if (request.state === "failed") {
      return result({
        ok: false,
        ...base,
        error: request.error,
        ...(items ? { items } : {}),
        note: "Approved, but the upload failed. Part of it may have gone through - check Roblox before retrying.",
      }, true);
    }
    if (request.state === "expired") {
      return result({ ok: false, ...base, error: request.error || `Request ${request.id} expired undecided after ${config.requestTtlHours}h.`, note: "Nothing was sent to Roblox." }, true);
    }
    return result({
      ok: null,
      ...base,
      note: `STILL PENDING: nothing has been sent to Roblox. Call asset_request_status with request_id ${request.id} to keep waiting (it long-polls). Do NOT create a second request or use another upload path.`,
    });
  }

  // What the screening is allowed to decide on its own. A 'caution' always
  // comes to a human: that verdict exists precisely because the call is a judgement.
  async function approveIfNothingToReview(request) {
    if (request.state !== "pending" || request.blocked) return;
    const reason = autoApproveReason(request);
    if (!reason) return;
    queue.update(request, { decidedBy: reason });
    log({ type: "assets", id: request.id, message: `request #${request.id} auto-approved: ${reason === "no-images" ? "no images to screen" : "nothing to review"}` });
    await queue.approve(request.id);
  }

  async function applyScreeningPolicy(request) {
    if (request.state !== "pending") return;   // a human got there first
    if (request.blocked) return;               // nothing to decide: it cannot be approved
    const verdict = request.review?.verdict;
    if (verdict === "clear" && config.autoDecide?.approveClear && hasCompleteCoverage(request)) {
      queue.update(request, { decidedBy: "screening" });
      log({ type: "assets", id: request.id, message: `request #${request.id} auto-approved by the screening` });
      await queue.approve(request.id);
      return;
    }
    if (verdict === "violation" && config.autoDecide?.denyViolations) {
      // Images flagged on their own are left out and the rest go on as their
      // own verdict allows. The whole request is refused only when nothing
      // would be left, or when the violation cannot be pinned on single images.
      const split = screeningSplit(request.review);
      const rows = request.batch || [];
      const left = split ? rows.filter((row) => !split.flagged.some((entry) => entry.index === rowFile(row))).length : 0;
      if (!split || !left) {
        queue.update(request, { decidedBy: "screening" });
        log({ type: "assets", id: request.id, message: `request #${request.id} auto-denied by the screening` });
        queue.deny(request.id, request.review.summary);
        return;
      }
      const skipped = rows.length - left;
      const banner = {
        level: "danger",
        text: `The screening flagged ${skipped} of ${rows.length}, so ${skipped === 1 ? "it is" : "they are"} left out and the other ${left} go${left === 1 ? "es" : ""} ahead: ${split.flagged.map((entry) => `${entry.label} (${entry.reason})`).join("; ")}.`,
      };
      queue.update(request, { screenedOut: split.flagged, banners: [banner, ...(request.banners || [])] });
      log({ type: "assets", id: request.id, message: `request #${request.id}: screening left out ${skipped} of ${rows.length}; the rest are ${split.restVerdict}` });
      if (split.restVerdict === "clear" && config.autoDecide?.approveClear && hasCompleteCoverage(request)) {
        queue.update(request, { decidedBy: "screening" });
        log({ type: "assets", id: request.id, message: `request #${request.id} auto-approved by the screening without the ${skipped} it flagged` });
        await queue.approve(request.id);
      }
    }
  }

  // Advisory screening, kicked off the moment a request exists and never
  // waited on: the card is usable immediately and the verdict lands when ready.
  function startReview(request) {
    if (!config.review?.enabled) return;
    if (!worthScreening(request)) return;
    queue.update(request, { review: { state: "running", model: config.review.model, effort: config.review.effort } });
    log({ type: "assets", id: request.id, message: `screening request #${request.id} with ${resolveCommand(config.review.command)?.command || "codex (NOT FOUND)"}` });
    runReview(request, config.review)
      .then(async (verdict) => {
        log({ type: "assets", id: request.id, message: `screening verdict for #${request.id}: ${verdict.verdict} (${verdict.model}, ${verdict.calls} call(s), ${verdict.durationMs}ms)` });
        queue.update(request, { review: { state: "done", ...verdict } });
        await applyScreeningPolicy(request);
        announceIfWaiting(request);
      })
      .catch((error) => {
        log({ type: "assets", id: request.id, message: `screening failed for #${request.id}: ${errorText(error)}` });
        // A failed screening must never make a request harder to approve.
        queue.update(request, { review: { state: "error", error: errorText(error) } });
        announceIfWaiting(request);
      });
  }

  async function contextTool(args) {
    const target = studio.parseTargetStudioId(args.target_studio_id);
    if (target.problem) throw new ToolError(`asset_context needs target_studio_id. ${target.problem}`);
    const place = await studio.requirePlace(target);
    const account = accounts.active();
    const described = account ? accounts.describe(account) : null;
    const creator = { type: place.creatorType === "Group" ? "group" : "user", id: String(place.creatorId) };
    const [game, creatorLabel, quota] = await Promise.all([
      roblox.gameInfo(place.universeId),
      roblox.creatorLabel(creator),
      roblox.badgeQuota(place.universeId).catch(() => null),
    ]);
    const keys = {};
    for (const use of KEY_USES) keys[use.id] = Boolean(accounts.keyFor(account, use.id));
    const warnings = credentialProblems({ ...credentialsNow(place, null), apiKey: "x" }, {});
    // The Studio id is the caller's own argument and the DataModel name is
    // bookkeeping; the game's name is the one a human recognises.
    return result({
      ok: true,
      place: { placeId: place.placeId, universeId: place.universeId, game: game?.name || null },
      creator: { type: creator.type, id: creator.id, label: creatorLabel || `${creator.type} ${creator.id}` },
      uploadsAs: described?.label || "no account selected - add one on the Assets > Accounts tab",
      accountUserId: described?.userId || null,
      openCloudKeys: keys,
      robloSecurityCookie: described?.hasCookie ? "present (needed only for badge icons)" : "missing (badge icons will not work)",
      freeBadgeQuotaToday: quota,
      warnings,
    });
  }

  async function handleTool(name, args = {}) {
    try {
      if (name === "asset_context") return await contextTool(args);
      if (name === "asset_request_status") {
        const request = queue.get(args.request_id);
        if (!request) return failure(`No request ${args.request_id}.`);
        if (args.wait === false) return describeOutcome(request);
        return describeOutcome(await queue.wait(request.id, config.approvalWaitMs));
      }

      const builders = {
        upload_images: () => mediaBatchRequest(name, args),
        upload_audios: () => mediaBatchRequest(name, args),
        upload_videos: () => mediaBatchRequest(name, args),
        upload_models: () => mediaBatchRequest(name, args),
        upload_meshes: () => mediaBatchRequest(name, args),
        upload_game_passes: () => monetizationRequest(name, args),
        upload_products: () => monetizationRequest(name, args),
        update_game_passes: () => monetizationUpdatesRequest(name, args),
        update_products: () => monetizationUpdatesRequest(name, args),
        upload_badges: () => badgesRequest(args),
        update_badges: () => badgeUpdatesRequest(args),
      };
      const builder = builders[name];
      if (!builder) return failure(`Unknown asset tool '${name}'.`);
      const request = await builder();
      startReview(request);
      // Awaited, so an agent creating a product with no icon gets its id back
      // from this one call instead of being told to poll for a decision nobody
      // has to make.
      await approveIfNothingToReview(request);
      const decided = await queue.wait(request.id, config.approvalWaitMs);
      return describeOutcome(decided || queue.get(request.id));
    } catch (error) {
      const message = error instanceof ToolError || error instanceof DefinitionError || error instanceof AttributionError
        ? errorText(error)
        : `${name} could not be prepared: ${errorText(error)}`;
      log({ type: "assets", tool: name, ok: false, error: message });
      return failure(message);
    }
  }

  // ---------------------------------------------------------------- REST

  const router = express.Router();
  const configView = () => ({
    approvalWaitMs: config.approvalWaitMs,
    requestTtlHours: config.requestTtlHours,
    notify: config.notify,
    review: { enabled: config.review.enabled, model: config.review.model, fallbackModel: config.review.fallbackModel, effort: config.review.effort, efforts: REVIEW_EFFORTS, timeoutMs: config.review.timeoutMs, command: config.review.command },
    autoDecide: config.autoDecide,
    uploadsLocked: Boolean(config.uploadsLocked),
    bleedImages: config.bleedImages !== false,
    forcedLock: FORCED_LOCK,
    migratedFrom: config.migratedFrom || null,
    reviewerFound: Boolean(resolveCommand(config.review.command)),
  });

  router.get("/state", async (_req, res) => {
    const view = await accountsView();
    res.json({
      accounts: view.accounts,
      activeAccount: view.active,
      keyUses: KEY_USES,
      endpoint,
      config: configView(),
      pending: queue.pending(),
      history: queue.history().slice(0, 80),
    });
  });

  router.get("/requests/:id/file", (req, res) => {
    const request = queue.get(req.params.id);
    const index = Number(req.query.i || 0);
    const file = request?.files?.[index];
    if (!file || !fs.existsSync(file)) return res.status(404).end();
    res.sendFile(file);
  });

  router.post("/requests/:id/approve", async (req, res) => {
    try {
      // Logged before the upload runs, so the record survives a crash mid-upload.
      log({ type: "assets", id: Number(req.params.id), message: `request #${req.params.id} approved by the user` });
      const request = await queue.approve(req.params.id, req.body || {});
      res.json({ ok: request.state === "completed", request });
    } catch (error) {
      res.status(400).json({ error: errorText(error) });
    }
  });

  router.post("/requests/:id/deny", (req, res) => {
    try {
      const reason = req.body?.reason;
      log({ type: "assets", id: Number(req.params.id), message: `request #${req.params.id} denied by the user${reason ? `: ${reason}` : ""}` });
      res.json({ ok: true, request: queue.deny(req.params.id, reason) });
    } catch (error) {
      res.status(400).json({ error: errorText(error) });
    }
  });

  router.post("/config", (req, res) => {
    const body = req.body || {};
    // Checked before anything changes, so a bad name never half-applies a save.
    if (isRecord(body.review)) {
      for (const key of ["model", "fallbackModel"]) {
        if (body.review[key] === undefined) continue;
        const value = String(body.review[key] ?? "").trim();
        // An empty fallback turns the fallback off; the main model must be named.
        if (key === "fallbackModel" && !value) { body.review[key] = ""; continue; }
        if (!isModelName(value)) return res.status(400).json({ error: `'${key}' must be a model name such as gpt-5.6-luna (letters, digits, . _ - : / only).` });
        body.review[key] = value;
      }
      // Effort also reaches the codex command line.
      if (body.review.effort !== undefined && !REVIEW_EFFORTS.includes(body.review.effort)) {
        return res.status(400).json({ error: `'effort' must be one of ${REVIEW_EFFORTS.join(", ")}.` });
      }
      if (body.review.timeoutMs !== undefined) {
        const ms = Number(body.review.timeoutMs);
        if (!Number.isFinite(ms) || ms < REVIEW_TIMEOUT_MS.min || ms > REVIEW_TIMEOUT_MS.max) {
          return res.status(400).json({ error: `'timeoutMs' must be between ${REVIEW_TIMEOUT_MS.min / 1000}s and ${REVIEW_TIMEOUT_MS.max / 60000} minutes.` });
        }
        body.review.timeoutMs = Math.round(ms);
      }
    }
    if (Number.isFinite(body.approvalWaitMs)) config.approvalWaitMs = Math.min(Math.max(10_000, body.approvalWaitMs), 600_000);
    if (Number.isFinite(body.requestTtlHours)) { config.requestTtlHours = Math.min(Math.max(1, body.requestTtlHours), 168); queue.ttlHours = config.requestTtlHours; }
    if (isRecord(body.notify)) config.notify = { ...config.notify, ...body.notify };
    if (isRecord(body.review)) config.review = { ...config.review, ...body.review };
    if (isRecord(body.autoDecide)) config.autoDecide = { ...config.autoDecide, ...body.autoDecide };
    if (body.bleedImages !== undefined) config.bleedImages = Boolean(body.bleedImages);
    if (body.uploadsLocked !== undefined && !FORCED_LOCK) {
      config.uploadsLocked = Boolean(body.uploadsLocked);
      log({ type: "assets", message: `uploads ${config.uploadsLocked ? "LOCKED" : "unlocked"}` });
    }
    saveConfig();
    events.emit("config", config);
    res.json({ ok: true, config: configView() });
  });

  router.get("/accounts", async (_req, res) => res.json({ ...(await accountsView()), keyUses: KEY_USES }));

  router.post("/accounts", async (req, res) => {
    try {
      const body = req.body || {};
      const account = accounts.upsert(body);
      // A cookie identifies itself: ask Roblox who it belongs to rather than
      // trusting a typed label, and remember whether it still works.
      if (body.cookie) {
        const identity = await roblox.whoAmI(account.cookie);
        accounts.upsert({ id: account.id, identity });
        account.cookieValid = Boolean(identity);
        account.cookieCheckedAt = new Date().toISOString();
        if (identity && !account.label) accounts.upsert({ id: account.id, label: identity.displayName || identity.name });
        if (identity && !account.userId) accounts.upsert({ id: account.id, userId: identity.id });
        accounts.save();
      }
      log({ type: "assets", message: `account ${body.id ? "updated" : "created"}: ${account.label || account.id}` });
      res.json({ ok: true, account: accounts.describe(accounts.get(account.id)), ...(await accountsView()) });
    } catch (error) {
      res.status(400).json({ error: errorText(error) });
    }
  });

  router.post("/accounts/:id/activate", async (req, res) => {
    try {
      const account = accounts.setActive(req.params.id);
      log({ type: "assets", message: `account activated: ${account.label || account.id}` });
      events.emit("changed");
      res.json({ ok: true, ...(await accountsView()) });
    } catch (error) {
      res.status(404).json({ error: errorText(error) });
    }
  });

  // The dashboard never receives a secret with the account list; it asks for
  // one explicitly when the eye icon is clicked.
  router.get("/accounts/:id/keys/:keyId/reveal", (req, res) => {
    const account = accounts.get(req.params.id);
    const key = account?.keys?.find((entry) => entry.id === req.params.keyId);
    if (!key) return res.status(404).json({ error: "No such key." });
    log({ type: "assets", message: `key revealed in the dashboard: ${key.label || key.id} on ${account.label || account.id}` });
    res.json({ ok: true, value: key.value || "" });
  });

  router.get("/accounts/:id/cookie/reveal", (req, res) => {
    const account = accounts.get(req.params.id);
    if (!account) return res.status(404).json({ error: "No such account." });
    log({ type: "assets", message: `cookie revealed in the dashboard: ${account.label || account.id}` });
    res.json({ ok: true, value: account.cookie || "" });
  });

  router.post("/accounts/:id/verify", async (req, res) => {
    const account = accounts.get(req.params.id);
    if (!account) return res.status(404).json({ error: "No such account." });
    if (!account.cookie) return res.status(400).json({ error: "That account has no cookie to check." });
    const identity = await roblox.whoAmI(account.cookie);
    account.cookieValid = Boolean(identity);
    account.cookieCheckedAt = new Date().toISOString();
    if (identity) account.identity = identity;
    accounts.save();
    res.json({ ok: Boolean(identity), identity, ...(await accountsView()) });
  });

  router.delete("/accounts/:id", async (req, res) => {
    accounts.remove(req.params.id);
    log({ type: "assets", message: `account removed: ${req.params.id}` });
    res.json({ ok: true, ...(await accountsView()) });
  });

  return {
    TOOLS,
    toolNames,
    handleTool,
    describeOutcome,
    approveIfNothingToReview,
    applyScreeningPolicy,
    queue,
    accounts,
    ledger,
    router,
    config,
    configView,
    pendingCount: () => queue.pending().length,
    drain() { queue.drain(); },
    busy: () => queue.busy(),
    shutdown() { clearInterval(queue.sweepTimer); },
  };
}
