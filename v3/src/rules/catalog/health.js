// @ts-check
// Backends and Studio health: reconnecting to each machine's Studio MCP
// server, how long calls may take, what a timeout does, the per-Studio
// circuit breaker, and how long cached facts about Studios are trusted.
import { defineRule, t } from '../define.js';

const group = 'health';

export default [
  // ------------------------------------------------------------ call timeouts
  defineRule({
    id: 'health.callTimeoutMs', title: 'Studio call timeout', group,
    type: t.duration('ms', { min: 1000 }), default: 90000, scopes: ['machine'],
    why: 'How long an ordinary Studio tool call may take; a timeout this long also counts as two strikes on that Studio.',
    learnedFrom: { ref: '72de798' },
    applies: 'immediately', level: 'essential',
    v2: 'lib/target-health.js:16-18; server.js:2124-2130 (health.callTimeoutMs)',
  }),
  defineRule({
    id: 'health.longCallTimeoutMs', title: 'Long-running tool timeout', group,
    type: t.duration('ms', { min: 1000 }), default: 600000,
    why: 'Generation and job tools legitimately run for minutes, so they get a longer limit.',
    applies: 'immediately', level: 'advanced',
    v2: 'server.js:68, 2127 (CALL_TIMEOUT 10 min; also callOnBackend\'s default)',
  }),
  defineRule({
    id: 'health.probeTimeoutMs', title: 'Quick check timeout', group,
    type: t.duration('ms', { min: 500 }), default: 8000, scopes: ['machine'],
    why: 'Place reads, background re-checks and get_studio_state are short, so a slow answer means a hung Studio.',
    learnedFrom: { ref: '72de798' },
    applies: 'immediately', level: 'advanced',
    appliesTo: ['get_studio_state', 'list_roblox_studios'],
    v2: 'lib/target-health.js:13-15; server.js:2129 (health.probeTimeoutMs)',
  }),

  // ------------------------------------------------------------ quarantine (per-Studio circuit breaker)
  defineRule({
    id: 'health.restartWhenAllStuck', title: 'Restart a machine when all its Studios are stuck', group,
    type: t.switch(), default: true, scopes: ['machine'],
    why: 'When every Studio on a machine stops answering, its MCP server is likely what is wedged; a restart ends its playtests.',
    learnedFrom: { ref: '72de798' },
    applies: 'immediately', level: 'essential',
    v2: 'server.js:1645-1660 (restartIfAllStuck), 777',
  }),
];
