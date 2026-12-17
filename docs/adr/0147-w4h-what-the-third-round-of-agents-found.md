# ADR 0147 — W4h: what the third round of agents found (FB-058 to FB-071)

**Status** Proposed, 17 December 2026. Governed by [PLAN-v4](../PLAN-v4.md) (W4) and the design record
([W-wiki](../design/W-wiki.md), topics 1 and 3), with the rules the checks already follow: fewer, surer findings; free
text never compared mechanically; a later name may refer back; a misread fixed by reading the sentence correctly, never
by turning a check off ([ADR 0136](0136-w4g1-the-checker-and-the-defects.md)). Nothing here needs a re-import, and
`IMPORT_VERSION` is unchanged. This first part is W4h.1, the checks; W4h.2, the tools, amends it.

## Context

The third round of enrichment and the nightly sweeps (16–17 December 2026) filed FB-058 to FB-071. Four are the
checker misreading prose or dates (FB-059, FB-061, FB-067, FB-071), each leaving the owner a finding about nothing.
The rest are tools that refuse, drop or misreport what an agent asked for (W4h.2).

## Decisions

### 1. “Born X” is judged at birth (FB-059)

“Soraya, born Takamori Ayame, is a nine-tailed Foxian Kitsune whom Kulu Menkhet rescued … when appointing her Flame
Prophet in 4A 47” raised `fi_x7n89wzbdaa299ry`: “called Takamori Ayame in 4A 47”. The sentence's one date stood in a
later clause, and a naming whose clause had no date borrowed it.

- **“Born X” says X was the name at birth**, so it is checked against the names held at birth and never against the
  sentence's other dates: the life's birth date when one is recorded; without one, a date in the naming's own clause
  (“born Maria in 4A 175”); without either, only the order of names, so that a name the order puts after another is
  raised and nothing else is. A name the order puts first is a birth name, whatever the dates say.
- **A subordinate clause keeps its date.** The sentence's one date is lent to a clause with none of its own (ADR 0136's
  rule) only when it does not stand in a clause opened by _when, whenever, while, whereas, although, though, because,
  unless, which, who, whom, whose, where_ or _if_: such a date dates that clause's own event (“when appointing her Flame
  Prophet in 4A 47” dates the appointment). A date in the naming's own clause still counts (“In 4A 10 she was called
  Soraya bint al-Noor” is raised for someone so called only from 4A 30).
- A revision that only links names still runs the prose check on its blocks (decided): linking tells the check who the
  sentence is about, so it is meant to look. The fix is the misread.

### 2. A participant is judged by its own dates (FB-061)

`fi_y051nkp3by4mreby` said Koenigreich Volkbirn took part in the Kurostahl unification conflicts (4A 23 – 4A 33)
possibly before its founding (Jehet 19th, 4A 30), though its participant fact starts on that very day. The lifespan
check now takes a participation's own start and end where the participant fact gives them (a known date, not an open
end), and the event's span for the rest (`participation`, `src/wiki/checks/live.ts`). The finding then quotes the
participation's own dates (“from Isar 40th, 4A 25”). Without its own dates, the event's span is used as before.

### 3. A word is compared with every field it names (FB-067)

“Hinano is her Therian daughter” raised `fi_6tcwgykzqry49w85` (“calls Hinano Therian, but her naming culture is
Fujimatsuan”): Therian is a culture's name somewhere in the wiki as well as Hinano's race, and each field was judged
alone. A vocabulary word is now compared with every identity field whose vocabulary holds it (a culture's or a
species' name or alias, entity or text), and raises only if it agrees with none of the subject's values for those
fields at that date. A word that matches the subject's own species is never a culture mismatch. A field the subject has
no value for cannot show the word wrong, so a word naming both a culture and a race, said of someone with only a
culture recorded, raises nothing (fewer, surer findings). A word agreeing with none (“Hinano is her Elven daughter”)
is still raised, once for each field it names.

### 4. The longest name written is the subject (FB-071)

“Salma al-Rimali is a Vitra” raised `fi_7hqqk1f0nwxcpg3z` against another Salma, a Sun Elf. A name in plain words had
to end on a capitalised word, so “Salma al-Rimali” was never tried and “Salma” was read alone.

- **The longest name written is read**: a run may hold lower-case particles (al, bint, ibn, von, de, …) and end on a word
  like “al-Rimali”; a shorter name inside a longer written one is never read alone, even when nothing is called the
  longer name (“Salma al-Qadir” is not Salma).
- **A mention gives its entity**, as before. **On an entity's own document a name it holds is that entity first**: its
  names, aliases, given names and surnames, and for a person the capitalised words of its name (“Salma” on Salma
  al-Rimali's page). Elsewhere a name means the one entity it names.
- **Never a guess**: words that still name several entities, with nothing to prefer one, are no subject and raise
  nothing. This is the one place the prose check chooses a subject by name; the lifespan check reads facts, which name
  their entities.

### 5. The recheck, once (`w4h-checks-recheck`, `src/wiki/upgrades.ts`)

A once-only pass at the first start re-examines every open prose and lifespan finding with `recheckFindings`. Those no
longer raised are **resolved**, never dismissed, with the reason “no longer found (W4h, ADR 0147): …”. It logs
`checked`, `resolved`, `prose`, `lifespan`, `stillOpen` and `ms`. The four filed findings go; the test builds their
sentences on a small world and stores each as the checks before W4h raised it.

## Tests

`test/wiki/w4h1-checks.test.ts`: each filed sentence (with and without a birth date; by mention and by plain name; on
the entity's own page and another), and beside each a real mismatch still found: a name not held at birth; a name
after the first in the order; a naming dated in its own clause; a participation starting, or wholly lying, before the
founding; the event's span without own dates; a race word agreeing with nothing; “Salma al-Rimali is a Sun Elf”;
“Salma” elsewhere. The recheck resolves the four, keeps a real one open, and does nothing the second time. The
start-up budget test (`test/wiki/perf/startup.perf.ts`) measures the new pass with the others.

## Consequences

- **Deploy:** no migration. At the first start the pass logs `wiki upgrade: open prose and lifespan findings checked
again under W4h …` with `{upgrade: "w4h-checks-recheck", checked, resolved, prose, lifespan, stillOpen, ms}`; the
  four filed findings are among those resolved. No new setting. **No re-import**.

## Not done

- A “when” clause that does date the main clause's event (“She was called X when she was crowned in 4A 10”) no longer
  lends its date: the naming is then undated and raises nothing. Fewer, surer findings.
