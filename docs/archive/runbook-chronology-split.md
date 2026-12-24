# Runbook: splitting the Fourth Arkonan Age table (v3 F15)

> **Archived.** This page describes a feature withdrawn in W7a ([ADR 0145](../adr/0145-w7a-retiring-the-legendkeeper-era-code.md)); it is kept as history. What the bridge is now: [now.md](../now.md).

[ADR 0090](../adr/0090-v3-f15-chronology-ages-in-parts.md). The owner's steps, in order. Nothing here is run by an agent:
each step is on the dashboard or in the deploy runbook.

1. **Deploy** the release with F15 ([runbook-deploy.md](../runbook-deploy.md)). The migration `5540_chronology_splits.sql`
   runs at start. The stored chronology settings need no change: every age reads as one part, as before.
2. **Confirm the chronology** (Chronology page → "Read the chronology", then confirm). Nothing should differ from the
   last confirmation. Then **Run the check now**: the Ages table's new **Size** column shows each table's size; the
   Fourth Arkonan Age (about 800 KB) is reported as **Table due to be split**.
3. **Plan the split** (the "Table sizes and splits" card): choose the Fourth Arkonan Age, "Plan the split". This reads
   the table once and writes nothing. It proposes cuts at year boundaries for parts of about 300 KB or 350 rows,
   whichever comes first, and shows each part's name (`Fourth Arkonan Age - Table (4A 1 to 4A …)`, the last
   `… onwards`), rows, first and last event, and estimated size, with the cost (reads and writes) of running it.
4. **Review the cuts.** Move any cut to another year (each year is listed with its rows), add or remove one, and
   "Plan again with these cuts" until the parts read naturally (an era, a reign, a war in one part). Check the note of
   rows that must stay in the first part (an inline icon or a block LegendKeeper's API cannot copy), if any.
5. **Approve the split.** It runs in the background; the card shows its step. While it runs the Fourth Age's automation,
   repairs and timeline tools wait (other ages carry on). If it stops (a refused write, a restart), its error shows:
   **Resume** finishes it from where it stopped; before it has moved any event link it can also be cancelled.
6. **Run the check** again when it is complete: it should be clean, the Size column showing every part, the Main table
   one row per part (`Fourth Arkonan Age (4A 1 to 4A …)` with its own count and table link, all to the one timeline).
   Open the new parts in LegendKeeper: each later part begins with the age's heading and one sentence pointing to the
   first part, which keeps the introduction, Source Boundaries and Unresolved Material.
7. **Publish the governance paragraph** to the Source Formatting page by hand (or through `write_page` at the owner's
   word): the draft is the appendix of [ADR 0090](../adr/0090-v3-f15-chronology-ages-in-parts.md#appendix-the-governance-paragraph-for-source-formatting-draft-not-written-to-legendkeeper).

Later: when the check reports a part as due again (the open last part grows), plan and approve its split the same way,
choosing that part in the card's **Part** list.
