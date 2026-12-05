# Roblox Agent Gateway v3 (in development)

This is the ground-up rebuild of the Roblox Agent Gateway. The plan is in [`../docs/REBUILD-PLAN.md`](../docs/REBUILD-PLAN.md).

**The live gateway is v2, in the repo root.** Nothing in `v3/` is loaded, packed, tested or released by v2, so work here can't affect running games. v3 replaces v2 in a single cut-over commit once it reaches parity. The rollback point is the tag `v2-final`.

## Rules

Every setting a person can change is a declared rule, with a default (today's v2 behaviour), a one-line reason, a type and scopes (global, per machine, per place). See `src/rules/`:

- `define.js`: `defineRule` and the rule types.
- `registry.js`: layered values (default → preset → user → machine → place), with where each value came from.
- `store.js`: `rules.json` (versioned, migrated with a backup) and `rules-history.jsonl` (every change, revertible).
- `decision.js`: every automatic action names its rule, or the constant behind it when no setting governs it; refusals are `RuleRefusal`s.
- `catalog/`: every rule, one file per group (conventions in `catalog/README.md`). 36 today, all editable: the user (2026-12-04), "If everyone would have it on, or everyone would have it off, it isn't a setting." The 83 cut that day are constants now.

## Constants

Values nobody changes (poll intervals, backoffs, caches, platform facts such as paths and log patterns, Roblox limits, the fixed wording agents are told) are not rules and the app does not show them: "If you can't change the settings, we shouldn't show them" (the user, 2026-12-04). They live in `src/constants/<area>.js`, one file per rule group, as `export const UPPER_SNAKE` values. Each has a comment saying what it is, why it has this value and where it lived in v2. 681 values today (776 exports with the 94 agent texts that go with them and the instruction-sentence map); conventions in `src/constants/README.md`.

`npm run check:rules` fails if code outside `src/rules/` and `src/constants/` holds a behaviour number of its own, or if a constant has no `/** */` comment.

## Run

```
npm test
npm run check
```

`node bin/dev.mjs` runs the gateway (observe mode, dev ports); `node bin/demo.mjs` runs it on fakes for the dashboard. A machine paired by code (Add a machine > Code) is reached through the gateway app on it: the hub opens the device port (`DEVICES_V3_DEV_PORT` until the cut-over) and the app runs `startDevice()` from `src/devices/index.js` (`node bin/device.mjs --hub <url> --code <code>` in dev runs): the link (`client.js`) and an agent endpoint on that machine (`agentMcp.js`, `http://127.0.0.1:5761/mcp` until the cut-over) whose calls reach the hub over the link. The device port also serves the dashboard to paired machines and is published on the tailnet. See "The device port" in `src/core/API.md`.

## Licence

FSL-1.1-ALv2 (Functional Source License, converting to Apache-2.0 two years after each release). See `LICENSE`.
