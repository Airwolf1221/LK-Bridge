# Offline progression engine

The public entry point is `src/progression/index.ts`. Supply one character's ledger, its advancement model and the definitions applicable to that ledger. Each event carries a caller-assigned identity and Kumikan date. The caller owns character identity, continuity, calendar interpretation and definition versioning.

```ts
const snapshot = replay(events, definitions);
const result = plan(snapshot, action, attestations, definitions);
if (result.event && appendCheck(snapshot, result.event) === 'append') {
  const projection = project(result.newState, definitions);
  // A storage adapter can compare its previously stamped values with this projection.
  const status = diff(previousRead, projection);
}
```

An empty ledger supports planning the initial `core.create`. A refusal returns a null event, the original snapshot and a reason. A retry with the same identity and contents returns the prior event. Pass the snapshot to `appendCheck` for deduplication anywhere in its history. A caller supplying just the last event can check that event's identity, sequence and hash. Storage still needs a conditional append to close the race after checking.

## Model interface

| Member                     | Responsibility                                                                                                                                   |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `id`, `actions`, `initial` | Declare the event namespace, its accepted operations and its starting state.                                                                     |
| `apply`                    | Apply one operation to an isolated candidate state. Planning and replay use this same implementation. Reset eligibility and effects belong here. |
| `levelTerm`, `cap`         | Supply the HP adjustment and the current advancement cap.                                                                                        |
| `slots`                    | Supply ordinary and exempt holding capacities.                                                                                                   |
| `xpCost`, `gate`           | Price the next purchase in an account and describe whether it is available, temporarily blocked or closed.                                       |
| `fields`, `collections`    | Supply model-specific display values and selected references.                                                                                    |

The core exposes contribution and ability-grant operations. The ordinary model supplies a counted-level HP term. The cultivation and test tree models supply zero. This keeps the deficit-preserving resize in one place, including during a rebuild that changes several statistics at once.

Grant exemption was the most delicate boundary. The awarding model establishes exemption and source. The core carries both through a change of ability form, including a change of slot type. A second boundary arose in projection. Selected collections belong to the model, so the test tree can project purchases without inventing primary and secondary selections. A model without level purchases still implements the XP policy methods. Cultivation reports a closed gate and refuses a price lookup.

## Decisions for review

| Topic                  | Implementation                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Numeric representation | Durable inputs use integer or decimal strings. Calculations use bigint and decimal ratios. The award is rounded down after multiplication.                                                                                                                                                                                                                     |
| Evidence               | An attestation identifies the requirement, the owner as decision maker and at least one nonblank evidence reference. Only requirements explicitly labelled as predicates can consult a registered deterministic checker. Evidence references stay opaque during offline processing.                                                                            |
| Time and identity      | The engine accepts the supplied nonblank date without reconstructing calendar precision, life history or elapsed activity. It refuses to manufacture a missing date.                                                                                                                                                                                           |
| Corrections            | A correction takes the effective position of its target. A later correction must cite the current replacement. The entire effective sequence must still validate. Earlier physical entries keep their original digests.                                                                                                                                        |
| Published definitions  | Replay uses the caller's fixed catalogue. Changes that alter a recorded state produce a digest mismatch. Version selection and archiving of catalogues are adapter responsibilities.                                                                                                                                                                           |
| Baseline and awakening | Fixed spreads apply to human and elven inputs. Other races require explicit, valid allocation data. Creation distinguishes an elven natal Soul from a later racial transition. A genuine transition preserves an existing Soul.                                                                                                                                |
| External facts         | Recorded observations require evidence. Facts scoped to the person survive a change of race. Facts scoped to the current race must be established again. Intrinsic faculties occupy no System ability slots.                                                                                                                                                   |
| Advancement            | Entry buys the first level through selection. A later option starts at local zero with its selection grants. The first earned level on that option applies its first growth increment. Shared definitions preserve the original progression kind.                                                                                                              |
| XP                     | Awards and purchases are separate events. A joint award requires independent relevance for both accounts. At a boundary the level purchase discounts any remaining balance once. Pricing a reserve at a completed stage requires actual eligible successor offers. The discarded reserve overflow counts only the discounted excess.                           |
| Ability decisions      | A scheduled grant fills a free slot immediately. Saturation creates a pending decision. A later advancement waits for that decision. A hidden form requires an authentic offer, a mastery attestation and one identifiable held origin. Declining closes that form. A holder-facing catalogue includes only individually disclosed, held or pending abilities. |
| Stamina                | A valid initiation pays its defined costs. An interruption of a recorded sustained activation ends it without a refund. A recovery event supplies circumstances and seconds. Ordinary physical movement and unspecified ability effects have no implicit cost or simulation.                                                                                   |
| Reconstitution         | Validate both new routes as a single candidate. Rebuild from the racial and adult foundation, archive both old accounts, and resolve saturated grants explicitly. Deferred exemption can fund eligible secondary Entry levels. An independently established lower cap below earned credit refuses reconstruction.                                              |
| Cultivation            | Each of the first eight attempts needs its defined split, including failed attempts. Only success applies the award. The ninth confers zero regular points and zero further equivalent levels. The model supplies no HP level term. The repository contains only a labelled test split.                                                                        |
| Native projections     | The output uses logical row keys and definition IDs. S2/S3 must bind native property rows and meter styles. Comparison uses the last stored projection stamp, its event identity and the values actually read. A missing stamp, divergent history or edited value reports drift.                                                                               |

## Validation

Run `npm test -- test/unit/progression` for the focused suite and `npm test -- test/unit test/contract` for the unit and mock contract suites. The focused tests cover ledger races and corrections, both production models, a test-only talent tree, resource and XP arithmetic, qualification refusals, grant histories and projection differences. The deployment verifier in the broader suite needs a writable systemd runtime directory.
