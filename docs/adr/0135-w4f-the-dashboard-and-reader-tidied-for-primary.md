# ADR 0135 — W4f: the dashboard and reader, tidied for primary

**Status** Proposed, 15 December 2026. Governed by [PLAN-v4](../PLAN-v4.md) (W4) and the design record's topics 4 (the
reader) and 8 (migration). It follows the switch-over ([runbook](../runbook-wiki-switch-over.md)): the wiki is primary
and LegendKeeper is frozen ([ADR 0121](0121-w4b2-primary-and-nightly-sweeps.md)).

## Context

The wiki became primary, but the dashboard still looked like the shadow years: the owner's daily pages (Review, Wiki
Questions, Feedback) were buried in groups, the shadow sync's Wiki page offered a sync with nothing to sync, a trial wiki
nobody wrote to sat beside the live one, and every reader tab read the same. Agents asked for things the model
could not hold: pronouns (characters' prose is consistent about them, and agents wrote "they" for everyone), types and
fields the schema requests asked for (FB-024, FB-025, FB-031, FB-032, FB-038, FB-041), and names known only in order
(FB-028). Only code could change a type. With the brief came two owner decisions of 15 December 2026: names can be put
in order without dates (FB-028), and agents may resolve and edit feedback entries, but only on the owner's instruction.

The wiki is primary, so nothing here may need a re-import: every change to stored data is a migration or a once-only
start-up pass, tested on the imported fixture world, and `IMPORT_VERSION` stays `w4b-1`.

## Decisions

### 1. The sidebar and the Overview

- **The top of the sidebar**, in this order: Overview; Read the wiki; Review (its unreviewed count); Wiki Questions
  (the questions waiting for the owner; unresolved points are not counted); Feedback (its open count). The counts update
  live on the wiki event and are labelled for screen readers. Every other page is in a group; the code sorts groups by
  name and pages by label, so a new page only names its group.
- **The Overview's Wiki card**, first on the page: the wiki's name, since when it is primary, and what waits for the
  owner (unreviewed revisions, questions, open feedback, unreviewed images), each linking to its page.
- **The reader's tab titles**: each reader page names the browser's tab from the wiki's own name: the home "Arkona",
  an entity by its name as of the reader's date (never the open document's), "Search · Arkona", "Types · Arkona".
  Leaving the reader puts the dashboard's title back.

### 2. The shadow years retired

- **The shadow sync's Wiki page goes**, with `GET /api/admin/wiki/status`, `POST /api/admin/wiki/images/fetch` and its
  place in the sidebar. The rest of the shadow sync's code goes with W7.
- **No way back to shadow.** Once the wiki has a `primary_since`, the bridge refuses to start with `WIKI_MODE=shadow`,
  saying why: the shadow sync would overwrite the wiki's canon with LegendKeeper's frozen copy. Recovery is the wiki's
  own backup.
- **The trial wiki goes.** `WIKI_TRIAL_DB_PATH`, `npm run wiki:clone`, the trial routes and every tool's `wiki` argument
  are gone (W3a's guide topic `trial` too). A once-only start-up pass, `w4f-trial-wiki-deleted`, deletes the trial's
  file and its `-wal` and `-shm` at the first start of the release (after the deploy's pre-deploy backup), and logs what
  it deleted and its size (Consequences). It finds the file from the env file's retired setting while that still names
  it, or else `wiki-trial.db` beside the wiki, and never takes the wiki's own file or the bridge's.

### 3. Pronouns, a dated fact of each life

- The character type gains a life-level field `pronouns`: a vocabulary (she/her, he/him, they/them, it/its), one value
  at a time, dated like any fact, so a life's pronouns can change. A new value gives its forms (`xe/xem/xyr`). Wikis made
  since have it from the starting types; an existing wiki gets it from the once-only pass `w4f-pronouns-field` (one
  revision by the import, on Review with Revert), logged (Consequences).
- **No fact is written by code; nothing infers them.** Agents record them where the prose consistently uses them, as a
  plain fix (the guide's `enrichment` and `nightly` topics), and never guess.
- `wiki_entity` returns a person's or life's `pronouns` as of the date (null: none recorded). The reader's entity page
  uses them where it spoke of the entity ("Her names", "Every name she has had"), and "they" when none are recorded.

### 4. Types change through revisions

- Five operations: `add_type`, `add_field`, `change_field` (vocabulary values added, label and line reworded, more
  types named, one value or many), `remove_field` and `change_type` (label, line, lifecycle stages added). Each change is
  a new approved version of the type, in a revision with Revert. A life-level field of a type with lives is added to
  `incarnation` too.
- **What would leave facts that no longer fit is refused**, with the counts and where: removing a field, changing its
  value kind, narrowing the types it names, or removing a vocabulary value, while facts use them.
- **Revert is exact**: migration 0021's `type_changes` keeps each type's whole definition before and after. A revert
  never deletes facts: while facts use what it added, it leaves a `revert_overlap` question instead and changes no type.
  A later change to the same type is reverted first, or together.
- **The reader's Types page** (`/ui/w/types`): every type with its fields, the owner adding and changing them in place
  (`GET /api/admin/wiki/read/types`, `POST /api/admin/wiki/types/change`, one owner revision each).
- **Agents' tool `wiki_type`**, only on the owner's ask: it needs `ownerWords` (the owner's words from this
  conversation) and refuses without them (`OWNER_WORDS_REQUIRED`). `settles: "FB-…"` settles a schema request with the
  revision (the entry records `settled_by`, and is marked fixed with a note quoting the owner); only a schema request can
  be settled, checked before anything is written. The guide's `types` topic takes `type` for one type's fields in full;
  `operations` lists the five.

### 5. Feedback resolved and edited on the owner's instruction (the owner's decision)

- `wiki_feedback`'s `status` may also set the owner's statuses (fixed, not a defect, won't fix) and a new `duplicate`
  with `of: "FB-…"`; a new `edit` changes an entry's title, kind, severity and items. Notes stay append-only. Both need
  `ownerWords`; without them the change is refused, saying why. Reproduced and retested work as before.
- **Every such change is recorded** (migration 0021's `feedback_changes`): who, when, the owner's words, the values
  before and after. The Feedback page shows "set by <agent> on the owner's instruction: '…'", and **Undo**
  (`POST /api/admin/wiki/feedback/:entry/changes/:change/undo`) puts the values back, itself recorded.
- The guide's `feedback` topic says: never on your own judgement, not even after fixing something yourself; only when
  the owner asks in this conversation.
- Migration 0021 rebuilds the log's three tables to widen the status check (SQLite cannot widen a CHECK in place),
  carrying every entry, note and item forward, and adds `duplicate_of` and `settled_by`.

### 6. Names in order without dates (FB-028, the owner's decision)

- A new operation, `order_names {entity, names: [earliest … latest]}` (by name or fact uid), records that one name came
  after another (the name fact's `role` `after:<fact uid>`). No date is written or invented.
- **The current name is the last in the order that has not ended**; the earlier ones read "formerly", in their order.
  A dated name still places by its dates. **An order the dates contradict is refused** (`ORDER_CONTRADICTS`), naming
  both names and their dates; so is one that would go round. A name with neither a date nor a place in the order reads
  "also known as", and never becomes current over a name that has either.
- **As-of answers never claim a date the order does not give**: a name known only by its place is "possibly" held, with
  the reason ("its place in the order of names is known (after X), not its dates"), and the header never shows such a
  name as held on a date.
- Followed by `wiki_entity` (names in order, with `after` and `alsoKnownAs`), the reader's header and earlier names,
  search's labels ("also known as") and the as-of answers. The guide's `time` topic says how to record an order.
- **One reading of "ended"**: the import gave every former name an end of kind `unknown` ("by the present"); that is
  not an end the order must respect, or no imported former name could ever be ordered. A dated end (any other kind)
  is. Entities with no order read exactly as before.
- Tested with FB-028's own case, the life `e_0cem548ayq5bh2tw`: Layana al-Veyran, then Naeri, then Naeri al-Khalid,
  then Naeri Abd al-Khalid.

## Consequences

- **Deploy**: migration 0021 runs at start (`type_changes`, the feedback log rebuilt with `duplicate`, `duplicate_of`,
  `settled_by` and `feedback_changes`). Two once-only passes run after it: `w4f-trial-wiki-deleted` and
  `w4f-pronouns-field`, each logging once:

  ```text
  wiki upgrade: the trial wiki’s file deleted (W3a’s copy for trying changes; the wiki is primary) {"files":…,"bytes":…,"megabytes":…,"deleted":["…/wiki-trial.db (… bytes)"]}
  wiki upgrade: the character type given pronouns, a dated fact of each life {"wikis":1,"added":1,"had":0}
  ```

  Remove `WIKI_TRIAL_DB_PATH` from the env file by hand if it is there (the deploy names it as no longer in the
  template). No re-import; `IMPORT_VERSION` stays `w4b-1`. The bridge refuses `WIKI_MODE=shadow` once the wiki is
  primary.

- No new setting; one retired (`WIKI_TRIAL_DB_PATH`). Admin routes: three added (types read and change, feedback undo),
  the trial's routes and the Wiki page's two removed; the routes inventory says so.
- New tool `wiki_type` (stage W4f; `bridge_info` names it among the newest). Error codes `OWNER_WORDS_REQUIRED` and
  `ORDER_CONTRADICTS`.
- After deploy agents can record pronouns as they enrich and sweep; make the type changes the owner agrees to,
  starting with the open schema requests (FB-024, FB-025, FB-031, FB-032, FB-038, FB-041), settling each; and put
  names in order (FB-028's life first).

## Not done

- No pronouns are recorded by this stage; agents do that from the prose.
- A type cannot be removed or renamed, nor a field's key renamed; ask for an ADR when one is needed.
- The shadow sync's remaining code goes with W7.

## Amendment of 20 December 2026 — Primary navigation (P-15)

Owner approval, 20 December 2026

> the owner approved hiding the dead project settings and the LegendKeeper request budgets now. Keep stored values and routes working for bookmarks.

In primary mode omit Limits in the sidebar and the Overview budget card and subscription. Projects links to LegendKeeper diagnostics at `/budgets`. These figures measure LegendKeeper traffic only. Health, security and backup warnings remain.

## Amendment of 22 December 2026 — Reverse labels (FB-135)

The owner's decisions of 22 December 2026, on PR #258.

**`FieldDef.inverse`.** An entity field may carry a reverse label: the heading its facts are listed under on the page they
point at, in the reader's “Holders and members” tab (`office` lists “Holders”, `member_of` “Members”). A field without one
is not listed there. Only an entity field has one. `add_field` gives a field with a usual key its label unless one is
given; `change_field` names one, renames it, or (given empty) takes it away. It is part of the type's definition like any
other property, so each change is a revision with Revert, and `typeDiffWords` says it.

**The usual labels**, matched by the field's key on any type (`DEFAULT_INVERSES` and `defaultInverse` in
`src/wiki/types.ts`):

| Key               | Label                                                                                                                          |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `nationality`     | Nationals                                                                                                                      |
| `residence`       | Residents                                                                                                                      |
| `allegiance`      | a person's: Sworn to it; a polity's: Sworn polities; an institution's: Sworn institutions; anything else's: Others sworn to it |
| `office`          | Holders                                                                                                                        |
| `member_of`       | Members                                                                                                                        |
| `of`              | Offices                                                                                                                        |
| `contained_in`    | Within it                                                                                                                      |
| `controlled_by`   | Under its control                                                                                                              |
| `sovereign`       | Under its sovereignty                                                                                                          |
| `claimed_by`      | Claimed by it                                                                                                                  |
| `capital`         | Capital of                                                                                                                     |
| `seat`            | Seat of                                                                                                                        |
| `place`           | Events here                                                                                                                    |
| `held_by`         | Holds                                                                                                                          |
| `commander`       | Vessels commanded                                                                                                              |
| `home_port`       | Home port of                                                                                                                   |
| `operator`        | Operates                                                                                                                       |
| `outfit`          | Shown in                                                                                                                       |
| `worn_by`         | Outfits                                                                                                                        |
| `practises`       | Practitioners                                                                                                                  |
| `religion`        | a person's (a type with lives, or a life): Followers; a culture's: Cultures of this faith; anything else's: Of this faith      |
| `part_of`         | Belonging to it                                                                                                                |
| `jurisdiction`    | Laws in force here                                                                                                             |
| `enacted_by`      | Laws enacted                                                                                                                   |
| `founder`         | Founded                                                                                                                        |
| `origin_place`    | Arose here                                                                                                                     |
| `homeland`        | Cultures from here                                                                                                             |
| `peoples`         | Its cultures                                                                                                                   |
| `derived_from`    | Derived from it                                                                                                                |
| `descends_from`   | Descendants                                                                                                                    |
| `maker`           | Made                                                                                                                           |
| `commissioned_by` | Commissioned                                                                                                                   |
| `made_from`       | Used to make                                                                                                                   |
| `located_at`      | Kept here                                                                                                                      |
| `kind_of`         | Kinds of it                                                                                                                    |
| `naming_culture`  | Named by its customs                                                                                                           |

Fields on different types that share a label are one section of the tab, paged and counted together (`operator` on
vessels, equipment and vehicles is one “Operates”).

**The owner's four exclusions.** These stay without a label, because their reverse has a place of its own on the page:
an event's or a relationship's `participant` (Lived timeline, Relationships), an image's `depicts` (Gallery), the main
portrait (the portrait) and an event's `after` (the sidebar's “Followed by”).

**A label asks nothing new of a type's pages.** Neither the pass below nor a later change of label, by the owner or an
agent, makes an enriched page due: `latestTypeEdit` leaves `inverse` out of the fields it compares. A real change to the
fields (a new field, a field's kind or types) makes the type's pages due as before.

**The once-only start-up pass `fb-135-inverse-labels`** gives every entity field of a wiki made before FB-135 its usual
label, as one type-change revision per wiki signed `bridge (fb-135-inverse-labels)`, on Review with Revert. A field that
has a label already, or whose key has none, is left alone; a life-level field's copy on `incarnation` follows its person
type. No fact changes. It logs `named` (the changes made), `had` and `unnamed`:

```text
wiki upgrade: entity fields given the label their facts are listed under on the page they point at {"wikis":1,"named":…,"had":0,"unnamed":…}
```

On the live wiki `unnamed` is about 30 (the portraits, participants, `depicts` and `after`, with any field whose key has
no usual label). Showing and editing the labels on the Types page is a separate brief (#261).
