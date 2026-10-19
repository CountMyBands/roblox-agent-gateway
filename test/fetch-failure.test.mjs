import assert from "node:assert/strict";
import net from "node:net";
import path from "node:path";
import test from "node:test";

import { fetchFailure, fetchWithCause } from "../lib/fetch-failure.js";
import * as roblox from "../lib/assets/roblox.js";

// What undici throws: a bare TypeError with the real reason on .cause.
const socketError = (code, message) => Object.assign(new Error(message), { code });
const bare = (cause, message = "fetch failed") => new TypeError(message, { cause });

test("the cause of a bare 'fetch failed' is folded into the message", () => {
  const error = fetchFailure(bare(socketError("ENOTFOUND", "getaddrinfo ENOTFOUND apis.roblox.com")), "https://apis.roblox.com/assets/v1/assets", "POST");
  assert.equal(error.message, "POST apis.roblox.com/assets/v1/assets failed: getaddrinfo ENOTFOUND apis.roblox.com");
  assert.equal(error.code, "ENOTFOUND");
  assert.equal(error.cause.code, "ENOTFOUND");
});

test("a connection the OS refused for this program names the firewall and the executable", () => {
  const error = fetchFailure(bare(socketError("EACCES", "connect EACCES 128.116.2.3:443")), "https://apis.roblox.com/assets/v1/operations/x");
  assert.match(error.message, /^GET apis\.roblox\.com\/assets\/v1\/operations\/x failed: connect EACCES 128\.116\.2\.3:443 - /);
  assert.match(error.message, /firewall/);
  assert.ok(error.message.includes(path.basename(process.execPath)));
});

test("every address of a happy-eyeballs AggregateError is reported once", () => {
  const cause = new AggregateError([
    socketError("ETIMEDOUT", "connect ETIMEDOUT 2600::1:443"),
    socketError("ETIMEDOUT", "connect ETIMEDOUT 128.116.2.3:443"),
    socketError("ETIMEDOUT", "connect ETIMEDOUT 128.116.2.3:443"),
  ]);
  const error = fetchFailure(bare(cause), "https://apis.roblox.com/");
  assert.equal(error.message, "GET apis.roblox.com/ failed: connect ETIMEDOUT 2600::1:443; connect ETIMEDOUT 128.116.2.3:443");
});

test("a socket dropped mid-body ('terminated') is unwrapped too, and other errors pass through untouched", () => {
  assert.match(fetchFailure(bare(socketError("UND_ERR_SOCKET", "other side closed"), "terminated"), "https://x.test/a").message, /failed: other side closed$/);
  const timeout = new DOMException("The operation was aborted due to timeout", "TimeoutError");
  assert.equal(fetchFailure(timeout, "https://x.test/a"), timeout);
  const other = new TypeError("Invalid URL");
  assert.equal(fetchFailure(other, "https://x.test/a"), other);
  assert.match(fetchFailure(bare(undefined), "https://x.test/a").message, /fetch failed \(no cause given\)$/);
});

test("a real refused connection carries its cause end to end", async () => {
  const port = await new Promise((resolve) => {
    const server = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
  await assert.rejects(fetchWithCause(`http://127.0.0.1:${port}/nothing`, { method: "POST" }), (error) => {
    assert.match(error.message, new RegExp(`^POST 127\\.0\\.0\\.1:${port}/nothing failed: .*ECONNREFUSED`));
    return true;
  });
});

test("Roblox calls report the cause instead of a bare 'fetch failed'", async (t) => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async () => { throw bare(socketError("EACCES", "connect EACCES 128.116.2.3:443")); };
  await assert.rejects(roblox.badgeQuota(1), /GET badges\.roblox\.com\/v1\/universes\/1\/free-badges-quota failed: connect EACCES/);
  await assert.rejects(
    roblox.createAsset({ apiKey: "k", assetType: "Image", displayName: "x", description: "", creator: { type: "group", id: 1 }, filePath: "x.png", fileContent: Buffer.from("png") }),
    /POST apis\.roblox\.com\/assets\/v1\/assets failed: connect EACCES/,
  );
});
