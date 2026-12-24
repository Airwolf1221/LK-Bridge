# ADR 0167 — W6.0b: hidden draft pages in LegendKeeper, for a while

**Accepted, from the owner's decision of 24 December 2026:** “We really need to enable writes SPECIFICALLY so that the
template chat can work in the wiki itself to demonstrate the concept it wants to push.” Temporary: **W6 decides its
end**, with `lk_read`'s. Amends [ADR 0166](0166-w6-0-reading-legendkeeper-again.md), decision 3 (read-only by
construction). No migration, no start-up pass. One new setting, `LK_DRAFT_PROFILES`.

## Context

The page templates are being worked out with the owner, who cannot judge one from a description: it has to be seen as a
page. The bridge could only read LegendKeeper. The owner's own pages must stay out of reach, and no text an agent wrote
may be visible to the wiki's visitors.

## Decisions

1. **One tool, `lk_draft`** (`src/mcp/tools/lk-draft.ts`, `access: 'write'`): makes, reads, changes and deletes draft
   pages, their tabs and their blocks. It gives and keeps block ids, since W6 is to recognise a template's headings by
   them.
2. **Only pages the bridge made, known by their ids.** LegendKeeper lets the maker of a page choose its id. The bridge's
   drafts begin `lkbdraft` and the page that holds them `lkbdroot`, each with sixteen random characters after it. No list
   is kept, so none can be lost with a restored database or fall out of step.
3. **The limit sits below the tool.** `callOp` is the bridge's one way to send an operation. It refuses any write whose
   target is not a draft id before the request leaves (`NOT_A_DRAFT`, `src/lk/draft-guard.ts`), whichever code asks. A new
   page must be hidden, and beneath the drafts page. `isHidden` and `permissions` cannot be changed, and a delete never
   cascades to what the owner put beneath a draft. The governor's allow-list gains only the twelve operations needed.
4. **Hidden twice.** The drafts page and each draft are created hidden. Before each write the tool reads both again. If
   the drafts page is no longer hidden, nothing is written. If the owner moved a draft elsewhere, it is theirs and left
   alone.
5. **The owner's changes are never overwritten.** `write` and `edit` need the version last read and send it as
   `If-Match`. A block LegendKeeper's API cannot express is never dropped.
6. **Who may use it.** A connection with write scope on a profile `LK_DRAFT_PROFILES` names (default `Claude`; empty:
   off). Anyone else is neither shown it nor able to call it. A project marked read-only refuses it.
7. **Sample text only.** The tool says so in its description and in every answer: headings, labels and filler. The rule
   that no visitor sees an agent's words stands.

## Consequences

- The owner makes the real template from a draft they like, in LegendKeeper. The tool makes none: LegendKeeper's API
  documents its copies as having new ids, so W6 takes a template's ids from the template itself.
- Not included: uploading images (an image must already be in the project's library), maps, boards and embeds.
- A write connection on `Claude` lists 45 tools.
