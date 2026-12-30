// @ts-check
// open_test_copy and run_playtest: how many throwaway copies each machine runs at once, and
// whether the Studio holding the project's Rojo sync is saved before a copy. How a copy is
// made, delivered and cleaned up is fixed in src/constants/testCopies.js.
import { defineRule, t } from '../define.js';

const group = 'testCopies';
const tools = ['open_test_copy', 'run_playtest'];
/** The playtest queue's tools: an unused Play turn ends after testCopies.idleCloseMinutes too. */
const queueTools = ['wait_for_playtest', 'start_stop_play'];

export default [
  defineRule({
    id: 'testCopies.maxPerMachine', title: 'Test copies at once', group,
    type: t.number({ min: 1, max: 12 }), default: 3, hubDefault: 1, scopes: ['machine'], safetyRail: true, level: 'essential',
    why: "The most test copies this machine runs at once: agents' open_test_copy copies and run_playtest's together. A multiplayer test counts every Studio that plays: a server and 2 players are 3. Past it a copy waits its turn. More than the machine's memory holds makes every copy crawl. The hub's default is 1: it is the PC someone works on.",
    learnedFrom: { date: '2026-12-07', ref: "8b1bb59; v2 maxCopies 3 on the 24 GB Mac (11 copies swap-saturated it 2026-12-04); the user 2026-12-07 merged \"Scripted test copies at once\" into it (rules schema 8); onboarding: one playtest slot on the hub by default (hubDefault)" },
    agentText: "'{machine}' already has {open} test copies open, its limit. Close yours if you are done with it (close_studio), wait for another agent to close theirs, or use another machine.",
    appliesTo: tools, v2: 'server.js:2841,3215 (backend maxTestCopies); lib/test-copies.js:246-251',
  }),
  defineRule({
    id: 'testCopies.saveSyncHolder', title: 'Save the synced Studio first', group,
    type: t.switch(), default: true, safetyRail: false, level: 'advanced',
    why: "A copy is downloaded from Roblox, so only code a saved Studio holds is in it. On: before a copy, the Studio holding the project's Rojo sync is saved, on whichever machine it is, as the hub's Studios of the game are. Off: it is left alone, and a copy made while it syncs elsewhere may hold old code and says so. Saving publishes that Studio's place to Roblox.",
    learnedFrom: { date: '2026-12-07', ref: 'the user: "PLEASE NO SPECIAL RULES FOR MY DEVICES THE GATEWAY SHOULD BE FOR EVERYONE AND EASILY CUSTOMIZABLE" (replaces the constant TEST_COPIES_SAVE_OFF_HUB_SYNC_HOLDER, which was off)' },
    appliesTo: tools, v2: 'new in v3',
  }),
  defineRule({
    id: 'testCopies.hubSaveTimeoutSeconds', title: 'Wait for the save before a copy', group,
    type: t.duration('s', { min: 1, max: 900 }), default: 300, safetyRail: false, level: 'advanced',
    why: "Before a copy, each Studio of the game is saved so the copy has its latest code. This is how long one Studio's save may take before the copy goes on without it (its answer then warns that it may hold older code). The save runs before the copy takes room on a machine, so a slow save holds no machine. A Studio that does not answer a quick check first is skipped at once.",
    learnedFrom: { date: '2026-12-12', ref: 'Gateway 10x plan B2: was the constant TEST_COPIES_HUB_SAVE_TIMEOUT_MS (300 s); 44 of 226 opens had a failed save, about 2 minutes each (astra-facts.md)' },
    appliesTo: tools, v2: 'server.js:74 (HUB_SAVE_TIMEOUT)',
  }),
  defineRule({
    id: 'testCopies.idleCloseMinutes', title: 'End unused playtests after', group,
    type: t.duration('min', { min: 0 }), default: 10, scopes: ['global', 'machine'], safetyRail: false, level: 'advanced',
    why: "Agents forget to close copies and to stop Play. A copy no tool has touched for this long is closed and its file deleted, unless a playtest or a call is running in it. An agent's Play turn whose Studio gets no agent call for this long ends, so the next agent in line and an update waiting for running playtests stop waiting on it; Play itself keeps running until someone stops it, and run_playtest's turns end with their run instead. 0 never closes a copy or ends a turn this way.",
    learnedFrom: { date: '2026-12-08', ref: 'e95f30d; was the constant TEST_COPIES_IDLE_CLOSE_MINUTES; the user 2026-12-08: a setting; 2026-12-10 the user: Play turns share it ("B, share the setting"; replaces playtests.queue.idleTurnMinutes, added after the 2026-12-09 21:00Z drain waited two hours on a forgotten Play turn)' },
    appliesTo: [...tools, ...queueTools], v2: 'lib/test-copies.js:38,441-449 (testCopies.idleCloseMinutes)',
  }),
  defineRule({
    id: 'testCopies.keepStudioOpen', title: 'Keep an empty Studio open', group,
    type: t.switch(), default: true, scopes: ['global', 'machine'], safetyRail: false, level: 'advanced',
    why: "On: when a test copy closes, its Studio ends and an empty one starts and waits on its home screen, at most one for each of this machine's test copies at once, and the next copy opens in it. That is quicker, and an empty Studio takes far less memory than one that had a place open. None waits while the machine's memory is full (Memory over). Off: every copy starts its own Studio, and none waits.",
    learnedFrom: { date: '2026-12-28', ref: 'the user 2026-12-27: "we can just leave studio home open for each slot on each device"; the trial on a Mac: 20 of 20 rounds in one Studio, a copy ready in 7-13 s instead of about 27 s; the user 2026-12-28: "it should be an empty studio that stays open so we use less memory" (a used one held 3.6-4.2 GB after its place closed)' },
    appliesTo: [...tools, 'close_studio'], v2: 'new in v3',
  }),
];
