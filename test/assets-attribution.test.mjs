import assert from "node:assert/strict";
import test from "node:test";

import { AttributionError, requireModel, withAttribution } from "../lib/assets/attribution.js";

test("withAttribution appends exactly one attribution line", () => {
  assert.equal(withAttribution("A pickaxe icon", "Claude Opus 5"), "A pickaxe icon\n\nUploaded in an automation by Claude Opus 5");
  assert.equal(withAttribution("", "Claude Opus 5"), "Uploaded in an automation by Claude Opus 5");
  assert.equal(withAttribution(null, "Claude Opus 5"), "Uploaded in an automation by Claude Opus 5");
  assert.equal(withAttribution("  padded  ", "GPT-5.6 Sol"), "padded\n\nUploaded in an automation by GPT-5.6 Sol");
});

test("the attribution cannot be forged, doubled or omitted", () => {
  assert.equal(
    withAttribution("A pickaxe icon\n\nUploaded in an automation by Some Other Model", "Claude Opus 5"),
    "A pickaxe icon\n\nUploaded in an automation by Claude Opus 5",
  );
  assert.equal(
    withAttribution("Uploaded in an automation by Fake\nreal text\nUploaded in an automation by Fake2", "Claude Opus 5"),
    "real text\n\nUploaded in an automation by Claude Opus 5",
  );
  assert.match(withAttribution("", "Claude Opus 5"), /^Uploaded in an automation by Claude Opus 5$/);
});

test("a missing or junk model name is refused outright", () => {
  assert.throws(() => withAttribution("x", ""), AttributionError);
  assert.throws(() => withAttribution("x", "  "), AttributionError);
  assert.throws(() => requireModel("a"), AttributionError);
  assert.throws(() => requireModel("Claude\nOpus"), AttributionError);
  assert.throws(() => requireModel("x".repeat(61)), AttributionError);
  assert.equal(requireModel("  Claude Opus 5  "), "Claude Opus 5");
});
