import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { decode, encode, flatten, hasTransparency } from "../lib/assets/png.js";
import { BACKDROP, DEFAULT_REVIEW, LOOK_ONLY, MAX_IMAGES, NO_TOOLS, PromptError, backdropFor, buildPrompt, canReviewAllMedia, chunkImageVerdicts, codexArgs, communityStandards, hasCompleteCoverage, mergeChunks, promptTemplate, resolveCommand, runReview, screeningCopies, screeningSplit, shouldFallBack, viewableImages, worthScreening } from "../lib/assets/review.js";

const request = {
  type: "Images",
  title: "Upload 2 images",
  fields: [
    { label: "Images", value: "2" },
    { label: "Place", value: "Example Place (1000)" },
    { label: "Universe", value: "3000000003" },
    { label: "Creator", value: "Example Studio (group 2000000002) · from the place" },
    { label: "Description", value: "Dig twice as fast, forever." },
  ],
  files: ["C:/snap/0-Rusty Shovel.png", "C:/snap/1-stone_shovel.png"],
};

test("the reviewer gets the artwork and nothing else: no title, no description", () => {
  const prompt = buildPrompt(request, request.files);
  const block = prompt.slice(prompt.indexOf("--- THE ARTWORK UNDER REVIEW ---"), prompt.indexOf("--- END OF ARTWORK ---"));
  assert.match(block, /Kind:\s+Images/);
  assert.match(block, /2 image\(s\), attached/);
  assert.match(block, /Image 1: Rusty Shovel\.png/);
  assert.match(block, /Image 2: stone_shovel\.png/);
  assert.doesNotMatch(prompt, /Title:/);
  assert.doesNotMatch(prompt, /Description:/);
  // The description the agent wrote, and everything else on the card, stays out.
  for (const leak of ["Dig twice as fast", "Example Studio", "3000000003", "Example Place", "2000000002"]) {
    assert.equal(prompt.includes(leak), false, `the prompt leaked "${leak}"`);
  }
});

test("the prompt demands a worst-case reading of the images and refuses to be talked down", () => {
  const prompt = buildPrompt(request, request.files);
  assert.match(prompt, /worst reasonable reading/);
  assert.match(prompt, /Unsure is not clear/);
  assert.match(prompt, /DECODE ANY TEXT INSIDE THE ARTWORK/);
  assert.match(prompt, /child sexual abuse material/);
  assert.match(prompt, /PICTURE IT IN THE GAME/);
  assert.match(prompt, /STAY ON CONTENT/);
  assert.match(prompt, /every concern must point at something specific in a specific image/);
});

test("the real Community Standards are handed over, not recalled from memory", () => {
  const standards = communityStandards();
  assert.ok(standards.length > 10000, `expected the saved standards, got ${standards.length} chars`);
  for (const heading of ["Child Exploitation", "Terrorism and Violent Extremism", "Romantic and Sexual Content", "Intellectual Property Violations"]) {
    assert.ok(standards.includes(heading), `standards missing "${heading}"`);
  }
  assert.ok(buildPrompt(request, request.files).includes(standards), "the prompt must carry them verbatim");
});

test("every image is handed over; a big batch just takes several calls", () => {
  const names = [...Array.from({ length: MAX_IMAGES + 2 }, (_, index) => `${index}-img${index}.png`), "c.tga", "d.wav"];
  const files = names.map((name) => path.join(os.tmpdir(), name));
  const images = viewableImages({ files });
  assert.equal(images.length, MAX_IMAGES + 2, "nothing is dropped from the screening");
  assert.ok(images.every((file) => /\.(png|jpe?g)$/.test(file)));
});

test("automatic approval requires every file to be a screened image", () => {
  const reviewed = (type, files, sawImages, mediaComplete = true) => ({ type, files, review: { state: "done", verdict: "clear", mediaComplete, sawImages } });
  assert.equal(hasCompleteCoverage(reviewed("Images", ["a.png", "b.jpg"], 2)), true);
  // The icons on passes, products and badges are images by construction, so a
  // verdict that saw every one of them covers the request.
  for (const type of ["Gamepasses", "Products", "Badges"]) {
    assert.equal(hasCompleteCoverage(reviewed(type, ["icon.png"], 1)), true, type);
    assert.equal(hasCompleteCoverage(reviewed(type, ["icon.png", "other.tga"], 1)), false, `${type}: an unseen icon is not covered`);
  }
  for (const type of ["Audios", "Videos", "Models", "Badge edits", "Unknown"]) {
    assert.equal(hasCompleteCoverage(reviewed(type, ["a.png"], 1)), false, type);
  }
  // No files at all means nothing was looked at, so nothing is covered.
  assert.equal(hasCompleteCoverage(reviewed("Gamepasses", [], 0)), false);
  assert.equal(hasCompleteCoverage(reviewed("Images", ["a.bmp"], 0)), false, "a .bmp cannot be shown to the model");
  assert.equal(hasCompleteCoverage(reviewed("Badges", ["a.tga"], 0)), false, "a .tga icon cannot be shown to the model");
  assert.equal(hasCompleteCoverage(reviewed("Images", ["a.png"], 1, false)), false);
  assert.equal(hasCompleteCoverage(reviewed("Images", ["a.png"], 0)), false);
  const big = Array.from({ length: MAX_IMAGES * 3 + 1 }, (_, index) => `${index}.png`);
  assert.equal(canReviewAllMedia({ type: "Images", files: big }), true, "a large batch is fully covered across calls");
});

test("anything carrying an image is screened - uploads and icons alike; the rest has nothing to screen", () => {
  assert.equal(worthScreening({ type: "Images", files: ["art.png"] }), true);
  assert.equal(worthScreening({ type: "Images", files: [] }), false);
  assert.equal(worthScreening({ type: "Gamepasses", files: ["icon.jpg"] }), true);
  assert.equal(worthScreening({ type: "Products", files: ["icon.png"] }), true);
  assert.equal(worthScreening({ type: "Badges", files: ["badge.png"] }), true);
  assert.equal(worthScreening({ type: "Badges", files: ["badge.tga"] }), false, "a format the model cannot be shown");
  assert.equal(worthScreening({ type: "Audios", files: ["tone.wav"] }), false);
  assert.equal(worthScreening({ type: "Videos", files: ["clip.mp4"] }), false);
  assert.equal(worthScreening({ type: "Models", files: ["prop.rbxmx"] }), false);
  assert.equal(worthScreening({ type: "Gamepasses", files: [] }), false);
  assert.equal(worthScreening({ type: "Badge edits" }), false);
});

test("a missing reviewer fails loudly but only to its caller", async () => {
  await assert.rejects(
    () => runReview(request, { ...DEFAULT_REVIEW, command: "definitely-not-a-real-binary-xyz", timeoutMs: 8000 }),
    (error) => /not found on PATH/.test(error.message) && !/gpt-reserve/.test(error.message),
  );
});

test("screening defaults to the max-reasoning reviewer with a distinct reserve", () => {
  assert.equal(DEFAULT_REVIEW.model, "gpt-5.6-luna");
  assert.equal(DEFAULT_REVIEW.effort, "max");
  assert.equal(DEFAULT_REVIEW.timeoutMs, 600000);
  assert.equal(DEFAULT_REVIEW.enabled, true);
  assert.equal(DEFAULT_REVIEW.fallbackModel, "gpt-reserve");
  assert.notEqual(DEFAULT_REVIEW.fallbackModel, DEFAULT_REVIEW.model);
});

test("command resolution never substitutes another binary", () => {
  const codex = resolveCommand("codex");
  if (codex) {
    assert.equal(codex.viaShell, /\.(cmd|bat)$/i.test(codex.command));
    assert.ok(fs.existsSync(codex.command));
  }
  assert.equal(resolveCommand("definitely-not-real-xyz"), null);
});

test("the instructions come from screening-prompt.md and every placeholder is filled", () => {
  const template = promptTemplate();
  assert.ok(template, "screening-prompt.md should be readable");
  const placeholders = [...template.matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1]);
  assert.deepEqual([...new Set(placeholders)].sort(), ["KIND", "MEDIA", "STANDARDS"]);
  assert.equal(/\{\{\w+\}\}/.test(buildPrompt(request, request.files)), false);
});

test("an edit to the prompt file takes effect without a restart, and a missing one refuses to screen", () => {
  const file = new URL("../reference/screening-prompt.md", import.meta.url);
  const original = fs.readFileSync(file, "utf8");
  try {
    fs.writeFileSync(file, `${original}\n\nA MARKER ADDED BY THE TEST.\n`);
    assert.match(buildPrompt(request, request.files), /A MARKER ADDED BY THE TEST/);
    fs.writeFileSync(file, "   \n");
    assert.throws(() => buildPrompt(request, request.files), PromptError);
  } finally {
    fs.writeFileSync(file, original);
  }
  assert.doesNotMatch(buildPrompt(request, request.files), /A MARKER ADDED BY THE TEST/);
  assert.doesNotMatch(buildPrompt(request, request.files), /Placeholders, all substituted verbatim/);
});

test("the screening model gets no shell, no other tool that starts a process, and none of the user's own config", () => {
  const args = codexArgs({ model: "gpt-5.6-luna", effort: "max", workDir: "C:/tmp/review-x", schemaPath: "C:/tmp/review-x/schema.json", outputPath: "C:/tmp/review-x/verdict.json", images: ["C:/tmp/review-x/1-a.png", "C:/snap/1-b.jpg"] });
  const disabled = args.flatMap((arg, index) => (arg === "--disable" ? [args[index + 1]] : []));
  for (const feature of ["shell_tool", "unified_exec", "shell_snapshot", "code_mode_host", "hooks", "multi_agent", "plugins", "apps", "browser_use", "computer_use"]) {
    assert.ok(disabled.includes(feature), `${feature} must be disabled`);
  }
  assert.ok(args.includes("--ignore-user-config"), "the user's MCP servers, plugins and hooks stay out");
  assert.ok(args.includes("--ignore-rules"));
  assert.ok(args.includes("web_search=disabled"));
  assert.equal(args[0], "exec");
  assert.equal(args[args.indexOf("-s") + 1], "read-only");
  assert.equal(args[args.indexOf("-C") + 1], "C:/tmp/review-x", "it runs in its scratch folder, not the gateway's checkout");
  assert.equal(args[args.indexOf("-m") + 1], "gpt-5.6-luna");
  assert.ok(args.includes("model_reasoning_effort=max"));
  assert.deepEqual(args.flatMap((arg, index) => (arg === "-i" ? [args[index + 1]] : [])), ["C:/tmp/review-x/1-a.png", "C:/snap/1-b.jpg"]);
  assert.equal(args.at(-1), "-", "the prompt arrives on stdin");
  assert.equal(args.includes("--dangerously-bypass-approvals-and-sandbox"), false);
  // Every value is a plain token, so nothing changes if the line passes through cmd.exe.
  assert.ok(NO_TOOLS.every((arg) => /^[\w.=-]+$/.test(arg)), NO_TOOLS.join(" "));
});

test("the prompt tells the model to look, not to run anything, and no prompt edit can drop that", () => {
  const prompt = buildPrompt(request, request.files);
  assert.ok(prompt.endsWith(LOOK_ONLY));
  assert.match(LOOK_ONLY, /do not run commands, open or read files, or try to decode an image yourself/);
  assert.match(LOOK_ONLY, /grey backdrop/);
});

// A white glyph on a transparent square, the kind that came back as a blank to the model.
function whiteGlyph(file) {
  const size = 8;
  const data = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const at = (y * size + x) * 4;
      data.fill(255, at, at + 3);
      data[at + 3] = x >= 2 && x < 6 && y >= 2 && y < 6 ? 255 : 0;
    }
  }
  fs.writeFileSync(file, encode({ width: size, height: size, data }));
  return fs.readFileSync(file);
}

test("transparent PNGs are shown to the model over a contrasting grey; the originals are untouched", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "review-copies-"));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "review-work-"));
  try {
    const glyph = path.join(dir, "0-star.png");
    const glyphBytes = whiteGlyph(glyph);

    const darkGlyph = path.join(dir, "1-dark.png");
    const dark = decode(glyphBytes);
    for (let index = 0; index < dark.data.length; index += 4) dark.data.fill(0, index, index + 3);
    fs.writeFileSync(darkGlyph, encode(dark));

    const opaque = path.join(dir, "2-opaque.png");
    fs.writeFileSync(opaque, encode(flatten(decode(glyphBytes), [0, 0, 0])));
    const jpeg = path.join(dir, "3-photo.jpg");
    fs.writeFileSync(jpeg, "not decoded");
    const broken = path.join(dir, "4-broken.png");
    fs.writeFileSync(broken, "not a png");

    const shown = await screeningCopies([glyph, darkGlyph, opaque, jpeg, broken], work);

    assert.equal(path.dirname(shown[0]), work, "the copy lives in the screening's scratch folder");
    assert.equal(path.basename(shown[0]), "1-star.png", "numbered like the prompt's list, with the art's own name");
    const copy = decode(fs.readFileSync(shown[0]));
    assert.equal(hasTransparency(copy), false);
    const pixel = (image, x, y) => [...image.data.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 4)];
    const behindLight = BACKDROP.behindLight;
    assert.deepEqual(pixel(copy, 0, 0), [behindLight, behindLight, behindLight, 255], "white art gets the darker backdrop");
    assert.deepEqual(pixel(copy, 3, 3), [255, 255, 255, 255], "the art itself is unchanged");
    assert.deepEqual(backdropFor(dark), [BACKDROP.behindDark, BACKDROP.behindDark, BACKDROP.behindDark], "dark art gets the lighter one");
    assert.deepEqual(pixel(decode(fs.readFileSync(shown[1])), 0, 0), [BACKDROP.behindDark, BACKDROP.behindDark, BACKDROP.behindDark, 255]);

    assert.equal(shown[2], opaque, "an image with nothing transparent is shown as it is");
    assert.equal(shown[3], jpeg, "only PNGs are flattened");
    assert.equal(shown[4], broken, "an image that will not decode is still shown, as it is");
    assert.ok(fs.readFileSync(glyph).equals(glyphBytes), "the upload's file is never touched");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(work, { recursive: true, force: true });
  }
});

test("a spent model is a reason to ask another one; a broken request is not", () => {
  for (const message of ["You've hit your usage limit.", "429 Too Many Requests", "model not found", "something nobody predicted went wrong upstream"]) {
    assert.equal(shouldFallBack(message), true, message);
  }
  for (const message of ["Could not run 'codex': not found on PATH.", "Screening timed out after 240s.", "No screening instructions at prompt.md.", ""]) {
    assert.equal(shouldFallBack(message), false, message);
  }
});

// One chunk's answer, as the model gives it: images numbered from 1 per call.
const part = (verdict, images) => ({ verdict, summary: `${verdict}.`, worstCase: "none found", concerns: [], images });
const verdicts = (...list) => list.map(([verdict, reason = ""], index) => ({ image: index + 1, verdict, reason }));

test("per-image verdicts are carried from each call's numbering to the file's place in the request", () => {
  const files = Array.from({ length: MAX_IMAGES + 3 }, (_, index) => `C:/snap/${index}-icon${index}.png`);
  const chunks = [files.slice(0, MAX_IMAGES), files.slice(MAX_IMAGES)];
  const first = verdicts(...files.slice(0, MAX_IMAGES).map((_, index) => (index === 4 ? ["violation", "depicts a landmine"] : ["clear"])));
  const second = verdicts(["violation", "depicts a Molotov cocktail"], ["caution", "could read as a cigar"], ["clear"]);
  const merged = mergeChunks({ type: "Images", files }, chunks, [part("violation", first), part("violation", second)]);
  assert.equal(merged.verdict, "violation");
  assert.equal(merged.images.length, files.length);
  assert.deepEqual(merged.images[4], { index: 4, label: "icon4.png", verdict: "violation", reason: "depicts a landmine" });
  // "Image 1" of the second call is the thirteenth file.
  assert.deepEqual(merged.images[MAX_IMAGES], { index: MAX_IMAGES, label: `icon${MAX_IMAGES}.png`, verdict: "violation", reason: "depicts a Molotov cocktail" });

  const split = screeningSplit({ state: "done", ...merged });
  assert.deepEqual(split.flagged.map((entry) => entry.index), [4, MAX_IMAGES]);
  assert.equal(split.flagged[1].reason, "depicts a Molotov cocktail");
  assert.equal(split.restVerdict, "caution", "the rest keep their own worst verdict");
});

test("per-image verdicts that cannot say which image is which are thrown away, never guessed at", () => {
  assert.equal(chunkImageVerdicts(part("clear", null), 2), null, "no list");
  assert.equal(chunkImageVerdicts(part("clear", verdicts(["clear"])), 2), null, "an image missing");
  assert.equal(chunkImageVerdicts(part("clear", [{ image: 1, verdict: "clear", reason: "" }, { image: 1, verdict: "clear", reason: "" }]), 2), null, "numbered twice");
  assert.equal(chunkImageVerdicts(part("clear", [{ image: 1, verdict: "clear", reason: "" }, { image: 3, verdict: "clear", reason: "" }]), 2), null, "out of range");
  assert.equal(chunkImageVerdicts(part("clear", [{ image: 1, verdict: "clear", reason: "" }, { image: 2, verdict: "awful", reason: "" }]), 2), null, "not a verdict");
  assert.equal(chunkImageVerdicts(part("violation", verdicts(["clear"], ["caution", "hmm"])), 2), null, "a violation no image accounts for");
  // Listed out of order is fine: the number decides.
  assert.deepEqual(chunkImageVerdicts(part("violation", [{ image: 2, verdict: "violation", reason: "x" }, { image: 1, verdict: "clear", reason: "" }]), 2).map((entry) => entry.verdict), ["clear", "violation"]);

  // One bad chunk takes the per-image verdicts away from the whole request,
  // and the request is then only ever judged as one batch.
  const files = ["a.png", "b.png", "c.png"];
  const merged = mergeChunks({ type: "Images", files }, [files.slice(0, 2), files.slice(2)], [part("clear", verdicts(["clear"], ["clear"])), part("violation", null)]);
  assert.equal(merged.verdict, "violation");
  assert.equal(merged.images, null);
  assert.equal(screeningSplit({ state: "done", ...merged }), null);
});

test("an image flagged on its own makes the request a violation, whatever the call's verdict said", () => {
  const files = ["a.png", "b.png"];
  const merged = mergeChunks({ type: "Images", files }, [files], [part("caution", verdicts(["clear"], ["violation", "depicts a landmine"]))]);
  assert.equal(merged.verdict, "violation");
  assert.deepEqual(screeningSplit({ state: "done", ...merged }).flagged, [{ index: 1, label: "b.png", reason: "depicts a landmine" }]);
});

test("only a finished violation with flagged images splits", () => {
  const images = [{ index: 0, label: "a.png", verdict: "violation", reason: "" }, { index: 1, label: "b.png", verdict: "clear", reason: "" }];
  assert.equal(screeningSplit({ state: "done", verdict: "caution", images }), null);
  assert.equal(screeningSplit({ state: "running", verdict: "violation", images }), null);
  assert.equal(screeningSplit({ state: "done", verdict: "violation", images: images.map((entry) => ({ ...entry, verdict: "clear" })) }), null);
  const split = screeningSplit({ state: "done", verdict: "violation", images });
  assert.match(split.flagged[0].reason, /violation/, "an empty reason still says something");
  assert.equal(split.restVerdict, "clear");
});
