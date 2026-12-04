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

  // ------------------------------------------------------------ recordings and images
  defineRule({
    id: 'data.recordings.keepDays', title: 'Keep recordings for', group,
    type: t.duration('days', { min: 0 }), default: 7,
    why: 'Playtest videos copied to the hub are deleted after this many days; 0 keeps them forever.',
    learnedFrom: { ref: '4d204a8' },
    applies: 'immediately', level: 'essential',
    appliesTo: ['video_capture'],
    v2: 'server.js:827-836 (recording.keepDays); lib/video-capture.js:22-24, 129-130',
  }),
  defineRule({
    id: 'data.images.keepDays', title: 'Keep saved images for', group,
    type: t.duration('days', { min: 1 }), default: 7,
    why: 'Screenshots and other images tools return are saved on the hub and deleted after this many days.',
    learnedFrom: { ref: '81d3625' },
    applies: 'immediately', level: 'essential',
    agentText: 'Saved images are kept for {keepDays} days.',
    appliesTo: ['save_image', 'machine_screenshot', 'screen_capture'],
    v2: 'lib/saved-images.js:14, 24-33, 110 (<data>/screenshots; "7 days" also hard-coded in its error text)',
  }),
];
