# ADR 0117 — W3b.2: the names gate checks what changed; linked vocabulary counts; trial-test fixes

**Status** Proposed, 14 December 2026. Amends [ADR 0114](0114-w3b-live-checks-names-questions-and-the-switch-over.md)
(decisions 1, 4, 6–8 and 11); builds on [ADR 0116](0116-w3b1-identity-copy-findings-from-positive-evidence.md) (W3b.1,
whose placeholder recognisers decision 4 uses). Evidence: the owner's trial test of 14 December on the trial wiki, W3b build `8b440ab`.

## Context

The owner's first trial of W3b found the names gate refusing work that wrote no new names, a contradiction the prose
check missed, lookups that called an exact name ambiguous, an import that made names of placeholders, and a few
results that said too little or said it wrongly:

- folding the Devlet-i Aliyye-i Mehraniye's six polity pages in was refused with 42 names, every one from a block whose
  only change was that a mention now pointed at the empire;
- linking one name in the Nuhket Raptor sentence demanded True Dragons, Dragonkin and Wyrmkin, which were there before;
- “Mehrana’s” and “Scriptorium's” were looked up as names of their own;
- “[[Soraya]] is [[Humans|Human]] by race.” was verified with no finding, though Soraya is Foxian;
- “Soraya bint al-Noor” and “Zhuang Fangyi” were ambiguous with their image entities (“Soraya bint al-Noor - …”,
  “Zhuang Fangyi - Imperial Regalia”);
- at least 50 entities had the alias “None established” (Salma, Rashad al-Khalid, Zayn al-Mulk …), and Ophelia had it
  as her surname;
- Salahad Desert's split listed nothing to link, though about ten blocks name it; the Canthan Foundations fold's preview
  showed nothing depending on it, despite five typed links; new mentions read as “formatting”, a merge's alias as
  “sources or notes changed”, a delete with a redirect as “goes into”, and `wiki_entity` on a folded uid showed the
  target without saying so;
- `bridge_info` said `tools.current: true` while the chat's own tool schemas lacked `wiki_delete`, `wiki_findings`,
  `wiki_merge`'s fold option and `wiki_revert`'s `together`.

Everything here was built and tested on fixtures only; no live bridge, connector or server was called.

## Decisions

1. **The names gate checks only words a revision adds or changes** (`src/wiki/checks/live.ts`, `namesPhase`).
   - A block whose only change is where its mentions point (a fold-in, a merge, a delete with a redirect, a rehome
     re-pointing them) is not changed prose (`wordsChanged`: the content compared with each mention's target left out).
   - In a block whose words did change, a name is asked about only if it was not already in the words before the
     revision. “Before” is every block the revision changed, as it stood (plain text, mentions left out, possessives
     set aside), so a name moved from one block to another in the same revision is not new.
   - A name that was already there and is still not linked is **information**: `alsoUnlinked` on the result and the
     preview (`{block, names}`), and a sentence at the end of a `NAMES_UNRESOLVED` refusal (“Not asked …: also unlinked
     in b_…: …”); never refused. A `resolve_name` for it still links it.
   - A possessive is set aside before a name is looked up (`stripPossessive`: “Mehrana’s” is Mehrana, “the Sultans’”
     Sultans).
   - The six-fold Devlet revision now applies with no name to resolve; the Nuhket edit applies, listing Steppe, True
     Dragons, Dragonkin and Wyrmkin as also unlinked.

2. **A mention of a vocabulary value's entity is that value.** The closed vocabularies (naming culture, race or species,
   life state) map each value in use to the entities whose name or alias is the value in the singular or the plural
   (`numberForms`: Human ↔ Humans, Moon Elf ↔ Moon Elves, Fairy ↔ Fairies, Merman ↔ Mermen), leaving out persons, lives,
   images, relationships and events. In the prose check a mention of such an entity stands for its value, not for a
   subject. A plain-words reference by name counts only when the words are themselves a vocabulary phrase, so the
   check's precision for unlinked words is unchanged. “[[Soraya]] is [[Humans|Human]] by race.” is now a prose finding.

3. **Exact names win** (`WikiService.nameTiers`). A name resolves in tiers, and the first tier with an entity answers:
   an entity whose current name it is; else one that has had it as a name; else one with it as an alias. Two entities
   in one tier are still an ambiguity (two places called Shenxia). The lower tiers, and entities whose current name
   only begins with it (`… - Portrait`), are `also` in `wiki_entity`, never an ambiguity. A mention, `wiki_read` of an
   entity and every tool that takes an entity by name follow the same rule; an image by its full name still resolves.
   A placeholder alias is no name (decision 4).

4. **Placeholders in name fields are not names.** `isPlaceholderName` (`src/wiki/import/identity-copies.ts`) is built
   on W3b.1's own recognisers (ADR 0116), so the import has one definition of a placeholder: a value is one when
   nothing is left once the identity copies' placeholder lead-in (`LEAD_IN`: “Not applicable”, “n/a” …) and their
   describe-or-defer phrases (`DESCRIBE`: “Unestablished”, “Unknown”, “not assigned by this source”, “see her own
   page” …) are set aside, with the filler words a name field adds to them (“None established”, “None yet”, “None
   recorded”) and punctuation; punctuation alone (“—”, “?”) is one too. A name that only contains such a word
   (“Unknown Soldier”, “Nonesuch”, “Established One”) is a name. The import makes no fact of one in an alias, a former
   name, a surname or a given name, never counts one among a subject's names when grouping pages, and reports them
   (`names.placeholders`: values, entities, a few examples). The names dictionary and the name lookups ignore
   placeholder aliases already in a wiki imported before this. `IMPORT_VERSION` is `w3b-3` (W3b.1 set `w3b-2`): the
   owner rebuilds the live wiki, then re-clones the trial wiki.

5. **Smaller fixes.**
   - a. After a document is rehomed into an entity the same revision creates (a split), the preview and the applied
     result give `toLink`: the mentions of the entity it left whose words name the new one, and the unlinked text that
     names it (the same full-text search as `wiki_impact`, the moved document's own words and blocks already listed
     left out). `wiki_rehome`'s description and the guide say so; the guide's old promise (“the names check lists …”)
     is now true.
   - b. A preview's `dependsOnIt` counts typed links (Dependencies, Related Sources) to an entity or its documents
     (`typedLinks`, with examples).
   - c. Wording: a block whose words read the same says “links N names … : “X”, “Y”” or “re-points N mentions … to Y”,
     and only otherwise “formatting”; a merge's name that becomes an alias says “adds alias X”; a delete with a
     redirect says “deletes X; its uid redirects to Y” (a merge or fold-in, which moves documents or facts away, still
     “goes into”); `wiki_entity` on a folded, merged or deleted uid says what became of it and by which revision
     (“… was folded into Canthan by r_…”), with `asked: {entity, name, was, by}`.
   - d. `bridge_info` (and the guide's head) say what the bridge can know: `lastFetched` and `lastFetchedIsCurrent`
     (renamed from `yourList` and `current`) are about the list this connection last fetched, which every chat on the
     connection shares (`knows` says so); `newest` names the newest tools and options the connection is shown, and
     `newestStage` the stage they arrived in, and the note says that a list lacking one is older.
   - e. The newest are derived, never kept by hand. `src/mcp/tool-stages.ts` records the stage each tool arrived in:
     `STAGES`, every stage that brought a tool or an option, in the order they merged into main; `TOOL_STAGES`, each
     named tool's stage (read from the first commit that declared it); `since` on the tools made from data (the
     per-operation tools, Chunk 3; a pack's generic creation tools, v3 F3a); and `LATER_OPTIONS`, options that arrived
     after their tool (W3b's `as: "documents"`, `together`, `remove` and `replace`). The newest are the tools and
     options of the latest stage among those a connection is shown. A test builds every tool the bridge can list and
     checks that each has a stage, that every entry is a tool, and that each later option is later than its tool.

## Consequences

- No new setting and no migration (bridge or wiki). `IMPORT_VERSION` `w3b-3`: rebuild the live wiki, then re-clone the
  trial wiki.
- The names gate's false refusals on re-pointed and untouched names are gone; a name already in the words is never
  forced, so the enrichment work (drawing out named figures as stubs) is by choice, helped by `alsoUnlinked` and
  `toLink`.
- The prose check can now find a contradiction written as a link; a link to a value's entity near a subject in a
  sentence that is about something else can be a finding, dismissed as before.
- `bridge_info`'s `tools.current` and `tools.yourList` are renamed; nothing in the bridge read them but the tests.
- A new tool needs its stage in `TOOL_STAGES` (the test names any that lack one), and a new option of an existing tool
  an entry in `LATER_OPTIONS`; a new stage goes at the end of `STAGES`. Nothing else is kept by hand.
