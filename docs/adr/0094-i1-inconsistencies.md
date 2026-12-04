# ADR 0094 — I1: inconsistencies (retired descriptions, agents' sweeps and reports, the Inconsistencies page)

**Status** Proposed, 4 December 2026.

## Context

arkona_consistency (ADR 0064) compares structured facts: births, deaths, identity fields and chronology rows. Most of
what drifts in the repository is prose, and much of that prose was written before a redesign. The owner's live
example: Mehrana al-Khalid's blonde, blue-violet-eyed design is retired. Her Reincarnational Continuity, Visual
References and Personality pages say so, but "Nomad Frontier - Region", section "White Mane and the Ulkun", still says
"Mehrana is blonde". No check finds that sentence, and no agent can be pointed at "everything that mentions Mehrana"
without reading the whole repository live.

I1 adds three things:

1. **Retired descriptions** (deterministic, nightly): the owner declares that some terms no longer describe a subject,
   and the audit reports every sentence about that subject that still uses one.
2. **Agents' sweeps and reports**: MCP tools that give an agent a queue of subjects, each subject's whole evidence from
   the full-text index, and a way to report one inconsistency at a time. Agents never edit.
3. **The Inconsistencies page**: one list for the owner, combining arkona_consistency's findings, the retired
   descriptions' findings and the agents' reports, with Fix, Intentional and Dismiss.

Nothing here calls LegendKeeper except the owner's Fix, which writes one passage as one job with If-Match.

## Decisions

1. **Where a declaration lives: the bridge's database, not a sidebar fact.** The brief allowed either an authority
   page's sidebar fact or an entry the owner keeps on the dashboard. The dashboard entry (`retired_descriptions`,
   migration 5700) wins:
   - adding one needs no LegendKeeper write, no If-Match and no change to the pack's fields;
   - it takes effect at the next audit, and is editable, deactivatable and deletable at once;
   - every change is in the audit log (`inconsistency.declaration.add`, `.update`, `.delete`).

   A declaration holds:
   - the subject, and its identity page when the subject is a character (found from the authority pages' owner, or a
     unique character name);
   - the authority pages (the pages that say the description is retired);
   - the terms, and optionally what replaced them;
   - names that mean the subject on every page;
   - a note, and whether it is active.

   The authority pages stay the evidence: each finding names them.

2. **Attribution is arkona_consistency's rule A.** A term counts only when the name governing it is the subject's, and
   never through a pronoun or another name. `src/inconsistencies/retired.ts` reads four shapes, in this order:
   - attributive: "blonde Mehrana", "blonde-haired Mehrana";
   - possessive: "Mehrana's blonde hair";
   - predicative: the name is the subject of a linking verb ("Mehrana is blonde", "Mehrana's hair is copper-auburn,
     not blonde"), with relative clauses and possessive nouns stripped from the subject;
   - appositive: "Mehrana, blonde and tall".

   A barrier word between the name and the term breaks the link: of, by, for, to, from, like, unlike, who, which,
   that, when, after, before, while, because, than. So none of these is Mehrana's:
   - "the daughter of a blonde woman";
   - "Mehrana met a blonde rider";
   - "Mehrana met Ayla, who is blonde".

   Names are folded for accents, and so are terms. A term matches whole words, with hyphens or spaces between its
   words.

3. **Which names count.**
   - A character's full names, aliases and given-and-surname combinations count on every page.
   - Its given name alone counts on every page only when no other character of the continuity has it. This differs
     from arkona_consistency, which counts a given name only on the character's own pages. Here the owner has named
     the subject and its terms, so a mention by first name ("Mehrana is blonde") is the case that matters.
   - A name another character shares (Mehrana I and II share "Mehrana" and "Mehrana al-Khalid"), or a title, counts
     only on the subject's own pages.
   - **The exception:** the declaration's own `aliases` claim names for the subject on every page, shared or not.
     That is how the live example is found: the owner names "Mehrana" for the retired design.

4. **What is scanned.**
   - Every sentence of every page in scope, plus sidebar fields on the subject's own pages. A field describes its
     page's own subject, so it never counts elsewhere.
   - Table rows are skipped, as arkona_consistency's rule C skips them.
   - The scope is arkona_consistency's. Left out: archived pages, the Legacy Canon Archive, the Design References,
     other continuities, narrative pages, and the sections the pack marks pre-rewrite (`nonCurrent.exclude`).
   - Working pages stay in, labelled with their lifecycle.

5. **Three readings of a mention.**
   - **Plain:** a `retired_description` finding (warning).
   - **Negated** ("not blonde", "no longer blonde", "rather than blonde", within two words): still reported, as
     `retired_description_negated` (info), and marked. Such a sentence is usually right, but it keeps the retired
     description alive, so the owner decides.
   - **A statement that the term is retired** (retired, replaced, superseded, formerly, original design…):
     - on an authority page, skipped, because it is what the declaration rests on;
     - on any other page, reported as negated.

   Each finding carries:
   - the page, section or field, lifecycle and excerpt;
   - the authority pages and what replaced the term;
   - a `passageId`, the same id the sweep tools use.

   The findings form a new audit category, `retired_descriptions`. They are computed by the inconsistency service from
   the appraisal's full-text index and handed to the check, which stays a pure function of its context.

6. **A passage and its id.** A passage is one sentence of a block's text, with its closing punctuation, or one sidebar
   field. Its id, `ps_` plus 16 hex digits, is a hash of the project, page, document, block, field and text. A passage
   whose text changes gets a new id. That gives three things:
   - a report on a changed passage is refused (`PASSAGE_NOT_FOUND`);
   - a subject's digest changes when a passage changes;
   - the Fix finds the passage again as it was read, or refuses.

7. **Sweeps.**
   - **The queue** lists the subjects: current Main CANON characters, and each declaration's subject that is no
     character. They are ordered by name, with a cursor, and each carries a **digest** (a hash of its passages' ids,
     in the default scope). A subject is due when it was never checked, or when its digest now differs from the one
     stored when it was marked checked. A page that changes without naming the subject leaves it checked.
   - **The context** gives everything about one subject:
     - its authority pages (its identity page, plus the pages its declarations name);
     - every passage of those pages, and every sentence elsewhere naming it;
     - what was left out, by reason;
     - its declarations, the owner's decisions and earlier reports.

     Pages that name it are found with the full-text index's phrase search.

   - **Marking checked** stores the digest the agent read, with the agent's principal and run. It is `read` scope, as
     the brief says: it changes no page and no report.
   - **"Or pages":** the queue has no pages mode. Subjects only, for now.

8. **Reports.**
   - **What a report must have:** the subject, the aspect, the conflict, the reasoning, the authority page, and two to
     twenty passages by id.
     - At least one passage is `authority`, and every authority passage stands on the authority page, which must be
       Authoritative.
     - At least one is `stale`, with a correction that differs from it.
   - **When a report is refused as a duplicate** (the key is the subject, the aspect folded, and the stale passages):
     - an open, intentional or dismissed report has the same subject and aspect and an overlapping stale passage;
     - the owner decided the retired-description finding on that passage;
     - an open retired-description finding already stands on that passage.
   - **The cap:** reports per run, `INCONSISTENCY_REPORTS_PER_RUN_MAX` (default 20, 1–1,000). A run is the agent's
     `run` label, or the principal and the UTC date.
   - **Scope:** `inconsistency_report` is the only `write` tool. No tool edits, decides or fixes, at any scope.
   - **Who reported:** the reporter is recorded from the connection.

   The tools are listed as arkona_consistency is: while the approved pack version has consistency rules.

9. **One list, one decision table.**
   - **Keys:** each item of the Inconsistencies page has a key by source:
     - `cf:<consistency id>`: an arkona_consistency finding;
     - `rd:<declaration>:<passage>:<term>`: a retired-description finding;
     - `ir:<report id>`: an agent's report.
   - **Decisions:** the owner's decisions live in one table, keyed by item: intentional (with a note), dismissed or
     fixed.
   - **Suppression:** an intentional or dismissed `rd:` item is skipped by the next scan, so it is never reported
     again. A rule's finding is also acknowledged in the audit store, so the Audits page hides it too. A decided item
     whose finding has since gone stays on the list from its decision, so it can be read and reopened.
   - **Audit log:** every decision is logged: `inconsistency.intentional`, `.dismiss`, `.reopen`, `.fix`.
   - **Agents:** agents read the decisions with `inconsistency_decisions`.

10. **Fix.**
    - The owner edits the stale passage. The suggested correction is pre-filled and can be changed.
    - **The plan:** after the owner confirms, the bridge reads the page live and finds the passage again in its block,
      or its sidebar field, exactly or with any run of white space. It then changes only the words that differ,
      widened to whole words, in one text run, through the chronology prose fix's own plan (`planProseFix`, now with
      a name and group of its own):
      - blocks are written one by one, the document compared inside the lock and If-Match chained;
      - a field is written through `set_facts`' plan at the sidebar's factsVersion;
      - everything is read back and journalled.
    - **The approval:** the owner's confirmation is the approval (ADR 0081). The edit runs at once as one job with
      origin `ownerConfirmed`, on the Review page with Revert.
    - **When it refuses:**
      - a passage that no longer reads as it did: `PASSAGE_CHANGED`;
      - a change across a mention, a link or formatting: `NOT_EDITABLE` or `NOT_PLANNED`.

      Nothing is written in either case.

    - **Consistency findings** keep their own "Pick the right value".

## Consequences

- **The live example:** a declaration for Mehrana I al-Khalid (terms "blonde" and "blue-violet"; authority her
  Reincarnational Continuity, Visual References and Personality pages; aliases "Mehrana" and "Mehrana al-Khalid")
  produces:
  - one warning on Nomad Frontier - Region ("White Mane and the Ulkun");
  - nothing on the three authority pages' retirement statements;
  - an info finding on "copper-auburn, not blonde" elsewhere.

  This is tested in `test/inconsistencies/mehrana.test.ts` on the mock stack.

- **Cost:** the nightly audit's retired-description scan costs no LegendKeeper request. Neither do the sweep tools.
- **Not yet built:**
  - the brief's "or pages" mode of the queue;
  - a way for the owner to adjust a decision's suppression to another passage once the page is rewritten.

  An intentional decision is kept by its passage. If the page changes, the passage's id changes and a new finding
  may appear.
