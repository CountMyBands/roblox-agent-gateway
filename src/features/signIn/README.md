# Sign-in and Studio's MCP switch (`signIn`)

Watches two things on every connected, enabled machine, from Roblox Studio's own logs and files, read through the machine's place host (never Studio's windows, input or screen). It adds no agent tools; what it finds shows in `gateway_status`, Devices and the app's tray.

| File | What it does |
|---|---|
| `index.js` | `createFeature`: the two watches, the one log reader that feeds them, `start()` / `stop()` |
| `logReader.js` | The one Studio-log reader: one timer, one read of each machine per round, handed to both watches |
| `watch.js` | `SignInWatch`: is Studio signed in there? Launches into a signed-out machine are refused (`problemNow`), the app raises "Sign in needed"; states persist in `<data>/sign-in.json` |
| `scan.js` | Parses the place host's sign-in scan (`LOG` / `PLACE` / matching lines) and picks the newest event |
| `studioMcp.js` | `StudioMcpWatch`: Studio's "Studio as MCP server" switch for the signed-in account; turned on on playtest machines (`SIGN_IN_STUDIO_MCP_TURN_ON`), left alone while a Studio is on that machine's Studio MCP list, asked before every write (`SIGN_IN_STUDIO_MCP_WORKING_WINS`; the tool list proves nothing); a red alert where it stays off or can't be read (`SIGN_IN_STUDIO_MCP_OFF`), which also names the cause on a machine out of the playtest pool (`causeOf`); the Devices Turn on button (`turnOnByHand`); the last account per machine in `<data>/studio-mcp.json` |

## One reader, one timer

`StudioLogReader` (`logReader.js`) holds the feature's only timer: a first round `SIGN_IN_STARTUP_DELAY_MS` after start, then a round every `SIGN_IN_LOG_READ_EVERY_MS` (the shortest of the cadences below). Each round makes one `StudioLogs` per machine and gives it to every watch whose cadence has come round:

| Watch | Its rounds | Per machine |
|---|---|---|
| sign-in (`watch.js`) | every `SIGN_IN_LOG_READ_EVERY_MS` | checked when due: every `SIGN_IN_CHECK_EVERY_MS`, every `SIGN_IN_SIGNED_OUT_CHECK_EVERY_MS` while signed out |
| MCP switch (`studioMcp.js`) | every `SIGN_IN_STUDIO_MCP_CHECK_EVERY_MS` | read again once its last read is that old |

A `StudioLogs` resolves the machine's place host once and makes each host call at most once, whichever watch asks first:

- `scan()`: `scanSignIn`, Studio's newest logs' sign-in lines (sign-in)
- `account()`: `readStudioAccount`, the account the newest log names and its AssistantSettings file (MCP switch)
- `processes()`: `listStudioProcesses`, the Studios open there (both: a sign-out says whether a Studio is open, `SIGN_IN_SIGNED_OUT_NEEDS_OPEN_STUDIO`; an account counts only from an open Studio, `SIGN_IN_ACCOUNT_ONLY_FROM_OPEN_STUDIO`)

The sign-in scan and the account read stay two host calls: they are separate scripts on each OS and `host.scanSignIn` is part of the device link's protocol, so merging them would change what paired apps answer.

A check outside a round reads a fresh `StudioLogs` of its own: before a launch (`watch.problemNow`), Devices' Recheck (`watch.check`), a failed test copy (`studioMcp.check`), the alert's recheck (`SIGN_IN_STUDIO_MCP_ALERT_RECHECK_MS`) and the Turn on button. Each watch still answers a check younger than `SIGN_IN_REUSE_MS` from what it knows and shares a check already running for that machine.

Decisions and Activity entries are each watch's own and unchanged: sign-in's `sign-in` events on a change of state, the MCP switch's account change (`SIGN_IN_ACCOUNT_CHANGED`), `SIGN_IN_STUDIO_MCP_TURN_ON`, `SIGN_IN_STUDIO_MCP_TURN_ON_BY_HAND` and `SIGN_IN_STUDIO_MCP_OFF` decisions. All of them are also kept in `<data>/logs/studio-link.jsonl` (`src/machines/linkLog.js`).

v2: `lib/studio-signin.js`; `server.js:803-815, 2938-2942`.
