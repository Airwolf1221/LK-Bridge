# ADR 0099 — C1.1: automatic edits that work on formatted text; every dashboard item actionable

**Status** Proposed, 10 December 2026. Builds on [ADR 0094](0094-i1-inconsistencies.md),
[ADR 0096](0096-i1-1-inconsistency-sweeps-off-the-event-loop.md) and
[ADR 0097](0097-i12-deciding-sweeps-legacy-dates-cleanup.md).

## Context

Every planner that changed prose (the clean-up's cuts, an inconsistency's Fix, a legacy date's Accept, the consistency
pick's sentence edits, the chronology prose fixes) matched a sentence against one text run. A sentence that crossed a
bold date, an italic word, a link or a mention was "not in one piece" (`NOT_ONE_PIECE`), or "split by formatting", and
the item stopped there: a message on the dashboard telling the owner to do it by hand, or to ask an agent. In Arkona
nearly every long sentence holds a bold date and a mention, so most items were dead ends. The owner's two examples:

1. "The former **4A 554** anonymous-commander reports, **Zarzakh 7th, 4A 585** [[Authority]] dossier and **4A 600**
   public coronation have been withdrawn." (a clean-up cut across three bold dates and a mention);
2. "…which otherwise would have begun as early as the **Isar 30th, 4A 527** royal encounter at [[Mulk al-Mithra]], …"
   (a one-figure date correction inside a bold run, beside a mention).

The same chunk carries the owner's addendum: whose sentence it is, placeholder names, shared offices, a subject's
context at deep offsets, and the clean-up's detection.

## Decisions

### The shared span editor

1. **One editor for every planner** (`src/text/span-edit.ts`). It finds a span across runs by its placed text (white
   space, quotes and dashes folded; the first or a named occurrence), narrows a replacement to the words that differ,
   and writes the new runs:
   - marks are kept: new text takes the marks where the change begins;
   - a mention or link whose label survives is kept whole; one whose label goes is removed whole and **listed**
     ("removes the mention of X") in the plan, the dry run and the job's title;
   - a hard line break is a node, never text;
   - the seams are tidied (an orphaned comma, doubled spaces, a sentence's full stop);
   - a span may cross two blocks;
   - an unsupported inline node (an inline icon) is never cut. If a span holds one, the plan stops with the affected
     blocks as a draft (decision 3).
2. **Wired everywhere**: `cleanup_apply` and the Clean-up page's Accept, the Inconsistencies Fix (consistency, retired,
   report and legacy-date items), the consistency pick's sentence and field edits, and the chronology prose fixes.
   `NOT_ONE_PIECE` is gone. `cleanup_apply` takes `dryRun`: each block whole, before and after, as Markdown, with what it
   also removes; nothing written.

### Never a dead end

3. **Edit and apply.** Where an automatic plan stops, the dashboard opens the affected block(s) as Markdown (mentions as
   `[[Name]]`, anything Markdown cannot show as a `⟦keep N⟧` token that can be moved but never deleted). The suggested
   change is pre-filled as far as it could be applied, with the reason it stopped. The owner's text is written through
   the same job path as any Fix: If-Match, journalled, on the Review page with Revert. A block that changed since the
   draft is refused with a fresh draft. Offered for Clean-up proposals, every Inconsistencies item with a Fix, and
   legacy dates.
4. **A block LegendKeeper's API cannot write back** (it holds an inline icon) is shown read-only in Edit and apply with
   that reason: only the LegendKeeper app changes it. This is the one thing that is not automatable.
5. No owner-facing message on these paths names an agent tool or says "by hand" (a test reads the dashboard pages and
   the owner's paths).
6. **On deploy** (migration `5750`), clean-up proposals, inconsistency fixes and legacy dates that failed with the old
   split or by-hand errors return to open.

### Negated retired mentions

7. A negated retired mention ("copper-auburn, not blonde") has **Remove…** (a preview with the negated clause removed,
   then Edit and apply), **Edit and apply…**, **Intentional** and **Dismiss**. It is also a clean-up finding: one
   underlying item, resolved in either pane. **Not design history** on the Clean-up page (this page, or everywhere for
   the matched phrase) marks the inconsistency intentional and keeps the phrase out of later scans (listed under
   Exclusions, each removable).

### The addendum

8. **Whose sentence it is** (the guide): a pronoun belongs to the sentence's subject as written, and a possessive or
   another named person makes it someone else's sentence.
9. **Placeholder names** ("Undefined", "None established", "None <word>", "Not established", "N/A", "TBD") are never
   a name or an alias.
10. **Shared offices** (Hanimsultan, Sultan, Valide Sultan, Caliph and the others in `SHARED_OFFICES`) never resolve to
    one person, whatever the identity pages say: the subject listing marks them shared, `resolveIdentity` returns
    nothing for them, and they are never a subject (`OFFICE_NOT_A_PERSON`).
11. **A subject's context at deep offsets.** `inconsistency_subject_context` timed out deep into a large subject
    (Mehrana, 6,633 passages) because every passage normalised every snapshot state's full text to find when its words
    were written: passages × states × page size, again on every call. The normalised history is now cached per piece
    (bounded, cleared with a new generation) and each passage's changedAt is kept with the subject's result. The context
    also takes filters: `page` (id or name), `where` (`authority` or `elsewhere`) and `term`. A scale test pages 7,000
    passages.
12. **Clean-up detection.**
    - No bare "Provenance" heading (Provenance Magic, a race's provenance, "Visual Provenance" are in-world), only the
      provenance of the text itself.
    - Missed headings are added ("Archived National Detail", "Original National Archive", "Retired …", author-facing
      notes). The sections after a "Retained account" heading follow it until a heading where current canon resumes.
    - The owner's phrases are added: "supersedes the old", "the discarded", "is retired", "the removed", "author-facing".
    - "rewrite" and "pre-rewrite" are in-world where the passage or its section names Yue Bailu (the Spark's rewriting of
      history), so never flagged there. Everywhere else they are design history, but only as a proposal
      (`AMBIGUOUS_NEEDS_PROPOSAL`).

## Consequences

- Most items that stopped at "not in one piece" now write automatically; the rest open in Edit and apply.
- The default patterns change; an owner who customised `CLEANUP_HEADING_PATTERNS` or `CLEANUP_PHRASE_PATTERNS` keeps
  their own list and adds the new ones if wanted. The in-world names and the shared offices are constants, not
  settings.
- New routes: the drafts and Edit and apply for proposals, inconsistencies and legacy dates; Not design history and the
  exclusions. Migration `5750`.
