# ADR 0147 — W4h: what the third round of agents found (FB-058 to FB-071)

**Status** Proposed, 17 December 2026. Governed by [PLAN-v4](../PLAN-v4.md) (W4) and the design record
([W-wiki](../design/W-wiki.md), topics 1 and 3), with the rules the checks already follow: fewer, surer findings; free
text never compared mechanically; a later name may refer back; a misread fixed by reading the sentence correctly, never
by turning a check off ([ADR 0136](0136-w4g1-the-checker-and-the-defects.md)). Nothing here needs a re-import, and
`IMPORT_VERSION` is unchanged. This first part is W4h.1, the checks; W4h.2, the tools, amends it (Amendment 1).

## Context

The third round of enrichment and the nightly sweeps (16–17 December 2026) filed FB-058 to FB-071. Four are the
checker misreading prose or dates (FB-059, FB-061, FB-067, FB-071), each leaving the owner a finding about nothing.
The rest are tools that refuse, drop or misreport what an agent asked for (W4h.2).

## Decisions

### 1. “Born X” is judged at birth (FB-059)

“Soraya, born Takamori Ayame, is a nine-tailed Foxian Kitsune whom Kulu Menkhet rescued … when appointing her Flame
Prophet in 4A 47” raised `fi_x7n89wzbdaa299ry`: “called Takamori Ayame in 4A 47”. The sentence's one date stood in a
later clause, and a naming whose clause had no date borrowed it.

- **“Born X” says X was the name at birth**, so it is checked against the names held at birth and never against the
  sentence's other dates: the life's birth date when one is recorded; without one, a date in the naming's own clause
  (“born Maria in 4A 175”); without either, only the order of names, so that a name the order puts after another is
  raised and nothing else is. A name the order puts first is a birth name, whatever the dates say.
- **A subordinate clause keeps its date.** The sentence's one date is lent to a clause with none of its own (ADR 0136's
  rule) only when it does not stand in a clause opened by _when, whenever, while, whereas, although, though, because,
  unless, which, who, whom, whose, where_ or _if_: such a date dates that clause's own event (“when appointing her Flame
  Prophet in 4A 47” dates the appointment). A date in the naming's own clause still counts (“In 4A 10 she was called
  Soraya bint al-Noor” is raised for someone so called only from 4A 30).
- A revision that only links names still runs the prose check on its blocks (decided): linking tells the check who the
  sentence is about, so it is meant to look. The fix is the misread.

### 2. A participant is judged by its own dates (FB-061)

`fi_y051nkp3by4mreby` said Koenigreich Volkbirn took part in the Kurostahl unification conflicts (4A 23 – 4A 33)
possibly before its founding (Jehet 19th, 4A 30), though its participant fact starts on that very day. The lifespan
check now takes a participation's own start and end where the participant fact gives them (a known date, not an open
end), and the event's span for the rest (`participation`, `src/wiki/checks/live.ts`). The finding then quotes the
participation's own dates (“from Isar 40th, 4A 25”). Without its own dates, the event's span is used as before.

### 3. A word is compared with every field it names (FB-067)

“Hinano is her Therian daughter” raised `fi_6tcwgykzqry49w85` (“calls Hinano Therian, but her naming culture is
Fujimatsuan”): Therian is a culture's name somewhere in the wiki as well as Hinano's race, and each field was judged
alone. A vocabulary word is now compared with every identity field whose vocabulary holds it (a culture's or a
species' name or alias, entity or text), and raises only if it agrees with none of the subject's values for those
fields at that date. A word that matches the subject's own species is never a culture mismatch. A field the subject has
no value for cannot show the word wrong, so a word naming both a culture and a race, said of someone with only a
culture recorded, raises nothing (fewer, surer findings). A word agreeing with none (“Hinano is her Elven daughter”)
is still raised, once for each field it names.

### 4. The longest name written is the subject (FB-071)

“Salma al-Rimali is a Vitra” raised `fi_7hqqk1f0nwxcpg3z` against another Salma, a Sun Elf. A name in plain words had
to end on a capitalised word, so “Salma al-Rimali” was never tried and “Salma” was read alone.

- **The longest name written is read**: a run may hold lower-case particles (al, bint, ibn, von, de, …) and end on a word
  like “al-Rimali”; a shorter name inside a longer written one is never read alone, even when nothing is called the
  longer name (“Salma al-Qadir” is not Salma).
- **A mention gives its entity**, as before. **On an entity's own document a name it holds is that entity first**: its
  names, aliases, given names and surnames, and for a person the capitalised words of its name (“Salma” on Salma
  al-Rimali's page). Elsewhere a name means the one entity it names.
- **Never a guess**: words that still name several entities, with nothing to prefer one, are no subject and raise
  nothing. This is the one place the prose check chooses a subject by name; the lifespan check reads facts, which name
  their entities.

### 5. The recheck, once (`w4h-checks-recheck`, `src/wiki/upgrades.ts`)

A once-only pass at the first start re-examines every open prose and lifespan finding with `recheckFindings`. Those no
longer raised are **resolved**, never dismissed, with the reason “no longer found (W4h, ADR 0147): …”. It logs
`checked`, `resolved`, `prose`, `lifespan`, `stillOpen` and `ms`. The four filed findings go; the test builds their
sentences on a small world and stores each as the checks before W4h raised it.

## Tests

`test/wiki/w4h1-checks.test.ts`: each filed sentence (with and without a birth date; by mention and by plain name; on
the entity's own page and another), and beside each a real mismatch still found: a name not held at birth; a name
after the first in the order; a naming dated in its own clause; a participation starting, or wholly lying, before the
founding; the event's span without own dates; a race word agreeing with nothing; “Salma al-Rimali is a Sun Elf”;
“Salma” elsewhere. The recheck resolves the four, keeps a real one open, and does nothing the second time. The
start-up budget test (`test/wiki/perf/startup.perf.ts`) measures the new pass with the others.

## Consequences

- **Deploy:** no migration. At the first start the pass logs `wiki upgrade: open prose and lifespan findings checked
again under W4h …` with `{upgrade: "w4h-checks-recheck", checked, resolved, prose, lifespan, stillOpen, ms}`; the
  four filed findings are among those resolved. No new setting. **No re-import**.

## Not done

- A “when” clause that does date the main clause's event (“She was called X when she was crowned in 4A 10”) no longer
  lends its date: the naming is then undated and raises nothing. Fewer, surer findings.

## Amendment 1 (17 December 2026): W4h.2, the tools

The second part: names and linking (FB-058, FB-060, FB-064, FB-066, FB-070), the readers (FB-063, FB-065), facts and
their order (FB-068, FB-069) and questions (FB-062). Wiki migration 0029; two more once-only passes.

### 6. One fold for typographic variants (FB-058, `src/wiki/checks/names.ts`)

`foldTypography` makes ’ ‘ ʼ ′ ‛ an apostrophe, – — ‐ ‑ ‒ ― a hyphen and the fixed spaces a space. `normName` and
`bareName` start from it, and the service's own display-name compare uses it too: one fold, never a third. Every name
lookup goes through it: `wiki_entity`, `resolveMention`, `matches` (the full-text phrase is searched as written and
folded, since the index reads a modifier apostrophe as a letter), and the names check's dictionary. Linking in place
finds a name's words in a block's text with a pattern that takes any variant of each apostrophe and dash, and the
mention keeps the prose's own characters (“Ak’thar” stays curly when the entity is “Ak'thar”).

### 7. Names in one call link longest first (FB-060, `src/wiki/revisions.ts`)

`resolve_name` with blocks no longer links as each operation runs: the call's names are linked after its other
operations, longest first (stable). A shorter name inside a longer one then links only its other occurrences. One left
with none for that reason is reported (`taken`; `wiki_edit`'s `namesTaken`: “Rangawan Empire” in b_…: taken by
“restored Rangawan Empire” in the same call), never a refusal of the whole call. A refusal still says which earlier
operation of the call took the words when that is why.

### 8. Linking keeps the words' marks (FB-064)

A mention now carries the marks (bold, italic, underline, strike; never code, never a link) that every piece of text it
replaced had in common (`content.ts`, the editor's schema, the Markdown writer and reader, and the reader's HTML, where
the marks wrap the mention). A name at the start, middle or end of a bold run, or the whole run, stays bold; one across
a mark change keeps only what all its words had. Round trips through Markdown and the editor's form are tested,
including the property generator. The editor's own linking does the same (`ui/src/editor/behaviour.ts`): a name
linked from the suggestions keeps the marks of the words it replaces, and a mention typed with `@` or `[[` takes the
marks active at the trigger (stored marks, or those at the cursor), as does the space after it.

**The repair, once (`w4h-mention-marks-repaired`, `src/wiki/mention-marks.ts`).** For each applied names-with-blocks
revision not reverted, each block it linked in is replayed from that revision's own before and after: the names are
linked again over the before (or over an earlier revision's repaired state), and the result must equal the stored after
once mention marks are left out. Only then, and only when the block still reads as the last such revision left it, are
the marks put back: one housekeeping edit per wiki by `bridge (w4h-mention-marks-repaired)`, on Review and revertible.
A block changed since, or changed by the revision in more than its links, is listed in `notExact`, never touched. The
FB-064 blocks are the test cases. It logs `wikis`, `revisions`, `blocks`, `mentions`, `repairRevisions`, `notExact`
and `ms`.

### 9. `wiki_edit` with names only (FB-066)

`markdown` is optional when `names` is given: names alone are linked in place. Markdown that changes nothing no longer
drops the names (“the names were applied”). With neither, refused as before. Names are never dropped silently.

### 10. Every mention change in a block is listed (FB-070, `src/wiki/wording.ts`)

When a block's words are unchanged, the change list (apply, show and Review) pairs its mentions by their words and says
each kind: “links 1 name in “…” (b_…): “Sternberg””, “re-points 1 mention in “…” (b_…) to Shogunate of Kurogane”,
“unlinks 1 mention …”, joined in one line. Only marks changed is still “formatting of”.

### 11. An end “before X” on an existing fact (FB-068, `wiki_set_facts`)

Without a start in the call, the end is read against the start the fact holds (“between its start and X”). Refused only
when the fact has none, saying so.

### 12. `order_names` takes entity uids (FB-069, `src/wiki/name-order.ts`)

A field that holds entities takes its values by entity uid as well as by words or fact uid (a person's uid for a life
value too); a uid not among them is refused listing the values with their uids. The siblings were checked: `order_lives`
already takes uids, and `convert_field` maps text values, which have no uid.

### 13. A person whose lives have all ended (FB-063, `WikiService.pronounsAsOf`)

`pronouns` as of a date: those recorded then, as before. When none of a person's lives holds at the date and one has
ended before it, the pronouns of the last life to end, as they stood at its end, marked `pronounsFrom: "last life"`
(with `pronounsLife`). `null` stays “none recorded”. `wiki_entity` lists every fact of a life with its truth and reason
(an undated fact past its life now says why: “held until the death, before this date”). The reader's page header uses
the same rule.

### 14. Deleted and merged entities' facts are not live (FB-065)

`wiki_search` drops the facts of a deleted entity, merged ones included (a merge deletes and redirects). The other
readers that list facts by text or name were checked: the same-event check and the timeline's `all` lane already read
only live events, the reader's browse and the name lookups only live entities, and documents of a deleted entity cannot
exist. The prose check's vocabulary (identity values) now leaves out a deleted entity's facts too. A test each.

### 15. Withdrawing a question (FB-062, migration 0029)

Reverting the revision that asked a question (`wiki_ask`, kind `open`) withdraws it while it is open: a row in
`question_withdrawals` (question, revision, when), written as one of the revert's side effects, so reverting that revert
deletes it and the question is open again. An answered question is not withdrawn: the revert goes ahead and says the
owner has answered it and a new question can correct it. A side table rather than a rebuilt `questions`: its CHECK
allows only `open` and `answered`, and `answer_outcomes` refers to it. Withdrawn questions leave every open list
(`wiki_open_questions`, the Questions page, `wiki_entity`, the reader's tab, a chapter's Question Gate, a retired
document's report, the counts) and take no answer; they stay in history (`state: all`, with `withdrawn: {revision,
at}`). The revert's report says what was withdrawn (`questionsWithdrawn`, `questionsKept`, and in words).
`wiki_ask`'s result promises no more: “wiki_revert r_… withdraws the question while it is open; once the owner has
answered, a new question can correct it”. The guide's findings topic says how to withdraw one's own wrongly worded
question.

**The pass, once (`w4h-questions-withdrawn`).** An open question whose asking revision has a revert that still stands
(not itself reverted) is withdrawn by that revert, recorded as its side effect, as for a revert after W4h. It covers
q_v5309128tj7kczev, reverted by r_qt6gv4re1d675m41. It logs `checked`, `withdrawn`, `questions` and `ms`.

### Tests (W4h.2)

`test/wiki/w4h2-names.test.ts`: the fold; lookups curly and straight both ways (`resolveMention`, `matches`,
`wiki_entity`, the names check); linking both ways; longest first with the short name elsewhere still linked; the
`taken` report and a refusal naming the operation; marks at start, middle, end and the whole run; a name across marks;
Markdown, editor and HTML round trips; the repair pass restoring exactly what one revision dropped, listing a block
changed since, revertible, once only; `wiki_edit` with names only and with unchanged Markdown; the change list's links,
re-points and unlinks. `test/wiki/w4h2-tools.test.ts`: revert withdraws, re-revert reopens, answered kept, the
once-only pass (and a revert itself reverted), the open lists; pronouns from the last life in `wiki_entity` and the
reader; search without a merged or deleted event's facts; the vocabulary without a deleted entity's; an end “before X”
with the stored start, and refused with none; `order_names` by uid. `test/wiki/migration-0029.test.ts`: 0029 on the
frozen fixture world (W7a.1, [ADR 0145](0145-w7a-retiring-the-legendkeeper-era-code.md)), stored as deployed before
W4h, every row carried forward, then the pass. Tests that recorded the old behaviour were updated: a mention now keeps
its bold (`w5a-feedback36`), and a reverted asking revision withdraws its question (`migration-0017`). On the frozen
worlds, which predate 0029: `migration-0027` and `migration-0028` apply 0029 before running today's code,
`migration-0015` and `migration-0031` see it applied beside their own, and `frozen/worlds.test.ts` compares a world with
today's import over the tables the world has (a newer migration's table must be empty in the import). The start-up
budget test measures the two new passes with the others.

### Consequences (W4h.2)

- **Deploy:** wiki migration 0029 (`question_withdrawals`; a new table and index, nothing rebuilt). At the first start
  two passes run and log: `wiki upgrade: marks that names-with-blocks revisions took off linked words put back …` with
  `{upgrade: "w4h-mention-marks-repaired", wikis, revisions, blocks, mentions, repairRevisions, notExact, ms}` (the
  repair revision is on Review, by the bridge, revertible), and `wiki upgrade: open questions whose asking revision had
been reverted withdrawn by that revert` with `{upgrade: "w4h-questions-withdrawn", checked, withdrawn, questions,
ms}` (q_v5309128tj7kczev among them). No new setting. **No re-import**.

### Not done (W4h.2)

- The repair restores marks only where it can replay a revision exactly; the blocks it lists in `notExact` are left
  for an agent or the owner to bold again by hand.
- A false fact's reason is given for an undated fact past (or before) its life; a dated fact outside its dates shows
  its dates instead.
