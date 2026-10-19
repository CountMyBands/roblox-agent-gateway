import assert from "node:assert/strict";
import test from "node:test";
import { createAsset, createGamePass, createDeveloperProduct, setBadgeIcon } from "../lib/assets/roblox.js";

test("all media upload paths send verified bytes without reopening the source", async (t) => {
  const content = Buffer.from("verified snapshot bytes");
  const bodies = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (options.body) bodies.push(options.body);
    if (url.endsWith("/assets/v1/assets")) return Response.json({ path: "operations/test" });
    if (url.endsWith("/operations/test")) return Response.json({ done: true, response: { assetId: "1" } });
    if (url.endsWith("/game-passes")) return Response.json({ gamePassId: "2" });
    if (url.endsWith("/developer-products")) return Response.json({ productId: "3" });
    return Response.json({ targetId: "4" });
  });
  const filePath = "nonexistent-review-source.png";
  await createAsset({ apiKey: "fake", creator: { type: "user", id: "1" }, assetType: "Image", filePath, fileContent: content });
  await createGamePass({ apiKey: "fake", universeId: "1", iconPath: filePath, iconContent: content });
  await createDeveloperProduct({ apiKey: "fake", universeId: "1", iconPath: filePath, iconContent: content });
  await setBadgeIcon({ cookie: "fake", badgeId: "1", token: "fake", filePath, fileContent: content });
  assert.equal(bodies.length, 4);
  for (const body of bodies) assert.ok(body.includes(content));
});
