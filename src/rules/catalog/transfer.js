// @ts-check
// Moving instances between Studios (copy_instance, paste_instance) and from
// the hub's disk (insert_instance, search_place_file): which folders agents may
// load models and saved places from. The relay, its port, how remote machines reach it and the paste
// defaults are fixed in src/constants/transfer.js.
import { defineRule, t } from '../define.js';

const group = 'transfer';

export default [
  defineRule({
    id: 'transfer.insert.allowedFolders', title: 'Folders agents may load models and saved places from', group,
    type: t.list('folder'), default: [], safetyRail: true, level: 'essential',
    why: "Agents may load model files from the hub's disk only from these folders; with none listed, insert_instance reads nothing. search_place_file looks into saved places in the same folders.",
    agentText: "'{path}' is outside the folders agents may load files from: {folders}.",
    appliesTo: ['insert_instance', 'search_place_file'], v2: 'server.js:155 (DEFAULT_INSERT_ROOTS; insertInstance.roots)',
  }),
];
