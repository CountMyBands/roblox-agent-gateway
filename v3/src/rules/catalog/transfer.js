// @ts-check
// Moving instances between Studios (copy_instance, paste_instance) and from
// the hub's disk (insert_instance): which folders agents may load models
// from. The relay, its port, how remote machines reach it and the paste
// defaults are fixed in src/constants/transfer.js.
import { defineRule, t } from '../define.js';

const group = 'transfer';

export default [
  defineRule({
    id: 'transfer.insert.allowedFolders', title: 'Folders insert_instance may read', group,
    type: t.list(), default: ['~/Documents/GitHub', '~/.t3/userdata/attachments'], setupSpecific: true, safetyRail: true, level: 'essential',
    why: "Agents may load model files from the hub's disk only from these folders.",
    agentText: "'{path}' is outside the folders insert_instance may read: {folders}.",
    appliesTo: ['insert_instance'], v2: 'server.js:155 (DEFAULT_INSERT_ROOTS; insertInstance.roots)',
  }),
];
