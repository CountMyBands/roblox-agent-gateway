// @ts-check
// Studio health: how long a Studio call may take before the Studio counts as
// hung, longer on a slow PC. Reconnecting, the per-Studio circuit breaker and
// the long-tool limit are fixed in src/constants/health.js. Nothing restarts a
// machine by itself when its Studios hang (the user, 2026-12-07): each window
// shows "not answering" and the user restarts it.
import { defineRule, t } from '../define.js';

const group = 'health';
const IN_USE = { date: '2026-12-30', ref: 'a render slows down the game someone plays on that machine; the user: "no hard rules routing things to pcs"' };
const OVERLOAD = { date: '2026-12-29', ref: 'the user: "a status thing that says when the device is overloaded"' };

export default [
  defineRule({
    id: 'health.callTimeoutMs', title: 'Studio call timeout', group,
    type: t.duration('ms', { min: 1000 }), default: 90000, scopes: ['global', 'machine'],
    why: 'How long an ordinary Studio tool call may take; a timeout this long also counts as two strikes on that Studio. A slow PC needs longer.',
    learnedFrom: { ref: '72de798' },
    applies: 'immediately', level: 'essential',
    v2: 'lib/target-health.js:16-18; server.js:2124-2130 (health.callTimeoutMs)',
  }),
  defineRule({
    id: 'health.probeTimeoutMs', title: 'Quick check timeout', group,
    type: t.duration('ms', { min: 500 }), default: 8000, scopes: ['global', 'machine'],
    why: 'Place reads, background re-checks and get_studio_state are short, so a slow answer means a hung Studio; a slow PC needs longer.',
    learnedFrom: { ref: '72de798' },
    applies: 'immediately', level: 'advanced',
    appliesTo: ['get_studio_state', 'list_roblox_studios'],
    v2: 'lib/target-health.js:13-15; server.js:2129 (health.probeTimeoutMs)',
  }),
  // Read by src/features/deviceLoad: what Devices calls Overloaded. No playtest or job is held for it; a Blender job or test copy prefers another machine with room, and no empty Studio waits while the memory is full.
  defineRule({
    id: 'health.overload.cpuPercent', title: 'Processor over', group,
    type: t.number({ min: 1, max: 100, unit: '%' }), default: 95, scopes: ['global', 'machine'],
    why: 'A machine whose processor stays this busy for the time below shows as Overloaded on Devices. Nothing is held back for it: a Blender job goes to another machine with room first, and a playtest does too when Playtest order has them in the same place.',
    learnedFrom: OVERLOAD, applies: 'immediately', level: 'advanced',
    appliesTo: ['Devices', 'list_devices'], v2: 'none: new in v3',
  }),
  defineRule({
    id: 'health.overload.memoryPercent', title: 'Memory over', group,
    type: t.number({ min: 1, max: 100, unit: '%' }), default: 95, scopes: ['global', 'machine'],
    why: 'A machine whose memory stays this full for the time below shows as Overloaded on Devices: past it everything there, Studio included, crawls. Meanwhile no empty Studio waits there for the next test copy (Keep an empty Studio open), so a copy starts its own. A Mac also counts as full when macOS itself calls its memory critical.',
    learnedFrom: OVERLOAD, applies: 'immediately', level: 'advanced',
    appliesTo: ['Devices', 'list_devices'], v2: 'none: new in v3',
  }),
  defineRule({
    id: 'health.overload.seconds', title: 'Overloaded after', group,
    type: t.duration('s', { min: 0 }), default: 60, scopes: ['global', 'machine'],
    why: 'How long the processor or memory must stay that full before the machine shows as Overloaded; it stops as soon as it is below again. Opening a Studio fills the processor for a few seconds every time.',
    learnedFrom: OVERLOAD, applies: 'immediately', level: 'advanced',
    appliesTo: ['Devices', 'list_devices'], v2: 'none: new in v3',
  }),
  // Read by src/features/deviceLoad too: a machine someone uses. A Blender job goes to one nobody uses first, on every machine alike.
  defineRule({
    id: 'health.inUse.minutes', title: 'Someone is there for', group,
    type: t.number({ min: 0, max: 240 }), default: 5, scopes: ['global', 'machine'],
    why: 'How many minutes after the mouse or keyboard was last used a machine still counts as in use. A Blender job goes to a machine nobody uses first, so a render does not slow down whoever works or plays there; when no other has room it runs there all the same. 0: people do not count.',
    learnedFrom: IN_USE, applies: 'immediately', level: 'advanced',
    appliesTo: ['run_blender', 'open_blender', 'list_devices'], v2: 'none: new in v3',
  }),
  defineRule({
    id: 'health.inUse.gpuPercent', title: 'Graphics card over', group,
    type: t.number({ min: 1, max: 100, unit: '%' }), default: 50, scopes: ['global', 'machine'],
    why: 'A machine whose graphics card is this busy counts as in use: a game, a playtest or another render, also when nobody touches the mouse. A Blender job goes to another machine with room first. Read from NVIDIA cards and on Macs.',
    learnedFrom: IN_USE, applies: 'immediately', level: 'advanced',
    appliesTo: ['run_blender', 'open_blender', 'list_devices'], v2: 'none: new in v3',
  }),
];
