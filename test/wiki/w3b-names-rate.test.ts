/**
 * W3b (ADR 0114; W3 part 8): the names check's false-positive rate, measured on the W1 world (generated prose: lower-case
 * words, linked mentions, headings and chronology rows, so every name it finds is a false positive) and on hand-labelled
 * prose shaped like Arkona's (test/wiki/fixtures/arkona-prose.ts). The rates are printed for the stage report.
 */
import { describe, expect, it } from 'vitest';
import type { BlockContent } from '../../src/wiki/content.js';
import { NameDictionary, namesIn, normName } from '../../src/wiki/checks/names.js';
import { calendarWordsOf } from '../../src/wiki/checks/live.js';
import { ARKONA_PROSE, labelled } from './fixtures/arkona-prose.js';
import { generateWorld, PROVISIONAL, scaled } from './perf/world.js';
import { WIKI } from './helpers.js';

const pct = (a: number, b: number) => (b === 0 ? 0 : Math.round((1000 * a) / b) / 10);

describe('the names check’s false-positive rate', () => {
  it('on the W1 world: no name found in its generated prose', () => {
    const world = generateWorld(scaled(PROVISIONAL, 0.02), { seed: 7 });
    const { w } = world;
    const wikiId = w.wiki(WIKI).id;
    const dict = new NameDictionary(w.db, wikiId);
    const calendarWords = calendarWordsOf(w.store, wikiId);
    const blocks = w.db
      .prepare<[number], { content: string }>(
        'SELECT b.content FROM blocks b JOIN documents d ON d.id = b.document_id WHERE d.wiki_id = ? AND b.deleted = 0',
      )
      .all(wikiId);
    let hits = 0;
    const examples: string[] = [];
    for (const b of blocks) {
      const c = JSON.parse(b.content) as BlockContent;
      for (const h of namesIn(c, { inDictionary: dict.has, calendarWords })) {
        hits++;
        if (examples.length < 5) examples.push(h.name);
      }
    }
    console.log(
      `names check, W1 world: ${blocks.length} blocks; ${hits} names found, all false positives (${pct(hits, blocks.length)}% of blocks)${examples.length ? `: ${examples.join(', ')}` : ''}`,
    );
    expect(hits / blocks.length).toBeLessThan(0.01);
  });

  it('on Arkona-shaped prose: few false positives among the names found', () => {
    const dictionary = new Set(ARKONA_PROSE.flatMap((s) => labelled(s).names.map(normName)));
    const calendarWords = new Set(['kumikas', 'isar', 'selaphos', 'azah']);
    let found = 0;
    let wrong = 0;
    let labels = 0;
    let missed = 0;
    const falsePositives: string[] = [];
    const missedNames: string[] = [];
    for (const s of ARKONA_PROSE) {
      const { text, names } = labelled(s);
      labels += names.length;
      const content: BlockContent = { type: 'paragraph', content: [{ type: 'text', text }] };
      const hits = namesIn(content, { inDictionary: (n) => dictionary.has(n), calendarWords });
      // A hit is right when it is a labelled name, or one with its title (“Sultan Al-Mansur XII”) set aside.
      const right = (h: string) =>
        names.some((n) => normName(n).includes(normName(h)) && normName(h).length > 0);
      for (const h of hits) {
        found++;
        if (!right(h.name)) {
          wrong++;
          falsePositives.push(h.name);
        }
      }
      for (const n of names)
        if (!hits.some((h) => normName(n).includes(h.norm))) {
          missed++;
          missedNames.push(n);
        }
    }
    console.log(
      `names check, Arkona-shaped prose: ${ARKONA_PROSE.length} sentences, ${labels} labelled names; ${found} found, ${wrong} false positives (${pct(wrong, found)}%)${falsePositives.length ? `: ${falsePositives.join(', ')}` : ''}; ${missed} missed (${pct(missed, labels)}%)${missedNames.length ? `: ${missedNames.join(', ')}` : ''}`,
    );
    // New names (none in the dictionary yet): what a sentence's first words hide.
    let newMissed = 0;
    let newWrong = 0;
    let newFound = 0;
    for (const s of ARKONA_PROSE) {
      const { text, names } = labelled(s);
      const hits = namesIn(
        { type: 'paragraph', content: [{ type: 'text', text }] },
        { inDictionary: () => false, calendarWords },
      );
      newFound += hits.length;
      newWrong += hits.filter(
        (h) => !names.some((n) => normName(n).includes(h.norm) && h.norm.length > 0),
      ).length;
      newMissed += names.filter((n) => !hits.some((h) => normName(n).includes(h.norm))).length;
    }
    console.log(
      `names check, Arkona-shaped prose with every name new (empty dictionary): ${newFound} found, ${newWrong} false positives (${pct(newWrong, newFound)}%); ${newMissed} of ${labels} missed (${pct(newMissed, labels)}%), each the first words of a sentence`,
    );
    expect(wrong / found).toBeLessThan(0.05);
    expect(newWrong / newFound).toBeLessThan(0.05);
    expect(missed / labels).toBeLessThan(0.1);
  });
});
