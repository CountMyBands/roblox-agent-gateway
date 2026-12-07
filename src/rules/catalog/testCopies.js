// @ts-check
// open_test_copy and run_playtest: how many throwaway copies each machine runs at once. How a
// copy is made, delivered and cleaned up is fixed in
// src/constants/testCopies.js.
import { defineRule, t } from '../define.js';

const group = 'testCopies';
const tools = ['open_test_copy', 'run_playtest'];

export default [
  defineRule({
    id: 'testCopies.maxPerMachine', title: 'Test copies at once', group,
    type: t.number({ min: 1, max: 12 }), default: 3, scopes: ['machine'], safetyRail: true, level: 'essential',
    why: "The most test copies this machine runs at once: agents' open_test_copy copies and run_playtest's together. A 2-player test counts as 3 (its copy, a server and a player). Past it a copy waits its turn. More than the machine's memory holds makes every copy crawl.",
    learnedFrom: { date: '2026-12-07', ref: "8b1bb59; v2 maxCopies 3 on the 24 GB Mac (11 copies swap-saturated it 2026-12-04); the user 2026-12-07 merged \"Scripted test copies at once\" into it (rules schema 8)" },
    agentText: "'{machine}' already has {open} test copies open, its limit. Close yours if you are done with it (close_studio), wait for another agent to close theirs, or use another machine.",
    appliesTo: tools, v2: 'server.js:2841,3215 (backend maxTestCopies); lib/test-copies.js:246-251',
  }),
];
