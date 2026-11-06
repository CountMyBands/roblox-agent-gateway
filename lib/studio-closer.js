// close_studio: an agent closes a Studio window, on any machine. It also
// closes test copies (lib/test-copies.js), which is all close_test_copy used
// to do; that name stays as a hidden alias limited to test copies.
//
// Closing ends the Studio process (place-hosts.js stopStudio): Studio cannot
// be asked to close and save from outside, and a polite close would leave a
// "Save changes?" dialog that nobody at the machine may answer. So whatever
// the window has not saved is gone. Before ending a real place the gateway
// checks the following, in this order:
//   1. who opened it. By default only windows the gateway launched itself
//      (open_place or open_test_copy). Any other window, such as the user's
//      own Studio or one opened by hand, needs user_studio: true, which an
//      agent passes only when the user asked it to close that window.
//   2. a playtest. A window in Play mode, or one an agent holds a playtest
//      turn on, is never closed: stop the playtest first.
//   3. unsaved work, read from the Studio itself (LUAU_EDIT_STATE) and
//      compared with the undo step it had when it first connected (the
//      launch record's undoBaseline; see assessUnsaved for why):
//      - no undo step newer than that: nothing was edited since the place
//        opened, so nothing can be lost;
//      - edits in a Team Create session: Team Create sends edits to Roblox
//        as they are made, so closing loses none of them (only uncommitted
//        script drafts, in the old Drafts mode);
//      - edits anywhere else, undo history in a window with no baseline
//        (one the gateway did not launch), or a Studio that cannot be
//        asked: refused unless discard_unsaved: true, which an agent passes
//        only when the user said to throw the changes away.
// Every answer says which of these held (unsaved_work), so nobody has to
// guess whether something was lost.
//
// A closed window's launch record is marked "closed" (place-launcher.js
// markClosed), so open_place opens the place again without a cooldown and
// never hands back the dead window's target_studio_id.

// Run in the Studio's Edit datamodel. ChangeHistoryService has undo history
// once anything was changed in this window (a read-only execute_luau adds
// none). In Edit mode, Players lists the editors only in a Team Create session.
export const LUAU_EDIT_STATE = String.raw`--[[gateway:edit-state]]
local HttpService = game:GetService("HttpService")
local okUndo, canUndo, lastChange = pcall(function() return game:GetService("ChangeHistoryService"):GetCanUndo() end)
local okPlayers, editors = pcall(function() return #game:GetService("Players"):GetPlayers() end)
return HttpService:JSONEncode({
	undoKnown = okUndo,
	edited = okUndo and canUndo == true,
	lastChange = (okUndo and canUndo == true and typeof(lastChange) == "string") and lastChange or nil,
	editors = okPlayers and editors or -1,
})
`;

const describe = (unsaved) => ({
  none: "Nothing was edited in this window since it opened (Studio's undo history had nothing newer than when it opened), so nothing was lost.",
  team_create: "Edits were made in this window, but it is a Team Create session, which sends edits to Roblox as they are made, so closing it lost none of them (only uncommitted script drafts, in the old Drafts mode, would be).",
  discarded: "Unsaved changes in this window, if it had any, were thrown away (discard_unsaved: true).",
  test_copy: "A test copy: everything done in it was thrown away, as it always is.",
})[unsaved];

// The window's last undo step from LUAU_EDIT_STATE: "" for none, null when
// it could not be read.
export function undoStep(read) {
  if (!read || read.error || read.report?.undoKnown !== true) return null;
  return read.report.edited ? String(read.report.lastChange ?? "") : "";
}

// What the Studio's edit state says about unsaved work: "none",
// "team_create", "edited" (would be lost) or "unknown" (could not tell), with
// why. baseline: the window's last undo step from before anything was edited
// in it (launch record's undoBaseline), or null when the gateway has none.
// Studio's own load-time changes and the gateway's housekeeping (its relay
// check flips HttpEnabled and back) leave undo steps in every window, so
// undo history alone does not mean anyone edited it; a step newer than the
// baseline does.
export function assessUnsaved(read, baseline = null) {
  if (!read || read.error) return { unsaved: "unknown", why: `the gateway could not ask the Studio whether it has unsaved changes (${read?.error || "no answer"})` };
  const report = read.report || {};
  const step = undoStep(read);
  if (step === null) return { unsaved: "unknown", why: "the Studio could not say whether anything was edited (its undo history could not be read)" };
  if (step === "" || (baseline !== null && step === baseline)) return { unsaved: "none" };
  const last = report.lastChange ? ` (last change: '${report.lastChange}')` : "";
  if (Number(report.editors) > 0) return { unsaved: "team_create", lastChange: report.lastChange || null, why: `edits were made${last}, in a Team Create session` };
  if (baseline === null) return { unsaved: "unknown", lastChange: report.lastChange || null, why: `the window has undo history${last}, it is not a Team Create session, and the gateway has no record of its undo history from when it opened (it keeps one only for windows it launched), so it cannot tell whether that history is unsaved edits` };
  return { unsaved: "edited", lastChange: report.lastChange || null, why: `edits were made in this window since it opened${last} and it is not a Team Create session, so anything not saved or published is lost when it closes` };
}

// studio: the gateway - parseTargetStudioId(id), studioState(fullId),
//   editState(fullId) -> { report } | { error }, playtestHolder(fullId),
//   identityOf(fullId) -> { placeId, file, names }.
// launcher: place-launcher.js (openedAs, markClosed).
// testCopies: test-copies.js (testCopyOf, closeCopy), optional.
// hostFor(machine) -> { host } | { problem } (place-hosts.js).
// claimsProcess(identity, proc): whether a process holds that Studio's place
// (studio-identity.js).
export function createStudioCloser({ studio, launcher, testCopies = null, hostFor, claimsProcess, log = () => {} }) {
  const reply = (value) => ({ content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value, isError: !value.ok });
  const refuse = (id, reason, error, extra = {}) => reply({ ok: false, status: "refused", reason, target_studio_id: id, closed: false, error, ...extra });

  async function closeTestCopy(id) {
    // closeCopy marks the launch record closed itself (the unused-copy sweep uses it too).
    const result = (await testCopies.closeCopy(id, "close_studio")).structuredContent;
    return reply({ ...result, kind: "test_copy", ...(result.ok ? { unsaved_work: "test_copy", unsaved_note: describe("test_copy") } : {}) });
  }

  // The process showing this Studio. One the gateway launched is its recorded
  // pid, provided the OS has not given that number to a younger process and
  // the process does not name another place. Otherwise it is the one process
  // whose place matches what is known about the Studio; for a window the
  // gateway launched, only while the Studio still answers (alive), so a
  // window that is gone never leads to another window of the same place.
  function findProcess(procs, id, opened, alive) {
    if (opened?.launched && opened.pid) {
      const proc = procs.find((p) => p.pid === opened.pid);
      const tooYoung = proc && proc.age != null && opened.launchedAt && proc.age * 1000 < Date.now() - opened.launchedAt - 60_000;
      const otherPlace = proc && ((opened.place?.place_id && proc.placeId && proc.placeId !== opened.place.place_id)
        || (opened.place?.file && proc.file && String(proc.file).replace(/\\/g, "/").toLowerCase() !== String(opened.place.file).replace(/\\/g, "/").toLowerCase()));
      if (proc && !tooYoung && !otherPlace) return { proc };
    }
    if (opened?.launched && !alive) return { gone: true };
    const identity = studio.identityOf(id);
    const matches = procs.filter((p) => claimsProcess(identity, p));
    if (matches.length === 1) return { proc: matches[0] };
    if (!matches.length) return opened?.launched ? { gone: true } : { problem: `no Studio process on that machine shows this window's place${identity.placeId ? ` (place ${identity.placeId})` : identity.file ? ` ('${identity.file}')` : ""}` };
    return { problem: `${matches.length} Studio processes on that machine show this window's place (pids ${matches.map((p) => p.pid).join(", ")}), so the gateway cannot tell which one is this window` };
  }

  async function toolClose(args = {}) {
    const target = studio.parseTargetStudioId(args.target_studio_id);
    if (target.problem) return reply({ ok: false, status: "refused", reason: "bad_target", closed: false, error: target.problem });
    const id = target.fullId;
    if (testCopies?.testCopyOf(id)) return closeTestCopy(id);

    // 1. Who opened it.
    const opened = launcher.openedAs(id);
    const ours = Boolean(opened?.launched);
    if (!ours && args.user_studio !== true) {
      return refuse(id, "not_opened_by_gateway", `'${id}' was not opened by the gateway (it is the user's own Studio, or one opened by hand), so close_studio leaves it alone. Pass user_studio: true only if the user asked you to close this window; otherwise leave it open.`);
    }

    // 2. A playtest.
    const holder = studio.playtestHolder(id);
    if (holder && (holder.state === "playing" || holder.state === "granted")) {
      return refuse(id, "playtest_running", `An agent${holder.label ? ` (${holder.label})` : ""} holds a playtest turn on '${id}' (${holder.state}). Do not close it under them: if that is you, stop play (start_stop_play is_start: false) and release your ticket first.`);
    }
    const state = await studio.studioState(id).catch(() => null);
    if (state && state.mode !== "Edit") {
      return refuse(id, "playtest_running", `'${id}' is in ${state.mode} mode: a playtest is running. Stop it first (start_stop_play is_start: false) if you started it; if the user is playtesting, leave the window open.`);
    }

    // 3. Unsaved work.
    const assessed = assessUnsaved(
      state ? await studio.editState(id).catch((e) => ({ error: e.message })) : { error: "its mode could not be read (it may be unresponsive or not connected)" },
      ours ? opened.undoBaseline ?? null : null,
    );
    const risky = assessed.unsaved === "edited" || assessed.unsaved === "unknown";
    if (risky && args.discard_unsaved !== true) {
      return refuse(id, "unsaved_changes", `Not closed: ${assessed.why}. Closing ends the Studio process without saving. Ask the user to save or publish it (or to close it themselves). Pass discard_unsaved: true only if the user said to throw the changes away.`, { unsaved_work: assessed.unsaved, ...(assessed.lastChange ? { last_change: assessed.lastChange } : {}) });
    }

    const reach = hostFor(target.machine);
    if (reach.problem) return reply({ ok: false, status: "failed", target_studio_id: id, closed: false, error: reach.problem });
    let procs;
    try { procs = await reach.host.listStudioProcesses(); }
    catch (e) { return reply({ ok: false, status: "failed", target_studio_id: id, closed: false, error: `Could not list the Studios on '${target.machine}': ${e.message}` }); }
    const found = findProcess(procs, id, opened, Boolean(state));
    if (found.problem) return reply({ ok: false, status: "failed", target_studio_id: id, closed: false, error: `Could not find the Studio process for '${id}': ${found.problem}. Ask the user to close that window.` });
    if (found.gone) {
      launcher.markClosed?.(id, "found already closed by close_studio");
      return reply({ ok: true, target_studio_id: id, closed: false, opened_by_gateway: ours, message: "That Studio window is already closed." });
    }
    const { proc } = found;
    try { await reach.host.stopStudio(proc.pid); }
    catch (e) { return reply({ ok: false, status: "failed", target_studio_id: id, closed: false, error: `Could not close the Studio (pid ${proc.pid}) on '${target.machine}': ${e.message}` }); }
    const unsaved = risky ? "discarded" : assessed.unsaved;
    launcher.markClosed?.(id, `closed by close_studio (unsaved work: ${unsaved})`);
    log({ type: "close-studio", backend: target.machine, targetStudioId: id, message: `closed pid ${proc.pid}${proc.placeId ? ` (place ${proc.placeId})` : proc.file ? ` (${String(proc.file).split(/[\\/]/).pop()})` : ""}; ${ours ? "opened by the gateway" : "the user's own (user_studio)"}; unsaved work: ${unsaved}${assessed.why ? ` - ${assessed.why}` : ""}` });
    return reply({
      ok: true,
      target_studio_id: id,
      closed: true,
      pid: proc.pid,
      opened_by_gateway: ours,
      unsaved_work: unsaved,
      unsaved_note: unsaved === "discarded" ? `${describe("discarded")} Why it was risky: ${assessed.why}.` : describe(unsaved),
      ...(assessed.lastChange ? { last_change: assessed.lastChange } : {}),
      message: "Closed. To work in that place again, open it with open_place.",
    });
  }

  // close_test_copy, from before close_studio: test copies only.
  async function toolCloseTestCopy(args = {}) {
    const id = String(args.target_studio_id || "").trim();
    if (!testCopies?.testCopyOf(id)) return refuse(id, "not_a_test_copy", `'${id}' is not a test copy the gateway opened. close_test_copy is now close_studio; use close_studio, which closes other windows only under its own checks.`);
    return closeTestCopy(id);
  }

  const TOOLS = [{
    name: "close_studio",
    description: "Close a Studio window on any machine: your test copy as soon as you are done with it (everything done in it is thrown away), or a place you opened with open_place once you no longer need it. Closing ends the Studio process; nothing is saved. Refused while a playtest runs there, for windows the gateway did not open (the user's own) unless user_studio: true, and when the window has edits that may not be saved unless discard_unsaved: true. Pass either flag only when the user asked for it. unsaved_work in the answer says what was lost, if anything.",
    inputSchema: {
      type: "object",
      properties: {
        target_studio_id: { type: "string", description: "The window's target_studio_id, from open_test_copy, open_place or list_roblox_studios." },
        user_studio: { type: "boolean", description: "Allow closing a window the gateway did not open (the user's own Studio). Only when the user asked you to close it." },
        discard_unsaved: { type: "boolean", description: "Close even if the window may have unsaved edits, throwing them away. Only when the user said to." },
      },
      required: ["target_studio_id"],
      additionalProperties: false,
    },
  }];
  const toolNames = new Set(TOOLS.map((tool) => tool.name));
  // Called, never listed: agents that still know the old name.
  const aliases = new Set(["close_test_copy"]);

  async function handleTool(name, args) {
    if (name === "close_studio") return toolClose(args);
    if (name === "close_test_copy") return toolCloseTestCopy(args);
    throw new Error(`Unknown close tool '${name}'.`);
  }

  return { TOOLS, toolNames, aliases, handleTool };
}
