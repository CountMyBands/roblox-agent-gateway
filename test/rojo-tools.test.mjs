import assert from "node:assert/strict";
import test from "node:test";
import { createRojoTools } from "../lib/rojo-tools.js";

// Rojo runs on the hub PC only: the tools name its machine and refuse every
// other machine's Studios, whatever the action.
test("Rojo is offered and used only on the hub PC's machine", async () => {
  const machines = { win: { remote: false }, agent: { remote: true }, laptop: { remote: true } };
  let luauCalls = 0;
  const studio = {
    rojoMachines: () => Object.keys(machines).filter((name) => !machines[name].remote),
    parseTargetStudioId: (id) => {
      const machine = String(id).split(":")[0];
      return machines[machine] ? { machine, fullId: id, rt: { config: { name: machine } } } : { problem: `unknown machine '${machine}'` };
    },
    runLuauReport: async () => { luauCalls++; return { report: { status: "NotConnected" } }; },
  };
  const rojo = { summary: () => ({ running: 0 }), list: () => [], find: () => ({ project: { id: "p", name: "Game", port: 34900 } }), publicProject: (p) => p };
  const tools = createRojoTools({ rojo, studio });

  const byName = Object.fromEntries(tools.TOOLS.map((tool) => [tool.name, tool]));
  for (const name of ["rojo_projects", "rojo_connect"]) {
    assert.match(byName[name].description, /machine 'win'/, `${name} names the Rojo machine`);
    assert.doesNotMatch(byName[name].description, /'agent'|'laptop'/);
  }
  assert.match(byName.rojo_connect.inputSchema.properties.target_studio_id.description, /'win:<id>'/);

  const listed = (await tools.handleTool("rojo_projects")).structuredContent;
  assert.deepEqual(listed.machines, ["win"]);

  for (const action of ["connect", "status", "disconnect"]) {
    const result = await tools.handleTool("rojo_connect", { target_studio_id: "agent:abc", project: "Game", action });
    assert.equal(result.isError, true);
    assert.match(result.structuredContent.error, /only available on 'win'; 'agent' is a remote machine without Rojo/);
  }
  assert.equal(luauCalls, 0, "nothing runs in a remote Studio");

  const local = await tools.handleTool("rojo_connect", { target_studio_id: "win:abc", action: "status" });
  assert.equal(local.isError, false);
  assert.equal(luauCalls, 1);
});
