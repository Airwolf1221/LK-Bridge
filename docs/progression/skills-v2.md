# K5 · Skills v2

The rule source is the Skills System Mechanics Reference, particularly D63–D65, Stat baselines and adulthood, XP formulas, rewards and rounding, and HP, AP and Stamina formulas. [ADR 0089](../adr/0089-skills-v2.md) records how the engine implements them.

## Starting a ledger

Omit `ruleVersion` on a new `character.create` command to use v2. Subsequent commands can omit it to inherit the current version. Gate 1 and Gate 2 fixture commands explicitly select v1 and replay unchanged. Author reads report the version and digest in effect. Pass the intended rule set to `loadGraph(input, rules)` for v2 graphs that define percentage bonuses on `SKL_HP`, `SKL_AP` or `SKL_STA`. Loading a legacy graph without a rule argument still validates it as v1.

Use the exact race ID from `skillsV2.character.racialArrays` for a fixed baseline, such as `human`, `high-elf` or `sarkaz-female`. The earlier generic `elven` shorthand is v1-only. Fixed vectors are selected by the engine and cannot be overridden. Record biological adulthood as its own attested allocation. The engine enforces the 20-point total, the 10-point per-attribute limit and the once-only grant.

For `nephilim` or `devil`, record the variant before creating the build. The in-memory implementation takes an ordered five-value array and a non-empty array of opaque LegendKeeper page references. Pass its `variantId` and `digest` together as the creation command's `variant` field, and supply the registry to the same append and replay path. A later build can reuse that pin. To change any recorded field, use a new variant ID.

## Verification and handoff

The v2 unit suites cover all racial IDs and budgets, variant integrity, D63 stacking, D64 rounding, exact recovery and settled Active Skill events. The mock native contract covers the persisted v2 pin, whole-point meter updates, both XP displays and a zero-write replay after restart. The historical Gate 1 report remains an evidence pack for v1, and the Gate 2 fixture remains a zero-write replay.

K6 must supply a project-scoped durable registry, resolve the same immutable record on every replay and retain its supporting page references. LegendKeeper storage, an authoring route for variants, competing unpayable upkeeps without causal order and undefined ability-specific stages are outside K5.
