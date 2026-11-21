// Roblox's own video_capture, forwarded by the gateway: its files are copied
// from the Studio's machine to the hub, and stopping play keeps a running
// recording's result.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { captureSegments } from "../lib/place-hosts.js";
import { captureRelativePath, createVideoCapture } from "../lib/video-capture.js";

const MAC_DIR = "/Users/u/Library/Roblox/tmp-capture-storage/mcp/c9d06cfc-8f32-48a7-baf3-c9228452d94a";
const stopAnswer = (dir = MAC_DIR) => ({
  content: [{ type: "text", text: JSON.stringify({
    status: "completed",
    warnings: [],
    recording_id: "wob-81129000000",
    artifacts: { manifest: `${dir}/manifest.json`, frame_times: `${dir}/pts.json`, video: `${dir}/wob-81129000000.mp4` },
  }) }],
});
const target = { fullId: "agent:abc", machine: "agent" };
const parse = (result) => JSON.parse(result.content[0].text);

function setup({ files = {}, problem = null } = {}) {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rag-video-capture-"));
  const reads = [];
  const host = {
    async readCapture(segments) {
      reads.push(segments.join("/"));
      const key = segments.join("/");
      if (!(key in files)) throw new Error(`no such file: ${key}`);
      return Buffer.from(files[key]);
    },
  };
  const capture = createVideoCapture({ hostFor: () => (problem ? { problem } : { host }), dataRoot });
  return { capture, dataRoot, reads, done: () => { capture.shutdown(); fs.rmSync(dataRoot, { recursive: true, force: true }); } };
}

test("artifact paths are read only below Studio's capture folder, one plain segment at a time", () => {
  assert.deepEqual(captureRelativePath(`${MAC_DIR}/wob-1.mp4`), ["mcp", "c9d06cfc-8f32-48a7-baf3-c9228452d94a", "wob-1.mp4"]);
  assert.deepEqual(captureRelativePath("C:\\Users\\u\\AppData\\Local\\Roblox\\tmp-capture-storage\\mcp\\id\\pts.json"), ["mcp", "id", "pts.json"]);
  assert.equal(captureRelativePath("/Users/u/Desktop/secret.mp4"), null);
  assert.equal(captureRelativePath("/x/tmp-capture-storage/../../etc/passwd"), null);
  assert.equal(captureRelativePath("/x/tmp-capture-storage/mcp/$(rm -rf ~)/a.mp4"), null);
  assert.equal(captureRelativePath("/x/tmp-capture-storage"), null);
  assert.deepEqual(captureSegments("mcp/id/wob-1.mp4"), ["mcp", "id", "wob-1.mp4"]);
  assert.throws(() => captureSegments("mcp/../x"), /not a capture file path/);
  assert.throws(() => captureSegments(["mcp", "a b"]), /not a capture file path/);
});

test("a stopped recording's files are copied to the hub and the answer points there", async () => {
  const rel = "mcp/c9d06cfc-8f32-48a7-baf3-c9228452d94a";
  const world = setup({ files: { [`${rel}/manifest.json`]: "{}", [`${rel}/pts.json`]: "[]", [`${rel}/wob-81129000000.mp4`]: "MP4 bytes" } });
  try {
    world.capture.started(target);
    assert.equal(world.capture.summary().active.length, 1);
    const value = parse(await world.capture.collect(target, stopAnswer()));
    const folder = path.join(world.dataRoot, "recordings", "c9d06cfc-8f32-48a7-baf3-c9228452d94a");
    assert.equal(value.artifacts.video, path.join(folder, "wob-81129000000.mp4"));
    assert.equal(fs.readFileSync(value.artifacts.video, "utf8"), "MP4 bytes");
    assert.equal(value.artifacts.manifest, path.join(folder, "manifest.json"));
    assert.equal(value.machine, "agent");
    assert.equal(value.machine_artifacts.video, `${MAC_DIR}/wob-81129000000.mp4`);
    assert.equal(value.status, "completed");
    assert.equal(value.gateway_warnings, undefined);
    assert.equal(world.capture.summary().active.length, 0);
  } finally { world.done(); }
});

test("files that cannot be copied keep their machine path and say why", async () => {
  const unreachable = setup({ problem: "Machine 'agent' is not enabled in the gateway." });
  try {
    const value = parse(await unreachable.capture.collect(target, stopAnswer()));
    assert.equal(value.artifacts.video, `${MAC_DIR}/wob-81129000000.mp4`);
    assert.equal(value.gateway_warnings.length, 3);
    assert.match(value.gateway_warnings[0], /not copied to the hub/);
  } finally { unreachable.done(); }

  const elsewhere = setup();
  try {
    const value = parse(await elsewhere.capture.collect(target, stopAnswer("/Users/u/Movies")));
    assert.equal(elsewhere.reads.length, 0, "nothing outside the capture folder is read");
    assert.match(value.gateway_warnings.join(" "), /outside Studio's capture folder/);
  } finally { elsewhere.done(); }

  const errored = setup();
  try {
    const failed = { content: [{ type: "text", text: "Not recording" }], isError: true };
    assert.equal(await errored.capture.collect(target, failed), failed, "errors pass through untouched");
    const plain = { content: [{ type: "text", text: "Success" }] };
    assert.equal(await errored.capture.collect(target, plain), plain, "answers without artifacts pass through");
  } finally { errored.done(); }
});

test("stopping play stops a running recording first and keeps its result for the agent's stop", async () => {
  const rel = "mcp/c9d06cfc-8f32-48a7-baf3-c9228452d94a";
  const world = setup({ files: { [`${rel}/manifest.json`]: "{}", [`${rel}/pts.json`]: "[]", [`${rel}/wob-81129000000.mp4`]: "MP4" } });
  try {
    let stops = 0;
    const stop = async () => { stops++; return stopAnswer(); };
    await world.capture.beforePlayStop(target, stop);
    assert.equal(stops, 0, "nothing recording: nothing to stop");
    assert.equal(world.capture.takeStoppedByPlay(target.fullId), null);

    world.capture.started(target);
    await world.capture.beforePlayStop(target, stop);
    assert.equal(stops, 1);
    const kept = world.capture.takeStoppedByPlay(target.fullId);
    assert.ok(fs.existsSync(parse(kept).artifacts.video));
    assert.match(kept.content.at(-1).text, /stopped this recording when start_stop_play stopped play/);
    assert.equal(world.capture.takeStoppedByPlay(target.fullId), null, "handed over once");

    world.capture.started(target);
    await world.capture.beforePlayStop(target, async () => { throw new Error("Studio went away"); });
    assert.equal(world.capture.summary().active.length, 0, "a failed stop forgets the recording");
  } finally { world.done(); }
});

test("copies older than keepDays are swept", () => {
  const world = setup();
  try {
    const old = path.join(world.dataRoot, "recordings", "old-capture");
    const fresh = path.join(world.dataRoot, "recordings", "fresh-capture");
    fs.mkdirSync(old, { recursive: true });
    fs.mkdirSync(fresh, { recursive: true });
    const longAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    fs.utimesSync(old, longAgo, longAgo);
    world.capture.sweep();
    assert.equal(fs.existsSync(old), false);
    assert.equal(fs.existsSync(fresh), true);
  } finally { world.done(); }
});

// Through a real gateway and the mock Studio backend, which writes its
// recordings where Studio does (under %LOCALAPPDATA%, pointed at a temp dir).
test("the gateway hands back hub paths for video_capture and keeps a recording that play stopping would lose", { timeout: 90_000 }, async () => {
  const { spawn } = await import("node:child_process");
  const net = await import("node:net");
  const { fileURLToPath } = await import("node:url");
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
  const testDir = path.dirname(fileURLToPath(import.meta.url));
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rag-video-capture-gw-"));
  const localAppData = fs.mkdtempSync(path.join(os.tmpdir(), "rag-video-capture-lad-"));
  const port = await new Promise((resolve, reject) => {
    const socket = net.createServer();
    socket.once("error", reject);
    socket.listen(0, "127.0.0.1", () => { const { port: p } = socket.address(); socket.close(() => resolve(p)); });
  });
  fs.writeFileSync(path.join(dataRoot, "config.json"), JSON.stringify({
    port,
    transfer: { tailscale: false },
    backends: [{ name: "local", label: "Local machine", command: process.execPath, args: [path.join(testDir, "mock-studio-backend.mjs")], enabled: true, os: process.platform === "win32" ? "windows" : "mac" }],
    playtest: { pollMs: 200, waitingTtlMs: 5000, grantTtlMs: 5000, waitMs: 20_000, maxWaitMs: 20_000 },
  }, null, 2));
  const env = { ...process.env, STUDIO_GATEWAY_DATA_DIR: dataRoot, STUDIO_GATEWAY_SKIP_IMPORT: "1", LOCALAPPDATA: localAppData, HOME: localAppData };
  const child = spawn(process.execPath, [path.join(path.dirname(testDir), "server.js")], { cwd: path.dirname(testDir), env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const baseUrl = `http://127.0.0.1:${port}`;
  const client = new Client({ name: "video-capture-test", version: "1.0.0" });
  const call = (name, args) => client.callTool({ name, arguments: { intent: "test", ...args } }, undefined, { timeout: 60_000 });
  const text = (result) => result.content.filter((item) => item.type === "text").map((item) => item.text);
  try {
    for (let attempt = 0; ; attempt++) {
      if (child.exitCode !== null) throw new Error(`gateway exited with code ${child.exitCode}`);
      try {
        const status = await (await fetch(`${baseUrl}/api/status`)).json();
        if (status.backends.length && status.backends.every((b) => b.state === "connected")) break;
      } catch {}
      if (attempt > 200) throw new Error("gateway did not become ready");
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await client.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`)));
    const studio = "local:alpha";
    const catalog = await client.listTools();
    assert.match(catalog.tools.find((tool) => tool.name === "video_capture").description, /paths are on the hub PC/);
    for (const gone of ["start_video_recording", "stop_video_recording"]) assert.equal(catalog.tools.find((tool) => tool.name === gone), undefined, `${gone} is gone`);

    const turn = JSON.parse(text(await call("wait_for_playtest", { target_studio_id: studio, wait_seconds: 0 }))[0]);
    assert.equal(turn.status, "granted");
    assert.equal((await call("start_stop_play", { target_studio_id: studio, is_start: true })).isError, false);

    // --- A plain start and stop: the answer names the hub's copies.
    assert.deepEqual(text(await call("video_capture", { target_studio_id: studio, is_start: true, datamodel_type: "Client" })), ["Success"]);
    const stopped = JSON.parse(text(await call("video_capture", { target_studio_id: studio, is_start: false, datamodel_type: "Client" }))[0]);
    assert.ok(stopped.artifacts.video.startsWith(path.join(dataRoot, "recordings")), stopped.artifacts.video);
    assert.equal(fs.readFileSync(stopped.artifacts.video, "utf8"), "mock video of alpha");
    assert.ok(stopped.machine_artifacts.video.startsWith(localAppData));
    assert.equal(stopped.machine, "local");

    // --- Play stopped under a running recording: the agent's stop still gets it.
    await call("video_capture", { target_studio_id: studio, is_start: true, datamodel_type: "Client" });
    assert.equal((await (await fetch(`${baseUrl}/api/status`)).json()).recordings.active.length, 1);
    assert.equal((await call("start_stop_play", { target_studio_id: studio, is_start: false })).isError, false);
    const late = await call("video_capture", { target_studio_id: studio, is_start: false, datamodel_type: "Client" });
    assert.equal(late.isError, false, text(late).join("\n"));
    const kept = JSON.parse(text(late)[0]);
    assert.equal(fs.readFileSync(kept.artifacts.video, "utf8"), "mock video of alpha");
    assert.match(text(late).at(-1), /stopped this recording when start_stop_play stopped play/);
    // Only once: another stop is Studio's own answer again.
    assert.equal((await call("video_capture", { target_studio_id: studio, is_start: false, datamodel_type: "Client" })).isError, true);
  } catch (error) {
    error.message += `\n--- gateway output ---\n${output.slice(-4000)}`;
    throw error;
  } finally {
    await client.close().catch(() => {});
    child.kill();
    await new Promise((resolve) => (child.exitCode !== null ? resolve() : child.once("exit", resolve)));
    fs.rmSync(dataRoot, { recursive: true, force: true });
    fs.rmSync(localAppData, { recursive: true, force: true });
  }
});
