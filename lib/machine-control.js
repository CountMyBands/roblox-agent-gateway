// OS-level screenshots on a machine, for what Studio's own tools cannot see
// (menus, dialogs, plugin windows, the desktop). They run inside the Roblox
// Agent Gateway app on that machine (electron/mac-access.cjs:
// "screen.capture"), so macOS attributes them to the app and its one set of
// permissions; the hub never starts screencapture or anything else that
// captures over ssh, where sshd would be the process macOS asks about.
//
// There is deliberately no OS-level input: agents clicking with a machine's
// real mouse took it, and the front window, away from the people using it.
// Agents act in Studio through user_mouse_input, user_keyboard_input,
// set_emulated_device and execute_luau instead.
//
// Only machines whose app advertises screen.capture can do this (Macs for now).

import fs from "node:fs";
import path from "node:path";

// What the user must do when the app on a machine lacks a permission.
export function permissionProblem(code, machine) {
  if (code === "screen_recording_permission") {
    return `macOS has not allowed screen recording for the Roblox Agent Gateway app on '${machine}'. The user (not an agent) must switch on System Settings > Privacy & Security > Screen & System Audio Recording > "Roblox Agent Gateway"; the app's Permissions window, now open on that Mac, goes straight there. Tell the user; never fall back to ssh, screencapture or another machine.`;
  }
  return null;
}

// studio: the gateway (parseTargetStudioId, studioProcess). devices: a
// function returning lib/devices.js's devices (created after the gateway).
export function createMachineControl({ studio, devices, dataRoot, log = () => {} }) {
  const dir = path.join(dataRoot, "screenshots");
  const json = (value, isError = false) => ({ content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value, isError });

  // { machine, pid?, fullId? } from target_studio_id or machine, or { problem }.
  async function resolve(args, tool) {
    if (args.target_studio_id) {
      const target = studio.parseTargetStudioId(args.target_studio_id);
      if (target.problem) return { problem: target.problem };
      const proc = await studio.studioProcess(target.fullId);
      if (!proc?.pid) return { problem: `could not find the Studio window for '${target.fullId}': ${proc?.problem || "no process"}` };
      return { machine: target.machine, pid: proc.pid, fullId: target.fullId };
    }
    const machine = String(args.machine ?? "").trim();
    if (!machine) return { problem: `${tool} needs a target_studio_id (that Studio's window) or a machine (the whole screen).` };
    return { machine };
  }

  async function ask(machine, method, params, timeoutMs) {
    const hub = devices();
    if (!hub) return { error: "this gateway has no device connections" };
    try { return { result: await hub.call(machine, method, params, { timeoutMs }) }; }
    catch (error) { return { error: `${error instanceof Error ? error.message : error}. Screenshots run inside the Roblox Agent Gateway app on that machine (a Mac), which must be open and up to date.` }; }
  }

  async function screenshot(args = {}) {
    const where = await resolve(args, "machine_screenshot");
    if (where.problem) return json({ ok: false, error: where.problem }, true);
    const asked = await ask(where.machine, "screen.capture", where.pid ? { pid: where.pid } : { display: true }, 45_000);
    if (asked.error) return json({ ok: false, machine: where.machine, error: asked.error }, true);
    const shot = asked.result || {};
    if (!shot.ok) return json({ ok: false, machine: where.machine, code: shot.code, error: permissionProblem(shot.code, where.machine) || shot.error || "the app could not take the screenshot" }, true);
    const ext = shot.mimeType === "image/jpeg" ? "jpg" : "png";
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${where.machine}-${new Date().toISOString().replace(/[:.]/g, "-")}.${ext}`);
    const bytes = Buffer.from(String(shot.data || ""), "base64");
    fs.writeFileSync(file, bytes);
    const info = { ok: true, machine: where.machine, target_studio_id: where.fullId, path: file, bytes: bytes.length, width: shot.width, height: shot.height, scale: shot.scale, window: shot.window || null };
    for (const key of Object.keys(info)) if (info[key] === undefined) delete info[key];
    log({ type: "screenshot", backend: where.machine, message: `screenshot of ${where.fullId || `${where.machine}'s screen`}: ${shot.width}x${shot.height}` });
    return { content: [{ type: "image", data: shot.data, mimeType: shot.mimeType || "image/png" }, { type: "text", text: JSON.stringify(info) }], structuredContent: info, isError: false };
  }

  const TOOLS = [
    {
      name: "machine_screenshot",
      description: "OS-level screenshot on a gateway machine (a Mac running the Roblox Agent Gateway app): a Studio's whole window, Studio panels, menus and dialogs included, or the whole screen. Use screen_capture for the 3D viewport alone; use this for what it cannot see. Returns the image and its path on the gateway machine. Never take screenshots over ssh (screencapture there fails and asks macOS about sshd).",
      inputSchema: {
        type: "object",
        properties: {
          target_studio_id: { type: "string", description: "Capture this Studio's window (machine-prefixed). Covered windows are fine; minimized ones are not." },
          machine: { type: "string", description: "Instead of target_studio_id: capture that machine's main display, e.g. 'agent'." },
        },
        additionalProperties: false,
      },
    },
  ];
  const toolNames = new Set(TOOLS.map((tool) => tool.name));

  async function handleTool(name, args) {
    if (name === "machine_screenshot") return screenshot(args);
    throw new Error(`Unknown machine tool '${name}'.`);
  }

  return { TOOLS, toolNames, handleTool };
}
