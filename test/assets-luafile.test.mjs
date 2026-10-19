import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { DefinitionError, applyId, readDefinition, rewritePreview, uploadName } from "../lib/assets/luafile.js";

const scratch = (name, content) => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "rbx-def-")), name);
  fs.writeFileSync(file, content);
  return file;
};

const GAMEPASS = `return {
\tName = "Lucky Shovel",
\tDescription = "Dig faster forever.",
\tPrice = 199,
\tIds = {
\t\tDefault = 0,
\t\tDiscount = 0,
\t},
}
`;

test("reads the repository Ids shape and targets the chosen option", () => {
  const file = scratch("Gamepass.lua", GAMEPASS);
  const definition = readDefinition(file, { kind: "gamepass", option: "Default" });

  assert.equal(definition.name, "Lucky Shovel");
  assert.equal(definition.description, "Dig faster forever.");
  assert.equal(definition.price, 199);
  assert.equal(definition.shape, "Default = 0");
  assert.equal(definition.line, 6);
  assert.equal(definition.lineText, "Default = 0,");
});

test("a variant option targets its own key and gets a suffixed Roblox name", () => {
  const file = scratch("Gamepass.lua", GAMEPASS);
  const definition = readDefinition(file, { kind: "gamepass", option: "Discount" });

  assert.equal(definition.lineText, "Discount = 0,");
  assert.equal(uploadName(definition.name, "Discount"), "Lucky Shovel (50% Off)");
  assert.equal(uploadName(definition.name, "Plus"), "Lucky Shovel (R)");
  assert.equal(uploadName(definition.name, "Default"), "Lucky Shovel");
});

test("legacy bare Id = 0 gamepass files still resolve for Default", () => {
  const file = scratch("Legacy.lua", 'return {\n\tName = "Old Pass",\n\tId = 0,\n}\n');
  const definition = readDefinition(file, { kind: "gamepass", option: "Default" });
  assert.equal(definition.shape, "Id = 0");
  assert.equal(applyId(definition, "8675309").after, "Id = 8675309,");
});

test("badges always use the bare Id shape", () => {
  const file = scratch("Badge.lua", 'return {\n\tName = "First Dig",\n\tDescription = "Dig once.",\n\tId = 0,\n}\n');
  const definition = readDefinition(file, { kind: "badge" });
  assert.equal(definition.shape, "Id = 0");
  assert.deepEqual(rewritePreview(definition, "42"), {
    file: definition.path,
    line: 4,
    before: "Id = 0,",
    after: "Id = 42,",
  });
});

test("rewritePreview never touches disk; applyId does", () => {
  const file = scratch("Gamepass.lua", GAMEPASS);
  const definition = readDefinition(file, { kind: "gamepass", option: "Default" });

  rewritePreview(definition, "123");
  assert.equal(fs.readFileSync(file, "utf8"), GAMEPASS, "preview must leave the file untouched");

  applyId(definition, "123");
  const after = fs.readFileSync(file, "utf8");
  assert.match(after, /Default = 123,/);
  assert.match(after, /Discount = 0,/, "only the selected option is filled in");
});

test("an already-created definition is refused rather than silently reused", () => {
  const file = scratch("Done.lua", 'return {\n\tName = "Taken",\n\tIds = { Default = 55512 },\n}\n');
  assert.throws(() => readDefinition(file, { kind: "gamepass", option: "Default" }), DefinitionError);
});

test("a missing Name is refused", () => {
  const file = scratch("NoName.lua", "return {\n\tIds = { Default = 0 },\n}\n");
  assert.throws(() => readDefinition(file, { kind: "gamepass", option: "Default" }), /Could not find Name/);
});
