// @ts-check
// Studio health: how long a Studio call may take before the Studio counts as
// hung, longer on a slow PC. Reconnecting, the per-Studio circuit breaker and
// the long-tool limit are fixed in src/constants/health.js. Nothing restarts a
// machine by itself when its Studios hang (the user, 2026-12-07): each window
// shows "not answering" and the user restarts it.
import { defineRule, t } from '../define.js';

const group = 'health';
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
  // Read by src/features/deviceLoad: what Devices calls Overloaded. Picks put it last of the machines in the same place; nothing is held or refused for it.
  defineRule({
    id: 'health.overload.cpuPercent', title: 'Processor over', group,
    type: t.number({ min: 1, max: 100, unit: '%' }), default: 95, scopes: ['global', 'machine'],
    why: 'A machine whose processor stays this busy for the time below shows as Overloaded on Devices. Playtests and Blender jobs go to another machine first when Playtest order has them in the same place, and still go there when no other has room.',
    learnedFrom: OVERLOAD, applies: 'immediately', level: 'advanced',
    appliesTo: ['Devices', 'list_devices'], v2: 'none: new in v3',
  }),
  defineRule({
    id: 'health.overload.memoryPercent', title: 'Memory over', group,
    type: t.number({ min: 1, max: 100, unit: '%' }), default: 95, scopes: ['global', 'machine'],
    why: 'A machine whose memory stays this full for the time below shows as Overloaded on Devices: past it everything there, Studio included, crawls. A Mac also counts as full when macOS itself calls its memory critical.',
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
];
