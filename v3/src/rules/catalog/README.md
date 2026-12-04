# Rule catalog

Every setting a person can change is declared here, one `defineRule` per rule (see `../define.js` for the fields). The app shows these and nothing else. A value nobody changes is not a rule: it is a documented constant in `../../constants/<group>.js` (see `../../constants/README.md`; the user, 2026-12-04: "If you can't change the settings, we shouldn't show them"). The gateway reads rules only through the registry, and code outside `src/rules/` and `src/constants/` may not hold behaviour numbers of its own (`npm run check:rules`).

## Conventions

- **One file per group.** Each exports `default` as an array of rules. The group id is the file name without `.js`.
- **Id prefix = area**, dotted camelCase. Units go in the id where they apply: `studio.launch.gapMs`, `testCopies.idleCloseMs`, `uploads.autoApprove.clearImages`.
- **The default is today's v2 behaviour.** It's the value the v2 code uses when config doesn't set it (decision 2026-12-04: defaults never change behaviour). the user's own config values are not defaults; they come in through the import of his live config. The exception is when the v2 code default itself is the user's setup (e.g. the update repo, the screening model names, the insert folders). Then keep it and set `setupSpecific: true`, so it gets a neutral default before strangers install.
- **`why`** is one plain line a stranger understands, and never a diary entry. Dates and commits go in `learnedFrom`.
- **`scopes`**: add `'machine'` for anything that can sensibly differ per machine (launch gap, Play warm-up, test copies at once, agent Play, autoPick, Studio paths, idle close…). Add `'place'` only where a game could reasonably differ.
- **`safetyRail: true`** for rules that protect the Roblox account, the user's machines or work, or the approval gate.
- **`level`**: `essential` (shown in Key rules; about 30 overall), `advanced` (tuning), or `platform` (facts about Studio, Roblox or the OS, such as paths and log patterns).
- **Only what a person may change.** An internal constant, platform fact or protocol detail nobody would change (poll intervals, backoffs, caches, log patterns, Roblox limits, wording that describes how the gateway works) goes in `src/constants/<group>.js` as a documented `export const`, not here. There is no `fixed` field: `defineRule` refuses it. Prefer fewer settings: a rule belongs here only if a stranger might plausibly change it (the catalog test caps the catalog at 120 rules; 116 today).
- **`enforcement: 'advised'`** when v2 only tells agents and doesn't enforce (e.g. "edit only on the hub").
- **`agentText`** is the sentence an agent receives when the rule acts, with `{placeholders}`. Fixed wording is a `NAME_TEXT` constant instead.
- **`v2`** is where it lived: `server.js:2406`, `lib/place-launcher.js:36`, or a config key.
- **`appliesTo`** lists the tool names or views it affects.
