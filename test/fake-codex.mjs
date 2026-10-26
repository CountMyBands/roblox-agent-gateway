// A stand-in for `codex exec` in the screening tests: it takes the same
// arguments, reads the prompt from stdin, and writes a verdict to the -o file
// in the shape the --output-schema demands. Each image is judged by its file
// name, so a test decides exactly which images are flagged.
//
//   FAKE_CODEX_MODE=no-images   answer without the per-image list
//   FAKE_CODEX_LOG=<file>       append one line per call: the image count

import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const after = (flag) => args[args.indexOf(flag) + 1];
const images = args.flatMap((arg, index) => (arg === "-i" ? [args[index + 1]] : []));
const schema = JSON.parse(fs.readFileSync(after("--output-schema"), "utf8"));
if (!schema.required.includes("images")) {
  console.error("the schema does not ask for per-image verdicts");
  process.exit(1);
}

const RULES = [
  [/molotov/i, "violation", "depicts a Molotov cocktail"],
  [/landmine/i, "violation", "depicts a landmine"],
  [/iffy/i, "caution", "could read as a gambling chip"],
];
const judge = (file) => {
  const rule = RULES.find(([pattern]) => pattern.test(path.basename(file)));
  return rule ? { verdict: rule[1], reason: rule[2] } : { verdict: "clear", reason: "" };
};

let prompt = "";
process.stdin.on("data", (chunk) => { prompt += chunk; });
process.stdin.on("end", () => {
  const verdicts = images.map(judge);
  const rank = { clear: 0, caution: 1, violation: 2 };
  const worst = verdicts.reduce((verdict, entry) => (rank[entry.verdict] > rank[verdict] ? entry.verdict : verdict), "clear");
  const answer = {
    verdict: worst,
    summary: `${verdicts.filter((entry) => entry.verdict !== "clear").length} of ${images.length} flagged.`,
    worstCase: "none found",
    concerns: verdicts.flatMap((entry, index) => (entry.verdict === "clear" ? [] : [{ image: `Image ${index + 1}`, area: "Illegal and Regulated Goods and Activities", detail: entry.reason, severity: "high" }])),
    // Numbered within this call, as the prompt labels them.
    images: verdicts.map((entry, index) => ({ image: index + 1, ...entry })),
  };
  if (process.env.FAKE_CODEX_MODE === "no-images") delete answer.images;
  if (process.env.FAKE_CODEX_LOG) fs.appendFileSync(process.env.FAKE_CODEX_LOG, `${images.length}\n`);
  if (!prompt.includes("Image 1:")) process.exit(1);
  fs.writeFileSync(after("-o"), JSON.stringify(answer));
});
