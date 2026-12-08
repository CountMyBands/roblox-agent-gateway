# Constants

Values the gateway needs that nobody changes: internal constants (poll intervals, backoffs, caches, size caps), platform facts (paths, log patterns, Roblox limits, ports of other programs) and the fixed wording of what agents are told. They live here, in code and docs only. The app does not show them, because the user decided (2026-12-04): "If you can't change the settings, we shouldn't show them." Everything a person can change is a rule in `../rules/catalog/`.

Until 2026-12-04 most of these were catalog rules marked `fixed: true`. Rules can no longer be fixed: `defineRule` refuses the field. The same day 83 more settings became constants, because everyone would set them the same way (the user: "If everyone would have it on, or everyone would have it off, it isn't a setting"); their comments say `Same for everyone:` and `Was the rule <id>`. A lock on a setting (`lockedBy`, e.g. the hub behind Change hub…) is a constant too: `MACHINES_HUB_LOCKED`.

## Conventions

- **One file per area**, named after the rule catalog group it belongs with: `machines.js`, `launches.js`, `uploads.js`… The settings for an area are in `../rules/catalog/<area>.js`, its constants in `<area>.js` here.
- **Plain named exports in UPPER_SNAKE**, one `export const` per value: `export const STUDIO_LAUNCH_POLL_MS = 3000;`. No objects that group them. Import what you use: `import { STUDIO_LAUNCH_POLL_MS } from '../constants/launches.js';`.
- **The name is the old rule id in UPPER_SNAKE**: `studio.launch.pollMs` became `STUDIO_LAUNCH_POLL_MS`, `gateway.readOnlyTools` became `GATEWAY_READ_ONLY_TOOLS`. Units stay in the name (`_MS`, `_MB`, `_SECONDS`). A search for the old id finds the constant's comment ("Was the fixed rule …").
- **Every export has a `/** */` comment right above it** saying what it is (the first line, with its unit), why it has this value (`Why:`), and where it lived in v2 (`v2:` file:line or config key). Where it came from goes in `Learned from:` (date, commit). The comment also says whether it is a safety rail, a platform fact, the user-specific, only told to agents, and which tools it applies to. `npm run check:rules` fails on an export without one.
- **Lists and objects are frozen** (`Object.freeze`), so no code can change a constant at runtime.
- **Agent-facing text** is a constant too. A value that agents are told about when it acts has a companion `NAME_TEXT` with the sentence (`{placeholders}` are filled in at runtime), e.g. `HEALTH_NEVER_RETRY_TIMED_OUT_CALLS` and `HEALTH_NEVER_RETRY_TIMED_OUT_CALLS_TEXT`. The MCP instruction sentences are also collected by name in `AGENT_TEXT_INSTRUCTION_SENTENCES`, sent in the order `AGENT_TEXT_INSTRUCTIONS_ORDER` gives.
- **Numbers are allowed here and in `../rules/` only.** Anywhere else, `npm run check:rules` fails on a behaviour number: import the constant (or read the rule) instead.
- **Every constant is read.** A constant nothing acts on is a rule that silently does nothing (v3 once declared `MACHINES_FOLLOW_STUDIO_UPDATES` and never followed an update), so `npm run check:rules` fails on a documented constant that no code outside `src/constants/` reads. Read means its name appears in code, not a comment, in `src/` (outside this folder), `bin/`, `dashboard/`, `electron/` or `scripts/`: imported, or named as a reason (`'area.NAME'` in a Decision). The v2 import's mapping to `'area.NAME'` does not count; a constant another constant is built from is read when that one is; a `NAME_TEXT` is read when its `NAME` is named as a reason. A constant that documents something no code reads on purpose (a platform fact, or a fixed behaviour the code does unconditionally) says so with a `Doc-only: <reason>` line in its comment, naming where the behaviour lives.

## Naming a constant as a reason

`index.js` gathers every file as `AREAS` and resolves a reference written `'area.NAME'`, e.g. `'health.HEALTH_LIST_TIMEOUT_MS'`, with `constant(ref)` (it throws on an unknown one).

- A **Decision** names the editable rule that governs the action (`{rule: 'studio.launch.gapMs'}`). When no setting governs it, because the value behind it is fixed here, it names the constant instead: `{constant: 'health.HEALTH_NEVER_RETRY_TIMED_OUT_CALLS'}`. Agents then read `(fixed in code: health.HEALTH_NEVER_RETRY_TIMED_OUT_CALLS)` after the text. A Decision with neither is refused, so there are still no anonymous decisions.
- The **v2 import** maps a v2 config key to a constant by the same reference. A v2 value equal to the constant is reported as such; a different one goes to `unmapped` with the reason `fixed in code (constants/<area>.js NAME)`, since v3 has no setting to carry it.

## Changing a constant

Change the value in its file, update the comment's `Why:` if the reason changed, and run `npm run check`. If people turn out to need to change it, move it back into the rule catalog as an ordinary rule, with a `v2`, a `why` and today's value as its default.
