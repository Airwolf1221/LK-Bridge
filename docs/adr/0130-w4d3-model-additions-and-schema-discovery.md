# ADR 0130 — W4d.3: the owner's model additions and schema discovery

**Status** Proposed, 15 December 2026. The third part of W4d, "fixes from the first enrichment", in one PR with
[ADR 0128](0128-w4d1-data-fidelity-and-integrity.md), [ADR 0129](0129-w4d2-the-prose-check-and-name-resolution.md) and
[ADR 0131](0131-w4d4-a-feedback-log-in-the-bridge.md), with its own commits. It adds to the model of the design record
(docs/design/W-wiki.md, topic 1) and to its time (topic 2) under the owner's decisions of 15 December 2026.

## Context

The first enrichment's feedback log (BR-001 to BR-027) found four things the model could not say, and agents learning
the schema by being refused:

- **Ships were equipment** (BR-003): equipment has only a name and aliases, so a ship's class, armament, complement,
  commander, home port and service could not be facts, and "vehicle" was refused as unknown (BR-007).
- **A death was final** (BR-020): Bailu's sensory blackouts and Mehrana al-Azraq's death in 4A 950 end in a
  resuscitation, so every fact after the first death was flagged as "after death". The enrichment worked around it with
  point events ("… blackout begins") and "Sensory Crisis Interval" documents.
- **A posthumous name was a name lived under** (BR-022): "Mehrana I al-Khalid", a regnal number given after her death,
  was flagged as a name after death, and once recorded with a plain rename it headed her first life's page.
- **The schema was found by refusals** (BR-007, BR-008): the types by a refused create, the fields by a refused fact.
- **Small frictions**: the first insert into an empty document needed an anchor it could not have (BR-005); bridge_info's
  read-only flags, which are LegendKeeper's, read as "the wiki cannot be written" (BR-006); the guide did not show a
  block's content shape, with a mention, for `insert_block` (BR-017).

The owner decided (15 December 2026): ships get the type `vessel`, with dated facts; a `died` fact may carry an end,
its resuscitation; a retrospective name is marked so, dated from when it came into use, and is never a name lived under.

The safeguards stay: a refused write still says nothing was added; a field that does not fit is refused, never dropped.

## Decisions

### 1. Vessels (item 11)

- **The type `vessel`**, with fields `alias`, `class` (text, one at a time), `armament` (text, many), `complement`
  (text, one at a time), `commander` (a character or incarnation, one at a time), `home_port` (a place, one at a time),
  `service_status` (one of: building, in service, in reserve, laid up, under repair, captured, lost, wrecked,
  decommissioned, scrapped; one at a time) and `operator` (an institution or polity, one at a time). Every fact is dated
  like any other: a commander from one date to another, a home port changing, a service status with its history. It has
  no lives.
- **Defined the way types are**: a version of the type in each wiki's `types`, approved (the owner's decision), by the
  start-up upgrade `w4d3-vessel-type`, once, in every wiki (the trial wiki too) that lacks it; logged
  `wiki upgrade: the vessel type defined` with `{wikis, defined}`. The import defines it as a draft with the others, so
  a later import has it. No entity is retyped by the upgrade: which equipment is a ship is the enrichment's to say.
- **The operation `retype`** (`{op: "retype", entity, type, fields?}`) changes an entity's type in a revision. Its facts
  must fit the new type, and facts elsewhere that point at it must still accept its new type; `fields` moves a fact to
  another field (`{"held_by": "commander"}`). Anything that would not fit refuses the whole revision, naming the facts,
  the new type's fields and how to move or retract them, and saying nothing was changed. A type with lives and one
  without do not swap (a character is not a vessel). Revert restores the type first, then the facts, so they fit again.

### 2. A death with an end (item 12)

- **A `died` fact may have an end: the resuscitation.** Its end must come after the death ("A death’s end is the
  resuscitation, and comes after the death…"); none means the death was final.
- **A life ends at its last death without an end.** The lifespan check reads a death with an end as an **episode**: a
  fact that begins certainly within one is flagged ("begins certainly while dead (died …, resuscitated …)"), and one
  after it is not. A later final death still ends the life.
- **The death still happened**: as of any later date it is among the facts (its end is not where it stops being true);
  the reader writes it "Isar 1st, 4A 950 (resuscitated Isar 9th, 4A 950)", and a life's range ignores it. Two deaths
  of one life are not an overlap of a one-at-a-time field.

### 3. Retrospective names (item 13)

- **`wiki_rename` with `retrospective: true`** (`rename_entity` `retrospective`) records a name others gave later,
  dated from when it came into use. It ends no name, is never the name lived under as of a date (`nameAsOf`), never
  "begins after death", never heads the page or makes the address (as an alias, it only finds the entity), and the
  reader shows it as "later known as … (in use from …)".
- **A name already recorded as lived under** is marked with `wiki_set_facts`: its fact with `role: "retrospective"`,
  and the name it ended reopened with `end: null`. The entity's name and address return to the name lived under, and
  the after-death finding resolves. The guide's `time` topic says so.

### 4. Schema discovery (item 14)

- **`wiki_guide` topic `types`** lists, from the wiki's own approved definitions, every type: whether it has lives, and
  each field with what it holds (text, an entity and of which types, a date, a number, one of a vocabulary with its
  values), how many at a time (one, or many), and whether it belongs to the person or to one life.
- **Refusals name what is allowed**: an unknown type lists the wiki's types and points to the topic; a field that is
  not one lists the type's fields; a value outside a vocabulary lists the vocabulary.

### 5. Frictions (item 15)

- **BR-005**: an empty document takes its first blocks at its start without an anchor. A document with blocks still
  needs one, so a block is never put somewhere unsaid.
- **BR-006**: `bridge_info` gives `legendKeeper` (frozen in primary: its read-only and write flags are LegendKeeper's)
  apart from `wiki` (live, primary, whether this connection may write to it).
- **BR-017**: the guide's `operations` topic shows a block's content with a mention
  (`{"type": "paragraph", "content": [{"type": "text", …}, {"type": "mention", "entity": "e_…", "words": "Name"}]}`), says
  how to insert into an empty document, and lists `retype`.

## Consequences

- One start-up upgrade (`w4d3-vessel-type`), recorded in `wiki_upgrades` (migration 0018); no migration, no new
  setting, no re-import, `IMPORT_VERSION` unchanged. Existing deaths have no end and existing names no
  `retrospective` role, so nothing stored reads differently.
- After the deploy the enrichment retypes the ships (`retype`, equipment to vessel), turns the "… blackout begins"
  events back into deaths with ends, restores Mehrana al-Azraq's 4A 950 death as an episode, and marks
  "Mehrana I al-Khalid" retrospective, each a revision with Revert.

## Not done

- Further types the enrichment may want (a fleet as an institution, a ship's class as its own entity) wait for a
  request in the feedback log (ADR 0131).
