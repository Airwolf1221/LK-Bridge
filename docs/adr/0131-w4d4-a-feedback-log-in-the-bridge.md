# ADR 0131 — W4d.4: a feedback log in the bridge

**Status** Proposed, 15 December 2026. The fourth and last part of W4d, "fixes from the first enrichment", in one PR
with [ADR 0128](0128-w4d1-data-fidelity-and-integrity.md), [ADR 0129](0129-w4d2-the-prose-check-and-name-resolution.md)
and [ADR 0130](0130-w4d3-model-additions-and-schema-discovery.md), with its own commits.

## Context

The first enrichment kept its findings about the bridge in a Google Doc, the enrichment feedback log (BR-001 to BR-027).
It worked: every fix in W4d came from it. But it lived outside the bridge, so an agent could not search it before
reporting, nothing tied an entry to the revisions, entities or blocks it was about, the build and tools version it was
seen on were written by hand, and turning it into a build brief meant copying by hand. Its own closing notes asked for
what a log needs: an ID, the tool and version, the smallest reproduction without credentials, the exact result, the
expected behaviour, the effect on canon, the workaround, the confidence, and the resolution.

The owner's brief: the log moves into the bridge, per wiki, in the wiki's file; it is for the tools and never canon.

## Decisions

### 1. The log (item 16)

- **Where**: the wiki's file, per wiki (migration 0019: `feedback`, `feedback_items`, `feedback_notes`), so it is backed
  up with the wiki. **Never canon**: no revision makes or changes an entry, no check reads one, an entry changes nothing
  in the wiki, and nothing writes it to the repository (there is no export of the wiki to the repository; when there is,
  it leaves these tables out). The trial wiki's log starts empty at each clone.
- **An entry** is numbered per wiki, FB-001 …, with a title; a **kind** (defect, data loss, ergonomics, documentation,
  schema request); a **severity** (wrong or lost canon, blocks work, friction); a **status** (observed, reproduced,
  fixed, retested, not a defect, won't fix); and its **report**: what was done (the tool, and the smallest arguments or
  the steps), what happened, what was expected, the effect on canon (none, prevented, or changed, with the revisions),
  the workaround and the reporter's confidence (certain, likely, unsure).
- **Linked items**: revisions, entities, documents, blocks, facts, findings, questions and points, by uid, each checked
  to be this wiki's when linked; each opens where it belongs (the reader for an entity, a document, a block, a fact's
  entity, a finding's entity and a point's Unresolved tab; Review and Wiki questions for revisions and questions). An
  item later deleted is still named, marked as no longer there.
- **Notes** are added later (a second occurrence, a smaller case, a retest, the owner's word), each a status change when
  it is one, and "fixed" carries the version it was fixed in.
- **Stamped by the server**, never by the report: the author's connection, the tools version (the hash of the tools it
  was shown), the build and the time; the owner's notes carry the bridge's version.
- **No secrets**: the reproduction's arguments pass the dashboard's redaction (credential-named keys such as
  `authorization`, `apiKey`, `token` replaced); the bridge's own credential values (its environment's secrets, keys,
  hashes, tokens and passwords) are replaced wherever they appear; text shaped like a credential (a bearer token, a
  private key, a provider's key or token, `password=…`) is refused, and nothing is filed.
- **Size limits**: a title of 200 characters; each text 4,000; the arguments 8 KB (refused when longer, never cut
  without saying); 30 items; 200 notes an entry.

### 2. `wiki_feedback` (item 17)

- **`report`** compares the report with the open entries (observed, reproduced and fixed) by its words and the items it
  shares with them. When any is similar, **nothing is filed**: the most similar come back, those sharing items first,
  and the agent adds a note to the same issue (`note`) or reports again naming in `differentFrom` the ones it judged
  different (recorded as the new entry's first note).
- **`note`** adds a note, and links any items it brings. **`status`** sets **reproduced** (after observed, or after a fix
  that did not hold) or **retested** (after fixed), with the note as the evidence. **Fixed**, **not a defect** and
  **won't fix** are the owner's, on the Feedback page; an agent asking for one is told so.
- **`list`** and **`read`**, by status (or open), kind, tool or linked item, newest first, with the count of each status.
- **Where**: the live wiki's log, unless `wiki: "trial"` is asked, in shadow too: the log is not canon, and the trial is
  replaced by each clone.
- **Its description** says it is for the tools, never canon: a disagreement in canon is `wiki_ask`, a gap in what is
  known an unresolved point. It is a `wiki_` tool, so it is kept in primary (ADR 0121); its stage is W4d (with
  `wiki_rename`'s retrospective and `wiki_guide`'s topic types from ADR 0130), so `bridge_info` names it among the
  newest.

### 3. The guide (item 18)

- **Topic `feedback`**: when to report (a defect, data loss, needless difficulty, something unclear, a missing type or
  field); that it is not canon; that the agent's own mistake counts only when the error could have been clearer; search
  first, one issue per entry, the smallest reproduction, no secrets; never change canon to work around a defect without
  saying so, in the revision's summary and the report's workaround.
- **Topic `nightly`**: a tool that fails or misleads the sweep is reported with `wiki_feedback`, not left as a finding,
  and the review's note says so. The overview names the topic.

### 4. The Feedback page (item 19)

- **Repository → Feedback**, with the count of the live wiki's entries waiting for the owner (observed and reproduced)
  in the sidebar. Entries by status (open by default), filtered by kind, tool or item; an entry's report, its items
  opening in the reader and its notes; the owner's note and status (fixed with its version). It reloads on the wiki's
  event stream (a `feedback` change: an entry filed, noted or given a status), so agents' reports appear as they come.
- **Copy for a build brief**: the chosen entries (or all shown) as Markdown, each with its report, items and notes,
  copied to the clipboard (shown to select by hand where the browser refuses).

### 5. The Google Doc log (item 20)

- **Not imported.** Its entries were the input to W4d, and each is fixed, remains, or was content. The log starts empty
  at FB-001; the enrichment files what is still open, searching first.

## Consequences

- Migration 0019 adds three tables, empty; every existing record comes through unchanged (tested on the imported
  fixture world taken back to 0018). No new setting, no re-import, `IMPORT_VERSION` unchanged.
- Agents can see whether an issue is known before reporting it, and the owner can triage and brief from one place.
- The log costs nothing on a write: it is read only when asked.

## Not done

- Importing BR-001 to BR-027 (decided against, item 20).
- An entry's own address in the dashboard (the page opens entries in place); a sweep's `record` naming the entries it
  filed (the review's note says so).
