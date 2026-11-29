/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- the dashboard's answers are untyped JSON */
/**
 * v3 F14.2 (ADR 0084 amendment 2): the live check's false "for the author" findings, on fixtures built from the cases
 * of the second live run (invented page text; the chronology rows' texts are the live ones where the brief gives them):
 *
 * - A. "Could be either" settled by the event's words (Selyros 40th, 4A 605: Mehrana's departure against the household
 *   told of the return), and at year precision (4A 565, 4A 605 and ranges with them);
 * - B. abbreviated range ends (`2A 74,488–493` read as the year 2A 493 before), and a current row inside a range that
 *   is never interpolated over;
 * - C. reader gaps (ranges with `to`/`through`, a day list with no year, a decade, an era the calendar does not have);
 * - D. the age tables' description cells in scope, for review only;
 * - E. the coverage line.
 *
 * Every negative case fails on the F14.1 code (each says what it gave).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Finding } from '../../src/audits/types.js';
import { C, f14World, ownerClient, P, para, PROJECT, t, type F14World, type Row } from './world.js';

vi.setConfig({ testTimeout: 240_000, hookTimeout: 240_000 });

const L = {
  mehrana: 'f142pg01',
  court: 'f142pg02',
  second: 'f142pg03',
  forms: 'f142pg04',
} as const;

const DEPARTURE =
  'Mehrana completes her apprenticeship and departs Binbir Kemal Ocagi for Altan-Saray, reaching Sarayi Halid one Epochal Week later, on Sarias 6th, 4A 605.';
const HOUSEHOLD = '… the household has been told of the impending return.';
const MIYUKI =
  'Miyuki and Kaito are betrothed at the Kamigawa court; their genuine romance had already begun around 2A 9,410.';
const EMBER = 'The Ember Gate falls on Camue 5th, 2A 18,000.';

/** Before the migration. */
const BEFORE: readonly Row[] = [
  ['s3', 'The first lighthouse is lit on the cape', 'Surion 17th, 2A 300', ''],
  ['s4', 'The harbour chain is forged', 'Camue 1st, 2A 900', ''],
  ['s5', 'The Kamigawa court moves to the coast', 'Kusha 3rd, 2A 9,050', ''],
  ['s6', 'The Kamigawa court returns inland', 'Isar 2nd, 2A 9,800', ''],
  ['mk', MIYUKI, 'Selyros 3rd, 2A 9,900', ''],
  ['ev', EMBER, 'Camue 5th, 2A 18,000', ''],
  ['s1', 'The Saltmarsh accords are sealed', 'Surion 9th, 2A 74,488', ''],
  ['s8', 'The tide mill is raised', 'Azah 3rd, 2A 74,560', ''],
  ['s2', 'The salt road opens', 'Camue 44th, 2A 74,719', ''],
  ['s9', 'The beacon towers are rebuilt', 'Pahan 2nd, 2A 74,780', ''],
  ['s10', 'The river ports are dredged', 'Jehet 9th, 2A 74,830', ''],
  ['own', 'The Lantern Court convenes on Zahras 2nd, 4A 300.', 'Zahras 2nd, 4A 300', ''],
  ['y1', 'The Guild of Lamplighters is founded in the lower city', 'Surion 9th, 4A 565', ''],
  [
    'y2',
    '… minutes before unexpectedly resuscitating under continued magical healing.',
    'Surion 30th, 4A 565',
    '',
  ],
  ['y3', '… Rashad finds the letter and reports the breach.', 'Zahras 4th, 4A 565', ''],
  ['h1', HOUSEHOLD, 'Selyros 40th, 4A 605', ''],
  ['h2', 'Commander Ilkay sails for the eastern garrisons with the fleet', 'Selyros 40th, 4A 605', ''],
  ['h3', DEPARTURE, 'Selyros 40th, 4A 605', ''],
];

/** After it: the Second Age compressed; two 4A 605 rows and one 4A 565 row moved; a row added in the Second Age. */
const AFTER: readonly Row[] = [
  ['s3', 'The first lighthouse is lit on the cape', 'Surion 17th, 2A 11', ''],
  ['s4', 'The harbour chain is forged', 'Camue 1st, 2A 94', ''],
  ['s5', 'The Kamigawa court moves to the coast', 'Kusha 3rd, 2A 825', ''],
  ['s6', 'The Kamigawa court returns inland', 'Isar 2nd, 2A 1,467', ''],
  ['mk', MIYUKI, 'Selyros 3rd, 2A 1,500', ''],
  ['ev', EMBER, 'Camue 5th, 2A 2,000', ''],
  ['s7', 'The Hollow Crown is forged', 'Malakh 6th, 2A 9,300', ''],
  ['s1', 'The Saltmarsh accords are sealed', 'Surion 9th, 2A 74,488', ''],
  ['s8', 'The tide mill is raised', 'Azah 3rd, 2A 74,560', ''],
  ['s2', 'The salt road opens', 'Camue 44th, 2A 74,719', ''],
  ['s9', 'The beacon towers are rebuilt', 'Pahan 2nd, 2A 74,780', ''],
  ['s10', 'The river ports are dredged', 'Jehet 9th, 2A 74,830', ''],
  ['own', 'The Lantern Court convenes on Zahras 2nd, 4A 300.', 'Zahras 2nd, 4A 300', ''],
  ['y1', 'The Guild of Lamplighters is founded in the lower city', 'Surion 9th, 4A 565', ''],
  [
    'y2',
    '… minutes before unexpectedly resuscitating under continued magical healing.',
    'Surion 30th, 4A 565',
    '',
  ],
  ['y3', '… Rashad finds the letter and reports the breach.', 'Kumikas 19th, 4A 566', ''],
  ['h2', 'Commander Ilkay sails for the eastern garrisons with the fleet', 'Azaakh 20th, 4A 604', ''],
  ['h1', HOUSEHOLD, 'Frostmoot 2nd, 4A 604', ''],
  ['h3', DEPARTURE, 'Selyros 40th, 4A 605', ''],
];

let w: F14World;
beforeAll(async () => {
  w = await f14World({
    rows: { before: BEFORE, after: AFTER },
    seed: (world) => {
      for (const [id, name] of [
        [L.mehrana, '[BSRC] Mehrana of Binbir'],
        [L.court, '[BSRC] The Lamplighters’ Court'],
        [L.second, '[BSRC] Saltmarsh Annals'],
        [L.forms, '[BSRC] Old Reckonings'],
      ] as const)
        world.repo.seed({ id, name, parentId: C.humans, referenceType: 'General Source', tags: ['CANON'] });
    },
  });
  w.setBody(L.mehrana, [
    para('a1', t('Mehrana departed Binbir Kemal Ocagi on Selyros 40th, 4A 605.')),
    para('a2', t('Mehrana left Binbir on Selyros 40th, 4A 605 and arrived in Altan-Saray a week later.')),
    para(
      'a3',
      t('Nadira lawfully emancipated her before her completion and departure on Selyros 40th, 4A 605.'),
    ),
    para('a4', t('On Selyros 40th, 4A 605 the household was told of the impending return.')),
    para('a5', t('Festivities were held across the river wards on Selyros 40th, 4A 605.')),
    para('a6', t('In 4A 605–608 the treaty was renegotiated twice.')),
  ]);
  w.setBody(L.court, [
    para('b1', t('The late-4A 565 crisis left its mark on the court.')),
    para('b2', t('Rashad found the letter in 4A 565.')),
    para('b3', t('The reforms of 4A 565–568 reshaped the court.')),
  ]);
  w.setBody(L.second, [
    para('c1', t('The Saltmarsh accords held through 2A 74,488–493.')),
    para('c2', t('Salt prices rose in 2A 74,552-570.')),
    para('c3', t('The beacons were relit across 2A 74,776-789.')),
    para('c4', t('River trade boomed in 2A 74,812-840.')),
    para('c5', t('The court records name 2A 9,100–200 as the years of drought.')),
    para('c6', t('The Hollow Crown years, 2A 9,250–9,350, are disputed.')),
    para('c7', t('A stone is dated 4A 645–640.')),
  ]);
  w.setBody(L.forms, [
    para('d1', t('The siege ran Azah 23rd to Malakh 28th, 4A 182.')),
    para('d2', t('The fast lasted Attina 35th to Attina 40th, 4A 80.')),
    para('d3', t('The fleet was at sea Azaakh 5th to Pahan 18th, 4A 645.')),
    para('d4', t('The rains fell Camue 33rd to Kusha 17th, 4A 5.')),
    para('d5', t('The muster lasted Jehet 11th to Jehet 18th, 4A 424.')),
    para('d6', t('The war ran from Isar 5th, 4A 80 through Kumikas 3rd, 4A 81.')),
    para('d7', t('In 4A 300 new markets were chartered. They open on Umbaeos 1st, 17th and 35th.')),
    para('d8', t('The archive grew through the 4A 130s.')),
    para('d9', t('The old reckoning began on Pahan 1st, 3E 139.')),
    para('d10', t('Another source gives Sarias 10th, 3E 133.')),
    para('d11', t('The first source says Selyros 4th, 1E 13,519.')),
    para('d12', t('A stone reads Selaphos 636.')),
    para('d13', t('The chronicle opens on Kumikas 1st, Year 1.')),
  ]);
  w.rebuildTree();
  const { before } = await w.migrate();
  const built = (
    await ownerClient(w).post('/chronology/migration-map', {
      confirm: true,
      project: PROJECT,
      snapshotId: before,
    })
  ).json as any;
  if (!built.ok) throw new Error(JSON.stringify(built));
  await w.stack.runtime.audits.run(PROJECT, 'manual');
});
afterAll(async () => {
  await w?.close();
});

const prose = (): Finding[] =>
  w.stack.runtime.audits.store.list(PROJECT, {
    code: [
      'chronology_prose_kcy',
      'chronology_prose_old_date',
      'chronology_prose_review',
      'chronology_prose_unreadable',
    ],
    state: 'open',
    acknowledged: 'include',
    limit: 1000,
  }).findings;
const onBlock = (page: string, block: string) =>
  prose().filter((f) => f.pageId === page && f.blockId === block);
const brief = (fs: readonly Finding[]) => fs.map((f) => `${f.code}:${String(f.evidence.mention)}`);

describe('A: "could be either" settled from the event’s words', () => {
  it('the departure sentences are the current row’s (F14.1: three "could be either")', () => {
    for (const b of ['a1', 'a2', 'a3']) expect(brief(onBlock(L.mehrana, b)), b).toEqual([]);
  });
  it('a sentence about the household told of the return is the old row’s: an old date, fixable', () => {
    const f = onBlock(L.mehrana, 'a4');
    expect(brief(f)).toEqual(['chronology_prose_old_date:Selyros 40th, 4A 605']);
    expect(f[0]!.fix!.args.to).toBe('Frostmoot 2nd, 4A 604');
    expect(f[0]!.evidence.decidedBy).toBe('event words');
    expect((f[0]!.evidence.rows as { rowId: string }[]).map((r) => r.rowId)).toEqual(['h1']);
  });
  it('words that match neither: review, naming the two events (A3)', () => {
    const f = onBlock(L.mehrana, 'a5');
    expect(brief(f)).toEqual(['chronology_prose_review:Selyros 40th, 4A 605']);
    expect(f[0]!.evidence.why).toBe('both');
    expect(f[0]!.message).toContain(
      'could be either: the old row “the household has been told of the impending return” (now Frostmoot 2nd, 4A 604) or the current row “… ',
    );
    expect(f[0]!.message).toMatch(
      /Epochal Week later, on Sarias 6th, 4A 605” \(still Selyros 40th, 4A 605\)\.$/u,
    );
  });
  it('A2: a year, or a range of years, that still holds a current row stands as current', () => {
    // F14.1: "could be either" for each (4A 605 and 4A 565 hold moved old rows and current rows).
    expect(brief(onBlock(L.mehrana, 'a6'))).toEqual([]);
    expect(brief(onBlock(L.court, 'b1'))).toEqual([]);
    expect(brief(onBlock(L.court, 'b3'))).toEqual([]);
  });
  it('“Rashad found the letter in 4A 565” is an old date (4A 566)', () => {
    // An old date, not review: the moved row's event shares the sentence's two rare words ("Rashad", "letter"), the
    // current rows of 4A 565 one common one at most ("found", as in "founded"): the old row wins by more than the
    // margin, and it lands on one new year. F14.1: "could be either".
    const f = onBlock(L.court, 'b2');
    expect(brief(f)).toEqual(['chronology_prose_old_date:4A 565']);
    expect(f[0]!.fix!.args.to).toBe('4A 566');
  });
});

describe('B: abbreviated range ends, and a current row inside a range', () => {
  it('the four 2A 74,xxx ranges the current rows hold give no finding (F14.1: "interpolated" for each)', () => {
    for (const b of ['c1', 'c2', 'c3', 'c4']) expect(brief(onBlock(L.second, b)), b).toEqual([]);
  });
  it('an abbreviated range with no current row inside, between moved rows, still interpolates', () => {
    const f = onBlock(L.second, 'c5');
    expect(brief(f)).toEqual(['chronology_prose_review:2A 9,100–200']);
    expect(f[0]!.evidence.why).toBe('interpolated');
    expect(f[0]!.evidence.suggestions).toEqual([
      'between Kusha 3rd, 2A 825 and Isar 2nd, 2A 1,467 (interpolated; check)',
    ]);
  });
  it('B2: a range holding a current row is never interpolated, even between moved rows (F14.1: interpolated)', () => {
    expect(brief(onBlock(L.second, 'c6'))).toEqual([]);
  });
  it('a range that ends before it starts is by hand, with its reason', () => {
    const f = onBlock(L.second, 'c7');
    expect(brief(f)).toEqual(['chronology_prose_unreadable:4A 645–640']);
    expect(f[0]!.message).toContain('range ends before it starts');
  });
});

describe('C: the reader gaps of the by-hand list', () => {
  it('C1: ranges with “to” and “through” are read (F14.1: unreadable)', () => {
    for (const b of ['d1', 'd2', 'd3', 'd4', 'd5', 'd6']) expect(brief(onBlock(L.forms, b)), b).toEqual([]);
  });
  it('C2: a day list with no year is no finding; “17th” is not a year (F14.1: unreadable)', () => {
    expect(brief(onBlock(L.forms, 'd7'))).toEqual([]);
  });
  it('C3: a decade is a year range (F14.1: unreadable)', () => {
    expect(brief(onBlock(L.forms, 'd8'))).toEqual([]);
  });
  it('C4: an era the calendar does not have stays by hand, and says so', () => {
    for (const [b, mention, era] of [
      ['d9', 'Pahan 1st', '3E'],
      ['d10', 'Sarias 10th', '3E'],
      ['d11', 'Selyros 4th', '1E'],
    ] as const) {
      const f = onBlock(L.forms, b);
      expect(brief(f), b).toEqual([`chronology_prose_unreadable:${mention}`]);
      expect(f[0]!.message).toContain(`‘${era}’ is not one of the calendar’s eras (AA, 1A … 5A)`);
    }
  });
  it('C5: a heading suffix with no era, and "Year 1", stay by hand with the message as it was', () => {
    for (const [b, mention] of [
      ['d12', 'Selaphos 636'],
      ['d13', 'Kumikas 1st'],
    ] as const) {
      const f = onBlock(L.forms, b);
      expect(brief(f), b).toEqual([`chronology_prose_unreadable:${mention}`]);
      expect(f[0]!.message).toMatch(/neither the calendar nor the structural reader can read it/);
      expect(f[0]!.message).not.toContain('is not one of the calendar’s eras');
    }
  });
});

describe('D: the age tables’ description cells', () => {
  const onTable = () => prose().filter((f) => f.pageId === P.fourthAge);
  it('a stale date in a description is reported, labelled by its row, for review only (F14.1: not scanned)', () => {
    const m = onTable().filter((f) => f.blockId === 'mk');
    expect(brief(m)).toEqual(['chronology_prose_review:around 2A 9,410']);
    expect(m[0]!.evidence.why).toBe('interpolated');
    expect((m[0]!.evidence.unit as { label: string }).label).toBe('row 5, description');
    expect(m[0]!.message).toContain('in row 5, description');
    expect(m[0]!.fix).toBeNull();
    // An old date the map moves: the fix's suggestion, never a fix (the prose fix does not write into a table).
    const e = onTable().filter((f) => f.blockId === 'ev');
    expect(brief(e)).toEqual(['chronology_prose_review:Camue 5th, 2A 18,000']);
    expect(e[0]!.evidence).toMatchObject({
      why: 'table_description',
      fixCode: 'chronology_prose_old_date',
      suggestions: ['Camue 5th, 2A 2,000'],
    });
    expect(e[0]!.fix).toBeNull();
  });
  it('a row’s own date is never a mention of itself; its Date and KCY cells are never read', () => {
    const dates = new Set(AFTER.map((r) => r[2]));
    expect(onTable().filter((f) => dates.has(String(f.evidence.mention)))).toEqual([]);
    expect(onTable().filter((f) => f.blockId === 'own')).toEqual([]);
    expect(onTable().every((f) => f.code === 'chronology_prose_review')).toBe(true);
  });
  it('the fix tool refuses a description cell’s finding', async () => {
    const e = onTable().find((f) => f.blockId === 'ev')!;
    const r = await w.call('chronology_prose_fix', { project: 'test', findingIds: [e.id], dryRun: true });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/PROSE_FINDING_NOT_FIXABLE/);
  });
});

describe('E: the coverage line', () => {
  it('counts the table description cells, the mentions resolved as current and the abbreviated ranges read', () => {
    const run = w.stack.runtime.chronologyProse.lastRun(PROJECT)!;
    const c = run.coverage;
    expect(c.tableDescriptionCells).toBe(AFTER.length);
    // a1, a2, a3 (by their words), a6, b1, b3 (a year holding a current row).
    expect(c.resolvedAsCurrent).toBe(6);
    // c1 to c5.
    expect(c.abbreviatedRanges).toBe(5);
    expect(run.summary).toContain(
      `${AFTER.length} table description cells; resolved as current 6; abbreviated ranges read 5`,
    );
  });
  it('the Chronology page’s prose panel gives the same coverage', async () => {
    const r = (await ownerClient(w).get(`/chronology/prose?project=${PROJECT}`)).json as any;
    expect(r.last.coverage).toMatchObject({
      tableDescriptionCells: AFTER.length,
      resolvedAsCurrent: 6,
      abbreviatedRanges: 5,
    });
  });
});
