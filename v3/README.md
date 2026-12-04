# Agent Gateway v3 (in development)

This is the ground-up rebuild of the Roblox Agent Gateway. The plan is in [`../docs/REBUILD-PLAN.md`](../docs/REBUILD-PLAN.md).

**The live gateway is v2, in the repo root.** Nothing in `v3/` is loaded, packed, tested or released by v2, so work here can't affect running games. v3 replaces v2 in a single cut-over commit once it reaches parity. The rollback point is the tag `v2-final`.

## Rules

Every behaviour is a declared rule, with a default (today's v2 behaviour), a one-line reason, a type and scopes (global, per machine, per place). See `src/rules/`:

- `define.js`: `defineRule` and the rule types.
- `registry.js`: layered values (default → preset → user → machine → place), with where each value came from.
- `store.js`: `rules.json` (versioned, migrated with a backup) and `rules-history.jsonl` (every change, revertible).
- `decision.js`: every automatic action names its rule; refusals are `RuleRefusal`s.
- `catalog/`: every rule, one file per group (conventions in `catalog/README.md`). Rules marked `fixed: true` are constants nobody tunes: listed read-only, never settable.

`npm run check:rules` fails if code outside `src/rules/` holds a behaviour number of its own.

## Run

```
npm test
npm run check
```

## Licence

FSL-1.1-ALv2 (Functional Source License, converting to Apache-2.0 two years after each release). See `LICENSE`.
