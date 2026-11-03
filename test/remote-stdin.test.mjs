// Feeding bytes to a remote machine over ssh's stdin (test copies, long
// PowerShell scripts) and keeping the Mac's window recorders from piling up.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { MAC_REAP_RECORDERS, base64Lines, execWithInput, macStartScript, psPlaceWrite } from "../lib/place-hosts.js";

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

test("starting a Mac recording first clears recorders that lost their capture host", () => {
  const script = macStartScript({ id: "rec_0123456789ab", pid: 42, maxSeconds: 20, fps: 30 });
  assert.ok(script.includes(MAC_REAP_RECORDERS));
  assert.ok(script.indexOf(MAC_REAP_RECORDERS) < script.indexOf("launchctl bootstrap"), "before the new recorder starts");
});

const hasSh = spawnSync("sh", ["-c", "true"]).status === 0;
test("the reaper kills only orphaned recorders, never the capture host or a live recorder", { skip: !hasSh && "needs a POSIX sh" }, () => {
  const ps = [
    "  101     1 /Users/u/.rag/bin/RAG Screen Recorder.app/Contents/MacOS/rag-capture-host rag-window-recorder --pid 9 --status /x/rec_aaaaaaaaaaaa.json",
    "  102   101 /Users/u/.rag/bin/recorders/rag-window-recorder-rec_aaaaaaaaaaaa --pid 9 --status /x/rec_aaaaaaaaaaaa.json",
    "  103     1 /Users/u/.rag/bin/rag-window-recorder --pid 8 --status /x/rec_bbbbbbbbbbbb.json",
    "  104     1 /Users/u/.rag/bin/recorders/rag-window-recorder-rec_cccccccccccc --pid 7",
    "  105     1 /usr/bin/vim rag-window-recorder.swift",
  ].join("\n");
  const script = MAC_REAP_RECORDERS.replace("ps -axo pid=,ppid=,command=", `printf '%s\\n' '${ps.replace(/'/g, "'\\''")}'`).replace('kill -9 "$p"', 'echo "$p"');
  const killed = execFileSync("sh", ["-c", script], { encoding: "utf8" }).trim().split(/\s+/);
  assert.deepEqual(killed, ["103", "104"]);
});
