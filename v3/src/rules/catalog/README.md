# Rule catalog

Every setting a person can change is declared here, one `defineRule` per rule (see `../define.js` for the fields). The app shows these and nothing else. A value everyone would set the same way is not a rule (the user, 2026-12-04: "If everyone would have it on, or everyone would have it off, it isn't a setting"; safety rails nobody should turn off included): it is a documented constant in `../../constants/<group>.js` (see `../../constants/README.md`; the user, 2026-12-04: "If you can't change the settings, we shouldn't show them"). The gateway reads rules only through the registry, and code outside `src/rules/` and `src/constants/` may not hold behaviour numbers of its own (`npm run check:rules`).

## Conventions

- **One file per group.** Each exports `default` as an array of rules. The group id is the file name without `.js`.
- **Id prefix = area**, dotted camelCase. Units go in the id where they apply: `studio.launch.gapMs`, `testCopies.idleCloseMs`, `uploads.autoApprove.clearImages`.
- **The default is today's v2 behaviour.** It's the value the v2 code uses when config doesn't set it (decision 2026-12-04: defaults never change behaviour). the user's own config values are not defaults; they come in through the import of his live config. The exception is when the v2 code default itself is the user's setup (e.g. the update repo, the screening model names, the insert folders). Then keep it and set `setupSpecific: true`, so it gets a neutral default before strangers install.
- **`why`** is one plain line a stranger understands, and never a diary entry. Dates and commits go in `learnedFrom`.
- **`scopes`** are exactly where a value may be set (`['global']` when left out). `['machine']` is a setting that lives on each machine's page and has no global value (the machine's name, Agents may open test copies here, Test copies at once, Can approve uploads); `['global', 'machine']` has a value everywhere that a machine may override (launch gap and Play warm-up for a slow PC, tools turned off). Add `'place'` only where a game could reasonably differ.
- **`safetyRail: true`** for rules that protect the Roblox account, the user's machines or work, or the approval gate.
- **`level`**: `essential` (shown in Key rules; about 30 overall), `advanced` (tuning), or `platform` (facts about Studio, Roblox or the OS, such as paths and log patterns).
- **Only what a person may change.** An internal constant, platform fact or protocol detail nobody would change (poll intervals, backoffs, caches, log patterns, Roblox limits, wording that describes how the gateway works) goes in `src/constants/<group>.js` as a documented `export const`, not here. There is no `fixed` field: `defineRule` refuses it. A rule belongs here only if real users would genuinely choose different values, or the user's own imported config already differs from the default (the catalog test caps the catalog at 35 rules; 32 today).
- **`lockedBy`** names a constant (`'machines.MACHINES_HUB_LOCKED'`), never a switch: a lock nobody should turn off is fixed in code. The store then refuses a change without `unlock: true`, which the dashboard passes after its warning dialog. The hub row's button says "Change hub…" (`MACHINES_HUB_CHANGE_LABEL`), never "Unlock".
- **`enforcement: 'advised'`** when v2 only tells agents and doesn't enforce (e.g. "edit only on the hub").
- **`agentText`** is the sentence an agent receives when the rule acts, with `{placeholders}`. Fixed wording is a `NAME_TEXT` constant instead.
- **`v2`** is where it lived: `server.js:2406`, `lib/place-launcher.js:36`, or a config key.
- **`appliesTo`** lists the tool names or views it affects.
