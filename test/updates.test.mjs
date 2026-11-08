import assert from "node:assert/strict";
import crypto from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import express from "express";
import { assetFor, compareVersions, createUpdates } from "../lib/updates.js";

const require = createRequire(import.meta.url);
const updater = require("../electron/updater.cjs");
const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");

// A stand-in for GitHub: releases by tag, each a manifest and its files.
function fakeReleases(releases) {
  let current = null;
  return {
    publish(tag) { current = tag; },
    async latest() {
      if (!current) throw new Error("release not found");
      return { tag: current, manifest: releases[current].manifest };
    },
    async download(tag, name, dir) {
      await writeFile(path.join(dir, name), releases[tag].files[name]);
    },
  };
}
function release(version, files, { lie = false } = {}) {
  return {
    manifest: { version, commit: "abc", assets: Object.entries(files).map(([name, data]) => ({ platform: /darwin/.test(name) ? "darwin-arm64" : "win32-x64", name, size: data.length, sha256: lie ? sha256("other") : sha256(data) })) },
    files,
  };
}

test("versions compare numerically and assets are found by platform", () => {
  assert.equal(compareVersions("2.0.10", "2.0.9"), 1);
  assert.equal(compareVersions("v2.1.0", "2.0.99"), 1);
  assert.equal(compareVersions("2.0.1", "2.0.1"), 0);
  assert.equal(compareVersions("garbage", "0.0.1"), -1);
  assert.equal(updater.compareVersions("2.0.10", "2.0.9"), 1, "the app's copy agrees");
  const manifest = release("2.0.1", { "RAG-2.0.1-darwin-arm64.zip": "mac" }).manifest;
  assert.equal(assetFor(manifest, "darwin-arm64").name, "RAG-2.0.1-darwin-arm64.zip");
  assert.equal(assetFor(manifest, "win32-x64"), null);
});

test("the hub fetches a release, checks its hashes and serves it to devices", { timeout: 20_000 }, async () => {
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), "rag-updates-"));
  const releases = fakeReleases({
    v1: release("2.0.1", { "RAG-2.0.1-darwin-arm64.zip": "mac one", "RAG-2.0.1-win32-x64.zip": "win one" }),
    v2: release("2.0.2", { "RAG-2.0.2-darwin-arm64.zip": "mac two" }, { lie: true }),
    v3: release("2.0.3", { "RAG-2.0.3-darwin-arm64.zip": "mac three" }),
  });
  const updates = createUpdates({ dataRoot, releases });
  const app = express();
  app.use("/api/updates", updates.router);
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/updates`;
  try {
    // No release yet: nothing to offer, and the error is kept.
    let summary = await updates.check();
    assert.equal(summary.latest, null);
    assert.match(summary.lastError, /not found/);

    releases.publish("v1");
    summary = await updates.check();
    assert.equal(summary.lastError, null);
    assert.equal(summary.latest.version, "2.0.1");
    assert.deepEqual(summary.latest.assets.map((asset) => asset.platform).sort(), ["darwin-arm64", "win32-x64"]);
    const download = await fetch(`${base}/download/RAG-2.0.1-darwin-arm64.zip`);
    assert.equal(await download.text(), "mac one");
    assert.equal(download.headers.get("x-sha256"), sha256("mac one"));
    assert.equal((await fetch(`${base}/download/..%2Fdevices.json`)).status, 404);

    // A file that does not match latest.json is refused; devices keep 2.0.1.
    releases.publish("v2");
    summary = await updates.check();
    assert.match(summary.lastError, /does not match its SHA-256/);
    assert.equal(summary.latest.version, "2.0.1");

    releases.publish("v3");
    summary = await (await fetch(`${base}/check`, { method: "POST" })).json();
    assert.equal(summary.latest.version, "2.0.3", `the check said: ${summary.lastError}`);

    // A new hub process picks up what is already downloaded.
    const again = createUpdates({ dataRoot, releases: fakeReleases({}) });
    assert.equal(again.summary().latest.version, "2.0.3");
    assert.equal(await readFile(path.join(dataRoot, "updates", "2.0.3", "RAG-2.0.3-darwin-arm64.zip"), "utf8"), "mac three");
  } finally {
    server.close();
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test("the app knows what to replace and how", async () => {
  assert.equal(updater.installTarget("/Applications/Roblox Agent Gateway.app/Contents/MacOS/Roblox Agent Gateway", "darwin"), "/Applications/Roblox Agent Gateway.app");
  assert.equal(updater.installTarget("/usr/local/bin/electron", "darwin"), null);
  assert.equal(updater.installTarget("C:\\Apps\\RAG\\Roblox Agent Gateway.exe", "win32"), "C:\\Apps\\RAG");

  const staging = await mkdtemp(path.join(os.tmpdir(), "rag-staging-"));
  try {
    await mkdir(path.join(staging, "Roblox Agent Gateway.app"));
    assert.equal(updater.findUnpacked(staging, "Roblox Agent Gateway", "darwin"), path.join(staging, "Roblox Agent Gateway.app"));
    await writeFile(path.join(staging, "Roblox Agent Gateway.exe"), "");
    assert.equal(updater.findUnpacked(staging, "Roblox Agent Gateway.exe", "win32"), staging);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }

  const mac = updater.swapScript({ platform: "darwin", pid: 42, unpacked: "/tmp/new/Roblox Agent Gateway.app", target: "/Applications/Roblox Agent Gateway.app", exe: "x", log: "/tmp/u.log" });
  assert.match(mac, /kill -0 42/);
  assert.match(mac, /mv '\/Applications\/Roblox Agent Gateway\.app' "\$old"/);
  assert.match(mac, /open '\/Applications\/Roblox Agent Gateway\.app'/);
  assert.doesNotMatch(mac, /sign-app/, "nothing to sign with unless asked");
  const signed = updater.swapScript({ platform: "darwin", pid: 42, unpacked: "/tmp/new/Roblox Agent Gateway.app", target: "/Applications/Roblox Agent Gateway.app", exe: "x", log: "/tmp/u.log", sign: { script: "/d/signing/sign-app.sh", dir: "/d/signing" } });
  const signAt = signed.indexOf("sh '/d/signing/sign-app.sh' '/Applications/Roblox Agent Gateway.app' '/d/signing'");
  assert.ok(signAt > signed.indexOf("ditto") && signAt < signed.indexOf("open '"), "the new app is signed after the swap, before it opens");
  const win = updater.swapScript({ platform: "win32", pid: 7, unpacked: "C:\\u\\new", target: "C:\\Apps\\RAG", exe: "C:\\Apps\\RAG\\Roblox Agent Gateway.exe", log: "C:\\u\\u.log" });
  assert.match(win, /Get-Process -Id 7/);
  assert.match(win, /robocopy 'C:\\u\\new' 'C:\\Apps\\RAG' \/MIR/);
});

// A detached powershell.exe used to exit without running the script, so
// Windows devices quit for an update and never came back.
test("the swap script really runs", { timeout: 30_000 }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rag swap '"));
  try {
    const marker = path.join(dir, "ran.txt");
    const windows = process.platform === "win32";
    const script = path.join(dir, windows ? "swap.ps1" : "swap.sh");
    await writeFile(script, windows ? `Set-Content -LiteralPath '${marker.replace(/'/g, "''")}' -Value ran\r\n` : `echo ran > '${marker.replace(/'/g, `'\\''`)}'\n`, { mode: 0o755 });
    await updater.startSwap(script);
    for (let i = 0; i < 100 && !(await readFile(marker, "utf8").catch(() => "")).includes("ran"); i++) await new Promise((r) => setTimeout(r, 200));
    assert.match(await readFile(marker, "utf8"), /ran/);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});
