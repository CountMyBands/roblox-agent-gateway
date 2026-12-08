// @ts-check
// Studio health: how long a Studio call may take before the Studio counts as
// hung, longer on a slow PC. Reconnecting, the per-Studio circuit breaker and
// the long-tool limit are fixed in src/constants/health.js. Nothing restarts a
// machine by itself when its Studios hang (the user, 2026-12-07): each window
// shows "not answering" and the user restarts it.
import { defineRule, t } from '../define.js';

const group = 'health';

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
];
