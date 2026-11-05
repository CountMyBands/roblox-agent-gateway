// OS-level screenshots and mouse/keyboard input on a machine, for what
// Studio's own tools cannot reach (menus, dialogs, plugin windows, the
// desktop). They run inside the Roblox Agent Gateway app on that machine
// (electron/mac-access.cjs: "screen.capture" and "input.send"), so macOS
// attributes them to the app and its one set of permissions; the hub never
// starts screencapture, osascript or anything else that captures or types over
// ssh, where sshd would be the process macOS asks about.
//
// Only machines whose app advertises those methods can do this (Macs for now).

import fs from "node:fs";
import path from "node:path";

const MAX_ACTIONS = 200;
const MAX_TEXT = 2000;
const ACTION_TYPES = new Set(["move", "click", "down", "up", "drag", "scroll", "key", "text", "wait"]);
const NUMBER_FIELDS = ["x", "y", "toX", "toY", "dx", "dy", "count", "steps", "ms"];

// Agent-supplied actions, checked before they reach the machine. Returns
// { actions } or { problem }.
export function checkActions(actions) {
  if (!Array.isArray(actions) || actions.length === 0) return { problem: "actions must be a non-empty array" };
  if (actions.length > MAX_ACTIONS) return { problem: `at most ${MAX_ACTIONS} actions per call` };
  const out = [];
  for (const [index, action] of actions.entries()) {
    const where = `action ${index + 1}`;
    if (!action || typeof action !== "object" || Array.isArray(action)) return { problem: `${where} is not an object` };
    if (!ACTION_TYPES.has(action.type)) return { problem: `${where} has type '${action.type}'; use one of ${[...ACTION_TYPES].join(", ")}` };
    const clean = { type: action.type };
    for (const key of NUMBER_FIELDS) {
      if (action[key] === undefined) continue;
      if (typeof action[key] !== "number" || !Number.isFinite(action[key])) return { problem: `${where}: ${key} must be a number` };
      clean[key] = action[key];
    }
    if (action.button !== undefined) {
      if (!["left", "right", "middle"].includes(action.button)) return { problem: `${where}: button must be left, right or middle` };
      clean.button = action.button;
    }
    if (action.type === "key") {
      if (typeof action.key !== "string" || !action.key) return { problem: `${where}: key needs a key name` };
      clean.key = action.key;
      if (action.modifiers !== undefined) {
        if (!Array.isArray(action.modifiers) || action.modifiers.some((m) => typeof m !== "string")) return { problem: `${where}: modifiers must be an array of names` };
        clean.modifiers = action.modifiers;
      }
    }
    if (action.type === "text") {
      if (typeof action.text !== "string") return { problem: `${where}: text needs a string` };
      if (action.text.length > MAX_TEXT) return { problem: `${where}: at most ${MAX_TEXT} characters of text` };
      clean.text = action.text;
    }
    if (["move", "click", "down", "up", "drag"].includes(action.type) && (clean.x === undefined || clean.y === undefined)) return { problem: `${where} (${action.type}) needs x and y` };
    if (action.type === "drag" && (clean.toX === undefined || clean.toY === undefined)) return { problem: `${where} (drag) needs toX and toY` };
    out.push(clean);
  }
  return { actions: out };
}

// What the user must do when the app on a machine lacks a permission.
export function permissionProblem(code, machine) {
  if (code === "screen_recording_permission") {
    return `macOS has not allowed screen recording for the Roblox Agent Gateway app on '${machine}'. The user (not an agent) must switch on System Settings > Privacy & Security > Screen & System Audio Recording > "Roblox Agent Gateway"; the app's Permissions window, now open on that Mac, goes straight there. Tell the user; never fall back to ssh, screencapture or another machine.`;
  }
  if (code === "accessibility_permission") {
    return `macOS has not given the Roblox Agent Gateway app on '${machine}' Accessibility permission, so it cannot send mouse or keyboard input. The user (not an agent) must switch on System Settings > Privacy & Security > Accessibility > "Roblox Agent Gateway"; the app's Permissions window, now open on that Mac, goes straight there. Tell the user; never fall back to ssh or osascript.`;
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
    catch (error) { return { error: `${error instanceof Error ? error.message : error}. Screenshots and input run inside the Roblox Agent Gateway app on that machine (a Mac), which must be open and up to date.` }; }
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

  async function input(args = {}) {
    const checked = checkActions(args.actions);
    if (checked.problem) return json({ ok: false, error: checked.problem }, true);
    const where = await resolve(args, "machine_input");
    if (where.problem) return json({ ok: false, error: where.problem }, true);
    const waits = checked.actions.reduce((sum, a) => sum + (a.type === "wait" ? Math.min(10_000, Math.max(0, a.ms || 0)) : 0), 0);
    const asked = await ask(where.machine, "input.send", { ...(where.pid ? { pid: where.pid } : {}), actions: checked.actions }, 30_000 + waits);
    if (asked.error) return json({ ok: false, machine: where.machine, error: asked.error }, true);
    const result = asked.result || {};
    if (!result.ok) return json({ ok: false, machine: where.machine, code: result.code, error: permissionProblem(result.code, where.machine) || result.error || "the app could not send the input" }, true);
    log({ type: "input", backend: where.machine, message: `${result.done} input action(s) on ${where.fullId || where.machine}` });
    return json({ ok: true, machine: where.machine, target_studio_id: where.fullId, done: result.done, window: result.window || null });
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
    {
      name: "machine_input",
      description: "OS-level mouse and keyboard input on a gateway machine (a Mac running the Roblox Agent Gateway app), for Studio UI that user_mouse_input, user_keyboard_input and execute_luau cannot reach (menus, dialogs, plugin windows). Only in your own test copy, never the user's Studio. With target_studio_id the window comes to the front first and x/y are points from its top-left (take a machine_screenshot first; its window has the size in points); with machine they are screen points. Never use ssh, osascript or cliclick for this.",
      inputSchema: {
        type: "object",
        properties: {
          target_studio_id: { type: "string", description: "The Studio to act in (machine-prefixed); coordinates are relative to its window." },
          machine: { type: "string", description: "Instead of target_studio_id: that machine's screen, in global points." },
          actions: {
            type: "array",
            description: "In order. {type:'move'|'click'|'down'|'up', x, y, button?: 'left'|'right'|'middle', count?: 1-3 (click)}, {type:'drag', x, y, toX, toY, steps?}, {type:'scroll', x?, y?, dy, dx?} (pixels; negative dy scrolls down), {type:'key', key: 'return'|'escape'|'tab'|'a'|'f5'|'left'..., modifiers?: ['cmd','shift','option','ctrl']}, {type:'text', text}, {type:'wait', ms}.",
            items: { type: "object" },
          },
        },
        required: ["actions"],
        additionalProperties: false,
      },
    },
  ];
  const toolNames = new Set(TOOLS.map((tool) => tool.name));

  async function handleTool(name, args) {
    if (name === "machine_screenshot") return screenshot(args);
    if (name === "machine_input") return input(args);
    throw new Error(`Unknown machine tool '${name}'.`);
  }

  return { TOOLS, toolNames, handleTool };
}
