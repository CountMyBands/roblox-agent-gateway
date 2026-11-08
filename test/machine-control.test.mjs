// OS-level screenshots go to the Roblox Agent Gateway app on the machine, so
// macOS attributes them to the app (never to ssh), and the app on a Mac keeps
// itself signed with that Mac's identity so its permissions last. There is no
// OS-level input, and the emulated device changes through Studio's own API.
import assert from "node:assert/strict";
import fs from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { LUAU_EMULATED_DEVICE, createDeviceSimulator } from "../lib/device-simulator.js";
import { createMachineControl, permissionProblem } from "../lib/machine-control.js";

const require = createRequire(import.meta.url);
const signing = require("../electron/mac-signing.cjs");

test("a missing permission names the one app and the switch to flip", () => {
  const screen = permissionProblem("screen_recording_permission", "agent");
  assert.match(screen, /Screen & System Audio Recording > "Roblox Agent Gateway"/);
  assert.match(screen, /never fall back to ssh/);
  assert.equal(permissionProblem("capture_failed", "agent"), null);
});

test("agents get no tool that moves a machine's real mouse or keyboard", async () => {
  const control = createMachineControl({ studio: {}, devices: () => null, dataRoot: os.tmpdir() });
  assert.deepEqual([...control.toolNames], ["machine_screenshot"]);
  await assert.rejects(control.handleTool("machine_input", { machine: "agent", actions: [{ type: "click", x: 1, y: 1 }] }), /Unknown machine tool/);
  const app = fs.readFileSync(new URL("../electron/mac-access.cjs", import.meta.url), "utf8");
  assert.doesNotMatch(app, /"input\.send"/, "the Mac app offers the hub no input method");
  const tool = fs.readFileSync(new URL("../lib/recorder/mac-control.swift", import.meta.url), "utf8");
  assert.doesNotMatch(tool, /\.post\(tap:|CGEvent\(mouseEventSource|keyboardEventSource/, "rag-mac-control posts no events");
});

test("set_emulated_device switches through StudioDeviceSimulatorService, Edit first, then the play client", async () => {
  const runs = [];
  let editAvailable = true;
  const studio = {
    parseTargetStudioId(raw) { return String(raw || "").includes(":") ? { fullId: String(raw) } : { problem: "no target" }; },
    async runLuauReport(target, template, values, prefix, datamodel) {
      runs.push({ target: target.fullId, values, prefix, datamodel });
      if (datamodel === "Edit" && !editAvailable) return { error: "execute_luau failed: Edit datamodel is not available" };
      return { report: { device: { id: "iphone_16", name: "iPhone 16" }, orientation: "Portrait", stopped: false } };
    },
    log() {},
  };
  const sim = createDeviceSimulator({ studio });
  const set = await sim.handleTool("set_emulated_device", { target_studio_id: "agent:abc", device: "iPhone 16", orientation: "Portrait" });
  assert.equal(set.isError, false, set.structuredContent.error);
  assert.equal(set.structuredContent.device.id, "iphone_16");
  assert.deepEqual(runs[0], { target: "agent:abc", values: { DEVICE: '"iPhone 16"', ORIENTATION: '"portrait"', LIST: "false" }, prefix: "DEVICE_ERROR:", datamodel: "Edit" });

  editAvailable = false;
  runs.length = 0;
  await sim.handleTool("set_emulated_device", { target_studio_id: "agent:abc", device: "ipad\"; os.exit()" });
  assert.deepEqual(runs.map((r) => r.datamodel), ["Edit", "Client"], "in play mode it goes to the client");
  assert.equal(runs[0].values.DEVICE, JSON.stringify("ipad\"; os.exit()"), "the device name reaches Luau only as a quoted string");

  assert.equal((await sim.handleTool("set_emulated_device", { target_studio_id: "agent:abc", orientation: "sideways" })).isError, true);
  assert.equal((await sim.handleTool("set_emulated_device", {})).isError, true);
  assert.match(LUAU_EMULATED_DEVICE, /SetDeviceAsync/);
  assert.match(LUAU_EMULATED_DEVICE, /StopSimulationAsync/);
});

function world() {
  const calls = [];
  const replies = {};
  const devices = {
    async call(machine, method, params, options) {
      calls.push({ machine, method, params, options });
      const reply = replies[method];
      if (reply instanceof Error) throw reply;
      return typeof reply === "function" ? reply(params) : reply;
    },
  };
  const studio = {
    parseTargetStudioId(raw) {
      const text = String(raw || "");
      const at = text.indexOf(":");
      return at < 1 ? { problem: "no target" } : { fullId: text, machine: text.slice(0, at) };
    },
    async studioProcess(fullId) { return fullId === "agent:gone" ? { problem: "no Studio process on 'agent' matches it" } : { pid: 4242 }; },
  };
  return { calls, replies, devices, studio };
}

test("machine_screenshot asks the app on the Studio's machine and hands back the image", async () => {
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), "rag-machine-"));
  const w = world();
  const control = createMachineControl({ studio: w.studio, devices: () => w.devices, dataRoot });
  try {
    const png = Buffer.from("89504e470d0a1a0a", "hex");
    w.replies["screen.capture"] = { ok: true, mimeType: "image/png", data: png.toString("base64"), width: 3024, height: 1964, scale: 2, window: { id: 77, title: "Game - Roblox Studio", width: 1512, height: 982 } };
    const shot = await control.handleTool("machine_screenshot", { target_studio_id: "agent:abc" });
    assert.equal(shot.isError, false);
    assert.deepEqual(w.calls[0], { machine: "agent", method: "screen.capture", params: { pid: 4242 }, options: { timeoutMs: 45_000 } });
    assert.equal(shot.content[0].type, "image");
    assert.equal(shot.content[0].mimeType, "image/png");
    assert.deepEqual(fs.readFileSync(shot.structuredContent.path), png);
    assert.equal(shot.structuredContent.window.title, "Game - Roblox Studio");

    await control.handleTool("machine_screenshot", { machine: "agent" });
    assert.deepEqual(w.calls[1].params, { display: true });

    w.replies["screen.capture"] = { ok: false, code: "screen_recording_permission", error: "denied" };
    const denied = await control.handleTool("machine_screenshot", { machine: "agent" });
    assert.equal(denied.isError, true);
    assert.match(denied.structuredContent.error, /"Roblox Agent Gateway"/);

    w.replies["screen.capture"] = new Error("device 'agent' has no client connected.");
    const offline = await control.handleTool("machine_screenshot", { machine: "agent" });
    assert.match(offline.structuredContent.error, /no client connected.*inside the Roblox Agent Gateway app/);

    assert.match((await control.handleTool("machine_screenshot", {})).structuredContent.error, /needs a target_studio_id/);
    assert.match((await control.handleTool("machine_screenshot", { target_studio_id: "agent:gone" })).structuredContent.error, /no Studio process/);
  } finally {
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test("the app counts as signed for good only with this Mac's own identity", () => {
  const identity = "62D260ACF34F5D51DDD28C0C49483259548E882A";
  assert.equal(signing.isStable(`identifier "com.robloxagentgateway.app" and certificate leaf = H"62d260acf34f5d51ddd28c0c49483259548e882a"`, identity), true);
  assert.equal(signing.isStable(`cdhash H"3fc1e07f1e7a655f65aa22a0090323ac48ce530b"`, identity), false, "ad-hoc: macOS forgets permissions at the next update");
  assert.equal(signing.isStable(`identifier "com.robloxagentgateway.app" and certificate leaf = H"0000000000000000000000000000000000000000"`, identity), false, "someone else's identity");
  assert.equal(signing.isStable(`identifier "x" and certificate leaf = H"62d2"`, null), false);
  assert.equal(signing.bundleOf("/Applications/Roblox Agent Gateway.app/Contents/MacOS/Roblox Agent Gateway"), "/Applications/Roblox Agent Gateway.app");
  assert.equal(signing.bundleOf("/usr/local/bin/node"), null);
  const script = signing.resignScript({ pid: 42, bundle: "/Applications/Roblox Agent Gateway.app", signScript: "/d/signing/sign-app.sh", dir: "/d/signing", log: "/d/signing/sign.log" });
  assert.ok(script.indexOf("kill -0 42") < script.indexOf("sh '/d/signing/sign-app.sh' '/Applications/Roblox Agent Gateway.app' '/d/signing'"), "signs only once the app has quit");
  assert.match(script, /open '\/Applications\/Roblox Agent Gateway\.app' --args --hidden/);
});
