import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { DEFAULT_REVIEW, MAX_IMAGES, PromptError, buildPrompt, canReviewAllMedia, communityStandards, hasCompleteCoverage, promptTemplate, resolveCommand, runReview, shouldFallBack, viewableImages, worthScreening } from "../lib/assets/review.js";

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

test("a spent model is a reason to ask another one; a broken request is not", () => {
  for (const message of ["You've hit your usage limit.", "429 Too Many Requests", "model not found", "something nobody predicted went wrong upstream"]) {
    assert.equal(shouldFallBack(message), true, message);
  }
  for (const message of ["Could not run 'codex': not found on PATH.", "Screening timed out after 240s.", "No screening instructions at prompt.md.", ""]) {
    assert.equal(shouldFallBack(message), false, message);
  }
});
