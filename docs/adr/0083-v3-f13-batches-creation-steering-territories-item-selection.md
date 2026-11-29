# ADR 0083: v3 F13: `arkona_create_owner` in batches, creation steered to the pack's tools, `arkona_create_territory`, and agents choosing a plan's items

- Status: **Proposed** (v3 F13, 28 November 2026, after R4). Built and tested against the mock LegendKeeper only;
  nothing in this session touched a live system (no LegendKeeper, no bridge connector, no dashboard, no sandbox run).
  The sandbox check (`f13-batch`) is opt-in and the owner runs it. Where the brief was silent the choice is marked
  **chosen**.
- Why (the owner, 28 November 2026): agents bypass the pack. A ChatGPT agent used `create_many_resources` to make several
  owners when `arkona_create_owner` was right, skipping homes by role, the Reference Type vocabulary, templated names,
  required fields, Dependencies and the Core upgrade; it was the only way to make several owners in one call. Another
  built a continent (Valdrath) with `lk_api_write createResourceFromTemplate` calls: every page at LegendKeeper's default
  place (the continent's index last, not alphabetical), no Conflicts index, no Territory entry. And since F12
  ([ADR 0081](0081-v3-f12-direct-writes-review-safety-net.md)) a multi-item plan runs whole at scope `write`, so no one
  picks which items run: the agent has to, and the tools must let it.
- Builds on [ADR 0052](0052-arkona-pack-owners-relationships-art-and-the-brief.md) (the owner planner), [ADR 0058](0058-v3-f3d-renames-selective-approval-resume.md)
  (items, the step filter, resume), [ADR 0059](0059-v3-f3e-splits.md), [ADR 0079](0079-v3-f6b-navigation-and-subject-indexes.md)
  (T11's order, the `[NAV]` template), [ADR 0080](0080-v3-f6c-territories-nations-and-subindexes.md) (territories,
  nations, role bindings) and ADR 0081.
- One new setting, `PACK_CREATE_OWNER_BATCH_MAX` (default 25, 1 to 100; group MCP tools, applies now). No migration, no
  pack seed.

## C1: `arkona_create_owner` in batches

1. **The form.** `owners: [ … ]`, at most `PACK_CREATE_OWNER_BATCH_MAX` (refused whole beyond it, before any read:
   `BATCH_TOO_LARGE`). Each entry takes exactly the single form's fields (the schema shares them), plus `key`,
   `homeKey`, `dependencyKeys` and `relatedKeys`. The single form stays as it is; the two are never mixed
   (`INVALID_PARAMS`).
2. **Keys.** `key` defaults to `owner1`, `owner2`, … by position (**chosen**). `homeKey` names the entry whose page is the
   home: the subindex that entry makes, else the nation index it makes (`promoteNation`), else its own page (the race
   roster: a race on its racial group) (**chosen**: an owner page is never a home otherwise, so these are the pages an
   entry can make that are homes). A Working entry's page is never a home (`HOME_KEY_WORKING`). `dependencyKeys` and
   `relatedKeys` name entries whose owner pages are Dependencies and Related Sources (**chosen**: the brief's "Dependency
   or Related Source, using `key`" needs a field; a Dependency must be authoritative, as the single form's).
3. **Validation first, nothing written until the whole batch passes.** Keys first, with no read (`DUPLICATE_KEY`,
   `UNKNOWN_KEY`, `SELF_REFERENCE`, `HOME_REQUIRED`, `HOME_KEY_CYCLE`). Then every entry is planned by the single form's
   planner (`planOwner`), all its checks included; the refusals of every entry come back together, each with `entry`,
   `key` and a message starting `owners[i] (key):`.
4. **Dependency order; one plan.** Entries are planned in `homeKey` order (Kahn's, stable by position). Each entry's
   planner sees the pages earlier entries plan as **virtual tree nodes** (an overlay of the home tree; a promoted nation's
   index also as a Nation entry once the type is seeded), so its home, nation and subindex are found and checked by
   exactly the single form's rules; a virtual parent then becomes the page's item. Links by key need no order: every
   owner page's id is minted first, and the job writes every page before any page's facts (`factsLast`, **chosen**: a
   link may name a page made later in the job).
5. **Shared side effects made once.** A second entry promoting the same nation is homed in the first's new index
   (its own `promoteNation` dropped); a second entry naming the same subindex is homed in it. The made index's drafted
   text lists every owner and subindex the batch files there. Owners filed directly in one existing index get ONE
   routing change to it (**chosen**: two changes to one document would conflict on If-Match).
6. **How it runs.** At `write` one package job (the single form's job builder: placed, filled, read back; resumable as a
   package; Revert covers the whole job); at `propose` one proposal whose items are the package's (one per page, an owner's
   labelled with its key; **chosen**: the package itemiser's per-page items, so a shared index is its own item the owners
   need). The result's `owners` lists each owner with its `home`, `placement` (level and why) and `name`.
7. **Cost**, measured on the mock (`test/f13/owner-batch-propose.test.ts`), Authoritative owners in an existing index,
   planning and job together: 5 owners about 73 reads and 65 writes; 25 owners about 333 reads and 325 writes.

## C2 and C2b: creation steered to the pack's tools

1. **The rule** (`src/packs/steer-create.ts`, pure). On a project with an approved pack that has owner types, a create is
   classified before anything is sent:
   - a `[BSRC]` or `[BWRK]` page outside Narratives whose template is one an owner type uses, or whose Reference Type is
     in an owner type's category: `USE_ARKONA_CREATE_OWNER` (the Reference Type's category picks the type first, else the
     template's first type);
   - a character's page (a character template, or the Character category): `USE_ARKONA_CREATE_CHARACTER`;
   - an index directly in a continents or (surviving) Realmships parent, in a `<Territory> Polities` index or in a Divine
     Realm category, and a Continent or Realmship Reference: `USE_ARKONA_CREATE_TERRITORY`;
   - any other index, from the low-level tools only: `USE_CREATE_INDEX`.
2. **The tools.** `create_resource`, `create_many_resources` and (the owner's follow-up of 29 November 2026) the generic
   `create_character`, whose every call is a character's (`USE_ARKONA_CREATE_CHARACTER`, its ready-made
   `arkona_create_character` call; `plainCreate` the exception) (C2); `createResource`, `createResourceFromTemplate` and
   (**chosen**, the obvious way round) `createManyResources`' items through `lk_api_write` and `lk_api_batch` (C2b; a
   batch is refused whole, nothing queued). A territory index made with `create_many_resources` stays allowed with its
   other index items (**chosen**: the brief keeps existing index items working); its Reference does not.
3. **The ready-made call.** Every refusal carries `suggestion`, the call to switch to: an `owners` entry (type, name,
   descriptor, home, status, Reference Type, Scope, Temporal Scope, links as given) or one batch for every refused owner
   of a `create_many_resources` call; `missing` lists what it still needs (the text; any required fact not given).
4. **Allowed.** Pages under Narratives; `create_many_resources`' index items; anything with `plainCreate: { reason }`
   (per page, per item, per call), the reason on the job's title and journal and so on its Review card.
5. **Ordered places for the low-level creates still allowed** (C2b). The bridge sets `after` or `before` the correct
   neighbour in the create itself (**chosen** over a re-placing move: the same job, one write fewer), worked out over the
   siblings as the batch leaves them (T11, or the narrative order); a create without an id gets a minted one so a later
   create can follow it. Off a pack project nothing changes.

## C4: `arkona_create_territory`

1. **One package plan** (`src/packs/engine/territory.ts`), run by the shared job builder: every page in its ordered place,
   placed by `planCreateJob` like every package.
2. **Continent, Realmship.** `[INDEX] <Name>` in the continents (or surviving Realmships) parent; its Reference through
   the owner planner (type Place, `Continent Reference` / `Realmship Reference`, the role word as descriptor: `<Name> -
Continent`; Scope and Temporal Scope required), homed in the new index by the batch view's `homeAllowed` (**chosen**:
   the territory's own index is not one of Place's homes, and an override would warn); the required categories
   (`requiredTerritoryCategories`: eight, Conflicts inside Historical Events) as `[NAV] <Name> <Category>` from the
   "[NAV] AI Navigation" template; the Territory entry and every category bound as its role (a `bridge.record` step each,
   after the creates). The brief's "nine pages": the governance's list gives ten (the index, the Reference and eight
   categories); the list is followed (**chosen**).
3. **Nation.** `[INDEX] <Nation>` in its territory's Polities (bound, else by name); its Polity Reference, or an existing
   compact Polity Reference moved in (its Polities routing line repointed; a canonical change at `propose`, as
   `promoteNation`'s); the Nation entry (its parent the Territory, `shortName`); optional `subindexes` by nation role,
   `[NAV] <Short or Name> <Role>`, bound.
4. **Divine Realm.** `[INDEX] <Realm>` in its category; its Divine Realm Reference; its Divine Realm entry; no category
   template.
5. **The registry record** (`taxonomy_entry`) now takes any structural kind and a short name; a territory or Divine Realm
   needs no parent entry. A type not seeded records no entry, and the result says so.
6. **Refusals.** `TERRITORY_EXISTS` (a duplicate name, under its parent or among territories), `REALMSHIP_LOST`,
   `NATION_NOT_IN_POLITIES`, `TERRITORY_REQUIRED`, `CATEGORY_REQUIRED`, and the Reference's own (Scope, Temporal Scope).
7. **Repair.** `repair: true` on an existing one makes only what is missing (its Reference, its categories, its entry, the
   role bindings of existing categories by name) and re-places its pages: a new `place` change (one `moveResource` after
   every create, each page after its sorted predecessor). Its own index is moved only when it is not in its slot, never
   another territory's page (**chosen**: the fewest-moves rule could move a neighbour instead); its pages among theirs
   take the fewest moves.
8. **Revert removes the whole territory**: the pages as for any job, and (new) once a revert has succeeded, the registry
   entries and role bindings the reverted job recorded are taken out where their index is gone
   (`revertRegistryRecords`, audited `registry.revert`). This holds for every package's records (a promoted nation's
   entry too).
9. **Cost**, on the mock: a new continent, planning and job, about 71 reads and 31 writes.

## C3: agents choose what a multi-item plan executes

1. **Inventory.** Item selection: `arkona_rename` (pages, facts, aliases, routing lines, chronology rows, art, token,
   restatements), `arkona_split_owner` (destination by destination), `arkona_create_owner` (both forms),
   `arkona_create_character`, `arkona_retag_apply` (which gains a dry run). Already the agent's own list:
   `arkona_identity_reconcile` (`items`), `arkona_promote_from_chapter` (its candidates), `arkona_add_character_art`
   (`groups`). One renumbering whose items all need each other: `arkona_chapter_insert`, `arkona_chapter_move`. One
   finding a call: `arkona_appraisal_fix`. The owner's: the consistency fix ("Pick the right value") and the automation.
2. **Stable ids** (`src/jobs/selection.ts`). An item id holding a page id the plan mints (`page:k3x9…`) would differ
   between two dry runs; every minted id is replaced by a token from that page's name (`page:new:moravia-continent`),
   translated back before the steps are chosen (**chosen** over changing every itemiser's ids).
3. **`planVersion`**: a digest of the items (ids, kinds, labels, pages, diffs, dependencies) and of the state planned on
   (every If-Match version, every state hash a step checks), minted ids replaced.
4. **Selection.** `only` or `exclude` (never both), with `planVersion` (`PLAN_VERSION_REQUIRED`). A changed plan:
   `PLAN_CHANGED` with the new items and version, nothing run. `ITEM_UNKNOWN` names an unknown id. `only` without an
   item a chosen one needs: `ITEM_NEEDS`, naming it. `exclude` closes the selection: the dependants go too, and the
   result's `leftOut` lists them with why. `NOTHING_SELECTED` when nothing is left. The kept steps are exactly F3d's
   partial approval's (`filterSteps`: chains, anchors and read-backs re-mapped).
5. **Review-only stays review-only**: never items, never executed.
6. **Recording the choice.** `leftOut` travels with the request (ProposalExtras): the job's title says "left out by the
   agent: n items"; the Review card lists them; a rename's record keeps them and its `report` shows `leftOutByAgent` with
   the follow-up call (`from`: the old name, a dry run) that plans what is left. At `propose` only the chosen items are
   proposed, and the owner still approves item by item.
7. **A split that retires its source runs whole** (`SELECTION_WITH_RETIRE`, **chosen**: a left-out destination keeps its
   sections in the source, which retiring would archive).
8. **Guidance.** Each tool's description: dry run first, then `only` or `exclude` with the `planVersion`; one guide line
   in "How to decide" (bring a choice that matters to the owner first).

## C5: the narrative check no longer holds the event loop

1. **The case.** The owner's live narrative-f4c run of 28 November 2026: step N5 (a snapshot of a throwaway story of
   about 109 KiB, `arkona_chapter_check`, then the audit's narrative findings) blocked the event loop twice for about 4 s
   (lagMs 3,978 and 3,993; heap 210 to 260 MB). R4 B12 had already sliced the audit.
2. **Found** with a profile on the mock (`test/narrative/scale.test.ts`: a 13-page story, two chapters of 106 KiB
   together naming a dozen characters, 800 characters in the tree as Arkona has 778): the chapter check's own passes over
   every character, in one stretch: each character's names matched against the whole chapter, the map of every
   character's owner (one registry walk each, through the tree's queries), and the character scan
   (`currentCharacters`); and, inside the as-of reading it calls, every listed character answered at once. The snapshot
   and the audit stayed within B12's bound.
3. **Sliced as B12 slices** (a turn about every 20 ms, `Slicer`; no change to results): `currentCharacters` is now steps
   (`currentCharacterSteps`, one a page; `currentCharactersSliced` for async callers: the chapter check and the
   consistency world); the chapter check takes a turn in its per-character and per-sentence loops, builds its owners'
   map in slices and resolves each page's owner once (a memo: the same answers); `asOf` answers one character a slice.
4. **Figures** (the development machine, the same story): the chapter check's longest stretch 1.35 s before (1.23 to
   1.52 s over the runs), 0.21 to 0.27 s after; the snapshot 0.18 to 0.28 s and the audit 0.19 to 0.31 s, before and
   after. The test, in the serial timing project beside B12's, bounds every stretch at 500 ms and a request made meanwhile
   within the watchdog's threshold. The live watchdog's log is the owner's to check after deploy.

## C7: `wrong_kcy` fixes every row the check flags

[ADR 0078 amendment 1](0078-v3-f10-chronology-repair.md#amendment-1-29-november-2026-v3-f13-c7-wrong_kcy-fixes-every-row-the-check-flags):
one decision (`kcyTargetOf`) for the finding and the fix (a plain date of any precision, a certain qualified reading by
its years; never an open bound or an unclear cell), and the KCY cell's words kept (only its number replaced).

## Guidance

"How to decide" gains two lines (on Arkona: owners from `arkona_create_owner`, one or many; characters from
`arkona_create_character`; territories, nations and realms from `arkona_create_territory`; indexes from `create_index`;
narrative pages from `create_resource`; and choosing items), within its cap. The creation section, the owners section,
the territories section, renames and splits gain their parts; `create_many_resources`' description starts with the rule.

## Tests

`test/f13/`: `owner-batch` (five owners, two in a nation index made once, one job, read back, Revert; links by key and one
routing write; a shared subindex and `homeKey`; refusals together; keys and a cycle; the cap), `owner-batch-propose`
(one proposal, an item per owner; the cost), `steer` (the classification, pure), `steer-contract` (`create_many_resources`
refused then the suggested batch; index items allowed; `plainCreate` on Review; the low-level refusals; ordered places),
`territory` (a continent in one job, alphabetical, its entry and roles, Revert removing them; Valdrath repaired; a
Realmship's plan; a nation with a compact Reference; a Divine Realm; the refusals; propose), `selection` (pure: stable ids,
`planVersion`, `PLAN_CHANGED`, `only` and `exclude`, dependants), `selection-rename` (`exclude` of two restatements and a
chronology row, Review, the report and its follow-up), `selection-split` (`only` one destination; retire refused);
`test/narrative/scale.test.ts` (C5, the timing project). The
sandbox check `f13-batch` (opt-in, the owner's).

## Deferred

- `arkona_add_character_art` and `arkona_create_relationship` take no `only`/`exclude` (the agent passes exactly the groups,
  or one page).
- A territory's `aliases` go on its Reference, not its index (**chosen**).
- `arkona_promote_from_chapter`'s new pages (F4c E7) are made by `create_resource` as designed, carrying the chapter as
  their `plainCreate` reason (shown on Review) (**chosen**: the steering would refuse them); routing them through
  `arkona_create_owner` is a follow-up.
