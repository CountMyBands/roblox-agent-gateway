# Every PC is a full gateway

The goal (the user, 2027-01-01): an agent on any PC calls the gateway on its own PC and can do there what an agent on the
hub does, and can call every other PC the same way, the hub included. Only the hub controls what each PC may do. Nothing
else separates them.

This file is the list of what is still missing and the design to get there. `test/every-pc.test.mjs` fails when a tool is
not on the list.

## How it is today

An agent on a paired PC calls `http://127.0.0.1:4747/mcp` there. Its app passes each call over the device link, and the hub
runs it. So every tool answers, but:

1. **A path is on the hub's disk.** The caller's own files cannot be named. An agent on another PC that gives a path reads or
   writes the hub's disk, within the same folder settings as the hub's agents. Only the Blender tools refuse it.
2. **Results land on the hub:** images, clips, reports, Blender's files. Their paths mean nothing on the caller's PC.
3. **Permissions cover the dashboard, not agents.** The switches on a machine's Settings page (`DEVICES_PERMISSIONS`) decide
   what its dashboard may do. Of the agents' tools only the Blender ones look at them.
4. **Nothing works without the hub,** not even on the caller's own PC.

## The list

*Same*: already the same from every PC, through the hub. *Files*: needs step 1. *Projects*: needs step 2. *Hub*: stays with
the hub on purpose. Everything needs step 3 to work while the hub is away.

| Tool | From another PC today | What it takes |
|---|---|---|
| `list_roblox_studios`, `get_studio_state`, `close_place`, `close_studio`, `save_place`, `list_place` | Same | |
| `search_game_tree`, `inspect_instance`, `script_read`, `script_search`, `script_grep`, `multi_edit`, `execute_luau`, `get_console_output` | Same | |
| `start_stop_play`, `wait_for_playtest`, `user_mouse_input`, `user_keyboard_input`, `character_navigation`, `set_emulated_device` | Same | |
| `list_plugin_guis`, `list_plugin_actions`, `open_plugin`, `wait_job_finished` | Same | |
| `get_best_practices`, `http_get`, `list_roblox_skills`, `get_roblox_skill`, `create_skill`, `edit_skill`, `submit_feedback` | Same | |
| `search_asset`, `insert_asset`, `get_permissions`, `request_permission_change`, `asset_context`, `asset_request_status`, `cancel_asset_request` | Same | |
| `copy_instance`, `paste_instance` | Same | |
| `open_place` | Same: `file` is on the machine named | Files: a file on the caller's PC may open on another one |
| `capture_plugin_gui`, `screen_capture`, `machine_screenshot`, `video_capture` | The picture comes back, its saved file is on the hub | Files: the saved file is on the caller's PC |
| `save_image` | Writes to the hub's disk | Files |
| `store_image`, `generate_animation_from_video`, `open_cloud_invoke` | The path is read on the target Studio's machine | Files: the caller's file is sent there first |
| `insert_instance` | Reads the hub's disk | Files |
| `upload_images`, `upload_audios`, `upload_meshes`, `upload_game_passes`, `upload_products`, `update_game_passes`, `update_products`, `upload_badges`, `update_badges` | Reads the hub's disk | Files. Every upload still waits for approval |
| `upload_animations` | Same: taken from a Studio | |
| `open_test_copy` | `place_file` is on the hub; `project` is the hub's | Files, then Projects |
| `sync_test_copy` | The hub's project folder | Projects |
| `run_playtest`, `playtest_result` | `source_dir`, `staged_dir` and the project folder are on the hub; so are reports and clips | Files, then Projects |
| `run_blender`, `blender_result`, `open_blender`, `use_blender` | Files refused, only a script's text; results on the hub | Files |
| `rojo_projects`, `rojo_connect` | Same: lists and syncs every machine's projects | |
| `rojo_project` | `add` takes a path on the hub only | Projects |
| `list_devices`, `gateway_status`, `report_gateway_problem` | Same | |
| `save_instances` (being added) | On another PC the answer is a command that downloads the files | Files: written straight to the folder named |
| `generate_animation`, `generate_avatar`, `generate_material`, `generate_mesh`, `generate_procedural_model`, `generate_scene`, `generate_texture`, `auto_setup_avatar`, `segment_mesh`, `subagent` | Same (off unless the user turns them on) | |
| `upload_models`, `upload_videos` | Reads the hub's disk (off unless the user turns them on) | Files |
| `gateway_restart` | Restarts any machine's link, whatever the caller's permissions | Permissions |
| `settings_list`, `settings_get` | Same | |
| `settings_update`, `settings_revert`, `machine_rename`, `gateway_setup`, `set_key` | No permission is asked: it runs as the hub's own agent would | Hub: only with the matching permission |

## The design

### A path is the caller's

- `C:/art/shop.png` is on the PC of the agent that wrote it. `mac_book:/Users/x/shop.png` is on that machine, in the same
  form as a Studio id. The hub's agents see no change.
- The hub asks the caller's app for the file over the device link (`files.stat`, `files.list`, `files.read`, `files.write`),
  in pieces, checked by hash. Big files take the transfer relay, as instances do.
- An app opens its own disk only for a call one of its own agents is making right now. Files are taken while the call runs,
  so nothing is read later behind anyone's back. The app's own data folder, where its pairing is, is never served.
- Results are written to the caller's PC and the answer names them there. The hub keeps its copy for the dashboard.
- **An older app has no `files.*`:** a path from it is refused with "update the app on this PC". It never falls back to the
  hub's disk.

### What runs where

| On the PC itself | Between two PCs | On the hub only |
|---|---|---|
| its Studios, test copies, slots and playtest line | a call for another PC's Studio, project, Blender or file | pairing and permissions |
| its Rojo servers and checkouts, freezing their code | the bytes of copies, files and places | upload approval, screening, keys |
| its files, Blender and results | asking a PC whether it has room | settings, updates, the whole history |

- Each PC's app runs the same gateway code as the hub, as a member: its own machine, no keys, settings read-only from the
  hub. Its agents' calls go to it first. What is for this PC runs here, the rest goes to the PC it names.
- Each PC owns its own state, such as its copy slots and who plays. The hub stops keeping that for it and asks it, as any
  other PC does. So there is never a second, older version of it.
- Calls between PCs go through the hub, which checks the permission each time. Their bytes go straight from PC to PC when the
  two can reach each other, with a key the hub gives for that one transfer, and through the hub when they can't.
- Places are downloaded with a key only the hub has: it downloads and sends the file. A key never leaves the hub.

### Permissions

- The hub keeps them and sends each PC its own sheet: what it may do on itself and on which others. A new one goes out at
  once when something changes, and the PC answers that it has it.
- The PC that is asked to do something checks too, not only the one that asks. Taking a permission away works at once for
  everything that involves another PC, even when the PC that lost it is away.
- A PC can never change its sheet. An unpaired PC's sheet is refused everywhere, and its app drops it when it next
  reaches the hub.
- Agents' calls are checked by the same switches as that PC's dashboard.
- New switch: **Can use files on other machines**, off at first. It also covers the hub's disk, which agents on other PCs
  reach today without asking.

### While the hub is away

A PC goes on working on itself with the last sheet it got. This is safe for its files, projects, Studios, test copies and
Blender: whoever runs an agent there could do all that by hand. These wait for the hub, and say so: calls to other PCs,
uploads and publishing, place downloads, and changes to settings. What happened meanwhile goes into the hub's history once it is back.

## Open questions for the user

1. **Do agents follow the same switches as their PC's dashboard?** Recommended: yes. Today they don't, so an agent on another PC
   can change settings, add a key or restart a machine's link where that PC's dashboard may not. It means agents on a PC whose
   switches are off lose those tools until the hub gives them.
2. **One switch for all other PCs, or a choice for each PC?** Recommended: one switch first, a list per PC with step 4.

## The steps

Each ships alone. The hub looks at what an app says it can do (`capabilities`), so a PC on an older version keeps working
as it does today, except for the refused paths above.

1. **Own files.** `files.*`, paths as the caller's, results on the caller's PC, the new switch.
2. **Own projects and test copies.** `rojo_project add` takes a folder on the caller's PC. Its app freezes the code there, and
   `run_playtest`, `open_test_copy` and `sync_test_copy` use it on any machine.
3. **Own gateway.** The app answers its agents itself, for its own PC first. Behind a switch per machine until it has proved itself on one.
4. **PC to PC.** Calls and bytes as above, and permissions per pair of PCs.

Reading a saved place without opening it (search it, take a piece out) is built for step 1: the file is on the caller's PC and is
read there.

`test/every-pc.test.mjs` runs the same call as the hub and as a paired PC and expects the same result. Each step moves its
tools on the list to *Same* and adds them there.
