# ADR 0154 — R3.1 Live entity pages

**Status** Proposed, 20 December 2026. Extends [the wiki design](../design/W-wiki.md), [the reader](0151-r1-a-reader-thats-easier-to-use.md) and [the owner's controls](0152-r2-the-owners-controls-and-small-pages.md).

## The owner's wishes

On 18 December 2026 the owner asked for “basically as much live updating capability as possible. When ANYTHING is done on the wiki, if I'm on the page where it happens, I want to see it change live, without a reload.” The reason was “LK did this for most things (not all), and it was REALLY useful.”

On 19 December the owner added “I would also like to see headers actually serve as textual anchors; if I've clicked on a header in the TOC to page to it and then refresh, I want to be sent back to where I was. Ideally, I'd also like that to work based on where I've scrolled (if I've scrolled to an event on the timeline, I'd like to return to around there when I refresh, and likewise if I scroll down to read a specific section of the page).”

## Decisions

1. Extend the existing replayable `wiki` event. Its optional `scope` carries permanent ids and type keys only. The history writers collect both sides of a change during apply and Revert. A preview stays silent. Listeners run in microtasks after the synchronous write, in order and with failures isolated. Without listeners, apply skips collection.
2. The schema lives in `src/wiki/scope-types.ts`. `entities` includes document owners, while `pages` identifies the pages whose header, lives, sidebar or tabs may have changed. A passage edit alone can therefore refresh just the document. `owned`, `facts`, `depictions` and `features` pair their owner's id with the affected id. Inserted, moved, changed and deleted blocks pair a document with a passage. A move between documents names both. `gone` pairs an id with the survivor or null. A rename keeps its uid and the reader gets the new address from the refreshed page. Each list becomes `many` after 500 distinct entries. Other lists keep their precision.
3. Only mounted views request updates. A page reads its structured answer and an open document reads the existing rendered HTML. The reader reconciles the latter by permanent block id, keeping unchanged nodes. This preserves the server's escaping and rendering of mentions, embedded facts and grouped blocks. A changed container can be replaced as a unit. The brief glow respects reduced motion. Existing conditional saves and draft recovery still decide what can be saved. The editor keeps the version it opened and shows incoming changes separately.
4. Keep the stream's existing replay protocol. Coalesce in the reader after 65 ms and cap each view at one refresh per second. Pause and hidden tabs hold invalidations. A fresh stream epoch invalidates all visible resources. A locally saved revision cancels its own pending echo. The pause preference uses the reader's guarded browser storage. A browser without storage can still pause.
5. Keep block ids for editor and passage links. A heading contains a link whose fragment comes from the normalised heading text, with suffixes for clashes. Scroll samples save a block, pixel offset and heading in the current history entry at most twice a second, with a final flush on leaving. Each open entity also remembers its tabs in memory. Restore the block first, then the fragment, then the top. User input cancels a pending return. Native scroll anchoring, explicit correction during a patch and resize observation cover late content. A fragment alone is sufficient for a link shared with another reader.
6. R3.2 covers the other surfaces, including timeline and map positions, live gallery contents, Review, Questions and Findings lists, feedback, Types, collections, wiki-level documents and search. An entity's generated tabs can appear or disappear in R3.1.

## Feedback and names

Date a matching undated name in place, preserving the fact id and evidence. Bound an unknown start by the name's own end when displaying it. A known name or name part can end at a possessive. The parts check skips explicit absences. “The former name” and an institution's retirement can be in-world history. Keep the archive and supersession checks, and require retirement wording to identify design material. Preserve the C1.1 list as an earlier generation for existing settings.

**Owner’s decision of 20 December 2026.** A name fact may carry `nameKind`. The owner sets it in the names panel and agents use `wiki_set_facts` or `wiki_rename`. Leave existing names unclassified. Omission preserves a classification on edit and null clears it. Never infer one from spelling, role or date. Check personal and unclassified dated names against the given name and surname certainly held on the same day in that life. For a person without lives use that person’s own facts. Skip regnal names, titles and assumed identities (`regnal`, `title` and `assumed`). Aliases and retrospective names keep their existing roles.

A tool fix may settle a sweep finding without changing canon. Keep its reason and a null closing revision and expose `resolvedWithoutRevision`. Supplied revisions still undergo validation. A role-only change in Review shows the previous and new role.

## Deployment

Deploy the dashboard and bridge together. Older unscoped revision events still invalidate the reader. The event can grow with the number of affected kinds and each kind's own cap. No new setting, database migration or once-only start-up pass is required. The new clean-up phrase generation takes effect through the existing layered settings.

## FB-093 amendment of 20 December

An entity's own unresolved points go with it. Ordinary and plain-text deletion withdraw each point in the deletion revision and preserve its previous state for Revert. Preview, the applied change list and Review each identify the point and quote its words at withdrawal. An open point on a different entity citing a live fact or passage still needs attention. Impact and the owner's preview identify the affected points by uid. The check uses structured references. An unrelated point, a withdrawn point and a passing mention in its wording do not hold up deletion. A redirect retains the existing transfer of points to the survivor.

## R3.2 amendment of 20 December

Extend the same stream, queue and pause preference to the rest of the reader and to Review, Questions and the feedback log. Only a mounted view listens. It owns its reconnect read so an epoch change cannot bypass pause or trigger a second fetch. The dashboard badge asks for a count. The full Review list uses the existing revision index to find the entities each row touches.

- A change to an event can bring it into the Chronology even if the previous result did not contain it. Named lanes watch their members and facts. A saved search can gain a new member, so it also watches changes that could affect membership. The same distinction applies to collections.
- Keep the nearest visible item and its offset in the history entry, with a second item in case the first disappears. A virtual list uses estimated positions to mount the item and corrects the offset as its neighbours are measured. User input stops the return. Keep list filters with the entry and keep a map's transform by map id. Never put a draft in the address or history.
- Keep a question or feedback entry with an unfinished answer or note mounted even if another session takes it out of the open list. Count new ids across the sections of a list. Review decisions emit a scoped notification after a successful change.
- A running art import can announce a change of phase or count once a second. Only the progress display reads it. Publish the images together when the batch commits so that a reader cannot see half a revision. Keep the selected image by id when the gallery changes.
- Browse and search retain their order until the owner refreshes. Read fresh names, addresses and descriptions for the affected results by permanent id. A chip offers to rerun the query. Types, guide and governance documents, image details and maps read their affected resources in place.

The optional scope gains `events`, `reviews` and `progress`. They use the existing limit of 500 ids. A map change also identifies its old and new places. There is no migration, start-up pass or new setting. Deploy the UI and server together.

## FB-090 amendment of 20 December

A draft that creates the short description says “writes the description of” and names the entity. A subsequent edit says “changes the description of” and retains the prose diff in Review. The flag on creation and the stored document kind distinguish this from an ordinary tab that the owner has called “Description”.

### R3.2 follow-up of 20 December

- Browse, including a list filtered by type, Search and collection members keep each name and description together across column breaks.
- FB-095 allows `edit_point` to correct settled wording. The settlement and its revision stand. Revert of the correction restores the previous wording. Only open points can be narrowed or settled. The reader and `wiki_entity` expose `recordedIn` and, where applicable, `narrowedIn`, `settledIn` and `withdrawnIn`. Review links open the corresponding revisions.
- FB-096 separates cultural belonging (`culture`) from the naming customs a life follows (`naming_culture`, one culture entity at a time). For a given life and date the prose check uses naming culture where present and falls back to belonging. Agents and the nightly sweep move individual facts only with evidence from canon.
- Wiki migration `0038_name_kinds_and_points.sql` adds nullable `facts.name_kind` and `points.narrowed_rev`, fills earlier narrowings from applied revisions and indexes withdrawals in the reversible journal.
- FB-097 runs `r32-recheck-name-parts` once. It logs `wiki upgrade: rechecked open name findings and closed stale ones` with `checked`, `closed` and `revisions`. Only stale open findings close, in one revertible revision per affected wiki.
- `r32-naming-culture` logs `wiki upgrade: seeded the naming culture field on character lives` with `seeded`, `had`, `skipped` and `revisions`. The type edit is revertible and moves no facts. Both passes record completion even when no revision was needed.

## Amendment of 20 December 2026 — Following sources and returning (P-07)

Owner approval, 20 December 2026

> Where a finding proposes changing an ADR, the owner has approved it (20 December 2026)

Keep `compare=lives` and the Relationships view’s `around=1` in the reader address so Back returns to the
view after following a source. Use the existing live queue while mounted. The comparison watches the person,
their lives, prose, depictions and relationships. The relationship view also watches the named participants,
including the expanded record. Pause and reconnect follow the existing reader rules.
