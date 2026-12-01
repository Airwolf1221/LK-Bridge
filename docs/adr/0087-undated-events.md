# 0087 — Undated events in the snapshot audit

Proposed, 1 December 2026.

Editors need to distinguish missing dates worth establishing from events deliberately left unresolved. The bridge already keeps snapshot text, chronology tables and audit history.

- Scan the appraisal units in chronology-prose scope. Use the configured age tables only for chronology context and unknown date slots. Migration 5510 retains original wording and separate cells beside indexed text and invalidates the derived index once. Hidden documents follow the appraisal visibility rule.
- Match the versioned explicit phrases or a relative anchor within a sentence. Try the consistency reader at every date-shaped start. An absent stored calendar prevents a scan. A dated suggestion requires the editor to supply a date accepted by the project calendar.
- Use a project-local audit fingerprint over the page, document, block or sidebar field and normalised sentence. A changed sentence retires the old finding. An automatic and a submitted observation of one sentence share a key. Submission takes precedence as the displayed kind and retains its authenticated provenance.
- Commit the nightly queue and other audit findings together. Manual scans and atomic intake batches reconcile only the undated category. A failed validation leaves the previous queue intact. Store decisions separately by project and key so context changes, absence and later reappearance preserve the decision.
- Order the queue by audit id. Offset supports ordinary pagination, and the last id supports continuing an undecided queue as it shrinks. Nearby dates are ordered by textual distance on the page. Related table rows use the chronology prose check’s rarity-weighted overlap across appraisal units.
- Keep edits under the existing proposal workflow. Resolving an event writes the local decision and acknowledgement. The chronology and page tools receive a proposal only if the editor chooses to submit one separately.

## Amendment 1 — Bounded date phrases and the merged migration history

Version 2 keeps the v1 list as a regression corpus. Within a sentence, a date word can be followed by up to six intervening words, an optional verb and an uncertainty status. The detector also recognises the original standalone forms. Findings preserve the matched date word and status phrase as written. For example, “death date and circumstances remain unestablished” records “date” and “unestablished”. Sentence-level date suppression and the stable key continue to use the original sentence.

The narrative-kind migration and the original undated branch both used number 5500. The narrative migration keeps 5500. The undated SQL moves unchanged to 5510. Migration 5499 recognises the original undated migration by its name and checksum and renumbers its ledger entry. This preserves existing decisions and submissions when upgrading from either branch.
