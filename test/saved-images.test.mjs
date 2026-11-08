import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createSavedImages } from "../lib/saved-images.js";

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");

test("images a tool returns are saved and their path added", () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rag-images-"));
  const images = createSavedImages({ dataRoot });

  const result = images.save("screen_capture", { content: [{ type: "image", data: PNG.toString("base64"), mimeType: "image/png" }] });
  const note = result.content.at(-1);
  assert.equal(note.type, "text");
  const file = note.text.match(/saved at (.+?\.png)/)[1];
  assert.ok(file.startsWith(path.join(dataRoot, "screenshots")));
  assert.deepEqual(fs.readFileSync(file), PNG);
  assert.match(note.text, /never decode/);

  // Two images get two files.
  const two = images.save("capture_plugin_gui", { content: [
    { type: "image", data: PNG.toString("base64"), mimeType: "image/png" },
    { type: "image", data: PNG.toString("base64"), mimeType: "image/jpeg" },
  ] });
  assert.match(two.content.at(-1).text, /-1\.png, .+-2\.jpg/);

  fs.rmSync(dataRoot, { recursive: true, force: true });
});

test("results without images, or already saved, are left alone", () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rag-images-"));
  const images = createSavedImages({ dataRoot });

  const text = { content: [{ type: "text", text: "ok" }] };
  assert.equal(images.save("script_read", text), text);

  const shot = { content: [{ type: "image", data: PNG.toString("base64") }], structuredContent: { path: "C:/x.png" } };
  assert.equal(images.save("machine_screenshot", shot), shot);

  assert.equal(images.save("anything", undefined), undefined);
  assert.equal(fs.existsSync(path.join(dataRoot, "screenshots")), false);

  fs.rmSync(dataRoot, { recursive: true, force: true });
});

test("save_image copies a saved image to the file an agent names", async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rag-images-"));
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "rag-images-out-"));
  const images = createSavedImages({ dataRoot });
  assert.ok(images.toolNames.has("save_image"));
  const call = (args) => images.handleTool("save_image", args);

  const shot = images.save("screen_capture", { content: [{ type: "image", data: PNG.toString("base64"), mimeType: "image/png" }] }, { target_studio_id: "agent:abc" });
  const saved = shot.content.at(-1).text.match(/saved at (.+?\.png)/)[1];
  assert.match(shot.content.at(-1).text, /save_image/);

  // By the path the result gave; folders are made.
  const dest = path.join(out, "nested", "shot.png");
  const copied = await call({ source: saved, destination: dest });
  assert.equal(copied.isError, false);
  assert.equal(copied.structuredContent.path, dest);
  assert.deepEqual(fs.readFileSync(dest), PNG);

  // No overwrite unless asked.
  assert.equal((await call({ source: saved, destination: dest })).isError, true);
  assert.equal((await call({ source: saved, destination: dest, overwrite: true })).isError, false);

  // By tool, narrowed to the agent's own Studio.
  const byTool = await call({ from_tool: "screen_capture", target_studio_id: "agent:abc", destination: path.join(out, "b.png") });
  assert.equal(byTool.structuredContent.source, saved);
  assert.equal((await call({ from_tool: "screen_capture", target_studio_id: "agent:other", destination: path.join(out, "c.png") })).isError, true);

  // machine_screenshot saves its own file; save_image still finds it by tool.
  const own = path.join(images.dir, "agent-own.png");
  fs.writeFileSync(own, PNG);
  images.save("machine_screenshot", { content: [{ type: "image", data: "x" }], structuredContent: { path: own } }, { machine: "agent" });
  assert.equal((await call({ from_tool: "machine_screenshot", destination: path.join(out, "d.png") })).structuredContent.source, own);

  // Refusals: files the gateway did not save, relative or wrong-type destinations, both or neither source.
  const outside = path.join(out, "secret.png");
  fs.writeFileSync(outside, PNG);
  assert.match((await call({ source: outside, destination: path.join(out, "e.png") })).structuredContent.error, /gateway saved/);
  assert.match((await call({ source: path.join(images.dir, "..", "config.json"), destination: path.join(out, "f.png") })).structuredContent.error, /gateway saved/);
  assert.equal((await call({ source: saved, destination: "relative.png" })).isError, true);
  assert.match((await call({ source: saved, destination: path.join(out, "g.jpg") })).structuredContent.error, /PNG/);
  assert.equal((await call({ source: saved, destination: path.join(out, "h.txt") })).isError, true);
  assert.equal((await call({ destination: path.join(out, "i.png") })).isError, true);
  assert.equal((await call({ source: saved, from_tool: "screen_capture", destination: path.join(out, "j.png") })).isError, true);

  fs.rmSync(dataRoot, { recursive: true, force: true });
  fs.rmSync(out, { recursive: true, force: true });
});
