// @ts-check
// Every image a tool returns (screen_capture, capture_plugin_gui, ...) is
// written to <data>/screenshots on the hub and its path added to the result,
// so an agent that needs the file never decodes base64 through a shell. Those
// decode commands (PowerShell [IO.File]::WriteAllText / FromBase64String
// chunks) are what antivirus flags as malicious command lines.
//
// save_image then copies one of those saved images to a file the agent names
// (an attachments folder, a repo's docs), so it never needs a shell for that
// either: anywhere on the hub while the capture.saveImage.allowedFolders rule
// lists none, else only inside the gateway's own image folder or a listed
// folder, checked on the real path (links, '..' and letter case resolved).
// v2: lib/saved-images.js.
import fs from 'node:fs';
import path from 'node:path';
import { RuleRefusal } from '../../rules/decision.js';
import { errorText } from '../../machines/backend.js';
import { fill } from '../../core/text.js';
import { expandHome, isInside } from '../transfer/insert.js';
import { AGENT_TEXT_NOTES_IMAGE_SAVED } from '../../constants/agentText.js';
import { DATA_IMAGES_PRUNE_EVERY_MS } from '../../constants/data.js';
import {
  IMAGES_FOLDER, IMAGES_RECENT_LIMIT, IMAGES_SAVE_IMAGE_EXTENSIONS, IMAGES_SAVE_IMAGE_OVERWRITE_NEEDS_FLAG, IMAGES_SAVE_IMAGE_SOURCE_MUST_BE_SAVED,
  IMAGES_SIGNATURES, IMAGES_SIGNATURE_BYTES,
} from '../../constants/capture.js';

/**
 * @typedef {import('../../rules/registry.js').Registry} Registry
 * @typedef {import('../../core/activity.js').Activity} Activity
 * @typedef {import('../../core/text.js').ToolResult} ToolResult
 * @typedef {{tool: string, targetStudioId: string|null, file: string}} Remembered
 */

const DAY_MS = 24 * 60 * 60 * 1000;
// The format each image extension means (file format names, not policy).
const FORMAT_OF_EXT = Object.freeze({ '.png': 'png', '.jpg': 'jpeg', '.jpeg': 'jpeg' });
const MIME_JPEG = 'image/jpeg';

/** @param {*} value @param {boolean} [isError] @returns {ToolResult} */
const json = (value, isError = false) => ({ content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value, isError });

/**
 * Where writing to `file` really lands: the real path of its nearest existing ancestor (links and junctions followed,
 * letter case as on disk) with the rest of the path after it. null when a link on the way points nowhere: writing
 * through it would create its target, wherever that is.
 * @param {string} file an absolute, resolved path @returns {string|null}
 */
export function realTarget(file) {
  /** @type {string[]} */
  const rest = [];
  let at = file;
  for (;;) {
    try { return path.join(fs.realpathSync.native(at), ...rest); } catch { /* not there (yet) */ }
    try { if (fs.lstatSync(at).isSymbolicLink()) return null; } catch { /* not there at all */ }
    const parent = path.dirname(at);
    if (parent === at) return null;
    rest.unshift(path.basename(at));
    at = parent;
  }
}

/**
 * @param {{rules: Registry, activity: Activity, dataDir: string, now?: () => number}} o
 */
export function createSavedImages({ rules, activity, dataDir, now = Date.now }) {
  const dir = path.join(dataDir, IMAGES_FOLDER);
  /** @type {Remembered[]} newest last */
  const recent = [];
  let lastPrune = -Infinity;
  const keepDays = () => /** @type {number} */ (rules.get('data.images.keepDays'));

  /** Deletes saved images older than data.images.keepDays, at most every DATA_IMAGES_PRUNE_EVERY_MS. @param {{force?: boolean}} [o] */
  function prune({ force = false } = {}) {
    if (!force && now() - lastPrune < DATA_IMAGES_PRUNE_EVERY_MS) return [];
    lastPrune = now();
    const cutoff = now() - keepDays() * DAY_MS;
    /** @type {string[]} */
    const gone = [];
    let names = [];
    try { names = fs.readdirSync(dir); } catch { return gone; }
    for (const name of names) {
      const file = path.join(dir, name);
      try { if (fs.statSync(file).mtimeMs < cutoff) { fs.rmSync(file, { force: true }); gone.push(file); } } catch { /* gone already */ }
    }
    if (gone.length) {
      activity.decide({ rule: 'data.images.keepDays', action: 'other', summary: `Deleted ${gone.length} saved image${gone.length === 1 ? '' : 's'} older than ${keepDays()} days`, detail: { count: gone.length, keepDays: keepDays() } });
    }
    return gone;
  }

  /** @param {string} tool @param {Record<string, *>} args @param {string} file */
  function remember(tool, args, file) {
    recent.push({ tool: String(tool), targetStudioId: args?.target_studio_id ? String(args.target_studio_id) : null, file });
    if (recent.length > IMAGES_RECENT_LIMIT) recent.splice(0, recent.length - IMAGES_RECENT_LIMIT);
  }

  /**
   * Adds a "saved at" line for the images in a tool result that the tool has
   * not already saved itself (one whose structured result names a path).
   * Call it on every tool result (IMAGES_SAVE_ALL: always).
   * @param {string} tool @param {ToolResult} result @param {Record<string, *>} [args] @returns {ToolResult}
   */
  function save(tool, result, args = {}) {
    const content = result?.content;
    if (!Array.isArray(content)) return result;
    const ownPath = result.structuredContent?.path;
    if (ownPath) {
      if (typeof ownPath === 'string' && content.some((item) => item?.type === 'image')) remember(tool, args, ownPath);
      return result;
    }
    const images = content.filter((item) => item?.type === 'image' && typeof item.data === 'string' && item.data);
    if (!images.length) return result;
    /** @type {string[]} */
    const paths = [];
    try {
      fs.mkdirSync(dir, { recursive: true });
      const stamp = new Date(now()).toISOString().replace(/[:.]/g, '-');
      const safeTool = String(tool).replace(/[^\w-]/g, '_');
      images.forEach((image, index) => {
        const ext = image.mimeType === MIME_JPEG ? 'jpg' : 'png';
        const suffix = images.length > 1 ? `-${index + 1}` : '';
        const file = path.join(dir, `${safeTool}-${stamp}${suffix}.${ext}`);
        fs.writeFileSync(file, Buffer.from(String(image.data), 'base64'));
        paths.push(file);
      });
    } catch {
      return result;
    }
    for (const file of paths) remember(tool, args, file);
    prune();
    const savedAt = paths.length === 1 ? `Image saved at ${paths[0]}.` : `Images saved at ${paths.join(', ')}.`;
    return { ...result, content: [...content, { type: 'text', text: fill(AGENT_TEXT_NOTES_IMAGE_SAVED, { savedAt }) }] };
  }

  /** The format a file's first bytes say it is ('png', 'jpeg'), or null. @param {string} file */
  function formatOf(file) {
    try {
      const fd = fs.openSync(file, 'r');
      const head = Buffer.alloc(IMAGES_SIGNATURE_BYTES);
      try { fs.readSync(fd, head, 0, IMAGES_SIGNATURE_BYTES, 0); } finally { fs.closeSync(fd); }
      for (const [format, sig] of Object.entries(IMAGES_SIGNATURES)) if (sig.every((byte, i) => head[i] === byte)) return format;
    } catch { /* unreadable */ }
    return null;
  }

  /** @param {import('../../rules/decision.js').DecisionInit} init @returns {never} */
  const refuse = (init) => { throw new RuleRefusal(activity.decide(init)); };

  /**
   * Where save_image may write: null (anywhere) while the capture.saveImage.allowedFolders rule lists none, else the
   * gateway's image folder and the listed ones ('~' expanded).
   * @returns {string[]|null}
   */
  const folders = () => {
    const listed = /** @type {string[]} */ (rules.get('capture.saveImage.allowedFolders'));
    return listed.length ? [dir, ...listed.map((f) => expandHome(f))] : null;
  };

  /** save_image. @param {Record<string, *>} args @returns {ToolResult} */
  function saveImage(args = {}) {
    const hasSource = typeof args.source === 'string' && Boolean(args.source.trim());
    const hasTool = typeof args.from_tool === 'string' && Boolean(args.from_tool.trim());
    if (hasSource === hasTool) return json({ ok: false, fault: 'yours', error: 'save_image needs exactly one of source (a path an image result gave) or from_tool (the tool whose newest image to copy).' }, true);

    let source;
    if (hasSource) {
      source = path.resolve(args.source.trim());
      if (IMAGES_SAVE_IMAGE_SOURCE_MUST_BE_SAVED && !isInside(dir, source)) {
        refuse({ constant: 'capture.IMAGES_SAVE_IMAGE_SOURCE_MUST_BE_SAVED', action: 'refuse', summary: `Refused save_image: ${source} is not a saved image`, detail: { dir, source } });
      }
    } else {
      const tool = args.from_tool.trim();
      const studio = args.target_studio_id ? String(args.target_studio_id) : null;
      const match = [...recent].reverse().find((entry) => entry.tool === tool && (!studio || entry.targetStudioId === studio) && fs.existsSync(entry.file));
      if (!match) return json({ ok: false, fault: 'yours', error: `no saved image from ${tool}${studio ? ` on ${studio}` : ''} since the gateway started. Run the tool again, or pass source with the path its result gave.` }, true);
      source = match.file;
    }
    let stat;
    try { stat = fs.statSync(source); } catch { return json({ ok: false, fault: 'yours', error: `no saved image at ${source}; images older than ${keepDays()} days are removed.` }, true); }
    if (!stat.isFile()) return json({ ok: false, fault: 'yours', error: `${source} is not a file.` }, true);

    const dest = typeof args.destination === 'string' ? args.destination.trim() : '';
    if (!dest || !path.isAbsolute(dest)) return json({ ok: false, fault: 'yours', error: 'destination must be an absolute path on the hub PC, ending in .png or .jpg.' }, true);
    let destination = path.resolve(dest);
    const ext = path.extname(destination).toLowerCase();
    const wanted = IMAGES_SAVE_IMAGE_EXTENSIONS.includes(ext) ? /** @type {Record<string, string>} */ (FORMAT_OF_EXT)[ext] : undefined;
    if (!wanted) {
      refuse({ constant: 'capture.IMAGES_SAVE_IMAGE_EXTENSIONS', action: 'refuse', summary: `Refused save_image: ${destination} is not an image file name`, agentText: `destination must end in ${IMAGES_SAVE_IMAGE_EXTENSIONS.join(', ')}.`, detail: { destination } });
    }
    const format = formatOf(source);
    // The name's ending follows the picture: a JPEG asked for as .png is written as .jpg, and the answer says so.
    const renamed = Boolean(format && format !== wanted);
    if (renamed) destination = `${destination.slice(0, -ext.length)}${format === 'png' ? '.png' : '.jpg'}`;
    const note = renamed ? { note: `The image is a ${format === 'png' ? 'PNG' : 'JPEG'}, so the file ends in ${path.extname(destination)}.` } : {};
    // With folders listed (capture.saveImage.allowedFolders): only inside one of them or the image folder, on the real path.
    const allowed = folders();
    const real = realTarget(destination);
    const inside = !allowed || (real !== null && allowed.some((folder) => {
      let base;
      try { base = fs.realpathSync.native(folder); } catch { return false; }
      return isInside(base, real);
    }));
    if (!inside && allowed) {
      refuse({ rule: 'capture.saveImage.allowedFolders', action: 'refuse', summary: `Refused save_image: ${destination} is outside the folders it may write into`, detail: { path: destination, folders: allowed.join(', ') } });
    }
    if (destination === source) return json({ ok: true, path: destination, source, bytes: stat.size, ...note });
    if (IMAGES_SAVE_IMAGE_OVERWRITE_NEEDS_FLAG && fs.existsSync(destination) && args.overwrite !== true) {
      refuse({ constant: 'capture.IMAGES_SAVE_IMAGE_OVERWRITE_NEEDS_FLAG', action: 'refuse', summary: `Refused save_image: ${destination} already exists`, detail: { destination } });
    }
    try {
      // Written to the real path checked above, so a link can't send it elsewhere.
      const target = real ?? destination;
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(source, target);
    } catch (e) {
      return json({ ok: false, error: `could not write ${destination}: ${errorText(e)}` }, true);
    }
    return json({ ok: true, path: destination, source, bytes: stat.size, ...note });
  }

  return { dir, save, saveImage, prune, folders, recent: () => [...recent] };
}
