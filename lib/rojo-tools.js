// Agent tools for Rojo projects (lib/rojo-projects.js): list them, add and
// remove them, start/stop/restart their servers, and connect a Studio's Rojo
// plugin to one. Connecting goes through the plugin's automation folder,
// CoreGui.RojoMultiplex, with execute_luau, and accepts the initial sync
// without the confirmation prompt.
import { fillLuau, luauString } from "./luau.js";

// What the plugin's automation folder must report for connect to accept the
// initial sync by itself.
const AUTO_ACCEPT_VERSION = 2;

const LUAU_CONNECT = String.raw`
local HttpService = game:GetService("HttpService")
local folder = game:GetService("CoreGui"):FindFirstChild("RojoMultiplex")
if not folder then
	return "ROJO_ERROR: The Rojo Multiplex plugin is not running in this Studio. Install it from the gateway's Projects page (Install Studio plugin), then restart this Studio."
end
local version = folder:GetAttribute("AutomationVersion") or 1
local action = __ACTION__
local ok, result = pcall(function()
	if action == "connect" then
		if version < __NEEDED__ then
			error("This Studio has an old Rojo Multiplex plugin that cannot accept the sync by itself. Install the current one from the gateway's Projects page and restart this Studio.", 0)
		end
		return folder.Connect:Invoke(__PROJECT__, { start = true, accept = true, timeout = __TIMEOUT__ })
	elseif action == "disconnect" then
		local was = folder.GetStatus:Invoke()
		local disconnected = folder.Disconnect:Invoke()
		return { disconnected = disconnected, was = was, status = folder.GetStatus:Invoke() }
	end
	return folder.GetStatus:Invoke()
end)
if not ok then
	return "ROJO_ERROR: " .. tostring(result)
end
result = if type(result) == "table" then result else { value = result }
result.pluginVersion = version
return HttpService:JSONEncode(result)
`;

export function createRojoTools({ rojo, studio, log = () => {} }) {
  const reply = (value, isError = Boolean(value.error)) => ({
    content: [{ type: "text", text: JSON.stringify(value) }],
    structuredContent: value,
    isError,
  });

  const PROJECT_ARG = { type: "string", description: "The project: its id, name, folder/name label (e.g. 'Sprint-Game/Sprint Game') or .project.json path, as listed by rojo_projects." };

  // Rojo runs only on the hub PC: the Studios that can sync are on the
  // machines not reached over SSH (normally just 'win'). Remote machines
  // have no Rojo at all.
  const rojoMachines = () => (studio.rojoMachines ? studio.rojoMachines() : []);
  const machineList = () => rojoMachines().map((name) => `'${name}'`).join(" or ") || "the hub PC";

  const tools = () => [
    {
      name: "rojo_projects",
      description: `List the Rojo projects the gateway serves for Studios on machine ${machineList()} (remote machines have no Rojo): each one's id, name, folder/name label, .project.json path, port, state (running, starting, stopped, error) and any error detail. Each project keeps its port. Use rojo_connect to sync one into a Studio on ${machineList()}.`,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
    },
    {
      name: "rojo_project",
      description: "Manage a Rojo project the gateway serves on the hub PC. action 'add' registers a .project.json (project_path, an absolute path on the hub PC) and gives it a port it keeps; pass start: true to start it too. 'remove' stops it and takes it off the list (the project's files are untouched). 'start', 'stop' and 'restart' control its rojo serve; start and restart wait until it answers (up to wait_seconds) and report the outcome. A started project is restarted if it crashes and stays running across gateway restarts. Stopping or removing a project disconnects every Studio syncing it - check with the user before stopping one you did not start.",
      inputSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["add", "remove", "start", "stop", "restart"], description: "What to do." },
          project: PROJECT_ARG,
          project_path: { type: "string", description: "For add: absolute path of the .project.json (or .project.jsonc) on the hub PC." },
          start: { type: "boolean", description: "For add: start the server right away." },
          wait_seconds: { type: "number", description: "For start/restart (and add with start): how long to wait for the server to answer, 0-60. Default 20." },
        },
        required: ["action"],
        additionalProperties: false,
      },
    },
    {
      name: "rojo_connect",
      description: `Connect an open Studio on machine ${machineList()} (target_studio_id) to a Rojo project through its Rojo Multiplex plugin,` + " so files sync live into that Studio; the gateway starts the project's server if needed and ACCEPTS THE INITIAL SYNC AUTOMATICALLY (no confirmation prompt), so the Studio's tree is replaced by the project's managed folders as Rojo normally does. action 'disconnect' ends that Studio's sync session; 'status' reports it (NotConnected, Connecting, Confirming, Connected, Error) and which project. A Studio syncs one project at a time: disconnect before connecting it to another. Do not connect the user's own Studio (autoPick: false in list_roblox_studios) unless they asked." + ` Rojo exists only on ${machineList()}: Studios on remote machines cannot use it.`,
      inputSchema: {
        type: "object",
        properties: {
          target_studio_id: { type: "string", description: `A Studio on ${machineList()}, from list_roblox_studios (e.g. '${rojoMachines()[0] || "win"}:<id>').` },
          project: PROJECT_ARG,
          action: { type: "string", enum: ["connect", "disconnect", "status"], description: "Default connect." },
          timeout_seconds: { type: "number", description: "For connect: how long to wait for the session to connect, 5-90. Default 45." },
        },
        required: ["target_studio_id"],
        additionalProperties: false,
      },
    },
  ];
  const toolNames = new Set(tools().map((tool) => tool.name));

  const clampSeconds = (value, fallback, min, max) => {
    const n = Number(value);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };

  async function toolProject(args) {
    const action = String(args.action || "");
    if (action === "add") {
      if (!args.project_path) return reply({ error: "add needs project_path: the absolute path of a .project.json on the hub PC." });
      const outcome = rojo.add(args.project_path, { start: args.start === true });
      if (outcome.error) return reply(outcome);
      if (args.start === true) await rojo.waitRunning(rojo.find(outcome.project.id).project, clampSeconds(args.wait_seconds, 20, 0, 60) * 1000);
      return reply({ ok: true, action, existing: Boolean(outcome.existing), project: rojo.publicProject(rojo.find(outcome.project.id).project) });
    }
    const found = rojo.find(args.project);
    if (found.error) return reply(found);
    const project = found.project;
    if (action === "remove") {
      await rojo.remove(project);
      return reply({ ok: true, action, removed: project.id, name: project.name });
    }
    if (action === "stop") {
      await rojo.stop(project);
      return reply({ ok: true, action, project: rojo.publicProject(project) });
    }
    if (action === "start" || action === "restart") {
      if (action === "start") rojo.setRunning(project, true);
      else await rojo.restart(project);
      const running = await rojo.waitRunning(project, clampSeconds(args.wait_seconds, 20, 0, 60) * 1000);
      const value = { ok: running, action, project: rojo.publicProject(project) };
      if (!running) value.error = `${project.name} is ${project.state}${project.detail ? `: ${project.detail}` : ""}. Recent log: ${rojo.logLines(project, 8).join(" | ")}`;
      return reply(value, !running);
    }
    return reply({ error: `Unknown action '${action}'. Use add, remove, start, stop or restart.` });
  }

  async function toolConnect(args) {
    const action = args.action || "connect";
    if (!["connect", "disconnect", "status"].includes(action)) return reply({ error: `Unknown action '${action}'. Use connect, disconnect or status.` });
    const target = studio.parseTargetStudioId(args.target_studio_id);
    if (target.problem) return reply({ error: target.problem });
    if (!rojoMachines().includes(target.machine)) {
      return reply({ error: `Rojo is only available on ${machineList()}; '${target.machine}' is a remote machine without Rojo. Pick a Studio on ${machineList()} from list_roblox_studios.` });
    }
    let project = null;
    if (action === "connect") {
      const found = rojo.find(args.project);
      if (found.error) return reply(found);
      project = found.project;
    }
    const timeout = clampSeconds(args.timeout_seconds, 45, 5, 90);
    const outcome = await studio.runLuauReport(target, LUAU_CONNECT, {
      ACTION: luauString(action),
      PROJECT: luauString(project?.id || ""),
      TIMEOUT: String(timeout),
      NEEDED: String(AUTO_ACCEPT_VERSION),
    }, "ROJO_ERROR:", "Edit", { timeoutMs: (timeout + 20) * 1000 });
    if (outcome.error) return reply({ error: outcome.error, target_studio_id: target.fullId, ...(project ? { project: rojo.publicProject(project) } : {}) });
    const report = outcome.report;
    if (action === "connect") log({ type: "rojo", message: `${target.fullId} connected to ${project.name} (port ${project.port})` });
    const value = { ok: true, action, target_studio_id: target.fullId, ...report, ...(project ? { project: rojo.publicProject(project) } : {}) };
    return reply(value);
  }

  async function handleTool(name, args = {}) {
    if (name === "rojo_projects") return reply({ ...rojo.summary(), machines: rojoMachines(), projects: rojo.list() });
    if (name === "rojo_project") return toolProject(args);
    if (name === "rojo_connect") return toolConnect(args);
    throw new Error(`Unknown Rojo tool '${name}'.`);
  }

  return { get TOOLS() { return tools(); }, toolNames, handleTool, machines: rojoMachines };
}

export const _test = { LUAU_CONNECT, fillLuau };
