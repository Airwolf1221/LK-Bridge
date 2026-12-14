# ADR 0116 — W3b.1: identity-copy findings from positive evidence only

**Status** Proposed, 14 December 2026 (stage W3b.1). Supersedes decision 3 of
[ADR 0114](0114-w3b-live-checks-names-questions-and-the-switch-over.md) (identity copies, rebuilt), which built on
[ADR 0110](0110-w2b2-grouping-rules-participants-and-scratch-import-loose-ends.md).

## Context

The owner's live import of 14 December 2026 (snapshot `20261214T063031Z-change-3a4dfe`) reported 163 identity copies on
relationship pages (a page's Naming Culture, Family / Surname or Personal / Given Name rows, which copy the
participants' own). 36 copies were reported as disagreeing, raising 52 findings. About 25 of those copies were false.
The check flagged a participant whenever the part of the copy naming them did not contain their value. That covered
copies that only describe ("Participants retain their individual Draconic/Vitran naming histories"), only defer
("Fangyi's Menkheti and acquired Canthan cultural identity are separately established") or name nothing at all
("Kulu divine person"). It also covered every copy that mentions an earlier value the participant's facts do not
record ("Yamato Rangawan (formerly Falkenreicher)").

A finding asks the owner or an agent to put something right. It should rest on the copy saying something definite and
wrong, not on the copy failing to say the right thing.

## Decisions

1. **A finding needs positive evidence.** It is made only by a term from the field's **vocabulary** that the copy
   attributes to a participant and that is neither their current value nor one they held once. The vocabulary is
   every value the wiki's facts give the field: naming cultures, surnames or given names, read as one to four
   capitalised words, with particles allowed. For naming cultures, a culture entity's display name and aliases join
   the terms they name. Terms compare by alias group, with no stemming and no containment: "Menkheti" is not "Ancient
   Menkheti". A word outside the vocabulary never makes a finding ("High Human", "Sacred Blade", "Akashan Wishmaker").
   A participant's own name never counts as a value.

2. **Attribution.** "Name: value", "value (Name)", "value for Name" and "Name value", by any name the participant has:
   display name, aliases, given name, or the display name's first word when there is no given name.
   - "Both", "both participants", "both spouses" and "(both)" attribute the value to every participant.
   - A part naming several participants splits on its commas and "and" only when each piece names one participant and
     gives a term ("Haru is High Human, Miyuki is Foxian Kitsune"). Otherwise it applies to all of them ("Soraya and
     Zayn Menkheti").
   - A bracket can attribute the part ("(Nahla)"), mark the term before it in time ("(original)", "(adopted 3A 235)",
     "(Nadira, later surname)"), or carry claims of its own ("(both spouses; Rei was born Mizuno)").
   - A part that names nobody applies to every participant, but only as agreement. It can't make a finding, but it
     supports one made elsewhere for the same participant and term. Its page is listed behind that finding: this is
     how the four "Faerie and … cultural contexts" pages stand behind Nahla's finding.
   - One exception: in a copy whose other parts name some participants, a part that names nobody and holds a single
     term speaks of the participants left out. In "Menkheti historical marriage; later Canthan name Wen Xiuya", the
     first part speaks of Al-Mansur XII.

3. **Earlier and adopted values are enrichment, not findings.** A term counts as earlier when:
   - a marker word comes before it ("formerly", "born", "original", "historical", "native", "earlier", "once");
   - a marker comes after it ("by birth", "upbringing", "original", or a bracket saying so). "historical" after a term
     describes what follows it ("Menkheti historical marriage") and marks nothing;
   - it is an unmarked term before an adopted or later one ("Volkbirner, adopted Shahravi"; "Fujimatsuan then Faerie").

   An earlier term that the participant's facts don't record is an **enrichment note**. It becomes a finding only
   against a value their facts record as their original one: Nahla's own "Menkheti (original); Menkheti (adopted)"
   against Dilara & Nahla's "Faerie (original)".

   An **adopted** term that isn't the participant's current value is a note when the copy also gives their current
   value ("Aayid: Orzheni by birth, with adopted Velaran") and their facts record no adopted value. Otherwise it is a
   finding ("Both adopted Menkheti" against Emine's and Soraya's Khayali).

   Notes appear in the import report and its JSON (`facts.identityCopies.enrichment`) in words, for example: "The
   relationship page "Katsuragi Yamato & Friedrich IV von Eisenwald" names an earlier naming culture, Falkenreicher,
   that Katsuragi Yamato's facts don't record." A term outside the vocabulary can be a note ("born Mizuno"), never a
   finding.

4. **Placeholders and words that describe or defer.** A placeholder lead-in ("Not applicable …", "Joint relationship …",
   "Jointly owned …", "Shared …", "Multiple …") makes the copy a placeholder unless a later part attributes a
   vocabulary term to a participant ("Multiple - Yamato Rangawan (formerly Falkenreicher); Friedrich Falkenreicher").
   A part that only describes or defers agrees with anything: "retain(s) individual … naming histories", "separately
   owned", "separately established", "not parsed as", "unestablished", "unknown", "not assigned by this source", "is
   the divine mantle", "divine person", "mononym", "governed by her own identity owner". Heritage notes are dropped
   ("with Akashan Wishmaker heritage", "has historical Vitran cultural inheritance").

5. **One finding per participant and field.** A finding lists every page behind it and the terms those pages give.
   Its key is `identity_copy:<participant uid>:<property>`, with no page in it, so a page put right shortens the
   finding rather than closing it. Findings of the old keys (one per page and copy) are not found again on the next
   import, so they resolve themselves. A finding that is found again now takes its new wording and details
   (`Findings.reconcile`, for every kind), so its list of pages stays current. One the owner dismissed stays
   dismissed.

6. **`IMPORT_VERSION` is `w3b-2`.** The owner rebuilds the live wiki, and the false findings close on that import.

## On the live import (the pasted report is the test)

`test/wiki/import/identity-copies.test.ts` holds the 36 copies exactly as the report lists them, with the
participants' values it gives. Six findings remain:

| Participant         | Field          | Term               | Pages                                                                                                                   |
| ------------------- | -------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| Soraya bint al-Noor | Naming Culture | Menkheti           | Emine & Soraya; Kamigawa Miyuki & Soraya; Kulu Menkhet & Soraya; Raiko-no-Ichibane & Soraya; Soraya & Zayn              |
| Emine al-Noor       | Naming Culture | Menkheti (adopted) | Emine & Soraya                                                                                                          |
| Zayn al-Mulk        | Naming Culture | Menkheti           | Soraya & Zayn; Thuraiya & Zayn                                                                                          |
| Nesrin Karahan      | Naming Culture | Menkheti           | Nesrin & Zhuang Fangyi                                                                                                  |
| Al-Mansur XII       | Naming Culture | Menkheti           | Wen Xiuya & Al-Mansur XII                                                                                               |
| Nahla Abd al-Khalid | Naming Culture | Faerie (original)  | Dilara & Nahla (makes it); Nahla & Mehrana II, Nahla & Rashad, Nahla & Titania, Rashad, Mehrana II & Nahla (support it) |

Enrichment notes:

- Bahram Kaviyan: Volkbirner, earlier.
- Katsuragi Yamato: Falkenreicher, earlier.
- Zhuang Fangyi: surname Reuna al-Awal and given name Reuna, both earlier.
- Ishikawa Rei: Mizuno, earlier.
- Remielle: Draconic, earlier, from Asagiri Miyabi & Saerynth.
- Aayid ar Osmanoglu: Velaran, adopted.
- Soraya bint al-Noor: Rangawan, earlier. "Formerly Rangawan" appears on three of the pages behind her finding.
- **Naeri Abd al-Khalid**: "Menkheti upbringing" reads as an earlier value, so it is a note, not a finding. Her
  "Vitran provenance" agrees with her own Vitran.

Every other copy makes no finding:

- Rhelissa Maerielle: "Draconic and Moon Elf original identities", two terms and nobody named, so agreement only.
- The Kawasaki Kumiko, Queen Titania, Miyazaki Isamu, Kamigawa Haru and Kamigawa Miyuki copies.
- The Mehrana I & Daryavan, Halime & Nadira, Murket & Yue Bailu, Miyubi Sakura, Zadi, Zapolyarna & Nozdryov,
  Remielle & Elyssarae and Wen Xiuya & Zhuang Fangyi copies.

## Consequences

- Fewer findings, each with something definite to put right. Where a copy and the facts differ only in what the copy
  leaves out, the check stays silent.
- A naming culture that no fact uses yet can't make a finding until some character carries it. That is deliberate:
  the vocabulary is the wiki's own.
- The rules are read from words, so the next live import will show phrasings this one didn't have. The report lists
  every finding with its pages and every note, so a new false one is easy to see. The test grows by one line per new
  phrasing.
- All of this was built and tested on fixtures and the mock only. No live system was called to change anything.
