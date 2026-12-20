# Arkona product review · December 2026

## Summary

**Put the evidence where the owner makes the decision.** An answered question can show named records. The same question, while the owner is deciding it, can show a row of internal ids. Review can say there are more findings, then send the owner to an agent to see them. Both are cheap to fix with data the dashboard already has access to.

**Spend the agent’s calls on judgement.** The biggest avoidable repeat work I found is in the new search for missing facts. Filling the very gap that put someone on the list can lose the agent’s place. Make that pass resumable and show which life needs attention. Give an agent about to ask a question the same history the owner can now search.

**Give the owner a reason to open Arkona on a quiet day.** Start with a portrait, a voice and a turning point for each life, side by side. Then let the reader follow a relationship through a change of allegiance, or see a conquered city keep its sovereign. The setting already has much of the evidence for these views.

I traced the dashboard, admin routes, MCP handlers and storage on [main at 3dc116f](https://github.com/Airwolf1221/LK-Bridge/tree/3dc116f5a4e102808cc1e25b590816e6c7d2c303). This is a code review. I used no live data or services from the wiki and did not time a browser session. Examples below are hypothetical, and call savings are counts for those examples. No usage data establishes that a feature is unused.

I read [the plan](../PLAN.md) in light of [the wiki stages](../PLAN-v4.md), [the decisions](../adr/) and [the changelog](../CHANGELOG.md). In particular, the wiki is primary, W7a has already removed the old jobs and Review, and the code includes question history from PR #212 even though the changelog opens with Workstreams. Live refresh, passage links, the life switcher, dated maps, timeline lanes, art queues and the enrichment checklist all count as existing features.

Within each section the strongest return for effort comes first. **Small** means a local change using an existing query or component. **Medium** means a new query, interaction or tool contract across layers. **Large** means a new way to navigate several kinds of evidence. Decision notes distinguish additions from proposed amendments. None of these proposals changes canon by itself.

## 1. The owner’s workflow

### P-01 · Name the records before asking for a ruling — Small

**Friction.** An owner deciding which of two lives held an office sees the agent’s context, the offered answers and “about” followed by ids. To check the account independently they may have to copy an id, search and return to the draft. Names and links arrive in the answered table, too late for that decision.

**Design.** Under the question put “About · the office · the second life · the appointment”, each a named link where available. Let the owner open it in another tab. Show deleted records as plain text, keep unmatched ids copyable and leave the answer box in place. Preserve the separate, unticked choice to settle the whole unresolved point.

**Build and decision.** In [service.ts](../../src/wiki/service.ts) the records query runs only for answered rows. Reuse it for the visible open page and share the answered row’s link rendering with the open card in [wiki-questions.tsx](../../ui/src/pages/wiki-questions.tsx). Extend ADR 0156. Keep ADRs 0127 and 0133 on points and partial answers.

### P-02 · Let the owner reach finding 51 — Small

**Friction.** Review pages revisions independently of findings. Its open list stops at 50 and explicitly directs the owner to `wiki_findings` for the rest. “Different events” also stops at one page. An agent can fetch the older occasion, but only the owner can reopen it.

**Design.** Give each list its own “51–75 of 75 · Previous · Next” and kind filter where applicable. Keep the revision list still. After the last dismissal on a page, move to the nearest populated page and announce the new count. Preserve an unfinished reason during live updates.

**Build and decision.** [Review](../../ui/src/pages/wiki-review.tsx) sends only a limit for each list. [The route](../../src/admin/routes/wiki.ts) already accepts offset, kind, state and `different`. Borrow the two independent pagers from Questions. Extend ADRs 0126 and 0144 without changing dismissal or reopening rights.

### P-03 · Show what happened last night on Overview — Medium

**Friction.** A quiet Review could mean a clean sweep, an interrupted run or no run. The owner depends on the agent’s report to tell which. A count of revisions cannot tell them how many pages went unread.

**Design.** Below the four existing Wiki counts show “Last sweep · 18 of 20 handed out were reviewed · 13 clean · 3 fixed · 1 asked · 1 left”. Expand each outcome to its pages, changes, questions or findings. Distinguish “No run recorded”, “Last activity …” and “Finished with 2 unreviewed”. A cap is a ceiling, never a measure of the whole wiki.

**Build and decision.** Extract the latest-outcome-per-entity read from [Sweeps.summary](../../src/wiki/sweep.ts) into a read-only query for [WikiCard](../../ui/src/pages/overview.tsx). Calling summary itself sets `finished_at` and could release work another agent still holds. Propose amending ADR 0121’s agent-only report, keeping its no-new-page choice and ADR 0128’s hold.

## 2. The agents’ workflow

### P-04 · Keep a place in a shrinking search — Medium

**Friction.** Ask `wiki_search` for two characters missing a field. A and B come back, with B as the cursor. A has no safe evidence. Fill B and ask for the next page. [listOfType](../../src/wiki/service.ts) filters first, then looks up B. When B disappears, `findIndex` returns −1 and adding one starts the list at zero. A comes back. A catch-up agent may keep investigating the same unresolved cases.

**Design.** Return an optional continuation carrying the last sort name and uid, bound to the wiki and filters. Seek strictly beyond that pair using the same case-insensitive name ordering and uid tie-break. Keep the existing uid input for older clients. Give an explicit restart message for an unusable cursor. Explain that renames can move rows across the boundary. A later pass picks up earlier additions.

**Build and decision.** Extend [wiki_search](../../src/mcp/tools/wiki.ts) and the type listing from PR #210. Apply the boundary before fetching stub details, preserving the overall total and stub filter. Keep ADR 0152’s descriptions. Test that C follows B even after B leaves the set, and that equal names neither skip nor repeat. This saves the repeat inspection of A on that pass.

### P-05 · Return the missing lives with the search hit — Small

**Friction.** A life-level search deliberately lists a person once. An agent planning work across ten people cannot tell which lives triggered the result without opening up to ten entity records. A missing field may be a perfectly deliberate gap.

**Design.** With `missing`, offer `showGaps`. A hit might say “Residence · lives 2 and 4” with stable life ids and names. For a person-level field return the person once. Label the test precisely as “no unretracted entry without an end date”. A dated former address can exist. This is a queue for investigation, never permission to add a residence.

**Build and decision.** Batch the matching subjects for just the returned page using the existing life predicate in [service.ts](../../src/wiki/service.ts) and field level from [schema-guide.ts](../../src/wiki/schema-guide.ts). Extend PR #210 and ADR 0146. Leave historical truth to `wiki_as_of`. This saves planning reads only, as a writer still needs the evidence.

### P-06 · Check earlier answers while reading an entity — Medium

**Friction.** [wiki_entity](../../src/mcp/tools/wiki.ts) filters open questions by direct id, selected facts and points. A question naming only a passage can escape that test. Earlier answers may be discoverable through points, but a general search for the owner’s past decisions takes another `wiki_open_questions` call. A new agent may ask again.

**Design.** Offer `questions: "related"` on the entity read. Return open matches and up to three recent answers with the matched life or passage, question id, short quotation, ruling if any and carry-out state. Say how many remain and provide the exact history filter. Keep a comparable question about a different life visibly separate. Never treat a similar answer as authority to settle a new point.

**Build and decision.** Reuse migration 0040’s `question_entities` and [question filters](../../src/wiki/question-filter.ts) for the subject and its lives. Deduplicate by question id. Extend ADR 0156’s shared lookup, preserving ADR 0127. For five subjects whose relevant answers fit, five entity reads replace five reads plus five history lookups. Leave the default payload small.

## 3. Seeing the setting

### P-07 · Read a person across lives — Medium

**Friction.** The life switcher answers “Which life am I reading?” and the timeline already divides lives. A reader wondering “When did she stop trusting her brother?” must remember the earlier portrait, temperament and relationship while switching between documents, lives and dates.

**Design.** Put “Compare lives” beside the switcher. In recorded order, each row opens with a period-appropriate approved portrait or a name alone, the lived name, lifespan and life description. Below it put a short, verbatim passage from a personality section where one is clearly identified, then dated relationship phases and a link to the events between them. Selecting a phase opens its source. Keep person-wide material once above the rows. Stack the rows on a phone.

A reader might see “shared command” in one life and “estranged” in the next. Leave the gap visible. A battle between those dates is an invitation to read, never an inferred explanation.

**Build and decision.** Combine the life list, descriptions and `relationshipsTab` in [reader.ts](../../src/wiki/reader.ts) with [timeline lanes](../../src/wiki/timeline-lanes.ts) and [passage links](../../ui/src/reader/entity.tsx). Fetch a compact comparison on demand. Read phases across the selected lives, since a present-day query alone loses ended ties. Keep prose labelled “as written”. Extend ADRs 0151–0154 within the one person page, with no empty tab or generated biography.

### P-08 · A wardrobe for a culture — Medium

**Friction.** An owner illustrating a procession can filter the Gallery by outfit or subject. It takes several visits to see how people of the same culture dress across periods, or whether the only example is one person’s ceremonial coat.

**Design.** From a culture open “Dress and adornment”. Start with approved references by period, grouped by outfit, with a wearer count and a full-length crop-free view. A caption says why each image appears, for example “depicts this culture” or “worn by a member”. Keep undated pieces apart. Let the reader compare two garments and follow a sleeve detail back to the image and wearer. Alternatives and mood pieces remain in a separately labelled drawer.

**Build and decision.** Join [gallery-page.ts](../../src/wiki/gallery-page.ts) and [outfits.ts](../../src/wiki/outfits.ts) to the reader’s cultural belonging facet. The facet can be text. Require an unambiguous match, show its basis and omit uncertain joins. Check dated membership against the depicted period, deduplicate group portraits and never infer membership from a name. Extend ADRs 0133–0134. Approval of a portrait establishes no general rule about a culture.

### P-09 · Follow one relationship outwards — Medium

**Friction.** The owner can read participants and phases on a page. Following kinship and political loyalties through the same people at a particular date means reopening the same handful of pages and remembering which role belonged to which life.

**Design.** On Relationships, choose “Around this person”. Put the current life in the centre, relationships as labelled junctions and participants around them. Expand one other person at a time, keeping the first in view. Let the reader isolate recorded family ties or display all roles. Changing the date updates phase labels. Give possible ties a dotted line and a written reason. Offer the same paths as keyboard-navigable sentences.

**Build and decision.** Batch one further hop of [relationshipsTab](../../src/wiki/reader.ts) using [asof.ts](../../src/wiki/asof.ts). Cap large groups behind “Show remaining participants”. Keep relationship ids so a council with six members never becomes fifteen friendships. Extend ADRs 0104 and 0119. Do not infer parentage, reciprocity or continuity between lives.

### P-10 · Compare a polity before and after an event — Large

**Friction.** The map already has a date slider, control fills, sovereignty outlines and hatched claims. The owner drawing a border after a treaty must remember the old outline, check the place facts and find the treaty’s participants elsewhere. A change of garrison can look like a transfer of sovereignty.

**Design.** Pick a polity and pin a starting date. Move to a second date on the same map. Toggle the two at identical zoom and position. A list beside the drawing says, for example, “Port · controller changed · sovereign unchanged · claim uncertain”. Select the port to see events between the dates with explicit place and participant facts, including the lives involved. Show participants as recorded in the event, never as proof of physical presence. Put unlocated events in a separate list.

**Build and decision.** Use two settled reads from [maps/read.ts](../../src/wiki/maps/read.ts), [the viewer](../../ui/src/reader/map-viewer.tsx), [event facts](../../src/wiki/event-facts.ts) and the existing timeline. Compare place ids, not pixel areas. Load the second answer on release to protect the slider’s frame budget. Label missing coverage and contested facts separately. Extend ADRs 0140, 0142 and 0143. Keep facts authoritative, drawing manual and containment distinct from control, sovereignty and claims.

## 4. Trust

### P-11 · Flag an answer whose supporting revision was reverted — Medium

**Friction.** “Carried out” tells the owner what the agent recorded at the time. [Answers.outcome](../../src/wiki/answers.ts) retrieves the cited revision ids. Review separately knows what was reverted. The owner has to follow each link to discover that a fix may have been undone.

**Design.** Beside the answer show “Carried out · 1 of 2 cited revisions later reverted”. Expand to the original change, the revert and any overlap question. Offer the existing owner action to set it back with a reason. Include the warning in agent history. A subsequent correction or a partial revert may have left the right wording in place, so never reopen automatically.

**Build and decision.** Join `answer_outcome_revisions` to the single and grouped revert logic in [review.ts](../../src/wiki/review.ts) for the current answer only. Test a grouped revert, a replacement answer and a reset. Extend ADRs 0144 and 0156, preserving the recorded outcome and reset history.

### P-12 · Credit only the version a sweep saw — Medium

**Friction.** An agent receives a page at revision A. Another writer changes its allegiance at B. The first agent reports “clean”. [Sweeps.record](../../src/wiki/sweep.ts) reads `LAST_REV` at record time, so B can be credited as reviewed and lose changed-first priority even though the agent never saw it.

**Design.** Store the revision handed out with the run and entity. If a later change intervenes, return “Changed during review” with a link to the changes. Keep the agent’s note and any valid fixes. Put the unread change back among the changed pages. Allow the agent’s own declared fixes through only if they account for every intervening change. An unknown baseline stays visibly unverified.

**Build and decision.** `next` already supplies a revision. Extend `sweep_handed` and check the interval atomically in `record`, including life and passage changes. Propose an ADR amending 0121’s record-time rule. Retain ADR 0128’s hold and the nightly cap. Verify with two interleaved writers and a control case where the sweep alone edits the page.

### P-13 · Make the last change in a large revision inspectable — Medium

**Friction.** [reviewDetail](../../src/wiki/review.ts) collapses changes and takes the first 400. A count explains the omission, but the owner cannot tell whether change 401 corrected punctuation or removed a sovereign before marking the revision reviewed.

**Design.** Keep the fast first view. Replace “and 37 more changes” with “Show remaining 37” and a jump to facts. Keep the revision id and reviewed state fixed as the owner reads. Preserve the full before and after for each passage. State clearly that Mark reviewed covers the entire revision.

**Build and decision.** Page the stable collapsed sequence into [ItemDetail](../../ui/src/pages/wiki-review.tsx), preserving document grouping across boundaries. Test a changed fact in position 401 and multiple edits to one passage. Amend ADR 0126’s first-400 display rule. Leave group marking, confirmation and Revert intact.

## 5. What to remove

### P-14 · Retire controls for work that cannot run — Small

**Friction.** The owner can still configure a tree sweep or the lifetime of staged images. A switch that appears to schedule work invites a later hunt for a result that will never arrive.

**Design.** Remove the obsolete inputs from Projects. Preserve their stored values when saving an unrelated setting. If an old value is present, a single read-only disclosure can explain which settings were retired. Keep active project identity, access and backup controls.

**Build and decision.** Start with `treeSweepEnabled`, `assetRefreshEnabled` and `imageStagingMaxDays` in [project settings](../../src/projects/settings.ts) and [Projects](../../ui/src/pages/projects.tsx). Verify remaining readers and round-trip a saved configuration before hiding each. ADR 0145 W7a.5 already lists the dead settings. Propose bringing their visual retirement forward from W7b, leaving storage removal until W6 is settled.

### P-15 · Take frozen request budgets off the daily route — Small

**Friction.** “Request Budgets” sounds relevant to an owner rationing AI calls. The gauges concern LegendKeeper traffic. Even an idle project gets a budget card, and a jobs queue label survives the job engine.

**Design.** For a frozen primary project, remove the budget card and Limits navigation entry. Keep one understated link from Projects to the existing diagnostics for anyone checking historical traffic. Preserve security, backup and genuine service warnings. Never present request counts as remaining model allowance.

**Build and decision.** Gate the card and its live subscription in [Overview](../../ui/src/pages/overview.tsx) and the link in [app.tsx](../../ui/src/app.tsx). Keep the route working for bookmarks. Propose narrowing PLAN §8 and ADR 0135’s navigation for primary mode. ADR 0145 already schedules full retirement after W6. Keep the governor and key checks until that decision.

## The five I’d build first

1. **P-01 · Named evidence on open questions.** Improve the moment when only the owner can decide. Most of the rendering and data already exist.
2. **P-02 · All findings within reach.** Remove a hard stop on an owner-only action with a route that already pages.
3. **P-04 · Stable enrichment searches.** Stop repeated work before expanding what each search returns. A three-person fixture can prove the fix.
4. **P-07 · Lives side by side.** Give the owner something worth opening even with an empty inbox. Start with two lives, their own words and one relationship before building a wider web.
5. **P-12 · Review the version actually seen.** Make coverage credible before putting it on Overview. A changed allegiance deserves another look even on a night reported as clean.
