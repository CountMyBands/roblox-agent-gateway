# Blender jobs

`run_blender` runs an agent's Blender script on a machine that may open Blender, in its test slots, and brings the
results back; `blender_result` waits for a longer job, reads it again or ends it. How it looks from a machine, and who may
use it: [docs/DEVICES.md](../../../docs/DEVICES.md), "Blender jobs".

- `index.js`: the two tools, what a job answers its agent, and Devices' rows and Stop.
- `jobs.js`: one job from its place in line to its end (waiting, sending, running, then done, failed or stopped), its files
  in `<data>/blender/<job>/` (`out/`, `log.txt`, `job.json`), and which Blenders each machine said it has.
- `pick.js`: where a job may run, best first, or why nowhere. Pure.
- `files.js`: what a job sends: hub paths checked, everything in one folder.
- `installs.js`: the Install button: what is newest, and an install followed to its end. What a machine does:
  `../../devices/blenderInstall.js`.
- `../testCopies/copies.js` `claimBlender`: the room, in one line with test copies.
- `../../devices/blenderHost.js`: the machine's end, the same object on the hub and in a paired machine's app.

What ends a job besides its script: its agent (`cancel`, `timeout_minutes`), Stop on Devices, more than
`BLENDER_LOG_MAX_MB` of log, or its app or the gateway quitting. A gateway that crashed leaves its jobs running on other
machines; the next start ends them there and answers "the gateway restarted while it ran". There is no other time limit.
