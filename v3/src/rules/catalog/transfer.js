// @ts-check
// Moving instances between Studios (copy_instance, paste_instance) and from
// the hub's disk (insert_instance), through the gateway's transfer relay.
// Defaults are v2's code defaults (server.js, lib/relay-forward.js).
import { defineRule, t } from '../define.js';

const group = 'transfer';
const tools = ['copy_instance', 'paste_instance', 'insert_instance'];

export default [
  // ---------------------------------------------------------------- the relay
  defineRule({
    id: 'transfer.relay.port', title: 'Transfer relay port', group,
    type: t.number({ min: 1, max: 65535 }), default: 4750, applies: 'app-restart', level: 'advanced',
    why: 'Studios send and fetch copied instances through this local port (the gateway port + 3).',
    appliesTo: tools, v2: 'server.js:753 (transfer.port, default port + 3)',
  }),

  // ---------------------------------------------------------------- reaching it from other machines
  defineRule({
    id: 'transfer.forward.enabled', title: 'Forward the relay over SSH', group,
    type: t.switch(), default: true, scopes: ['machine'], level: 'essential',
    why: "A remote machine reached over SSH gets the relay at its own 127.0.0.1, so one Studio HTTP permission works everywhere.",
    learnedFrom: { ref: '42c7542' },
    appliesTo: tools, v2: 'server.js:1040-1060 (backend relayForward); lib/relay-forward.js',
  }),
  defineRule({
    id: 'transfer.machineUrl', title: "Relay address for this machine", group,
    type: { ...t.text(), nullable: true }, default: null, scopes: ['machine'], level: 'advanced',
    why: 'Overrides how this machine reaches the relay; empty means the SSH forward, then Tailscale.',
    appliesTo: tools, v2: 'server.js:1064 (backend transferUrl)',
  }),
  defineRule({
    id: 'transfer.publicUrl', title: 'Relay address on the network', group,
    type: { ...t.text(), nullable: true }, default: null, level: 'advanced',
    why: "Empty finds it automatically: this PC's Tailscale name, else its Tailscale IP.",
    appliesTo: tools, v2: 'server.js:756,1076-1092 (transfer.publicUrl)',
  }),

  // ---------------------------------------------------------------- checking a Studio can use it
  defineRule({
    id: 'transfer.allowToggleHttpEnabled', title: 'Briefly switch on HttpEnabled', group,
    type: t.switch(), default: true, level: 'essential',
    why: "HTTP must be on for a Studio to use the relay; the gateway raises it for the request and restores it, leaving an undo step.",
    appliesTo: tools, v2: 'server.js:276-290,389-405',
  }),

  // ---------------------------------------------------------------- copy and paste
  defineRule({
    id: 'transfer.paste.newestWhenNoKey', title: 'Paste the newest copy when no key is given', group,
    type: t.switch(), default: true, level: 'essential',
    why: "Saves passing keys around; the newest copy may be another agent's.",
    appliesTo: ['paste_instance'], v2: 'server.js:1382-1386',
  }),

  // ---------------------------------------------------------------- insert_instance
  defineRule({
    id: 'transfer.insert.allowedFolders', title: 'Folders insert_instance may read', group,
    type: t.list(), default: ['~/Documents/GitHub', '~/.t3/userdata/attachments'], setupSpecific: true, safetyRail: true, level: 'essential',
    why: "Agents may load model files from the hub's disk only from these folders.",
    agentText: "'{path}' is outside the folders insert_instance may read: {folders}.",
    appliesTo: ['insert_instance'], v2: 'server.js:155 (DEFAULT_INSERT_ROOTS; insertInstance.roots)',
  }),
];
