// Feeding bytes to a remote machine over ssh's stdin (test copies, long
// PowerShell scripts) and keeping the Mac's window recorders from piling up.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { base64Lines, execWithInput, psPlaceWrite } from "../lib/place-hosts.js";

const require = createRequire(import.meta.url);
const { etimeSeconds, staleRecorders } = require("../electron/mac-access.cjs");

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const node = process.execPath;

test("bytes for Windows travel as base64 lines that each decode on their own", () => {
  for (const size of [0, 1, 3, 48 * 1024 - 1, 48 * 1024, 48 * 1024 + 1, 1_000_003]) {
    const bytes = crypto.randomBytes(size);
    const lines = base64Lines(bytes).toString("ascii").split("\n").filter(Boolean);
    const back = Buffer.concat(lines.map((line) => Buffer.from(line, "base64")));
    assert.equal(back.length, size);
    assert.ok(back.equals(bytes), `round trip of ${size} bytes`);
    for (const line of lines.slice(0, -1)) assert.ok(!line.includes("="), "no padding before the last line");
  }
});

test("a Windows place write reads $input, never the console streams PowerShell's host competes for", () => {
  const script = psPlaceWrite("game-x-20261103-120000.rbxl");
  assert.match(script, /foreach\(\$l in \$input\)/);
  assert.match(script, /FromBase64String/);
  assert.doesNotMatch(script, /OpenStandardInput|\[Console\]::In\b/);
  const source = fs.readFileSync(path.join(ROOT, "lib", "place-hosts.js"), "utf8");
  assert.doesNotMatch(source.replace(/^\s*\/\/.*$/gm, ""), /OpenStandardInput\(\)\.CopyTo|\[Console\]::In\.ReadToEnd/);
});

test("stdin is delivered whole to a reader that takes it", async () => {
  const bytes = crypto.randomBytes(3 * 1024 * 1024);
  const reader = "let n=0;const h=require('crypto').createHash('sha256');process.stdin.on('data',c=>{n+=c.length;h.update(c)});process.stdin.on('end',()=>console.log('GATEWAY_JSON:'+JSON.stringify({n,sha:h.digest('hex')})))";
  const out = await execWithInput(node, ["-e", reader], bytes);
  const result = JSON.parse(out.split("GATEWAY_JSON:")[1]);
  assert.equal(result.n, bytes.length);
  assert.equal(result.sha, crypto.createHash("sha256").update(bytes).digest("hex"));
});

test("a reader that stops taking stdin fails fast and says how far it got", async () => {
  const started = Date.now();
  // Never reads stdin, never exits by itself.
  const stuck = execWithInput(node, ["-e", "setInterval(()=>{},1000)"], crypto.randomBytes(8 * 1024 * 1024), { stallTimeout: 1500, timeout: 60_000 });
  await assert.rejects(stuck, (error) => {
    assert.match(error.message, /the transfer stalled: \d+ of 8388608 bytes sent, nothing more taken for 2s/);
    return true;
  });
  assert.ok(Date.now() - started < 15_000, "well before the overall timeout");
});

test("the overall timeout reports progress instead of a bare exit code", async () => {
  const slow = execWithInput(node, ["-e", "process.stdin.resume();setInterval(()=>{},1000)"], Buffer.from("x"), { timeout: 1000 });
  await assert.rejects(slow, /timed out after 1s \(1 of 1 bytes sent\)/);
});

test("ps elapsed times read as seconds", () => {
  assert.equal(etimeSeconds("00:05"), 5);
  assert.equal(etimeSeconds("12:34"), 754);
  assert.equal(etimeSeconds("01:00:00"), 3600);
  assert.equal(etimeSeconds("2-03:04:05"), 2 * 86400 + 3 * 3600 + 4 * 60 + 5);
  assert.equal(etimeSeconds("garbage"), 0);
});

// A hung recorder knocked every later one off replayd (-3805) for hours, so
// the app kills recorders still running well past their own --max.
test("the app reaps only recorders running well past their own limit", () => {
  const ps = [
    "  101 00:40 /Applications/Roblox Agent Gateway.app/Contents/MacOS/Roblox Agent Gateway --hidden",
    "  102 01:00:00 /Users/u/.rag/bin/recorders/rag-window-recorder-rec_aaaaaaaaaaaa --pid 9 --status /x/rec_aaaaaaaaaaaa.json --max 150 --fps 30",
    "  103 02:10 /Users/u/.rag/bin/recorders/rag-window-recorder-rec_bbbbbbbbbbbb --pid 8 --max 150 --fps 30",
    "  104 2-00:00:00 /Applications/Roblox Agent Gateway.app/Contents/MacOS/rag-window-recorder --pid 7",
    "  105 05:00:00 /usr/bin/vim rag-window-recorder.swift",
    "  106 00:10 /Applications/Roblox Agent Gateway.app/Contents/MacOS/rag-window-recorder --pid 7 --max 30",
  ].join("\n");
  assert.deepEqual(staleRecorders(ps), [102, 104]);
});
