import assert from "node:assert/strict";
import test from "node:test";
import { describeUnknownStudio, formatDuration, identifyStudios, nameUnpublishedStudios, placeFromListedName } from "../lib/studio-identity.js";

const proc = (pid, fields = {}) => ({ pid, age: 120, title: null, file: null, placeId: null, commandLine: "", ...fields });

test("the one process no known Studio claims is the unknown Studio's", () => {
  const studios = [
    { target_studio_id: "mac:healthy", placeId: 1000, names: ["Place11"] },
    { target_studio_id: "mac:stuck" },
  ];
  const identities = identifyStudios(studios, [proc(87086, { placeId: 1000 }), proc(88520, { age: 395011 })]);
  assert.deepEqual(identities.get("mac:stuck"), { pid: 88520, processUptimeSeconds: 395011 });
  assert.equal(identities.has("mac:healthy"), false);
});

test("Windows window titles and file names claim their processes", () => {
  const studios = [
    { target_studio_id: "win:a", names: ["Racing Game"] },
    { target_studio_id: "win:b", file: "Lobby.rbxl" },
    { target_studio_id: "win:stuck" },
  ];
  const identities = identifyStudios(studios, [
    proc(1, { title: "Racing Game - Roblox Studio" }),
    proc(2, { file: "C:\\Places\\Lobby.rbxl" }),
    proc(3, { title: "Roblox Studio" }),
  ]);
  assert.deepEqual(identities.get("win:stuck"), { pid: 3, title: "Roblox Studio", processUptimeSeconds: 120 });
});

test("when elimination leaves several processes, they are reported as candidates, never guessed", () => {
  // The live 2026-10-09 Mac case: the healthy Studio's place is on neither
  // command line, so both processes remain.
  const studios = [
    { target_studio_id: "agent:ac19", placeId: 111111111111111, names: ["Place11"] },
    { target_studio_id: "agent:2499" },
  ];
  const identities = identifyStudios(studios, [proc(87086, { placeId: 22222222222222 }), proc(88520)]);
  assert.deepEqual(identities.get("agent:2499").candidates.map((c) => c.pid), [87086, 88520]);
  assert.equal(identities.get("agent:2499").pid, undefined);
});

test("no process information leaves the Studio unidentified rather than guessing", () => {
  assert.equal(identifyStudios([{ target_studio_id: "m:x" }], null).size, 0);
  assert.equal(identifyStudios([{ target_studio_id: "m:x" }], []).size, 0);
  assert.equal(identifyStudios([{ target_studio_id: "m:x", placeId: 5 }], [proc(9, { placeId: 5 })]).size, 0);
});

test("a name for an unknown Studio is built from what is known and is never just the GUID", () => {
  assert.equal(
    describeUnknownStudio({ unresponsive: true, identity: { pid: 87086, launchPlaceId: 22222222222222, processUptimeSeconds: 398654 }, listedForSeconds: 750 }),
    "Unresponsive Studio (pid 87086 launched for place 22222222222222 up 4d14h, listed for 12m)",
  );
  assert.equal(
    describeUnknownStudio({ unresponsive: false, identity: { candidates: [{ pid: 1, title: "Roblox Studio" }, { pid: 2, file: "/Users/me/Game.rbxl" }] }, listedForSeconds: 5 }),
    'Unidentified Studio (one of: pid 1 "Roblox Studio"; pid 2 Game.rbxl, listed for 5s)',
  );
  assert.equal(describeUnknownStudio({ unresponsive: true }), "Unresponsive Studio");
});

test("an unpublished place is named after its file, found by elimination", () => {
  // The live 2026-10-15 Windows case: the proxy listed the file as "Game".
  const studios = [
    { target_studio_id: "win:obby", names: ["My Obby"] },
    { target_studio_id: "win:tycoon", placeId: 22222222222222 },
    { target_studio_id: "win:local", names: ["Game"], unpublished: true },
  ];
  const processes = [
    proc(3080, { title: "My Obby - Roblox Studio" }),
    proc(43336, { title: "My Tycoon - Roblox Studio", placeId: 22222222222222 }),
    proc(53948, { title: "C:\\Places\\Gunfight Arena.rbxlx - Roblox Studio", file: "C:\\Places\\Gunfight Arena.rbxlx" }),
  ];
  assert.deepEqual([...nameUnpublishedStudios(studios, processes)], [["win:local", "Gunfight Arena.rbxlx"]]);
  // Without a file on the command line, the window title still names it.
  const titled = processes.map((p) => (p.pid === 53948 ? proc(53948, { title: "C:\\Places\\Gunfight Arena.rbxlx - Roblox Studio" }) : p));
  assert.equal(nameUnpublishedStudios(studios, titled).get("win:local"), "Gunfight Arena.rbxlx");
});

test("an unpublished place is never named by a guess", () => {
  const studios = [
    { target_studio_id: "win:a", names: ["Game"], unpublished: true },
    { target_studio_id: "win:b" },
  ];
  // Two processes left, two Studios that could own them.
  assert.equal(nameUnpublishedStudios(studios, [proc(1, { file: "A.rbxl" }), proc(2, { file: "B.rbxl" })]).size, 0);
  // Two unpublished Studios cannot be told apart.
  const both = [{ target_studio_id: "win:a", unpublished: true }, { target_studio_id: "win:b", unpublished: true }];
  assert.equal(nameUnpublishedStudios(both, [proc(1, { file: "A.rbxl" })]).size, 0);
  // A process that names nothing leaves the name alone.
  assert.equal(nameUnpublishedStudios([studios[0]], [proc(1, { title: "Roblox Studio" })]).size, 0);
  assert.equal(nameUnpublishedStudios([studios[0]], null).size, 0);
});

test("helpers: durations and the proxy's own names", () => {
  assert.equal(formatDuration(42), "42s");
  assert.equal(formatDuration(3600 * 3 + 60 * 5), "3h5m");
  assert.equal(formatDuration(86400 * 2), "2d");
  assert.deepEqual(placeFromListedName("Place11 (placeId: 111111111111111)"), { placeId: 111111111111111, file: null });
  assert.deepEqual(placeFromListedName("Lobby.rbxl"), { placeId: null, file: "Lobby.rbxl" });
  assert.deepEqual(placeFromListedName(null), { placeId: null, file: null });
});
