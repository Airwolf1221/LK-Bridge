# ADR 0086 — Hidden documents in bridge retrieval

**Status:** Accepted.

The bridge matches the exact document name in `HIDDEN_DOCUMENT_NAME` and names beginning with that name followed by `-`. The default matches **Hidden** and names beginning **Hidden - **. Matching is case-sensitive. A dash without the surrounding spaces is part of an ordinary name.

`get_resource` and ordinary `read_document` results identify the document and mark it hidden. To retrieve its content, call `read_document` with `reveal: true`. The audit log records each reveal with its caller, project, page and document. The same visibility policy covers raw bridge reads, live content search results, the full-text index, both Arkona briefs, appraisal, consistency, audit evidence and the chronology prose check. Search and other snapshot-backed surfaces describe the snapshot they used.

Snapshots still contain hidden documents so backups are complete. LegendKeeper's own app and its live search still show them. The name convention controls bridge retrieval. Owners who can open the underlying backup files can read the captured documents.

The setting applies at restart. Changing it invalidates the retained full-text index so subsequent retrieval builds it with the current rule.
