# ADR 0085 — The progression ledger document

**Status: Superseded** by [ADR 0098](0098-system-mechanics-retired.md) (R1, 9 December 2026). The System mechanics were removed from the bridge; this record is history, and the code and documents it links to are at commit `d82e812`. The status it had before:

**Status:** Accepted for the native layer, as amended below for S2.1.

A System page has one document with the exact name in `PROGRESSION_LEDGER_DOCUMENT` (default **System Ledger**). The document is an ordered sequence of events. Its format is selected by `PROGRESSION_LEDGER_FORMAT`.

- **`code`** stores one note callout per event. The callout has exactly two children in order, a plain summary paragraph and a code block with language `json`. Markdown renders the latter as a fenced code block. The callout groups the two children into one top-level block so a single LegendKeeper `insertBlock` can append both atomically.
- **`table`** stores one table per event with one row and two cells. The cells contain the same summary and canonical JSON as plain paragraphs. Each table is a single atomic append. Set this format before using the ledger if the live probe cannot round-trip the code format. The selected format applies to all entries. A format change on a populated ledger reports entries in the previous format as malformed.

The ordered summary includes the sequence, action type, Kumikan date, event ID and SHA-256 of the canonical event. The payload is the S1 event object, including `seq`, `prevHash`, `stateDigest`, the inputs and attestations, and `supersedes` for a correction. It uses S1's compact, key-sorted JSON and preserves the original values. Readers check the event shape, summary and canonical bytes, run S1's append checks across the sequence and check correction targets. A read returns the valid events with a numbered issue for every malformed entry, and any issue blocks an append. Replaying the mechanics and checking derived state requires the S1 definitions.

The bridge validates the request before queuing it. In the page's resource and document fence it reads the ledger again and runs `appendCheck` on the stored events. An identical event ID and payload returns the existing event. An ID reused for different content is a conflict. The insert sends the freshly read document version as `If-Match`. A 412 stops the write and the caller re-reads and re-plans. The verify step reads the document again and confirms one unchanged copy of the event. A failed verification leaves the result visible for investigation.

Corrections append a new event with `supersedes`. The bridge refuses writes that edit or delete ledger content. LegendKeeper app edits can still alter the document. The checksum and hash chain report inconsistencies and accidental edits. Snapshot backups retain the ledger and the bridge job journal records write outcomes.

[Live probe steps](../progression/live-probe.md)

## Amendment 1 — 1 December 2026, S2.1 stores each event in one code block

The owner's live probe recorded:

> LegendKeeper refuses a callout containing a code block: INVALID_CONTENT, issue "callout cannot contain paragraph, code here".
>
> A standalone {kind:"code", language:"json", text} block round-trips exactly, with no unsupported block.
>
> insertBlock takes exactly ONE block, so an event must be exactly one block, or the append isn't atomic.

The default `code` codec stores one top-level code block with language `json` per event. Its text is compact canonical JSON with `summary` first, followed by the sorted S1 event keys. The summary is for display. The event hash and `prevHash` chain use only the canonical event. The reader regenerates the summary and reports a mismatch in `warnings`. A summary mismatch leaves the ledger valid and allows appends. Malformed event data and chain errors still appear in `issues` and block appends.

This replaces the callout codec. The `table` fallback retains its one-row, two-cell encoding and reports summary mismatches in the same way. Each append still uses one versioned `insertBlock` and verifies the event by reading it back.
