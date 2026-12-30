# Blender jobs

`run_blender` runs an agent's Blender script on a machine that may open Blender, in its test slots, and brings the
results back; `blender_result` waits for a longer job, reads it again or ends it. `open_blender` keeps one open instead, and
`use_blender` runs steps in it. How it looks from a machine, and who may
use it: [docs/DEVICES.md](../../../docs/DEVICES.md), "Blender jobs".

- `index.js`: the four tools, what a job or a step answers its agent, and Devices' rows and Stop.
- `jobs.js`: one job from its place in line to its end (waiting, sending, running, then done, failed or stopped), its files
  in `<data>/blender/<job>/` (`out/`, `log.txt`, `job.json`), a kept-open one's steps (`carryStep`) and its end when
  it is unused or an update waits for it (`letGo`: its scene is saved first), and which Blenders each
  machine said it has and has open.
- `pick.js`: where a job may run, best first, or why nowhere. Pure.
- `advice.js`: what its agent hears about how it sent the job: full paths of the hub, a busy machine it named.
- `files.js`: what a job sends: hub paths checked, everything in one folder.
- `installs.js`: the Install and Remove old versions buttons: what is newest, and an install or removal followed to its
  end. What a machine does: `../../devices/blenderInstall.js`, `../../devices/blenderRemove.js`.
- `../testCopies/copies.js` `claimBlender`: the room, in one line with test copies.
- `../../devices/blenderHost.js`: the machine's end, the same object on the hub and in a paired machine's app;
  beside it, `blenderCard.js` is the Python that gives Cycles the graphics card and notes what it rendered on,
  `blenderSession.js` the Python that runs the steps, `blenderOpen.js` the list of open Blenders.

What ends a job besides its script: its agent (`cancel`, `timeout_minutes`), Stop on Devices, more than
`BLENDER_LOG_MAX_MB` of log, or its app or the gateway quitting. A gateway that crashed leaves its jobs running on other
machines; the next start ends them there and answers "the gateway restarted while it ran". One stopped or closed while its
machine is away ends here at once, and there when that machine is back. There is no other time limit.
