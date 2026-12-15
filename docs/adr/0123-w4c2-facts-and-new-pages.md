# ADR 0123 — W4c.2: facts in place, and new pages

**Status** Proposed, 15 December 2026. The second of W4c's three PRs, after
[ADR 0122](0122-w4c1-the-prose-editor.md) (the prose editor); collections are W4c.3 (ADR 0124).

## Context

The owner decided on 14 December that the owner edits **prose, facts and new pages directly in the reader**, while
regrouping (rehome, merge, fold-in, delete) stays with chats. W4c.1 gave the owner the prose. This gives the facts and
the pages: every fact the reader shows can be edited, added or retracted where it is shown, and an entity or a
document can be made from the reader.

The design record (docs/design/W-wiki.md) settles the model: topic 1 (facts with periods, canon statuses and lives),
topic 2 (dates with their precision in the world's calendar), topic 3 (revisions, bases and revert) and topic 8 (names:
a rename is an edit of the names, so earlier wording is never rewritten). As in W4c.1, a save is a revision attributed
to the owner, made straight away, on Wiki review with Revert, and the live checks run on it as on an agent's.

## Decisions

### 1. Which facts, and where

Every fact the reader shows opens its form where it is shown (click it, or its **Edit** button; a link inside it is
still a link):

- the header: identity facts, and each life's in the Lives section; **Its names** lists every name with its dates, each
  editable, and **A new name from a date** (a rename);
- the sidebar: memberships and offices, the first step of **Within** (the entity's own containment fact), the other
  facts; dependencies and related sources (**Remove** on an outgoing link; **Add a link**); **Add** a fact of any field;
- the Relationships tab: each participant and each phase, and **Add a phase**;
- the Lived timeline: an event's date, or **Add its date** when it has none.

Each list offers **Add a fact** where the owner is. To carry the facts' uids, the reader's entity page gains `fact` on
each name, on the first containment step and `link` on each outgoing link; the Relationships tab gains `fact` on
participants and phases, and the timeline `dateFact` on events. Nothing else in those payloads changes.

### 2. The form follows the field

`src/wiki/owner-facts.ts` builds a fact's form (`factForm`) from the type's own field definitions:

| Field                         | The form                                                                                                                                                       |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| text                          | a text box                                                                                                                                                     |
| a name                        | a text box (a new name from a date has its own form, below)                                                                                                    |
| a vocabulary value            | race, naming culture, life state: the values in use suggested as the owner types (most used first); a new value is said ("new to the wiki") and saved as typed |
| one of a list                 | a select                                                                                                                                                       |
| an entity                     | searched by any name it has had (an earlier one said "formerly"), restricted to the field's types                                                              |
| a date (and every period end) | a precision and its input, said back in words as it is typed, refused in words when it can't be read                                                           |

**Dates.** The precisions are a day, a month, a year, about (give or take, in years or days), between two dates, at an
event, before or after events, and unknown (optionally no later than a date). Points are typed in the world's calendar
("Isar 3rd, 5A 910", "Isar 5A 910", "5A 910") and read by the calendar's own parser; the form asks the server
(`POST edit/date`) and shows "Reads as c. 5A 910 (± 2 years)" or the refusal ("I can’t read “the long ago” as a date.
Try a year such as “5A 910”, …"); a point typed as a month while "A year" was chosen follows what was read. Events are
chosen from event entities only ("Ashar City is a place, not an event: a date can be tied only to an event"). Nothing is
asked of a date not yet typed.

**The rest.** The period (from and until, each any of the above or none); the canon status: **Established** (the
default), **Necessary deduction** (must cite at least one fact, chosen from the entity's or any other's: refused in words
otherwise) or **Explicitly unresolved** (opens a question with the owner's words, attached to the fact; an existing
question is shown); a note; a role where the field has them; and **It holds for**: for a type with lives, the person
(every life) or one life, the field's level respected (a person-level field is not offered on a life). Changing the
level moves the fact: retracted where it was and made where it now belongs, in the same revision.

**As of.** With the reader set to a past date, editing a fact edits the record shown (its own period, said so on the
form), and a new fact asks for its own period: the reader's date never becomes a fact's start.

### 3. Saving: one owner revision, the live checks, concurrent edits

`POST edit/facts` takes one or more changes, each only what the owner changed, and the version the form opened. It is
planned into operations (`set_fact`, `retract_fact`, `open_question`) applied as **one revision by `owner`**, the form's
versions recorded as the revision's bases. The live checks run as for an agent's revision, and what they find is said
under the page's header with the revision ("Saved as r_…; the checks found 1 thing to look at. It is on Wiki review,
where you can revert it.").

**Prose that now disagrees is flagged.** Until now, changing an identity value re-read only passages that already had a
prose finding (so they could resolve). Now a change of race, naming culture or life state also sends the passages that
mention the entity (its person and every life) back to the prose check, newest first, at most
`PROSE_RECHECK_MENTIONS` (1,000); older ones are checked when next edited. This holds for agents' revisions too.
300 passages re-read and flagged took about 20 ms on the fixture world; changing the value back resolves them. Names are
not re-read: a rename never makes words written before it wrong.

**Someone else's change meanwhile.** A fact changed (or retracted) since the form opened fails the revision's base, and
nothing is saved: the form shows theirs beside the owner's ("Theirs, by an agent (chat/writer): …"), with **Save mine
anyway** (the same change without the base) or **Take theirs** (the form reloads). Neither is overwritten silently.

**Retract** asks once, then retracts the fact as a revision; Revert brings it back.

### 4. Names, and links

**A new name from a date** (`POST edit/rename`): the name in use ends at that date and the new one starts there
(`rename_entity`); nothing earlier is rewritten, and a reader at an earlier date sees the earlier name. Editing a
name's own fact (its dates, its truth) is an ordinary fact edit.

**Dependencies and related sources** are links (the `links` table), recorded with no history of their own. A new
revision operation, `set_link` `{from, rel: depends_on | related, to | document, remove?}`, adds or removes one as a side
effect of the revision, so Revert undoes it like any other (`side_effects`, as for tags). Both the change and its undo
are recorded by the link's natural key (wiki, from, rel, to entity, to document, no view: the table's unique index),
never by its id: a removal deletes by that key, an addition inserts only when no such link exists, and SQLite chooses
the id. A recorded id could be freed by a removal and taken by the next link added, and a revert replaying statements
by id would then delete that other link or collide with it. A test adds A, removes A, adds B (which takes A's freed id),
then reverts the add of A and the removal of A in turn: B survives and A comes back exactly once. It is the reader's operation;
the agents' tool descriptions are unchanged (their listing of operations was already a selection).

The same holds now for a merge's links (W3a, ADR 0113), which recorded theirs by id in the same way: a link a merge
dropped (the survivor already had it) was put back by `INSERT OR IGNORE` with its old id, which a later link could have
taken, so the revert silently lost it; a re-pointed link was updated by id in both directions, so a revert could turn a
later link that took the id into the old one. `repointLinks` records by the natural key too: a re-pointed link is added
under its new key and removed under its old one (the revert, replayed last-first, puts the old key back before taking
the new one away), and a dropped one is put back by its key. Two tests (test/wiki/merge-entities.test.ts) take the freed
ids with later links before reverting the merge; both failed on the old statements. No table refers to a link's id, so
a link's id changing in a merge is not seen anywhere.

### Also in this PR: empty passages through the editor's copy and paste

W4c.1's property test of the editor's copy and paste found (on CI, seed -1020078756) that a document holding only an
empty paragraph pasted as nothing; so did any empty paragraph at the end of a copy. The paste cleaner removes paragraphs
of nothing but spaces (Word's and web pages' spacing), and it removed the editor's own empty paragraphs with them. It
now keeps a paragraph carrying the editor's marker (`data-wiki-node`): it is a passage with its uid. A fixed test (alone,
among others, last) stands beside the property test.

### 5. New entities

**New** in the reader's navigation (`/w/new`), a search that found no name ("Make “…” a new entity"), and **More…**
beside "Make a stub" in the editor's names panel all open one form: the type, the name, and the identity facts the type
asks for (all optional; facts that belong to one life go to the first life). As the name is typed, close names are
offered first: "Close to a name already in the wiki. Is this the same as one of these?", each a link to open instead.
The owner is warned, never blocked: **It’s a different one: make it** makes it (`create_entity` with `distinct`). The
new entity is a **stub**: an entity with no documents. From the editor, the name is then linked to it.

### 6. New documents

**+ New document** in an entity's tab row: a title and an optional scope. It makes the document with one empty passage
(`create_document`, `insert_block`) as one revision, and opens it straight in the editor (`edit=<its uid>` in the
address, dropped when the editor closes). A second document of the same title on the entity is refused in words.

### 7. The endpoints

All under `/api/admin/wiki/edit/`, owner session only, `?wiki=trial` for the trial; every write refused with
`WIKI_SHADOW` while the live wiki is a shadow, and classified in the admin route inventory (ADR 0081) as `kind: 'no'`:

| Route                         | What                                                     |
| ----------------------------- | -------------------------------------------------------- |
| `GET fact?uid=`               | a fact's form                                            |
| `GET fields?entity=`          | an entity's fields and levels ("Add a fact")             |
| `GET type-fields?type=`       | a type's fields, the identity facts first (a new entity) |
| `GET vocabulary?property=&q=` | a vocabulary's values in use                             |
| `GET close-names?name=&type=` | the entities a new name is close to                      |
| `POST date`                   | a date input read: its words, or the refusal             |
| `POST facts`                  | fact changes, one revision (409 `FACT_CONFLICT`)         |
| `POST rename`                 | a new name from a date                                   |
| `POST link`                   | add or remove a dependency or related link               |
| `POST entity`                 | a new entity (or the close names to ask about)           |
| `POST document`               | a new document                                           |

### 8. The reader stays light

The forms are their own chunk (`ui/src/reader/facts.tsx`), loaded on the first edit; reading loads none of it. On a
phone every control keeps within the form (the browser test checks nothing spills sideways).

## Out of scope

Recording rulings and answering questions (an unresolved fact opens its question; answering it stays where it is);
regrouping (rehome, merge, fold-in, delete), with chats; the Wiki questions and Wiki review pages, unchanged.

## Deployment

- **One migration, indexes only** (amendment 1): `0014_ops_sweep_indexes.sql`. Otherwise nothing stored changes shape:
  `set_link` writes the existing `links` table through the existing `side_effects`. **No re-import** (`IMPORT_VERSION`
  unchanged).
- **No new settings.**
- The live wiki takes the owner's edits in primary; the trial always.

## Consequences

- The owner can correct any fact the reader shows without a chat, and every correction is a revision that can be
  reverted.
- Changing an identity value can raise many prose findings at once (one per disagreeing passage). That is the point: the
  owner sees what now reads wrong.
- `set_link` is a new revision operation; an agent sending it in `wiki_revision` would be accepted, as with any other.

## Tests

- `test/wiki/w4c2-owner-facts.test.ts`: dates in every precision and refused in words; the form; vocabularies; a save as
  one owner revision, reverted; a new value; deduction and unresolved; a level move; retraction; a conflict with an
  agent's edit; prose flagged after a race change; a rename keeping earlier names; links added, reverted, removed; new
  entities (close names asked) and documents.
- `test/admin/w4c2-wiki-facts.test.ts`: the endpoints through the admin stack (owner only, refused while a shadow, the
  409 conflict and "save mine anyway", new entity, document, rename and link). No LegendKeeper request.
- `test/ui/w4c2-facts-ui.test.tsx`: in the browser's place, a fact edited in place, a date said back and refused, a
  conflict, "New" with close names, a new document opening in the editor.
- `test/e2e/reader.spec.ts`: the same in a real browser on the trial, at desktop and phone width.

## Amendment 1 (15 December): the sweep, the open findings and the event stream

Three operational faults on the live wiki, fixed in this PR because it deploys first.

**`wiki_sweep next` blocked the event loop for about 45 s a call.** Choosing the night's entities ranks every entity by
"the latest revision that changed it" (`LAST_REV` in `src/wiki/sweep.ts`): itself, its lives, their facts, documents and
blocks. Deleted rows count (a retraction or a deleted passage is a change), so the partial indexes (`WHERE deleted = 0`)
could not serve it, and the facts part, `subject_id = e.id OR subject_id IN (its lives)`, scanned the whole facts table
for every entity. Now:

- migration 0014 adds whole-table indexes ending in the revision: `facts (subject_id, updated_rev)`,
  `documents (entity_id, updated_rev)` and `blocks (document_id, updated_rev)`;
- the facts part is two subqueries, the entity's own facts and its lives' facts, each a seek on its index (the query
  plan has no scan); the answer is the same for every entity, tested against the old query on the imported fixture
  world.

Measured on the fixture world at three times Arkona's size (14,130 candidates): before, the old `LAST_REV` took a median
73 ms an entity, about 18 minutes for one `next` (the first perf run sat on its first call for over ten minutes); after,
`next` handing out five entities takes p50 65 ms and p95 84 ms, of which about 36 ms is ranking the queue and the rest is
reading the five entities' documents and facts. The perf job now budgets it: **p95 under 100 ms** (times the job's
multiplier on CI).

**`GET /api/admin/wiki/findings` blocked the loop for 2.1 s.** The open findings, newest first, were read through the
partial `findings_open_key` index, then every open finding's whole row (text and details) was sorted to return a page of
50: the cost grew with every open finding, and the listing binds the state, so the planner could not use the partial
index's condition. Migration 0014 adds `findings (wiki_id, state, id)`: the page is read in order from the index and
stops at 50, with no sort, and the count is from the index alone. A synthetic 48,000 open findings took 70 to 92 ms
warm with the old plan; the 2.1 s is most likely many more open findings than that, or a cold page cache after the
sweep's long scans, which cannot be confirmed without the live journal. The perf job now budgets **a page of 50 among
50,000 findings under 50 ms** at p95 (measured p95 1.3 ms).

**The event stream was "request still running" every minute.** `GET /api/admin/stream` stays open as long as a dashboard
tab does. It stays on the list of what is running (so a lag report still names it), marked `longLived`, and the
watchdog's slow-request warning skips what is so marked.

**Browse's Next did nothing.** Choosing a page set the offset and then reset it in the same step (a filter change
resets the offset to the first page). The reset now comes first and the change after it; a filter change still starts at
page 1.

Tests: `test/wiki/migration-0014.test.ts` (on the imported fixture world: every row unchanged, the same answer as the old
query for every entity, the plans use the new indexes, the sweep works); `test/wiki/perf/sweep.perf.ts` (the two
budgets); `test/admin/stream.test.ts` and `test/f6a1/watchdog.test.ts` (the stream marked and never warned of);
`test/ui/w4c2-browse-pager.test.tsx` (Next shows 101–200 on a type with 253 entities, Previous from page 3 shows page 2,
a filter starts at page 1).
