# ADR 0088 — Skills System Records in Working

**Status: Superseded** by [ADR 0098](0098-system-mechanics-retired.md) (R1, 9 December 2026). The System mechanics were removed from the bridge; this record is history, and the code and documents it links to are at commit `d82e812`. The status it had before:

**Status** Proposed for Gate 2. Mock acceptance is executable. The owner records live evidence separately.

## Authority and inputs

A System Record uses the S2 single-block System Ledger. Each append pins a K3 command digest, rule digest, provider revision, state digest, pre-image hashes of the managed native fields and the preceding native event hash. The bridge independently replays each command and checks the entire envelope. The engine head is the K3 record digest. The native head includes the envelope and has its own hash chain.

The default definition provider verifies the Gate 1 corpus manifest, six graph revisions and five scenario files. Fixture inputs and their attestations are selected by scenario and sequence. An additional attested K3 command can be supplied as a JSON code block in the page's Hidden document. The ledger names that immutable input by SHA-256. Keep every referenced input available for replay. Changing or losing one stops replay. A private command's public event identity hashes its original identifier. Private evidence, source text and predicates stay out of the searchable ledger. The author read exposes the replayed evidence. The holder read serialises only the K3 holder allowlist, including on stored-result and failure paths. S2 handles snapshot indexing and audited access to Hidden.

## Native fields and ownership

The unregistered Working proposal specifies the mechanical fields and leaves layout open. The fixture uses a System Statistics group with five effective attributes, level, exact progress, active cap, four point accounts and the Projection row. Each account displays earned, spent, refunded and unspent totals. System Pools holds HP, AP and STA. The Skills infobox shows level, progress, regime, cap and the three pools. The four dedicated collections contain unique page references for held abilities, improvements, signatures and system nodes. The pinned Gate 1 graphs have no page references. Contract tests supply a separate linked graph revision.

K4.2 follows the redesigned System Build layout (`n6do37lp`). An older sidebar Regime row is outside the projection and is not updated or removed. Progress shows exact XP into the interval and the interval cost in both places, or `At cap`. Under `skills-v1`, ascension preserves normalised progress and its fractional XP remainder is displayed exactly. K5 adds separate `skills-v2` projections and pins, documented in [ADR 0089](0089-skills-v2.md). This does not change the rule digest or replace ledger events. The old ratio text is expected drift until the owner authorises reconciliation.

No-Soul AP is absent from the meter. Before removal the bridge records the item's ID, position and S2 style. Awakening restores those values and uses the replayed current and maximum. The infobox can display 0/0. LK meters use numeric display values. Precise resource arithmetic remains in the engine. Unresolved recovery refuses an affected projection.

## Commit and recovery

A dry run returns both complete engine states, the appended record and all native differences. Its token binds the page, command, prior head, observed versions and managed values. Commit resolves the page again, verifies the configured Arkona selection and live LK project identity, re-reads and re-plans. The target must have a BWRK name, Working tag and Status and an unbroken live ancestry to the confirmed [NAV] Working ID.

The conditional S2 append commits the event. Each difference then goes through the existing S2 writer with the caller's principal. SQLite records intent, event identity and field outcomes. Each underlying job retains the Working scope guard in its persisted origin. Versioned writes use If-Match. Sidebar writes without a provider ETag use S2's fenced pre-image check. LK provides no atomic transaction spanning the ledger, page ancestry, sidebar and Main document. A bridge writer serialises operations for each page. Provider checks also cover a competing runtime and queued steps.

A fresh independent read replays the ledger and reads all native fields before setting the in-sync fact. Another read checks the marker. A lost append acknowledgement triggers a native identity and content lookup. Reconcile only projects events already present. It accepts an unfinished field at its attested pre-image or at its desired value. An unexpected value or a change to a verified field produces a drift report. A write-scope caller can carry the owner's decision to restore the reported projection. The decision token binds the observed differences, versions, project, page and head. A subsequent app edit requires a fresh decision.

The bridge exposes no wider write scope in this revision. The live probe is a separate owner action on a new synthetic page. [Gate 1 evidence](../progression/gate1-evidence.md) · [Gate 2 probe](../progression/k4-live-probe.md)
