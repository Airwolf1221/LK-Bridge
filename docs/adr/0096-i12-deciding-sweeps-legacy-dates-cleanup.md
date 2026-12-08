# ADR 0096 — I1.2: inconsistency sweeps that decide for themselves; legacy era dates; current-canon clean-up

**Status** Proposed, 8 December 2026. Builds on [ADR 0094](0094-i1-inconsistencies.md) (I1).

## Context

I1 gave agents a queue of subjects, each subject's evidence and a way to report one inconsistency. In use, four things
were missing:

- **Agents could not decide.** A report had one shape (an authority passage and a stale one). When the authority page
  was itself behind, or the subject had no identity page, or the evidence did not settle it, an agent had nowhere to
  put the decision, and the owner had to work out which side was right from scratch.
- **The evidence was thin.** The context gave no dates for the passages (so "newer" was a guess), no reading of the dates
  in them, and no list of the names the subject goes by (so a birth name or a later name looked like a second person).
- **Placeholders were names.** "Soraya Unestablished" was a key, so "Unestablished" matched other pages.
- **The Fix said "fixed" before its job ran**, and a job that then failed left the item marked fixed.

Two more needs came with the owner's rewrite of the archive into current canon:

- **Legacy era dates.** Current canon still holds dates in the archive's eras (1E to 4E), some converted wrongly by hand.
- **Design history in current canon.** Pages carry "Provenance" and "Design history" sections, "the former 3E 588 date
  was not adopted", "earlier designs". Current canon should state the setting as it stands.

## Decisions

### Part 0: the Fix settles from its job; decisions keyed by text

1. Fix records `fixing` (with the job or proposal) and the pane shows it so. A timer (15 s) and every read settle it from
   the job: `fixed` once the job succeeded (verified), or open again with the job's error (`fix_failed`, shown as open
   with the error) when it failed or was cancelled, or its proposal was rejected, expired or conflicted. Audited
   `inconsistency.fixed` and `inconsistency.fix_failed`. A decision cannot be made while its Fix runs (`FIX_RUNNING`).
2. A decision is remembered by the passage id and by the passage's **normalised text hash** (`normHash`: case, white space
   and punctuation folded), so it survives a block re-id or the same words moving to another block.

### Part 1: never-values are no names

3. A value that is a never-value (the pack's `unestablished` words: Unknown, Unestablished, None and so on) or holds no
   letter or digit is no subject name or key: in the queue, the context, the retired-description attribution and
   arkona_consistency's extraction. A given name and surname make a key only when both are real names. Subjects that had
   such a name get a new digest once (they come due once); every other subject keeps its digest (tested).

### Part 2: the context's evidence

4. **changedAt.** Each passage's words are looked for in its piece's snapshot history (the document, or the sidebar for a
   field), newest first, at most 60 states. `changedAt` is the oldest state of the newest unbroken run holding them; when
   every state holds them it is `null` with `earliestSnapshot` (the snapshots do not reach back); when none does,
   `afterSnapshots`. Free: the snapshot store, never LegendKeeper.
5. **Dates.** Each date in a passage is marked `valid` (the calendar reads it), `invalid` (the calendar refuses it: Camue
   has no 51st) or `legacy` (an archive era, with its conversion, below).
6. **Identity.** An index of every name a subject goes by: names, aliases, the canonical display name, aliases with their
   titles stripped (a "Caliph Harun" is Harun), and recorded renames (Purandukht Khshathra, now Purandukht Mithra;
   Anisa al-Awal, later Wen Xiuya; Shahrazad, also Reuna al-Nakri). `people` lists the names in each passage and whom they
   resolve to; `shared` marks a name another subject also bears.

### Part 3: report kinds and bases

7. **Kinds**: `stale` (behind the subject's authority page), `authority_outdated` (the authority page is behind: the losing
   passage is on it), `internal` (one page contradicts itself), `unowned` (no identity page), `question` (the agent
   cannot decide: the sides and the question, for the owner). Roles: `decided` and `losing` (I1's `authority` and
   `stale` still accepted), or `side`.
8. **Bases**, each checked by the bridge against the evidence, refused when it does not hold:
   - `newer`: every decided passage's changedAt is later than every losing one's (`NEWER_UNPROVEN`);
   - `valid`: every decided date is valid and the losing side holds an invalid or legacy one (`VALID_UNPROVEN`);
   - `canon_date`: the decided side states a date the calendar reads and the losing side a different one;
   - `consensus`: the decided side on two or more Authoritative pages, more than the losing side;
   - `owner`: the decided side is on the subject's authority pages, or the owner answered it before.
9. **The deciding order** (the guide's rules and the context's `rules`): identity → valid dates → established over
   legacy → newer → consensus → question.
10. **Two names of one person** are refused (`SAME_PERSON`) when the report names them (`names`) and both resolve to the
    same subject and nothing else.
11. **The sums warning.** A figure on one side that is 2–10 times one on the other, or the sum of two (Aurelia's 48,000 =
    2 × 24,000), is refused (`POSSIBLE_TOTAL`) until the agent says it checked (`notATotal`); the pane shows it whatever.
12. **Questions** are capped per run (`INCONSISTENCY_QUESTIONS_PER_RUN_MAX`, 10), apart from reports. The owner answers in
    the pane (the passages that are right become the decided side, basis `owner`); agents read the answer.
13. **The pane** shows the decided side first, the kind and basis; Fix edits the losing passage; **Flip** makes the other
    side the decided one (basis `owner`, `flipped`); a question has no Fix until answered.

### Part 4: agents declare what they retired

14. `inconsistency_declare_retired` (write) records a declaration with the agent (`origin: agent`, its principal) and its
    basis (the Authoritative pages rewritten and what changed). Terms on `RETIRED_TERM_STOPLIST` or shorter than
    `RETIRED_TERM_MIN_LENGTH` (4) are refused. The owner lists, edits, disables and removes them on the pane, audited.
15. `inconsistency_retired_candidates` (read) diffs an earlier snapshot of the subject's authority pages against now: the
    sentences gone whose words are nowhere on the pages now, past the stoplist.
16. The guide's rule: whenever you rewrite, declare what you retired.

### Part 5: the queue's order

17. Put at the front (the owner's **Sweep first**, or `inconsistency_prioritise`, until next marked checked), then
    authority pages changed since checked (an authority digest kept at each check), then never checked, then changed
    elsewhere. The cursor holds the bucket.

### Part 6: legacy era dates

18. `LEGACY_ERA_MAP` (default `1E=<3A; 2E=3A; 3E=4A; 4E=5A`). `<` counts back: 1E N is the year N before 3A 1, labelled in
    the age before it through the calendar engine (with 3A 1 at KCY 124,999, 1E 300 is 2A 74,700 and 1E 160 is 2A 74,840).
    The others relabel (3E 588 is 4A 588). A year beyond its age's length is ambiguous: both the relabelled year and the
    overflow into the next age are given, never a guess.
19. The scan reads **Authoritative current-canon pages only** (never the Legacy Canon Archive, the Design References or
    the governance pages), sliced (`Slicer`). Each date is classified: a **claim** (the setting stated in an old era: a
    suggestion, converted, checked against the nearest canon date in the sentence, then the section, then the sidebar)
    or **provenance** (a source's own dating: "the old chronology dated…", a bracketed era after a current date: the
    clean-up's). Agents set the kind with a reason (`legacy_date_set_kind`), kept across scans.
20. The pane's **Legacy dates** view: accept (one job through the Fix's path, If-Match, with Revert), bulk accept (≤ 50),
    reject (remembered), reopen. The owner's fixtures all hold (tests, on a calendar scaled so the brief's figures are
    exact): Shuelat's 1E 13,519 → 2A 61,481 against 2A 68,111; 3E 588 against 4A 424; 3E 48–49 against 4A 94–98; 4E
    231–252 against 4A 90 (mismatches); 1E 160 → 2A 74,840 matching "Highsun 3rd, 2A 74,840".

### Part 8: the current-canon clean-up

21. **Detection** (nightly, with the audit, and on demand) over Authoritative current-canon pages: sections by heading
    pattern (`CLEANUP_HEADING_PATTERNS`, nested sections with them), sentences and clauses (a bracket, or a part between
    semicolons) by phrase pattern (`CLEANUP_PHRASE_PATTERNS`: phrases, never a lone word, so "the former Caliph" is not
    flagged), legacy-date provenance. Each page is scored by the words found.
22. **Every unique item accounted for.** The names, dates, figures and quoted terms the removed text holds must each be
    `superseded` (with what supersedes it), `present` (verified: on the page once the text is gone, or on the
    current-canon page named) or `moved` (to the page named; proposals only). Unaccounted removals are refused.
23. **Small edits are direct** (`cleanup_apply`): sentences or clauses only, no heading, at most
    `CLEANUP_SMALL_EDIT_MAX_WORDS` (60) words, nothing moved; one job (the document read live, If-Match per block,
    read back), journalled under the workstream "Current-canon clean-up", revertable on the Review page. A last clause
    takes its semicolon ("A; B." without B reads "A."). An `unsupported` block is never dropped.
24. **Anything larger is a proposal** (`cleanup_propose`), flagged where the Legacy Canon Archive holds no copy (a
    distinctive run of its words, through the full-text index), where it removes a section, moves an item or is over the
    limit. The owner accepts, edits and accepts (keeping some cuts), rejects (remembered by the text's hash, never
    proposed again) or bulk-accepts by heading pattern, on the **Clean-up** page (Quality).
25. **Caps per run**: `CLEANUP_EDITS_PER_RUN_MAX` (30), `CLEANUP_PROPOSALS_PER_RUN_MAX` (15).
26. **CANON_ONLY_LINT** (`off`, `warn` default, `refuse`): every write tool's new text for current canon (the Markdown it
    writes, text changes' added words), less what the page already held, is checked for the headings, the phrases and
    legacy dates. `warn` adds `canonOnly` to the result; `refuse` returns `CANON_ONLY` and writes or proposes nothing.
    The clean-up's own writes and the owner's Fix are exempt. It runs in `runWriteJob` and on `write_page`'s direct path.

### Settings and storage

27. New settings (all in the registry, none secret): `INCONSISTENCY_QUESTIONS_PER_RUN_MAX` (10),
    `RETIRED_TERM_STOPLIST`, `RETIRED_TERM_MIN_LENGTH` (4), `LEGACY_ERA_MAP`, `CLEANUP_HEADING_PATTERNS`,
    `CLEANUP_PHRASE_PATTERNS`, `CLEANUP_SMALL_EDIT_MAX_WORDS` (60), `CANON_ONLY_LINT` (`warn`),
    `CLEANUP_EDITS_PER_RUN_MAX` (30), `CLEANUP_PROPOSALS_PER_RUN_MAX` (15).
28. Migration `5720`: decisions with their match keys and fix state, priorities, report kinds and bases, agents'
    declarations, `legacy_dates`, `cleanup_findings`, `cleanup_pages`, `cleanup_proposals`, `cleanup_rejections`,
    `cleanup_edits` and `inconsistency_meta`.

## Consequences

- Digests change once for subjects that had a placeholder name; they come due once in the queue.
- Agents can settle most conflicts themselves, and the bridge checks every basis it is given; the owner confirms with one
  click, flips the few it got wrong, and answers only real questions.
- The scans are free (the index, the calendar, the snapshots); only Fix, accepts and small edits write, each one job
  with If-Match and Revert.
- Detection is pattern-based: it will miss design history phrased in ways the patterns do not know. The owner extends
  the patterns in Settings; the lint and the nightly scan follow at once.
