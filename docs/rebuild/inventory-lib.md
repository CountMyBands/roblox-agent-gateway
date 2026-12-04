# RAG rebuild: hidden-rule inventory, `lib/` (except `lib/assets/`)

Source: the working tree on 2026-12-03, uncommitted edits included (the `lib/test-copies.js` Lune removal; `lib/place-merge.luau` deleted). Line numbers are working-tree lines. "Why" cites the commit that added the rule (`git log -S`), a memory note (`mem:<name>`) or the file's own comment.

The Class column uses: **SAFETY-RAIL**, **TUNING**, **POLICY**, **AGENT-TEXT**, **SETUP-SPECIFIC**, **PLATFORM**, **ALREADY-CONFIGURABLE**. ALREADY-CONFIGURABLE means a config.json key exists today. Almost none of those keys appear in the dashboard, so they're configurable but still invisible.

Where a module's settings come from today (server.js):
| Module | config.json block today | Notes |
|---|---|---|
| devices.js | `devices.*` (+ env `STUDIO_GATEWAY_DEVICE_PORT`) | `allowLan` is also stored in `<data>/devices.json` and has a dashboard toggle |
| test-copies.js | `testCopies.*`, per-backend `maxTestCopies`, top-level `playtestMachine`, `hub` | `maxTestCopies` has a dashboard endpoint |
| place-launcher.js | `openPlace.*`, per-backend `openPlace: false` | |
| studio-signin.js | `signIn.*` (+ `signIn.enabled`) | state kept in `<data>/sign-in.json` |
| playtest-queue.js | `playtest.*`, per-backend `agentPlay`, `autoPick` | |
| scripted-playtests.js | `scriptedPlaytests.*` | |
| rojo-projects.js | `rojo.*`, env `RAG_ROJO` / `ROJO_MULTIPLEX_ROJO` | projects are in `<data>/rojo-projects.json` |
| doorway.mjs | `doorway.json` written by the Electron app | never shown to the user |
| updates.js | `updates.*` (`repo`, `checkMinutes`, `keepVersions`, `enabled`) | |
| video-capture.js | `recording.keepDays` | |
| call-history.js | `history.*` | |
| target-health.js | `health.*` | |
| relay-forward.js | per-backend `relayForward`, `transferUrl`, top-level `transfer.port` | |
| everything else | none (constants) | |

---

## devices.js (machines as devices: local client, WS/HTTP device port, pairing, tokens)

| ID | Rule (short name) | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| L-001 | Device protocol version | lib/devices.js:25 | `PROTOCOL = 1` | Hello with another protocol is refused ("update the app") | 3c6e053 (devices introduced) | PLATFORM | (internal; show in About) |
| L-002 | Device port | devices.js:27 | 4760 | HTTP+WS port for paired devices and remote dashboard | 3c6e053 | ALREADY-CONFIGURABLE | `devices.port` |
| L-003 | Device heartbeat | devices.js:28 | 15 s | Ping interval; sent to client in welcome | 3c6e053 | ALREADY-CONFIGURABLE | `devices.heartbeatMs` |
| L-004 | Device dead after 3 heartbeats | devices.js:691 | 3 x heartbeat (45 s) | Session closed "stopped answering" | unknown (3c6e053) | TUNING | `devices.missedHeartbeats` |
| L-005 | Device request timeout | devices.js:29 | 30 s | Default timeout of hub->client calls | 3c6e053 | ALREADY-CONFIGURABLE | `devices.requestTimeoutMs` |
| L-006 | Local client restart backoff | devices.js:30-31,461 | 2 s doubling to 60 s | Restarts this PC's rag-client after exit | 3c6e053 | ALREADY-CONFIGURABLE | `devices.restartMinMs` / `restartMaxMs` |
| L-007 | Backoff reset after steady run | devices.js:430 | client lived > 60 s | Backoff goes back to min | unknown | TUNING | `devices.steadyAfterMs` |
| L-008 | Device log lines in memory | devices.js:32 | 300 | Per-device log ring | 3c6e053 | ALREADY-CONFIGURABLE | `devices.maxLogLines` |
| L-009 | Device log file size cap | devices.js:142 | 512 KB, rewritten to the last 300 lines | Trims logs/devices/<name>.log | unknown | TUNING | `devices.maxLogBytes` |
| L-010 | LAN listening on by default | devices.js:34 | `allowLan: true` | Hub listens on a private LAN IPv4 for devices + dashboard | 8b1bb59 | ALREADY-CONFIGURABLE (dashboard toggle, devices.json) | `devices.allowLan` (default should be off for strangers) |
| L-011 | Device name pattern | devices.js:37,194 | `^[A-Za-z0-9-]+$` | Machines with other names silently aren't devices | 3c6e053 | POLICY | (validate the machine name in the UI) |
| L-012 | Max tokens per device | devices.js:38,155 | 8 (newest per label) | Oldest tokens dropped on pairing | 3c6e053 | TUNING | `devices.maxTokensPerDevice` |
| L-013 | Token size / hash | devices.js:39,154 | 24 random bytes, SHA-256, timing-safe compare | Device auth tokens; the hub keeps only hashes | 3c6e053 | SAFETY-RAIL | (fixed) |
| L-014 | LAN address picker: private ranges | devices.js:49 | 10/8, 192.168/16, 172.16-31 | Which IPv4 counts as LAN | unknown | PLATFORM | `devices.lanAddress` (override) |
| L-015 | LAN adapter blacklist | devices.js:52 | vEthernet, VirtualBox, VMware, WSL, Hyper-V, Tailscale, Loopback, docker, utun, bridge | Adapters never used for LAN | unknown | PLATFORM | `devices.lanAddress` override |
| L-016 | LAN adapter preference | devices.js:59 | names matching Ethernet / Wi-Fi / en\d first | Picks the first candidate, with no user choice | unknown | TUNING | `devices.lanInterface` |
| L-017 | Node lookup order | devices.js:63-71 | env STUDIO_GATEWAY_NODE, execPath, PATH, `%ProgramFiles%\nodejs`, /usr/local/bin, /opt/homebrew/bin, /usr/bin | Finds node for the local client | 3c6e053 | ALREADY-CONFIGURABLE (env) | `runtime.nodePath` |
| L-018 | "This PC" = first non-remote machine | devices.js:197 | first machine with `remote` false | Decides which machine runs the local client | unknown | POLICY | `hub` (explicit) |
| L-019 | Route order LAN before Tailscale | devices.js:201-206 | lan, tailscale, manual | Order of routes the device app dials | comment: LAN is shortest at home | POLICY | `devices.routeOrder` |
| L-020 | Hub URL prefers Tailscale | devices.js:212-215 | tailscale, then lan | Fallback address handed to devices | comment | POLICY | `devices.hubUrl` (override) |
| L-021 | Device info fetched on connect | devices.js:301 | `info` call, 10 s timeout | System info for list_devices | unknown | TUNING | `devices.infoTimeoutMs` |
| L-022 | One connection per device | devices.js:291-297 | newest wins | Old session closed, its pending calls failed | comment | POLICY | (fixed) |
| L-023 | No client-to-hub methods | devices.js:336-337 | refuse every `request` from a client | v1 protocol is hub-driven only | comment | PLATFORM | (fixed) |
| L-024 | Local client env scrub | devices.js:376-377 | deletes ELECTRON_RUN_AS_NODE, NODE_OPTIONS | Client runs as plain node | unknown | PLATFORM | (fixed) |
| L-025 | Local client auto-trusted | devices.js:413-415 | issues a token to the hub-started client | No pairing for this PC | comment | SAFETY-RAIL | (fixed) |
| L-026 | Client stdout line cap | devices.js:396 | 8 MB, then kill the client | Guards against runaway output | unknown | TUNING | `devices.maxMessageBytes` |
| L-027 | Client stop grace | devices.js:448 | 1.5 s, then kill | Stopping the local client | unknown | TUNING | (fixed) |
| L-028 | WS max payload | devices.js:468 | 8 MB | Larger device messages are dropped | unknown | TUNING | `devices.maxMessageBytes` |
| L-029 | Hello timeout | devices.js:473 | 10 s | Socket closed 1008 "no hello" | unknown | TUNING | `devices.helloTimeoutMs` |
| L-030 | Token via Bearer or cookie | devices.js:506-510 | `Authorization: Bearer` or cookie `rag_token` | How device requests authenticate | 3c6e053 | SAFETY-RAIL | (fixed) |
| L-031 | Device port also on 127.0.0.1 | devices.js:549 | loopback listener counted as "manual" | Always listens locally | comment | PLATFORM | (fixed) |
| L-032 | Listen retry | devices.js:573 | 5 s | Retries a busy device port forever | unknown | TUNING | `devices.listenRetryMs` |
| L-033 | Tailscale publish on start | devices.js:675-680 (+server.js 2938-2957) | `tailscale serve --bg --http=<port>` when a tailnet name exists | Exposes the device port (dashboard) on the whole tailnet automatically | 3c6e053 | ALREADY-CONFIGURABLE (`devices.tailscale` / `transfer.tailscale` false) | `devices.tailscale.publish` (default off for strangers) |
| L-034 | Unpublish only on quit | devices.js:715 | `tailscale serve --http=<port> off` on quit | Restarts leave it published | comment | POLICY | (same) |
| L-035 | Pair only from the hub PC | devices.js:754-755 | refused if `req.ragDevice` | A device can't mint tokens | comment | SAFETY-RAIL | (fixed) |
| L-036 | Pair refused without routes | devices.js:586 | needs Tailscale published or LAN on | | comment | POLICY | (derived) |
| L-037 | Device action timeouts | devices.js:763,766 | update/ping/info 15 s | Dashboard actions | unknown | TUNING | `devices.actionTimeoutMs` |
| L-038 | Manual route default path | devices.js:641 | `/devices` | Fills in the path for ws:// URLs | comment | PLATFORM | (fixed) |
| L-039 | Unpair leaves the local session | devices.js:597 | only network sessions closed | | comment | POLICY | (fixed) |
| L-040 | Dev-workflow text in errors | devices.js:481,586,755 | "npm run install:device" | Error text tells users to run an npm script | 3c6e053 | AGENT-TEXT / SETUP-SPECIFIC | text table (product install flow) |
| L-041 | 401 page text | devices.js:516 | "needs a paired device..." | Plain-text 401 on the device port | 3c6e053 | AGENT-TEXT | text table |
| L-042 | list_devices description | devices.js:723 | tool text | Agent-facing | 3c6e053 | AGENT-TEXT | `tools.list_devices.description` |
| L-043 | Client version scrape | devices.js:43 | regex `const CLIENT_VERSION = "..."` | Bundled client version, from its source text | 3c6e053 | PLATFORM | (internal) |
| L-044 | Device data files | devices.js:100-102 | `<data>/devices.json`, `logs/devices`, `client/rag-client.mjs` | Layout | 3c6e053 | PLATFORM | `dataRoot` |

## test-copies.js (open_test_copy: snapshot the place, deliver, open; idle/stray sweeps)

| ID | Rule | file:line | Current value | What it does | Why | Class | Proposed key |
|---|---|---|---|---|---|---|---|
| L-045 | Built copies kept on hub | test-copies.js:35,196-203 | 10 | Older .rbxl in `<data>/places/copies` deleted on every build | 8b1bb59 | ALREADY-CONFIGURABLE | `testCopies.keep` |
| L-046 | Snapshot reuse window | :36,287 | 60 s (per-call arg too) | A recent download of the same place is reused | 8b1bb59 | ALREADY-CONFIGURABLE | `testCopies.reuseSnapshotSeconds` |
| L-047 | Idle-close of test copies | :38,441-449 | 10 min since a tool last touched it | Force-kills the copy's Studio and deletes the file | e95f30d ("close unused ones") | ALREADY-CONFIGURABLE (hidden) | `testCopies.idleCloseMinutes` |
| L-048 | "First seen = just used" | :443 | a copy is first seen as used now | Idle clock starts at the first sweep | comment | TUNING | (fixed) |
| L-049 | Stray close | :43,452-479 | unlisted for 2 min | Kills copy processes MCP doesn't list (never connected / lost) | 63ff388 (11 signed-out windows piled up) | ALREADY-CONFIGURABLE | `testCopies.strayCloseMinutes` |
| L-050 | Orphan minimum age | :44,468 | process up >= 4 min | A starting window is never taken as a stray | 63ff388 | ALREADY-CONFIGURABLE | `testCopies.orphanMinAgeMinutes` |
| L-051 | Strays judged only where the list came back | :454-455 | skip machines whose list failed | Stops a failed listing from making every copy look orphaned | comment | SAFETY-RAIL | (fixed) |
| L-052 | Starting launches spared | :463 | `launcher.isStarting` | The sweep leaves windows still being watched | 63ff388 | SAFETY-RAIL | (fixed) |
| L-053 | Unresponsive-close | :47,430-439 | quarantined >= 5 min, no playtest/call | Kills a stuck copy | 63ff388 | ALREADY-CONFIGURABLE | `testCopies.unresponsiveCloseMinutes` |
| L-054 | Never close active copies | :445,434 | `isActive`: playtest held or call running | Sweeps skip those | comment | SAFETY-RAIL | (fixed) |
| L-055 | Sweep cadence (server.js) | server.js:2900-2925 | every 60 s; strays every 2nd tick; first sweep after 30 s | Drives L-047 to L-053 | e95f30d / 63ff388 | TUNING | `testCopies.sweepSeconds` |
| L-056 | Dead build timeout | :48 | `buildTimeoutMs` 5 min, now unused | Leftover from the Lune build | uncommitted Lune removal | TUNING | remove |
| L-057 | Download timeout | :49,131 | 5 min | Place download from Roblox | 8b1bb59 | ALREADY-CONFIGURABLE | `testCopies.downloadTimeoutMs` |
| L-058 | Open Cloud delivery URL | :52 | `apis.roblox.com/asset-delivery-api/v1/assetId/<id>` | Place download (API key) | 8b1bb59 | PLATFORM | `roblox.endpoints.assetDeliveryOpenCloud` |
| L-059 | Cookie delivery URL | :53 | `assetdelivery.roblox.com/v2/assetId/<id>` | Place download (cookie) | 8b1bb59 | PLATFORM | `roblox.endpoints.assetDeliveryCookie` |
| L-060 | Download route order | :147-148 | Open Cloud key first, then .ROBLOSECURITY cookie | Uses the cookie silently if the key fails | comment | POLICY | `testCopies.downloadVia` (key/cookie/both) |
| L-061 | Cookie User-Agent | :148 | `Mozilla/5.0` | Spoofs a browser UA | 72de798 | PLATFORM | (fixed) |
| L-062 | Minimum download size | :155 | 16 bytes | Smaller downloads count as failures | unknown | TUNING | (fixed) |
| L-063 | Key permission requirement text | :162 | legacy-asset:manage, "Place downloads" | Tells the user how to fix a failed download | 8b1bb59 | AGENT-TEXT | text table |
| L-064 | One download per place at a time | :123,171-183 | shared promise | Copies started together share one download | comment | TUNING | (fixed) |
| L-065 | Snapshot file per place | :166 | `<data>/places/snapshots/<placeId>.rbxl` | Overwritten by each download | 8b1bb59 | PLATFORM | `dataRoot` |
| L-066 | Copy file naming | :87-88,213-216 | `<slug40>-[n-]yyyymmdd-hhmmss.rbxl` | Must match isTestCopyFile (L-117) | 8185413 ("keep test copy names apart") | PLATFORM | (internal, coupled) |
| L-067 | Name reservation window | :218 | 60 s | Same-second copies get distinct names | 8185413 | TUNING | (fixed) |
| L-068 | .rbxlx keeps its extension | :221 | `.rbxlx` source -> `.rbxlx` copy | Studio reads it as XML. Bug: isTestCopyFile only matches `.rbxl`, so these copies aren't test copies | comment | PLATFORM | fix the regex |
| L-069 | git state of the repo | :186-194 | `git rev-parse` / `status`, 15 s timeout | Reported with each copy | 8b1bb59 | TUNING | (fixed) |
| L-070 | exec maxBuffer | :92 | 16 MB | child_process output cap | unknown | TUNING | (fixed) |
| L-071 | Place id from servePlaceIds | :228-235,282-285 | only if exactly one id | Otherwise the agent must pass place_id | 8b1bb59 | POLICY | (fixed) |
| L-072 | Default machine = playtest machine | :256-258 | `playtestMachine()`, else the hub | Where a copy opens | 8185413 | ALREADY-CONFIGURABLE (`playtestMachine`) | `playtest.machines` (list) |
| L-073 | Hub refused for playtests | :259-260 | refuse when machine == hub and a playtest machine is set | "Playtests go to X, never the hub" | 8185413; mem:studio-0745 (playtester recorded on the user's PC) | POLICY | `playtest.allowHub` |
| L-074 | Every other machine refused | :262 | only the playtest machine takes copies | Comment: "other machines are people's own PCs" | 8185413 | POLICY / SETUP-SPECIFIC | per-machine `allowTestCopies` |
| L-075 | No fallback when the tester is down | :263 | refuse; "wait a minute" | Agents report the test as untested | 8185413 | POLICY | `playtest.fallbackMachines` |
| L-076 | maxTestCopies default unlimited | :82-85,246-251 | null = no limit; counts processes matching isTestCopyFile | Per-machine cap on open copies | 8b1bb59 | ALREADY-CONFIGURABLE (per backend, dashboard) | `machines.<m>.maxTestCopies` |
| L-077 | Signed-out refusal before build | :270-273 | refuse with `signed_out` | No copy built or sent while Studio is signed out | 63ff388 (11 windows on a login dialog) | SAFETY-RAIL | `signIn.refuseLaunches` |
| L-078 | place_file must be on the hub | :277-280 | absolute, .rbxl/.rbxlx, must exist | | 8b1bb59 | POLICY | (fixed) |
| L-079 | merge_repo refused / no Lune | :16-18,288 | always refused | Lune held ~15 GB and twice exhausted the hub (the user, 2026-11-28) | uncommitted | POLICY | (feature removed; keep the text) |
| L-080 | Saves the user's hub Studio first | :291-298 (+server.js 2840-2861) | `save_place` on every hub Studio with that place open (not test copies), 5 min timeout | Side effect on the user's own window; a successful save forces a fresh download | comment; server HUB_SAVE_TIMEOUT | POLICY (side effect) | `testCopies.saveHubStudiosFirst` |
| L-081 | Hub save timeout | server.js:68 | 5 min | A big Team Create save was cut off at 90 s and quarantined the Studio | server comment | TUNING | `testCopies.hubSaveTimeoutMs` |
| L-082 | Unsaved-hub warning text | :322-324 | warning string | Agent told the copy may be stale | 8185413+ | AGENT-TEXT | text table |
| L-083 | Copy facts text | :333-337 | "PlaceId 0, DataStores, teleports and uploads do not work" | Agent-facing next step | 8b1bb59 | AGENT-TEXT | text table |
| L-084 | Deliver via place host | :305-307 | writePlace to `<machine>` places folder | Copy goes over ssh stdin | 4ee1ceb | PLATFORM | (see place-hosts) |
| L-085 | open_test_copy description | :343-358 | tool text, mentions "the user's choice, see the server instructions" | | 8b1bb59 | AGENT-TEXT | `tools.open_test_copy.description` |
| L-086 | closeCopy process match | :382 | recorded pid with the same file, else any process with that file | A reused pid is never killed | comment | SAFETY-RAIL | (fixed) |
| L-087 | Stop deletes file + .lock | :387 (via place-hosts) | yes | A closed copy's file is gone | e95f30d | POLICY | `testCopies.deleteOnClose` |
| L-088 | Hub data layout | :120-122 | `<data>/places/{snapshots,copies}` | | 8b1bb59 | PLATFORM | `dataRoot` |

## place-launcher.js (open_place: de-dupe, gap, cooldown, watch, sign-in)

| ID | Rule | file:line | Current value | What it does | Why | Class | Proposed key |
|---|---|---|---|---|---|---|---|
| L-089 | open_place default wait | place-launcher.js:26 | 100 s | Blocks one call this long | 72de798 (under MCP client timeouts, inferred) | ALREADY-CONFIGURABLE | `openPlace.waitMs` |
| L-090 | open_place max wait | :27,439 | 110 s | Clamp for wait_seconds | 72de798 | ALREADY-CONFIGURABLE | `openPlace.maxWaitMs` |
| L-091 | Launch poll | :29 | 3 s | How often a starting window is checked | 72de798 | ALREADY-CONFIGURABLE | `openPlace.pollMs` |
| L-092 | Connect timeout -> open_without_mcp | :31,280 | 180 s | A window unlisted this long is declared "MCP off" | 72de798 | ALREADY-CONFIGURABLE | `openPlace.connectTimeoutMs` |
| L-093 | Identify timeout / poll | :33-34,415-428 | 45 s / 1.5 s | Wait for the new Studio process to appear | 72de798 | ALREADY-CONFIGURABLE | `openPlace.identifyTimeoutMs` |
| L-094 | Youngest-new-process guess | :423 | if nothing names the place, the youngest new pid | Heuristic launch-to-pid match | comment | PLATFORM | (fixed) |
| L-095 | Relaunch cooldown | :36,361-364 | 10 min after a launch that never connected | Refuses to relaunch that place | 72de798; kept on purpose (mem:no-launch-rate-caps) | ALREADY-CONFIGURABLE | `openPlace.relaunchCooldownMs` |
| L-096 | No launch rate caps | (removed) | none | Per-place/machine caps deleted | 841c85e, the user "remove the ratelimit wtf" | POLICY | (don't add back) |
| L-097 | Sign-in check after launch | :39-40,284-291 | first at 8 s, then every 15 s | Fails fast when a launch sits on the login dialog | 63ff388 | ALREADY-CONFIGURABLE | `openPlace.signInCheckAfterMs` / `signInCheckEveryMs` |
| L-098 | Sign-out "since" slack | :249,286 | launchedAt - 5 s | Only dialogs from this launch count | 63ff388 | TUNING | (fixed) |
| L-099 | Launch gap per machine | :45,383-388 | 15 s since the machine's previous launch | Prevents the session race that signs the account out | d372909; mem:gateway-concurrent-launch-race | SAFETY-RAIL (ALREADY-CONFIGURABLE) | `openPlace.launchGapMs` (warn below 15 s) |
| L-100 | Launches serialized per machine | :93,302-311,445 | machine lock chain | One decision at a time per machine | 72de798 | SAFETY-RAIL | (fixed) |
| L-101 | One decision per (machine, place) | :91,443-447 | in-flight map | Concurrent callers share one result | header comment | SAFETY-RAIL | (fixed) |
| L-102 | Never open a place twice | :321-349 | listed OR running as a process means no launch | Prevents launch loops for MCP-off windows | header comment, 72de798 | SAFETY-RAIL | (fixed) |
| L-103 | PID reuse tolerance | :332 | process younger than launch - 60 s is someone else | | comment | TUNING | (fixed) |
| L-104 | Launch record TTL / cap | :49-50,104-106 | 24 h, 300 records (non-terminal kept) | `<data>/launches.json` | 72de798 | TUNING | `openPlace.recordTtlHours` / `recordLimit` |
| L-105 | Terminal outcomes | :52 | connected, open_without_mcp, failed, closed | | 72de798 / 8185413 | PLATFORM | (internal) |
| L-106 | "closed" skips the cooldown | :531-539 | markClosed | close_studio, then reopen at once | 8185413 | POLICY | (fixed) |
| L-107 | Closed-window listing ignored | :101-102 | skip a closed target_studio_id | Proxy may list a dead window for a few seconds | comment | PLATFORM | (fixed) |
| L-108 | Universe lookup | :64-70 | `apis.roblox.com/universes/v1/places/<id>/universe`, 10 s timeout; 404/400 = no place | | 72de798 | PLATFORM | `roblox.endpoints.universeLookup` |
| L-109 | Refuse if universe lookup fails | :372 | refused, "pass universe_id" | | 72de798 | POLICY | (fixed) |
| L-110 | Path rules | :139-141 | no `\0 \r \n "`; absolute Windows or POSIX path; .rbxl/.rbxlx | | 72de798 | SAFETY-RAIL | (fixed) |
| L-111 | 'win' in example text | :126 | "(e.g. 'win')" | Error text names the user's machine | 72de798 | SETUP-SPECIFIC | text: use a configured machine name |
| L-112 | Example paths text | :140 | `C:\Users\me\Game.rbxl`, `/Users/me/Game.rbxl` | | 72de798 | AGENT-TEXT | text table |
| L-113 | Windows title match | :154-155 | title starts with `<full path> - ` | Matches a process to a file | comment | PLATFORM | (fixed) |
| L-114 | Close abandoned test copies | :220-236,255-256 | only gateway-launched test copies with a live pid+file | A copy that never connected is killed and its file deleted | 63ff388 | SAFETY-RAIL / POLICY | `openPlace.closeAbandonedTestCopies` |
| L-115 | Answer texts | :189-211,245,358,363,366,373 | e.g. "Only the user can fix this... Do not call open_place again"; "You may open one new copy; if that fails the same way, stop" | Agent policy written into answers | 72de798, 63ff388 | AGENT-TEXT / POLICY | text table + `openPlace.retryAfterAbandon` |
| L-116 | open_place description | :476 | text includes the cooldown minutes | | 72de798 | AGENT-TEXT | `tools.open_place.description` |
| L-117 | Recent launches shown | :467 | last 15 | Dashboard summary | unknown | TUNING | (fixed) |
| L-118 | Drain answers 'starting' | :497-500 | on restart | Agent re-polls the new process | comment | PLATFORM | (fixed) |
| L-119 | Undo baseline at first connect | :176-178,517-525 | onConnected -> setUndoBaseline (not test copies) | Basis for close_studio's unsaved check | 8185413 | POLICY | (fixed) |
| L-120 | Opening off per machine | server.js:1960 | backend `openPlace: false` | Refuses open_place there | server | ALREADY-CONFIGURABLE | `machines.<m>.allowOpenPlace` |

## place-hosts.js (per-OS process listing, launching, killing, file transfer, log scans)

| ID | Rule | file:line | Current value | What it does | Why | Class | Proposed key |
|---|---|---|---|---|---|---|---|
| L-121 | Command timeout | place-hosts.js:39 | 60 s | Every PowerShell/sh/ssh call | 72de798 | TUNING | `hosts.commandTimeoutMs` |
| L-122 | Binary read timeout | :40,198 | 5 min | readCapture over ssh | 72de798 | TUNING | `hosts.readTimeoutMs` |
| L-123 | Write timeout (generic) | :56,216 | 10 min | execWithInput default | 4ee1ceb | TUNING | `hosts.writeTimeoutMs` |
| L-124 | Place write timeout | :57-59 | 150 s | Copy delivery must fit in an MCP client's ~300 s call | comment, 4ee1ceb | TUNING | `testCopies.deliverTimeoutMs` |
| L-125 | Transfer stall watchdog | :213,227-229 | 30 s with no stdin progress | Fails fast instead of hanging | 4ee1ceb (igloo hang) | TUNING | `hosts.stallTimeoutMs` |
| L-126 | stdin chunk | :214 | 256 KB | | 4ee1ceb | TUNING | (fixed) |
| L-127 | PowerShell stdin as base64 lines | :257-269 | 48 KB lines read through `$input` | `[Console]` stdin hangs after ~4 KB over SSH | 4ee1ceb; mem:gateway-stdin-and-replayd-gotchas | PLATFORM | (fixed) |
| L-128 | Output marker | :41 | `GATEWAY_JSON:` | Finds the JSON result in noisy output | 72de798 | PLATFORM | (internal) |
| L-129 | Studio capture folder (Win) | :43 | `%LOCALAPPDATA%\Roblox\tmp-capture-storage` | video_capture artifacts | 72de798 / 4d204a8 | PLATFORM | `machines.<m>.paths.captureDir` |
| L-130 | Studio capture folder (Mac) | :44 | `~/Library/Roblox/tmp-capture-storage` | | 72de798 | PLATFORM | same |
| L-131 | Capture segment whitelist | :47,309-315 | `[A-Za-z0-9._-]+`, no `.` or `..` | Nothing else is read | comment | SAFETY-RAIL | (fixed) |
| L-132 | Test-copy folder (Win) | :49 | `%LOCALAPPDATA%\RAG\places` | Where copies land | 8b1bb59 | PLATFORM | `machines.<m>.paths.testCopies` |
| L-133 | Test-copy folder (Mac) | :50 | `~/.rag/places` | Also hard-coded in mac-control.swift (L-226) | 8b1bb59 | PLATFORM | same |
| L-134 | Places folder auto-purge | :51,331,458 | every file > 3 days old deleted on each write | Cleans the machine's places folder | 8b1bb59 | TUNING (destructive) | `testCopies.remoteKeepDays` |
| L-135 | Place file name whitelist | :52,286-289 | `^[A-Za-z0-9._-]+\.rbxlx?$` | writePlace refuses other names | comment | SAFETY-RAIL | (fixed) |
| L-136 | What counts as a test copy | :55 | path has `RAG/places`, `.rag/places` or `places/copies` and name `<a-z0-9->-<8d>-<6d>.rbxl` | Decides which windows sweeps may kill and whose files are deleted. No `.rbxlx` (bug) | 8b1bb59 | SAFETY-RAIL (implicit) | `testCopies.folders` (explicit registry of gateway-made files) |
| L-137 | Protocol launch string | :62-63 | `roblox-studio:1+launchmode:edit+task:EditPlace+placeId:N[+universeId:N]` | Published-place launch | 72de798 | PLATFORM | `studio.protocolTemplate` |
| L-138 | Command-line place parsing | :82-97 | `-placeId`, `placeId:`, quoted/bare/`file://` .rbxl | Which place a process shows | 72de798 | PLATFORM | (fixed) |
| L-139 | Mac Studio binary | :100-104 | next to StudioMCP in the backend args, else `/Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio` | | 72de798 | PLATFORM | `machines.<m>.paths.studio` |
| L-140 | Mac launch in background | :112-116 | `open -g [-n -a <bundle> --args -task EditFile -localPlaceFile <file>]` | No focus steal; -n forces a new instance | 9b94652; mem:no-os-input-on-mac | POLICY | `machines.<m>.launchInBackground` |
| L-141 | Mac file launch avoids `open <file>` | :10-16 | Studio binary with `-task EditFile` | The protocol stub exits after 120 s (Studio 0.741) | comment | PLATFORM | (fixed) |
| L-142 | Windows process name | :126-130 | `RobloxStudioBeta` / `RobloxStudioBeta.exe` via Get-Process + CIM | Studio process listing | 72de798 | PLATFORM | `studio.processName.windows` |
| L-143 | Mac process match | :340-349 | `/RobloxStudio.app/Contents/MacOS/RobloxStudio` | `ps -axww -o pid=,etime=,command=` | 72de798 | PLATFORM | `studio.processName.mac` |
| L-144 | Studio exe from registry | :154-155 | `HKCU\Software\Classes\roblox-studio\shell\open\command` | Finds the installed Studio | 72de798 | PLATFORM | `machines.<m>.paths.studio` override |
| L-145 | Remote Windows launch via scheduled task | :157-176 | task `StudioMCPGateway-Open-<guid>`, Interactive principal, battery-safe, no time limit, sleep 5 s, unregister | SSH runs in session 0, which has no desktop | 72de798 | PLATFORM | (fixed) |
| L-146 | Needs a logged-on desktop | :169,174 | explorer.exe in a session > 0 | Otherwise refused | 72de798 | PLATFORM | (fixed) |
| L-147 | PowerShell flags | :376 | `-NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand` | Every Windows call; AV may flag encoded commands | 72de798 | PLATFORM | (fixed; document) |
| L-148 | Local Windows launch via WMI | :421-441 | `Invoke-CimMethod Win32_Process Create`; fallback detached spawn | Studio isn't the gateway's child (Task Manager, restarts) | 9c90cb1; mem:lightweight-resources | PLATFORM | (fixed) |
| L-149 | Windows kill | :399-410 | `Stop-Process -Force`, wait 20 x 250 ms, +500 ms | Hard kill with no save | 72de798 | PLATFORM | (fixed; documented) |
| L-150 | Mac kill | :465-471 | SIGTERM, 12 x 0.25 s, then SIGKILL | Studio on a Mac ignores SIGTERM | comment | PLATFORM | `hosts.killGraceMs` |
| L-151 | Delete file + .lock on stop | :400-402,467 | only when isTestCopyFile | | e95f30d | POLICY | `testCopies.deleteOnClose` |
| L-152 | Sign-in log scan size | :274-275 | newest 8 Studio logs, last 6 matching lines, 200 chars | | 63ff388 | TUNING | `signIn.logsToScan` |
| L-153 | Sign-in log pattern | :276 | `StudioKeyEvents] (show login dialog [start] or login [end][success])` | Roblox log text | 63ff388 | PLATFORM (fragile) | `signIn.patterns` |
| L-154 | Studio log folder (Mac) | :277 | `~/Library/Logs/Roblox`, `*_Studio_*_last.log` | | 63ff388 | PLATFORM | `machines.<m>.paths.studioLogs` |
| L-155 | Studio log folder (Win) | :280-281 | `%LOCALAPPDATA%\Roblox\logs` | | 63ff388 | PLATFORM | same |
| L-156 | OS detection | :358-365 | explicit `os`; local = process.platform; remote: `.app/` or `/Applications/` = mac, `mcp.bat`, `%LOCALAPPDATA%` or `\Roblox` = windows; else none | Unknown OS means no place host | 72de798 | ALREADY-CONFIGURABLE (`os` per backend) | `machines.<m>.os` (required) |
| L-157 | ssh arg reuse | :371-373 | last arg = remote command, swapped out | No extra credentials | header comment | PLATFORM (assumption) | `machines.<m>.ssh` (structured) |
| L-158 | No agent text reaches a shell as code | :29-30,65-68 | ints, base64 (PS) or single-quoted (sh) | Injection guard | header comment | SAFETY-RAIL | (fixed) |
| L-159 | exec output caps | :183,200,243 | 4 MB stdout; 4000-char stderr tail; CLIXML filtered | | 72de798 | TUNING | (fixed) |
| L-160 | LOCALAPPDATA fallback | :381,394 | `~/AppData/Local` | | 72de798 | PLATFORM | (fixed) |
| L-161 | Remote Windows launch has no pid | :419 | pid null, identified later | | 72de798 | PLATFORM | (fixed) |

## studio-signin.js (is Studio signed in, from Studio's logs)

| ID | Rule | file:line | Current value | What it does | Why | Class | Proposed key |
|---|---|---|---|---|---|---|---|
| L-162 | Routine check interval | studio-signin.js:26 | 10 min | Every connected machine | 63ff388 | ALREADY-CONFIGURABLE | `signIn.checkEveryMs` |
| L-163 | Signed-out check interval | :28 | 30 s | Clears the alert soon after the user signs in | 63ff388 | ALREADY-CONFIGURABLE | `signIn.signedOutCheckEveryMs` |
| L-164 | Reuse a recent check | :30 | 10 s | | 63ff388 | ALREADY-CONFIGURABLE | `signIn.reuseMs` |
| L-165 | First check after start | :32 | 20 s | | 63ff388 | ALREADY-CONFIGURABLE | `signIn.startupDelayMs` |
| L-166 | Watch on/off | server.js:2932-2933 | on unless `signIn.enabled: false` | | 63ff388 | ALREADY-CONFIGURABLE | `signIn.enabled` |
| L-167 | Every login dialog = signed out | :61-85 | newest event wins; dialog means signed_out | Race losers are never excused | d372909 reverted 0149abe; mem:gateway-concurrent-launch-race | POLICY / SAFETY-RAIL | `signIn.treatDialogAsSignOut` (fixed true) |
| L-168 | Success beats a same-ms dialog | :80 | tie goes to success | | 63ff388 | TUNING | (fixed) |
| L-169 | Event strings | :36-39 | `StudioKeyEvents] show login dialog [start]`, `login [end][success]` | If Roblox changes them, the state becomes "unknown" and launches go ahead | 63ff388 | PLATFORM (fragile) | `signIn.patterns` |
| L-170 | Log line timestamp format | :40 | ISO-8601 Z at line start | | 63ff388 | PLATFORM | (fixed) |
| L-171 | "unknown" never clears a known state | :131-132 | keeps the previous state | | comment | SAFETY-RAIL | (fixed) |
| L-172 | Persisted across restarts | :102-119 (file `<data>/sign-in.json`) | loaded with checkedAt 0 | A restart re-checks before the first launch | d372909 | SAFETY-RAIL | (fixed) |
| L-173 | Check before launch | :187-192 | unchecked or signed_out machines checked first | | d372909 | SAFETY-RAIL | (fixed) |
| L-174 | Only the user can clear it | :218 | "Open Roblox Studio on X and sign in" | No automatic re-login | 63ff388 | POLICY | (fixed) |
| L-175 | Machines checked | server.js:799 | enabled and connected | | 63ff388 | POLICY | (fixed) |
| L-176 | Signed-out message | :88 | "Studio on <m> is signed out: sign in" | Shared by errors, status, alert | 841b456 | AGENT-TEXT | text table |

## playtest-queue.js (wait_for_playtest FIFO per Studio)

| ID | Rule | file:line | Current value | What it does | Why | Class | Proposed key |
|---|---|---|---|---|---|---|---|
| L-177 | Default wait | playtest-queue.js:31 | 100 s | Long-poll length | 72de798 | ALREADY-CONFIGURABLE | `playtest.waitMs` |
| L-178 | Max wait | :32 | 110 s | Clamp | 72de798 | ALREADY-CONFIGURABLE | `playtest.maxWaitMs` |
| L-179 | Poll / sweep interval | :34,199 | 3 s | Re-reads Studio state | 72de798 | ALREADY-CONFIGURABLE | `playtest.pollMs` |
| L-180 | Unpolled ticket TTL | :36,170-172 | 60 s | Ticket dropped | 72de798 | ALREADY-CONFIGURABLE | `playtest.waitingTtlMs` |
| L-181 | Grant TTL | :38,186-187 | 120 s to start Play | Turn expires | 72de798 | ALREADY-CONFIGURABLE | `playtest.grantTtlMs` |
| L-182 | Starting turn doesn't expire | :444-445 | while start_stop_play runs | | comment | TUNING | (fixed) |
| L-183 | Ended tickets remembered | :41 | 200 | Late callers are told why | 72de798 | TUNING | (fixed) |
| L-184 | Edit/Play "settled" | :43-44 | Edit: mode Edit with Edit DM; Play: Client+Server DMs | When a turn starts and ends | 72de798 | PLATFORM | (fixed) |
| L-185 | Queue is advisory | :8-11,439-458 | start_stop_play is never refused | Only cooperating agents queue | header | POLICY | `playtest.enforceQueue` |
| L-186 | Play off per Studio | :16-19,99-109 | `agentPlay: false` per backend: refuse, end tickets | | 72de798 | ALREADY-CONFIGURABLE | `machines.<m>.agentPlay` |
| L-187 | autoPick exclusion | server.js:2376-2386 | `autoPick: false` per backend: never picked | Keeps the user's own Studio out | server | ALREADY-CONFIGURABLE | `machines.<m>.autoPick` |
| L-188 | Gateway picks the shortest wait | :352-400 | idle first, then fewest ahead; ties by id | | 72de798+ | POLICY | (fixed) |
| L-189 | Refuse to guess the game | :372-384 | candidates hold >1 place means `ambiguous_place` | Never hands out another game | comment | SAFETY-RAIL | (fixed) |
| L-190 | Move cap per call | :422 | 3 re-picks | | unknown | TUNING | (fixed) |
| L-191 | Label length | :299,408 | 120 chars | | unknown | TUNING | (fixed) |
| L-192 | Closed Studio ends the turn | :122-141 | holder and picked tickets end | 1a76bfc ("clear holders whose Studio is gone") | 1a76bfc | POLICY | (fixed) |
| L-193 | Queue texts | :225-251,470 | "YOUR TURN", "STILL WAITING", "Never use autoPick: false Studios unless the user asked" | Agent instructions | 72de798 | AGENT-TEXT | text table |

## scripted-playtests.js (run_playtest)

| ID | Rule | file:line | Current value | What it does | Why | Class | Proposed key |
|---|---|---|---|---|---|---|---|
| L-194 | Max parallel copies | scripted-playtests.js:29 | 3, across all callers | Slot limit | 1a76bfc | ALREADY-CONFIGURABLE | `scriptedPlaytests.maxCopies` |
| L-195 | Schema caps copies at 3 | :524 | `maximum: 3` | Ignores the config value | 1a76bfc | AGENT-TEXT (inconsistent) | derive from maxCopies |
| L-196 | Gap between copy opens | :30,291-306 | 12 s per gateway (not per machine) | Second gap; now shorter than launchGapMs 15 s, which wins | 1a76bfc; mem:gateway-concurrent-launch-race | TUNING (redundant) | merge into `openPlace.launchGapMs` |
| L-197 | Harness boot timeout | :31,358-363 | 120 s | Play start to harness ready | 1a76bfc | ALREADY-CONFIGURABLE | `scriptedPlaytests.bootTimeoutMs` |
| L-198 | Suite run timeout | :32,375 | 600 s | | 1a76bfc | ALREADY-CONFIGURABLE | `scriptedPlaytests.suiteTimeoutMs` |
| L-199 | Unit run timeout | :33 | 120 s | | 1a76bfc | ALREADY-CONFIGURABLE | `scriptedPlaytests.unitTimeoutMs` |
| L-200 | Report folder | :34 | `~/.t3/userdata/attachments/release-checks` | the user's T3 Code attachments folder | 1a76bfc | SETUP-SPECIFIC | `scriptedPlaytests.reportDir` |
| L-201 | Harness folder paths | :37-38 | `src/Common/Server/Services/Core/PlayTest`, `src/Server/...`, client equivalents | the user's Framework layout (Knit) | 1a76bfc | SETUP-SPECIFIC | `scriptedPlaytests.layout.{serverDirs,clientDirs}` |
| L-202 | Harness file names | :76-82 | `Service.lua`, `Controller.lua`, `Runner.lua` (Runner via Controller's realpath) | | 1a76bfc | SETUP-SPECIFIC | `scriptedPlaytests.layout.files` |
| L-203 | Test folders | :86-88 | `Units`, `Suites`; `.server`/`.client` excluded | | 1a76bfc | SETUP-SPECIFIC | `scriptedPlaytests.layout.folders` |
| L-204 | In-place injection | :104-153 | finds Folders named `PlayTest` holding `Service`/`Controller`; deletes and rewrites Units/Suites | Tests always come from disk | 1a76bfc; mem:scripted-playtests | SETUP-SPECIFIC | (layout) |
| L-205 | Ready protocol | :160-171 | `ReplicatedStorage.PlayTest`, player attribute `PlayTestReady`, character PrimaryPart; 20 s loop, 0.25 s | | 1a76bfc | SETUP-SPECIFIC | `scriptedPlaytests.protocol` |
| L-206 | Request/response protocol | :173-191 | attributes `Request`/`Response`, Target "Suites"; 20 s, 0.2 s | | 1a76bfc | SETUP-SPECIFIC | same |
| L-207 | Per-step execute_luau timeouts | :329,360,372,376,392 | inject 60 s, ready 40 s, send 30 s, poll 40 s, logs 20 s | | 1a76bfc | TUNING | `scriptedPlaytests.stepTimeouts` |
| L-208 | Copy open wait | :296 | 150 s | wait_seconds to open_test_copy | 1a76bfc | TUNING | (derive) |
| L-209 | Turn retries | :342-347 | 100 s wait + 3 re-polls | | 1a76bfc | TUNING | (fixed) |
| L-210 | Console errors kept | :40,202,205,395 | 15 errors, 400 chars each, from Play start - 5 s | | 1a76bfc | TUNING | `scriptedPlaytests.maxErrors` |
| L-211 | Always a fresh copy | :3-5,315 | never reuses a copy | The saved place changes in Studio without the repo knowing | 9effae8 | POLICY | (fixed) |
| L-212 | Units only on the first copy, clip too | :432-433 | i === 0 | | 1a76bfc | POLICY | (fixed) |
| L-213 | Default: units when suites = all | :419-421 | | | 1a76bfc | POLICY | (fixed) |
| L-214 | "all" = one project per repo | :468-482 | dedupe by repo folder | | 1a76bfc | POLICY | (fixed) |
| L-215 | Uncommitted count excludes tests | :260 | ignores `PlayTest/(Units or Suites)` paths | | 1a76bfc | SETUP-SPECIFIC | (layout) |
| L-216 | Report naming | :459-465 | `<game>-YYYY-MM-DD-HHMM.md/.json`, local time | | 1a76bfc | TUNING | (fixed) |
| L-217 | Description cites a skill | :516 | "Layout and format: the playtesting skill" | Assumes the user's Claude skill exists | 1a76bfc | AGENT-TEXT / SETUP-SPECIFIC | `tools.run_playtest.description` |

## studio-closer.js (close_studio)

| ID | Rule | file:line | Current value | What it does | Why | Class | Proposed key |
|---|---|---|---|---|---|---|---|
| L-218 | Only gateway-opened windows | studio-closer.js:130-135 | refuse without `user_studio: true` | Protects the user's own Studio | 8185413 | SAFETY-RAIL | `close.requireUserFlagForUserStudios` |
| L-219 | Never close during a playtest | :137-145 | held turn or mode != Edit | | 8185413 | SAFETY-RAIL | (fixed) |
| L-220 | Unsaved-work check | :38-82,148-155 | refuse "edited"/"unknown" without `discard_unsaved: true` | Closing is a hard kill | 8185413 | SAFETY-RAIL | `close.requireDiscardFlag` |
| L-221 | Team Create counts as safe | :79 | Players > 0 in Edit = Team Create, edits already sent | Old Drafts mode could lose drafts | comment | POLICY (assumption) | `close.trustTeamCreate` |
| L-222 | No baseline means unknown | :80 | windows the gateway didn't launch | | comment | SAFETY-RAIL | (fixed) |
| L-223 | Process pick for close | :108-122 | recorded pid (not 60 s younger, same place), else a unique match; several = refuse | | comment | SAFETY-RAIL | (fixed) |
| L-224 | Hidden alias close_test_copy | :187-192,210 | test copies only | Old agents | 8185413 | POLICY | (drop in rebuild) |
| L-225 | Close texts | :50-55,134,140,144,154,196 | unsaved_note strings, tool description | | 8185413 | AGENT-TEXT | text table |

## rojo-projects.js (one `rojo serve` per project; Multiplex plugin API)

| ID | Rule | file:line | Current value | What it does | Why | Class | Proposed key |
|---|---|---|---|---|---|---|---|
| L-226 | Manager port | rojo-projects.js:22 | 34871 | Where the RojoMultiplex plugin finds the project list | 3c6e053 (Rojo Multiplex import) | ALREADY-CONFIGURABLE (plugin expects 34871) | `rojo.managerPort` |
| L-227 | First project port | :23,237-241 | 34900 upward, skipping the manager port | | 3c6e053 | ALREADY-CONFIGURABLE | `rojo.portStart` |
| L-228 | Poll / idle poll | :24,356 | 2 s; idle 5 x 2 s | | 3c6e053; mem:lightweight-resources | ALREADY-CONFIGURABLE | `rojo.pollMs` / `idlePollMs` |
| L-229 | Start timeout | :25,312 | 60 s | Then "running but not answering" | 3c6e053 | ALREADY-CONFIGURABLE | `rojo.startTimeoutMs` |
| L-230 | Log caps | :26-27 | 500 lines / 1 MB | | 3c6e053 | ALREADY-CONFIGURABLE | `rojo.maxLogLines` / `maxLogBytes` |
| L-231 | Serve on loopback only | :270 | `--address 127.0.0.1` | | 3c6e053 | SAFETY-RAIL | (fixed) |
| L-232 | Detached, adopted across restarts | :7-9,525-544 | survive restart; stopped on quit | Studios stay synced | header | POLICY | `rojo.stopOnQuit` |
| L-233 | Only kill real Rojo | :149-160 | image `rojo` or `rojo-<hash>` (tasklist/ps) | Saved pids may be reused after reboot | comment | SAFETY-RAIL | (fixed) |
| L-234 | Kill tree | :162-172 | `taskkill /T /F` or SIGTERM process group | | 3c6e053 | PLATFORM | (fixed) |
| L-235 | Crash restart backoff | :329 | 1 s x 2^n, max 30 s | | 3c6e053 | TUNING | `rojo.restartMaxMs` |
| L-236 | Probe | :127-144 | GET /api/rojo, 1 s timeout, 64 KB, msgpack or JSON | | 3c6e053 | PLATFORM | (fixed) |
| L-237 | Project ids | :64-69 | `<slug>-<sha1(path)[0:7]>` (same as Multiplex) | | 3c6e053 | PLATFORM | (fixed) |
| L-238 | Plugin install folder | :495 | `%LOCALAPPDATA%\Roblox\Plugins\RojoMultiplex.rbxm` | Windows-only; on a Mac hub it resolves to the relative path `Roblox/Plugins` | 3c6e053 | PLATFORM (bug off Windows) | `machines.<hub>.paths.plugins` |
| L-239 | CORS * on the plugin API | :485-486 | `Access-Control-Allow-Origin: *` | Any web page can read the project list (paths) | 3c6e053 | POLICY (info leak) | `rojo.corsOrigins` |
| L-240 | Rojo binary | server.js:2810 | env RAG_ROJO / ROJO_MULTIPLEX_ROJO, bundled, else `rojo` | | 3c6e053 | ALREADY-CONFIGURABLE (env) | `rojo.command` |

## rojo-tools.js (rojo_projects, rojo_project, rojo_connect)

| ID | Rule | file:line | Current value | What it does | Why | Class | Proposed key |
|---|---|---|---|---|---|---|---|
| L-241 | Plugin automation version | rojo-tools.js:10 | needs AutomationVersion >= 2 | Older plugin refused for connect | 3c6e053 | PLATFORM | (fixed) |
| L-242 | Plugin contract | :12-39 | `CoreGui.RojoMultiplex` Connect/Disconnect/GetStatus, `accept = true` | Skips the plugin's confirm prompt | 3c6e053 | POLICY | `rojo.autoAcceptInitialSync` |
| L-243 | Rojo only on the hub | :50-54,137-138; server.js:1021 | `rojoMachines()` = [hub] | Remote Studios can't sync | comment | POLICY | `machines.<m>.rojo` |
| L-244 | Start wait | :72,107,124 | default 20 s, 0-60 | | 3c6e053 | TUNING | `rojo.toolWaitSeconds` |
| L-245 | Connect timeout | :87,146,152 | default 45 s, 5-90; Luau +20 s | | 3c6e053 | TUNING | `rojo.connectTimeoutSeconds` |
| L-246 | 'win' fallback example | :84 | `'win:<id>'` | | 3c6e053 | SETUP-SPECIFIC | use the configured hub name |
| L-247 | Rojo tool texts | :59-91,126 | "ask the user before stopping one you did not start", "Not the user's Studio (autoPick: false) unless they asked" | | 3c6e053 | AGENT-TEXT | text table |

## doorway.mjs (front door that holds requests across restarts)

| ID | Rule | file:line | Current value | What it does | Why | Class | Proposed key |
|---|---|---|---|---|---|---|---|
| L-248 | Bind host | doorway.mjs:28 | 127.0.0.1 | | 72de798 | SAFETY-RAIL | (fixed) |
| L-249 | Hold window | :29 | 120 s | Requests wait for the gateway | 72de798 | ALREADY-CONFIGURABLE (doorway.json) | `doorway.holdMs` |
| L-250 | Warm-up gate | :30,85-95,183 | 30 s; POST /mcp waits until no machine is "connecting" (polls /api/status, 250 ms / 2 s) | | 72de798 | ALREADY-CONFIGURABLE | `doorway.warmMs` |
| L-251 | Orphan exit | :31,262-271 | exits after 30 min with no gateway and nothing waiting; checked every 30 s | | 72de798 | ALREADY-CONFIGURABLE | `doorway.orphanExitMs` |
| L-252 | Max body | :32 | 300 MB ("above the relay's 256 MB") | Coupled to the server's relay limit | comment | TUNING | derive from `transfer.maxBytes` |
| L-253 | Retry interval | :33 | 250 ms | | 72de798 | TUNING | `doorway.retryMs` |
| L-254 | Never replay non-GET | :11-16,201-205 | a lost POST becomes a 502 "may or may not have run" | Uploads and tool calls never run twice | header | SAFETY-RAIL | (fixed) |
| L-255 | Draining header | :24,157-161 | `x-gateway-draining` | Old process didn't touch the request | header | PLATFORM | (fixed) |
| L-256 | Server timeouts | :251-254 | keepAlive 5 s, requestTimeout 0, headers 60 s | | 72de798 | TUNING | (fixed) |
| L-257 | Stop needs token | :230 | header `x-doorway-token` | | 72de798 | SAFETY-RAIL | (fixed) |
| L-258 | Doorway error texts | :192,204,210 | "Is the desktop app running?" etc., JSON-RPC code -32000 | | 72de798 | AGENT-TEXT | text table |

## updates.js (hub fetches app releases for devices)

| ID | Rule | file:line | Current value | What it does | Why | Class | Proposed key |
|---|---|---|---|---|---|---|---|
| L-259 | Release repo | updates.js:17 | `CountMyBands/roblox-agent-gateway` (private) | the user's GitHub repo | 3c6e053 | SETUP-SPECIFIC (ALREADY-CONFIGURABLE) | `updates.repo` / public feed URL |
| L-260 | Needs `gh` logged in | :2-9,42-53 | GitHub CLI with access to the private repo | Strangers can't fetch | header | SETUP-SPECIFIC / PLATFORM | `updates.source` (gh, https) |
| L-261 | On by default | server.js:2970 | enabled unless `updates.enabled: false` | Runs `gh` every 10 min | 3c6e053 | ALREADY-CONFIGURABLE | `updates.enabled` |
| L-262 | Check interval | :18 | 10 min | | 3c6e053 | ALREADY-CONFIGURABLE | `updates.checkMinutes` |
| L-263 | Versions kept | :19,127-128 | 2 | | 3c6e053 | ALREADY-CONFIGURABLE | `updates.keepVersions` |
| L-264 | gh binary paths | :42-47 | `%ProgramFiles%\GitHub CLI\gh.exe`, /opt/homebrew/bin, /usr/local/bin, /usr/bin, else PATH | | 3c6e053 | PLATFORM | `updates.ghPath` |
| L-265 | gh timeout | :49 | 10 min, 16 MB buffer | | 3c6e053 | TUNING | (fixed) |
| L-266 | SHA-256 verified | :116-119 | against latest.json | | 3c6e053 | SAFETY-RAIL | (fixed) |
| L-267 | Asset name whitelist | :115 | `[A-Za-z0-9._-]+` | | 3c6e053 | SAFETY-RAIL | (fixed) |
| L-268 | Version format | :23-28 | x.y.z; anything else sorts as 0.0.0 | | 3c6e053 | PLATFORM | (fixed) |
| L-269 | Rename retry | :75-83 | 20 x 250 ms on EPERM/EACCES/EBUSY | Antivirus holds new files | comment | PLATFORM | (fixed) |

## video-capture.js (copies Studio's video_capture output to the hub)

| ID | Rule | file:line | Current value | What it does | Why | Class | Proposed key |
|---|---|---|---|---|---|---|---|
| L-270 | Recording retention | video-capture.js:24; server.js:827 | 7 days (0 = forever) | `<data>/recordings` swept | 72de798 / 4d204a8 | ALREADY-CONFIGURABLE | `recording.keepDays` |
| L-271 | Sweep interval | :29 | 1 h | | 4d204a8 | TUNING | (fixed) |
| L-272 | Capture root name | :27 | `tmp-capture-storage` | Only files below it are copied | 4d204a8 | PLATFORM / SAFETY-RAIL | (fixed) |
| L-273 | Stop recording before play stops | :106-126 | auto video_capture stop; result kept for the agent's own stop | Nothing lost | 4d204a8; mem:studio-0745-capture-broken | POLICY | `recording.stopWithPlay` |
| L-274 | Folder naming | :77-79 | uuid from the path, else recording_id, else `capture-<ts>` | | 4d204a8 | TUNING | (fixed) |
| L-275 | Never record on win | mem:studio-0745-capture-broken | not in lib (agent instructions) | | the user (angry when a playtester recorded on his PC) | SETUP-SPECIFIC | `machines.<m>.allowRecording` |

## call-history.js (History page)

| ID | Rule | file:line | Current value | What it does | Why | Class | Proposed key |
|---|---|---|---|---|---|---|---|
| L-276 | Calls kept | call-history.js:15 | 2000 | | 72de798 | ALREADY-CONFIGURABLE | `history.limit` |
| L-277 | File rotation | :17,68 | 5 MB, rotated to one `.old` at startup | | 72de798 | ALREADY-CONFIGURABLE | `history.maxFileBytes` |
| L-278 | Arg trimming | :22-24 | strings 400, arrays 20, depth 3 | | 72de798 | TUNING | `history.argLimits` |
| L-279 | Preview / error length | :25-26 | 300 / 1500 chars | | 72de798 | TUNING | same |
| L-280 | Intent length | :27 | 500 chars | | 72de798 | TUNING | same |
| L-281 | target_studio_id stripped | :93 | removed from stored args | Shown as its own field | comment | POLICY | (fixed) |
| L-282 | List default | :135 | 500 newest | | unknown | TUNING | (fixed) |
| L-283 | Gateway's own calls not recorded | :3-6 | probes, chunks and polling go to the activity log | | header | POLICY | (fixed) |

## device-simulator.js (set_emulated_device)

| ID | Rule | file:line | Current value | What it does | Why | Class | Proposed key |
|---|---|---|---|---|---|---|---|
| L-284 | Stop words | device-simulator.js:11,37 | off, none, stop, pc | Turn emulation off | agents used OS clicks (header) | AGENT-TEXT | (fixed) |
| L-285 | Landscape = LandscapeLeft | :65 | | | unknown | PLATFORM | (fixed) |
| L-286 | Datamodel fallback | :99-102 | Edit, then Client when the error says so | | comment | PLATFORM | (fixed) |
| L-287 | Needs StudioDeviceSimulatorService | :15-16 | else "update Roblox Studio" | | header | PLATFORM | (fixed) |
| L-288 | Tool text | :114,119 | "never click Studio's UI", examples iphone_16 / ipad_a16 / xbox / hd_1080, "not the user's Studio" | | mem:no-os-input-on-mac | AGENT-TEXT | text table |

## fetch-failure.js

| ID | Rule | file:line | Current value | What it does | Why | Class | Proposed key |
|---|---|---|---|---|---|---|---|
| L-289 | Firewall diagnosis | fetch-failure.js:13,32-34 | EACCES/EPERM: "a firewall ... (such as Bitdefender) is blocking this program" | Names the user's antivirus | 72de798 | AGENT-TEXT / SETUP-SPECIFIC (mild) | text table |
| L-290 | Bare fetch messages | :10 | "fetch failed", "terminated" | Unwraps the cause | 72de798 | PLATFORM | (fixed) |

## luau.js

| ID | Rule | file:line | Current value | What it does | Why | Class | Proposed key |
|---|---|---|---|---|---|---|---|
| L-291 | Dot-path resolution | luau.js:4-28 | split on `.`, falls back to GetService at root | Names containing dots can't be addressed | 72de798 | PLATFORM | (fixed; document) |
| L-292 | Template placeholders verbatim | :35-37 | `__NAME__` replaced with no quoting | Callers must pre-quote | comment | SAFETY-RAIL (convention) | (fixed) |

## machine-control.js (machine_screenshot)

| ID | Rule | file:line | Current value | What it does | Why | Class | Proposed key |
|---|---|---|---|---|---|---|---|
| L-293 | No OS input at all | machine-control.js:8-11 | machine_input removed | People work on those machines | 9b94652; mem:no-os-input-on-mac | POLICY | `machines.<m>.allowOsInput` (default off) |
| L-294 | Screenshot only via the app | :1-6,46-51 | device call `screen.capture`; never over ssh | macOS TCC attributes it to the app | 242c870; mem:mac-permissions-one-app | PLATFORM | (fixed) |
| L-295 | Screenshot timeout | :56 | 45 s | | 242c870 | TUNING | (fixed) |
| L-296 | Saved to | :29,62 | `<data>/screenshots/<machine>-<iso>.png/jpg` | Shared with saved-images (7-day purge) | 242c870 | PLATFORM | `dataRoot` |
| L-297 | Permission text | :21 | macOS Settings path; "never fall back to ssh, screencapture or another machine" | | 242c870 | AGENT-TEXT | text table |
| L-298 | 'agent' example | :79 | "e.g. 'agent'" | the user's Mac name | 242c870 | SETUP-SPECIFIC | use a configured name |

## relay-forward.js (ssh -R for the transfer relay)

| ID | Rule | file:line | Current value | What it does | Why | Class | Proposed key |
|---|---|---|---|---|---|---|---|
| L-299 | Forward spec | relay-forward.js:21-24 | `ssh -v -N -o ExitOnForwardFailure=yes -R 127.0.0.1:P:127.0.0.1:P` + backend args minus the last | One HTTP allow-list entry for every machine | 42c7542 | PLATFORM | (fixed) |
| L-300 | Relay port | server.js:746 | `transfer.port` = port + 3 = 4750 | | 42c7542 | ALREADY-CONFIGURABLE | `transfer.port` |
| L-301 | Backoff | :16-19 | 2 s doubling to 60 s; reset after 60 s up | | 42c7542 | TUNING | `transfer.forwardBackoff` |
| L-302 | ssh output parsing | :53-57 | "remote forward success" and failure phrases | OpenSSH -v text | 42c7542 | PLATFORM (fragile) | (fixed) |
| L-303 | When a forward runs | server.js:1038-1039 | remote, command named ssh(.exe), no `transferUrl`, `relayForward` unset | | 42c7542 | ALREADY-CONFIGURABLE | `machines.<m>.relayForward` |
| L-304 | Relay vs inline choice | server.js (not lib) | relay preflight per machine/Studio; inline chunks 90 000 / 200 000 chars | Out of this scope; see server inventory | server | TUNING | `transfer.*` |

## request-guard.js (who may call the dashboard API)

| ID | Rule | file:line | Current value | What it does | Why | Class | Proposed key |
|---|---|---|---|---|---|---|---|
| L-305 | Loopback Host check | request-guard.js:14,49 | Host must be 127.0.0.1, localhost or ::1 | Blocks DNS rebinding | e95f30d | SAFETY-RAIL | (fixed) |
| L-306 | Origin check on changes | :50-55 | non-GET with a foreign Origin refused | Blocks cross-site form posts | e95f30d | SAFETY-RAIL | (fixed) |
| L-307 | Hub-only routes | :19-34 | reveal keys/cookie, accounts, assets config, add/edit backends, device settings/pair/routes, rojo add/plugin, quit | Devices can't touch secrets or spawned commands | e95f30d / 3c6e053 | SAFETY-RAIL | `devices.permissions` (visible list) |
| L-308 | Device changes need Bearer | :65 | a cookie alone can't change anything | | 3c6e053 | SAFETY-RAIL | (fixed) |
| L-309 | Gaps in HUB_ONLY | :26-27 | POST `/api/backends/:name/...` (e.g. maxTestCopies), rojo start/stop, device enable/disable allowed from devices | Not listed, so allowed | (observation) | POLICY | review |

## saved-images.js (images saved on the hub; save_image)

| ID | Rule | file:line | Current value | What it does | Why | Class | Proposed key |
|---|---|---|---|---|---|---|---|
| L-310 | Image retention | saved-images.js:14,24-33 | 7 days, pruned at most hourly | `<data>/screenshots` | 81d3625 | TUNING | `images.keepDays` |
| L-311 | Remembered images | :15 | 200 | For `from_tool` | 81d3625 | TUNING | (fixed) |
| L-312 | Save every returned image | :40-74 | always, with a "saved at" line | Antivirus flags base64 decoding in PowerShell | 81d3625 | POLICY | `images.saveAll` |
| L-313 | Source must be a saved image | :100-101 | inside `<data>/screenshots` | | 81d3625 | SAFETY-RAIL | (fixed) |
| L-314 | Destination anywhere on the hub | :113-121 | any absolute path ending .png/.jpg/.jpeg; overwrite needs a flag | Agents can write images anywhere on the hub | 81d3625 | POLICY | `images.allowedDestinations` |
| L-315 | "7 days" in text | :110 | hard-coded in the error | Duplicates KEEP_MS | 81d3625 | AGENT-TEXT | derive |

## studio-identity.js (naming Studios that can't be asked)

| ID | Rule | file:line | Current value | What it does | Why | Class | Proposed key |
|---|---|---|---|---|---|---|---|
| L-316 | Window title format | studio-identity.js:39,81 | `<place or file> - Roblox Studio` | Matches processes to Studios (Windows only; Mac titles are null) | 72de798 | PLATFORM | (fixed) |
| L-317 | Listed-name format | :25-29 | `Name (placeId: 123)` | Proxy naming | 72de798 | PLATFORM | (fixed) |
| L-318 | Candidates shown | :72 | 6 | | unknown | TUNING | (fixed) |
| L-319 | Unpublished = "Game" | :85-90 | named after the file when one candidate | | comment | PLATFORM | (fixed) |

## studio-mcp-path.js (keeps a Windows backend on the current StudioMCP.exe)

| ID | Rule | file:line | Current value | What it does | Why | Class | Proposed key |
|---|---|---|---|---|---|---|---|
| L-320 | Silent command swap | studio-mcp-path.js:14,43-51 | a command under `Roblox\Versions\version-*\StudioMCP.exe` is replaced (and logged) | Studio updates move the exe; win's config pinned an old one | 4d204a8; mem:studio-0745-capture-broken | POLICY (overrides user config) | `machines.<m>.followStudioUpdates` |
| L-321 | Registry lookup | :17-24 | `reg query HKCU\...\roblox-studio\shell\open\command`, 10 s | | 4d204a8 | PLATFORM | (fixed) |
| L-322 | Newest version folder | :27-40 | by StudioMCP.exe mtime | Fallback | 4d204a8 | PLATFORM | (fixed) |

## target-health.js (per-Studio circuit breaker)

| ID | Rule | file:line | Current value | What it does | Why | Class | Proposed key |
|---|---|---|---|---|---|---|---|
| L-323 | Probe timeout | target-health.js:15 | 8 s | list_roblox_studios place reads, re-checks, get_studio_state | 72de798 | ALREADY-CONFIGURABLE | `health.probeTimeoutMs` |
| L-324 | Call timeout | :18 | 90 s | Ordinary Studio tool calls | 72de798 | ALREADY-CONFIGURABLE | `health.callTimeoutMs` |
| L-325 | Strikes to quarantine | :21,64 | 2 (a full-timeout call counts as 2) | Calls fail fast after that | 72de798 | ALREADY-CONFIGURABLE | `health.quarantineAfter` |
| L-326 | Quarantine re-check | :23-24,71 | 15 s doubling to 120 s | | 72de798 | ALREADY-CONFIGURABLE | `health.quarantineMs` / `maxQuarantineMs` |
| L-327 | Immediate re-check after the first timeout | :80-84 | delay 0 | | comment | TUNING | (fixed) |
| L-328 | Auto-restart a machine when all its Studios are stuck | :25-27 (+server restartIfAllStuck) | at most every 10 min | Restarts the backend (drops its playtests) | 72de798 | ALREADY-CONFIGURABLE | `health.allStuckRestartCooldownMs` + `health.autoRestartBackend` |
| L-329 | Fail-fast text | :153 | "pick another target_studio_id..." | | 72de798 | AGENT-TEXT | text table |
| L-330 | Error length | :66 | 300 chars | | 72de798 | TUNING | (fixed) |

## recorder/mac-control.swift (rag-mac-control: permissions, windows, focus guard)

| ID | Rule | file:line | Current value | What it does | Why | Class | Proposed key |
|---|---|---|---|---|---|---|---|
| L-331 | Never posts input | mac-control.swift:19-20 | | | 9b94652; mem:no-os-input-on-mac | POLICY | `machines.<m>.allowOsInput` |
| L-332 | Focus guard test-copy rule | :103-112 | RobloxStudio with an argument containing `/.rag/places/` | Hard-coded duplicate of PLACES_DIR_MAC | 9b94652 | PLATFORM (coupled) | pass the folder from config |
| L-333 | "User picked it" heuristic | :128-138 | Cmd held, or flagsChanged < 0.4 s + keyDown < 1.5 s, or a click < 1.5 s on its window or the Dock | Otherwise the front is handed back | 9b94652 | TUNING | `focusGuard.userPickWindowMs` |
| L-334 | Second hand-back | :165-167 | again after 0.5 s | Studio re-takes the front as it finishes opening | comment | TUNING | (fixed) |
| L-335 | Focus guard on | electron side (not lib) | runs while the app runs | | 9b94652 | POLICY | `focusGuard.enabled` |
| L-336 | Window size filter | :60 | >= 200 x 150, layer 0 | Window picking for screenshots | 242c870 | TUNING | (fixed) |
| L-337 | Window ranking | :64 | on screen, titled, then largest | | 242c870 | TUNING | (fixed) |

## recorder/build-mac-tools.sh

| ID | Rule | file:line | Current value | What it does | Why | Class | Proposed key |
|---|---|---|---|---|---|---|---|
| L-338 | macOS minimum | build-mac-tools.sh:19 | `<arch>-apple-macos14.0` | Older Macs can't run the helper | 9b94652 | PLATFORM | build setting |
| L-339 | Arch override | :18 | env `RAG_MAC_ARCH`, else `uname -m` | | 9b94652 | ALREADY-CONFIGURABLE (env) | (build) |
| L-340 | Needs swiftc | :13 | Xcode or CLT | install:device on a Mac builds it | header | PLATFORM | (packaging) |

## Cross-references in server.js that lib rules depend on

These aren't in lib, but lib modules only behave as documented because of them.

| ID | Rule | file:line | Current value | What it does | Why | Class | Proposed key |
|---|---|---|---|---|---|---|---|
| L-341 | Play warm-up | server.js:2405-2425 | 30 s since the window connected (0 = off) | Holds start_stop_play | 9c90cb1; mem:mac-studio-play-crash (4% vs 0.3% crash) | SAFETY-RAIL (ALREADY-CONFIGURABLE) | `playtest.playWarmupSeconds` |
| L-342 | Hub machine | server.js:1010-1012 | `config.hub`, else the first local backend | Edits, Rojo, builds | 8185413 | ALREADY-CONFIGURABLE | `hub` |
| L-343 | Remote = ssh command | server.js:1022 | `remote: true` or a command named ssh(.exe) | | 42c7542 | ALREADY-CONFIGURABLE | `machines.<m>.remote` |
| L-344 | Example config names | config.json | `hub: "win"`, `playtestMachine: "mac"` (live: `agent`, `igloo`) | the user's machine names in the defaults | 8185413 | SETUP-SPECIFIC | onboarding wizard |

---

## Inconsistencies and bugs found while inventorying

- **`.rbxlx` test copies aren't test copies.** `isTestCopyFile` (place-hosts.js:55) ends in `\.rbxl$`, but test-copies.js:221 gives copies of `.rbxlx` sources a `.rbxlx` name. Those copies escape the idle, stray and unresponsive sweeps, the abandoned-copy close and file deletion. close_studio then treats them as ordinary gateway-launched windows and runs the unsaved-work checks on them.
- **Unused setting.** `testCopies.buildTimeoutMs` (test-copies.js:48) does nothing since Lune was removed.
- **Two launch gaps.** run_playtest's `openGapMs` (12 s, per gateway) and open_place's `launchGapMs` (15 s, per machine) overlap. The 15 s gap always wins.
- **Schema ignores config.** run_playtest's `copies` schema says `maximum: 3` whatever `scriptedPlaytests.maxCopies` is set to.
- **Plugin install off Windows.** rojo-projects.js:495 joins `process.env.LOCALAPPDATA || ""`, so on a Mac or Linux hub the plugin goes to a relative `Roblox/Plugins` folder under the gateway's working directory.
- **Duplicated path.** `~/.rag/places` is hard-coded in both place-hosts.js and mac-control.swift.
- **CORS.** The Rojo router sends `Access-Control-Allow-Origin: *`. Any local web page can GET the project list, which includes absolute repo paths. Writes are still blocked by the Origin check.
- **Devices can change some hub settings.** The HUB_ONLY list misses POST `/api/backends/:name/...` (maxTestCopies and similar), Rojo start/stop/restart, and device enable/disable/reconnect.
- **Uncommitted rule.** The Lune removal (merge_repo refused) exists only in the working tree. If another session discards it, the rule disappears without anyone noticing.

---

## (1) The 10 worst hidden rules for a stranger installing this

1. **Opening a test copy saves the user's own Studio first** (test-copies.js:291-298 + server.js saveLatest). Every `open_test_copy` and `run_playtest` calls `save_place` on every hub Studio that has the place open, with a 5-minute timeout. That touches the user's live place, Team Create included, and the user never sees a setting for it.
2. **Playtest routing refusals are built in** (test-copies.js:256-264). Once `playtestMachine` is set, the hub and every other machine are refused, with no fallback while the tester is down. The comment calls those other machines "people's own PCs", which is the user's household, not a general rule.
3. **Force-kill sweeps on timers nobody can see** (test-copies.js:35-47 + server sweep). A copy no tool has touched for 10 minutes is hard-killed (Stop-Process -Force / kill -9) and its file deleted. Strays go after 2 + 4 minutes, unresponsive copies after 5. An agent that thinks or waits longer than 10 minutes loses its copy.
4. **A filename regex decides what may be killed and deleted** (place-hosts.js:55). Any file in a `RAG/places`, `.rag/places` or `places/copies` folder named like `<x>-yyyymmdd-hhmmss.rbxl` counts as disposable. On top of that, every delivery purges files older than 3 days from the machine's places folder (place-hosts.js:331,458).
5. **Auto-updates point at the user's private GitHub repo through his `gh` login, and are on by default** (updates.js:17, server.js:2970). A stranger gets an error every 10 minutes, or would pull the user's builds if the repo were public.
6. **The dashboard is exposed off-box by default.** The device port 4760 listens on the LAN (`allowLan: true`) and is published to the whole tailnet with `tailscale serve` at startup (devices.js:34,675-680). Both need a device token, but neither was opted into.
7. **run_playtest only works with the user's Framework** (scripted-playtests.js:34-38,76-88,160-191). It hard-codes `src/Common/Server/Services/Core/PlayTest`, Service/Controller/Runner.lua, the `ReplicatedStorage.PlayTest` / `PlayTestReady` / Request-Response protocol and a `~/.t3/userdata/attachments/release-checks` report folder. Its description also points at a "playtesting skill" a stranger won't have.
8. **Sign-in detection depends on Roblox's exact log strings** (studio-signin.js:36-39, place-hosts.js:276). Every login dialog counts as a sign-out and refuses all launches on that machine until the user signs in by hand. If Roblox rewords the log line, the state silently becomes "unknown" and the protection is off.
9. **The configured StudioMCP command is swapped silently** (studio-mcp-path.js:43-51). A backend command under `Roblox\Versions\version-*` is replaced with whatever the registry or the newest version folder says. The change only goes to the log.
10. **Invisible launch waits and refusals** (place-launcher.js:36,45; scripted-playtests.js:30). Launches on one machine wait 15 s each (plus run_playtest's own 12 s gap). A place whose launch never connected is refused for 10 minutes. A window that isn't listed within 180 s is declared "open_without_mcp", and agents are told never to try again.

Runners-up: automatic backend restart when all of a machine's Studios are stuck (target-health.js:27). save_image may write any .png or .jpg anywhere on the hub (saved-images.js:113-121). Requests a device may make to change hub settings (request-guard.js gaps). Rojo connect auto-accepts the initial sync, which replaces the Studio's managed folders without a prompt (rojo-tools.js:25).

---

## (2) What each module does (for the architecture plan)

- **call-history.js**: Records every agent tool call: the intent it gave, the machine and place it ran on, trimmed arguments, and a preview or error. Running calls live in memory. Finished ones are appended to a JSON-lines file and the newest are reloaded at startup. Delta reads (epoch + count) feed the dashboard's History page.
- **device-simulator.js**: The `set_emulated_device` tool. It switches Studio's emulated device and orientation through `StudioDeviceSimulatorService` with an execute_luau script, trying the Edit datamodel and then the Client one. It replaced clicking Studio's Device dropdown with the real mouse.
- **devices.js**: Treats every machine as a "device". It runs the RAG client on the hub as a child over stdio, and accepts WebSocket connections from the desktop app on other machines over the LAN, Tailscale or manual URLs. It handles pairing (token hashes), heartbeats, restart backoff and hub-to-client RPC (`info`, `update`, `screen.capture`). It also serves the hub's dashboard to paired devices on the device port and owns the `list_devices` tool.
- **doorway.mjs**: A standalone, dependency-free front door that owns the public ports and forwards to the gateway. During restarts it holds requests for up to 120 s, gates `/mcp` until machines reconnect, never replays a non-GET request the gateway may have received, and exits after 30 minutes with no gateway behind it.
- **fetch-failure.js**: Turns Node's bare "fetch failed" into a message that includes the cause, and diagnoses OS or firewall refusals.
- **luau.js**: Shared Luau snippets (dot-path resolver) and helpers for quoting and filling templates.
- **machine-control.js**: The `machine_screenshot` tool. It asks the desktop app on a Mac (`screen.capture`) for a window or full-screen screenshot, so macOS attributes it to the app and never to ssh. There is deliberately no OS input.
- **place-hosts.js**: The per-OS adapter for each machine: local Windows (PowerShell, WMI launch), Windows over SSH (scheduled-task launch into the desktop session, base64-line stdin), and Mac local or over SSH (`ps`, `open -g`, kill/kill -9). It lists Studio processes and parses their places, checks files, launches Studio, stops it (deleting test-copy files), writes place files to the machine, reads capture files and scans Studio logs for sign-in events.
- **place-launcher.js**: The `open_place` tool. It never opens a place twice: a place that is listed or already running isn't relaunched. It serializes launches per machine with a 15 s gap, keeps a 10-minute cooldown after failed launches, persists launch records (pid, outcome, undo baseline) in launches.json, watches a new window until it connects or times out, fails fast on a signed-out Studio and closes abandoned test copies. It also answers `openedAs`, `markClosed` and `isStarting` for the other modules.
- **playtest-queue.js**: The `wait_for_playtest` tool. It keeps a FIFO of tickets per Studio, long-polls, grants a turn when the Studio is settled in Edit mode, and ends the turn when Edit returns. It can pick the eligible Studio with the shortest wait (respecting agentPlay and autoPick) and refuses ambiguous places. The queue is advisory: it watches Studio and never blocks start_stop_play.
- **relay-forward.js**: For each remote machine, a separate `ssh -N -R` that forwards that machine's 127.0.0.1:4750 to the hub's transfer relay, so one HTTP allow-list entry works everywhere. It parses `ssh -v` output for its state and retries with backoff.
- **request-guard.js**: Express middleware. Local requests must name a loopback host and may only change things from the dashboard's own origin. Device requests need a Bearer token for changes and are refused a hub-only list of routes (secrets, accounts, backends, pairing, Rojo add, quit).
- **rojo-projects.js**: Replaces Rojo Multiplex. It runs one detached `rojo serve` per .project.json on its own port, adopts the servers across restarts and stops them on quit, restarts crashed ones with backoff, and probes them (msgpack or JSON). It serves the Multiplex plugin's HTTP API on manager port 34871 and the dashboard's /api/rojo.
- **rojo-tools.js**: The agent tools `rojo_projects`, `rojo_project` (add, remove, start, stop, restart) and `rojo_connect`. Connect drives the RojoMultiplex plugin's CoreGui automation folder and auto-accepts the initial sync. These tools work on hub Studios only.
- **saved-images.js**: Writes every image a tool returns to `<data>/screenshots` and appends the path. The `save_image` tool copies one to any absolute .png or .jpg path on the hub, so agents never decode base64 in a shell. Images are purged after 7 days.
- **scripted-playtests.js**: The `run_playtest` tool. For each game, or "all", it opens fresh test copies (up to 3 in parallel) and injects the Framework PlayTest harness and the Units/Suites modules from disk. It runs units in Edit mode, then starts Play, waits for the harness, runs the suites through the attribute request/response protocol, collects LogService errors and an optional clip, stops and closes. The answer is pass/fail JSON, with an optional markdown/JSON release-check report.
- **studio-identity.js**: Pure functions that match unknown or unresponsive Studios to OS processes by elimination (place id, file, window title), name unpublished places after their file, and describe unidentified Studios.
- **studio-closer.js**: The `close_studio` tool. It closes test copies at once. Any other window passes three checks: launched by the gateway, or `user_studio: true`; no playtest running; and no unsaved edits, judged by comparing the undo history with the baseline taken at connect (Team Create counts as safe), or `discard_unsaved: true`. Closing is always a hard kill.
- **studio-mcp-path.js**: On a Windows backend whose command names a versioned StudioMCP.exe, swaps it for the current Studio's, from the registry or the newest Versions folder.
- **studio-signin.js**: Decides from Studio's own logs whether each machine is signed in (the newest "login dialog" or "login success" event). It checks on a schedule, every 30 s while signed out, and on demand before launches. State is persisted. It raises or clears the alert, and open_place and open_test_copy use it to refuse launches.
- **target-health.js**: A per-Studio circuit breaker. Timeouts add strikes. Two strikes quarantine the Studio so calls fail fast, and background re-checks back off from 15 s to 120 s. When every Studio on a machine is quarantined, the backend may be restarted at most once every 10 minutes.
- **test-copies.js**: The `open_test_copy` tool. It saves the hub Studios with the place open, downloads the latest saved version (Open Cloud key or cookie, reused for 60 s) or takes a hub .rbxl, copies it to a uniquely named file, delivers it to the playtest machine and opens it through open_place. It enforces playtest-machine routing, maxTestCopies and the sign-in check, and runs the idle, stray and unresponsive close sweeps.
- **updates.js**: Fetches the newest GitHub release (latest.json and per-platform zips) with the hub's `gh` login, verifies the SHA-256s, keeps 2 versions, and serves them to paired devices at /api/updates.
- **video-capture.js**: Wraps Studio's native `video_capture`. When a recording stops, it copies the artifacts from the Studio's machine into `<data>/recordings/<uuid>` and answers with the hub paths. It stops a recording automatically before play stops and keeps that result for the agent's own stop. Recordings are purged after 7 days.
- **recorder/mac-control.swift + build-mac-tools.sh**: `rag-mac-control`, a helper bundled in the Mac app. It reports and requests TCC permissions, lists a pid's windows for screenshots, and runs the "keep-back" focus guard, which hands the front window back when a test copy's Studio steals it without the user picking it. It's built with swiftc for macOS 14 or later.

---

## (3) OS-specific assumptions that would block a Mac-hub or Linux user

**Hub on a Mac**
- The Rojo plugin install path uses `%LOCALAPPDATA%\Roblox\Plugins` (rojo-projects.js:495). Without LOCALAPPDATA it becomes a relative `Roblox/Plugins`. The Mac path is `~/Documents/Roblox/Plugins`.
- studio-mcp-path.js only handles Windows, which is harmless on a Mac, but there's no Mac equivalent: the Mac StudioMCP path is fixed in `/Applications/RobloxStudio.app`.
- Local Mac launches use `open -g` and `/bin/sh`, which work. The only `~/.rag/places` focus guard is in the Mac app, and the hub's own copies live in `<data>/places/copies`, which keep-back doesn't recognize, so hub-local test copies would steal focus.
- Defaults name the hub "win" (config.json, error texts in place-launcher.js:126 and rojo-tools.js:84).
- `findNode`, `ghBinary` and the Tailscale binary lookup already have Mac paths.

**Linux (hub or machine)**
- `backendOs` returns null for a local Linux machine (place-hosts.js:360), so it gets no place host: no open_place, test copies, sign-in or capture. Roblox Studio has no native Linux build. Vinegar/Wine users would have entirely different process names, paths and log folders, and none of that is configurable (L-142 to L-155).
- A Linux hub with only remote Windows or Mac machines could work if every backend sets `os`. Things that need to be checked:
  - `isRojoProcess` uses `ps -p ... -o comm=`, and `killTree` kills by process group. Both are fine.
  - The LAN adapter preference (`en\d`, Ethernet, Wi-Fi) doesn't recognize `eth0` or `wlan0` as preferred, though they aren't excluded.
  - The updates temp dir falls back to `/tmp`, which is fine.

**Any non-Windows remote over SSH**
- The remote shell must be POSIX-compatible: commands are `sh`-style strings run by the login shell, so fish or nu would break.
- `sshd` must allow `AllowTcpForwarding` for the relay forward.
- The ssh args must end with the remote StudioMCP command (place-hosts.js:371-372, relay-forward.js:23).

**Windows remotes over SSH**
- They need Windows PowerShell with `$input` semantics, Task Scheduler (`Register-ScheduledTask` with an Interactive principal) and a user logged on at the desktop (explorer.exe in a session > 0).
- `-ExecutionPolicy Bypass -EncodedCommand` must not be blocked by policy or antivirus.

**Mac machines (remote or local)**
- Studio must be in `/Applications/RobloxStudio.app` or next to the configured StudioMCP.
- Logs are read from `~/Library/Logs/Roblox` and captures from `~/Library/Roblox/tmp-capture-storage`.
- The bundled helper needs macOS 14 or later (build-mac-tools.sh:19). Screenshots and the focus guard need the desktop app installed and granted TCC permissions.
- `ps -axww` and `find -mtime` behave the BSD way.

**Hard-wired Windows hub behaviour**
- Local launches go through WMI (`Invoke-CimMethod Win32_Process`).
- The local process listing uses PowerShell CIM.
- `tasklist` and `taskkill` are used for Rojo.
- The registry lookup for `roblox-studio:` is under HKCU.
