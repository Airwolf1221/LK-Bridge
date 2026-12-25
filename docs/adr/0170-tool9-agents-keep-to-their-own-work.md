# ADR 0170 — TOOL-9: agents can't undo or end each other's work, and can recover their own

**Accepted, from the owner's decision of 24 December 2026** on the December audit of the agents' tools (findings T-12,
T-14 and T-17), brief #342. Amends collections ([ADR 0124](0124-w4c3-collections.md)), the nightly sweeps
([ADR 0121](0121-w4b2-primary-and-nightly-sweeps.md), [ADR 0128](0128-w4d1-data-fidelity-and-integrity.md)), drafts
(W3a, [ADR 0113](0113-w3a-agents-write-the-wiki-through-revisions.md)) and enrichment
([ADR 0160](0160-enrichment.md)). One migration (0057), no start-up pass, no new setting.

## Context

- `wiki_collection` read a collection's current version itself and passed it on, so its own check could never fail.
  One agent made a list, another added the Ward, and the first sent its older list plus Thornbury: “adds Thornbury;
  takes out Ward”. ADR 0124 promised that an older version is refused.
- One agent called `summary` on another's sweep and closed it with two pages unreviewed. One added to another's draft,
  then abandoned it. Neither was refused. A draft's contributions were recorded (`mixed_authorship`, FB-120) but not
  limited.
- After a chat is shortened, an agent could get back a page's or check's token but not what it was given with it, could
  not find its sweep run at all (its pages then wait six hours and the run never ends), and could find a draft only
  through a workstream. Two chats on one connection share its handouts with nothing to tell them apart.

## Decisions

1. **A whole list, a query or a delete names the version read.** `wiki_collection change` with `list`, `query` or
   `delete` needs `version` (from `list` or `read`); without it the change is refused, and on an older one it is refused
   as `CONFLICT` with `changedSince`: the version read and now, the revisions since, and for a list the entities put in
   and taken out since (and the title or kind it had). `add`, `remove`, a title and a description need none: they can't
   lose anyone's entry. The owner's editor already sent the version it read.
2. **A sweep run is its connection's.** A run keeps the principal id and author label of the connection that began it
   (migration 0057). Only that connection, or the owner, hands out more on it (`next` with `run`), records in it or
   summarises it while it is open; another is refused (`ANOTHER_CONNECTION`) with whose it is and what to do instead.
   Reading what it handed out (`handed`) and reading a finished run's report again stay open to anyone. Runs from before
   0057 have no connection and are used as before.
3. **A draft is its connection's.** Only the connection that holds a draft, or the owner, may add to it (with
   `wiki_revision add` or any write tool's `revision`), take an operation out or put others in, apply it or abandon it.
   Anyone may `show` and `preview` it, in a shared workstream or not. The holder is the creator
   (`revisions.creator_principal`, which never changes) until a takeover.
4. **A stale draft can be taken over, by saying so.** When the holder's connection was removed (its id is a tombstone),
   or the draft has gone a day untouched by its holder, another connection may carry it on with `takeOver: true`; the
   new holder and its touch time are kept in `draft_holds`, and each takeover in `draft_takeovers` (from, by, when, why),
   which `wiki_revision show` gives as `takenOver`. The taker's contributions mark the revision's mixed authorship as
   before. Drafts with no creator recorded are used by anyone, as before.
5. **What a shortened chat lost can be recovered.**
   - `wiki_enrichment recover` lists, in brief, each page and check handout with when it was given and (a page's)
     workstream, and this connection's open sweep runs; `workstream` narrows it to one workstream's handouts, and
     `handout` gives one in full: a page as `next` gave it (reasons, the attempt to resume, checklist changes), a check
     as `checks` gave it (the change to compare).
   - `wiki_sweep handed` without a run lists this connection's open runs (when begun and last active, what each handed
     out and has not recorded, and whether it still holds those pages).
   - `wiki_revision show` without a revision lists the drafts this connection holds.
6. **One page's enrichment status.** `wiki_enrichment status` with `entity` says whether that page is enriched, due,
   waiting or in progress, with its reasons, why in words and its last attempt.

## Consequences

- `bridge_info` announces `wiki_collection version` and `wiki_revision takeOver` as the newest options (stage TOOL-9).
- An agent that relied on finishing another's draft or run is refused, and told to take over a stale draft or start its
  own. The tool descriptions keep within their 900-character first line.
