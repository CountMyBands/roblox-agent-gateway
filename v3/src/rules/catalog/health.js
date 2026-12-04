// @ts-check
// Backends and Studio health: reconnecting to each machine's Studio MCP
// server, how long calls may take, what a timeout does, the per-Studio
// circuit breaker, and how long cached facts about Studios are trusted.
import { defineRule, t } from '../define.js';

const group = 'health';

export default [
  // ------------------------------------------------------------ connecting to a machine
  defineRule({
    id: 'health.reconnect.initialMs', title: 'First reconnect after a machine drops', group,
    type: t.duration('ms', { min: 100 }), default: 1000, scopes: ['machine'],
    why: 'A machine whose Studio MCP server is down is retried forever, starting this soon and doubling each time.',
    applies: 'machine-reconnect', level: 'advanced',
    v2: 'server.js:1501, 1567, 1588-1590, 1616 (backoff 1 s, doubling)',
  }),
  defineRule({
    id: 'health.reconnect.maxMs', title: 'Longest wait between reconnects', group,
    type: t.duration('ms', { min: 1000 }), default: 60000, scopes: ['machine'],
    why: 'Caps the reconnect backoff so a machine that comes back is found within a minute.',
    applies: 'machine-reconnect', level: 'advanced',
    v2: 'server.js:1589 (60 s cap)',
  }),
  defineRule({
    id: 'health.connectTimeoutMs', title: 'Connect timeout', group,
    type: t.duration('ms', { min: 1000 }), default: 30000, scopes: ['machine'],
    why: 'How long the handshake with a machine\'s Studio MCP server may take before it counts as down.',
    applies: 'machine-reconnect', level: 'advanced',
    v2: 'server.js:1549',
  }),
  defineRule({
    id: 'health.toolsListTimeoutMs', title: 'Tool list timeout', group,
    type: t.duration('ms', { min: 1000 }), default: 30000, scopes: ['machine'],
    why: 'How long fetching a machine\'s tool list may take while connecting.',
    applies: 'machine-reconnect', level: 'advanced',
    v2: 'server.js:1554',
  }),
  defineRule({
    id: 'health.pingTimeoutMs', title: 'Ping after a timed-out call', group,
    type: t.duration('ms', { min: 500 }), default: 5000,
    why: 'After a call times out the machine\'s MCP server is pinged, and only restarted if it doesn\'t answer, so one slow Studio never restarts the machine.',
    learnedFrom: { ref: '72de798' },
    applies: 'immediately', level: 'advanced',
    v2: 'server.js:76, 1620-1645',
  }),
  defineRule({
    id: 'health.retryAfterTransportFailure', title: 'Resend a call once after the link breaks', group,
    type: t.switch(), default: true,
    why: 'When the MCP server process or its pipe dies mid-call, nothing reached Studio, so the link is restarted and the call sent once more.',
    applies: 'immediately', level: 'advanced',
    v2: 'server.js:1693-1705, 2139-2145',
  }),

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
    id: 'health.longRunningTools', title: 'Tools that get the long timeout', group,
    type: t.list('string'), default: ['generate_mesh', 'generate_material', 'generate_procedural_model', 'wait_job_finished'],
    why: 'These Studio tools wait on Roblox-side jobs that take minutes.',
    applies: 'immediately', level: 'advanced',
    v2: 'server.js:86-91 (LONG_RUNNING_TOOLS)',
  }),
  defineRule({
    id: 'health.listTimeoutMs', title: 'Studio list timeout', group,
    type: t.duration('ms', { min: 1000 }), default: 30000, scopes: ['machine'],
    why: 'list_roblox_studios is answered by the machine\'s MCP server itself, so it gets its own limit.',
    applies: 'immediately', level: 'advanced',
    appliesTo: ['list_roblox_studios'],
    v2: 'server.js:72 (STUDIO_TIMEOUT), 1789, 1806, 1918, 2194',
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
  defineRule({
    id: 'health.probeTools', title: 'Tools that get the quick check timeout', group,
    type: t.list('string'), default: ['get_studio_state'], level: 'platform',
    why: 'A live Studio answers these in milliseconds, so a short wait is enough to call it not responding.',
    applies: 'immediately', appliesTo: ['get_studio_state'],
    v2: 'server.js:2132 (get_studio_state uses probeTimeoutMs)',
  }),
  defineRule({
    id: 'health.neverRetryTimedOutCalls', title: 'Never resend a timed-out call', group,
    type: t.switch(), default: true, safetyRail: true,
    why: 'A call that timed out may still have run in Studio, so sending it again could make the same edit twice.',
    learnedFrom: { ref: '72de798' },
    applies: 'immediately', level: 'essential',
    agentText: "Tool '{tool}' got no answer from {target} within {seconds}s; the request was cancelled and not repeated (it may still have run in Studio).",
    v2: 'server.js:2148-2165',
  }),
  defineRule({
    id: 'health.ignoreTimeoutWhileBusy', title: 'A busy Studio is not a stuck one', group,
    type: t.switch(), default: true,
    why: 'A timeout while another call to the same Studio is still running adds no strike; that other call will tell.',
    learnedFrom: { ref: '72de798' },
    applies: 'immediately', level: 'advanced',
    v2: 'server.js:2152-2156',
  }),

  // ------------------------------------------------------------ host commands (process list, launch, file delivery)
  defineRule({
    id: 'health.hostCommandTimeoutMs', title: 'Machine command timeout', group,
    type: t.duration('ms', { min: 1000 }), default: 60000, scopes: ['machine'],
    why: 'Limit for each PowerShell, shell or ssh command the gateway runs on a machine (process lists, launches, log scans).',
    learnedFrom: { ref: '72de798' },
    applies: 'immediately', level: 'advanced',
    v2: 'lib/place-hosts.js:38 (RUN_TIMEOUT)',
  }),
  defineRule({
    id: 'health.hostReadTimeoutMs', title: 'File read timeout', group,
    type: t.duration('ms', { min: 1000 }), default: 300000, scopes: ['machine'],
    why: 'Limit for copying a file (such as a recording) back from a machine.',
    applies: 'immediately', level: 'advanced',
    v2: 'lib/place-hosts.js:39, 198 (READ_TIMEOUT)',
  }),

  // ------------------------------------------------------------ quarantine (per-Studio circuit breaker)
  defineRule({
    id: 'health.quarantineAfter', title: 'Strikes before a Studio is quarantined', group,
    type: t.number({ min: 1 }), default: 2,
    why: 'After this many timeouts in a row, calls to that Studio fail at once instead of each waiting out the timeout.',
    learnedFrom: { ref: '72de798' },
    applies: 'immediately', level: 'essential',
    agentText: 'Studio {target} is not responding: likely loading, a modal dialog, or a busy main thread. The call was not sent. Other Studios on this machine are unaffected: pick another target_studio_id from list_roblox_studios, or ask the user to check that Studio window.',
    appliesTo: ['list_roblox_studios', 'get_studio_state'],
    v2: 'lib/target-health.js:19-21, 64, 148-153; server.js:2122-2123, 2175-2185 (synthetic get_studio_state answer)',
  }),
  defineRule({
    id: 'health.quarantineRecheckMs', title: 'First re-check of a quarantined Studio', group,
    type: t.duration('ms', { min: 1000 }), default: 15000,
    why: 'A quarantined Studio is checked again in the background, starting this soon and doubling, and rejoins as soon as it answers.',
    learnedFrom: { ref: '72de798' },
    applies: 'immediately', level: 'advanced',
    v2: 'lib/target-health.js:22-23, 71, 80-84 (the first timeout gets an immediate re-check); server.js:2188-2215 (recheckTarget: list, then get_studio_state)',
  }),
  defineRule({
    id: 'health.quarantineRecheckMaxMs', title: 'Longest wait between re-checks', group,
    type: t.duration('ms', { min: 1000 }), default: 120000,
    why: 'Caps the re-check backoff so a recovered Studio rejoins within two minutes.',
    applies: 'immediately', level: 'advanced',
    v2: 'lib/target-health.js:24 (maxQuarantineMs)',
  }),
  defineRule({
    id: 'health.restartWhenAllStuck', title: 'Restart a machine when all its Studios are stuck', group,
    type: t.switch(), default: true, scopes: ['machine'],
    why: 'When every Studio on a machine stops answering, its MCP server is likely what is wedged; a restart ends its playtests.',
    learnedFrom: { ref: '72de798' },
    applies: 'immediately', level: 'essential',
    v2: 'server.js:1645-1660 (restartIfAllStuck), 777',
  }),
  defineRule({
    id: 'health.allStuckRestartCooldownMs', title: 'At most one all-stuck restart per', group,
    type: t.duration('ms', { min: 0 }), default: 600000, scopes: ['machine'],
    why: 'Stops a machine whose Studios stay stuck from being restarted over and over.',
    learnedFrom: { ref: '72de798' },
    applies: 'immediately', level: 'advanced',
    v2: 'lib/target-health.js:25-27; server.js:1654',
  }),

  // ------------------------------------------------------------ cached facts about Studios
  defineRule({
    id: 'health.places.refreshMs', title: 'Re-read a Studio\'s place after', group,
    type: t.duration('ms', { min: 1000 }), default: 60000,
    why: 'Which place each Studio has open is refreshed in the background when the Studio list is read and the answer is older than this.',
    learnedFrom: { ref: '72de798' },
    applies: 'immediately', level: 'advanced',
    appliesTo: ['list_roblox_studios'],
    v2: 'server.js:161 (PLACE_FRESH_MS), 1831, 2004',
  }),
  defineRule({
    id: 'health.places.maxAgeForUploadsMs', title: 'Re-read the place before an upload after', group,
    type: t.duration('ms', { min: 0 }), default: 600000, safetyRail: true,
    why: 'An upload\'s owner comes from the Studio\'s place, so an older answer is read again before anything is uploaded.',
    learnedFrom: { ref: '72de798' },
    applies: 'immediately', level: 'advanced',
    appliesTo: ['upload_images', 'upload_animations', 'insert_asset'],
    v2: 'server.js:166-167 (PLACE_MAX_AGE_MS), 901-902, 925-928',
  }),
  defineRule({
    id: 'health.places.firstListWaitMs', title: 'First list waits for place reads', group,
    type: t.duration('ms', { min: 0 }), default: 9000,
    why: 'The first Studio list waits briefly for place reads so it already names each place (the quick check timeout plus 1 s).',
    applies: 'immediately', level: 'advanced',
    appliesTo: ['list_roblox_studios'],
    v2: 'server.js:1847 (probeTimeoutMs + 1000)',
  }),
  defineRule({
    id: 'health.places.skipBusyStudios', title: 'Don\'t probe busy or quarantined Studios', group,
    type: t.switch(), default: true,
    why: 'Background reads never pile onto a Studio that is already working or not answering.',
    learnedFrom: { ref: '72de798' },
    applies: 'immediately', level: 'advanced',
    v2: 'server.js:1829-1831, 2004',
  }),
  defineRule({
    id: 'health.processListCacheMs', title: 'Reuse a machine\'s process list for', group,
    type: t.duration('ms', { min: 0 }), default: 60000, scopes: ['machine'],
    why: 'The Studio process list (used to name Studios that can\'t be asked) is read from the OS at most this often.',
    learnedFrom: { ref: '72de798' },
    applies: 'immediately', level: 'advanced',
    v2: 'server.js:79 (PROCESS_FRESH_MS), 1752-1756',
  }),
  defineRule({
    id: 'health.creatorNameCacheMs', title: 'Remember a place owner\'s name for', group,
    type: t.duration('ms', { min: 0 }), default: 21600000,
    why: 'Owner names are looked up on Roblox in the background and reused, so the Studio list never waits on Roblox.',
    learnedFrom: { ref: '8b1bb59' },
    applies: 'immediately', level: 'advanced',
    v2: 'server.js:962-973 (6 h when found)',
  }),
  defineRule({
    id: 'health.creatorNameMissCacheMs', title: 'Retry a failed owner lookup after', group,
    type: t.duration('ms', { min: 0 }), default: 600000,
    why: 'A lookup that found no name is tried again sooner than a found one.',
    applies: 'immediately', level: 'advanced',
    v2: 'server.js:967 (10 min when not found)',
  }),
];
