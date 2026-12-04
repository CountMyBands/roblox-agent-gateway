# server.js hard-coded rule inventory

Source: working tree of `server.js` (3,361 lines, includes other sessions' uncommitted edits: `insert_instance`, `pasteParked`, `saveLatest`/`HUB_SAVE_TIMEOUT`, `DEFAULT_INSERT_ROOTS`). Line numbers refer to that working tree on 2026-12-03.
Live config checked: `%APPDATA%/roblox-agent-gateway/config.json` sets only `port`, `hub`, `playtestMachine`, `disabledTools`, `transfer`, `assets`, `backends`. It has no `health`, `playtest`, `openPlace`, `signIn`, `testCopies`, `scriptedPlaytests`, `history`, `recording`, `insertInstance`, `playWarmupSeconds`, `rojo`, `devices` or `updates` blocks, so every one of those runs on code defaults the user can't see.

"config.json only" means the key works but nothing in the dashboard shows or edits it.

Class key: SAFETY-RAIL · TUNING · POLICY · AGENT-TEXT · SETUP-SPECIFIC · PLATFORM · ALREADY-CONFIGURABLE

## 1. Routing / machines

| ID | Rule | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| S-001 | Hub machine | server.js:1010-1013 | `config.hub` ("win" live and shipped), else first local backend | Picks where edits, Rojo and test-copy pre-saves happen | 8185413, bb35567 | ALREADY-CONFIGURABLE (config.json only) | `machines.hub` |
| S-002 | Hub must be local | server.js:1011 | Remote backends are never the hub, even if named | A hub named as remote is silently swapped for the first local one | Gateway runs on the hub | POLICY | `machines.hub` (validate and show the error) |
| S-003 | Remote detection | server.js:1023 | `remote:true`, or command basename `ssh`/`ssh.exe` | Decides remote vs local for relay, Rojo, hub and the MCP path swap | initial (a1cc45a) | PLATFORM | `machines.<m>.remote` (explicit, with auto-detect shown) |
| S-004 | Playtest machine | server.js:1017-1020 | `config.playtestMachine` (live "agent", shipped "mac"); falls back to hub only if unset, unknown or disabled | Where open_test_copy opens by default | 8185413 | ALREADY-CONFIGURABLE (config.json only) | `playtests.machine` |
| S-005 | No hub fallback while the playtest machine is down | server.js:1014-1019 | Connected or not | Copies never fall back to the hub; agents must wait or report "untested" | 8185413 (the user works on the hub) | POLICY | `playtests.fallbackToHubWhenDown` (false) |
| S-006 | Rojo only on hub | server.js:1021-1022 | `[hub]` | Only hub Studios may rojo_connect | bb35567 (Rojo serves the hub's disk) | POLICY | `rojo.machines` |
| S-007 | autoPick per machine | server.js:2376-2378 | Default true; live win=false | wait_for_playtest never auto-picks that machine's Studios | e53bfad | ALREADY-CONFIGURABLE (config.json only) | `machines.<m>.autoPick` |
| S-008 | Agent Play per machine via disabledTools | server.js:2347-2349 | `<m>:start_stop_play` in disabledTools (live: win, igloo) | Turns off agent playtests on that machine | 28bec85 | ALREADY-CONFIGURABLE (Tools page, overloaded meaning) | `machines.<m>.agentPlay` (explicit toggle) |
| S-009 | open_place opt-out | server.js:1957-1964 | `openPlace:false` on a backend | Refuses open_place there ("Ask the user to open it") | unknown | ALREADY-CONFIGURABLE (config.json only) | `machines.<m>.allowOpenPlace` |
| S-010 | Machine name charset | server.js:173, 1659, 3216 | Letters, digits and hyphens only | Rejects other names (':' is the id separator) | initial | PLATFORM | – (explain in UI) |
| S-011 | target_studio_id = `machine:id` | server.js:2091-2102 | Split at the first colon | Stateless routing; unknown or disabled machine refused | initial | PLATFORM | – |
| S-012 | Machine label | server.js:1473 | `label`, else name | Display name in agent text and the UI | initial | ALREADY-CONFIGURABLE | `machines.<m>.label` |
| S-013 | First backend's tool schema wins | server.js:2541-2543 | First enabled backend in config order | Machines on different Studio versions get one merged schema | unknown | POLICY | `tools.schemaSource` (show conflicts) |
| S-014 | Tools of down machines still listed | server.js:1489-1491, 2541 | `cache/<name>.tools.json` loaded at startup | Agents see tools from cached lists while a machine is down | initial | POLICY | `tools.listOfflineMachines` |
| S-015 | Disabled machine hidden everywhere | server.js:1474 | `enabled:false` | Left out of routing, listing, tools and the instructions | initial | ALREADY-CONFIGURABLE (dashboard) | `machines.<m>.enabled` |

## 2. Backend connection & health

| ID | Rule | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| S-016 | Reconnect backoff | server.js:1495, 1561, 1583, 1610 | 1 s, doubling, 60 s cap | Retries a down backend forever | initial | TUNING | `backends.reconnect.initialMs` / `maxMs` |
| S-017 | MCP connect timeout | server.js:1543 | 30 s | Backend handshake limit | initial | TUNING | `backends.connectTimeoutMs` |
| S-018 | tools/list timeout | server.js:1548 | 30 s | Catalog fetch limit | initial | TUNING | `backends.toolsListTimeoutMs` |
| S-019 | Lenient tools/list | server.js:186-211 | Strips `__hidden_json_table` | Accepts Studio MCP's malformed schemas | Studio MCP builds, Aug 2026 | PLATFORM | – |
| S-020 | Legacy set_active_studio | server.js:1552-1554, 2546 | Logs a warning and hides the tool | Old proxies can't be routed per call | Aug 2026 Studio change | PLATFORM | – |
| S-021 | Follow Studio updates (local Windows) | server.js:1514-1524 | Swaps a pinned `Versions/version-<hash>/StudioMCP.exe` for the current one | Keeps the hub on the current MCP server | 4d204a8; memory studio-0745 (win pinned to an old version) | PLATFORM | `machines.<m>.followStudioUpdates` |
| S-022 | Full process.env to backend | server.js:1531 | `process.env` + `rt.config.env` | Windows OpenSSH needs the full environment | initial | PLATFORM | – |
| S-023 | MCP client/server identity | server.js:1512, 3011 | name `roblox-agent-gateway[-<m>]`, version "1.1.0" (not APP_VERSION) | Identity shown to Studio and agents | initial | PLATFORM | derive from package version |
| S-024 | Long-call timeout | server.js:62, 1687 | 10 min | Default for callOnBackend and long-running tools | initial | TUNING | `timeouts.longCallMs` |
| S-025 | Long-running tool list | server.js:79-84 | generate_mesh, generate_material, generate_procedural_model, wait_job_finished | These get 10 min instead of 90 s | initial | TUNING | `timeouts.longRunningTools` |
| S-026 | Studio list / state poll timeout | server.js:66 | 30 s | list_roblox_studios and transition polls | initial | TUNING | `timeouts.listMs` |
| S-027 | Ordinary call timeout | server.js:2118 (lib/target-health.js:18) | 90 s `health.callTimeoutMs` | Default Studio call limit | lib | ALREADY-CONFIGURABLE (config.json only) | `health.callTimeoutMs` |
| S-028 | get_studio_state timeout | server.js:2123 | `health.probeTimeoutMs` 8 s | Short read that detects a hung Studio | lib | ALREADY-CONFIGURABLE (config.json only) | `health.probeTimeoutMs` |
| S-029 | Play transition timeout | server.js:85-89 | 5 min for start_stop_play | Mode changes are slow; a restart would kill play | initial | TUNING | `timeouts.playTransitionMs` |
| S-030 | Timed-out calls never retried | server.js:2144-2159 | Always | Calls may be mutating and may still have run | initial | SAFETY-RAIL | `timeouts.retryOnTimeout` (locked off, explained) |
| S-031 | Busy Studio's timeout not counted | server.js:2146-2150 | Skipped when another call is running | Busy isn't stuck | 72de798 | POLICY | `health.ignoreTimeoutWhileBusy` |
| S-032 | "Severe" timeout | server.js:2149 | Timeout ≥ callTimeoutMs | Feeds the quarantine logic | 72de798 | TUNING | – |
| S-033 | Ping after timeout, restart if dead | server.js:70, 1616-1637 | 5 s ping | Restarts a backend only if the process itself is dead | 72de798 | TUNING | `backends.pingTimeoutMs` |
| S-034 | Transport failure → restart backend + retry call once | server.js:1695-1700, 2131-2138 | Always | Re-sends the call once after reconnecting | initial | POLICY | `backends.retryAfterTransportFailure` |
| S-035 | Restart when all Studios are stuck | server.js:1642-1654, 771 | Every listed Studio quarantined; 10 min cooldown (health) | Restarts the machine's MCP server (kills play sessions) | 72de798 | POLICY (cooldown ALREADY-CONFIGURABLE) | `backends.restartWhenAllStuck` + `health.allStuckRestartCooldownMs` |
| S-036 | Health block | server.js:764-776 | DEFAULT_HEALTH_CONFIG (lib) | Quarantine/recheck timings | lib | ALREADY-CONFIGURABLE (config.json only) | `health.*` |
| S-037 | Quarantined Studio fails fast | server.js:2115-2116 | Not called at all | Synthetic get_studio_state answer, error otherwise | 72de798 | POLICY | – |
| S-038 | Recheck method | server.js:2181-2207 | list_roblox_studios, then get_studio_state or `return 1` | Cheap liveness test | 72de798 | PLATFORM | – |
| S-039 | Rename blocked while busy | server.js:1662 | inFlight > 0 | Refuses renames mid-call | initial | POLICY | – |
| S-040 | Rename moves disabledTools and tool cache | server.js:1664-1682 | Automatic | Keeps per-machine settings | initial | POLICY | – |
| S-041 | Restart reason recorded | server.js:1601-1612 | lastRestart, restarts count | Shown in gateway_status | 72de798 | POLICY | – |

## 3. Studio listing & place identity

| ID | Rule | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| S-042 | Place re-probe age | server.js:155, 1825 | 60 s | Background refresh when the list is read | 72de798 | TUNING | `places.refreshMs` |
| S-043 | Place max age for uploads | server.js:160, 917-923 | 10 min | An older answer is re-read before an upload | 72de798 | SAFETY-RAIL | `uploads.placeMaxAgeMs` |
| S-044 | Probe Edit, then Server | server.js:884-888 | Edit, Server | Reads place identity in play mode too | 72de798 | PLATFORM | – |
| S-045 | First listing waits for probes | server.js:1841 | probeTimeoutMs + 1 s | First list carries places | 72de798 | TUNING | `places.firstListWaitMs` |
| S-046 | Process-list cache | server.js:73, 1747-1759 | 60 s | Names unnamed or unpublished Studios | 72de798 | TUNING | `places.processListCacheMs` |
| S-047 | Don't probe busy or quarantined | server.js:1824, 1998 | Always | Avoids piling on | 72de798 | POLICY | – |
| S-048 | Title "(placeId: N)" parsing | server.js:862, 1906, 1989 | Regex on window name | Identifies places without asking | Studio title format | PLATFORM | – |
| S-049 | Process match on "<name> - " title | server.js:1949-1951 | startsWith | Finds the window's pid for screenshots | Studio title format | PLATFORM | – |
| S-050 | Creator name cache | server.js:961 | 6 h if found, 10 min if not | Background Roblox lookups | 8b1bb59 | TUNING | `places.creatorNameCacheMs` |
| S-051 | Studio gone ends its playtest turn | server.js:1718-1737 | On the first list without it | Frees the queue and drops place/health data | 1a76bfc | POLICY | – |
| S-052 | Unpublished = placeId 0 | server.js:902, 1833-1850 | Named from the process's file | Display only | 72de798 | PLATFORM | – |
| S-053 | list_roblox_studios schema replaced | server.js:2551 | Only `compact` | Upstream parameters dropped | 1a76bfc | POLICY | – |

## 4. Launching Studio / open_place (server.js side)

| ID | Rule | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| S-054 | open_place timings and launch gap | server.js:807-818 (lib/place-launcher.js) | DEFAULT_OPEN_PLACE_CONFIG; launchGapMs 15 s | Spaces launches; cooldowns | d372909; memory gateway-concurrent-launch-race | ALREADY-CONFIGURABLE (config.json only) + SAFETY-RAIL | `openPlace.*` |
| S-055 | Wait for the undo baseline before answering | server.js:2450-2453 | Up to 15 s | The agent's first edit is never part of the baseline | 8185413 | TUNING | `closeStudio.baselineWaitMs` |
| S-056 | Undo baseline reads | server.js:2306-2321 | Up to 3 extra reads, until two agree | First execute_luau leaves a load-time undo step | 8185413 | PLATFORM | – |
| S-057 | No baseline → close_studio asks first | server.js:2316-2317 | Log + ask | Protects unsaved edits | 8185413 | SAFETY-RAIL | – |
| S-058 | Gateway housekeeping moves the baseline | server.js:2327-2339, 1153, 1353 | Relay check / copy-out | Their undo steps don't count as edits | 8185413 | SAFETY-RAIL | – |
| S-059 | Hub save timeout | server.js:68, 2851 | 5 min | save_place on a hub Studio before a test copy | uncommitted; a 90 s save quarantined a TC Studio | TUNING | `testCopies.hubSaveTimeoutMs` |

## 5. Playtests

| ID | Rule | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| S-060 | Play warmup | server.js:2406-2428 | `playWarmupSeconds` default 30 (0 = off) | Holds start_stop_play until the window is that old | 9c90cb1; memory mac-studio-play-crash (4% vs 0.3% segfaults) | ALREADY-CONFIGURABLE (config.json only) + SAFETY-RAIL | `playtests.warmupSeconds` |
| S-061 | Warmup ignores windows that were already open | server.js:2420-2421 | Listed < 60 s after gateway start = old | Avoids holding at startup | 9c90cb1 | TUNING | `playtests.warmupStartupGraceMs` |
| S-062 | Transition poll | server.js:2216, 2223 | Every 4 s, up to 100 s | Returns one "READY" result | initial | TUNING | `playtests.readyPollMs` / `readyMaxMs` |
| S-063 | Readiness detection | server.js:2229-2232 | /server\|client/, /edit/ on prose | Decides Play/Edit READY | Studio text format | PLATFORM | – |
| S-064 | "Start play hasn't finished yet" = accepted | server.js:2500-2503 | Regex | Treats it as a start, not an error | Studio behaviour | PLATFORM | – |
| S-065 | Transient play errors | server.js:91 | 3 regexes | Adds a datamodel hint | initial | PLATFORM | – |
| S-066 | Settled datamodels | server.js:122 | Edit:[Edit], Play:[Client,Server] | Tells transition from settled | 72de798 | PLATFORM | – |
| S-067 | Datamodel hint texts | server.js:2245-2266 | TRANSIENT / PLAYTEST RUNNING / EDIT MODE prose | Tells agents to wait, stop or queue | 72de798 | AGENT-TEXT | `text.datamodelHints` |
| S-068 | Transition timeout spares the backend and health | server.js:2148, 2153-2155 | Always | Never restarts mid-play | initial | POLICY | – |
| S-069 | Stop play stops video first | server.js:2480-2489 | video_capture stop, datamodel Client | Keeps the recording result | 4d204a8 | POLICY | `recording.stopWithPlay` |
| S-070 | Recording retention | server.js:827 | `recording.keepDays` 7 | Sweeps copied videos | 4d204a8 | ALREADY-CONFIGURABLE (config.json only) | `recording.keepDays` |
| S-071 | Warmup note text | server.js:2511-2513 | "Studio crashes when play starts while a place is still loading" | Explains the hold | 9c90cb1 | AGENT-TEXT | – |
| S-072 | Close-your-copy reminder | server.js:2514-2516 | Appended after a stop on a test copy | Nudges agents to close it | 8185413 | AGENT-TEXT | `text.testCopyStopReminder` |
| S-073 | Playtest queue block | server.js:791-793 (lib/playtest-queue.js) | DEFAULT_PLAYTEST_CONFIG | Queue timings | lib | ALREADY-CONFIGURABLE (config.json only) | `playtest.*` |
| S-074 | Auto-pick exclusions | server.js:2382-2393 | autoPick false, unresponsive, no Play, stale or unknown place | Why a Studio is passed over | e53bfad | POLICY + AGENT-TEXT | – |
| S-075 | Play-disabled refusal | server.js:2356-2371, 2433-2437 | status refused, reason play_disabled, "This is final" | Immediate refusal, no queueing | 28bec85 | POLICY + AGENT-TEXT | `machines.<m>.agentPlay` |
| S-076 | Tools change refuses queued agents | server.js:3166-3167 | On POST /api/tools/enabled | Drops tickets at once | 28bec85 | POLICY | – |
| S-077 | run_playtest block | server.js:2877-2886 (lib/scripted-playtests.js) | DEFAULT_SCRIPTED_CONFIG | Copies at once, timings | 1a76bfc | ALREADY-CONFIGURABLE (config.json only) | `scriptedPlaytests.*` |

## 6. Test copies

| ID | Rule | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| S-078 | Save the user's hub Studios before a copy | server.js:2838-2861 | save_place on every hub Studio with that place open (not test copies) | Writes the user's place (TC/cloud) so the copy has Rojo's code | uncommitted (replaces the Rojo overlay) | POLICY | `testCopies.saveHubStudiosFirst` |
| S-079 | save_place status parsing | server.js:2852-2857 | Regex Saved/NotNeeded/NeedsUserAction/Busy/Failed | Reads the save result | Studio answer format | PLATFORM | – |
| S-080 | Copies download with the upload account | server.js:2826-2830 | Active asset account's "place" API key + cookie | Fetches the place file | 8b1bb59 | POLICY / SETUP-SPECIFIC | `testCopies.account` |
| S-081 | Max copies per machine | server.js:2835, 3203-3213 | `maxTestCopies` (null = no limit) | Caps open copies | 8b1bb59 | ALREADY-CONFIGURABLE (dashboard) | `machines.<m>.maxTestCopies` |
| S-082 | Test copy block | server.js:2863 (lib/test-copies.js) | DEFAULT_TEST_COPY_CONFIG (idle 10 min, etc.) | Idle/orphan closing | e95f30d, 9c90cb1, 63ff388 | ALREADY-CONFIGURABLE (config.json only) | `testCopies.*` |
| S-083 | Sweep cadence | server.js:2894-2923 | Every 60 s; process scan every 2nd tick; first sweep 30 s after start | Closes idle, orphaned and unresponsive copies | e95f30d, 63ff388 | TUNING | `testCopies.sweepMs` / `firstSweepMs` |
| S-084 | Never close an active copy | server.js:2911 | Playtest held or call running | Protects running work | 63ff388 | SAFETY-RAIL | – |
| S-085 | Only sweep machines that listed | server.js:2904-2908 | listedMachines | A failed list never looks like "closed" | 63ff388 | SAFETY-RAIL | – |
| S-086 | Every call touches its copy | server.js:3017-3018, 3028 | Before and after the call | Resets the idle timer | e95f30d | POLICY | – |
| S-087 | Relay sweep skips copies | server.js:1218 | Always | Copies come and go | 72de798 | TUNING | – |
| S-088 | Copy note to agents | server.js:2017 | "Playtest here without asking; close it…" | Grants permission on copies | 8185413 | AGENT-TEXT | – |

## 7. Sign-in

| ID | Rule | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| S-089 | Sign-in watch on by default | server.js:2929-2934 | On unless `signIn.enabled:false`; off in test gateways | Refuses launches on signed-out machines | 63ff388 | ALREADY-CONFIGURABLE (config.json only) + SAFETY-RAIL | `signIn.enabled` |
| S-090 | Sign-in state survives restarts | server.js:804-805 | `<data>/sign-in.json` | A signed-out machine stays refused until checked | d372909 | SAFETY-RAIL | – |
| S-091 | Sign-in timings | server.js:803 (lib/studio-signin.js) | DEFAULT_SIGNIN_CONFIG (10 min / 30 s / 8 s) | Check cadence | 63ff388 | ALREADY-CONFIGURABLE (config.json only) | `signIn.*` |
| S-092 | Only connected machines checked | server.js:800 | state === connected | Skips down machines | 63ff388 | POLICY | – |

## 8. Transfer / relay (copy_instance, paste_instance)

| ID | Rule | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| S-093 | Relay port | server.js:746 | `transfer.port`, default port + 3 (4750) | Studio→gateway byte relay | initial | ALREADY-CONFIGURABLE (config.json only) | `transfer.port` |
| S-094 | Relay token auto-created | server.js:747 | 24 random bytes, written into config.json in plain text | Guards /transfer | initial | SAFETY-RAIL | `transfer.token` (rotate button) |
| S-095 | Token in header only, constant-time compare | server.js:3076-3082 | X-Transfer-Token | Tokens never end up in URLs or logs | e95f30d | SAFETY-RAIL | – |
| S-096 | Copy TTL | server.js:143 | 6 h | Parked copies expire | initial | TUNING | `transfer.ttlHours` |
| S-097 | Expiry sweep | server.js:217 | Every 10 min | Deletes expired copies | initial | TUNING | `transfer.sweepMs` |
| S-098 | Body limit | server.js:144, 3085 | 256 MB | Largest copy | initial | TUNING | `transfer.maxBytes` |
| S-099 | Key format | server.js:145 | 16 hex characters | Validates keys | initial | PLATFORM | – |
| S-100 | Name/source truncation | server.js:230-231 | 200 characters | Metadata size | initial | TUNING | – |
| S-101 | Tailscale serve auto-publish | server.js:1086-1089 | Runs `tailscale serve --bg --http=<port>` at startup | Changes the user's Tailscale config to expose the relay on the tailnet | initial | POLICY | `network.tailscale.publishRelay` (opt-in) |
| S-102 | Tailscale opt-out | server.js:750, 1086 | `transfer.tailscale:false` | Skips publishing | initial | ALREADY-CONFIGURABLE (config.json only) | same |
| S-103 | Public URL discovery | server.js:1069-1085 | MagicDNS name, else 100.x IP, else `transfer.publicUrl` | How remote Studios reach the relay | initial | ALREADY-CONFIGURABLE (publicUrl) | `transfer.publicUrl` |
| S-104 | Unpublish on quit only | server.js:1091-1094, 3331-3338 | Doorway restart keeps it published | Relay stays reachable | 72de798 | POLICY | – |
| S-105 | Tailscale binary paths | server.js:725-730 | Program Files / Applications / /usr/(local/)bin | Finds the CLI | initial | PLATFORM | `network.tailscale.binary` |
| S-106 | Tailscale command timeouts | server.js:731, 1093 | 20 s / 10 s | CLI limits | initial | TUNING | – |
| S-107 | ssh -R relay forward | server.js:1033-1052 | Automatic for ssh backends with ≥2 args | Gives remote Studios 127.0.0.1:4750 | 42c7542 (one allow-list entry per place) | ALREADY-CONFIGURABLE (`relayForward`, config.json only) | `machines.<m>.relayForward` |
| S-108 | Per-machine relay URL | server.js:1058 | `transferUrl` | Overrides discovery | initial | ALREADY-CONFIGURABLE (config.json only) | `machines.<m>.transferUrl` |
| S-109 | Relay URL order | server.js:1057-1061, 1148-1167 | Forwarded 127.0.0.1 first, then tailnet; next URL only on allowlist/unreachable | Picks the address | 42c7542 | POLICY | – |
| S-110 | Relay listens on loopback | server.js:3109 | 127.0.0.1 | Only local and Tailscale-proxied clients | initial | SAFETY-RAIL | – |
| S-111 | Relay recheck interval | server.js:158 | 10 min (inline Studios) | Notices fixes | 72de798 | TUNING | `transfer.recheckMs` |
| S-112 | Relay retry interval | server.js:159 | 60 s | After a check that couldn't run | 72de798 | TUNING | `transfer.retryMs` |
| S-113 | Working HTTP Studio never rechecked | server.js:1198 | Until force or a place change | Each check leaves an undo step | 72de798 | POLICY | – |
| S-114 | Wait for a forward still starting | server.js:1224-1226 | Skip the sweep | Avoids settling on the fallback address | 42c7542 | TUNING | – |
| S-115 | Temporarily flips HttpEnabled | server.js:276-287, 395-401 | Raises it for the request, then restores it | Changes the user's place setting (leaves an undo step) | initial | POLICY | `transfer.allowToggleHttpEnabled` |
| S-116 | Inline fallback stash | server.js:569-633, 621-632 | `ServerStorage.__StudioGatewayTransfer_<key>` non-archivable Folder | Base64 chunks between calls | Studio 0.739 Mac sandbox has no Network | PLATFORM | – |
| S-117 | Inline copy chunk | server.js:719-721 | 90,000 characters | Stays under execute_luau's ~100k cap | initial | PLATFORM | `transfer.inlineCopyChunk` |
| S-118 | Inline paste chunk | server.js:722 | 200,000 characters | Request size per call | initial | TUNING | `transfer.inlinePasteChunk` |
| S-119 | Only SerializationService blocks a copy | server.js:1268-1275 | HTTP problems → inline | Always tries something | initial | POLICY | – |
| S-120 | Relay cause/fix texts | server.js:1276-1304 | Names "Assistant Settings > MCP Permissions > Connect to the internet", "check Tailscale" | Tells user and agent the fix | 42c7542 | PLATFORM / AGENT-TEXT | – |
| S-121 | Services can't be copied | server.js:300-302 | game or direct child refused | Serialization limit | initial | PLATFORM | – |
| S-122 | Paste defaults to the latest copy | server.js:1375-1378 | Last pending key from anyone | Pastes another agent's copy if no key is given | initial | POLICY | `transfer.pasteRequiresKey` |
| S-123 | Default paste parent | server.js:1385, 1397, 1462 | game.Workspace | Where things land | initial | POLICY | – |
| S-124 | Delete after paste | server.js:1386, 1400 | Unless keep:true | One-shot copies | initial | POLICY | – |
| S-125 | `?consume=1` on GET | server.js:3097 | Deletes after serving | Relay API option | initial | PLATFORM | – |
| S-126 | Transfers run in Edit only | server.js:1118 | datamodel Edit | Serialize/paste in Edit | initial | PLATFORM | – |
| S-127 | Forget relay answers of gone Studios | server.js:1882-1888 | Except machines whose list failed | Keeps answers through outages | 72de798 | POLICY | – |
| S-128 | Agent text "copies expire after 6 hours" | server.js:2620 | Literal, not derived from the TTL | Drifts if the TTL changes | initial | AGENT-TEXT | derive from `transfer.ttlHours` |

## 9. insert_instance (uncommitted)

| ID | Rule | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| S-129 | Default readable folders | server.js:146-149 | `~/Documents/GitHub`, `~/.t3/userdata/attachments` | Where agents may load model files from | uncommitted | SETUP-SPECIFIC (overridable, config.json only) | `insertInstance.roots` |
| S-130 | Max file size | server.js:150, 1410 | 64 MB; config can only lower it | Caps reads | uncommitted | TUNING | `insertInstance.maxBytes` |
| S-131 | Path rules | server.js:1416-1434 | Absolute, no `..`, realpath inside a root, case-folded on Windows | Blocks traversal | uncommitted | SAFETY-RAIL | – |
| S-132 | File type check | server.js:1421-1422, 1443-1444 | .rbxm/.rbxmx, content starts with `<roblox` | Only model files | uncommitted | SAFETY-RAIL / PLATFORM | – |
| S-133 | Always deleted from the relay | server.js:1463-1467 | finally-delete | No leftover copy | uncommitted | POLICY | – |
| S-134 | Example path in agent text | server.js:1419, 2657 | `C:/Users/you/Documents/GitHub/...`, "Documents/GitHub or T3 attachments by default" | Describes the user's layout | uncommitted | AGENT-TEXT / SETUP-SPECIFIC | derive from `insertInstance.roots` |

## 10. Uploads

| ID | Rule | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| S-135 | upload_animations skips approval | server.js:972-1003, 2667 | CreateAssetAsync directly, no approval queue | Permanent (undeletable) uploads without the user | 3c6e053 | POLICY (contradicts instructions rule S-163) | `uploads.animations.requireApproval` |
| S-136 | Default animation description | server.js:983, 2673 | "Uploaded via Roblox Agent Gateway" | Text on every asset | 3c6e053 | AGENT-TEXT | `uploads.animations.defaultDescription` |
| S-137 | group_id numeric | server.js:985-988 | /^\d+$/ | Validates the owner | 3c6e053 | PLATFORM | – |
| S-138 | Owner = Studio's logged-in user | server.js:974, 474-476 | User unless group_id | Whose account the upload lands on | 3c6e053 | POLICY | `uploads.animations.allowedOwners` |
| S-139 | Failure note text | server.js:999-1001 | Lists typical causes | Agent guidance | 3c6e053 | AGENT-TEXT | – |
| S-140 | Shadow Roblox's upload_image | server.js:161-164, 784-789 | Added to disabledTools once on first run; config rewritten | Forces approved uploads | 72de798 | POLICY (re-enable is ALREADY-CONFIGURABLE on Tools page) | `uploads.shadowStudioUploadTools` |
| S-141 | Place must be published, User/Group owned | server.js:556-567 | Positive ids, creatorType User or Group | Refuses uploads for unknown owners | 72de798 | SAFETY-RAIL | – |
| S-142 | Asset insert retry | server.js:934-940 | 6 attempts × 5 s, LoadAsset errors only | New assets take a while to load | 72de798 | TUNING | `uploads.insertRetry.{attempts,delayMs}` |
| S-143 | No insert under `game` | server.js:521 | Refused | Needs a service/instance | 72de798 | PLATFORM | – |
| S-144 | Asset service block | server.js:2763-2776 (lib/assets) | `assets.*` (live: approvalWaitMs 110000, review codex/gpt-5.6-luna, autoDecide…) | Approvals, screening | lib | ALREADY-CONFIGURABLE (dashboard Assets page) | `assets.*` |
| S-145 | Legacy account import | server.js:2774-2775 | On unless STUDIO_GATEWAY_SKIP_IMPORT=1 | Pulls the user's old rbx-asset-gateway accounts | 72de798 era | SETUP-SPECIFIC | `assets.importLegacyFrom` |

## 11. Console & state reads

| ID | Rule | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| S-146 | Error-line regex | server.js:75-77 | error/exception/stack begin/Script…Line/attempt to/failed/infinite yield | Picks errors out of untyped Edit console | 1a76bfc | PLATFORM / TUNING | `console.errorPattern` |
| S-147 | Warning regex | server.js:78 | Above + warn/deprecated | Same, with warnings | 1a76bfc | TUNING | `console.warningPattern` |
| S-148 | Console line cap | server.js:2072, 2087 | 200 (or tail) | Size of compact output | 1a76bfc | TUNING | `console.maxLines` |
| S-149 | Console params injected | server.js:2567-2577 | errors_only, warnings, since, tail | Gateway-side filtering | 1a76bfc | AGENT-TEXT | – |
| S-150 | Studio state prose parsing | server.js:124-132 | "Current Studio Mode:", "Available DataModels:" | Reads mode | 72de798 | PLATFORM | – |

## 12. MCP instructions & tool text

| ID | Rule | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| S-151 | Server instructions template | server.js:2694-2710 | See Appendix 2 | Every agent's standing rules | many commits | AGENT-TEXT | `agentText.instructions` (per-rule toggles) |
| S-152 | "the hub is the user's own PC, with their Studio and repos" | server.js:2698 | Hard-coded | Assumes the hub is the user's workstation | 8185413 | SETUP-SPECIFIC | `machines.<m>.description` |
| S-153 | Example id `'win:<id>'` | server.js:2095, 2596, 2698 | Literal "win" | Example uses the user's machine name | initial | SETUP-SPECIFIC | derive from the hub's name |
| S-154 | gateway_restart example "e.g. 'win'" | server.js:2617 | Literal | Same | initial | SETUP-SPECIFIC | derive |
| S-155 | Rule: open Studio only via open_place/open_test_copy; close yours, leave the user's | server.js:2700 | Text | Agent behaviour | 8185413 | AGENT-TEXT / SAFETY-RAIL | `agentText.rules.openClose` |
| S-156 | Rule: edits only on the hub | server.js:2701 | Text only, not enforced anywhere in server.js | Agent behaviour | 8185413 | AGENT-TEXT / POLICY | `policy.editMachines` (enforce or drop) |
| S-157 | Rule: playtest only in your own copy, only on the playtest machine | server.js:2702 | Text (+ lib/test-copies enforcement) | Agent behaviour | 8185413, 9c90cb1 | AGENT-TEXT / POLICY | `playtests.machine` |
| S-158 | Rule: never autoPick:false unless asked | server.js:2702 | Text | Agent behaviour | e53bfad | AGENT-TEXT | – |
| S-159 | Rule: independent tests in parallel | server.js:2703 | Text | Speeds testing | e95f30d | AGENT-TEXT | `agentText.rules.parallelTests` |
| S-160 | Rule: queue with wait_for_playtest, stop asap | server.js:2704 | Text | Agent behaviour | e53bfad | AGENT-TEXT | – |
| S-161 | Rule: no OS input or focus; "those machines have people working on them" | server.js:2705 | Text | Protects people on the machines | 9b94652; memory no-os-input-on-mac | SAFETY-RAIL / SETUP-SPECIFIC wording | `agentText.rules.noOsInput` |
| S-162 | Rule: use gateway tools, not hand-rolled Luau | server.js:2706 | Text | Agent behaviour | 1a76bfc+ | AGENT-TEXT | – |
| S-163 | Rule: every upload waits for approval; cancel, don't ask the user to decline | server.js:2707 | Text | Agent behaviour (false for upload_animations) | assets work | AGENT-TEXT | – |
| S-164 | Rule: images saved on hub; never base64 through a shell ("antivirus") | server.js:2708 | Text | Bitdefender blocked PowerShell base64 | 81d3625 | AGENT-TEXT / SETUP-SPECIFIC (Bitdefender) | `agentText.rules.images` |
| S-165 | Rule: gateway_restart only when down | server.js:2709 | Text | Agent behaviour | 72de798 | AGENT-TEXT | – |
| S-166 | Machines summary in instructions | server.js:1475-1478 | `'name' = label [state, hub]` | State frozen when the session starts | initial | AGENT-TEXT | – |
| S-167 | intent required on writes | server.js:92-119 | Required except INTENT_OPTIONAL_TOOLS (21 names, some stale: list_plugin_guis, capture_plugin_gui, skill) | History page | 72de798 | POLICY | `history.intentOptionalTools` |
| S-168 | intent field description | server.js:103-106 | "One specific sentence…" | Agent text | 72de798 | AGENT-TEXT | – |
| S-169 | list_roblox_studios description | server.js:2547-2552 | Rewritten with machine names | Agent text | 72de798 | AGENT-TEXT | – |
| S-170 | Skill tools rewritten, alwaysLoad stripped | server.js:2553-2566 | 2 short descriptions; delete `_meta["anthropic/alwaysLoad"]` | 4,729 → 500 always-loaded chars | 1a76bfc; memory scripted-playtests | POLICY / AGENT-TEXT | `tools.alwaysLoad` |
| S-171 | start_stop_play description suffix | server.js:2578-2579 | Queue first; refusal semantics | Agent text | 28bec85 | AGENT-TEXT | – |
| S-172 | video_capture description suffix | server.js:2580-2581 | Hub paths, stop-with-play | Agent text | 4d204a8 | AGENT-TEXT | – |
| S-173 | target_studio_id required, studio_id hidden | server.js:2582-2600 | Every forwarded tool | Stateless routing | initial | PLATFORM | – |
| S-174 | Gateway tool descriptions | server.js:2614-2679 | gateway_status/restart, copy/paste/insert/upload_animations | Agent text | various | AGENT-TEXT | `agentText.tools.<name>` |
| S-175 | list_roblox_studios notes | server.js:2015-2036 | agentPlay / autoPick / testCopy / unresponsive notes, each said once | Agent text | 28bec85, e53bfad | AGENT-TEXT | – |
| S-176 | Compact list format | server.js:2038-2043 | Columns + flags noPlay/noAutoPick/testCopy | Smaller output | 1a76bfc | AGENT-TEXT | – |
| S-177 | Errors name "gateway dashboard's Tools page" | server.js:2369, 2438, 2472 | Text tied to the current UI | Agent/user guidance | 28bec85 | AGENT-TEXT | – |
| S-178 | Timeout error wording | server.js:2154, 2159 | "cancelled and not repeated…" | Tells agents not to retry | 72de798 | AGENT-TEXT | – |
| S-179 | Unresponsive-state synthetic text | server.js:2169-2178 | "Current Studio Mode: Unknown…" | Answer instead of a timeout | 72de798 | AGENT-TEXT | – |
| S-180 | Server name/version | server.js:3011 | "roblox-agent-gateway" "1.1.0" | MCP identity | initial | PLATFORM | – |

## 13. Tool catalog & disabling

| ID | Rule | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| S-181 | disabledTools | server.js:2438, 2471-2473, 2601-2609 | Global name or `machine:tool` | Hides or refuses tools | initial | ALREADY-CONFIGURABLE (Tools page) | `tools.disabled` |
| S-182 | Hidden only if every provider disables it | server.js:2605-2607 | All providers | Partial disable keeps the tool listed | initial | POLICY | – |
| S-183 | Unknown names dropped on save | server.js:3156-3164 | Only names in current tool lists | Entries for unseen tools vanish | initial | POLICY | – |
| S-184 | `gateway:` prefix stored bare | server.js:3161-3162 | Normalized | UI convention | 3c6e053 | PLATFORM | – |
| S-185 | gateway_status hides command/args/env/pid | server.js:3045 | From agents only | Keeps ssh details from agents | 72de798 | SAFETY-RAIL | – |
| S-186 | gateway_status/restart disable checked first | server.js:3035-3037 | Special case | They bypass callUnified | initial | POLICY | – |

## 14. HTTP / dashboard API

| ID | Rule | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| S-187 | MCP/dashboard port | server.js:2714, 2976, 3265 | `config.port` 4747 | Agent endpoint + dashboard | initial | ALREADY-CONFIGURABLE (config.json only) | `server.port` |
| S-188 | Loopback-only listen | server.js:3265 | 127.0.0.1 | No LAN access | initial | SAFETY-RAIL | – |
| S-189 | Doorway internal ports | server.js:2973-2977 | STUDIO_GATEWAY_LISTEN_PORT / RELAY_LISTEN_PORT | Zero-downtime restarts | 72de798 | PLATFORM | – |
| S-190 | JSON body limit | server.js:3002 | 1 MB | Dashboard/MCP requests | initial | TUNING | `server.jsonLimit` |
| S-191 | History page size | server.js:3120 | 500 (dashboard asks for 1000) | Poll size | 72de798 | TUNING | – |
| S-192 | Activity page size | server.js:3125 | 200, max 500 | Poll size | 72de798 | TUNING | – |
| S-193 | Stateless MCP | server.js:3061-3069 | New server per POST; GET/DELETE 405 | No sessions | initial | PLATFORM | – |
| S-194 | Quit refused when embedded | server.js:3259-3263 | 409; 100 ms delay | Electron owns lifetime | initial | POLICY | – |
| S-195 | Backend API fields | server.js:3214-3254 | Only name, label, command, args, env, enabled | hub/autoPick/openPlace/relayForward/transferUrl/remote can't be set from the UI | initial | POLICY | expose all `machines.<m>.*` |
| S-196 | Test-copy limit validation | server.js:3205-3213 | Whole number > 0 or empty | Input rule | 8b1bb59 | POLICY | – |
| S-197 | Relay re-check needs a place | server.js:3172-3194 | 409 otherwise | Bare windows can't run Luau | 72de798 | PLATFORM | – |
| S-198 | Draining | server.js:2979-2997 | 503 + `x-gateway-draining`; /transfer exempt | Doorway holds requests | 72de798 | PLATFORM | – |
| S-199 | Device port | server.js:2935-2937 | `devices.port` 4760; random in tests | Device API + remote dashboard | 3c6e053 | ALREADY-CONFIGURABLE (config.json only) | `devices.port` |
| S-200 | Device port on Tailscale | server.js:2938, 2953-2957 | Published unless devices.tailscale or transfer.tailscale is false | Changes the user's Tailscale config | 3c6e053 | POLICY (ALREADY-CONFIGURABLE) | `network.tailscale.publishDevices` |
| S-201 | Hub display name | server.js:2961 | "RAG - Roblox Agent Gateway" | Shown on devices | 3c6e053 | PLATFORM | – |
| S-202 | Rojo plugin API port | server.js:3272-3297 | `rojo.managerPort` 34871; retries every 10 s | Rojo Multiplex plugin | 3c6e053 | ALREADY-CONFIGURABLE (config.json only) + TUNING | `rojo.managerPort` |
| S-203 | Static dashboard | server.js:3003 | `public/` | UI files | initial | PLATFORM | – |

## 15. Security

| ID | Rule | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| S-204 | Request guard | server.js:3001, 3279 (lib/request-guard.js) | Loopback Host; same-origin changes; HUB_ONLY routes refused to devices | DNS rebinding / CSRF / device limits | e95f30d | SAFETY-RAIL | – |
| S-205 | /api/status exposes backend command/args/env | server.js:2751, 3115 | Any GET, paired devices included | Leaks ssh user/host/key path and env values to devices | unknown | POLICY | `security.redactBackendsForDevices` |
| S-206 | Tokens and cookies in config.json | server.js:747, 172 | Plain-text JSON | Relay token (and assets accounts) at rest | initial | SAFETY-RAIL | `security.secretStore` |
| S-207 | Relay 404 text | server.js:3108 | "roblox-agent-gateway transfer relay" | Identifies the service to tailnet scanners | initial | PLATFORM | – |

## 16. Logging / history

| ID | Rule | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| S-208 | Activity ring | server.js:74, 1484 | 500 entries | In-memory activity | initial | TUNING | `logging.activityRing` |
| S-209 | Log rotation | server.js:165-168 | At startup only, > 2 MB, one `.old` | Bounds gateway.log | initial | TUNING | `logging.rotateBytes` |
| S-210 | History block | server.js:837-845 (lib/call-history.js) | DEFAULT_HISTORY_CONFIG | History limits | 72de798 | ALREADY-CONFIGURABLE (config.json only) | `history.*` |
| S-211 | Reads vs writes in History | server.js:843 | INTENT_OPTIONAL_TOOLS = reads | Classification | 72de798 | POLICY | – |
| S-212 | Every returned image saved | server.js:3021 | `<data>/screenshots` | Agents copy with save_image | 81d3625 | POLICY | `images.saveAll` |
| S-213 | Backend stderr logged | server.js:1534-1540 | Every line | Diagnostics | initial | TUNING | – |
| S-214 | Call description never asks Studio | server.js:849-871 | Known data only | History labels | 72de798 | POLICY | – |

## 17. Rojo / devices / updates / paths / env

| ID | Rule | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| S-215 | Rojo binary choice | server.js:2778-2810 | RAG_ROJO > ROJO_MULTIPLEX_ROJO > bundled 7.7 (symlink fix) > "rojo" | Which rojo runs | 3c6e053 | PLATFORM (env-only override) | `rojo.command` |
| S-216 | Rojo copy-by-hash | server.js:2788-2809 | `<data>/rojo-bin/rojo-<sha1[12]>`; deletes other copies | Avoids Windows exe locks | 3c6e053 | PLATFORM | – |
| S-217 | Rojo block / plugin | server.js:2811-2817 | `rojo.*`; RojoMultiplex.rbxm | Projects, ports | 3c6e053 | ALREADY-CONFIGURABLE (Projects page partly) | `rojo.*` |
| S-218 | Updates via gh | server.js:2965-2971 | `updates.enabled` (default on); GitHub releases through the user's gh login | App updates for devices | 3c6e053 | ALREADY-CONFIGURABLE (config.json only) / SETUP-SPECIFIC repo | `updates.*` |
| S-219 | Devices block | server.js:2939-2964 | `devices.*`, allowLan off in tests | Paired devices | 3c6e053 | ALREADY-CONFIGURABLE (Settings page) | `devices.*` |
| S-220 | Data dir | server.js:45-48 | STUDIO_GATEWAY_DATA_DIR, else `<repo>/data` | State location | initial / e95f30d | ALREADY-CONFIGURABLE (env) | – |
| S-221 | First-run config copy | server.js:133-136 | Tracked config.json → data dir | Shipped defaults | e95f30d | SETUP-SPECIFIC (shipped config names hub "win", playtestMachine "mac") | ship a neutral default |
| S-222 | Data sub-paths | server.js:58-61, 139, 805 | cache/, logs/gateway.log, logs/history.jsonl, transfers/, sign-in.json | Fixed layout | initial | PLATFORM | – |
| S-223 | Test mode overloaded on SKIP_IMPORT | server.js:2929-2970, 3277 | STUDIO_GATEWAY_SKIP_IMPORT=1 also turns off sign-in, Tailscale, updates, Rojo port and device autostart | Hidden mode switch | 3c6e053 | POLICY | `mode: test` (one explicit flag) |
| S-224 | Other env switches | server.js:184, 2761, 2935, 2963, 3275, 3298, 3304 | PROCESS_FIXTURE, EMBEDDED, DEVICE_PORT, DEVICES, ROJO_PORT, NO_ROJO, NO_DEVICES | Test/embedding seams | various | PLATFORM | – |
| S-225 | Build stamp | server.js:49-57 | package.json version/buildCommit/buildDirty | Status display | memory hub-runs-dirty-builds | PLATFORM | – |
| S-226 | Startup config rewrites | server.js:747, 785-789 | Writes token + shadowed tools into config.json | Silent config mutation | initial | POLICY | – |
| S-227 | Shipped Windows backend command | config.json:6-13 | `cmd.exe /c cd /d %LOCALAPPDATA%\Roblox && .\mcp.bat` | Default local Studio MCP | initial | PLATFORM | auto-detect |

## 18. Shutdown / drain

| ID | Rule | file:line | Current value | What it does | Why it exists | Class | Proposed setting key |
|---|---|---|---|---|---|---|---|
| S-228 | Drain window | server.js:3308, 3313-3328 | 90 s | Lets calls/uploads finish | 72de798 | TUNING | `server.drainMs` |
| S-229 | run_playtest shutdown wait | server.js:3321-3322 | 15 s (comment about "warm copies" is stale since 9effae8) | Closes its copies | 1a76bfc, 9effae8 | TUNING | – |
| S-230 | Second signal exits(1) | server.js:3356-3360 | Immediate | Force quit | 72de798 | PLATFORM | – |
| S-231 | Restart keeps Rojo/devices/Tailscale up | server.js:3331-3349 | unpublish=false on doorway restart | Seamless restarts | 72de798 | POLICY | – |

---

### Setup-specific values found in the live config (not in server.js, but the plan must move them)
- backends `win` ("Windows PC (local)", command pinned to `...\Roblox\Versions\version-7062aec9dbe74b14\StudioMCP.exe`, autoPick false), `agent` ("MacBook (SSH)", `<user>@<mac>.<tailnet>.ts.net`), `igloo` ("Second PC (SSH)", `<user>@<tailscale IP>`).
- `hub: "win"`, `playtestMachine: "agent"`, disabledTools `win:start_stop_play`, `igloo:start_stop_play`, `upload_models`, `upload_videos`, `*:upload_image`.
- `assets.migratedFrom` = the user's old `rbx-asset-gateway` folder; `assets.review.command: "codex"`, model `gpt-5.6-luna`.

---

## Appendix 1: The 10 worst hidden rules

1. **Tailscale is reconfigured without asking (S-101, S-200).** At every startup the gateway runs `tailscale serve --bg` on the relay port (4750) and the device port (4760), which changes the user's tailnet config. The only off switches are config.json keys with no UI.
2. **open_test_copy saves the user's own Studios first (S-078).** It runs save_place on every hub Studio that has the place open, which writes to Roblox or Team Create. This is uncommitted, and nothing turns it off.
3. **upload_animations skips approval (S-135).** It makes permanent, undeletable assets with no approval step, while the instructions tell agents that every upload waits for approval (S-163).
4. **The agent instructions describe the user's own setup (S-152, S-153, S-154, S-161, S-164).** They say the hub is "the user's own PC with their Studio and repos", use `'win:<id>'` examples, say the machines "have people working on them", and warn about antivirus (the user's Bitdefender).
5. **insert_instance reads from the user's folders by default (S-129, S-134).** The allowed roots are `~/Documents/GitHub` and `~/.t3/userdata/attachments` (the T3 Code app), and the tool text says so.
6. **Most behaviour keys are config.json only (S-195).** hub, playtestMachine, autoPick, openPlace, relayForward, transferUrl, remote, playWarmupSeconds and the health, playtest, openPlace, signIn, testCopies, scriptedPlaytests, history, recording, insertInstance and transfer blocks have no UI. The backend API can't even set them.
7. **The playtest machine never falls back (S-004, S-005).** With playtestMachine set, copies refuse to open anywhere else while that machine is down. The shipped config.json names a disabled example machine ("mac").
8. **paste_instance without a key pastes the newest copy from anyone (S-122).** That can be another agent's copy, from another game.
9. **The transfer relay changes the user's place (S-115, S-116).** It flips the place's HttpEnabled (leaving undo steps) and can stash folders in ServerStorage.
10. **Test copies download with the uploads account (S-080, S-226).** They use the asset service's active account cookie and API key. On first run the gateway also rewrites config.json (token, a disabled upload_image) without saying so.

---

## Appendix 2: MCP server instructions template, verbatim (server.js:2694-2710)

Interpolations are marked `⟦…⟧`.
- `⟦HUB⟧` = `'${hubMachine()}'` if a hub exists, else `the hub`.
- `⟦TESTER⟧` = `'${playtestMachine name}'`, only when `config.playtestMachine` names an enabled backend that is not the hub; otherwise null and its whole sentence is left out.
- `⟦MACHINES⟧` = `machinesSummary()`: each enabled backend as `'<name>' = <label> [<state>[, hub]]`, joined with ", ", or `none configured`.

```
Roblox Agent Gateway (RAG) bridges Roblox Studio on several machines into one tool set. Machines: ⟦MACHINES⟧. The hub, ⟦hubMachine() ? "'<hub>'" : "the gateway's own PC"⟧, is the user's own PC, with their Studio and repos. Every Studio-bound call takes a target_studio_id from list_roblox_studios (machine-prefixed, e.g. 'win:<id>'); nothing is remembered between calls. Every call also takes an intent: one specific sentence on why, which the user reads in History.
Rules:
- Open Studio only through open_place (or open_test_copy), never any other way. Close a window you opened with close_studio once you are done with it; leave the user's own Studios open unless they ask you to close one.
- Make in-Studio edits (building, moving instances, editing the place) on the hub, ⟦HUB⟧, where the user's place and Rojo live; never edit the game in another machine's Studio.
- Playtest in your own test copy (open_test_copy), not in the user's Studio, and close it with close_studio when done.⟦if TESTER: " Playtests go to ⟦TESTER⟧ only, never ⟦HUB⟧ or any other machine: leave out machine and open_test_copy picks it. If ⟦TESTER⟧ is down, wait and retry, or report the test as untested; open_test_copy refuses every other machine."⟧ Never playtest on an autoPick: false Studio unless the user asked.
- Run independent tests in parallel, each in its own copy; run them one after another only when one depends on another's result.
- Queue with wait_for_playtest before start_stop_play, and stop play as soon as you are done.
- Drive a playtest only from inside Studio: click and type in the game with user_mouse_input and user_keyboard_input (instance_path aims at a GUI button), change the emulated device and orientation with set_emulated_device, and do the rest with execute_luau. Never move a machine's real mouse or keyboard, click Studio's own UI, or bring a window to the front: those machines have people working on them.
- Use the gateway's tools instead of hand-rolled execute_luau for moving instances (copy_instance/paste_instance), loading .rbxm/.rbxmx files from the hub's disk (insert_instance), Rojo syncs (rojo_connect) and animation uploads (upload_animations).
- Every upload to Roblox goes through the gateway's upload tools and waits for the user's approval; never use another path or resend a request that is still pending. To withdraw a pending request you no longer want, cancel it with cancel_asset_request instead of asking the user to decline it.
- Every image a tool returns is also saved on the hub and the result says where. Copy it where you need it with save_image; never write or decode an image's base64 through PowerShell or another shell (antivirus blocks those commands as malicious).
- Diagnose with gateway_status; restart a machine with gateway_restart only when it is down, never for one unresponsive Studio.
```

Notes:
- `'win:<id>'` is a literal string, not interpolated.
- The `machines` states are a snapshot taken when each stateless MCP request builds its server (server.js:3011).
- Uncommitted change: the "loading .rbxm/.rbxmx files from the hub's disk (insert_instance)" clause.

---

## Appendix 3: HTTP routes

### Defined in server.js (main app, 127.0.0.1:`port`; also reachable from paired devices on the device port)

| Method | Path | Purpose |
|---|---|---|
| POST | /mcp | Stateless MCP endpoint for agents |
| GET, DELETE | /mcp | 405 |
| GET | /api/status | Full gateway status: backends (with command/args/env), places, transfer, assets, playtests, launches, signIn, recordings, rojo, devices, updates, unresponsive Studios |
| GET | /api/history?limit&epoch&finished | Call history (delta polling) |
| GET | /api/activity?limit&epoch&after | Activity log (delta polling) |
| GET | /api/tray | Tray icon: backend states, signed-out machines, asset counts (Electron main) |
| GET | /api/tools | Tools per machine plus gateway built-ins, with enabled flags |
| POST | /api/tools/enabled | Set disabledTools (`{disabled:[...]}`) |
| GET | /api/studios | Full Studio listing (machines, studios, problems) |
| POST | /api/backends/:name/relay-check | Re-run a machine's relay check |
| POST | /api/studios/:id/relay-check | Re-run one Studio's relay check |
| POST | /api/backends/:name/restart | Restart a backend |
| POST | /api/backends/restart-all | Restart every enabled backend |
| POST | /api/backends/:name/enabled | Enable or disable a backend |
| POST | /api/backends/:name/test-copies | Set maxTestCopies |
| POST | /api/backends | Add a backend (hub only) |
| PUT | /api/backends/:name | Edit or rename a backend (hub only) |
| DELETE | /api/backends/:name | Remove a backend (hub only) |
| POST | /api/quit | Quit the standalone server (409 when embedded; hub only) |
| GET | / (static) | Dashboard files from public/ |

### Transfer relay (main app /transfer and the relay listener 127.0.0.1:`transfer.port`; X-Transfer-Token required; used by Studio Luau, not the dashboard)

| Method | Path | Purpose |
|---|---|---|
| GET | /transfer/ping | Reachability check + ttlHours |
| GET | /transfer/ | List parked copies |
| POST | /transfer/?name&source | Park bytes, returns key |
| GET | /transfer/:key[?consume=1] | Fetch bytes (optionally delete) |
| DELETE | /transfer/:key | Delete a parked copy |

### Mounted routers (defined in lib, mounted by server.js:3004-3007)

| Method | Path | Purpose |
|---|---|---|
| GET | /api/assets/state | Upload requests, config, counts |
| GET | /api/assets/requests/:id/file | Preview a request's file |
| POST | /api/assets/requests/:id/approve | Approve an upload |
| POST | /api/assets/requests/:id/deny | Deny an upload |
| POST | /api/assets/config | Change asset/screening settings (hub only) |
| GET | /api/assets/accounts | List accounts |
| POST | /api/assets/accounts | Add an account (hub only) |
| POST | /api/assets/accounts/:id/activate | Switch active account (hub only) |
| GET | /api/assets/accounts/:id/keys/:keyId/reveal | Reveal an Open Cloud key (hub only) |
| GET | /api/assets/accounts/:id/cookie/reveal | Reveal the cookie (hub only) |
| POST | /api/assets/accounts/:id/verify | Verify an account (hub only) |
| DELETE | /api/assets/accounts/:id | Remove an account (hub only) |
| GET | /api/rojo/projects | List Rojo projects (also on the manager port 34871 for the plugin, CORS *) |
| GET | /api/rojo/status | Rojo status |
| POST | /api/rojo/projects | Add a project (hub only) |
| POST | /api/rojo/plugin/install | Install the Rojo Multiplex plugin into `%LOCALAPPDATA%/Roblox/Plugins` (hub only) |
| ALL | /api/rojo/projects/:id/:action? | Project actions: start/stop/logs/remove, etc. |
| GET | /api/devices | Devices summary + viewer |
| POST | /api/devices/settings | allowLan (hub only) |
| GET | /api/devices/:name/logs | Device logs |
| POST / DELETE | /api/devices/:name/routes | Add or remove a device route (hub only) |
| POST | /api/devices/:name/:action | pair (hub PC only) / unpair / reconnect / enable / disable / update |
| GET | /api/updates | Release info |
| POST | /api/updates/check | Check for releases now |
| GET | /api/updates/download/:name | Download a release asset for a device |
