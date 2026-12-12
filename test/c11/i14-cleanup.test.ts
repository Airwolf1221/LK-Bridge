/**
 * I1.4 (ADR 0103): the clean-up's lessons from the first full run (owner review, 11 Dec), on the live shapes.
 *
 * - part 7: a retained account takes the sections beneath it, and the same-level sections after it only while they are
 *   another retained heading or of the "Late … State" form; the first other heading ends it (the Saray Oratrice and the
 *   Salahad Authority).
 * - part 10: the Bailu rule counts the page (her index and every page under it, her own pages, a page titled for her, a
 *   relationship page naming her), and "Bailu" alone as well as "Yue Bailu".
 */
import { describe, expect, it } from 'vitest';
import type { TextUnit } from '../../src/appraisal/extract.js';
import { detectPage, pageInWorldContext } from '../../src/cleanup/detect.js';
import {
  CLEANUP_AMBIGUOUS_PATTERNS,
  CLEANUP_IN_WORLD_CONTEXT,
  CLEANUP_RESUMES_HEADING,
  CLEANUP_RETAINED_HEADING,
  CLEANUP_RETAINED_RUN_ON,
  DEFAULT_CLEANUP_HEADING_PATTERNS,
  DEFAULT_CLEANUP_PHRASE_PATTERNS,
} from '../../src/config/canon-defaults.js';

const re = (xs: readonly string[]) => xs.map((x) => new RegExp(x, 'iu'));
const inWorld = re(CLEANUP_IN_WORLD_CONTEXT);
const base = {
  headings: re(DEFAULT_CLEANUP_HEADING_PATTERNS),
  phrases: re(DEFAULT_CLEANUP_PHRASE_PATTERNS),
  ambiguous: re(CLEANUP_AMBIGUOUS_PATTERNS),
  inWorld,
  retained: new RegExp(CLEANUP_RETAINED_HEADING, 'iu'),
  resumes: new RegExp(CLEANUP_RESUMES_HEADING, 'iu'),
  runOn: new RegExp(CLEANUP_RETAINED_RUN_ON, 'iu'),
};
let n = 0;
const unit = (kind: 'heading' | 'text', text: string, section: string | null): TextUnit => ({
  unit: kind,
  text,
  documentId: 'doc1',
  blockId: `b${++n}`,
  field: null,
  section,
});
const h = (path: string) => unit('heading', path.split(' > ').pop()!, path);
const p = (text: string, section: string | null) => unit('text', text, section);

describe('I1.4 part 7: a retained account’s run-on', () => {
  it('the Saray Oratrice: the retained account, its subsections and the late state; current canon after it stays', () => {
    const T = 'Saray Oratrice';
    const units = [
      h(T),
      p('The Saray Oratrice trains the court’s speakers.', T),
      h(`${T} > Retained Account (Second Age)`),
      p('The school was founded by a guild of reciters.', `${T} > Retained Account (Second Age)`),
      h(`${T} > Retained Account (Second Age) > The Reciters’ Guild`),
      p('The guild met in the Lantern Hall.', `${T} > Retained Account (Second Age) > The Reciters’ Guild`),
      h(`${T} > Late Second-Age State`),
      p('By then the school served three courts.', `${T} > Late Second-Age State`),
      h(`${T} > Offices and Ranks`),
      p('The Oratrice-Mother leads; twelve Voices serve beneath her.', `${T} > Offices and Ranks`),
      h(`${T} > Notable Oratrices`),
      p('Halime of the Nine Doors spoke at the coronation.', `${T} > Notable Oratrices`),
    ];
    const found = detectPage('saray', units, base);
    expect(found.map((f) => f.heading)).toEqual(['Retained Account (Second Age)', 'Late Second-Age State']);
    // The subsection is the retained account's own (a block of its section), never a finding of its own.
    expect(found[0]!.text).toContain('The guild met in the Lantern Hall.');
    expect(found.some((f) => /Oratrice-Mother|Halime/u.test(f.text))).toBe(false);
  });

  it('the Salahad Authority: retained heading after retained heading runs on; the first other heading ends it', () => {
    const T = 'Salahad Authority';
    const units = [
      h(T),
      h(`${T} > Retained Source: Founding Charter`),
      p('Twelve wardens signed the first charter.', `${T} > Retained Source: Founding Charter`),
      h(`${T} > Superseded Account of the Wardens`),
      p('The wardens answered to the Caliph alone.', `${T} > Superseded Account of the Wardens`),
      h(`${T} > Late Authority State`),
      p('The Authority kept the canal tolls.', `${T} > Late Authority State`),
      h(`${T} > Structure`),
      p('A board of seven sits at Salahad.', `${T} > Structure`),
      // A later "Late … State" after current canon is not part of the run (the run has ended).
      h(`${T} > Late Imperial State`),
      p('The tolls passed to the crown.', `${T} > Late Imperial State`),
    ];
    const found = detectPage('salahad', units, base);
    expect(found.map((f) => f.heading)).toEqual([
      'Retained Source: Founding Charter',
      'Superseded Account of the Wardens',
      'Late Authority State',
    ]);
    expect(found[2]!.phrase).toMatch(/after the retained account/u);
  });

  it('a “current” heading still ends the run, and a deeper heading never runs on past its section', () => {
    const units = [
      h('A'),
      h('A > Retained Account'),
      p('Old text.', 'A > Retained Account'),
      h('A > Late Current State'),
      p('Now text.', 'A > Late Current State'),
    ];
    expect(detectPage('a', units, base).map((f) => f.heading)).toEqual(['Retained Account']);
  });
});

describe('I1.4 part 10: the Bailu rule counts the page', () => {
  const bailu = { names: ['Yue Bailu', 'Yue Bailu', 'Yue Bailu'] };
  it('her index and every page under it, a page titled for her, her own pages, a relationship page naming her', () => {
    expect(pageInWorldContext({ name: 'Yue Bailu', path: 'Characters / Yue Bailu' }, inWorld)).toBe(true);
    expect(
      pageInWorldContext(
        { name: 'The Spark’s Owners', path: 'Characters / Yue Bailu / The Spark’s Owners' },
        inWorld,
      ),
    ).toBe(true);
    expect(pageInWorldContext({ name: 'Bailu’s Archive', path: 'Places / Bailu’s Archive' }, inWorld)).toBe(
      true,
    );
    // Her own page, filed elsewhere: the set's owner is her.
    expect(
      pageInWorldContext({ name: 'Owners of the Spark', path: 'Lore / Owners', owner: bailu }, inWorld),
    ).toBe(true);
    expect(
      pageInWorldContext(
        {
          name: 'Lan Qing & the Archivist',
          path: 'Relationships / Lan Qing',
          text: () => 'Lan Qing met Bailu.',
        },
        inWorld,
      ),
    ).toBe(true);
  });
  it('“Bailu” alone counts, as well as “Yue Bailu”', () => {
    expect(inWorld.some((r) => r.test('Bailu rewrote the river.'))).toBe(true);
    expect(inWorld.some((r) => r.test('Yue Bailu rewrote the river.'))).toBe(true);
    expect(inWorld.some((r) => r.test('The Bailun steppe.'))).toBe(false);
  });
  it('any other page is not in-world as a whole', () => {
    expect(pageInWorldContext({ name: 'Dhu-Qar', path: 'Polities / Dhu-Qar' }, inWorld)).toBe(false);
    // A page that is no relationship page is not in-world for naming her in its text.
    expect(
      pageInWorldContext(
        { name: 'Dhu-Qar', path: 'Polities / Dhu-Qar', text: () => 'Bailu once passed here.' },
        inWorld,
      ),
    ).toBe(false);
  });
  it('the live case: “pre-rewrite” on a page of her set is never flagged; elsewhere it is ambiguous', () => {
    // Her owners' page names neither her nor "Bailu" in its text: only the page puts it in her set.
    const units = [
      h('Owners'),
      p('The pre-rewrite owners of the Spark are remembered by no one.', 'Owners'),
      h('Owners > Pre-rewrite holders'),
      p('Three keepers held it before the river turned.', 'Owners > Pre-rewrite holders'),
    ];
    expect(detectPage('own', units, { ...base, pageInWorld: true })).toEqual([]);
    const elsewhere = detectPage('own', units, base);
    expect(elsewhere.length).toBeGreaterThan(0);
    expect(elsewhere.every((f) => f.ambiguous === true)).toBe(true);
    // A design-history heading or phrase is still found on her pages (only the ambiguous words are in-world there).
    const design = [h('Author-facing notes'), p('Keep the river ambiguous.', 'Author-facing notes')];
    expect(detectPage('own', design, { ...base, pageInWorld: true }).map((f) => f.heading)).toEqual([
      'Author-facing notes',
    ]);
  });
});
