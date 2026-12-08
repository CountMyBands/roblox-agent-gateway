// @ts-check
// Studio health: how long a Studio call may take before the Studio counts as
// hung, longer on a slow PC, and whether a machine whose Studios all hang is
// restarted. Reconnecting, the per-Studio circuit breaker, the long-tool
// limit and the restart cooldown are fixed in src/constants/health.js.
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
  // Read by the studios feature (restartIfAllStuck) for the stuck machine.
  defineRule({
    id: 'health.restartWhenAllStuck', title: 'Restart when every Studio hangs', group,
    type: t.switch(), default: true, scopes: ['global', 'machine'],
    why: "When every Studio on a machine stops answering, its Studio link is likely what is wedged: restart it (at most once per cooldown). That ends the playtests running there. Off: the machine waits for someone to restart it.",
    learnedFrom: { ref: '72de798' },
    applies: 'immediately', level: 'advanced',
    v2: 'server.js:1645-1660 (restartIfAllStuck), 777 (health.restartWhenAllStuck)',
  }),
];
