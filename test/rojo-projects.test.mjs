import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import express from "express";
import { createRojoProjects } from "../lib/rojo-projects.js";

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake-rojo.mjs");

function freePort() {
  return new Promise((resolve) => {
    const server = net.createServer().listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolve(port)); });
  });
}

function project(dir, file, name) {
  fs.mkdirSync(dir, { recursive: true });
  const full = path.join(dir, file);
  fs.writeFileSync(full, JSON.stringify({ name, tree: { $className: "DataModel" } }));
  return full;
}

async function setup(t, extra = {}) {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rag-rojo-"));
  const portStart = await freePort();
  const rojo = createRojoProjects({
    dataRoot,
    rojoCommand: process.execPath,
    spawnRojo: (command, args, options) => spawn(command, [FAKE, ...args], options),
    isRojo: async () => true,
    config: { portStart, pollMs: 100, ...extra.config },
    ...extra,
  });
  t.after(async () => { await rojo.shutdown({ quit: true }); fs.rmSync(dataRoot, { recursive: true, force: true }); });
  return { rojo, dataRoot, portStart };
}

test("adds a project, keeps its port and serves it", async (t) => {
  const { rojo, dataRoot, portStart } = await setup(t);
  await rojo.start();
  const file = project(path.join(dataRoot, "Game"), "default.project.json", "Sprint Game");
  const added = rojo.add(file);
  assert.equal(added.project.port, portStart);
  assert.equal(added.project.label, "Game/Sprint Game");
  assert.equal(rojo.add(file).existing, true, "the same file is not added twice");

  const found = rojo.find("game/sprint game");
  assert.equal(found.project.id, added.project.id, "labels match regardless of case and slashes");
  assert.equal(rojo.find("default").project?.id, added.project.id, "so does the project file's own name");
  assert.equal(rojo.find("Game/default").project?.id, added.project.id);
  assert.equal(rojo.find("Sprint-Game").project?.id, added.project.id, "looser spellings: hyphens, spaces and case ignored");
  assert.equal(rojo.find("sprintgame").project?.id, added.project.id);
  assert.equal(rojo.find("GAME").project?.id, added.project.id, "and the project's folder alone");
  assert.match(rojo.find("Sprint Gamez").error, /No Rojo project matches/);
  rojo.setRunning(found.project, true);
  assert.equal(await rojo.waitRunning(found.project, 10_000), true);
  assert.equal(rojo.publicProject(found.project).server.projectName, "Sprint Game");

  await rojo.stop(found.project);
  assert.equal(found.project.state, "stopped");
  const saved = JSON.parse(fs.readFileSync(rojo.configPath, "utf8"));
  assert.equal(saved.projects[0].port, portStart);
  assert.equal(saved.projects[0].desiredRunning, false);
});

test("a restart adopts running servers instead of stopping them", async (t) => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rag-rojo-"));
  const portStart = await freePort();
  const options = {
    dataRoot,
    rojoCommand: process.execPath,
    spawnRojo: (command, args, opts) => spawn(command, [FAKE, ...args], opts),
    isRojo: async () => true,
    config: { portStart, pollMs: 100 },
  };
  const first = createRojoProjects(options);
  await first.start();
  const { project: added } = first.add(project(path.join(dataRoot, "A"), "default.project.json", "A"), { start: true });
  const runtime = first.find(added.id).project;
  assert.equal(await first.waitRunning(runtime, 10_000), true);
  const pid = runtime.pid;
  await first.shutdown({ quit: false });

  const second = createRojoProjects(options);
  t.after(async () => { await second.shutdown({ quit: true }); fs.rmSync(dataRoot, { recursive: true, force: true }); });
  await second.start();
  const adopted = second.find(added.id).project;
  assert.equal(adopted.pid, pid, "the same server process is kept");
  assert.equal(adopted.state, "running");
});

test("a crashing project reports why and backs off", async (t) => {
  const { rojo, dataRoot } = await setup(t);
  await rojo.start();
  const { project: added } = rojo.add(project(path.join(dataRoot, "Bad"), "default.project.json", "crash"), { start: true });
  const runtime = rojo.find(added.id).project;
  assert.equal(await rojo.waitRunning(runtime, 3_000), false);
  assert.equal(runtime.state, "error");
  assert.match(runtime.detail, /the project is broken/);
  await rojo.stop(runtime);
});

test("the plugin API lists projects the way Rojo Multiplex did", async (t) => {
  const { rojo, dataRoot } = await setup(t);
  await rojo.start();
  rojo.add(project(path.join(dataRoot, "Game"), "default.project.json", "Game"));
  const app = express();
  app.use("/api", rojo.router);
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await new Promise((r) => server.once("listening", r));
  const body = await (await fetch(`http://127.0.0.1:${server.address().port}/api/projects`)).json();
  assert.equal(body.version, 1);
  assert.deepEqual(Object.keys(body.projects[0]).filter((k) => ["id", "name", "folderPath", "projectPath", "host", "port", "state"].includes(k)).sort(), ["folderPath", "host", "id", "name", "port", "projectPath", "state"]);
  assert.equal(body.projects[0].host, "localhost");
  const start = await fetch(`http://127.0.0.1:${server.address().port}/api/projects/${body.projects[0].id}/start`, { method: "POST" });
  assert.equal(start.status, 200);
  assert.equal(await rojo.waitRunning(rojo.find(body.projects[0].id).project, 10_000), true);
});

test("reads Rojo 7.7's MessagePack server info", async () => {
  const { decodeMsgpack } = await import("../lib/rojo-projects.js");
  // A real GET /api/rojo answer from Rojo 7.7.1 (protocol 5).
  const info = decodeMsgpack(Buffer.from("89a973657373696f6e4964d92433336336336631632d383863392d343230302d623336642d346264663661653465373962ad73657276657256657273696f6ea5372e372e31af70726f746f636f6c56657273696f6e05ab70726f6a6563744e616d65aa53706565642047616d65b06578706563746564506c61636549647391cf00007aecac4d04beb2756e6578706563746564506c616365496473c0a667616d654964c0a7706c6163654964c0ae726f6f74496e7374616e63654964d9206536643062383937636532636164636439326461343762353833393035373032", "hex"));
  assert.equal(info.serverVersion, "7.7.1");
  assert.equal(info.protocolVersion, 5);
  assert.equal(info.projectName, "Sprint Game");
  assert.deepEqual(info.expectedPlaceIds, [100000000000034]);
  assert.equal(info.unexpectedPlaceIds, null);
});

test("reports each project's servePlaceIds, following edits to the file", async (t) => {
  const { rojo, dataRoot } = await setup(t);
  await rojo.start();
  const dir = path.join(dataRoot, "Placed");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "default.project.json");
  fs.writeFileSync(file, JSON.stringify({ name: "Placed", servePlaceIds: [123, "456", -1, "x"], tree: { $className: "DataModel" } }));
  const added = rojo.add(file);
  assert.deepEqual(added.project.placeIds, [123, 456], "numbers and numeric strings, nothing else");

  fs.writeFileSync(file, JSON.stringify({ name: "Placed", servePlaceIds: [789], tree: { $className: "DataModel" } }));
  fs.utimesSync(file, new Date(), new Date(Date.now() + 5_000));
  assert.deepEqual(rojo.list()[0].placeIds, [789]);

  const bare = rojo.add(project(path.join(dataRoot, "Bare"), "default.project.json", "Bare"));
  assert.equal(bare.project.placeIds, null, "a project without servePlaceIds names no places");
});
