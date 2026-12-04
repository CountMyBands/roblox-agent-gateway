// @ts-check
// Retention and storage: where the gateway keeps its data, and how long
// history, logs, recordings, images and launch records are kept.
import { defineRule, t } from '../define.js';

const group = 'data';

export default [
  defineRule({
    id: 'data.folder', title: 'Data folder', group,
    type: { ...t.text(), nullable: true }, default: null,
    why: 'Config, history, logs, recordings, images and upload records all live here; empty uses the app\'s own folder (%APPDATA%\\roblox-agent-gateway when installed).',
    learnedFrom: { ref: 'e95f30d' },
    applies: 'app-restart', level: 'essential',
    v2: 'server.js:49-51 (STUDIO_GATEWAY_DATA_DIR, else <repo>/data); electron/main.cjs:111-114 (packaged = userData, dev = the checkout)',
  }),

  // ------------------------------------------------------------ call history
  defineRule({
    id: 'data.history.limit', title: 'Calls kept in History', group,
    type: t.number({ min: 1 }), default: 2000,
    why: 'How many finished agent calls the History page keeps and reloads at startup.',
    learnedFrom: { ref: '72de798' },
    applies: 'immediately', level: 'essential',
    appliesTo: ['history'],
    v2: 'lib/call-history.js:15 (history.limit)',
  }),
  defineRule({
    id: 'data.history.maxFileBytes', title: 'Rotate the history file past', group,
    type: t.number({ unit: 'bytes', min: 1024 }), default: 5242880,
    why: 'At startup a history file bigger than this is moved to one .old copy, so it never grows without bound.',
    learnedFrom: { ref: '72de798' },
    applies: 'app-restart', level: 'advanced',
    v2: 'lib/call-history.js:17, 68 (history.maxFileBytes)',
  }),
  defineRule({
    id: 'data.history.maxTextChars', title: 'Longest text kept per argument', group,
    type: t.number({ min: 10 }), default: 400,
    why: 'History keeps enough of each call to see what it did, never a whole script or payload (also arrays 20 items, depth 3, preview 300, error 1500, intent 500 characters).',
    applies: 'immediately', level: 'advanced',
    appliesTo: ['history'],
    v2: 'lib/call-history.js:22-27',
  }),
  defineRule({
    id: 'data.history.agentCallsOnly', title: 'History shows agent calls only', group,
    type: t.switch(), default: true,
    why: 'The gateway\'s own probes, transfer chunks and polling go to the activity log, not History.',
    learnedFrom: { ref: '72de798' },
    applies: 'immediately', level: 'advanced',
    appliesTo: ['history'],
    v2: 'lib/call-history.js:3-6',
  }),

  // ------------------------------------------------------------ logs
  defineRule({
    id: 'data.logs.gatewayRotateBytes', title: 'Rotate the gateway log past', group,
    type: t.number({ unit: 'bytes', min: 1024 }), default: 2097152,
    why: 'At startup a gateway.log bigger than this is moved to one .old copy.',
    applies: 'app-restart', level: 'advanced',
    v2: 'server.js:171-174',
  }),
  defineRule({
    id: 'data.logs.activityEntries', title: 'Activity entries kept in memory', group,
    type: t.number({ min: 10 }), default: 500,
    why: 'The live activity feed keeps the newest entries only.',
    applies: 'immediately', level: 'advanced',
    appliesTo: ['activity'],
    v2: 'server.js:80 (RING_SIZE), 1490',
  }),
  defineRule({
    id: 'data.logs.backendStderr', title: 'Log Studio MCP servers\' error output', group,
    type: t.switch(), default: true,
    why: 'Every line a machine\'s MCP server writes to stderr goes to the log, for diagnosing connection problems.',
    applies: 'machine-reconnect', level: 'advanced',
    v2: 'server.js:1539-1546',
  }),
  defineRule({
    id: 'data.logs.deviceLines', title: 'Log lines kept per device', group,
    type: t.number({ min: 10 }), default: 300,
    why: 'Each paired device keeps its newest log lines in memory, and its log file is cut back to them past 512 KB.',
    learnedFrom: { ref: '3c6e053' },
    applies: 'immediately', level: 'advanced',
    v2: 'lib/devices.js:32, 150, 155 (devices.maxLogLines; logs/devices/<name>.log rewritten past 512 KB)',
  }),

  // ------------------------------------------------------------ recordings and images
  defineRule({
    id: 'data.recordings.keepDays', title: 'Keep recordings for', group,
    type: t.duration('days', { min: 0 }), default: 7,
    why: 'Playtest videos copied to the hub are deleted after this many days; 0 keeps them forever.',
    learnedFrom: { ref: '4d204a8' },
    applies: 'immediately', level: 'essential',
    appliesTo: ['video_capture'],
    v2: 'server.js:833 (recording.keepDays); lib/video-capture.js:22-24',
  }),
  defineRule({
    id: 'data.recordings.sweepMs', title: 'Look for old recordings every', group,
    type: t.duration('ms', { min: 60000 }), default: 3600000,
    why: 'How often the recordings folder is swept.',
    applies: 'immediately', level: 'advanced',
    v2: 'lib/video-capture.js:29',
  }),
  defineRule({
    id: 'data.images.keepDays', title: 'Keep saved images for', group,
    type: t.duration('days', { min: 0 }), default: 7,
    why: 'Screenshots and other images tools return are saved on the hub and deleted after this many days.',
    learnedFrom: { ref: '81d3625' },
    applies: 'immediately', level: 'essential',
    agentText: 'Saved images are kept for {keepDays} days.',
    appliesTo: ['save_image', 'machine_screenshot', 'screen_capture'],
    v2: 'lib/saved-images.js:14, 24-33, 110 (<data>/screenshots; "7 days" also hard-coded in its error text)',
  }),
  defineRule({
    id: 'data.images.pruneEveryMs', title: 'Look for old images at most every', group,
    type: t.duration('ms', { min: 60000 }), default: 3600000,
    why: 'Old images are pruned when a new one is saved, but no more often than this.',
    applies: 'immediately', level: 'advanced',
    v2: 'lib/saved-images.js:24',
  }),
  defineRule({
    id: 'data.images.remembered', title: 'Recent images save_image can find by tool', group,
    type: t.number({ min: 1 }), default: 200,
    why: 'save_image\'s from_tool picks among this many of the newest saved images.',
    learnedFrom: { ref: '81d3625' },
    applies: 'immediately', level: 'advanced',
    appliesTo: ['save_image'],
    v2: 'lib/saved-images.js:15',
  }),

  // ------------------------------------------------------------ launch records
  defineRule({
    id: 'data.launchRecords.keepHours', title: 'Keep launch records for', group,
    type: t.duration('h', { min: 1 }), default: 24,
    why: 'open_place remembers each launch (process, outcome, undo baseline) for de-dupe and cooldowns; finished records older than this are dropped.',
    learnedFrom: { ref: '72de798' },
    applies: 'immediately', level: 'advanced',
    v2: 'lib/place-launcher.js:48-49, 104-106 (<data>/launches.json)',
  }),
  defineRule({
    id: 'data.launchRecords.max', title: 'Most launch records kept', group,
    type: t.number({ min: 10 }), default: 300,
    why: 'Caps launches.json; records of launches still in progress are always kept.',
    applies: 'immediately', level: 'advanced',
    v2: 'lib/place-launcher.js:50',
  }),
];
