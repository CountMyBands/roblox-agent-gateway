# Every PC is a full gateway

The goal (the user, 2027-01-01): an agent on any PC calls the gateway on its own PC and can do there what an agent on the
hub does, and can call every other PC the same way, the hub included. Only the hub controls what each PC may do. Nothing
else separates them.

This file is the list of what is still missing and the design to get there. `test/every-pc.test.mjs` fails when a tool is
not on the list.

## How it is today

An agent on a paired PC calls `http://127.0.0.1:4747/mcp` there. Its app passes each call over the device link, and the hub
runs it. So every tool answers, but:

1. **A path is the caller's** (`src/core/callerFiles.js`, step 1): files of the PC the agent runs on, and results land there. So are
   its projects and worktrees (step 2), which a test copy on any machine gets its code from.
2. **Permissions cover the dashboard, not agents.** The switches on a machine's Settings page (`DEVICES_PERMISSIONS`) decide
   what its dashboard may do. Of the agents' tools only the Blender ones look at them.
3. **Nothing works without the hub,** not even on the caller's own PC.

## The list

*Same*: already the same from every PC, through the hub. *Files*: needs step 1. *Hub*: stays with
the hub on purpose. Everything needs step 3 to work while the hub is away.

| Tool | From another PC today | What it takes |
|---|---|---|
| `list_roblox_studios`, `get_studio_state`, `list_place` | Same | |
| `close_place`, `close_studio`, `save_place` | Same; a person's window on another machine only with **Can control Studio windows** | |
| `search_game_tree`, `inspect_instance`, `script_read`, `script_search`, `script_grep`, `multi_edit`, `execute_luau`, `get_console_output` | Same | |
| `start_stop_play`, `wait_for_playtest`, `user_mouse_input`, `user_keyboard_input`, `character_navigation`, `set_emulated_device` | Same | |
| `list_plugin_guis`, `list_plugin_actions`, `open_plugin`, `wait_job_finished` | Same | |
| `get_best_practices`, `http_get`, `list_roblox_skills`, `get_roblox_skill`, `create_skill`, `edit_skill`, `submit_feedback` | Same | |
| `search_asset`, `insert_asset`, `get_permissions`, `request_permission_change`, `asset_context`, `asset_request_status`, `cancel_asset_request` | Same | |
| `copy_instance`, `paste_instance` | Same | |
| `open_place` | Same: `file` is on the machine named | Files: a file on the caller's PC may open on another one |
| `capture_plugin_gui`, `screen_capture`, `machine_screenshot`, `video_capture` | Same: the saved file is on the caller's PC | |
| `save_image` | Same | |
| `store_image`, `generate_animation_from_video` | The path is read on the target Studio's machine | Files: the caller's file is sent there first |
| `open_cloud_invoke` | Same: files are refused from every PC | |
| `insert_instance`, `search_place_file` | Same | |
| `upload_images`, `upload_audios`, `upload_meshes`, `upload_game_passes`, `upload_products`, `update_game_passes`, `update_products`, `upload_badges`, `update_badges` | Same. Every upload still waits for approval | |
| `upload_animations` | Same: taken from a Studio | |
| `open_test_copy`, `sync_test_copy` | Same: `place_file`, and a `project` of any machine | |
| `run_playtest`, `playtest_result` | Same: reports, clips and `place_file`, and a `project`, `source_dir` and `staged_dir` on the caller's PC | |
| `run_blender`, `blender_result`, `open_blender`, `use_blender` | Same | |
| `rojo_projects` | Same: every machine's projects | |
| `rojo_connect` | Same, with **Can manage Rojo projects** | |
| `rojo_project` | With **Can manage Rojo projects**; `add` takes a path on the caller's PC, once **Machine may host Rojo projects** is Yes for it | |
| `list_devices`, `gateway_status`, `report_gateway_problem` | Same | |
| `save_instances` | Same: the folder is on the caller's PC | |
| `generate_animation`, `generate_avatar`, `generate_material`, `generate_mesh`, `generate_procedural_model`, `generate_scene`, `generate_texture`, `auto_setup_avatar`, `segment_mesh`, `subagent` | Same (off unless the user turns them on) | |
| `upload_models`, `upload_videos` | Same (off unless the user turns them on) | |
| `gateway_restart` | Same for its own machine; another one with **Can manage machines** | |
| `agent_access`, `machine_check`, `machine_fix`, `machine_command`, `machine_restart` | Same: a person gives each agent its powers and machines on the hub's dashboard, apart from the device switches | |
| `settings_list`, `settings_get` | Same | |
| `settings_update`, `settings_revert`, `machine_rename`, `gateway_setup`, `set_key` | Only with the matching permission (docs/DEVICES.md, Permissions) | Stays so: the hub gives permissions |

## The design

### A path is the caller's

- `C:/art/shop.png` is on the PC of the agent that wrote it. `studio_mac:/art/shop.png` is on that machine, in the same
  form as a Studio id. The hub's agents see no change.
- The hub asks the caller's app for the file over the device link (`files.*`, `docs/DEVICES.md`), in pieces. What is written
  there is checked by hash before it takes its name.
- Every result says which PC each path is on. A path that used to mean the hub's disk never quietly opens another file with the
  same name on the caller's PC: the answer, or the refusal, names the PC that was looked at.
- Who the caller is comes from its link, never from an argument.
- An app opens only what a call of its own agents names, or what is under a folder that call names, and only while that call runs.
  It decides by the real path, so a link leads nowhere else. The app's own data folder, where its pairing is, is never served.
- The app reads off its main thread. On a Mac a first read of Documents, Desktop or Downloads waits for a person to click Allow:
  the link and every other call go on, and the agent is told what it waits for.
- Folder settings, such as the folders `save_image` may write to, count on the PC whose disk it is.
- Files go in pieces, never whole in memory. Results are written to the caller's PC and follow the same deletion settings there
  as the hub's copies.
- A file used on another PC is in Activity: who, which PC, which path.
- **An older app has no `files.*`:** a path from it is refused with "update the app on this PC". It never falls back to the
  hub's disk.

### What runs where

| On the PC itself | Between two PCs | On the hub only |
|---|---|---|
| its Studios and test copies, and who gets a place there | a call for another PC's Studio, project, Blender or file | pairing and permissions |
| its Rojo servers and checkouts, freezing their code | the bytes of copies, files and places | upload approval, screening, keys |
| its files, Blender and results | a place for a run, asked from the PC that has it | the one playtest line, settings, updates, the whole history |

- Each PC's app runs the same gateway code as the hub, as a member: its own machine, no keys, settings read-only from the
  hub. Its agents' calls go to it first. What is for this PC runs here, the rest goes to the PC it names.
- Each PC owns the truth about its own Studios, copies and places, and only it gives a place there. So there is never a second,
  older version of it.
- There is one playtest line, on the hub, because a run from any PC may go to any machine. The hub asks a PC for a place, and a
  given place lasts until that copy is closed.
- Calls between PCs go through the hub, which checks the permission each time. Their bytes go through it too, in pieces that don't stay
  there. A direct way between two PCs comes only if measuring shows that it is needed.
- Places are downloaded with a key only the hub has: it downloads and sends the file. A key never leaves the hub.

### Permissions

- The hub keeps them and sends each PC its own sheet: what it may do on itself and on which others. A new one goes out at
  once when something changes, and the PC answers that it has it.
- The PC that is asked to do something checks too, not only the one that asks. Taking a permission away works at once for
  everything that involves another PC, even when the PC that lost it is away.
- A PC can never change its sheet. An unpaired PC's sheet is refused everywhere, and its app drops it when it next
  reaches the hub.
- Agents' calls are checked by the same switches as that PC's dashboard (`src/core/deviceSwitches.js`). A refusal names the switch
  and says it is changed on the hub.
- **Reading another PC's files needs no permission** (the user, 2027-01-01). The hub can turn it off for a pair of PCs, which also stops a
  file that is on its way, and the PC that has the file is not asked. **Writing** there is behind **Can write files on other machines**, off
  at first. Files on the caller's own PC work without either. The hub's disk counts as another machine's.

### Files with sign-ins

The PC that has the file decides, before the first byte leaves it (`src/devices/closedPlaces.js`). The hub does the same for its own disk.
One of these is enough to refuse, and the refusal names the file and the reason, never what was found:

1. **Kind.** A tool that takes places, models, pictures, sounds or meshes opens only those (`DEVICES_SHARE_KINDS` and the upload limits).
2. **Place.** Where programs keep their own data: `AppData`, `ProgramData` and `Windows`, or `Library` and the system folders on a Mac, and
   everything in a home folder whose name starts with a dot. Let through there: the temp folder, checkouts and worktrees of projects
   registered in the gateway, and **Folders other PCs may read anyway**. For a project's code also those of the repos that a registered
   project's own folder links to, as a worktree of them often stands beside the project's. A home folder, or `.config` itself, that
   somebody keeps in git opens nothing. The gateway's own data folder is always closed, but for its saved pictures, clips and reports on
   the hub.
3. **Name,** anywhere: `.env`, key files, `credentials`, `.git`, `.ssh` and the like (`DEVICES_SHARE_CLOSED_NAMES`). Scripts, pictures, sounds and
   models are not judged by their name.
4. **Content.** The whole file is looked through for known forms of keys and tokens (`DEVICES_SHARE_SIGN_IN_FORMS`), but not place and model
   files. What can't be looked through is refused.

Checks 3 and 4 count inside what check 2 lets through. What is compared is the path the system really opens, without upper and lower case
on Windows and a Mac; network paths, device paths and a stream name after a file name are refused.

**A project's code** for an agent on another PC comes only from the project's checkout and the repos that the project on that disk links
to already, whatever a branch or a `staged_dir` maps (`src/features/scripted/reach.js`), and checks 2 and 3 count for it. **Can't read files
on** counts for it too: with the pair off, such a run is refused. It does not count for `open_test_copy` and `sync_test_copy` without `ref`,
which sync a project into the copy as its live Rojo server has it, and not for the tests that `harness: true` writes in. Checks 2 and 3 also count for writing, where nothing is let through by a setting.

It stops mistakes and the usual places. It can't catch:

- a Blender script: it runs as the person signed in there. **Can open Blender** and **Can run Blender on other machines** limit that;
- a file with a second name elsewhere (a hard link), unless check 3 or 4 knows it;
- a sign-in in a form that is not on the list, inside a zip or a compressed file, in a place or model file, or in a project's code;
- a file that an agent on that PC copies and renames itself, unless check 4 knows its form.

### While the hub is away

A PC goes on working on itself with the last sheet it got. This is safe for its files, projects, Studios, test copies and
Blender: whoever runs an agent there could do all that by hand. These wait for the hub, and say so: calls to other PCs,
uploads and publishing, place downloads, and changes to settings. It keeps a line for its own agents on its own machine only. When the hub is
back, its open copies count at once, what still waits joins the one line with the time it was asked, and what happened meanwhile
goes into the hub's history.

## The steps

Each ships alone. The hub looks at what an app says it can do (`capabilities`), so a PC on an older version keeps working
as it does today, except for the refused paths above.

1. **Own files,** in two parts: first the apps learn `files.*` and nothing changes for agents; then paths mean the caller's PC,
   results land there, and the new switch counts. Apps update after the hub, so in one part its agents would lose their paths meanwhile.
2. **Own projects and test copies.** `rojo_project add` takes a folder on the caller's PC. Its app freezes the code there, and
   `run_playtest`, `open_test_copy` and `sync_test_copy` use it on any machine (`docs/DEVICES.md`, "Code"). The place file a project
   names may be anywhere on that PC's own disks, but only a `.rbxl` or `.rbxlx`, never in the app's data folder, and **Places agents
   can't playtest** there judges its name.
3. **Own gateway.** The app answers its agents itself, for its own PC first. Behind a switch per machine until it has proved itself
   on one. It gets its own design first: how an app drains its agents' work and keeps their connections through an update, which
   versions have to work together, how to go back, and what it costs on the smallest machine. Steps 1 and 2 don't depend on it.
4. **PC to PC.** Calls and bytes as above, all through the hub at first, and reading per pair of PCs. In two parts: first the checks for
   files with sign-ins, for the hub's disk and in every app; then a path with any PC's name before it.

Reading a saved place without opening it (search it, take a piece out) is built for step 1: the file is on the caller's PC and is
read there.

`test/every-pc.test.mjs` runs the same call as the hub and as a paired PC and expects the same result; `test/caller-files.test.mjs` does it
with files, each on its caller's PC. Each step moves its tools on the list to *Same* and adds them there.
