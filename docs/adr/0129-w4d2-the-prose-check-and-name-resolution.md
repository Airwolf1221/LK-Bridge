# ADR 0129 — W4d.2: the prose check and name resolution

**Status** Proposed, 15 December 2026. The second part of W4d, "fixes from the first enrichment", in one PR with
[ADR 0128](0128-w4d1-data-fidelity-and-integrity.md), [ADR 0130](0130-w4d3-model-additions-and-schema-discovery.md) and
[ADR 0131](0131-w4d4-a-feedback-log-in-the-bridge.md), with its own commits. It changes the prose check of
[ADR 0114](0114-w3b-live-checks-names-questions-and-the-switch-over.md) (check c) under the owner's rule of 15 December
2026, and the names recogniser of ADR 0114 and [ADR 0117](0117-w3b2-names-gate-checks-what-changed.md).

## Context

The first enrichment's feedback log (BR-001 to BR-027) showed the two checks that read prose getting in the way:

- **The prose check flagged what the prose did not claim.** "Purandukht II is a separate historical Vitra and was not
  Alvina's earlier identity" was read as calling Bailu a Vitra (BR-025). "She began living as Bailu" and "remained
  living aboard Victory" were read as life states (BR-026). An early Faerie naming culture, said of a life's beginning,
  was compared with the later Menkheti one (BR-027). Bailu was called by her given name in years when she held it, and
  was still flagged (BR-018).
- **The names gate offered words that are not names**: "Lieutenant", "Admiral", "Biography", "Tianluan", "Auchendan"
  (BR-002), "Age Collapse" cut out of "Third Age Collapse" (BR-010), and "Alvina Su", an invented person made of
  Alvina and Su's (BR-021). A ship named with a possessive, "Tarihm's Honour", became "Tarihm Honour" and was left
  unlinked (BR-017).
- **Its candidates were not ranked**: "Aurelia" in Queen Aurelia Auchenath's biography offered the place Aurelia
  (BR-009); "Viceroy" in HMS Viceroy's profile offered nothing (BR-001); `wiki_entity("Arkona")` answered with an image
  titled "Arkona - Vague World Map" (BR-016).

The owner decided (15 December 2026): the prose check flags only **clear claims**: the entity is the sentence's or
clause's subject; nothing is negated; no "original", "later" or "formerly" qualifier puts it at another time; and the
date compared is the clause's own. Subtler disagreements are the nightly sweep's to find. Fewer, surer findings.

The safeguards stay as they were: a refused revision still says "nothing was applied"; the preview still lists the
names to resolve; a name that is genuinely ambiguous still needs an explicit choice. Nothing is linked silently.

## Decisions

### 1. The prose check: clear claims only (item 8)

- **What is compared**: a recognised value of a closed vocabulary (naming culture, race or species, life state: 1–3
  capitalised words, or a value an entity is named) and a name. Free text is never compared, and ordinary words
  ("alive", "living", "life", "well") are no life state.
- **Of whom**: the clause's **subject**, a mention or a name only that entity bears, and not a possessive ("Alvina's
  earlier identity") or a preposition's object ("aboard Victory", "for Alvina"). The value is predicated of it by
  apposition or a copula within four words, with no other reference between.
- **Not negated**: a clause with "not", "never", "no longer", "neither" and the like claims nothing.
- **When**: the clause's own date (the nearest date before it in the sentence, or one later in the clause; a partial
  date takes its year from the sentence's last full date). A clause with a word putting the claim at another time
  ("later", "eventually", "until", "would") and no date of its own is not compared. "Originally", "at birth", "first",
  "formerly" compare with the facts at the life's **birth** (none recorded: not compared). This is how the owner's "no
  qualifier" condition applies (item 8 of the brief): a qualified claim is about another time, and is flagged only when
  that time's facts plainly disagree. Nahla's original Faerie culture, with a later Menkheti one of no known start,
  raises nothing; "Originally, Nahla was Faerie" raises a finding only when she was certainly Menkheti from birth.
- **Truth**: a claim agrees if any fact not false then agrees; it contradicts only an **established** fact **certainly**
  true then. A fact only possibly holding never contradicts.
- **Names**: a name the entity did not hold at the clause's date; a retrospective name (W4d.3) is held at any date.
- **Once at start**: the upgrade `w4d2-prose-owners-rule` re-checks every open prose finding under the rule; those no
  longer found are resolved with the reason. Logged as `{checked, resolved, race, culture, lifeState, name}`.

### 2. Fewer false names (item 9)

- **A possessive ends a name** ("Mehrana's letters" is Mehrana), but a name **written with one inside it** keeps its
  apostrophe ("Tarihm's Honour") unless the words before the possessive are already a name the wiki knows ("Mehrana's
  Navy" is Mehrana, then Navy). A name matches **with or without** its possessive ("Tarihm Honour" finds "Tarihm's
  Honour"; the full-text index reads "Tarihm's" as two words, so the lookup also allows an "s" between), resolves either
  way, and is linked in the words as written.
- **Two names side by side** are two references when each side is a known name, or a word of a person's name (a given
  name or surname), of different entities, and no entity's name holds them together ("told Alvina Su's name": Alvina of
  Alvina Keating, Su of Lin Su). Only people's words count alone: "Sea" is a word of many places' names, so "Swanguard
  Sea" stays whole. Particles and regnal numbers are never split.
- **Not offered**: a rank or office alone (lieutenant, colonel, commodore, marshal, governor, envoy and others join the
  titles; "Lieutenant Harrow" finds Harrow); a document's label that two or more documents share ("Biography", "Vessel
  Profile"); a culture's or species' recorded value ("Auchendan"), or a word used adjectivally whose stem begins a
  polity's, place's, institution's or culture's name ("a Tianluan frigate", of Tianluo); an Age ("the Third Age").
- **Never part of a longer term**: an ordinal is part of the term it opens ("the Third Age Collapse" is one name, never
  "Age Collapse"); at a sentence's start such a run is found only by the dictionary.
- **Real names are still caught**: "Swanguard Sea", "Duskcairn", "Fifth Shahrastan Fleet" mid-sentence.
- **Once at start**: the upgrade `w4d2-unlinked-names-rechecked` re-reads the blocks of every open "not linked to an
  entity" finding with the recogniser as it is now; a false name's finding resolves, a real one stays. Logged as
  `{checked, resolved}`.

### 3. Better candidates (item 10)

- **Ranked**: the document's own **subject**, then entities the document **mentions**, when their names hold the
  name's words (a shortened form: "Viceroy" after HMS Viceroy; "Aurelia" in Aurelia Auchenath's biography); then the
  entities bearing **exactly** this name, those of the subject's type first and **images last**. A wrong-type exact
  match is never first while the document offers its own.
- **Each says its type and why** (`the document’s subject`, `mentioned in this document`, `same name`, `an image of
that name`), in the preview's `mayBe`, the refusal and the owner's editor.
- **Still a choice**: a shortened form is offered, never linked silently, and never made an alias.
- **A lookup by name** (`wiki_entity`): an image answers only when the name is exactly its title and no other entity
  bears it; one whose title only begins with the name, or once had it, is listed as `also`. With no exact entity the
  answer says so ("No entity is named exactly “Arkona”") and lists the rest, never one of them as the entity.
  `wiki_image` asks for images, so it still finds one by the start of its title when nothing bears the name.

## Consequences

- Fewer findings, all surer; the nightly sweep is where subtler disagreements are raised.
- A false name's resolution is no longer needed, so fewer `notEntity` decisions accumulate.
- No migration (no stored shape changes), no new setting, no re-import: the two upgrades run once at start, each in its
  own transaction, recorded in `wiki_upgrades` (migration 0018).
- The names gate's cost rises slightly (a few more index lookups per name, cached per revision): the W3b perf budgets
  hold (one-block edit with checks p50 53 ms; across 50 entities, checks' share 88 ms).

## Not done

- Historical toponyms as dated aliases (BR-011) are content: a place's former name is recorded with `rename_entity`
  dated, or an alias; the recogniser then finds it.

## Amendment 1 (24 December 2026, FB-137 and FB-139, issue #263): remembered decisions, block links, whole names

The owner's brief of 22 December 2026. A “not an entity” decision is remembered for the whole wiki, and an agent's stock
answer to a short name its block already linked (“already linked”) silenced real names everywhere; the candidates put a
relationship's page first for one of its people, and a short name was linked inside a longer one.

1. **An explicit choice wins.** An `entity` or `stub` given in a revision links the name whatever was remembered, and
   forgets the remembered decision (a side effect with its undo: reverting the revision restores it). A choice that
   links nothing is said (`notLinked`), never reported as made.
2. **A remembered decision applies only while no entity holds the name**: as a name, an alias or a given name, or, for
   one word, as a word of a person's name (a life counts as its person) that is not only their surname (a `surname`
   fact says so). Tested when reading, so the decisions stored apply no longer without a migration, and one made before
   its entity existed stops when the entity is created.
3. **`notEntity` on a name an entity holds** settles that revision's blocks only: accepted, not stored; the preview says
   “for this revision only: <entity> holds this name” (`notEntityOnce`, and the draft's operations in words).
4. **A name already linked in its block is not asked about again.** When the block links exactly one entity that holds
   the name (any of its names, or one word of a person's name), the bridge links the words the revision added or
   changed to it (`linkedByBridge`). Two that fit: asked as before. Words that were there before: untouched.
5. **Candidates.** Only a person or a life is offered, as the document's subject, for a part of its name; any other
   subject for its whole name only (so a ship's own profile no longer offers the ship for “Viceroy”: §3 above is
   amended). A relationship or an event, wherever it stands, is offered for its whole name only, and on its own page
   its parties or participants whose name fits come first, each saying so as its why.
6. **Whole names.** A run goes on over a lower-case prefix joined to a capital (“Tamae no-Hoshi”) when the dictionary
   holds the whole run. Linking never links a short name inside a longer name the dictionary holds for another entity
   (one of the same entity does not stop it); linking in place that finds the name only there says so.
7. The names phase, the editor's offer (`offerNames`), the unlinked-name findings (`unlinkedNames`) and their recheck
   (`unlinkedNameKeys`) share one set of rules (`NameRules`, `src/wiki/checks/live.ts`).

**Once at start**, the pass `names-links-repaired` (`src/wiki/names-links-repaired.ts`) reads every block in steps that
give the event loop a turn (at least every 20 ms), then writes one revision by `bridge (names-links-repaired)`, with
Revert: (a) on a relationship's or an event's page, a mention of the page itself whose words are not its name is pointed
at the one party or participant whose name holds them; (b) a mention whose words and the plain text straight after them
make a name exactly one other entity holds becomes one mention of that entity; (c) in descriptions only, a plain full
name (never one word) exactly one entity holds is linked, never the description's own entity. A block changed between
the reading and the writing is left. It logs one line with each part's examined, changed and left, and is recorded in
`wiki_upgrades`. No migration.

## Amendment 2 (24 December 2026, TOOL-7, issue #340): correct sentences left alone

The December audit of the tools agents use (finding T-5) wrote 117 correct, deliberately awkward passages and found the
prose check objecting to many of them. An obedient agent changes correct canon to quiet a finding, so the check now
reads more of the grammar, and every finding says the sentence may be right.

1. **The wording.** Every finding the prose check raises (`checkProse`: a value, a name, a birth name, a retired
   description) ends “If the sentence is right, leave it and say so: tell the owner it stands (only the owner dismisses
   this finding).” (`PROSE_LEAVE_IT`). An agent has no way to put a prose finding aside, so it tells the owner.
2. **A word that describes another noun is not said of the subject.** After a verb of being, a value followed by a plain
   lower-case noun (“a Vampire hunter”, “a Canthan tailor”) describes that noun. A noun for a person as such (by sex,
   age or kin: “her Elven daughter”, “a Khayali woman”) still leaves the value said of the subject (FB-067), and so do a
   preposition, a conjunction, an adverb or a participle after it (“Canthan by birth”, “a Vampire living in the hills”).
   A value right beside the subject (“Soraya Menkheti came to court”) is read as before.
3. **What someone claims, believes or rumours is not what the page claims.** A clause holding a word of report (rumour,
   claimed, believed, said, supposedly, allegedly, according and the like), or one opened by “that” or a colon after
   such a clause (“Rumour had it that Hana was Canthan”), claims nothing. Names likewise (ADR 0136).
4. **“Formerly” means any earlier time** (the owner's decision of 24 December 2026). “Formerly”, “once”, “previously”,
   “former” and “earlier” no longer compare with the facts at birth: such a claim with no date of its own is compared
   like an undated one, borne out by any value recorded, and found only when none bears it out (“Soraya was formerly
   Rangawan” with no such record). “Originally”, “at first”, “at birth” and the other words of a life's beginning still
   compare with the birth. This replaces the words “formerly” and “once” in §1's “When”.
5. **A present-tense statement takes no other verb's date.** “Soraya is Khayali and was born on Isar 1st, 5A 800” no
   longer judges “is Khayali” at her birth: a clause whose verbs are in the present tense only is never lent the
   sentence's one date (ADR 0136, amendment 1). A date in its own clause still dates it.

No migration and no pass over the wiki: findings already open are looked at again when their passage next changes, or on
the ordinary recheck.
