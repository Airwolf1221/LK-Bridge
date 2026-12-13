# ADR 0110 — W2b.2: grouping rules, relationship participants and the scratch import's loose ends

**Status** Proposed, 13 December 2026 (stage W2b.2, with the owner's rulings of the same day on the likely splits of
the scratch import of 13 December 2026, snapshot `20261213T085036Z-change-fa7de7`, 1,593 pages). Amends
[ADR 0109](0109-w2b1-page-type-image-ruling-and-image-budgets-on-change.md) (a page joins its subject only when their
types match; identity copies on relationship pages) and [ADR 0108](0108-w2b-images-backups-and-import-refinements.md)
(the owner's rulings file; subjects resolved, never merged; the chronology's table rows; the shadow comparison).
Specification: [W-wiki](../design/W-wiki.md), "Rulings on the W2b scratch import (13 December 2026)".

## Context

The scratch import of 13 December 2026 made 2,376 entities with no failures and clean image completeness, but left
35 likely splits, 20 identity-copy lines, a chronology warning on 2 rows and one shadow difference (1,288 of 1,289).
Most splits came from one gap: a page joined an entity only when its Subject was the entity's own subject, so four
Khayali culture pages in one folder became four cultures, Vitra's racial biology pages nested under "Vitra - Race"
became more races, and "Kulu Menkhet - Divine Domains & Shards", filed under "Divine References", became a second
character. Four relationships came out with no participants because their Subjects were written "A; B", "A and B" or
"A & B (later C)". The identity-copy check counted copies with nobody to compare against as disagreements and read
"A; B" as one value for both participants. The importer paired chronology table rows with timeline events in its own,
narrower way than the chronology check. And the shadow comparison compared LegendKeeper's raw image addresses with the
wiki's rewritten ones (amendment C's own rewrite).

The owner ruled on the splits (three generic rules and two specific rulings) and said the import need not be perfect:
whatever slips through is corrected during enrichment, with the rehome and merge tools of W3. So W2b.2 fixes the
general rules, tested with fixtures built from the live evidence, and does not chase every last case.

All of it was built and tested on fixtures and the mock only. No live bridge, LegendKeeper or other live system was
called.

## Decisions

### 1. Three grouping rules (owner's rulings, 13 December 2026)

They run in this order, after the subjects are first made and before identity rulings and names: the owner's grouping
rulings (decision 2), then G1, G3 and G2.

- **G1. The same Subject and type in the same place are one entity.** Pages whose whole Subjects are the same
  (normalised, the descriptor kept) and whose mapped types are the same are one entity when they share a parent (a
  folder or a page), or one is nested under a page with that Subject and type. The entity's anchor is its character
  identity page, else a page whose Reference Type defines an entity (decision 1, classification), else the first.
  Khayali's four pages are one culture; Vitra's and the Moon Elves' racial biology pages join their race.
  **Amended before the pull request:** G1 first compared Subjects with the descriptor dropped (the handoff's wording),
  which merged sibling pages sharing only a prefix: Falkenreich's Imperial Diet, Imperial High Court and Nobility,
  Reichsritter & Dynastic Practice (three institutions), Cantha's Celestial Order & Tributaries and Tianshi Council &
  Central Government (two institutions), and Cantha's Technology & Magitek and Jade Magitek & Jadesong Plant (two
  technologies). All of the owner's G1 evidence shares the whole Subject, so G1 compares the whole Subject in both
  forms; dropping a descriptor stays only where G2 allows it (a document-type page joining the one entity it names).
- **G2. A Subject naming exactly one entity of the page's type joins it, wherever the page sits.** A name is an
  entity's name, canonical display name, alias, former name or a grouping ruling's other name; the whole Subject is
  tried first, then the Subject with its descriptor dropped. Through a dropped descriptor only when the page's
  Reference Type is one of its type's documents (Divine Powers, Biography, Constitution…), never one that defines an
  entity of its own (Region, Polity Reference, Character Core…): "Kulu Menkhet - Divine Domains & Shards" joins Kulu
  Menkhet; "Tianxia - Jadesong Woods - Region" stays a region of its own. Another lone page of a document type is a
  candidate like this one, not an entity carrying the name. If several entities of the type carry the name, nothing
  joins.
- **G3. Inside an entity's own subtree, the entity's name followed by more words is a document of it.** Through
  navigation folders, a page of the same type whose Subject starts with one of the entity's names and goes on (a word
  boundary, not a prefix of a longer word) is a document of it: the six Devlet-i Aliyye-i Mehraniye pages under its
  Government & Administration and Military & Technology folders, and Jabal al-Noor's Central Government and Provincial
  Administration. A Subject naming another polity is never caught: the historical polities under "Dar al-Khuld
  Historical Polities" and "Jabal al-Noor Historical Polities" stay their own.
- **Safety, for all three.** Two entities that each have their own index are never merged; a character identity page
  (Core, Compact, or an identity-owning Character Reference) is never folded into another entity; nothing joins across
  types (W2b.1's type guard stays); two lone pages with one name in unrelated places are listed, not merged; a name
  shared across types (Shenxia the place and Shenxia the polity) names neither.
- **Classification of Reference Types.** Whether a Reference Type defines an entity of its own or is an entity's
  document is taken from the pack where it says: the identity Reference Types define; a type whose role is its
  category's name or its mapped type's, or which the owner table names as a specialist word or kind, defines; another
  Character-category type is a document. Where the pack is silent it is derived from the import: a type whose pages are
  more often an entity's own anchor than a joined document defines (a tie defines, the safe side). The report lists
  every type, its classification and where it came from.
- **Naming.** A page the type guard (or a name shared across types) keeps apart is named by its own page name, with
  its lifecycle prefix and type suffix removed, never by the bare name it clashed with: "Vitra - Racial Magic" is a
  magic entity called "Vitra - Racial Magic", not "Vitra". A joining page's document is named by what follows the
  entity's name, without a trailing type suffix ("Vulniras - Historical Territorial Geography - Region" is Vulniras's
  "Historical Territorial Geography"); two documents of one entity never share a name.
- **The report** counts each rule's joins in the summary and lists each page with the entity it joined
  (`grouping.joins`), every candidate a rule declined, with why (`grouping.declined`, also listed for enrichment), and
  the classification (`grouping.types`).

### 2. The grouping ruling (owner, 13 December 2026)

- A third kind of owner's ruling, `grouping`, in `src/wiki/import/rulings.ts`: the entity (`name`, `type`,
  `otherNames`) and what it gathers, an index's subtree (`subtrees`: the index's name, pinned by its id when given) or
  page names and patterns (`pages`, the patterns of the identity ruling), at least one of them.
- It is recorded in the wiki like the other rulings (a ruling record and its instruction; migration 0006 widens the
  instruction table's kind), beats the generic rules, and the type guard does not apply inside it: a religion page
  under the Canthan index is a document of the culture. Its other names are the entity's aliases, citing the ruling,
  and the generic rules see them (G2 brings in "Canthan Culture - Foundations & Identity" from beneath Jade Empire of
  Cantha).
- The entity is the gathered subtree's index, when it is one; else the one existing entity of the type carrying one of
  the ruling's names; else the first gathered page, with a warning. An index named in a ruling that is not found, or
  whose id does not match, is a warning; a ruling that gathers nothing is reported as not applied.
- Two rulings in `docs/rulings/wiki-rulings.json`, in the owner's words: `canthan-culture` (the culture "Canthan",
  other names "Canthan Culture" and "Canthan Civilisation", gathering the subtree of the index "Canthan Civilisation",
  `txculidx`) and `vulniras-territorial-geography` (the page "Vulniras - Historical Territorial Geography - Region" is a
  document of Vulniras; the ruling names the place "Vulniras", the continent whose Regions index holds the page).

### 3. Relationship participants

- A relationship's Subject is split on "&", "and", ";" and a list's commas; each part's descriptor and bracketed note
  are dropped, but a "later X", "formerly X", "née X" or "born X" inside the bracket is kept as another candidate.
- Each part is matched against every name an entity has (name, canonical display name, aliases, former names). A name
  an identity ruling's pages carry resolves to that incarnation ("Mehrana II al-Khalid" is Mehrana al-Azraq; "Mehrana
  I al-Khalid" is Mehrana al-Ulkun), and so does a name the ruling gives the incarnation.
- When the Subject leaves a side unresolved, the page's own name is tried too. Nothing is guessed: a part matching no
  entity, or several, stays unresolved. "Founder Mehrana and Daryavan Arshama" resolves Daryavan from the Subject and
  Mehrana al-Ulkun from the page's name, "Mehrana I al-Khalid & Daryavan Arshama - Historical Relationship"; "Founder
  Mehrana" itself matches nothing.
- The report lists every relationship still short of two participants, with the parts that did not resolve
  (`relationships.short`, also listed for enrichment).

### 4. The identity-copy check, refined

- A copy's value is split on ";". A part that names a participant (by any of their names or their given name) counts
  only for that participant; a part naming nobody counts for all. Thuraiya al-Noor & Zayn al-Mulk ("Thuraiya Khayali
  with Akashan Wishmaker heritage; Zayn Menkheti") is reported for Zayn, whose own value is Khayali.
- A participant's value and a part agree when either contains the other, word for word, once bracketed notes are
  dropped; there is no stemming ("Moon Elf" against "Moon Elven" stays listed).
- A value is a placeholder only when it carries nothing else: "Not applicable - shared relationship (Murad: Menkheti)"
  carries "Murad: Menkheti", which is compared.
- Copies on a relationship with no resolved participant, or none with a value of their own, are listed apart as "not
  compared" (`identityCopies.notCompared`), never as disagreements. A disagreement names the participants it disagrees
  for.

### 5. The chronology's table rows

- The importer pairs the generated chronology page's table rows with timeline events through the chronology check's
  own code (`readAgeParts` and `matchRowsAndEvents`, `src/wiki/import/chronology.ts`), reading the snapshot instead of
  LegendKeeper, so the import and the check can never disagree: by link, by identical name, by date with the name cut
  short, by date alone, a plain row over qualified anchors and the check's mismatch pairings.
- A row whose event cell is empty is not counted.
- A row still unmatched is imported as an event of its own, as before, and the warning names each one: its table
  document, row id, event cell and date cell. The report counts the rows, the pairs and how each pair was made
  (`events.tableRows`).

### 6. The shadow comparison and the address rewrite

The shadow comparison applies amendment C's rewrite to LegendKeeper's side before comparing: an image address of an
asset the wiki holds becomes the wiki's own address. It counts the pages that matched only that way
(`pages.matchedByAddressRewrite`).

### 7. Import version

`IMPORT_VERSION` is `w2b-3`, so the next import writes every page and image again. No new setting.

## Consequences

- Expected on the owner's next scratch import: the likely splits down to the twelve that are rightly separate; about
  304 characters; Khayali, Vitra, Moon Elves and Canthan one entity each; the Devlet, Jabal al-Noor and Vulniras pages
  joined to their entity; the four relationships with their participants; around eight genuine identity-copy conflicts,
  Thuraiya & Zayn among them; no chronology warning; shadow at 1,289 of 1,289. These are predictions from fixtures
  built from the live evidence, not measured.
- The rules are generic and conservative: a page they cannot place safely stays its own entity and is listed, for the
  W3 rehome and merge tools. Every join is in the JSON report for review.
- Where the pack does not classify a Reference Type, the classification is the import's own reading; a pack that
  states roles for its types (role equal to the category's or mapped type's name) makes it the pack's.
- The owner's rulings now have three kinds; a ruling file using `grouping` needs migration 0006, which runs with the
  wiki's other migrations.
