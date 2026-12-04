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
  defineRule({
    id: 'transfer.relay.requireToken', title: 'Relay needs its secret token', group,
    type: t.switch(), default: true, safetyRail: true, level: 'advanced',
    why: 'Only Luau the gateway itself runs knows the token, sent in a header (never a URL) and compared in constant time.',
    learnedFrom: { ref: 'e95f30d' },
    appliesTo: tools, v2: 'server.js:754 (24 random bytes), 3085-3091 (X-Transfer-Token)',
  }),
  defineRule({
    id: 'transfer.relay.listenAddress', title: 'Relay listens on', group,
    type: t.text(), default: '127.0.0.1', safetyRail: true, applies: 'app-restart', level: 'advanced',
    why: 'Loopback only: remote Studios reach it through an SSH forward or Tailscale, never the open LAN.',
    appliesTo: tools, v2: 'server.js:3119',
  }),
  defineRule({
    id: 'transfer.relay.maxMB', title: 'Largest copy', group,
    type: t.number({ unit: 'MB', min: 1 }), default: 256, level: 'advanced',
    why: 'Bounds what one copy may park on the hub.',
    appliesTo: tools, v2: 'server.js:150 (TRANSFER_LIMIT)',
  }),
  defineRule({
    id: 'transfer.relay.ttlHours', title: 'Parked copies expire after', group,
    type: t.duration('h', { min: 1 }), default: 6, level: 'advanced',
    why: 'Copies nobody pasted are deleted so the hub does not fill up with old models.',
    agentText: 'Copies expire after {ttlHours} hours.',
    appliesTo: tools, v2: 'server.js:149 (TRANSFER_TTL_MS); text at server.js:2627 is a literal "6 hours"',
  }),
  defineRule({
    id: 'transfer.relay.sweepMs', title: 'Delete expired copies every', group,
    type: t.duration('ms', { min: 1000 }), default: 600000, level: 'advanced',
    why: 'How often expired parked copies are removed.',
    appliesTo: tools, v2: 'server.js:223',
  }),
  defineRule({
    id: 'transfer.relay.metadataMaxChars', title: 'Copy name and source length', group,
    type: t.number({ min: 1 }), default: 200, level: 'advanced',
    why: 'Names stored with a parked copy are cut so listings stay small.',
    appliesTo: tools, v2: 'server.js:237-238',
  }),
  defineRule({
    id: 'transfer.relay.keyPattern', title: 'Copy key format', group,
    type: t.text(), default: '^[a-f0-9]{16}$', level: 'platform',
    why: 'Keys are random 16-character hex ids; anything else is refused before touching the disk.',
    appliesTo: tools, v2: 'server.js:151 (TRANSFER_KEY)',
  }),
  defineRule({
    id: 'transfer.relay.consumeOnGet', title: 'Allow fetch-and-delete', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'A Studio may fetch a copy with ?consume=1 so it is deleted as soon as it is served.',
    appliesTo: ['paste_instance'], v2: 'server.js:3107',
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
    id: 'transfer.forward.sshArgs', title: 'SSH forward options', group,
    type: t.text(), default: '-v -N -o ExitOnForwardFailure=yes -R 127.0.0.1:{port}:127.0.0.1:{port}', level: 'platform',
    why: "The machine's own SSH login is reused with a reverse forward; -v lets the gateway read whether the forward is up.",
    appliesTo: tools, v2: 'lib/relay-forward.js:21-24,53-57',
  }),
  defineRule({
    id: 'transfer.forward.retryMinMs', title: 'First retry of a dropped forward after', group,
    type: t.duration('ms', { min: 100 }), default: 2000, scopes: ['machine'], level: 'advanced',
    why: 'A dropped SSH forward is retried quickly, then with growing gaps.',
    appliesTo: tools, v2: 'lib/relay-forward.js:16',
  }),
  defineRule({
    id: 'transfer.forward.retryMaxMs', title: 'Longest gap between forward retries', group,
    type: t.duration('ms', { min: 1000 }), default: 60000, scopes: ['machine'], level: 'advanced',
    why: 'A machine that stays down is retried at most once a minute, forever.',
    appliesTo: tools, v2: 'lib/relay-forward.js:17,79',
  }),
  defineRule({
    id: 'transfer.forward.steadyMs', title: 'Forward counts as healthy after', group,
    type: t.duration('ms', { min: 1000 }), default: 60000, level: 'advanced',
    why: 'A forward that stayed up this long resets the retry gap to the shortest.',
    appliesTo: tools, v2: 'lib/relay-forward.js:19',
  }),
  defineRule({
    id: 'transfer.machineUrl', title: "Relay address for this machine", group,
    type: { ...t.text(), nullable: true }, default: null, scopes: ['machine'], level: 'advanced',
    why: 'Overrides how this machine reaches the relay; empty means the SSH forward, then Tailscale.',
    appliesTo: tools, v2: 'server.js:1064 (backend transferUrl)',
  }),
  defineRule({
    id: 'transfer.urlOrder', title: 'Which relay address to try first', group,
    type: t.choice(['forwardFirst', 'tailnetFirst']), default: 'forwardFirst', level: 'advanced',
    why: 'The forwarded 127.0.0.1 address needs no extra Studio permission, so it is tried before the tailnet address.',
    learnedFrom: { ref: '42c7542' },
    appliesTo: tools, v2: 'server.js:1062-1067,1148-1167',
  }),
  defineRule({
    id: 'transfer.publicUrl', title: 'Relay address on the network', group,
    type: { ...t.text(), nullable: true }, default: null, level: 'advanced',
    why: "Empty finds it automatically: this PC's Tailscale name, else its Tailscale IP.",
    appliesTo: tools, v2: 'server.js:756,1076-1092 (transfer.publicUrl)',
  }),
  defineRule({
    id: 'transfer.tailscale.publish', title: 'Publish the relay on your tailnet', group,
    type: t.switch(), default: true, setupSpecific: true, applies: 'app-restart', level: 'essential',
    why: "Runs 'tailscale serve' at start so remote Studios can reach the relay; it changes this PC's Tailscale settings.",
    appliesTo: tools, v2: 'server.js:757,1093-1096 (transfer.tailscale)',
  }),
  defineRule({
    id: 'transfer.tailscale.unpublishOnQuitOnly', title: 'Keep the relay published across restarts', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'A gateway restart keeps the relay reachable; it is unpublished only when the app quits.',
    appliesTo: tools, v2: 'server.js:1098-1101,3342-3360',
  }),
  defineRule({
    id: 'transfer.tailscale.binary', title: 'Tailscale command', group,
    type: { ...t.text(), nullable: true }, default: null, level: 'platform',
    why: 'Empty looks in Program Files, /Applications and /usr(/local)/bin, then PATH.',
    appliesTo: tools, v2: 'server.js:732-737',
  }),
  defineRule({
    id: 'transfer.tailscale.timeoutMs', title: 'Tailscale command time limit', group,
    type: t.duration('ms', { min: 1000 }), default: 20000, level: 'advanced',
    why: 'A hung Tailscale CLI must not hold the gateway start (unpublishing gets 10 s).',
    appliesTo: tools, v2: 'server.js:738,1099',
  }),

  // ---------------------------------------------------------------- checking a Studio can use it
  defineRule({
    id: 'transfer.check.recheckMs', title: 'Re-check relay reach every', group,
    type: t.duration('ms', { min: 1000 }), default: 600000, level: 'advanced',
    why: 'Studios that fell back to the slow inline path are re-checked now and then to notice a fix.',
    appliesTo: tools, v2: 'server.js:164 (RELAY_FRESH_MS)',
  }),
  defineRule({
    id: 'transfer.check.retryMs', title: 'Retry a check that could not run after', group,
    type: t.duration('ms', { min: 1000 }), default: 60000, level: 'advanced',
    why: 'A check that failed to run at all is retried sooner than a normal re-check.',
    appliesTo: tools, v2: 'server.js:165 (RELAY_RETRY_MS)',
  }),
  defineRule({
    id: 'transfer.check.keepWorking', title: 'Never re-check a Studio that works', group,
    type: t.switch(), default: true, level: 'advanced',
    why: "Each check leaves an undo step in the user's place, so a working Studio is left alone until its place changes.",
    appliesTo: tools, v2: 'server.js:1198-1205',
  }),
  defineRule({
    id: 'transfer.check.waitForForward', title: 'Wait for a forward that is still starting', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'Checking while the SSH forward comes up would settle every Studio there on the slower address.',
    learnedFrom: { ref: '42c7542' },
    appliesTo: tools, v2: 'server.js:1231-1233',
  }),
  defineRule({
    id: 'transfer.check.skipTestCopies', title: 'Background checks skip test copies', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'Copies come and go too fast to be worth checking ahead of time; busy or stuck Studios are skipped too.',
    appliesTo: tools, v2: 'server.js:1224',
  }),
  defineRule({
    id: 'transfer.check.forgetGoneStudios', title: 'Forget checks of closed Studios', group,
    type: t.switch(), default: true, level: 'advanced',
    why: "A closed Studio's answer is dropped, except on machines whose list just failed, so answers survive outages.",
    appliesTo: tools, v2: 'server.js:1889-1895',
  }),
  defineRule({
    id: 'transfer.allowToggleHttpEnabled', title: 'Briefly switch on HttpEnabled', group,
    type: t.switch(), default: true, level: 'essential',
    why: "HTTP must be on for a Studio to use the relay; the gateway raises it for the request and restores it, leaving an undo step.",
    appliesTo: tools, v2: 'server.js:276-290,389-405',
  }),
  defineRule({
    id: 'transfer.fixText', title: 'Where the user allows Studio internet access', group,
    type: t.text(), default: 'Assistant Settings > MCP Permissions > Connect to the internet', level: 'platform',
    why: "Named in errors when Studio's MCP sandbox blocks the relay, so the user knows where to fix it.",
    learnedFrom: { ref: '42c7542' },
    appliesTo: tools, v2: 'server.js:1275-1310',
  }),

  // ---------------------------------------------------------------- the inline fallback
  defineRule({
    id: 'transfer.inline.allowed', title: 'Fall back to inline transfer', group,
    type: t.switch(), default: true, level: 'advanced',
    why: "When a Studio can't use HTTP, the copy goes through execute_luau in chunks; only a failed serialization stops a copy.",
    appliesTo: tools, v2: 'server.js:579-640,1275-1282',
  }),
  defineRule({
    id: 'transfer.inline.stashFolder', title: 'Inline stash folder', group,
    type: t.text(), default: 'ServerStorage.__StudioGatewayTransfer_<key>', level: 'platform',
    why: "Chunks wait between calls in a non-archivable folder that is never saved with the place.",
    appliesTo: tools, v2: 'server.js:629',
  }),
  defineRule({
    id: 'transfer.inline.copyChunkChars', title: 'Inline copy chunk', group,
    type: t.number({ unit: 'chars', min: 1000 }), default: 90000, level: 'platform',
    why: 'execute_luau answers are cut around 100k characters, so each chunk stays under that.',
    appliesTo: tools, v2: 'server.js:728',
  }),
  defineRule({
    id: 'transfer.inline.pasteChunkChars', title: 'Inline paste chunk', group,
    type: t.number({ unit: 'chars', min: 1000 }), default: 200000, level: 'advanced',
    why: 'Keeps each paste request comfortably inside one MCP hop.',
    appliesTo: tools, v2: 'server.js:729',
  }),

  // ---------------------------------------------------------------- copy and paste
  defineRule({
    id: 'transfer.editModeOnly', title: 'Copy and paste in Edit only', group,
    type: t.switch(), default: true, level: 'platform',
    why: 'Serializing and pasting run against the Edit datamodel.',
    appliesTo: tools, v2: 'server.js:1125,1132',
  }),
  defineRule({
    id: 'transfer.servicesCannotBeCopied', title: 'Services cannot be copied', group,
    type: t.switch(), default: true, level: 'platform',
    why: 'Roblox can only serialize creatable instances, not the DataModel or its services.',
    appliesTo: ['copy_instance'], v2: 'server.js:300-308',
  }),
  defineRule({
    id: 'transfer.paste.newestWhenNoKey', title: 'Paste the newest copy when no key is given', group,
    type: t.switch(), default: true, level: 'essential',
    why: "Saves passing keys around; the newest copy may be another agent's.",
    appliesTo: ['paste_instance'], v2: 'server.js:1382-1386',
  }),
  defineRule({
    id: 'transfer.paste.defaultParent', title: 'Paste into', group,
    type: t.text(), default: 'game.Workspace', scopes: ['place'], level: 'advanced',
    why: 'Where pasted and inserted instances land when the agent names no parent.',
    appliesTo: ['paste_instance', 'insert_instance'], v2: 'server.js:1392,1469',
  }),
  defineRule({
    id: 'transfer.paste.deleteAfter', title: 'Delete a copy once pasted', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'Copies are one-shot unless the agent passes keep: true.',
    appliesTo: ['paste_instance'], v2: 'server.js:1393,1402-1407',
  }),
  defineRule({
    id: 'transfer.paste.keepOnFailure', title: 'Keep the copy parked when a paste fails', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'The agent can fix the destination and paste again, or discard the copy.',
    agentText: "The copy is still parked under key '{key}'; fix the destination problem and paste again, or discard it.",
    appliesTo: ['paste_instance'], v2: 'server.js:1395',
  }),

  // ---------------------------------------------------------------- insert_instance
  defineRule({
    id: 'transfer.insert.allowedFolders', title: 'Folders insert_instance may read', group,
    type: t.list(), default: ['~/Documents/GitHub', '~/.t3/userdata/attachments'], setupSpecific: true, safetyRail: true, level: 'essential',
    why: "Agents may load model files from the hub's disk only from these folders.",
    agentText: "'{path}' is outside the folders insert_instance may read: {folders}.",
    appliesTo: ['insert_instance'], v2: 'server.js:155 (DEFAULT_INSERT_ROOTS; insertInstance.roots)',
  }),
  defineRule({
    id: 'transfer.insert.maxMB', title: 'Largest model file', group,
    type: t.number({ unit: 'MB', min: 1 }), default: 64, level: 'advanced',
    why: 'Well under the relay limit, so one file cannot clog it (config may only lower it).',
    appliesTo: ['insert_instance'], v2: 'server.js:156 (INSERT_MAX_BYTES; insertInstance.maxBytes)',
  }),
  defineRule({
    id: 'transfer.insert.strictPaths', title: 'Only plain absolute paths inside the folders', group,
    type: t.switch(), default: true, safetyRail: true, level: 'advanced',
    why: 'Absolute paths, no .. segments, resolved through links and checked to stay inside an allowed folder.',
    appliesTo: ['insert_instance'], v2: 'server.js:1422-1440',
  }),
  defineRule({
    id: 'transfer.insert.modelFilesOnly', title: 'Only Roblox model files', group,
    type: t.switch(), default: true, safetyRail: true, level: 'advanced',
    why: 'Only .rbxm or .rbxmx files that really start with <roblox are loaded.',
    appliesTo: ['insert_instance'], v2: 'server.js:1427-1428,1449-1450',
  }),
  defineRule({
    id: 'transfer.insert.alwaysDelete', title: 'Never leave an inserted file on the relay', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'The file is parked only for the paste and deleted afterwards, whether it worked or not.',
    appliesTo: ['insert_instance'], v2: 'server.js:1470-1474',
  }),
  defineRule({
    id: 'transfer.insert.examplePath', title: 'Example path shown to agents', group,
    type: t.text(), default: 'C:/Users/you/Documents/GitHub/Project/out/model.rbxmx', setupSpecific: true, level: 'advanced',
    why: 'Shows agents the shape of a valid path; it should follow the allowed folders.',
    appliesTo: ['insert_instance'], v2: 'server.js:1425,2663',
  }),
];
