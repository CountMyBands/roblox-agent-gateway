# Devices: one hub, the app on every machine

RAG has one **hub**: the desktop app on one Windows PC, which runs the gateway (Studio
routing, Rojo, uploads, the dashboard). Every other machine can run the same app in
**device mode**: a window onto the hub's dashboard, so tools, machines, projects and
upload approvals can be handled from any of them, plus a small **RAG client** that
keeps the machine connected to the hub so the gateway can grow its own tools there
(system info first; later files, processes, screenshots and so on) without going
through Studio.

A device is a machine the hub already knows (a backend in `config.json`), keyed by its
name, the same prefix as its target Studio IDs. The Devices page shows each one's client.

## Routes

| Route | How the client reaches the hub |
|---|---|
| **Local** | This PC: the hub runs `client/rag-client.mjs` itself (plain Node) over stdin/stdout. |
| **LAN** | `wss://<hub LAN IP>:4760/devices` (TLS only, pinned), the shortest path at home. On by default; the **LAN** switch under Settings > Devices turns it off (`devices.allowLan` in `config.json` sets the default). |
| **Tailscale** | The app dials `ws://<hub>.ts.net:4760/devices` from anywhere; the hub publishes its device port with `tailscale serve --http=4760` (tailnet only; WireGuard encrypts it). |
| **Manual** | A hub address added by hand to the machine's route list (below). |

**Each machine's route list** (`devices.routes`, search Settings for "routes"; the
user, 2026-12-09, like T3's Environments) is the order its app tries the hub in: `lan`,
`tailscale` (both found by the hub) and any address added by hand (`host`, `host:port`, or
with a `ws`/`wss`/`http`/`https` scheme; the device port when no port is given). The
default is the LAN, then Tailscale. The hub sends each app its own list in its welcome and
again whenever the setting changes; the app dials exactly that list, in that order (a
route left out is never dialled), uses the first one that answers, falls back down the
list when it fails, and moves back up when a higher one answers again. When none answers,
the machine is down. The app reports how each try went (`route-results`), so
`/api/devices-map` shows each entry as `inUse`, `standby` (answers), `offline` (its last
try failed) or `unknown`, with the URL it dials now and the route in use as `reach.via`.
An app older than this, or a hub that sends no order, keeps the fixed order
(`DEVICES_ROUTE_ORDER`) and the paired address.

**The LAN route follows the hub's address** (2026-12-12: the hub's Wi-Fi address went
away and it kept listening on it, naming it in every welcome, until its next start; a
paired machine whose Tailscale route was blocked stayed down). Each heartbeat the hub
reads this PC's LAN address again; when it changed it logs the change, moves the LAN
listener to the new address (or closes it when there is none) and sends connected apps
their new routes at once. An app that is down when the address changes still only knows
the old one: it reconnects through its next route (Tailscale) and gets the new address in
that welcome. A failed dial never reaches the hub, so the app reports each failed route
with its cause in `route-results` once a route answers, and the hub writes one Activity
line per machine, route and cause ("could not reach the hub via …"). A TLS handshake that
fails on the device port is one Activity line per address and cause in a row.

**Devices says when a route fails** (the user 2026-12-12, "1. A"). Besides moving up to a
better route, the app's route check (every 2 minutes) also tries the routes below the one
in use, only to report them: it never moves down to one that works. Each try goes to the
hub with its cause, and the machine's card on Devices shows one grey line while a route
fails and another carries the link, e.g. "Tailscale route fails: timed out" (plain words
for the app's error; the raw one is in `list_devices`' routes). Nothing when every
route works; a machine no route reaches shows only its offline state.

The line is only for a route that has worked from that machine before (the user
2026-12-13: a card said "LAN route fails" while that machine had only ever connected over
Tailscale). A route has worked once the link came in on it or the app's check found it
answering; the hub keeps that per machine and route in `<data>/device-routes.json`
(`DATA_DEVICE_ROUTES_FILE`, written the first time only, read at every start; each route's
`worked` in `/api/devices-map`). A route that never worked from a machine gets no card
line: its failure is in `list_devices`' routes only (`worked: false`).

**The app dials its routes in list order** (the user's rule, 2026-12-09: the first route
that works carries the link). From 3.0.218 to 3.0.219, an app dialled the route that
last carried its link first. After a hub restart that kept every app on Tailscale: the
LAN was down for the restart, so each fell back, and the self-update minutes later
dialled Tailscale first again until the next route check (2026-12-14). Now each connect
tries the list from the top. Only a route the route check has just found answering above
the one in use goes first, so the move up lands on it. A machine whose first route
never answers where it is (a machine in another place, with LAN first) waits on it at
each connect: put Tailscale first in that machine's list (search Settings for
"routes"). A `lastRoute` left in an older pairing is ignored.

**Add a machine › Code lists every address** (the user 2026-12-12, "2. A"): the Tailscale
name and the home-network (LAN) address, each as the hub has it open now (so the LAN one
follows the hub's address), and the person enters the one that machine reaches. A
machine whose tailnet can't reach the device port pairs on the home-network address.

**The LAN is encrypted** (`DEVICES_LINK_TLS`, the user: right after the cut-over; TLS only
since 2026-12-08). On the LAN the device port takes only TLS, with the hub's own
certificate: a plain connection there is closed unanswered, and without a certificate the
port stays off the LAN. Each closed connection is an Activity line on the hub, also kept
in `<data>/logs/devices.jsonl` (`DATA_LOGS_DEVICES_FILE`, every device line and
`devices.*` Decision): which machine (named by the token in the request it sent; the
token is never logged), what it asked for (the device link, or the request's path) and
from which address. An app's own hub requests (update check and download, the tray,
settings) go the way its device link connected (the link's `origin`), so an app linked
over the tailnet never asks the LAN address it picked at start.
Plain HTTP stays on loopback (this PC, and Tailscale's `serve --http`, which comes in
there). An app that holds the hub's pin uses the LAN only through TLS pinned to the
hub's certificate: its link, its own requests (the tray, its settings, updates) and
its window (Electron's certificate check, by pin). Pairing on the LAN goes over TLS
too: the app keeps the pin only when the hub's answer names the certificate it showed.
Nothing is sent before the pin matches. A pairing made before pins is refused on the
LAN and moves to Tailscale until it is paired again. A LAN route that fails TLS (a wrong
certificate, an older hub) is given up, never retried in the clear: the app moves to
Tailscale. Loopback and the tailnet stay as they are. `list_devices` shows `tls: true` for a link that came in over TLS, and `pinned` (the app says it holds the pin; `false`: it uses Tailscale, not the LAN, until it is paired again; `null`: an app too old to say).

The client tries them top to bottom and reconnects through the first that works; the
one carrying it is marked **In use**. Opening a route gives up after 5 seconds, so a LAN
address away from home falls through to Tailscale quickly; while on a lower route the
client checks the ones above every 2 minutes and moves up when one answers. The app's
window does not pick on its own: it opens the dashboard on the route the link is using
(`src/devices/routes.js` is the one route picker) and follows the link when it moves.
Until the link is up it has no hub address: it says what the link is doing (connecting,
or why it can't reach the hub), with no timer and no second address. When the dashboard doesn't
load (no answer, an HTTP error, or an error for its script or a stylesheet), the window says it is trying
again, asks the hub every 5 seconds (the hub's own window: every second) and opens the dashboard once it is
served; `desktop.log` names the reason. A closed window asks nothing. It moves
switching address only while the window is hidden or not focused. The device port also serves the whole hub
(dashboard, API, MCP) to paired devices: every request needs the device's token
(`Authorization: Bearer`, or a `rag_token` cookie), because requests arrive through
Tailscale serve and the LAN, where the address proves nothing. The port listens on
127.0.0.1 (and the LAN address when allowed). A device's changes need the
`Authorization` header (a cookie rides along on any site's form post), and some things
stay with the hub PC: revealing or changing Roblox accounts (Open Cloud keys and the
cookie), screening settings, adding or editing backends, pairing, unpairing, routes,
each device's **Can approve uploads** and **Can change other devices' Mode** switches, the LAN switch, adding Rojo projects and
quitting (`lib/request-guard.js`).

**People** (Settings > People, `src/core/people.js`, the user 2027-01-01: "Permissions belong to people, not PCs"). Whoever uses
a PC has their own permissions there, for its dashboard and for the agents on it: Publish games, Approve uploads, Control
Studios, Fix PCs, Change settings (`PEOPLE_POWERS`). Each stands for some of the permissions in the table below.

- People come from Tailscale; the gateway keeps no list of its own. Everyone it knows shows up with everything off.
- Who uses a PC comes from Tailscale too: a request that PC sends over the tailnet carries its person's login, put there by
  `tailscale serve` on the hub and trusted only from there (`PEOPLE_LOGIN_HEADER`). The PC is never asked. **Used by** on the
  machine's page overrules it; **Nobody in particular** is for a PC that only runs tests.
- A PC nobody in particular uses has its own switches, the table below. So has a PC paired before this came whose switches
  differ from its person's: nothing was gained or lost.
- **Can write files on other machines** and **Can run Blender on other machines** are in none of the five: they say what a PC's
  agents may do on other PCs, and stay that PC's own switches, under Between machines, whoever uses it.
- Only the hub's dashboard changes any of it. What is kept is one value in the secret store; when it can't be read, no paired PC
  has a permission.

**Permissions** (`DEVICES_PERMISSIONS`, Settings > the machine > Who uses it, the user 2026-12-26). Everything the hub's
dashboard does is open to every device, or is behind one of these switches. The hub gives them out machine by machine;
each is off until it does. A refusal is 403 with the switch as its `reason`, and the page says what the device can't do.

| Permission | On, that device's dashboard can |
|---|---|
| **Can approve uploads** (`devices.canApprove`) | approve, decline and screen again every upload, not only those of its own agents |
| **Can review declined uploads** (`devices.canReviewDeclined`) | reopen an upload the screening declined; approving it also takes Can approve uploads |
| **Can control Studio windows** (`devices.canControlStudios`) | save, restart and close Studio windows on every machine. On its own machine it always can |
| **Can write files on other machines** (`devices.canWriteOtherFiles`) | its agents may save pictures and add a Rojo project on the hub's disk, by its name before the path. Files on its own need no switch |
| **Can publish games** (`devices.canPublish`) | publish an open window to its live game, with the hub's key |
| **Can run Blender on other machines** (`devices.canRunBlender`) | its agents' Blender jobs may run on any machine that can open Blender. Off: only on itself |
| **Can manage Rojo projects** (`devices.canManageRojo`) | add, start, stop, open, sync and remove projects, and install the plugin; its Studio plugin's panel can too |
| **Can manage keys** (`devices.canManageKeys`) | see, add, replace, assign, hold and remove keys and the cookie. Values are never shown |
| **Can change other devices' Mode** (`devices.canChangeOtherModes`) | change the Mode of every other paired device, never the hub's (`DEVICES_OTHER_MACHINE_SETTINGS`) |
| **Can change all settings** (`devices.canChangeSettings`) | change every setting for every machine, the hub included, except these permissions |
| **Can manage machines** (`devices.canManageMachines`) | pair, unpair, rename and remove machines, update their apps, turn on Studio's MCP server, re-check sign-ins |

Only the hub gives a permission or takes it back (`DEVICES_PERMISSIONS_FROM_HUB`): no device, whatever it was given, and
no agent can turn one on or off. For the same reason a device that manages machines can't pair as the hub, or as a
machine with a permission it lacks. **Unpair** takes every permission back.

**Reading files on another machine needs no permission** (the user 2027-01-01). Settings > the machine > Between machines, which only the hub
changes either (`DEVICES_FILE_SETTINGS`). The page shows the first two; Search finds the other two:

| Setting | What it does |
|---|---|
| **Can't read files on** (`devices.files.noReading`) | the machines whose files this one's agents may not read. Empty: none. The hub's page has it too, for its own agents |
| **Folders other PCs may read anyway** (`devices.files.readAnyway`) | folders of this machine that are open although they lie where programs keep their own data |
| **Folders other PCs may never read** (`devices.files.closedFolders`) | more folders of this machine that are closed |
| **File names other PCs may never read** (`devices.files.closedNames`) | more names that are closed, `*` for anything; for every machine, or for one |

Files with sign-ins stay closed whatever these say (Files for other PCs, below). Unpairing leaves these settings as they are.

Without any of them a device's dashboard only looks, apart from its own machine; its agents still reach MCP and the relay.

**Its agents follow the same switches** (`src/core/deviceSwitches.js`). Which device a call comes from is its link's to say.
The refusal names the switch. The hub's own agents need none.

| Switch off | An agent there can't | It still can |
|---|---|---|
| Can control Studio windows | `close_studio`, `close_place` and `save_place` on a person's window on another machine | windows on its own machine, and the ones the gateway opened: test copies and `open_place` |
| Can manage Rojo projects | `rojo_project`; `rojo_connect`'s connect and disconnect | `rojo_projects`, `rojo_connect`'s status, and test copies with a project's code |
| Can manage machines | `machine_rename`, `gateway_setup`'s turn_on_studio_mcp, `gateway_restart` of another machine | its own machine's restart, a dry run, the setup list |
| Can manage keys | `set_key` | |
| Can change all settings | `settings_update` and `settings_revert` (Can change other devices' Mode covers that one setting) | its own machine's own settings below, reading every setting |

Protected settings stay closed to agents whatever the switches say, and no agent turns a switch on. An agent a person gave the power
**Settings** (Agents that fix machines, below) uses it from any machine without the switch.

**Its own Mode and playtests** (`DEVICES_OWN_MACHINE_SETTINGS`, the user 2026-12-18). Whether or not it
can approve uploads, a device's dashboard may change these settings for its own machine:
its **Mode** (`machines.mode`: Off, Editing, Playtests or Both, saved as `off`, `developer`, `playtest`, `both`; it replaced **Playtests here**
2026-12-19), **Test copies at once** (`testCopies.maxPerMachine`), **Can open Blender** (`blender.allowed`), on its
Settings search finds **Test slots per Blender job** (`blender.slots`) and, under **Settings › General**, its **Notifications**
(`app.notify.*`: upload needs approval, Studio signed out, app is updating, serious failure, a machine is overloaded).
Notifications are each app's own: there is no value for every machine, and every dashboard, the hub's too, shows only
its own app's. It sees its
**Places agents can't open** but needs **Can change all settings** to change them. It changes them on the machine's Devices panel or its own
Settings page, and can reset or undo them there. The same settings for any other machine,
and every other setting, need a permission (above). Without **Can change all settings** a device never
unlocks a locked value. Each change is an Activity line that names the app it came from.

New devices start with every permission off, and so does a device paired again after **Unpair**. The hub PC's own client (the `local` route)
keeps its token in `~/.rag/client.json`, which any program on the hub can read, so that
token never opens the dashboard on the device port.

On the hub PC itself, a request with no Origin is any program, agents included. So every
change through `/api` (approve, decline, settings, accounts, pairing, restarts...) and
every key or cookie reveal also needs the dashboard window's per-launch token
(`lib/dashboard-auth.js`), which the desktop app adds to its own window's requests. Only
`/mcp` and `/transfer` (its own token) stay open to programs.

A machine in another tailnet that the hub is shared into reaches only the ports your
tailnet's access rules give the share; 4760 has to be among them.

## Pairing

Setting up is in the app. Its first start shows two tabs: **Create a network** makes this PC
the hub, and the restarted app opens the dashboard on Add a machine, which shows the code;
**Join a network** takes that address and code on every other machine. Each paired machine's
Settings page has a **Routes** list (`devices.routes`): LAN, then Tailscale, plus any address
added by hand, dialled in that order (drag to reorder). The Devices map labels each machine's
line with the route in use, and nothing else.


There is no other way to add a machine: every machine but the hub is reached only
through its app (`MACHINES_APP_LINK_ONLY`). An app gets its token for a code: Add a
machine in the hub's own window, or on a device that **Can manage machines** (`POST /api/devices/pairing`), shows the code once, and the app on the other machine
sends it with its host name and OS to `POST /api/pair`, which adds the machine and
answers its device token (`src/machines/pairing.js`). **Pair again** on a listed machine
(its Settings page or its Devices row) makes a code for that machine
(`{attach: '<machine id>'}`, `DEVICES_PAIR_FOR_MACHINE`): the app that uses it joins it,
keeping its id, name and settings, only when its OS matches. Each new token revokes the
machine's other tokens. The hub keeps only token hashes, in its secret store (never
committed). **Unpair** revokes them all.

A machines file from before, with machines reached over SSH, is moved at the gateway's
start (`machines/registry.js migrateToAppLink`): the file is backed up first
(`machines.json.bak-<time>`), each such machine becomes one reached through its app
(`transport.kind: 'device'`) with its id, label, OS (guessed from its old command when
unset) and settings kept, and one Decision (`machines.MACHINES_APP_LINK_ONLY`) names
them. Each shows as not paired until its app is paired with **Pair again**.

## Protocol (version 1)

JSON messages, one per WebSocket message or one per line on stdio.

```
client -> hub  {"type":"hello","protocol":1,"device":"agent","token":"…","route":"tailscale",
                "url":"…"(WebSocket only),
                "client":{"version","platform","arch","hostname","runtime","app"},
                "capabilities":["info","ping"]}
hub -> client  {"type":"welcome","hub":{"name","version"},"heartbeatMs":15000,
                "routes":[{"kind","url"}], "pairing":{"token"} (local client without a known token)}
                (sent again when the routes change)
           or  {"type":"reject","reason":"…"}                  (then the hub closes)
either         {"type":"request","id":7,"method":"info","params":{}}
               {"type":"response","id":7,"result":{…}} | {"type":"response","id":7,"error":{"message"}}
either         {"type":"ping","t":…} / {"type":"pong","t":…}
```

Over WebSocket the token is required. A client advertises the methods it handles in
`capabilities`, so new tools can check what a device supports and an older app keeps
working. New tools add a handler to the client's `METHODS` and call
`devices.call(name, method, params)` on the hub.

### Tunnels

The device link carries TCP connections both ways (R: the app listens; L: the hub
listens), whichever route the link is on (LAN over TLS, Tailscale, an address added by
hand). The hub uses them only when the app's hello offers `tunnel.listen`,
`tunnel.connect` and `tunnel.close` (`devices.canTunnel(machine)`); an older app gets
none. Hub side: `src/machines/linkTunnel.js` (one tunnel: `start`, `stop`, `state`,
`error`, `summary`); app side: `src/devices/tunnels.js`; the bytes:
`src/devices/tunnelPipes.js`.

```
R (the app listens)
hub -> app     request tunnel.listen {"id":"<hex>","port":34900}   the app listens on its 127.0.0.1:34900
app -> hub     {"type":"tunnel-open","tunnel":"<hex>","conn":"a1"}  per accepted connection;
                                                                    the hub connects it to its own 127.0.0.1:<port>
app -> hub     {"type":"tunnel-closed","tunnel":"<hex>","reason"}   its listener died; the hub asks again
hub -> app     request tunnel.close {"id":"<hex>"}                  stop listening; its connections close
L (the hub listens)
               the hub listens on its own 127.0.0.1:<port>; per connection ("h1"):
hub -> app     request tunnel.connect {"conn":"h1","port":34900}    the app connects to its 127.0.0.1:34900
both
either         {"type":"tunnel-data","conn":"a1","data":"<base64>"} at most DEVICES_TUNNEL_CHUNK_BYTES a piece
either         {"type":"tunnel-end","conn":"a1"}                    the connection is over
either         {"type":"tunnel-pause"|"tunnel-resume","conn":"a1"}  the far socket's buffer is full / drained
```

- **Loopback only.** The app listens on and connects to `DEVICES_TUNNEL_ADDRESS`
  (127.0.0.1) only, at the ports the hub names; a `host` the hub names other than it is
  refused, and so is a malformed id or port.
- **Backpressure.** A connection stops reading while the link's send buffer
  (`ws.bufferedAmount`) is over `DEVICES_TUNNEL_HIGH_WATER_BYTES`, looking again every
  `DEVICES_TUNNEL_DRAIN_CHECK_MS`, and while the far end says `tunnel-pause`.
- **The link drops.** Every connection of that link closes at once on both ends, the app
  closes its listeners, and each tunnel goes `down`; when the app is back the hub sets
  each up again on the new connection. A failed `tunnel.listen` (the port taken there) is
  retried with the caller's doubling wait.
- **Who uses them.** Rojo sync to a Studio on another machine (the project's port
  behind its secret check, the plugin's project list at `ROJO_MANAGER_PORT`, and L for a
  project hosted there: `features/rojo/links.js`, link `appTunnel`) and the transfer
  relay for `copy_instance` / `paste_instance` / `insert_instance`
  (`features/transfer/forward.js createAppRelayForward`). These tunnels are the only way
  the hub reaches those ports on another machine.

### Rojo hosting

A Rojo project can be hosted on another machine, a Windows PC or a Mac, and its "Host a
Rojo project here" picker reads that machine's disk, only through its app, as structured
methods. The hub names a file, a port, a pid or a link, never a command, and the app
checks each before it acts. Hub side: `src/features/rojo/deviceHost.js`
(`createDeviceRojoProcesses`, the `RemoteProcesses` face in `remote.js`); app side:
`src/devices/rojoHost.js`, with the hub's own local code (`adapters.js` processes and
probe, `resolveRojoCommand` for the app's bundled Rojo, `picker.js` `findHere` /
`listHere` / `cloneHere`). The hub uses them only when the app's hello offers every
`rojo.*` method below (`devices.offers`); an app that lacks them is told
"The app on '<machine>' is too old to host Rojo projects: update it there." An app that
is away keeps its server's pid; its calls fail with why until it is back.

```
hub -> app  rojo.read {"file"}                       {"text"} | {"missing":true}; only a .project.json(c),
                                                     git's HEAD or a worktree's .git pointer (the branch)
hub -> app  rojo.start {"file","address","port","log"}  {"pid","logDir"} | {"error":"the project file is gone"}
hub -> app  rojo.check {"pid"|null,"port","log"|null,"file"?}   {"alive","server","last","logDir","placeIds"?}
hub -> app  rojo.isRojo {"pid"}                      {"rojo","alive"}
hub -> app  rojo.kill {"pid"}                        {"ok":true}; refused unless the pid is Rojo
hub -> app  rojo.reveal {"folder"}                   {"ok"}: Explorer or Finder there
hub -> app  rojo.picker.detect {"folders":["~/…"]}   {"os","home","files":[{"file","name"}]}
hub -> app  rojo.picker.list {"dir","anywhere"}      {"home","entries":["d/x","f/y.project.json"]}
                                                     | {"home","outside":true} | {"home","unreadable":true,"missing"}
hub -> app  rojo.picker.clone {"url","folder"}       {"dir","files"} | {"error","exists"?,"dir"?}
```

- **Paths.** Absolute in the machine's own style (a Mac's `/…`; a Windows PC's
  drive-letter path, never a `\\server` share), no control characters
  (`remote.js checkHostPath`); the hub checks too, before a path crosses.
- **Serving.** `rojo serve <file> --address 127.0.0.1 --port <the hub's port>` from the
  file's folder, only for a `.project.json` / `.project.jsonc` that exists there, only on
  `ROJO_SERVE_ADDRESS` (any other address is refused), with the app's own Rojo
  (`resolveRojoCommand`), its output in the app's own logs folder
  (`<data>/logs/rojo/<project id>.log`, `ROJO_LOGS_FOLDER`; the log name the hub gives is
  only `<name>.log`). A Studio on the hub reaches it through the link's L tunnel (above).
- **Stopping.** Only a pid that is Rojo there (`ROJO_KILL_ONLY_REAL_ROJO`); a reused pid
  is refused, never killed.
- **The picker.** The hub sends the machine's picker folders (`rojo.picker.folders`, else
  `ROJO_PICKER_PROJECT_FOLDERS` for its OS); `~` is that machine's home. A listing outside
  its home is answered `outside` unless the hub says the folder is a known project's
  (`ROJO_PICKER_HOME_ONLY`). A clone takes only a link `isGitUrl` passes, names the folder
  `repoName` itself, never clones over an existing folder, and runs git with no prompts
  (`credential.interactive=never`; for a git `ssh://` or `git@` link, git's own
  `core.sshCommand=ssh -o BatchMode=yes`).

### Studio objects as files

`save_instances` writes instances of an open Studio as model files, one `.rbxm` each. An agent on the hub gets the folder
(`<data>/transfers/saved/<id>`). An agent on another PC gets two commands: `curl` fetches that one call's files as a tar
from the relay at its own `127.0.0.1`, and `tar` unpacks it. The key in the command opens those files only; they expire
with the parked copies (`TRANSFER_RELAY_TTL_HOURS`). No path on the hub is taken from the caller or shown to another PC.

### Files

A path in a tool call is on the PC of the agent that wrote it ([EVERY-PC.md](EVERY-PC.md)). `src/core/callerFiles.js` on the hub
decides whose disk a path is on, for every gateway tool, from the MCP session, never from an argument. A paired machine's app
opens the files there (`src/devices/filesHost.js`).

| An agent on a paired PC writes | It means |
|---|---|
| `/art/sign.png`, `C:\art\sign.png`, `studio_mac:/art/sign.png` (its own machine) | the file on its own PC. Needs no switch |
| `studio_pc:C:\art\sign.png` (the hub) | the hub's file: reading needs **Can read files on other machines**, writing (`save_image`) **Can write files on other machines**. Each use is in the Activity. The hub's own data folder stays closed, except its results |
| `den_pc:/art/sign.png` (a third machine) | refused for now |
| a folder for `source_dir` or `staged_dir`, a project file for `project_path` | on its own PC too; see [Code](#code) |

For an agent on the hub nothing changes. An app from before this can't open files: a path is then refused with "update the app
on that PC", never looked up on the hub, and results stay on the hub and say so.

- **Files in** (`DEVICES_FILES_ARGUMENTS`): the tool works on a copy in the hub's `<data>/from-machines/<machine>`. It goes when the call
  ends, or once the Blender job or waiting test copy it was for has read it (looked at every `DEVICES_FILES_SWEEP_MS`).
  `insert_instance` and `search_place_file` make no copy: only the model, the piece or the answer crosses.
- **Results out.** Pictures, clips, Blender's files, a run's whole answer and `save_instances`' files are sent to `<data>/results` of the
  caller's app, and the answer names them there, with `files_on`. Only what the gateway itself saved for that call is sent: a path that a
  script printed is text. The hub keeps its copy too, and both go at the same age (`data.images.keepDays`, `data.recordings.keepDays`,
  `data.blender.keepDays`; `save_instances`' files after `TRANSFER_RELAY_TTL_HOURS` on the hub and a day there).

- **What it opens.** A path that a running call of an agent on that machine names, or that lies in a folder the call names.
  The app passes the call on, so it knows its arguments itself. When the call ends, the path is closed again and an
  unfinished file goes. It goes by where a path really is: a link leads nowhere else, and is left out of a listing.
- **What it never opens.** Its own data folder, where the pairing is, except `<data>/results`, and other computers' disks
  (`\\server\share`, or a drive letter that stands for one): opening one signs in there with that person's account.
- **Folder settings**, such as the folders models may be loaded from, count on the disk the path is on: the app says whether the
  real path is inside one of them there.
- **A saved place** is searched, and pieces of it are taken out, on the machine that has it (`files.search`, `files.take`, by
  `src/places`): only the answer and the piece cross the link, never the whole file. One such job at a time per machine.
- **Results** of its agents' calls go into `<data>/results`, made when the first one is saved. The hub names the age at which they go, from the same settings as
  its own copies.
- **Writing.** Into a file beside the target, checked by size and sha256, then put in its place. Never over a file unless the
  call asks for it. A disk without room for the whole file is refused before the first piece.
- **On a Mac** the first look into Documents, Desktop or Downloads waits for someone to click Allow. The work is on a thread of
  its own, and the app answers "still waiting" with that reason after `DEVICES_FILES_ANSWER_HOLD_MS`, so the link and every
  other call go on.
- **In memory** a file is never whole: it crosses in pieces of `DEVICES_LINK_CHUNK_BYTES`. One that changes meanwhile is an error.

### Files for other PCs

An agent names another PC's file by that PC's name before the path. For now that is the hub's disk; an app already answers the same
requests (`src/devices/shareHost.js`), and the paths of every other PC open with the next step of [EVERY-PC.md](EVERY-PC.md).

- `share.stat`, `.list`, `.open`, `.read`, `.search`, `.take`, `.piece`, `.close`. `share.open` checks a file, looks through it and keeps
  it open, and the pieces come from that same open file. The hub reads its own disk with the same code.
- `share.rules`: what the hub says of that machine's files: which PCs may not read there, its settings above, and the folders of the
  projects registered on it. It goes out when the app connects, when a setting changes, and before an agent on another PC gets a
  project's code from there, if it isn't what the app heard last. An app keeps it in memory for that link
  only, and opens nothing before it came: a list that is missing is not an empty one.
- The hub checks the pair on every request, each piece included, and so does the app. An app that doesn't offer `share.open` has no
  checks, so the hub asks it for no file.
- What is closed (`src/devices/closedPlaces.js`): [EVERY-PC.md](EVERY-PC.md), "Files with sign-ins".

### Code

`run_playtest`, `open_test_copy` and `sync_test_copy` can take their code from a paired machine: a project hosted there, or a
`source_dir` or `staged_dir` that an agent on it names, for a project of its own or one of the hub's. The app there
(`src/devices/codeHost.js`) freezes what the run uses with the hub's own code (`features/scripted/sources.js`), git's part of it
included, at one moment. The hub (`features/scripted/codeThere.js`) reads that copy into the run's own folder, and from there
everything goes on as with a project of its own, on any playtest machine.

```
hub -> app  code.start {"format","code","project"|"inRepo":{"file","origin"},"name","change"?,"sourceDir"?,"stagedDir"?,"ref"?,"linkedRefs"?,"place"?,"rules"}   {"format"}
hub -> app  code.state {"code","version","turn"}     {"version","doing","began","late"?,"done"?:{"size"},"error"?,"fault"?}
hub -> app  code.read {"code","parts":[{"file","offset","length"}]}   {"data"}: gzip, base64; file 0 says what the copy is
hub -> app  code.drop {"code"}                       the copy there goes
hub -> app  code.game {"project"}                    {"text"|null,"place":{"file"}|{"error"}|null}: the game's own file for run_playtest beside the project file, and the place file it names
hub -> app  code.git {"project"}                     {"commit","uncommitted"} | null
```

- **Whose project.** A project's name means the one on the caller's PC when that PC has one that answers to it, however it is
  spelled, and a project file's path is always on the caller's PC. `project: 'all'` is every
  project on the caller's PC; the others are in `hosted_elsewhere`, each with the id that tests it. A name that only the hub has is
  the hub's project: for an agent or a project on another PC, each answer's `code_on` and `code_folder` name the PC and the folder the code came from. An agent on any machine may test
  a project by its id, as `rojo_connect` already syncs it to any machine. A `source_dir` or `staged_dir` opens only for the agents
  of the machine it is on, while their call names it. `rojo_project`'s `add` needs **Machine may host Rojo projects** set to Yes for
  the machine (`rojo.mayHost`).
- **A hub project with a folder of another machine.** The folder has to be a checkout of the same repo: its `origin` is compared
  with the project's. What git ignores comes from that machine too.
- **What the app opens** (`features/scripted/reach.js`): of what the project file maps, only what is really in the project folder's
  own git checkout, in the `source_dir` or `staged_dir` the call names, or in another git checkout that the project on that machine
  leads to already (a linked repo). A branch that maps or links to more of that disk is refused (`DEVICES_CODE_OUTSIDE_TEXT`), and so
  is a folder in no checkout. Never its own data folder. The hub reads its own projects as its live Rojo servers do.
- **The place file** a project names beside its project file (`scripted/placeFile.js`) is read on the project's machine, frozen with
  the code and sent with it. The note says where it is, so it may be anywhere on that machine's own disks, but it and what it links to
  have to be a `.rbxl` or `.rbxlx`, and not in the app's data folder. **Places agents can't playtest** goes by its name there.
- **A machine that goes away** once the hub has the code changes nothing for the run, also when the hub restarts. Before that, the
  run ends untested and says why.
- **A hub that restarts** before it has the code: a run of the project itself takes it again, as it is then, and says so. One of a
  `source_dir` or `staged_dir` ends untested (`DEVICES_CODE_RESTARTED_TEXT`): its call is over, so the app does not open that folder.
- **What the hub checks** before it writes anything: every name stays inside the run's folder, no two differ only by case, and the
  bytes of each file have the hash the app gave. Files the hub already has from another run are not sent again.
- **Settings** are the hub's (`DEVICES_CODE_RULES`): the app gets them with `code.start`.
- **Left behind.** The copy on the app's machine goes when the hub has it, when the run ends, when the hub has not asked for
  `DEVICES_LINK_PIECES_ABANDONED_MS`, and at the app's next start.
- **Two versions.** An older app gets "update the app on that PC" (`DEVICES_CODE_APP_TOO_OLD_TEXT`), a newer one "update the hub"
  (`DEVICES_CODE_HUB_TOO_OLD_TEXT`), and nothing is tested. They compare `DEVICES_CODE_FORMAT`, and each end refuses a name it does
  not know in what the other sends, so nothing is left out without a word.

### Blender jobs

An agent runs Blender with `run_blender`: a Python script, a `.blend` to open and any files it needs go in, and what the
script writes into the folder `out` comes back to the hub (`<data>/blender/<job>/`, kept `data.blender.keepDays` days), and from
there to the PC of the agent (Files, above).
`blender_result` waits for a longer job, reads it again or ends it.

- **Which machines**: those with **Can open Blender** on (`blender.allowed`, off everywhere until the user or the person
  at that machine turns it on), in any Mode but Off, that have Blender. One nobody uses goes first, then one in use
  (its mouse or keyboard used within `health.inUse.minutes`, or its graphics card past `health.inUse.gpuPercent`), then an
  overloaded one; among equals `playtests.order`, then the most free slots. Each still takes a job no better one has room for. A script is the agent's own Python, running as the person signed in there: that is what the switch allows.
- **Slots**: a job takes `blender.slots` test slots (2) from **Test copies at once**, in one line with test copies, so
  Blender and playtests never overfill a machine together. Where the limit is lower, a job has the machine to itself.
  Only Blender started this way counts, never the user's own window; every other Blender open on a machine is listed too,
  in its own **Blender** box on Devices, with the file it was opened with.
- **On the machine**: its app finds Blender (the installer's folders, Steam, Applications, the PATH) and decides how it
  starts: in the background, no window, factory settings, below normal priority. The hub sends data, never a command.
- **Graphics card**: Cycles renders and bakes on the machine's card (OptiX or CUDA, HIP, oneAPI, Metal), on the processor
  only where there is none, or when the script or its `.blend` chose it. `cycles_rendered_on` in the answer says which.
- **Processor**: a job uses at most `blender.cpuPercent` of the cores (**Processor per Blender job**, half), so whoever
  sits there can keep working. A script that sets its own thread count goes past it.
- **Advice**: the answer tells the agent when its script has full paths of the hub, so no other machine can run it, and
  when the machine it named is busy while another has room. The job runs as it was sent either way.
- **An agent on a paired device** uses its own machine, unless the hub gave that device **Can run Blender on other
  machines**, and sends its script as text: file paths are the hub's.
- **A dropped link**: a job whose files were still on their way starts over; one already running goes on there and its
  results are fetched when the link is back. If the app itself restarts, the job ends and says so.
- **Updates** wait for running jobs as they do for playtests. Devices lists each job in the Tasks box, with Stop.

**A Blender that stays open** (`open_blender`, `use_blender`): for work done step by step, an agent opens one and runs
Python in it a step at a time; each answers with its result, what it printed, the files it wrote into `OUT` and, if
asked, a picture. It is a job like any other (slots, its row and Stop) until the agent closes it or leaves it unused for
`testCopies.idleCloseMinutes`. Its steps go in through its standard input: it opens no port.

An update, the gateway's or that machine's app's, waits for a step that runs, not for the agent to be done: once it waits
for nothing but open Blenders with no step running, they close. The gateway saves the scene first (`closed-scene.blend`
among the job's results on the hub) and tells the agent where it is. If it can't be saved, that Blender stays open and the
update goes on waiting and says why. One left unused is saved the same way, but closes either way.

With `on_screen` an agent works in the Blender a person has open on the machine it names, through that Blender's own MCP
add-on (Install turns it on; it listens on that machine only). That takes no slots, one agent at a time, and closing only
lets go of it: the person's Blender stays open. A step already running there can't be stopped from outside.

**Install** (Devices and that machine's Settings page; **Update** when a newer one is out) puts the newest Blender on a
machine, for whoever has **Can manage machines** or sits at it (`POST /api/machines/<id>/blender/install`):

- That machine's app downloads it from blender.org, checks it against its published checksum and unpacks it for the person
  signed in (`%LOCALAPPDATA%\Programs\Blender Foundation` on Windows, `~/Applications` on a Mac). No window opens and
  nobody is asked for an administrator. Windows and Macs with Apple's own chip; the hub sends only "install".
- Blender's own MCP add-on (projects.blender.org/lab/blender_mcp) is installed in it and starts with it, after the
  settings and add-ons of the Blender before are brought over.
- Blenders the person installed stay as they are; only one this put there before, of the same series, is replaced.
- It does not turn **Can open Blender** on: that stays its own switch.

**Remove old versions** (the same place, once the newest is in; `POST /api/machines/<id>/blender/remove-old`) removes every
Blender but the newest, each the way it came: one the app put there, its folder; one from Blender's own installer on
Windows, through Windows, which asks once for an administrator on that PC's screen; an app on a Mac, when nothing was
added inside it. One that is open, or came another way (Steam, a zip), stays and the row says why. Settings and add-ons
are kept.

Messages (`src/devices/blenderHost.js` has their shapes): `blender.find`, `blender.put`, `blender.start`,
`blender.status`, `blender.read`, `blender.stop`, `blender.drop`, `blender.open`, `blender.step`, `blender.stepAnswer`, `blender.end`, `blender.others`, `blender.install`,
`blender.removeOld`, `blender.installStatus`. An app without them is skipped, and says it needs an update.

### Agents that fix machines

Most agents can't look inside a machine or change a protected setting. One whose job that is can be given the power to
(the user, 2026-12-31), by name, and any number of agents can have some:

1. The agent calls `agent_access` with its name, the powers it needs and why. It gets its key at once, which opens nothing yet.
2. A person answers on the hub's dashboard, **Settings › People**: a switch per power, the machines they count on, **Allow** or **No**.
3. From then on each request with that key in the header `x-gateway-agent-key` has those powers. A pause or a removal counts at its next call.

| Power | Opens |
|---|---|
| Look | `machine_check`: memory, the biggest programs, each Studio, StudioMCP and Blender, disks, the end of the app's log |
| Fix | `machine_fix`: end a stuck program (`MACHINES_REPAIR_MAY_END`), restart the gateway app |
| Settings | `settings_update` and `settings_revert` for safety rails too, except `TOOLS_ACCESS_SETTINGS_NEVER` (uploads, screening, permissions, ports and how devices connect, tools turned off, the hub, places agents keep out of) |
| Commands | `machine_command`: anything, in PowerShell or sh, as the person signed in |
| Restart PC | `machine_restart`, Windows only |

- The tools behind a power are listed only for an agent that has it. `gateway_restart` needs no power; from another PC it follows **Can manage machines** (Permissions, above).
- **Left alone**, whatever an agent was given: a machine whose **Agents may fix it** is off (`machines.agentsMayFix`, which each
  device's own dashboard can switch), a Studio window a person opened, a PC or app something is being tested on or (for a PC restart)
  somebody uses, and the hub, which never restarts this way.
- The work is done by that machine's own app (`src/machines/repairHost.js`: `repair.look`, `repair.end`, `repair.command`,
  `repair.restartApp`, `repair.restartPc`), so its app must be new enough. A machine that is not connected can't be reached this way.
- **Written down**: every use, with who, where, what, why and how it went, in `<data>/logs/agent-access.jsonl`, on the same page, in
  Activity, and in that machine's own app log.
- The list of agents is in the secret store with only a hash of each key (`src/core/agentAccess.js`). It is a guard, not a wall: an
  agent that runs on the hub as the person signed in can read what that person can, another agent's key among it.

### Load

Every 15 seconds the hub reads how busy each machine is (`load.read`: processor and memory, a Mac's memory as macOS
counts it; the graphics card, from NVIDIA's own tool or a Mac's driver; and how long ago someone used the mouse or keyboard). One whose processor or memory stays at 95% for a minute (`health.overload.*`) is **Overloaded** on Devices, in
`list_devices` and in one notification (`app.notify.overload`), until the first reading below it. A new
Blender job goes to another machine with room first, as it does for one someone is using. A new test copy does too, among the
machines Playtest order has in the same place. Nothing else is held or refused because of it.

## The app in device mode

- The hub and every other machine run the same app (`app/main.js`, `app/shell.js`). It starts as a paired
  device when its secret store holds a pairing (`DEVICES_CLIENT_PAIRING_SECRET_NAME`: the hub's address, the
  machine id, its device token, its routes and the hub certificate's pin), and as the hub when this PC holds the
  network. With neither, its first window offers **Create a network** and **Join a network**.
- As a device it runs no gateway and no doorway. The device client (`src/devices/client.js`, started by
  `startDevice`) keeps the link to the hub on the machine's route list (see Routes) and answers the hub's
  methods (Protocol). The window shows the hub's dashboard, the tray says whether the hub answers, and new
  approval requests raise a notification (and a Dock badge on a Mac).
- Data folder: `%APPDATA%\agent-gateway-v3` on Windows, `~/Library/Application Support/agent-gateway-v3`
  on a Mac (`DATA_FOLDER_NAME`, `DEVICES_MAC_DATA_DIR`). Its log is `desktop.log` there; the device link's
  own lines also reach the hub's Activity and `<data>/logs/devices.jsonl` on the hub.
- When a machine's Studio MCP server stops working, look in `<data>/logs/studio-link.jsonl` on the hub
  (`DATA_LOGS_STUDIO_LINK_FILE`). It has every connect, restart and crash line of each machine, and a
  `kind: "snapshot"` line when a server crashed, before each restart and when test copies stop connecting: how full
  the memory was and who held it, which process held the Studio MCP port, and the server's last lines
  (`src/machines/linkSnapshot.js`). Of programs that are not Studio, Blender or the gateway it has only the total.
- Start at login (`app.launchAtLogin`, on by default) keeps the machine reachable after a restart: the hub
  reaches a machine only while its app runs.

## Installing on a machine

A person sets each machine up at that machine; the hub never installs or pairs anything
on it by itself. Install the app there (Windows: the installer; macOS: the app, opened
once with right-click › Open), pick **Join a network**, and enter the hub's address and
the code from Add a machine on the hub (the code shows only there). The app keeps the
pairing it gets back. To pair it again, use **Pair again** on that machine's Settings
page on the hub and enter that code in the app's pairing window: an app with no pairing
shows it at start; one still paired is unpaired first from its tray (**Unpair from
hub**), which restarts it into that window.

## Machine ids and renaming a machine

A machine's id (the `<id>:` in every `target_studio_id`) is made from its name in lower
snake_case (`src/machines/machineId.js`, MACHINES_ID_FROM_NAME): words split at spaces,
punctuation and capitals, apostrophes and accents dropped, a part in brackets dropped
unless it is all there is. `Office PC` → `office_pc`, `HomeServer` → `home_server`,
`EDU` → `edu`. The name is kept exactly as typed; the code adds nothing to it.

- **Change it** in Settings → the machine → *Machine name* (the id it will get shows live
  under the field), or set *Machine id* (`machines.id`) to pin one. The `machine_rename`
  MCP tool does the same (`registry.rename`). A name or id whose id another machine has,
  or is getting at the next start is refused (MACHINES_ID_UNIQUE).
- **When it applies:** at the next gateway start (MACHINES_RENAME_AT_START), so nothing
  running is cut. `npm run update -- --drain` is the safe point. `renameMachinesAtStart`
  (`src/machines/rename.js`) rewrites everything keyed by the old id before the gateway
  starts: per-machine settings and machine-valued rules, history, the data folder's JSON
  and JSONL files (fields named like `machine`, `host`, `hub`; `machines` maps and lists;
  whole `<id>:<studio>` strings) and the secret store's device and plugin tokens
  (v2's `~/.rag/client.json` is no longer touched). `machines.json` is written last. A journal
  (`machine-renames/pending.json`) makes a cut-off run finish at the next start; a run
  with nothing to do changes nothing.
- **Old ids stop working at once** (MACHINES_OLD_ID_REFUSED): an agent call naming one
  is refused with the new id ("Machine 'x' is now 'y'"), never routed. The old id is kept
  in `machines.json` `formerIds` only for that answer, and so a Studio plugin or paired
  app installed before the rename (proved by its token) still connects and learns the new
  id.
- **Rollback:** each run copies every file it changes into
  `<data>/machine-renames/<stamp>/files/` (files from the home folder under `files/~/`),
  with `record.json` listing the moves. Quit the app, copy `files/` back over the data
  folder (and `files/~/` over the home folder), then start the version you want.

## Updates

`npm run release` on the hub (`scripts/release.mjs`, run before `npm run update`) builds
a release with no GitHub Actions: the Windows app on a Windows builder (smoke-started like a deploy)
and the macOS (Apple silicon) app on a Mac, each through that machine's app (the device link;
`scripts/release-build-win.mjs`, `scripts/release-build-mac.sh`), both as zips with `latest.json` (each file's platform,
size and SHA-256). It tags the commit `v<major>.<minor>.<n>` (one past the newest tag),
moves the files into the hub's `<data>/updates/<version>/` and copies them to a GitHub
release as an archive. It builds nothing when no app file changed since the last release,
and on an already released commit only what is missing (a Mac that was asleep).
`.github/workflows/release.yml` is a by-hand fallback.

The repository is private, so devices never talk to GitHub. The hub offers devices only
its own version (`npm run update` stamps it from the tag): from `<data>/updates/<version>/`
when it is there, else fetched with its own `gh` login (`app/releases.js`), every hash
checked. It serves them to paired devices on the device port (`/api/updates`). The app on
a device asks the hub a minute after it starts, every 15 minutes, as soon as its link
comes back after a drop (a deploy restarts the hub), or on **Check for Updates** in its
tray menu, downloads its platform's zip, checks the hash again, unpacks it and, once
nothing is being tested there, quits; a small script then swaps the app in place (the
`.app` bundle on a Mac, the app folder on Windows) and starts it again
(`electron/updater.cjs`). Its log is `updates/update.log` in the device's data folder.

**Playtests finish first** (`DEVICES_UPDATES_WAIT_FOR_TESTS`). An unpacked update waits
until nothing is being tested on that machine: no playtest turn is held there, no
`run_playtest` copy runs, no copy or Studio is being opened (one still waiting for its
launch turn included), and no call runs in a test copy. The hub knows these, so the app tells it over the device link that an update is
ready, and the hub answers when they have ended. Meanwhile new test copies and
`run_playtest` shares go to other machines, so the wait ends by itself; there is no time
limit. An open copy nobody plays or calls is not waited for: its Studio stays open through
the update and the gateway keeps it. Devices shows "Updates after playtests" on the
machine and `list_devices` a `note`. The person there can install at once from the tray
menu. An app waits for nothing when the hub can't answer: it refuses the app (an old
protocol, a revoked token), no route to it answers, or it is older than this.

**When an update fails**, the version before it goes back in and opens again: when the new
files could not be copied, and when the new app ended before its run record
(`app-run.json`) said it was ready (`DEVICES_UPDATES_ROLLBACK_UNTIL_READY`). A new app
that is slow but still running is left alone; there is no time limit. A Mac keeps the old
bundle beside the new one until the new one is ready; Windows keeps the files the update
replaced in `updates/previous` in the data folder, one version, until the next update,
and never touches the uninstaller or anyone's own files in the app folder. The device then
says once in the hub's Activity which version did not start, and stays on the old one
until the hub offers a different version or someone picks it in the tray menu.

On a Mac the app keeps its pairing (hub address, machine name, token) in `pairing.json`
(mode 0600) in its data folder, not the keychain (`DEVICES_MAC_PAIRING_IN_FILE`, the user
2026-12-05): a self-signed app has no Apple Team ID, so the keychain would ask again after
every update. The token only lets that Mac reach the hub as itself; the hub's own secrets
stay in the keychain. A pairing still sealed in the keychain is never read (that would be a
prompt): such a Mac is paired again by a person, with **Pair again** and the code entered
in its app (Installing on a machine, above). Each window the app opens logs why in
desktop.log (`window: opened (...)`), so one nobody expected can be traced.

The hub itself is not updated from releases: it is where the code is changed, and it
deploys itself with `npm run update`. That stamps the commit it was built from (and
whether it had uncommitted changes) into the packed app. `config.json` can set
`updates.repo`, `updates.checkMinutes`, or `updates.enabled: false`.

Which machines build a release comes from `<data>/release-builders.json`
(`{"win32-x64": "<machine>", "darwin-arm64": "<machine>"}`, or `--win`/`--mac`). Windows
builds on the hub when the file names the hub's own machine (its machines.json line is
`local`) or names none, in the background with every step hidden; another Windows machine
builds through its app. With no Mac named, the first Mac in machines.json builds. A named builder that fails stops the
release; it never falls back to another machine. `--win-here` builds Windows on the hub
for one run whatever the file names; `release-builders.json` stays as it is.

### Release builds through the app

A builder reached through its app gets its build as data only: the hub
sends the commit's `git archive` (on Windows with the hub's `bin/rojo/rojo.exe` and
`.release/rules.json` inside), a version and a commit; the app decides what runs
(`src/devices/releaseHost.js`). On a Mac, `sh scripts/release-build-mac.sh <version>
<commit> <cache>` in `~/Library/Caches/rag-release/src` (its `node_modules` kept); on
Windows, `release-build-win.mjs <version> <commit>` from `%LOCALAPPDATA%\rag-release\incoming`,
run by the app's own runtime (`ELECTRON_RUN_AS_NODE`). Every process starts hidden; the Mac
script stays `nice`d. One build at a time per app: a second is refused while one runs. The
app's `desktop.log` says each build's start, end and failure, and its output stays in
`logs/release/build.log` in its data folder (the one before as `build.log.1`).
The hub refuses a builder whose app does not offer all four methods
(`DEVICES_RELEASE_METHODS`, shown in list_devices): update the app there.

```
hub -> app     request release.put {"upload":"<hex>","index":0,"data":"<base64>"}   the tar, DEVICES_LINK_CHUNK_BYTES a piece
hub -> app     request release.build {"upload","size","sha256","version":"3.0.9","commit":"<sha>","platform":"darwin-arm64"}
app -> hub     {"job":"<hex>"}                       the tar checked and unpacked; the build runs on its own
hub -> app     request release.status {"job","from":0}   every DEVICES_RELEASE_STATUS_POLL_MS
app -> hub     {"state":"running"|"done"|"failed","lines":[…],"next":12,"more":false,"error"?,"size"?,"sha256"?,"name"?}
hub -> app     request release.read {"job","offset":0}   until size; the hub checks the zip's sha256
app -> hub     {"data":"<base64>"}
```

`npm run release` is a separate process, and the link lives in the hub's own, so it does
what `npm run update` does: it writes a request into `<data>/release-builds/`
(`DEVICES_RELEASE_REQUESTS_FOLDER`; `{version, sha, platform, machine, tar, zip, result}`)
and starts the running hub's exe hidden with `--release-build <request>`
(`src/machines/releaseBuild.js`). The hub takes a request only from that folder, with the
tar and zip in the release work folder (`%LOCALAPPDATA%\rag-release`) and the result in the
requests folder, for a machine reached through its app, and deletes it once read. It appends
the build's log to `<result>.log` and writes `<result>` (`{ok, sha256, size, error,
unreachable}`); `npm run release` prints the log as it grows (`[mac]`, `[win]`) and checks
the zip's sha256. A hub that is not running, or too old to know the flag, is said plainly; a
Mac whose app is not connected counts as asleep (Windows ships without it; a later run adds the Mac).
No token is read and no HTTP route is added.

### Calls during an update

`npm run update -- --drain` holds the gateway until the running playtests end. A held
Play turn counts as running until Play stops or its Studio closes, and also ends (a
Decision says why) when its machine is down (`PLAYTESTS_MACHINE_DOWN_ENDS_TURN`), when the
run_playtest run or agent MCP session that took it ends (`PLAYTESTS_RUN_END_ENDS_TURN`,
`PLAYTESTS_SESSION_END_ENDS_TURN`), or after `testCopies.idleCloseMinutes` (End unused
playtests after, 10 min by default, 0 never) with no agent call into its Studio; Play itself
keeps running. Meanwhile
a new `run_playtest`, `open_test_copy` or `wait_for_playtest` does not start
(`APP_UPDATE_QUEUES_HELD_CALLS`): the gateway answers it 503 with
`x-gateway-draining: update` before any tool runs, and the doorway keeps the agent's call
open and asks again every `NETWORK_DOORWAY_UPDATE_RETRY_MS` until the new gateway takes it.
The agent sees one slow call, not a refusal. A client that accepts a stream gets the answer
as a stream at once, with a note every `NETWORK_MCP_KEEPALIVE_MS` that the call is held
(clients give up after 300 s of silence); the new gateway's answer follows on it. An agent
on a paired machine is held the same way by that machine's app (`src/devices/agentMcp.js`),
through the link dropping while the hub restarts; only a call whose link dropped while it was
being asked again, so it may have run, is not sent again and says so. A held call that cannot run gets an
error: the doorway's `NETWORK_DOORWAY_HOLD_MS_TEXT` when the new gateway does not come up
within `NETWORK_DOORWAY_HOLD_MS`, or the tool's own error. A client that reaches the gateway
port directly, not through the doorway, gets `APP_UPDATE_QUEUES_HELD_CALLS_TEXT`. Results
of runs already started (`result_of`) and cancels are never held. A `run_playtest` that is
in line with no copy yet takes none while the update waits, is not waited for, and goes on in
the new gateway with its place, its id and its code (`PLAYTESTS_SCRIPTED_KEPT_FORMAT`).

### Deploy windows

The hub deploys (`npm run release`, then `npm run update -- --drain`) in three fixed
windows a day. Everything else waits for the next one. Deploy outside a window only when
something is broken: a regression that blocks agents or the user.

| Window (UTC) | Eastern (EST, UTC−5) | Why this hour |
|---|---|---|
| 06:00 | 01:00 | Fewest playtest minutes of the day (about 50 run-minutes an hour) |
| 16:00 | 11:00 | Fewest calls of the daytime hours (about 230 an hour) |
| 21:00 | 16:00 | Fewest daytime playtest minutes (about 80 run-minutes an hour) |

Start the deploy within the window's first 30 minutes. The drain then waits for the
playtests already running. The hours come from `<data>/history.jsonl`, 2026-12-05 to
2026-12-08: calls ended per UTC hour, and the minutes `run_playtest` was running in each
hour. Before this, there were 11–17 deploys a day. Pick the hours again from the same file
when the usage changes. The windows are fixed in UTC; in summer (EDT, UTC−4) the Eastern
times are an hour later.

The round **Updates** button at the bottom of the dashboard's sidebar shows a dot when something
needs a look. It opens a popover with:
- the version this hub runs (the release it was built from, or its version and commit), and
  whether it matches the release's commit;
- the latest release, with **Check now** (`POST /api/updates/check`);
- every device's app version, and whether it is behind.

**Update now** asks a connected device to
check for an update immediately instead of within 15 minutes. It goes through
`POST /api/devices/<name>/update`, which calls the `update` method the app adds to its
client (`startDevice({ methods })`). Apps from before this method existed show no
button and still update by themselves.

## The app on a Mac: screenshots, focus guard

On a Mac the app adds methods that macOS guards with privacy permissions
(`electron/mac-access.cjs`):

| Method | What it does |
|---|---|
| `screen.capture` | a screenshot of a pid's main window or the main display, as base64 PNG (JPEG when large) |
| `permissions.status` / `permissions.show` | whether Screen Recording and Accessibility are on; show the Permissions window |

The tools ship in the bundle (`Contents/MacOS`) and run as the app's children,
so macOS holds the app responsible: System Settings lists only **Roblox Agent
Gateway**, and its two switches (Screen & System Audio Recording, Accessibility)
cover everything. Nothing of the kind runs outside the app: run from any other
process (an SSH session, say), macOS would hold that process responsible instead. Agents reach them through `machine_screenshot`.

For background test copies, the Mac launcher uses `open -g` and passes
`QT_MAC_DISABLE_FOREGROUND_APPLICATION_TRANSFORM=1` and `QT_MAC_SET_RAISE_PROCESS=0`
to the new Studio instance. This keeps Qt from activating Studio as it opens
and raises windows. The window stays available for screenshots and recording.
Ordinary places and explicit foreground launches keep their usual behavior.

With `capture.focusGuard` on, the app also runs `rag-mac-control keep-back`.
If a test copy takes focus on its own, the helper tries to return focus to the
previous app once per activation. It skips deliberate switches and has no
delayed retry that could override a later click. It sends no mouse or keyboard input.

The permissions last across updates because each Mac signs the app with its
own self-signed identity (`electron/mac/sign-app.sh`, keychain and password in
`signing/` in the data folder): the updater signs each new version before
opening it, and a version that starts unsigned signs itself and reopens
(`electron/mac-signing.cjs`).
