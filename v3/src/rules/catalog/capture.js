// @ts-check
// Seeing what Studio shows: whether agents may record video on a machine.
// That agents never use a machine's real mouse or keyboard, screenshots,
// saved images and the Mac focus guard and permissions window are fixed in
// src/constants/capture.js.
import { defineRule, t } from '../define.js';

const group = 'capture';

export default [
  defineRule({
    id: 'recordings.allowed', title: 'Agents may record video here', group,
    type: t.switch(), default: true, scopes: ['machine'], level: 'essential',
    why: 'Recording on a machine someone is using can capture their work; turn it off per machine.',
    learnedFrom: { ref: 'memory: never record on the hub PC' },
    appliesTo: ['video_capture'], v2: 'none (agent advice only; lib/video-capture.js has no check)',
  }),
];
