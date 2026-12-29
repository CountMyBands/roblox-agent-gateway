// @ts-check
// Retention: how long playtest recordings and saved images are kept. The
// data folder and the History size are fixed in src/constants/data.js.
import { defineRule, t } from '../define.js';

const group = 'data';

export default [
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
  defineRule({
    id: 'data.blender.keepDays', title: 'Keep Blender results for', group,
    type: t.duration('days', { min: 0 }), default: 7,
    why: "Each Blender job's files and log are kept on the hub and deleted after this many days; 0 keeps them forever.",
    applies: 'immediately', level: 'essential',
    appliesTo: ['run_blender', 'blender_result'],
    v2: 'none: new in v3',
  }),
];
