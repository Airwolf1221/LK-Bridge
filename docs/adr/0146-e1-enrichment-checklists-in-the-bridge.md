# ADR 0146 — E1: enrichment checklists in the bridge

**Status** Proposed, 18 December 2026. The owner's brief for W7a and E1. Governed by [PLAN-v4](../PLAN-v4.md) (W4) and
the design record ([W-wiki](../design/W-wiki.md), its "Open" list, which agreed this for later; the owner wants it now).
It builds on the types as data of W4f ([ADR 0135](0135-w4f-the-dashboard-and-reader-tidied-for-primary.md)) and on
`wiki_guide` topic `types` (W4d.3, [ADR 0130](0130-w4d3-model-additions-and-schema-discovery.md)). It is independent of W7a
([ADR 0145](0145-w7a-retiring-the-legendkeeper-era-code.md)) and lands after it. Nothing here needs a migration or a
re-import, and `IMPORT_VERSION` is unchanged.

## Context

The owner's enrichment prompt, the standing instructions an agent enriching one subject works from, carries a checklist
per type, written by hand. The AI Toolbox holds a prompt to 10,000 characters, so the checklists cannot grow, and they
fall behind the schema: a field added on the Types page is in no checklist until the owner rewrites the prompt.

## Decisions

### 1. Each type carries the owner's checklist

A type's definition gains `checklist`: text of up to 1,200 characters (`CHECKLIST_MAX`), Markdown bullets welcome. It
is the owner's, changed as every type change is:

- on the Types page: “Write a checklist” or “Edit the checklist” under each type, a text box with a count of characters
  that stops at 1,200; or
- in a chat, `wiki_type` `change_type` with `checklist` (the whole text; empty takes it away) and `ownerWords`, the rule
  every `wiki_type` change already follows. Without the owner's words it is refused (`OWNER_WORDS_REQUIRED`) and nothing
  changes.

Each change is a revision (on Review, with Revert); `type_changes` keeps the whole definition before and after, so a
revert puts back exactly the checklist there was. A checklist uses no facts, so changing or reverting one is never
refused for what facts use. Line endings are kept as `\n` and the text is trimmed.

### 2. Topic `enrichment` with a type

`wiki_guide` topic `enrichment` with `type` (a type's key) gives, for that type:

1. the owner's checklist (or, for a type without one, that the fields are the list);
2. then, generated from the type's definition by `src/wiki/schema-guide.ts`, the describer that already builds topic
   `types` (`typesGuide`), so it can never fall behind the schema:
   - for a type with lives, a line on levels (a field of the person holds across every life; a field of one life is
     recorded on that life);
   - the lifecycle stages, each an event with the entity in that role;
   - each field, one line: its label and key, what it holds (an entity of the types named; a vocabulary with its
     values), one at a time or many, the person's or one life's, lifelong, and its `about` line.

A field added, changed or removed shows there at once, with no other change. Topic `types` gains `lifelong` on the
fields that have it (it lacked it); it does not carry the checklists, which would crowd the whole list.

**The limit.** Other topics keep under 1,600 characters. This page is exempt: it carries a checklist of up to 1,200
characters and every field of the type. A test caps it instead: no page over 4,000 characters
(`ENRICHMENT_PAGE_CHARS`). A type whose fields do not fit goes on over further pages (`page: 2`; the answer's `next`
says so); a field's line is never split. Every type of the fixture world, with the seeded checklists, fits one page; the
character page, the longest, is 3,242 characters. On the live wiki, where the owner has given more fields their
`about` lines, the character page may go on to a second.

**Without a type** the topic keeps its present text (the order of work), with one line added at its end: “For a
subject’s own checklist, call this topic with its type.” To keep it under 1,600 (with R2.2's descriptions first in the
order), three sentences are shortened without changing what they say: the order of two events' dates, the retiring of
an index, and “The whole wiki is enriched nightly by wiki_sweep (topic nightly).”

### 3. Seeded once from the owner's prompt

A once-only pass, `e1-checklists-seeded`, writes the checklists below (`src/wiki/checklists.ts`) into each type the wiki
has, in one revision per wiki attributed to the bridge (`bridge (e1-checklists-seeded)`, “Enrichment checklists seeded
from the owner’s enrichment prompt”), on Review and revertible as a whole. A type that already has a checklist keeps it;
a type the wiki lacks is skipped and listed. A type with no checklist shows its generated part alone.

The checklists are the owner's prompt's per-type sections, wording kept, brought up to date with the schema: character,
polity, place, institution, event, relationship, ceremony, artefact and vessel as written; culture, religion, magic and
species one each from the shared text (origin, as an event; the links the canon ties to it; who belongs to or practises
it, recorded on them: `culture`, `religion`, `practises`, `species`).

The revision is not flagged housekeeping: the store keeps that flag for prose-only changes (formatting, spelling, link
targets) and refuses it on a type change. It is the bridge's own revision, like the other once-only passes', and the
owner reverts it on Review like any other.

The pass logs `{wikis, seeded, kept, absent, revisions, ms}`. On the live wiki it should seed thirteen types, keep none,
and list none absent.

### 4. The prompt shrinks

The owner's prompt will then say: “call `wiki_guide` topic `enrichment` with the subject's type, and follow its
checklist and every field it lists”. Its per-type sections go, and it falls well under its limit. The owner updates the
prompt after this deploys.

## Consequences

- The checklists live with the types they describe, and the fields they cannot name are listed beside them from the
  schema itself.
- `wiki_type`'s description names `checklist` under `change_type` (894 characters, under 900, with R1.2's categories); `wiki_guide`'s says the
  topic takes a type.
- Tests (`test/wiki/e1-checklists.test.ts`, with cases in `test/admin/w4f-types.test.ts` and
  `test/ui/w4f-types-ui.test.tsx`): a checklist set and changed with `ownerWords`, refused without, at most 1,200
  characters, reverted exactly; the per-type page holding the checklist and the generated fields, levels and stages; a
  new field appearing with no other change; every page within its cap, a long type over several pages; the seed pass
  writing each checklist once, keeping the owner's, reverting as a whole, and doing nothing run twice. The start-up
  passes' budget (`test/wiki/perf/startup.perf.ts`) measures the new pass with the rest.
- **Deploy:** nothing to do. No migration and no re-import; the pass runs once at the first start and logs what it
  seeded.

## Amendment of 20 December 2026 — Enrichment searches (E-03, P-04, P-05 and E-15)

Owner approval, 20 December 2026

> Where a finding proposes changing an ADR, the owner has approved it (20 December 2026)

A type list seeks beyond the last name (SQLite NOCASE) and uid. Give `continuation` with the same
wiki and filters, or keep using `after` with the last uid. A completed record can leave the missing
set without restarting the search. A missing anchor requires an explicit restart. Renames may move
a record across the boundary. A later pass picks up earlier additions. Count the whole filtered set
and fetch stub details and descriptions for the page alone.

With `missing`, opt into `showGaps` for the subject ids and names, including life numbers where
applicable. The test is “no unretracted entry without an end date”. Investigate the history with
`wiki_as_of` before writing. A former residence can be recorded and the gap can be deliberate.
