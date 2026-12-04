// @ts-check
// open_test_copy: how many throwaway copies each machine runs at once. How a
// copy is made, delivered and cleaned up is fixed in
// src/constants/testCopies.js.
import { defineRule, t } from '../define.js';

const group = 'testCopies';
const tools = ['open_test_copy', 'run_playtest'];

export default [
  defineRule({
    id: 'testCopies.maxPerMachine', title: 'Test copies at once', group,
    type: t.number({ min: 1, nullable: true }), default: null, scopes: ['machine'], level: 'essential',
    why: 'Caps how many throwaway Studios this machine runs; empty means no limit.',
    learnedFrom: { ref: '8b1bb59' },
    agentText: "'{machine}' already has {open} test copies open, its limit. Close yours if you are done with it (close_studio), wait for another agent to close theirs, or use another machine.",
    appliesTo: tools, v2: 'server.js:2841,3215 (backend maxTestCopies); lib/test-copies.js:246-251',
  }),
];
