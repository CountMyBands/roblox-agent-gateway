// @ts-check
// A second opinion before a person gives theirs: every request carrying
// artwork is screened against the Roblox Community Standards while it sits in
// the queue. Only IMAGES are judged (SCREENING_INCLUDE_TEXT is off): titles
// and descriptions are never sent.
//
// Who judges is a pluggable ScreeningProvider, one per engine: Claude Code
// (providers/claude.js) or the Codex CLI (providers/codex.js), picked by the
// settings screening.engine and screening.fallbackEngine; tests use fakes.
// This file does what is the same for every provider: the prompt
// (SCREENING_PROMPT + the standards + the fixed look-only line), the backdrop
// copies of transparent PNGs, splitting a batch into calls of
// SCREENING_MAX_IMAGES_PER_CALL, merging the verdicts (the worst wins),
// per-image verdicts, a missing program, and the fallback engine and model.
// v2: lib/assets/review.js.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decode, encode, flatten, hasTransparency, visibleLuminance } from './png.js';
import {
  SCREENING_BACKDROP_BEHIND_DARK, SCREENING_BACKDROP_BEHIND_LIGHT, SCREENING_BACKDROP_LIGHT_FROM, SCREENING_COPY_DEFLATE_LEVEL,
  SCREENING_DISTRUST_INCONSISTENT_VERDICTS, SCREENING_ENGINE_MISSING_TEXT, SCREENING_FALLBACK_ON, SCREENING_IMAGE_KINDS, SCREENING_LOCAL_FAILURE_PATTERN,
  SCREENING_MAX_IMAGES_PER_CALL, SCREENING_OUTPUT_SCHEMA, SCREENING_PROMPT_DEFAULT, SCREENING_PROMPT_FILE, SCREENING_PROMPT_FILE_PATTERN,
  SCREENING_PROMPT_LOOK_ONLY, SCREENING_PROMPT_NO_IMAGES, SCREENING_REQUIRE_PROMPT, SCREENING_REQUIRE_PROMPT_TEXT, SCREENING_STANDARDS_FILE,
  SCREENING_TIMEOUT_MS, SCREENING_VIEWABLE_EXTENSIONS,
} from '../../constants/screening.js';
import { fill } from '../../core/text.js';
import { stagedName } from './snapshots.js';

/**
 * What a provider is asked for one call.
 * @typedef {object} ScreeningCall
 * @property {string} prompt        the full instructions, standards and media list
 * @property {string[]} images      image files to show, in the prompt's order (backdrop copies where needed); named by position only
 * @property {string[]} [labels]    each image's name to show the model (never on a command line), in the same order
 * @property {string} model
 * @property {string} effort
 * @property {string} schema        SCREENING_OUTPUT_SCHEMA (JSON Schema text) the answer must follow
 * @property {number} timeoutMs
 * @property {string} workDir       an empty scratch folder for this call, removed afterwards
 *
 * What a provider answers (the schema's shape).
 * @typedef {object} RawVerdict
 * @property {'clear'|'caution'|'violation'} verdict
 * @property {string} summary
 * @property {string} [worstCase]
 * @property {*[]} [concerns]
 * @property {{image: number, verdict: string, reason: string}[]|null} [images]
 *
 * A screening provider. judge() throws on failure; a message matching
 * SCREENING_LOCAL_FAILURE_PATTERN is a local failure that no other model
 * would fix (no fallback).
 * @typedef {object} ScreeningProvider
 * @property {string} name          the engine ('claude', 'codex') or a test's name
 * @property {string} [label]       as people see it ('Claude Code')
 * @property {string} [command]     the program it runs
 * @property {(call: ScreeningCall) => Promise<RawVerdict>} judge
 * @property {() => {found: boolean, detail?: string}} [status]   is the program there (a missing one holds the request)
 *
 * One engine and model to judge with, and the setting that chose it (named
 * when its program is missing).
 * @typedef {{provider: ScreeningProvider, model: string, engine?: string, setting?: string}} ScreeningSlot
 */

export class PromptError extends Error {}

/** The chosen engine's program is not installed: a local failure that names the setting that chose it. */
export class EngineMissing extends Error {
  /** @param {string} message @param {{setting: string, engine: string}} o */
  constructor(message, { setting, engine }) {
    super(message);
    this.name = 'EngineMissing';
    this.setting = setting;
    this.engine = engine;
  }
}

/** Throws EngineMissing when the slot's program is known to be missing. @param {ScreeningSlot} slot */
export function checkInstalled(slot) {
  const status = slot.provider.status?.();
  if (!status || status.found !== false) return;
  const setting = slot.setting ?? 'screening.engine';
  const engine = slot.engine ?? slot.provider.name;
  throw new EngineMissing(fill(SCREENING_ENGINE_MISSING_TEXT, { command: slot.provider.command ?? engine, engine: slot.provider.label ?? engine, setting }), { setting, engine });
}

/** "Codex gpt-5.6-luna", "Claude Code (its default model)". @param {ScreeningSlot} slot */
export const slotName = (slot) => `${slot.provider.label ?? slot.provider.name} ${slot.model || '(its default model)'}`;

const SEVERITY = /** @type {Record<string, number>} */ ({ clear: 0, caution: 1, violation: 2 });
/** @param {string} a @param {string} b */
const worse = (a, b) => (SEVERITY[b] > SEVERITY[a] ? b : a);
const LOCAL_FAILURE = new RegExp(SCREENING_LOCAL_FAILURE_PATTERN, 'i');

/** Fall back on anything EXCEPT failures known to be local and deterministic. @param {*} message */
export function shouldFallBack(message) {
  const text = String(message || '').trim();
  if (!text || SCREENING_FALLBACK_ON !== 'nonLocalFailures') return false;
  return !LOCAL_FAILURE.test(text);
}

// --------------------------------------------------------------- the standards

const HERE = path.dirname(fileURLToPath(import.meta.url));
// src/features/uploads -> v3's own folder (v3/reference/ now; the repo root's reference/ after the cut-over
// moves v3 up, so the same path works both times). Never v2's copy: v2 keeps its own.
const STANDARDS_CANDIDATES = [path.resolve(HERE, '..', '..', '..', SCREENING_STANDARDS_FILE)];
const DEFAULT_PROMPT_PATH = path.resolve(HERE, '..', '..', '..', SCREENING_PROMPT_FILE);
const PROMPT_VALUE_RE = new RegExp(SCREENING_PROMPT_FILE_PATTERN);
const standardsCache = { stamp: '', text: /** @type {string|null} */ (null), file: '' };

/** The saved Community Standards, without the file's HTML comment header; '' when missing. */
export function loadStandards() {
  for (const file of STANDARDS_CANDIDATES) {
    let stamp;
    try { const s = fs.statSync(file); stamp = `${file}:${s.mtimeMs}:${s.size}`; } catch { continue; }
    if (standardsCache.stamp !== stamp) {
      standardsCache.text = fs.readFileSync(file, 'utf8').replace(/^\s*<!--[\s\S]*?-->\s*/, '').trim();
      standardsCache.stamp = stamp;
      standardsCache.file = file;
    }
    return standardsCache.text || '';
  }
  return '';
}

/** Strips leading HTML comment headers from a prompt or standards markdown file. @param {string} raw */
const stripLeadingComments = (raw) => String(raw).replace(/^(?:\s*<!--[\s\S]*?-->\s*)+/, '').trim();

/** Expands a leading ~/ or ~\ to the user's home folder. @param {string} filePath */
export function expandHome(filePath) {
  return /^~[\\/]/.test(filePath) ? path.join(os.homedir(), filePath.slice(2)) : filePath;
}

/**
 * Checks that a screening.promptFile value selects a readable, non-empty prompt file ('default' for the bundled
 * reference/screening-prompt.md, or a full path to a custom file). Never falls back silently.
 * @param {*} settingValue @param {{defaultFile?: string}} [o]
 * @returns {{ok: true, file: string, isDefault: boolean, text: string}|{ok: false, error: string, file?: string, isDefault?: boolean}}
 */
export function checkPromptFile(settingValue, { defaultFile = DEFAULT_PROMPT_PATH } = {}) {
  const raw = typeof settingValue === 'string' ? settingValue.trim() : '';
  if (!raw) {
    return { ok: false, error: 'No screening prompt is selected. Choose the default prompt or a readable prompt file in Settings (search for screening) (screening.promptFile).' };
  }
  const isDefault = raw === SCREENING_PROMPT_DEFAULT;
  if (!isDefault && !PROMPT_VALUE_RE.test(raw)) {
    return { ok: false, isDefault: false, error: `Screening prompt path must be 'default' or a full path to a readable file (got '${raw}'). Fix it in Settings (search for screening) (screening.promptFile).` };
  }
  const file = isDefault ? defaultFile : expandHome(raw);
  let stat;
  try {
    stat = fs.statSync(file);
  } catch (error) {
    const code = /** @type {NodeJS.ErrnoException} */ (error)?.code;
    const why = code === 'ENOENT' ? 'file not found' : (error instanceof Error ? error.message : String(error));
    return {
      ok: false, file, isDefault,
      error: isDefault
        ? `Could not read the default screening prompt (${SCREENING_PROMPT_FILE}): ${why}. Restore it or choose a custom prompt file in Settings (search for screening) (screening.promptFile).`
        : `Could not read screening prompt file '${raw}': ${why}. Choose a readable file or switch back to the default prompt in Settings (search for screening) (screening.promptFile).`,
    };
  }
  if (!stat.isFile()) {
    return {
      ok: false, file, isDefault,
      error: isDefault
        ? `Could not read the default screening prompt (${SCREENING_PROMPT_FILE}): path is not a file.`
        : `Screening prompt path is a folder, not a file: '${raw}'. Choose a readable prompt file in Settings (search for screening) (screening.promptFile).`,
    };
  }
  let text;
  try {
    text = stripLeadingComments(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return {
      ok: false, file, isDefault,
      error: isDefault
        ? `Could not read the default screening prompt (${SCREENING_PROMPT_FILE}): ${why}.`
        : `Could not read screening prompt file '${raw}': ${why}. Choose a readable file or switch back to the default prompt in Settings (search for screening) (screening.promptFile).`,
    };
  }
  if (!text) {
    return {
      ok: false, file, isDefault,
      error: isDefault
        ? `Could not read the default screening prompt (${SCREENING_PROMPT_FILE}): the file is empty.`
        : `Screening prompt file is empty: '${raw}'. Add instructions to it or switch back to the default prompt in Settings (search for screening) (screening.promptFile).`,
    };
  }
  return { ok: true, file, isDefault, text };
}

/**
 * Loads the configured screening prompt ('default' or a custom file path). Throws PromptError (local failure, no fallback)
 * whenever none is selected or the file is missing, unreadable or empty.
 * @param {*} settingValue @param {{defaultFile?: string}} [o] @returns {string}
 */
export function loadPrompt(settingValue, o) {
  const checked = checkPromptFile(settingValue, o);
  if (!checked.ok) throw new PromptError(checked.error);
  return checked.text;
}

// ------------------------------------------------------------------- the prompt

/** A file's own name; snapshots from before the G1 fix were named "<index>-<original name>". @param {string} file */
export const imageLabel = (file) => path.basename(file).replace(/^\d+-/, '');

/**
 * The name to show for one of a request's files: its fileLabels entry (the
 * agent's file name; the snapshot itself is named by position only), else the
 * file's own name.
 * @param {{files?: string[], fileLabels?: string[]}} request @param {string} file
 */
export function labelFor(request, file) {
  const index = (request.files || []).indexOf(file);
  return (index >= 0 && request.fileLabels?.[index]) || imageLabel(file);
}

/** @param {string[]} images @param {string[]} [labels] */
function mediaNote(images, labels = []) {
  if (!images.length) return SCREENING_PROMPT_NO_IMAGES;
  return `${images.length} image(s), attached to this message in this order:\n${images.map((file, index) => `  Image ${index + 1}: ${labels[index] || imageLabel(file)}`).join('\n')}`;
}

/**
 * The prompt for one call: the instructions (from reference/screening-prompt.md
 * or a custom prompt file) with {{STANDARDS}}, {{KIND}} and {{MEDIA}} filled in
 * (appended automatically if a custom prompt omits them), then the fixed look-only line.
 * @param {{template: string, standards: string, kind: string, images: string[], labels?: string[]}} o
 */
export function buildPrompt({ template, standards, kind, images, labels = [] }) {
  const cleaned = stripLeadingComments(String(template || ''));
  if (SCREENING_REQUIRE_PROMPT && !cleaned) {
    throw new PromptError(fill(SCREENING_REQUIRE_PROMPT_TEXT, { path: 'the Screening prompt setting' }));
  }
  if (SCREENING_REQUIRE_PROMPT && !standards) throw new PromptError(`No Community Standards at ${SCREENING_STANDARDS_FILE}. Restore the screening resources.`);
  /** @type {Record<string, string>} */
  const values = { STANDARDS: standards, KIND: kind, MEDIA: mediaNote(images, labels) };
  const hasStandards = /\{\{STANDARDS\}\}/.test(cleaned);
  const hasMedia = /\{\{MEDIA\}\}/.test(cleaned);
  let body = cleaned.replace(/\{\{(\w+)\}\}/g, (whole, key) => (key in values ? values[key] : whole));
  if (!hasStandards) body += `\n\n--- THE ROBLOX COMMUNITY STANDARDS, IN FULL ---\n${standards}\n--- END OF STANDARDS ---`;
  if (!hasMedia) body += `\n\n--- THE ARTWORK UNDER REVIEW ---\nKind:        ${kind}\n\nMedia:       ${values.MEDIA}\n--- END OF ARTWORK ---`;
  return `${body}\n\n${SCREENING_PROMPT_LOOK_ONLY}`;
}

// ---------------------------------------------------------------- what is seen

/** @param {{files?: string[]}} request */
export const viewableImages = (request) => (request.files || []).filter((file) => SCREENING_VIEWABLE_EXTENSIONS.includes(path.extname(file).toLowerCase()));

/** Anything carrying an image the model can be shown is screened. @param {{files?: string[]}} request */
export const worthScreening = (request) => viewableImages(request).length > 0;

/** @param {{files?: string[], type?: string}} request @param {string[]} [images] */
export function canReviewAllMedia(request, images = viewableImages(request)) {
  const files = request.files || [];
  if (!SCREENING_IMAGE_KINDS.includes(String(request.type))) return false;
  if (!files.length) return false;
  return files.length === images.length && files.every((file, index) => file === images[index]);
}

/** The screening saw every file of the request. @param {*} request */
export function hasCompleteCoverage(request) {
  return request.review?.state === 'done' && request.review.mediaComplete === true
    && canReviewAllMedia(request) && request.review.sawImages === (request.files || []).length;
}

// ------------------------------------------------------------- backdrop copies

/** Darker grey behind light art, lighter behind dark art. @param {{data: Buffer}} image @returns {[number, number, number]} */
export function backdropFor(image) {
  const luminance = visibleLuminance(image);
  const grey = luminance === null || luminance >= SCREENING_BACKDROP_LIGHT_FROM ? SCREENING_BACKDROP_BEHIND_LIGHT : SCREENING_BACKDROP_BEHIND_DARK;
  return [grey, grey, grey];
}

/**
 * Transparent PNGs flattened onto a contrasting grey, so light art does not
 * reach the model looking empty. The upload always uses the originals. A
 * copy is named by its position only (it reaches the command line).
 * @param {string[]} images @param {string} workDir
 */
export async function screeningCopies(images, workDir) {
  const shown = [];
  for (const [index, file] of images.entries()) {
    let copy = file;
    if (path.extname(file).toLowerCase() === '.png') {
      try {
        const image = decode(await fs.promises.readFile(file));
        if (hasTransparency(image)) {
          copy = path.join(workDir, `backdrop-${stagedName(index + 1, file)}`);
          await fs.promises.writeFile(copy, encode(flatten(image, backdropFor(image)), { level: SCREENING_COPY_DEFLATE_LEVEL }));
        }
      } catch {
        copy = file;
      }
    }
    shown.push(copy);
    // Decoding is synchronous; let the gateway breathe between images.
    await new Promise((resolve) => setImmediate(resolve));
  }
  return shown;
}

// ---------------------------------------------------------------- the verdicts

/**
 * One call's per-image verdicts in the call's order, or null when they can't
 * be trusted to say which image is which. Null never loosens anything.
 * @param {RawVerdict} part @param {number} count
 */
export function chunkImageVerdicts(part, count) {
  if (!Array.isArray(part.images) || part.images.length !== count) return null;
  /** @type {({verdict: string, reason: string}|null)[]} */
  const byNumber = new Array(count).fill(null);
  for (const entry of part.images) {
    const number = Number(entry?.image);
    if (!Number.isInteger(number) || number < 1 || number > count || byNumber[number - 1]) return null;
    if (!(entry.verdict in SEVERITY)) return null;
    byNumber[number - 1] = { verdict: entry.verdict, reason: String(entry.reason || '').trim() };
  }
  const all = /** @type {{verdict: string, reason: string}[]} */ (byNumber);
  const worst = all.reduce((verdict, entry) => worse(verdict, entry.verdict), 'clear');
  if (SCREENING_DISTRUST_INCONSISTENT_VERDICTS && SEVERITY[worst] < SEVERITY[part.verdict]) return null;
  return all;
}

/**
 * Several calls' answers merged into one verdict: the worst decides, every
 * concern survives, per-image verdicts are renumbered to file indexes.
 * @param {{files?: string[], fileLabels?: string[]}} request @param {string[][]} chunks @param {RawVerdict[]} parts
 */
export function mergeChunks(request, chunks, parts) {
  const files = request.files || [];
  /** @type {{index: number, label: string, verdict: string, reason: string}[]|null} */
  let perImage = [];
  for (const [index, part] of parts.entries()) {
    const verdicts = chunkImageVerdicts(part, chunks[index].length);
    if (!verdicts) { perImage = null; break; }
    for (const [position, file] of chunks[index].entries()) perImage.push({ index: files.indexOf(file), label: labelFor(request, file), ...verdicts[position] });
  }
  const verdict = [...parts.map((part) => part.verdict), ...(perImage || []).map((entry) => entry.verdict)].reduce(worse, 'clear');
  const worstCases = parts.map((part) => part.worstCase).filter((text) => text && !/^\s*none found\.?\s*$/i.test(text));
  return {
    verdict,
    summary: parts.length === 1 ? parts[0].summary : parts.map((part, index) => `Images ${index * SCREENING_MAX_IMAGES_PER_CALL + 1}-${index * SCREENING_MAX_IMAGES_PER_CALL + chunks[index].length}: ${part.summary}`).join(' '),
    worstCase: worstCases.join(' ') || 'none found',
    // Each concern names its image as the prompt labelled it ('Image 3: sword.png'); the file index is added so a flagged image's severity and category can be told to the agent.
    concerns: parts.flatMap((part, at) => (part.concerns || []).map((/** @type {*} */ concern) => {
      const index = concernIndex(request, chunks[at], concern);
      return index === null ? concern : { ...concern, index };
    })),
    images: perImage,
  };
}

/**
 * Which file a concern is about: the image number the prompt gave it within
 * its call, else its label; null when it names neither.
 * @param {*} request @param {string[]} chunk @param {*} concern
 */
export function concernIndex(request, chunk, concern) {
  const text = String(concern?.image ?? '');
  const files = request.files || [];
  const number = Number(/(\d+)/.exec(text)?.[1]);
  if (Number.isInteger(number) && number >= 1 && number <= chunk.length) return files.indexOf(chunk[number - 1]);
  const named = chunk.find((file) => text.includes(labelFor(request, file)));
  return named ? files.indexOf(named) : null;
}

const CONCERN_SEVERITY = /** @type {Record<string, number>} */ ({ low: 1, medium: 2, high: 3 }); // not-a-rule: the schema's severities in order

/**
 * What the screening said about one file, for the agent: its verdict, the
 * reason, and the worst concern's severity and category (the standard it
 * falls under). null when the file has no verdict of its own or is clear.
 * @param {*} review @param {number} index
 * @returns {{verdict: string, reason: string, severity?: string, category?: string}|null}
 */
export function flagOf(review, index) {
  if (review?.state !== 'done' || !Array.isArray(review.images)) return null;
  const own = review.images.find((/** @type {*} */ entry) => entry.index === index);
  if (!own || own.verdict === 'clear') return null;
  const worst = (review.concerns || [])
    .filter((/** @type {*} */ concern) => concern.index === index)
    .sort((/** @type {*} */ a, /** @type {*} */ b) => (CONCERN_SEVERITY[b.severity] || 0) - (CONCERN_SEVERITY[a.severity] || 0))[0];
  return {
    verdict: own.verdict,
    reason: own.reason || (own.verdict === 'violation' ? 'flagged as a violation of the Community Standards' : 'needs a judgement call'),
    ...(worst?.severity ? { severity: String(worst.severity) } : {}),
    ...(worst?.area ? { category: String(worst.area) } : {}),
  };
}

/**
 * Which files the screening flagged on their own, and the verdict on the
 * rest; null unless a violation can be pinned on particular images.
 * @param {*} review
 */
export function screeningSplit(review) {
  if (review?.state !== 'done' || review.verdict !== 'violation' || !Array.isArray(review.images)) return null;
  const flagged = review.images.filter((/** @type {*} */ entry) => entry.verdict === 'violation');
  if (!flagged.length) return null;
  const rest = review.images.filter((/** @type {*} */ entry) => entry.verdict !== 'violation');
  return {
    flagged: flagged.map((/** @type {*} */ { index, label, reason }) => ({ index, label, reason: reason || 'flagged as a violation of the Community Standards' })),
    restVerdict: /** @type {string} */ (rest.reduce((/** @type {string} */ verdict, /** @type {*} */ entry) => worse(verdict, entry.verdict), 'clear')),
  };
}

// ------------------------------------------------------------------- running

/**
 * @param {*} request @param {{provider: ScreeningProvider, template: string, standards: string, model: string, effort: string, engine?: string, setting?: string, tmpDir?: string, now?: () => number}} o
 */
async function runAll(request, { provider, template, standards, model, effort, engine, setting, tmpDir = os.tmpdir(), now = Date.now }) {
  checkInstalled({ provider, model, engine, setting });
  const images = viewableImages(request);
  const chunks = [];
  for (let index = 0; index < images.length; index += SCREENING_MAX_IMAGES_PER_CALL) chunks.push(images.slice(index, index + SCREENING_MAX_IMAGES_PER_CALL));
  if (!chunks.length) chunks.push([]);
  const started = now();
  const parts = [];
  for (const chunk of chunks) {
    const labels = chunk.map((file) => labelFor(request, file));
    const prompt = buildPrompt({ template, standards, kind: request.type, images: chunk, labels });
    const workDir = fs.mkdtempSync(path.join(tmpDir, 'agent-gateway-screening-'));
    try {
      const shown = await screeningCopies(chunk, workDir);
      const answer = await provider.judge({ prompt, images: shown, labels, model, effort, schema: SCREENING_OUTPUT_SCHEMA, timeoutMs: SCREENING_TIMEOUT_MS, workDir });
      parts.push({ ...answer, worstCase: answer.worstCase || '', concerns: Array.isArray(answer.concerns) ? answer.concerns : [], images: Array.isArray(answer.images) ? answer.images : null });
    } finally {
      fs.rm(workDir, { recursive: true, force: true }, () => {});
    }
  }
  return {
    ...mergeChunks(request, chunks, parts),
    model,
    effort,
    provider: provider.name,
    sawImages: images.length,
    calls: parts.length,
    mediaComplete: canReviewAllMedia(request, images),
    durationMs: now() - started,
    checkedAt: new Date(now()).toISOString(),
  };
}

/**
 * Screens a request: the chosen engine and model, and if it cannot answer for
 * a reason another one might not share, the fallback engine and model (which
 * may be the other program). A missing program is local: it never falls back,
 * so the request waits for a person with the setting named. The result
 * always records which engine and model actually judged it.
 * @param {*} request
 * @param {{provider: ScreeningProvider, template: string, standards: string, model: string, engine?: string, setting?: string,
 *   fallback?: ScreeningSlot|null, fallbackModel?: string, effort: string, tmpDir?: string, now?: () => number}} o
 *   fallback: another engine and model; fallbackModel: the same provider with another model (v2's only kind)
 */
export async function runScreening(request, o) {
  /** @type {ScreeningSlot} */
  const main = { provider: o.provider, model: o.model, engine: o.engine ?? o.provider.name, setting: o.setting ?? 'screening.engine' };
  /** @type {ScreeningSlot|null} */
  const fallback = o.fallback
    ? { setting: 'screening.fallbackEngine', ...o.fallback, engine: o.fallback.engine ?? o.fallback.provider.name }
    : o.fallbackModel ? { provider: o.provider, model: o.fallbackModel, engine: main.engine, setting: 'screening.fallbackModel' } : null;
  try {
    return { ...(await runAll(request, { ...o, ...main })), engine: main.engine };
  } catch (error) {
    const message = /** @type {*} */ (error)?.message;
    const same = fallback && fallback.engine === main.engine && fallback.model === main.model;
    if (error instanceof PromptError || error instanceof EngineMissing || !fallback || same || !shouldFallBack(message)) throw error;
    try {
      const result = await runAll(request, { ...o, ...fallback });
      return { ...result, engine: fallback.engine, fellBackFrom: main.model, fellBackFromEngine: main.engine, fallbackReason: message };
    } catch (second) {
      const text = `${slotName(main)} could not run (${message}) and ${slotName(fallback)} could not either: ${/** @type {*} */ (second)?.message}`;
      if (second instanceof EngineMissing) throw new EngineMissing(text, { setting: second.setting, engine: second.engine });
      throw new Error(text);
    }
  }
}
