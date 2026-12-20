# Engineering review · December 2026

## Summary

**Protect later edits first.** I reproduced a revert that silently replaced a newer edit and another that cleared a replacement answer. An agent can then close work against an answer it never read. These are particularly costly on Arkona, where the owner may answer questions while an agent works through a list fetched hours earlier.

**The best return for a small change is at the boundaries between calls.** Remove signed attachment URLs from feedback, keep enrichment cursors valid when an agent fills a gap, and check the evidence for completed work. A partial SQLite index also cut one five-entity sweep selection from 68 to 22 ms. For quota, the larger wins are in the replies. A single sweep entity took 53,023 JSON characters and a workstream with 300 revisions took 63,463.

The findings below are ordered by likely impact for the effort involved. Silent loss and exposure weigh more than latency. The five changes at the end are the first batch I would schedule. Proposals that would change a recorded decision need an ADR before implementation.

### Scope and evidence

I reviewed the server and dashboard against `docs/PLAN.md` and the ADRs. Line references are to `33e737c` on `main`. The final update from `3dc116f` added only the product review. I traced the paths from MCP and admin routes through wiki storage, review, files and background work, and from dashboard requests through caching, live updates and rendering. For security I also inspected authentication, session and owner checks, scope gates, SQL construction, remote image handling, archive limits and logging. I found no basis here to claim an authentication bypass. In particular, `src/admin/guard.ts:90–134` checks the session, fetch site, origin and CSRF token as appropriate. Background requests use the non-renewing session lookup in `src/auth/owner.ts:376–396`. The logger in `src/server.ts:165–168,207–224` strips query strings and redacts credential headers. E-02 concerns a separate path for structured feedback. These are code observations only.

- **Confirmed** means I reproduced the stated result at the named layer, or directly verified a static property such as tool metadata. I distinguish observations from possible consequences. No production data, bridge, connector, external export, real credentials or remote image requests were used.
- I ran the repository TypeScript under Node 24.22.3 on disposable copies of `test/fixtures/wiki-worlds/fixture.sqlite.gz` with the missing migrations (0029 and 0035–0040). With dependencies absent, I used `node:sqlite` (SQLite 3.54.1) and savepoints in place of `better-sqlite3` transactions. A local loader resolved TypeScript imports and stubbed unavailable dependencies including Zod, the SDK and image codecs. These probes check service behaviour and SQL. They do not exercise schema enforcement, transport, native decoding or browser rendering. UI probes used controlled promises and synthetic responses.
- Performance figures are warm local medians, one warm-up then 11 calls unless specified, with WAL, a 64 MiB SQLite cache and temporary tables in memory. I used `EXPLAIN QUERY PLAN` on the captured SQL with its bindings. Comparisons use temporary indexes or alternative queries on the same data. They estimate relative cost on this machine. Payload sizes are lengths of serialised service results before MCP wrapping, in characters.
- The scale fixture adds 1,400 characters, 2,600 events and 40,000 text facts distributed evenly across those 4,000 records. History and exceptional inputs are specified per finding. I did not run the whole suite. `npm run check:quick` could not start because `tsx` was absent.

## Findings

### E-01 · Reverting an earlier edit silently overwrites later work

**Confirmed · Effort medium · Fix risk high** because existing journals must still support reverting a revert.

**Where** — `src/wiki/revisions.ts:2521–2530,2584–2594,5516–5592,5690–5697` and `src/wiki/review.ts:310–318`.

**Evidence and impact** — Record a point with text `base`. Edit it to `first` in A and `second` in B. Revert A alone. The stored text became `base`, with empty `restored` and `questions` arrays. In a separate sequence, answer `yes` in A, revert A, answer `no`, then revert A again. The new answer became null. Versioned rows go through an overlap check. The side-effect journal replays inverse statements by row identity, even if the value has changed. Review still offers Revert for an applied or verified revision. The owner can lose a later decision without a review question.

**Fix** — Keep ADR 0113’s reverse replay. For mutable rows, record the expected values after the edit and condition the undo on those values inside the transaction. Skip an already restored value and surface other differences as overlaps. Treat old entries whose state cannot be established conservatively. Extract this check and its journal tests from the 5,994-line revision module as one unit. Test both sequences above and undoing the undo.

### E-02 · A signed attachment URL survives feedback redaction

**Confirmed in local storage and rendered Markdown · Effort small · Fix risk low** if the filter retains harmless file references and diagnostic fields.

**Where** — `src/mcp/tools/wiki-art.ts:129–137`, `src/admin/redact.ts:8–31,45–58`, `src/wiki/feedback.ts:238–250,315–330,1251–1275` and `src/wiki/feedback-export.ts:57–72`.

**Evidence and impact** — I filed a synthetic `Feedback.report` with `did.tool` set to `wiki_image` and `did.args.file.download_url` set to `https://example.invalid/image?sig=SYNTHETIC_ONLY` alongside a dummy file ID. The entry was accepted. `entryMarkdown(exportLog(...).open[0])` still contained the marker. The feedback path can persist and redistribute a temporary download capability despite ADR 0149’s rule for attachment URLs. I did not export anything or establish that any real URL has leaked.

**Fix** — Redact the entire URL by normalised key, including `download_url`, before storage. Cover signed query values in copied diagnostics too. Apply the filter again when rendering older reports and check stored entries locally for the affected shape. Add a sentinel test across both boundaries, including inspection of the stored JSON.

### E-03 · Finishing an enrichment page can restart the search

**Confirmed · Effort small · Fix risk low** if cursors keep their existing UID format and name ordering.

**Where** — `src/wiki/service.ts:1588–1621`, `src/mcp/tools/wiki.ts:530–572` and `test/wiki/w5a-feedback.test.ts:236–242`.

**Evidence and impact** — Create four undated events named `aaa` through `aad`. List events missing `date`, two at a time. The first page returned `aaa, aab` and the second `aac, aad`. Set a date on `aab`. The same continuation now returned `aaa, aac`. Filtering removes the cursor row before `findIndex`, so adding one to −1 selects the start. An agent can repeatedly pay to inspect the same hard cases. A static two-page test misses the normal edit between pages.

**Fix** — Resolve the cursor’s wiki-scoped name and UID independently of the missing-fact filter. Seek past that pair using the same `NOCASE` ordering and UID tie-break. For an unusable anchor return an explicit restart instruction. Test mutation between calls and equal names.

### E-04 · An answer can serve as evidence of its own implementation

**Confirmed · Effort small · Fix risk low** if the check identifies the answering revision explicitly.

**Where** — `src/wiki/answers.ts:133–185,198–224,281–290,367–377` and `src/mcp/tools/wiki.ts:703–751`. See ADR 0144, decisions on marking and the citation pass.

**Evidence and impact** — Open a question, answer `red`, then immediately pass the returned answer revision as the sole revision to `markAnswer` with `outcome: carried_out`. It returned `carried_out` with that revision. No follow-up edit existed. The time check excludes earlier revisions but cannot establish that a cited revision is separate from the answer. The task disappears from the agent’s outstanding list.

**Fix** — Share the citation pass’s exclusion of the answering operation with manual marking. Reject it with a message asking for the subsequent edit, or a reason for `nothing_to_change` if canon already agrees. Simply rejecting equal milliseconds could reject two genuine edits.

### E-05 · A stale agent can mark a replacement answer complete

**Confirmed for marking · Effort medium · Fix risk medium** because existing callers need a transition to a versioned request.

**Where** — `src/wiki/answers.ts:133–185,235–253`, `src/wiki/service.ts:2254`, `src/mcp/tools/wiki.ts:703–751`, `src/admin/routes/wiki.ts:287–294` and `ui/src/pages/wiki-questions.tsx:160–166`.

**Evidence and impact** — Read the owner’s answer `red`. Revert it and answer `blue` at a different timestamp. Submit the old agent’s `nothing_to_change` with reason `already red`. The current answer was blue and the outcome now said it was already red. Recording the current timestamp on the outcome protects old stored marks, but gives a stale request the identity of the new answer. A similar race on owner reset is unconfirmed.

**Fix** — Return an answer version with the list and require it on mark. Prefer the answering revision, or use the existing `answeredAt` with a tie-break. Compare inside the write transaction and return the changed answer on conflict so the agent can reconsider it in one call. Include the expected decision identity on owner reset.

### E-06 · Draft creation order gives the wrong order for a grouped revert

**Confirmed for grouped revert · Effort medium · Fix risk high** because ordering is shared by history and change tracking.

**Where** — `src/wiki/revisions.ts:1066–1104,1557–1560,1927–1941,1990–1992`, `src/wiki/review.ts:253–256` and `src/wiki/sweep.ts:45–52,133–134`.

**Evidence and impact** — Open empty draft A. Apply B changing the fixture paragraph “Mehrana’s pages.” to “one”. Only then add an edit to A changing that block to “two” and apply A. `revertTogether([A,B])` processed B first, raised an overlap and left “one”. Both edits being undone were in the group. A received the smaller ID when opened. Sorting by that ID puts the writes in the wrong order. Ordering Review by ID and taking the maximum ID for sweep changes share the same assumption. A missed sweep from that cause is unconfirmed.

**Fix** — Assign a monotonic application sequence in the apply transaction. Replay the group in descending application order and use that sequence for changed-since comparisons. Preserve revision UIDs. For existing history use application time and recorded change order where available, flagging ambiguous ties. Test a draft spanning another writer’s commit and two commits in the same millisecond.

### E-07 · Sweep reports can change after close and cite work that never happened

**Confirmed · Effort small · Fix risk low** if retries of a completed request return the saved result.

**Where** — `src/wiki/sweep.ts:144–149,243–259,292–297,317–351` and `src/mcp/tools/wiki-sweep.ts:25–38,55–64`.

**Evidence and impact** — Hand out one entity, record it clean and call `summary`. Then record `asked` for the same run with the nonexistent `q_0000000000000000`. A second summary changed from one clean to one asked. Separately, `fixed` accepted an empty draft and set its `sweep` flag to 1. The guard on `next` does not cover `record`. A delayed retry or invented reference can change the owner’s nightly report and the attribution in Review.

**Fix** — Check run state, same-wiki question existence and applied fix revisions before creating findings or changing attribution. Commit the checks and writes together. Keep the existing last-record semantics within an open run. Tell callers of a closed run to read its summary.

### E-08 · Failed sweep reads consume the cap and hold unseen entities

**Confirmed by fault injection · Effort small · Fix risk low** provided selection and reservation remain atomic.

**Where** — `src/wiki/sweep.ts:33–38,119–130,144–185`.

**Evidence and impact** — Start a run with cap five and request two. Force `svc.document` to throw on the first read, then restore it. The run already showed two handed out, with entity IDs 3 and 5. Retrying returned 6 and 7. A single unreadable document can cost the whole batch. Other active runs leave those unreviewed records alone for up to six hours after the last activity.

**Fix** — Complete the synchronous response construction and handout updates inside a short transaction that rolls back on exceptions. Test the counter, reservations and next successful selection after a forced read error. A response lost after commit is a separate case that would need an explicit resume operation.

### E-09 · Life-specific prose is invisible to nightly review

**Confirmed · Effort medium · Fix risk medium** because adding every life’s prose indiscriminately would increase reply size.

**Where** — `src/wiki/sweep.ts:40–52,119–134,163–194,272–285` and `src/wiki/service.ts:979–982,1046–1052`.

**Evidence and impact** — For person 1 in the fixture, create document “Another” on life 2 and insert a paragraph. The document’s `updated_rev` became 30. Evaluating `LAST_REV` for the person before and after returned 21 both times. The person’s documents remained Character Core, Biography and Index. Lives are excluded as independent queue entries. The query follows life facts but stops at the person for documents and blocks. A life-only change loses priority and the agent receives no pointer to that prose.

**Fix** — Include indexed lookups for documents and blocks owned by lives, retaining deleted rows for change detection. Include the life UID and a bounded excerpt or continuation for each live document. Test a life-only block edit and deletion against the changed-first queue. Keep one review per person.

### E-10 · Two MCP tools advertise writes as read-only

**Confirmed in provider metadata · Effort small · Fix risk medium** because clients may prompt more often and read-only users still need list access.

**Where** — `src/mcp/tools/wiki.ts:703–756,788–856`, `src/mcp/tools/define.ts:13–19`, `src/mcp/server.ts:63–69,84–86,198–231` and `test/wiki/tools.test.ts:35–53`.

**Evidence and impact** — I instantiated `wikiTools` in primary mode offline. `wiki_open_questions` and `wiki_findings` both returned `readOnlyHint: true` and `idempotentHint: true` and both titles say “read-only”. Their `mark` and `resolve` actions persist decisions. A client relying on hints may skip a confirmation or retry a mutation. The handlers separately reject read scope and accept write or propose scope. I found no grant of write access through the hint.

**Fix** — Describe the default list and the action that changes state in each title or first sentence. Give mixed providers conservative annotations while retaining read access to listing. Test advertised capabilities alongside the scope matrix, including a denied write through a read grant.

### E-11 · A reader refresh can repopulate the cache with stale content

**Confirmed with deferred fetch · Effort medium · Fix risk medium** because request sharing and cancellation save real work.

**Where** — `ui/src/reader/cache.ts:59–69,82–114,135–155` and `ui/src/api.ts:141–166`.

**Evidence and impact** — Call `prefetch([path])`, hold the response, call `dropReaderCache()`, then prefetch the same document again. Resolve the original request with version 1. There was one fetch and `cached(path)` returned version 1. A new subscriber with a fresh cache generation joined the old GET keyed only by path. The owner can see superseded prose immediately after an edit notification.

**Fix** — Include the reader generation in the in-flight sharing key or detach invalidated requests from new subscribers. Keep sharing within one generation. Test both completion orders, including a still-mounted consumer of the earlier request.

### E-12 · Concurrent uploads lose a manifest entry and imports can start twice

**Confirmed at the file and batch boundaries · Effort medium · Fix risk medium** around cancellation, cleanup and interrupted writes.

**Where** — `src/wiki/images/art-import.ts:263–323,355–373,574–606`, `src/admin/routes/wiki-gallery.ts:203–242` and `ui/src/reader/gallery.tsx:1396–1409`.

**Evidence and impact** — Receive an initial file. Start two more `receive` calls for the same upload, hold both streams until they have read the manifest, then release them in turn with distinct nine-byte test headers. Both reported success at sequence 1 with two files. Only the last addition remained in the manifest. Separately, hold entry gathering, start the same upload twice and count `image_batches`. Both starts succeeded and two rows were running. The busy check precedes an asynchronous read. The dashboard normally sends files serially, which reduces exposure. Overlapping requests can still lose an acknowledged file or duplicate work. No image decoding was involved.

**Fix** — Serialise manifest updates per upload, reserve unique filenames, recheck aggregate limits and replace the manifest atomically. Check and reserve the batch in one database transaction after asynchronous preparation. Test overlapping receives, double start and cleanup after a failed write.

### E-13 · One large block defeats the sweep budget, while the description is missing

**Confirmed · Effort medium · Fix risk medium** because continuation must preserve every character and block UID.

**Where** — `src/wiki/sweep.ts:30–32,144–224`, `src/wiki/service.ts:979–982`, `src/mcp/tools/shape.ts:142–152` and `src/mcp/tools/wiki.ts:911–961`.

**Evidence and impact** — Add a document containing one 50,000-character paragraph. `next({cap:1})` returned 50,028 characters of Markdown for it, no `nextBlock` and 53,023 characters of JSON overall. The 6,000-character check only triggers after the first block. It counts source text per document before Markdown expansion. The service also reads every matching fact before slicing to 80. In a separate run, a description containing “a musician.” was present in `entity().description` and absent from the handout. An agent may spend most of its context on one paragraph and still need another call to establish whether the description exists.

**Fix** — Include a short description or explicit absence. Reuse the character and table-row continuations from the existing `wiki_read` pager. Budget the rendered batch and return a document and block pointer for omitted content. Preserve `wiki_read` access to the complete text. Bound fact selection in SQL and count overflow separately if needed. Test a huge first block and many short documents together.

### E-14 · Completed runs slow every new sweep selection

**Confirmed on the scale fixture · Effort small · Fix risk low** with one additional small index to maintain.

**Where** — `src/wiki/sweep.ts:116–136` and `src/wiki/migrations/0012_w4b2_sweeps.sql:21–27`.

**Evidence and impact** — Add 100 finished runs with 100 handouts and reviews each. Start one fresh run and time the captured `WITH cand` selection with limit five before `ANALYZE`. The correlated hold check considered past runs for each candidate. Two independent warm trials gave the following medians.

| Hold lookup in EXPLAIN QUERY PLAN                          |  Trial 1 |  Trial 2 |
| ---------------------------------------------------------- | -------: | -------: |
| `SEARCH o USING INDEX sweep_runs_wiki (wiki_id=?)`         | 68.13 ms | 88.44 ms |
| `SEARCH o USING INDEX active_run (wiki_id=? AND <expr>>?)` | 22.29 ms | 40.40 ms |

Both plans still used a temporary B-tree for ordering. The improvement comes from reducing the work to check outstanding holds. This synchronous query runs once per batch on the same process serving the dashboard.

**Fix** — Add the measured partial expression index in a new migration and compare plans with deployment statistics and several concurrent runs. Keep the existing historical lookup index.

```sql
CREATE INDEX active_run ON sweep_runs(wiki_id, COALESCE(active_at, started_at))
WHERE finished_at IS NULL;
```

### E-15 · A page of 50 events checks 2,604 for stub status

**Confirmed · Effort small · Fix risk low** on the unfiltered path. Filtering by stub status needs separate handling.

**Where** — `src/wiki/service.ts:1560–1569,1608–1621`.

**Evidence and impact** — On the scale fixture after `ANALYZE`, `listOfType` with type `event` and limit 50 evaluated `isStub` for all 2,604 events before slicing. Median time was 35.95 ms. Keeping the ordered select, slicing first, running 50 stub checks and fetching short descriptions took 3.75 ms. I compared the 50 UIDs in order. This experiment covers the query and projection only. I did not compare complete formatted replies. The wasted lookups recur on every page.

**Fix** — When stub status does not determine membership, compute it only for the page. When it does, express the same predicate in SQL before paging. Keep total counts, cursor semantics and ordering under test with mixed stub and non-stub rows.

### E-16 · Workstream updates send the entire history back to the agent

**Confirmed for the shared view · Effort medium · Fix risk medium** for clients reading the current response shape.

**Where** — `src/wiki/workstreams.ts:189–233` and `src/mcp/tools/wiki-write.ts:1298–1325`.

**Evidence and impact** — Attach 300 verified revisions with 100-character summaries to a workstream without other activity. `workstreamView` produced 63,463 JSON characters. Keeping the same object with ten revisions produced 2,383. The `decide`, `retire`, `close` and `reopen` handlers all return that full view. An agent making several decisions pays repeatedly for unrelated history. The ten-row comparison measures serialised size only. Compact acknowledgements alone would be a small change.

**Fix** — Acknowledge mutations with the workstream, state, changed decision ID and summary. Offer counts and a cursor for recent revisions in `show`, with the limit applied in SQL. Preserve ADR 0155’s stable decision IDs, attribution and access to retired decisions. Keep the dashboard’s detailed view independent.

### E-17 · The chronology invites a second date for an already dated event

**Confirmed in the data and render condition · Effort small · Fix risk low** if it changes presentation only.

**Where** — `src/wiki/timeline.ts:418–420,1337–1344,1399–1429`, `ui/src/reader/timeline-list.tsx:872–893` and `test/wiki/calendar-forms.test.ts:94–120`.

**Evidence and impact** — Set an event’s date to an unknown date exclusively after year 628. `asOf` for 629 returned a date fact, “after 1A 628”, with truth `possibly`. The all-events timeline returned an undated item with no fact UID and the reason “it has no date that can be placed”. The UI offers “Add its date” when that UID is missing. This can encourage a contradictory second fact. The open bound itself is legitimate and does not determine a position.

**Fix** — Keep such events unplaced. Return their date fact references and wording and offer edit or inspect. Reserve “Add its date” for a genuine absence. Test unknown, one-sided, conflicting and absent dates across both views.

### E-18 · The timeline reports more undated events than callers can reach

**Confirmed counts and paging · Effort medium · Fix risk medium** for stable reading positions. Browser paint cost is unmeasured.

**Where** — `src/wiki/timeline.ts:50–58,1412–1429,1784–1792`, `src/mcp/tools/wiki-timeline.ts:170–196` and `ui/src/reader/timeline-list.tsx:158–174,374,423,459–461,872–893`.

**Evidence and impact** — Add 1,100 undated events to the date fixture above. The all-events row counted 1,103. List mode returned 1,000 and the MCP read returned 50 while saying “1103 undated items are listed under their rows, never placed.” The marks offset does not advance the undated slice. An agent cannot finish the list through that continuation. The reader maps up to 1,000 items to list elements in one go and omits the remaining count.

**Fix** — Report shown and total separately. Add a stable continuation per undated row, independent of mark paging. Render a small initial page and append on request while preserving row keys and scroll anchors. Test that concatenated pages cover each UID exactly once.

### E-19 · Proposal for ADR 0144 — count every target of a grouped revert

**Confirmed existing decision · Effort small · Fix risk medium** because changing the rule affects historical evidence.

**Where** — `docs/adr/0144-w5b3-one-finding-per-occasion-and-answers-carried-out.md:249–252`, `src/wiki/answers.ts:198–224,281–290`, `src/wiki/service.ts:3069–3088` and `src/wiki/revisions.ts:901–909,1959–1966`.

**Evidence and impact** — After an answer, apply U then V, undo them together and mark the answer carried out citing U alone. The mark succeeded. V was the primary `reverts` target and U was recorded in `revert_targets`. ADR 0144 explicitly preserves this result. Review already recognises both targets, so the owner and the agent can get different accounts of the same work. Sweep finding resolution contains the same single-target predicate, which I did not exercise separately.

**Proposal** — Amend the decision for future evidence checks. Share the indexed union in `REVERTED_BY_SQL` with both IDs bound, including in any future citation pass. Specify the treatment of a reverted revert. Flag existing questionable outcomes for inspection without replaying the completed migration or silently reopening the owner’s decisions.

### E-20 · Proposal for ADR 0121 — distinguish reviewed content from concurrent edits

**Confirmed current behaviour · Effort medium · Fix risk medium** because the agent’s own fixes should count as reviewed.

**Where** — `src/wiki/sweep.ts:145–156,194–205,272–291`, `src/wiki/migrations/0012_w4b2_sweeps.sql:23–27` and `src/mcp/tools/wiki-sweep.ts:25–29`.

**Evidence and impact** — Hand out an entity, add a document in a separate revision X, then record the original handout as clean. `reviewedAt` was X, although the handout did not contain that document. The current contract records the revision at the time of recording. The reservation stores only run and entity. When agents overlap, an unseen edit can lose changed-first priority.

**Proposal** — Store the version handed out and advance it over the agent’s cited fixes only when they account for the intervening edits. Otherwise return the changed items for a short recheck or leave the older reviewed version in place. Use application order as in E-06. The run hold in ADR 0128 prevents competing handouts, but unrelated edits remain possible.

### E-21 · Rehoming a document changes the apparent subject of an old revision

**Confirmed · Effort medium · Fix risk medium** because older ownership may be difficult to reconstruct.

**Where** — `src/wiki/review.ts:143–155,196–224,295` and `src/wiki/workstreams.ts:232`.

**Evidence and impact** — Create a document for Mehrana and read `touchedEntities` for that creation revision. It named Mehrana. Rehome the document to Tarek and repeat the same historical lookup. It now named Tarek. The Review filter and the displayed list each join changes to the current owner. The owner searching for an earlier edit may look under the original subject and miss it. Workstreams inherit the same attribution.

**Fix** — Record the affected entity IDs at apply time, including both sides of a move and the mapping from life to person. Share this indexed relation between the filter and display. Use change snapshots where available for old rows. Label any fallback to present ownership and retain current navigation links.

### E-22 · Successful HTTP responses with broken JSON silently become undefined

**Confirmed with a synthetic response · Effort small · Fix risk low** with explicit handling for empty successes.

**Where** — `ui/src/api.ts:219–241`, `ui/src/hooks.ts:60–80` and `ui/src/pages/wiki-questions.tsx:188–192`.

**Evidence and impact** — Return HTTP 200 with the incomplete body `{"questions":[` from a fake fetch. `api.get('/wiki/questions')` resolved to `undefined`. The parse error is discarded and the value cast to the requested type. A consumer checking for absent data can keep showing a loading state. A write with a damaged acknowledgement is particularly ambiguous. I did not reproduce a duplicate write.

**Fix** — Accept an empty body where the endpoint explicitly permits it. Otherwise raise a distinct invalid-response error. For writes, advise checking current state before retrying. Test truncated JSON, a 204, a non-JSON error and the existing session-expiry handling.

### E-23 · Review and Questions perform repeated reads per visible row

**Confirmed · Effort medium · Fix risk low for projection, medium for batching** because ordering, deleted references and filters must survive.

**Where** — `src/wiki/review.ts:253–258,289–318`, `src/wiki/service.ts:2173–2249` and `src/wiki/answers.ts:88–128,225–233`.

**Evidence and impact** — I counted SQLite statement executions while requesting 50 rows. Both page queries already use appropriate indexes. The extra work occurs while building each response.

| Page and fixture                                                                              | Query plan excerpt                                                    | Executions | Observation                                                                                    |
| --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ---------: | ---------------------------------------------------------------------------------------------- |
| Review, 500 verified revisions with 20,000 prose characters and a 1,000-character result each | `SEARCH r USING INDEX revisions_review (wiki_id=? AND reviewed_at=?)` |        154 | Three lookups per ordinary row for subjects, reverts and open findings, plus page work         |
| Answered questions, 1,000 added to the scale fixture, one entity each and no outcomes         | `SEARCH q USING INDEX questions_answered (wiki_id=? AND state=?)`     |        253 | Five per row for items, rereading the question, outcome, history and named records, plus three |

On Review I substituted just the revision columns consumed by the mapper for `r.*`, retaining the workstream join. Median time over 21 calls fell from 16.61 to 11.39 ms with identical serialised output. The large prose is a stress case. Live refreshes multiply these costs on the single server.

**Fix** — Start with the narrower projection and pass the selected question fields directly to `Answers.outcome`. Then batch the highest-count lookups by page ID, grouping results in memory. Check equality for a grouped revert, a reset answer, a deleted record and a question tied to a point. Add a query-count test that compares pages of one and 50.

### E-24 · Tool discovery points to an older capability

**Confirmed · Effort small · Fix risk low** if the existing ordering for filtered tool lists is retained.

**Where** — `src/mcp/tools/bridge.ts:35`, `src/mcp/tools-version.ts:75`, `src/mcp/tool-stages.ts:58–69,193–204,218–240` and `test/tools/w3b2-tools-newest.test.ts:59–81`.

**Evidence and impact** — Calling `newestOf` with every name in `TOOL_STAGES` returned only FB-072’s image options. The later `wiki_workstream` retirement action and `wiki_open_questions` history filters in ADRs 0155 and 0156 are absent. The test pins FB-072 as newest and checks the validity of recorded entries. It cannot catch omissions. An agent can see the named option, assume its cached tool list is current and waste calls working around missing filters.

**Fix** — Record the later stages and test the newest option for full and restricted lists. Include a schema-change check that asks whether a new action or filter should be announced. Keep the existing hash as the precise list comparison.

### E-25 · A failed live refresh may discard an answer draft

**Unconfirmed in React · Effort small · Fix risk low** if displaced questions still cannot be submitted.

**Where** — `ui/src/pages/wiki-questions.tsx:125–129,188–216,308–337,413,510–524`, `ui/src/reader/live.tsx:249–266`, `ui/src/hooks.ts:60–80` and `test/ui/r32-live.test.tsx:93–104`.

**Evidence and impact** — The parent keeps a map of question records. Text, ruling summary, settlement choice and reset reason live in the row components. The error branches replace those components with an error note even when previously loaded data exists. The live test covers displacement on a successful refresh. A transient error while the owner is writing a detailed answer may unmount the editor and lose its state.

**Fix and verification** — Type an answer and ruling, emit a question event, reject the GET, then retry. Assert that both fields and the opt-in settlement choice survive. Repeat with a reset reason. Display refresh errors alongside retained rows or lift dirty fields into page state keyed by question and answer version. Keep drafts out of browser history under ADR 0156.

### E-26 · Importing a ZIP repeatedly walks its directory from the start

**Confirmed operation count · Effort medium · Fix risk medium** because integrity checks and bounded memory must survive. Real elapsed cost is unconfirmed.

**Where** — `src/images/archive-zip.ts:118–143,399–416`, `src/wiki/images/art-import.ts:731–753,791–795` and `src/config/tools.ts:70`.

**Evidence and impact** — Each accepted entry gets a reader which opens the file and enumerates through its sequence number. I invoked `readArchiveEntry` for positions 0–299 with a synthetic lazy ZIP reader, three-byte bodies and matching integrity fields. The counter recorded 300 opens and 45,150 entry callbacks before accounting for the initial listing. At the default cap that is 150.5 directory visits per image on average. Four concurrent workers limit simultaneous conversions but leave this repeated work intact.

**Fix** — Keep a bounded, read-only archive handle for the batch and reuse validated directory entries, or perform a single sequential second pass. Retain path, size, ratio, CRC and digest checks, with cleanup on cancellation. Benchmark real archives before spending time on this ahead of the correctness fixes.

### E-27 · Withdrawn tool support obscures what can still run

**Confirmed by reference search · Effort small · Fix risk low** for documentation and tests. Removing compatibility behaviour would need a decision.

**Where** — `src/wiki/mode.ts:1–26`, `src/wiki/freeze.ts:1–53`, `src/mcp/tools/define.ts:21–50`, `src/mcp/server.ts:121–124,347–362`, `test/wiki/w4b2-primary.test.ts:12–37` and `test/wiki/w5a3-sweeps-stop.test.ts:26–41`.

**Evidence and impact** — The mode guidance directs maintainers to the removed `primary-tools.ts` and describes a surviving nightly snapshot. The freeze module records its later retirement. A repository search found the `renamedTool` provider factory and server support for hidden aliases, with no current factory call. The old job and tool inventories still support historical checks and tests. Treating all old names as executable paths or deleting the inventories wholesale would both mislead future maintenance.

**Fix** — Point the mode guidance at ADR 0145 and the actual registration path. Label retained historical checks at their use sites. Keep the governor and withdrawal assertions. For ADR 0045’s temporary alias mechanism, add a focused test of an unlisted old name returning the replacement hint if it is to remain available. I found no reason to restore the withdrawn providers.

## Five changes I would make first

1. **Protect later work during revert (E-01).** The owner relies on Revert to supervise long agent runs. A recovery action that can silently erase a newer answer deserves the first regression test and the most careful fix.
2. **Redact attachment capabilities at both feedback boundaries (E-02).** This is a small change with a clear sentinel test. It protects new reports and future exports of existing entries.
3. **Keep the enrichment cursor usable after a successful edit (E-03).** It removes repeat calls from the normal workflow and is straightforward to demonstrate on four events.
4. **Bind completion to the answer read and to independent evidence (E-04 and E-05).** An agent should neither certify the answer itself as implementation nor complete a replacement it has never seen. Both checks belong in the same mark transaction.
5. **Order grouped undo by application (E-06).** Separate drafts are useful during concurrent work. Correct application order restores the intended result and gives later sweep improvements a reliable measure of what changed.
