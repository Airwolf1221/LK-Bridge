# ADR 0103 — I1.4: lessons of the first full sweep and clean-up runs

**Status** Proposed, 12 December 2026. Builds on [ADR 0094](0094-i1-inconsistencies.md) (retired descriptions),
[ADR 0097](0097-i12-deciding-sweeps-legacy-dates-cleanup.md) (deciding sweeps, the clean-up),
[ADR 0099](0099-c1-1-edits-on-formatted-text.md) (the span editor, the Bailu rule) and
[ADR 0102](0102-i13-answers-corrections-refused-writes.md) (answers, correction rows), which it reconciles with (part
12).

## Context

The owner's review on 11 December of the first full sweep and clean-up runs over the whole repository:

- **Fix pasted explanations.** A retired description's `replacement` held whatever the agent wrote ("She is Leyla's
  sister, not her daughter"), and Fix substituted it word for word into the page. One declaration retired "Velara",
  the name of a current polity page, so every mention of the polity became a finding.
- **A report read "fixed" after one of five losing passages was corrected.**
- **Identity:** "Not applicable – Kulu Menkhet is an indivisible sacred divine name" was read as a name, and "Velara"
  matched inside "Velara-born" and "Velara Annals".
- **Dates:** "Azaakh 22nd" with no year was "invalid"; "Jehet 11th–18th, 4A 424" and "Azah 19th 4A 51" (no comma) were
  refused.
- **Owner pages could not be subjects:** prioritising Velara gave `SUBJECT_NOT_FOUND`.
- **Stale page titles:** Dar al-Khuld still cited "Azar-Shahr - Founding Polity & Succession Reform", a title its page
  no longer had, and nothing reported it.
- **The clean-up's retained account ran on** past "Late Second-Age State" into "Offices and Ranks" (the Saray Oratrice,
  the Salahad Authority).
- **`read_document`** had no way to give one section's raw blocks, which block-by-block tools need.
- **Declaration limits** differed between the tool and the dashboard, and a record over the new limits could not be
  disabled or removed.
- **The Bailu rule** looked only at the passage, so a page of Yue Bailu's set whose sentence said "before the rewrite"
  without naming her was flagged; and "Bailu" alone did not count.
- **Proposals and questions were unreadable:** a clean-up reason of 1,400 characters quoting everything it removed, and
  questions of a paragraph that listed both sides.

## Decisions

1. **A drop-in, or nothing.** A declaration has `replacementTerm` (optional: at most four words and 80 characters, no
   sentence punctuation, `NOT_A_DROP_IN` otherwise) and `explanation` (optional, at most 1,000 characters, for reading
   only). Fix substitutes only the replacement term. With none, the item offers no Fix and no correction: it waits for
   a sweep's correction or the owner's Edit and apply. Migration 5770 copies every stored replacement into the
   explanation and keeps it as the term only where it is a drop-in. A declared term that is the name of a current page is refused
   (`TERM_IS_A_NAME`); only the owner may keep one (`allowNameTerms`, a confirmation on the dashboard).
2. **Fixed when every losing passage is.** A report with several losing passages stays open, with
   `progress: { done, total }` ("2 of 5 corrected"), until each is corrected or changed; migration 5770 reopens
   multi-passage reports marked fixed with no correction rows.
3. **Never-values and whole names.** An identity value matching "Not applicable…" or reading as a sentence (more than
   six words, `; : ! ?`, a spaced dash between clauses, a full stop after a word of four letters or more) is no name. A
   name never matches inside a hyphenated compound ("Velara-born") or a longer proper name ("Velara Annals").
4. **Dates as written.** A day and month without a year take the year of the nearest earlier date in the passage
   (`yearFrom: "inferred"`), else they are `partial`, never `invalid`. A day range ("Jehet 11th–18th, 4A 424") and a
   range to another date are read whole (`yearFrom: "range"`, `read`). A missing comma before the year is a `style`
   note. The valid-dates basis refuses only invalid or legacy dates on the decided side.
5. **Owner pages are subjects** (`owner:<page id>`): a current-canon polity, place, institution, event or conflict page
   not in a character's set, named by its Subject (or title), with the page as its authority. One joins the subjects
   once prioritised or reported (open or not now); the generation's key includes the owner pages, and the cached world
   is reused when only they change. A name, page id or `owner:` key resolves to it; a page in a character's set
   resolves to the character; several matches are `SUBJECT_AMBIGUOUS`.
6. **Stale page-title citations** are a new audit check (`stale_page_name`, category references, warning, fix kind
   `page_name`, check `stale-page-names`): former titles from the tree log, lifecycle renames and pack renames, less any
   title a page has now and one-word titles; matches in current canon only, skipping the page's own title and "formerly
   / previously / renamed from" mentions. Apply fix replaces the occurrence with the current title through the prose-fix
   job (live read, If-Match, read-back), journalled as "Page names".
7. **A retained account runs on only through retained headings or the "Late … State" form**
   (`CLEANUP_RETAINED_RUN_ON`, `^late … state`); the first other same-level heading ends it.
8. **`read_document` with `section` and `format: "json"`** returns that section's raw blocks (unsupported blocks kept);
   with `outline` json is still refused.
9. **One set of limits** (`src/inconsistencies/limits.ts`) for the tool, the owner's route and the dashboard; **Disable**
   (`POST /inconsistencies/declarations/:id/active`) and **Remove** act on the record whatever it holds.
10. **The Bailu rule counts the page.** `CLEANUP_IN_WORLD_CONTEXT` is `\b(?:Yue\s+)?Bailu\b`; a page is in-world when its
    name or path names her, it is one of her own pages, or it is a relationship page whose text names her
    (`pageInWorldContext`). On such a page every finding is in-world, and `cleanup_propose` refuses a removal whose only
    sign of design history is an ambiguous pattern ("rewrite", "pre-rewrite") with `IN_WORLD_CONTEXT`.
11. **Readable proposals.** `cleanup_propose` takes `summary` (one sentence, at most 200 characters), `question` (one
    sentence, at most 200) and `context` (at most 300); a legacy `reason` of at most 300 characters is kept as the
    context, a longer one refused (`REASON_TOO_LONG`). Every refusal says how to shorten the text and records nothing.
    The proposal stores what it removes as blocks (`removed_blocks`): each removed block whole (a list whose items all
    go is one list; a list some of whose items go lists only those), each cut as its block before and after, and a
    block Markdown cannot show by its kind (never dropped). Proposals made before fall back to their headings and text,
    paragraph by paragraph. The dashboard renders them (`ReadableBlocks`).
12. **Questions reconciled with I1.3.** The sides are the options (each passage's `side` label, at most 80 characters);
    the question is one sentence of at most 200 characters naming what the owner chooses between and never listing the
    sides (`QUESTION_TOO_LONG`); `context` at most 300 (`CONTEXT_TOO_LONG`). Each side's passage is stored with its
    block and shown as it reads on the page, under its label.

## Consequences

- Fix can no longer write an explanation into a page; declarations without a drop-in rely on the sweep's corrections.
- Agents write shorter, structured proposals and questions; the refusals teach the limits.
- The inconsistency digest scheme moves to 3 and the passages version to 2, so every subject is due once.
- No LegendKeeper request is added: the new check and the owner subjects read the snapshots and the full-text index; the
  page-name fix is the existing prose-fix job.
- Tests use the review's live cases as fixtures (`test/inconsistencies/i14-*.test.ts`, `test/c11/i14-cleanup.test.ts`,
  `test/ui/i14-readable.test.tsx`), on the mock LegendKeeper only.
