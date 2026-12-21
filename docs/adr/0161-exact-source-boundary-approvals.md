# ADR 0161 — Exact source-boundary approvals

**Accepted by the owner on 21 December 2026 at 20:43 UTC (FB-102).**

The current-canon check in [ADR 0145](0145-w7a-retiring-the-legendkeeper-era-code.md#5-the-kept-reworked-engines-check-by-check) groups design-history references by document. A source boundary can contain a configured term in a negative reference. The automatic check recognises only clear direct exclusions and simple lists. When the list is too complex to interpret automatically, the owner can approve one reported reference in Review.

Review offers the current sentence, matched topic and source location. It offers only an exact, unique match at the end of an explicit `This source does not define … or …` list. Multi-word leading objects may be inspected there. Questions, separated clauses, other matches in the same sentence, clipped or repeated evidence, and ordinary positive sentences are outside this approval path. A source heading has no authority. The owner supplies a reason using the existing dashboard session and CSRF guard. Agents have no route to create or revoke approvals.

Wiki migration `0050` stores the selected wiki, document and block versions, exact case-sensitive sentence and match range, active phrase configuration, approving account, time and reason. An approval can remove only that matched reference. Later document or block changes and a different phrase configuration make it inapplicable. Approval and revocation each recheck only the affected document's design-history finding in the same transaction. Any other evidence stays reportable. Revocation records its own actor, reason and time, and raises the finding again if the current check finds it. Approval changes no source text or canon.

The startup repair continues to handle only independently established automatic exclusions. There are no preapproved passages. The owner can inspect the original finding in Review once deployed.
