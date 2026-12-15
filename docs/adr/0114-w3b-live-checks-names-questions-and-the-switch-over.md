# ADR 0114 — W3b: live checks, names, questions, fold-in, drafts that work for agents, and the switch-over

**Status** Proposed, 14 December 2026 (stage W3b, the second half of W3). Builds on
[ADR 0113](0113-w3a-agents-write-the-wiki-through-revisions.md) (revisions, the write tools, the trial wiki),
[ADR 0110](0110-w2b2-grouping-rules-participants-and-scratch-import-loose-ends.md) (the identity copies the import
dropped) and [ADR 0104](0104-the-bridge-becomes-the-wiki.md) (the wiki becomes the source of truth). Specification:
[W-wiki](../design/W-wiki.md), design 5C–5E and W3 parts 7–11, with the owner's amendment of 14 December (from their
trial of W3a): fold-in, drafts that work for agents, containment for places, and more for the guide.

## Context

W3a let agents write, in a trial wiki, through revisions. Before the wiki can become the source of truth it has to
catch what an agent gets wrong without being told (a date outside a life, prose that contradicts a fact, a name that
should be an entity), give the owner a place to answer what agents ask, and have a switch-over that the owner can
check, carry out and undo. The owner's trial of W3a added four needs: a way to fold an entity that was only ever a
page of another back in as documents; drafts an agent can build step by step without guessing what will fail at
apply; places nested by the LegendKeeper hierarchy; and a guide that says all of it shortly.

All of it was built and tested on fixtures and the mock only. No live bridge, LegendKeeper, Google Drive or other live
system was called. Nothing was flipped: the wiki stays a shadow until the owner decides.

## Decisions

1. **Live checks, once per revision, in its transaction.** After a revision's operations, before it commits, the
   checks run (`src/wiki/checks/live.ts`); a preview, which rolls back, shows what they would find. Only **integrity**
   refuses (a reference to something missing or deleted, or a deleted thing still referred to). Facts that do not fit
   their type's fields or value kinds, and dates the calendar cannot hold, the store already refuses as each record is
   written (7a, enforced at write). The rest **find**: **life spans** (a fact or event outside its subject's existence,
   judged as the as-of rule does: certainly, possibly with the reason, or unresolved), **prose against facts** (high
   precision only: a sentence about an entity beside a closed-vocabulary value — naming culture, species, life state —
   that none of its facts has held, or a name it did not hold at a date the sentence gives) and **deductions** (a
   necessary deduction whose sources changed). A revision with findings stays `applied`; one with none becomes
   `verified`. The import (author `importer`) is unchecked. Wiki migration 0008.

2. **Findings are records, and dismissal is remembered.** A finding is open, resolved (a later revision put it right:
   it is re-judged whenever a revision touches what it names) or dismissed. Only the owner dismisses, with a reason, on
   the Review page; the same finding is never raised again. Dismissing changes no record of the wiki, so it is allowed
   in the live wiki during the shadow period. `wiki_findings` lists them by entity, kind or revision, for a scheduled
   agent to work through.

3. **Identity copies, rebuilt.** (Superseded by [ADR 0116](0116-w3b1-identity-copy-findings-from-positive-evidence.md):
   findings from positive evidence only.) A relationship page's copy of a participant's naming culture, surname and given name
   is compared with the participant's own (`src/wiki/import/identity-copies.ts`): placeholder lead-ins stay
   placeholders, deferrals ("separately owned", "unestablished" …) agree with anything, time qualifiers compare with
   every value held, parts are attributed to the participant they name, values compare item by item with no stemming
   or containment. On the Arkona-shaped fixture this gives 11 findings against the ten or so expected: Soraya ×5
   (Emine, Kamigawa Miyuki, Kulu Menkhet, Raiko-no-Ichibane, Zayn), Kulu Menkhet's "divine person", Zayn ×2, Nesrin,
   Al-Mansur XII and Nahla; Ophelia & Trazgonar is a deferral, so it agrees.

4. **Every named thing is its own entity.** Each proper name in prose a revision adds or changes must be a mention or
   be resolved in the same revision (`resolve_name`): linked to an entity, a new stub (an entity with no prose of its
   own yet), or not an entity, with the reason, remembered for the wiki. A revision with a name still open is refused
   with the candidates. The names finder (`src/wiki/checks/names.ts`) finds a capitalised run that does not begin its
   sentence (leading common words set aside), any name in the wiki's dictionary wherever it stands, and a run after a
   title; the setting's particles (al-, bint, -no- …) and regnal numbers belong to a name; month and weekday names,
   acronyms and the words of mentions are never names. **False positives, measured**: 0% on the W1 fixture world (1,213
   blocks); 1 in 49 (2%, "December") on Arkona-shaped prose, none missed; with an empty dictionary 2.1%, 2 of 48 missed
   (4.2%). A new entity whose name is within a short edit distance of an existing one is refused (`NEAR_DUPLICATE`)
   unless it says `distinct: true`; the same check catches a name created earlier in the same draft. `wiki_search`
   marks stubs and takes `stubs: false` to leave them out.

5. **Questions on the dashboard; an answer can become a ruling.** The Wiki questions page lists every kind of
   question (an agent's, a revert's overlap, a date a calendar change could not keep, an unresolved fact's) with its
   sides and records. The owner answers in their own words and may say the answer settles canon; it then becomes a
   ruling scoped to the question's records, in one revision by the owner, and reverting it opens the question again.
   In the live wiki during the shadow period answers are refused (they are revisions). `wiki_open_questions` returns
   the answers and the rulings they became.

6. **Fold-in: an entity that was only ever a page of another.** `fold_entity` (and `wiki_merge` with
   `as: "documents"`) moves the folded entity's documents and the facts they own, redirects every reference (keeping
   the words written), link, tag, question and ruling scope to the target, and leaves its uid and addresses
   redirecting there — but adds none of its names to the target's. Each document takes the folded entity's
   **distinguishing title**: its name less the target's (whole words, at the start or the end, any of the target's
   names, longest first; edge words such as "of", "the", "&" trimmed), falling back to the old name; one document takes
   the title, several take "title: document name", a clash falls back to the old name. It depends on no order. A fact
   that would refer to the target itself after the fold (Devlet controlled_by Devlet) is retracted; one whose property
   is not a field of the target's type is refused with the list (retract it or recast it earlier in the revision). A
   person with lives is merged, never folded. Revertible like any revision. The six Devlet-i Aliyye-i Mehraniye pages
   fold in as "Census and Territorial Records" and so on; "Canthan Culture - Foundations & Identity" folds into Canthan.

7. **Renaming a document; deleting an entity.** `wiki_rename` renames a document as well as an entity
   (`update_document`). `wiki_delete` (and `delete_entity`) removes an entity with no documents and nothing referring
   to it (mentions, facts, links, questions, rulings, lives); with `redirect` its references, links and questions go to
   that entity and its uid redirects there. Revertible; reverting brings it back with its uid.

8. **Drafts that work for agents.** An operation is checked when it is added (field names, value kinds, local refs):
   the draft is tried out in a rolled-back transaction and nothing is added if one would fail, with its number and the
   reason. Operations can be removed or replaced by number (refused if a later one uses a ref it made). Uids are
   assigned when an operation is added, so the uids a preview shows are the ones apply makes. The high-level tools
   return the local refs of what they create in the draft, and later calls name them by ref (`$desert`) or by name
   (`wiki_rehome` sees an entity `wiki_create` made earlier in the draft). `wiki_revision show` lists a draft's
   operations in words; a preview adds what depends on the change, `housekeeping` as true or false, and the uids it will
   make. A conflict reads the same in preview and apply, with the block's current text. A merge or fold-in reads
   "folds X into Y; X's uid will redirect to Y". A revert's result says what it restored; one that cannot proceed
   because a later revision changed the same records names that revision, and `wiki_revert` with `together` reverts
   both in one transaction, newest first.

9. **Containment for places, from the LegendKeeper hierarchy.** At import, a place with no `contained_in` of its own
   is contained in the continent, realmship, realm or other place whose index page it sits under, directly or through
   that page's "… Regions" or "… Settlements & Locations" folder. The facts are undated and noted as from the hierarchy;
   control and sovereignty are never derived. The import report counts them. `IMPORT_VERSION` is `w3b-1`, so the owner
   rebuilds the live wiki to get them.

10. **`WIKI_MODE`: shadow or primary.** A bootstrap setting (needs a restart), default `shadow`. In **primary** the
    shadow sync stops; the import refuses unless `--rebuild` with `--confirm-rebuild <wiki slug>` (the owner's
    confirmation); the live wiki takes writes and write tools default to it; LegendKeeper's repository content tools
    (page, document, resource, fact and infobox writes and reads, the Arkona creators, the raw `lk_api_*` tools) are
    withdrawn from the MCP server, and its instructions point to `wiki_guide`. The first start in primary records
    `primary_since`. **Going back**: if no revision has been made since (a test edit and its revert cancel out), set
    `WIKI_MODE=shadow` and restart; otherwise restore the wiki backup taken before the switch (`restore.sh --wiki`) and
    then the setting. `npm run wiki:switchover` checks readiness (completeness, shadow comparison, a fresh wiki backup
    and its off-site copy, images) and says what is still to do; the runbook is
    [runbook-wiki-switch-over.md](../runbook-wiki-switch-over.md). The owner decides when.

11. **A short guide.** `wiki_guide` answers by topic — finding, markdown, names, revisions, operations, structure,
    canon, findings, workstreams, enrichment, trial — each a paragraph: find by any name as of a date; read before you
    write, then edit by block or section; resolve names; fold-in versus merge versus rehome (Devlet: fold; Kulu
    Menkhet: merge); creating an entity and moving documents into it in one revision with `$` refs; containment as
    `contained_in` and linking mentions after a split; `wiki_impact` before a merge or fold-in; on a conflict re-read
    and redo (nothing was applied); reverting a revert is safe; the canon statuses (established, necessary deduction,
    explicitly unresolved); workstreams as the hand-off; and the enrichment order (Mehrana and Yue Bailu first, drawing
    out named figures as stubs, then the backlog document's grouping fixes).

## Budgets (p95, the fixture world at three times Arkona's size; CI multiplies by 2)

| Operation                                                                             | Budget       | Measured p95                            |
| ------------------------------------------------------------------------------------- | ------------ | --------------------------------------- |
| A one-block edit applied with all the live checks (a new name resolved, a dated fact) | under 300 ms | 41 ms (the checks 34 ms of it at p50)   |
| The checks on a revision across 50 entities (previewed in words, applied)             | under 5 s    | 564 ms (the checks about 150 ms at p50) |

They are in `test/wiki/perf/w3b.perf.ts`, in the `perf` job; each also reports the checks' own share (the same kind of
revision through a connection with the checks off). Measured on the development container, multiplier 1. The W3a
budgets still hold with the checks on (one-block edit 49 ms, 50 entities 512 ms, merge 95 ms, round trip 166 ms); the
W3a merge's untimed set-up now says `distinct: true`, since its entities' names are near each other by design.

## Consequences

- One new setting, `WIKI_MODE` (bootstrap). One wiki migration, 0008 (findings, their revisions and dismissals, name
  decisions, `wikis.primary_since`, `questions.ruling_id`). `IMPORT_VERSION` `w3b-1`: the owner rebuilds the live wiki.
- Thirteen write tools (`wiki_delete` is new); `wiki_findings` makes the read tools eight.
- A latent W3a fault is fixed: a merge repointed questions and ruling scope by item id across kinds (an entity and a
  fact with the same id); it now matches the kind.
- The wiki can now be the source of truth; whether and when is the owner's decision.

## Amendment, 15 December 2026 (W4c): the held names

The owner's fix. The prose check's "a name not held then" compared the words only with the entity's `name` facts. Once
enrichment dated names, it flagged every "Bailu" after 3A 90, when her name became "Yue Bailu", though "Bailu" is her
given name, held from 3A 67 with no end, and part of the name she held.

- **What counts as held.** Words count as held at the date if, at that date, they equal a name, alias, given name or
  surname the entity holds (its person and lives), or are a whole-word part of a name it holds ("Bailu" or "Yue" within
  "Yue Bailu"; "Mehrana" within "Mehrana al-Khalid"), possessives aside ("Bailu’s"). A fact possibly held at the date
  counts, as before (`heldAt`, `src/wiki/checks/live.ts`).
- **What gets flagged.** Only words that equal a name held at another time and match nothing held at the date.
  "Alvina" in 3A 91 is still caught; so is "Bailu" in 3A 30, before she took the name. The finding's wording and key
  are unchanged.
- **Existing findings.** At start (`src/wiki/checks/held-names.ts`), the open findings of this kind are checked again
  under the rule, on the live wiki when it is attached and on a trial when it is opened; those no longer found are
  resolved, never dismissed (closed by no revision, with the reason "Checked again when the rule changed"), so the same
  words raise the finding again if they stop being held. It reads only those findings' blocks, so it runs at every
  start and finds nothing to do once they are current. The live count is logged at start ("“a name not held then”
  findings checked again", with `checked` and `resolved`). The imported fixture world has none of these findings (the
  import doesn't date names), so there is no fixture count.
- No migration, no setting, no re-import.
