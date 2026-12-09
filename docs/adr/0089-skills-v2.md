# ADR 0089 — Skills v2 with historical replay

**Status: Superseded** by [ADR 0098](0098-system-mechanics-retired.md) (R1, 9 December 2026). The System mechanics were removed from the bridge; this record is history, and the code and documents it links to are at commit `d82e812`. The status it had before:

**Status** Accepted for K5, 2 December 2026.

## Decision

The Skills System Mechanics Reference is the authority for D63, D64 and D65. Add `skills-v2` beside the frozen `skills-v1`. Each Skills event already pins its rule version and digest. An unversioned command on an empty ledger now resolves to v2. On an existing ledger it inherits the head's version. An idempotent retry uses the original event's version. Explicit versions are still honoured. There is no automatic migration or event rewrite.

Gate 2's native envelope already contains the rule digest and the digest of the original command. Explicitly versioned commands carry their pin in that command, as before. When a new command omits the version, the envelope also stores the resolved rule version for replay. Reading a record and rendering its native fields use the resolved head rule, never the default for a new ledger. The Gate 1 corpus and Gate 2 fixtures remain on v1.

D63 does not change the stacking order. Same-target percentages from Skill, System and Mastery effects add, apply once to the applicable base and are followed by the sum of the independent flats. K5 does not define stages for individual abilities.

D64 floors effective attributes at the end of the percentage stage. The same ordering applies to v2 pool maxima, using the attribute formula as the base and flooring before adding flats. V1 continues to refuse percentage effects on those maxima. A change of maximum applies the same absolute delta to exact current, followed by clamping. First Soul manifestation still starts AP full.

V2 floors divine intervals and XP awards at the final division. On ascension it converts the existing progress proportion to whole XP in the new interval. Both native Progress rows show whole XP or `At cap`. V1 retains its original integer rounding and exact fractional progress display.

Current resources keep the original fixed-point accounting and shared 100 ms recovery grid. The projection and affordability check use the floored amount in v2, but a successful debit subtracts the cost from the exact internal balance. No recovery rate or intermediate integration step acquires a whole-point rounding boundary.

## Racial arrays and variants

The v2 rule content contains the approved named baselines with their 125- or 150-point budgets. Named entries sharing a baseline remain distinct race IDs. Adulthood is recorded separately and adds 20 points once, with at most 10 in any one attribute. K5 does not infer biological adulthood or an Arcane Soul.

Nephilim and Devils require a recorded variant. The registry key is `(raceId, variantId)`. The immutable record includes the name, five nonnegative whole values totalling 150 in STR / AGI / END / INT / MND order, and at least one basis page reference. A creation or race replacement pins the key and the record's digest. Replay refuses missing or changed records, even if a change only affects the basis. Recording a new variant leaves the rule digest unchanged.

## Consequences and follow-up

There is no data migration or live storage in K5. K6 must supply a durable, project-scoped LegendKeeper registry and an immutable recording path that preserve old records and basis references across restarts and resolve their exact digests during replay. Until then the default native provider refuses builds requiring a variant. K5 provides the resolver interface, in-memory registry and offline acceptance tests.

Competing unpayable upkeeps with no established causal order and undefined per-ability effect stages remain open. The tests exercise only settled cases with explicit event order.
