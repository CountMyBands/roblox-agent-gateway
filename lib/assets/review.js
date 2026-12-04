// A second opinion before you give yours: every request carrying artwork is
// screened against the Roblox Community Standards by Codex while it sits in
// the queue. The screening looks at IMAGES ONLY - titles and descriptions are
// never sent, so the verdict is a verdict on the artwork.
//
// A batch larger than one Codex call can carry is screened in several calls,
// and the verdicts are merged, so every image in a request is actually seen.
// The server may act on the merged verdict; automatic approval additionally
// requires that every file in the request was an image the screening saw.
//
// Every image also gets a verdict of its own, by number, so a violation can be
// pinned on the images that caused it: the server leaves those out and lets
// the rest go on, instead of refusing the whole batch over one picture.

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { decode, encode, flatten, hasTransparency, visibleLuminance } from "./png.js";

export const DEFAULT_REVIEW = {
  enabled: true,
  command: "codex",
  model: "gpt-5.6-luna",
  // Used only when the first model cannot answer because its usage is spent.
  // A screening that silently stops happening is worse than one done by the
  // second-choice model, because nothing on the card would say so.
  fallbackModel: "gpt-reserve",
  effort: "max",
  timeoutMs: 600000,
};

// A model name goes straight onto the codex command line, and on Windows that
// line can pass through cmd.exe, so only plain identifier characters are let in.
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:\/-]{0,79}$/;

export function isModelName(value) {
  return typeof value === "string" && MODEL_NAME.test(value);
}

// The reasoning efforts codex accepts, lowest first, and the bounds on how
// long one screening call may run.
export const REVIEW_EFFORTS = ["minimal", "low", "medium", "high", "xhigh", "max"];
export const REVIEW_TIMEOUT_MS = { min: 30_000, max: 30 * 60_000 };

// Listing every way a service can say "no" is a losing game, so the question
// is inverted: fall back on anything EXCEPT the failures we know are local and
// deterministic, which would fail identically on any model.
const LOCAL_FAILURE = /not found on PATH|timed out after|No screening instructions|Could not run '[^']*':/i;

export function shouldFallBack(message) {
  const text = String(message || "").trim();
  if (!text) return false;
  return !LOCAL_FAILURE.test(text);
}

// The shape the model must answer in. Prose in the prompt file cannot change
// this: a verdict always arrives with a summary, a worst case, concerns, and a
// verdict for each image by its number.
const SCHEMA = {
  type: "object",
  properties: {
    verdict: {
      type: "string",
      enum: ["clear", "caution", "violation"],
      description: "clear = nothing of concern in any image; caution = plausibly risky or needs a human judgement call; violation = at least one image would breach the standards.",
    },
    summary: { type: "string", description: "One or two sentences a human can act on." },
    worstCase: {
      type: "string",
      description: "The most damaging way a Roblox moderator, or a bad actor, could read any of these images - including what every letter group, number or shape in them could be taken to mean. Say 'none found' only after genuinely looking.",
    },
    concerns: {
      type: "array",
      items: {
        type: "object",
        properties: {
          image: { type: "string", description: "Which attached image this is about, as it was labelled in the prompt (number and file name)." },
          area: { type: "string", description: "The standard this falls under, named as it is named in the standards supplied with the prompt." },
          detail: { type: "string", description: "What specifically in that image raises it." },
          severity: { type: "string", enum: ["low", "medium", "high"] },
        },
        required: ["image", "area", "detail", "severity"],
        additionalProperties: false,
      },
    },
    images: {
      type: "array",
      description: "Exactly one entry for EVERY attached image, judged on that image alone. An image flagged 'violation' here is left out of the upload while the others go ahead, so flag only the images that are themselves the problem.",
      items: {
        type: "object",
        properties: {
          image: { type: "integer", description: "The image's number as labelled in the prompt (Image 1 is 1)." },
          verdict: { type: "string", enum: ["clear", "caution", "violation"], description: "This image's own verdict, graded exactly like the overall one." },
          reason: { type: "string", description: "For caution or violation: a short clause saying what in this image decided it, e.g. 'depicts a Molotov cocktail'. Empty when clear." },
        },
        required: ["image", "verdict", "reason"],
        additionalProperties: false,
      },
    },
  },
  required: ["verdict", "summary", "worstCase", "concerns", "images"],
  additionalProperties: false,
};

// Two files the screening reads from disk rather than from code, so both can be
// tuned without touching JavaScript: the instructions, and the standards they
// judge against. Both are re-read when they change.
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const STANDARDS_PATH = path.join(ROOT, "reference", "community-standards.md");
const PROMPT_PATH = path.join(ROOT, "reference", "screening-prompt.md");

function readCached(file, cache) {
  let stamp = "";
  try {
    const stat = fs.statSync(file);
    stamp = `${stat.mtimeMs}:${stat.size}`;
  } catch {
    cache.text = null;
    cache.stamp = "";
    return null;
  }
  if (cache.stamp !== stamp) {
    // Drop the HTML comment header; it is guidance for whoever edits the file.
    cache.text = fs.readFileSync(file, "utf8").replace(/^\s*<!--[\s\S]*?-->\s*/, "").trim();
    cache.stamp = stamp;
  }
  return cache.text;
}

const standardsCache = { stamp: "", text: null };
const promptCache = { stamp: "", text: null };

export const communityStandards = () => readCached(STANDARDS_PATH, standardsCache) || "";
export const promptTemplate = () => readCached(PROMPT_PATH, promptCache);

// Snapshot files are named "<index>-<original name>"; the label the model sees
// is the original name, so its concerns read back against the card.
export const imageLabel = (file) => path.basename(file).replace(/^\d+-/, "");

// The media line: exactly which images are attached, numbered, so a concern can
// point at one of them by name.
function mediaNote(images) {
  if (!images.length) return "No images were attached. There is nothing to judge; answer 'clear' with an empty concerns list.";
  return `${images.length} image(s), attached to this message in this order:\n${images.map((file, index) => `  Image ${index + 1}: ${imageLabel(file)}`).join("\n")}`;
}

export class PromptError extends Error {}

// Added after the instructions in code, so that editing screening-prompt.md
// can never drop it. The screening has no tools (see NO_TOOLS); this tells the
// model so, and tells it about the backdrop that screeningCopies() adds.
export const LOOK_ONLY = "HOW TO LOOK. Judge only by looking at the attached images. You have no tools for this and need none: do not run commands, open or read files, or try to decode an image yourself. Where an image has transparent areas, it is shown over a plain grey backdrop chosen to contrast with the artwork, so white or light artwork stays visible. The backdrop is not part of the artwork.";

export function buildPrompt(request, images = []) {
  const template = promptTemplate();
  if (!template) {
    // Reviewing with no instructions is worse than not reviewing: it would
    // produce a confident verdict from nothing.
    throw new PromptError(`No screening instructions at ${PROMPT_PATH}. Restore screening-prompt.md, or turn the pre-review off in the Assets settings.`);
  }
  const standards = communityStandards();
  if (!standards) throw new PromptError(`No Community Standards at ${STANDARDS_PATH}. Restore the screening resources.`);
  const values = { STANDARDS: standards, KIND: request.type, MEDIA: mediaNote(images) };
  return `${template.replace(/\{\{(\w+)\}\}/g, (whole, key) => (key in values ? values[key] : whole))}\n\n${LOOK_ONLY}`;
}

// Windows will not let spawn() run a .cmd shim, and `codex` on PATH is exactly
// that. Resolve to a real executable where one exists, and fall back to running
// the shim through the command processor rather than failing with ENOENT.
const WELL_KNOWN = process.platform === "win32"
  ? { codex: [path.join(process.env.LOCALAPPDATA || "", "OpenAI", "Codex", "bin", "codex.exe")] }
  : {};

const resolvedCache = new Map();

export function resolveCommand(command) {
  if (resolvedCache.has(command)) return resolvedCache.get(command);

  const direct = (file) => { try { return fs.statSync(file).isFile() ? file : null; } catch { return null; } };
  let found = null;

  if (command.includes("/") || command.includes("\\")) {
    found = direct(command);
  } else if (process.platform !== "win32") {
    for (const dir of (process.env.PATH || "").split(path.delimiter)) {
      found = direct(path.join(dir, command));
      if (found) break;
    }
  } else {
    const all = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
    const extensions = (process.env.PATHEXT || ".EXE;.CMD;.BAT").split(";").filter(Boolean);
    // npx and npm scripts prepend every ancestor node_modules/.bin to PATH, and
    // a stale package-local shim in one of them would otherwise shadow the CLI
    // the user actually installed. Those directories go last.
    const local = (dir) => /[\\/]node_modules[\\/]\.bin[\\/]?$/i.test(dir);
    const ordered = [...all.filter((dir) => !local(dir)), ...all.filter(local)];
    for (const dir of ordered) {
      for (const extension of extensions) {
        found = direct(path.join(dir, command + extension.toLowerCase())) || direct(path.join(dir, command + extension));
        if (found) break;
      }
      if (found) break;
    }
    if (!found) for (const candidate of WELL_KNOWN[command] || []) { found = direct(candidate); if (found) break; }
  }

  const result = found ? { command: found, viaShell: /\.(cmd|bat)$/i.test(found) } : null;
  resolvedCache.set(command, result);
  return result;
}

// Images Codex can be handed, and how many per call. A request with more is
// screened in several calls so that every image is still seen.
const VIEWABLE = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
export const MAX_IMAGES = 12;
export const viewableImages = (request) =>
  (request.files || []).filter((file) => VIEWABLE.has(path.extname(file).toLowerCase()));

// Anything carrying an image the model can be shown is screened: an image
// upload, or a gamepass, product or badge batch with icons. Audio, video,
// models and badge edits carry no image, so there is nothing to screen.
export const worthScreening = (request) => viewableImages(request).length > 0;

// The kinds whose files are all images by construction - uploads of images,
// and the icons on passes and products (new or edited) and badges - so seeing
// every image means seeing every file.
const IMAGE_KINDS = new Set(["Images", "Gamepasses", "Gamepass edits", "Products", "Product edits", "Badges"]);

export function canReviewAllMedia(request, images = viewableImages(request)) {
  const files = request.files || [];
  if (!IMAGE_KINDS.has(request.type)) return false;
  if (!files.length) return false;
  return files.length === images.length && files.every((file, index) => file === images[index]);
}

export function hasCompleteCoverage(request) {
  return request.review?.state === "done" && request.review.mediaComplete === true
    && canReviewAllMedia(request) && request.review.sawImages === (request.files || []).length;
}

// Electron exports variables that redirect or cripple a child CLI - most
// obviously ELECTRON_RUN_AS_NODE, which turns any Node-based tool into a bare
// Node process. A screening subprocess should look like the user's own shell.
const STRIPPED = ["ELECTRON_RUN_AS_NODE", "ELECTRON_NO_ATTACH_CONSOLE", "NODE_OPTIONS", "CODEX_CLI_PATH"];

export function childEnv(base = process.env) {
  const env = { ...base };
  for (const key of STRIPPED) delete env[key];
  return env;
}

// A screening judges pictures and needs no tools. A read-only sandbox still
// lets Codex run shell commands - PowerShell, on Windows - and on 2026-12-04 it
// used one to decode white-on-transparent PNGs by hand, which the antivirus
// killed as a malicious command line. So every tool that can start a process
// is switched off, and the user's own Codex config is not loaded at all: its
// MCP servers (this gateway among them), plugins and hooks have no place here.
// What is left - looking at the attached images, viewing an image, a read-only
// apply_patch - starts nothing. Code mode stays listed but fails closed with
// its host disabled. Feature names are those of codex-cli 0.173.
export const NO_TOOLS = [
  "--ignore-user-config",
  "--ignore-rules",
  ...["shell_tool", "unified_exec", "shell_snapshot", "code_mode_host", "hooks", "multi_agent",
    "apps", "plugins", "browser_use", "computer_use", "image_generation", "goals"].flatMap((feature) => ["--disable", feature]),
  "-c", "web_search=disabled",
];

export function codexArgs({ model, effort, workDir, schemaPath, outputPath, images }) {
  const args = [
    "exec",
    "--ephemeral",            // never persist a session for a screening
    "--skip-git-repo-check",
    "-s", "read-only",        // it has no business writing anything
    "-C", workDir,            // an empty scratch folder, not the gateway's checkout
    ...NO_TOOLS,
    "-m", model,
    "-c", `model_reasoning_effort=${effort}`,
    "--output-schema", schemaPath,
    "-o", outputPath,
    "--color", "never",
  ];
  for (const image of images) args.push("-i", image);
  args.push("-");            // prompt arrives on stdin
  return args;
}

// Light artwork on a transparent background can reach the model looking like
// an empty square, and a model that cannot see the art goes looking for it in
// the file. So the model is shown each transparent PNG flattened onto a grey
// backdrop that contrasts with what is drawn: darker behind light art, lighter
// behind dark art. These copies exist only for the screening; the upload always
// uses the original files. Anything that is not a PNG, has no transparency, or
// cannot be decoded is shown as it is.
export const BACKDROP = { behindLight: 80, behindDark: 176 };

export function backdropFor(image) {
  const luminance = visibleLuminance(image);
  const grey = luminance === null || luminance >= 128 ? BACKDROP.behindLight : BACKDROP.behindDark;
  return [grey, grey, grey];
}

export async function screeningCopies(images, workDir) {
  const shown = [];
  for (const [index, file] of images.entries()) {
    let copy = file;
    if (path.extname(file).toLowerCase() === ".png") {
      try {
        const image = decode(await fs.promises.readFile(file));
        if (hasTransparency(image)) {
          // Numbered like the prompt's list, and still carrying the art's name.
          copy = path.join(workDir, `${index + 1}-${imageLabel(file)}`);
          await fs.promises.writeFile(copy, encode(flatten(image, backdropFor(image)), { level: 1 }));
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

// One Codex call over one chunk of images.
async function runChunk(request, settings, model, images) {
  const prompt = buildPrompt(request, images);
  const resolved = resolveCommand(settings.command);
  if (!resolved) throw new Error(`Could not run '${settings.command}': not found on PATH.`);

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-gateway-review-"));
  const schemaPath = path.join(workDir, "schema.json");
  const outputPath = path.join(workDir, "verdict.json");
  let args;
  try {
    fs.writeFileSync(schemaPath, JSON.stringify(SCHEMA));
    const shown = await screeningCopies(images, workDir);
    args = codexArgs({ model, effort: settings.effort, workDir, schemaPath, outputPath, images: shown });
  } catch (error) {
    fs.rm(workDir, { recursive: true, force: true }, () => {});
    throw error;
  }

  return new Promise((resolve, reject) => {
    const started = Date.now();
    const spawnOptions = { stdio: ["pipe", "ignore", "pipe"], windowsHide: true, env: childEnv() };
    const child = resolved.viaShell
      ? spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", resolved.command, ...args], spawnOptions)
      : spawn(resolved.command, args, spawnOptions);

    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });

    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`Screening timed out after ${Math.round(settings.timeoutMs / 1000)}s.`));
    }, settings.timeoutMs);
    timer.unref?.();

    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new Error(`Could not run '${resolved.command}': ${error.message}`));
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      try {
        const verdict = JSON.parse(fs.readFileSync(outputPath, "utf8"));
        resolve({
          verdict: verdict.verdict,
          summary: verdict.summary,
          worstCase: verdict.worstCase || "",
          concerns: Array.isArray(verdict.concerns) ? verdict.concerns : [],
          images: Array.isArray(verdict.images) ? verdict.images : null,
          durationMs: Date.now() - started,
        });
      } catch {
        reject(new Error(`Screening produced no verdict (exit ${code}). ${stderr.trim().slice(-300)}`));
      } finally {
        fs.rm(workDir, { recursive: true, force: true }, () => {});
      }
    });

    child.stdin.end(prompt);
  });
}

const SEVERITY = { clear: 0, caution: 1, violation: 2 };
const worse = (a, b) => (SEVERITY[b] > SEVERITY[a] ? b : a);

// One chunk's per-image verdicts, in the chunk's order, or null when they
// cannot be trusted to say which image is which: an image missing, numbered
// twice or out of range, or a chunk verdict no single image accounts for.
// Null never loosens anything - the request is then judged as one batch.
export function chunkImageVerdicts(part, count) {
  if (!Array.isArray(part.images) || part.images.length !== count) return null;
  const byNumber = new Array(count).fill(null);
  for (const entry of part.images) {
    const number = Number(entry?.image);
    if (!Number.isInteger(number) || number < 1 || number > count || byNumber[number - 1]) return null;
    if (!(entry.verdict in SEVERITY)) return null;
    byNumber[number - 1] = { verdict: entry.verdict, reason: String(entry.reason || "").trim() };
  }
  const worst = byNumber.reduce((verdict, entry) => worse(verdict, entry.verdict), "clear");
  if (SEVERITY[worst] < SEVERITY[part.verdict]) return null;
  return byNumber;
}

// The images in chunks the model can take, then one merged verdict: the worst
// chunk or image decides, and every chunk's concerns survive with their image
// labels. Per-image verdicts are renumbered from the chunk's "Image 1" to the
// file's index in the request, so the server can act on single files.
export function mergeChunks(request, chunks, parts) {
  const files = request.files || [];
  let perImage = [];
  for (const [index, part] of parts.entries()) {
    const verdicts = chunkImageVerdicts(part, chunks[index].length);
    if (!verdicts) { perImage = null; break; }
    for (const [position, file] of chunks[index].entries()) {
      perImage.push({ index: files.indexOf(file), label: imageLabel(file), ...verdicts[position] });
    }
  }
  const verdict = [...parts.map((part) => part.verdict), ...(perImage || []).map((entry) => entry.verdict)].reduce(worse, "clear");
  const worstCases = parts.map((part) => part.worstCase).filter((text) => text && !/^\s*none found\.?\s*$/i.test(text));
  return {
    verdict,
    summary: parts.length === 1 ? parts[0].summary : parts.map((part, index) => `Images ${index * MAX_IMAGES + 1}-${index * MAX_IMAGES + chunks[index].length}: ${part.summary}`).join(" "),
    worstCase: worstCases.join(" ") || "none found",
    concerns: parts.flatMap((part) => part.concerns),
    images: perImage,
  };
}

// Which files the screening flagged on their own, and the verdict on the rest.
// Null unless the request was found in violation and the per-image verdicts
// pin that on particular images; what to do with the split is the server's call.
export function screeningSplit(review) {
  if (review?.state !== "done" || review.verdict !== "violation" || !Array.isArray(review.images)) return null;
  const flagged = review.images.filter((entry) => entry.verdict === "violation");
  if (!flagged.length) return null;
  const rest = review.images.filter((entry) => entry.verdict !== "violation");
  return {
    flagged: flagged.map(({ index, label, reason }) => ({ index, label, reason: reason || "flagged as a violation of the Community Standards" })),
    restVerdict: rest.reduce((verdict, entry) => worse(verdict, entry.verdict), "clear"),
  };
}

async function runAll(request, settings, model) {
  const images = viewableImages(request);
  const chunks = [];
  for (let index = 0; index < images.length; index += MAX_IMAGES) chunks.push(images.slice(index, index + MAX_IMAGES));
  if (!chunks.length) chunks.push([]);

  const started = Date.now();
  const parts = [];
  for (const chunk of chunks) parts.push(await runChunk(request, settings, model, chunk));

  return {
    ...mergeChunks(request, chunks, parts),
    model,
    effort: settings.effort,
    sawImages: images.length,
    calls: parts.length,
    mediaComplete: canReviewAllMedia(request, images),
    durationMs: Date.now() - started,
    checkedAt: new Date().toISOString(),
  };
}

// Try the preferred model; if it cannot answer because its usage is gone, ask
// the reserve one instead. The result always records which model actually
// judged the artwork, so the card never credits a model that never saw it.
export async function runReview(request, options = {}) {
  const settings = { ...DEFAULT_REVIEW, ...options };
  const fallback = settings.fallbackModel;

  try {
    return await runAll(request, settings, settings.model);
  } catch (error) {
    if (!fallback || fallback === settings.model || !shouldFallBack(error.message)) throw error;
    try {
      const result = await runAll(request, settings, fallback);
      return { ...result, fellBackFrom: settings.model, fallbackReason: error.message };
    } catch (second) {
      throw new Error(`${settings.model} could not run (${error.message}) and ${fallback} could not either: ${second.message}`);
    }
  }
}
