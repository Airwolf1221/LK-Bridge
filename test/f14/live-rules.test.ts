/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access -- the dashboard's answers are untyped JSON */
/**
 * v3 F14.1 (ADR 0084 amendment 1): the first live prose check's three over-reporting rules, on an ARKONA-SHAPED
 * migration: only the Archon, First and Second Ages compressed (years only, never months or days); the Third Age
 * untouched; the Fourth Age's rows kept, a few refined within their year and one deleted beside a kept row of the same
 * year; and one old row in a legacy era the structural reader cannot read.
 *
 * 1. A month and day with no year is no finding; a legacy era and a year missing its era stay unreadable; a date with
 *    its comma left out (`Camue 20th 4A 90`) is read and classified normally.
 * 2. "Held by an old and a current row" only when an old row of the key moved at the mention's precision AND a current
 *    row holds the key (a refinement within the year, or a deleted row, makes nothing ambiguous).
 * 3. An interpolation only between two rows that both moved.
 * 4. A duration only on a page that mentions a date of a compressed age, or whose Temporal Scope reaches into one.
 * 5. The map names the old date its structural reader could not read.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Finding } from '../../src/audits/types.js';
import { SidebarModel } from '../resources/world.js';
import { IDENTITY_KEYS } from '../packs/world.js';
import { C, f14World, ownerClient, para, PROJECT, t, type F14World, type Row } from './world.js';

vi.setConfig({ testTimeout: 240_000, hookTimeout: 240_000 });

const L = {
  fourth: 'arkpg004',
  older: 'arkpg002',
  quiet: 'arkpg003',
  scoped: 'arkpg005',
} as const;

/** Before the migration: AA, 1A and 2A at their old lengths; 3A and 4A as they stay; a legacy-era row. */
const BEFORE: readonly Row[] = [
  ['a1', 'The Archon wakes', 'Kumikas 1st, AA 2,500,000', '-2,500,000'],
  ['a2', 'The first kings', 'Isar 3rd, 1A 9,000', '9,000'],
  ['a5', 'The founding of Arkona', 'Camue 1st, 1A 10,000', '10,000'],
  ['a3', 'The long war', 'Azah 2nd, 2A 6,000', '508,999'],
  ['a4', 'The second war', 'Kusha 1st, 2A 12,000', '514,999'],
  ['t1', 'The flood', 'Kumikas 10th, 3A 240', '1,250,238'],
  ['t2', 'The rebuilding', 'Isar 2nd, 3A 250', '1,250,248'],
  ['f1', 'The treaty', 'Isar - Selaphos, 4A 566', '1,250,873'],
  ['f2', 'The lost embassy', 'Jehet 4th, 4A 563', '1,250,870'],
  ['f3', 'The new charter', 'Malakh 4th, 4A 563', '1,250,870'],
  ['f4', 'The muster', 'Selyros 3rd, 4A 565', '1,250,872'],
  ['f5', 'The march', 'Jehet, 4A 568', '1,250,875'],
  ['f6', 'The great fire', 'Pahan 9th, 4A 600', '1,250,907'],
  ['f7', 'The rebuilding fair', 'Umbaeos 1st, 4A 600', '1,250,907'],
  ['f8', 'The harvest', 'Kusha 2nd, 4A 610', '1,250,917'],
  ['x1', 'The old reckoning', 'Pahan 1st, 3E 139', ''],
];

/** After it: the compressed ages moved; f1 and f5 refined within their year; f2 and f6 deleted; x1 gone. */
const AFTER: readonly Row[] = [
  ['a1', 'The Archon wakes', 'Kumikas 1st, AA 1,988,119', '-1,988,119'],
  ['a2', 'The first kings', 'Isar 3rd, 1A 4,500', '4,500'],
  ['a5', 'The founding of Arkona', 'Camue 1st, 1A 5,000', '5,000'],
  ['a3', 'The long war', 'Azah 2nd, 2A 3,000', '502,999'],
  ['a4', 'The second war', 'Kusha 1st, 2A 6,000', '505,999'],
  ['t1', 'The flood', 'Kumikas 10th, 3A 240', '1,250,238'],
  ['t2', 'The rebuilding', 'Isar 2nd, 3A 250', '1,250,248'],
  ['f1', 'The treaty', 'Isar 15th - Selaphos 10th, 4A 566', '1,250,873'],
  ['f3', 'The new charter', 'Malakh 4th, 4A 563', '1,250,870'],
  ['f4', 'The muster', 'Selyros 3rd, 4A 565', '1,250,872'],
  ['f5', 'The march', 'Jehet 12th, 4A 568', '1,250,875'],
  ['f7', 'The rebuilding fair', 'Umbaeos 1st, 4A 600', '1,250,907'],
  ['f8', 'The harvest', 'Kusha 2nd, 4A 610', '1,250,917'],
];

let w: F14World;
let built: Record<string, any>;
beforeAll(async () => {
  w = await f14World({
    rows: { before: BEFORE, after: AFTER },
    seed: (world) => {
      for (const [id, name] of [
        [L.fourth, '[BSRC] Treaty of the Fourth Age'],
        [L.older, '[BSRC] The Long War'],
        [L.quiet, '[BSRC] Harvest Customs'],
        [L.scoped, '[BSRC] Lineage of Kings'],
      ] as const)
        world.repo.seed({ id, name, parentId: C.humans, referenceType: 'General Source', tags: ['CANON'] });
    },
  });
  const scope = (id: string, temporal: string) =>
    w.sidebars.page(id, [
      SidebarModel.kv(
        `kv${id}`.slice(0, 8),
        'PROPERTIES',
        IDENTITY_KEYS.map(
          (k) =>
            [
              k,
              (
                {
                  Status: 'Authoritative',
                  'Continuity Type': 'CANON',
                  Continuity: 'Main',
                  'Reference Type': 'General Source',
                  'Temporal Scope': temporal,
                } as Record<string, string>
              )[k] ?? '',
            ] as [string, string],
        ),
      ),
    ]);
  w.setBody(L.fourth, [
    // Rule 1: no year, no finding.
    para('r1a', t('The envoys returned on Sarias 25th of the same year.')),
    para('r1b', t('On Camue 1st the gates were opened.')),
    para('r1c', t('The fleet sailed approximately Azah 24th, as the logs say.')),
    para('r1d', t('The fair ran Kumikas 19th–25th each spring.')),
    // Rule 1: still unreadable (a legacy era; a year missing its era).
    para('r1e', t('The old reckoning began on Pahan 1st, 3E 139.')),
    para('r1f', t('A stone reads Selaphos 636.')),
    // Rule 1: a comma left out, read and classified normally (a current Fourth Age date: no finding).
    para('r1g', t('The scribes met on Camue 20th 4A 90 to copy it.')),
    // Rule 2: the Fourth Age at the mention's precision (refined within the year, deleted beside a kept row).
    para('r2a', t('The treaty was signed on Selaphos 10th, 4A 566.')),
    para('r2b', t('In 4A 566 the treaty held.')),
    para('r2c', t('The charter dates from 4A 563.')),
    para('r2d', t('The muster lasted 4A 565-568.')),
    para('r2e', t('The fire and the fair, c. 4A 600–603, changed the city.')),
    // Rule 3: between two Third Age rows that did not move.
    para('r3a', t('The flood waters stood Kumikas 19th–25th, 3A 246.')),
    // Rule 4: a duration on a page with no date of a compressed age (and a Fourth Age Temporal Scope).
    para('r4a', t('The treaty lasted 2,000 years in the telling.')),
  ]);
  scope(L.fourth, 'Isar 15th, 4A 566 – 4A 610');
  w.setBody(L.older, [
    // Rule 1: a comma left out of an old date: fixable as any old date (the form kept).
    para('o1', t('The long war began on Azah 2nd 2A 6,000 at the river.')),
    // Rule 2's positive: an old row moved away from the key a current row now holds.
    para('o2', t('The second war is remembered for 2A 6,000.')),
    // Rule 3's positive: between two First Age rows that both moved.
    para('o3', t('The kings ruled from 1A 9,500 onwards.')),
    // Rule 4: a duration listed (the page mentions a Second Age date).
    para('o4', t('The war lasted 3,000 years.')),
  ]);
  scope(L.older, '2A 6,000');
  w.setBody(L.quiet, [para('q1', t('The custom is 1,200 years old.'))]);
  scope(L.quiet, 'Fourth Arkonan Age');
  w.setBody(L.scoped, [para('s1', t('The line endured 5,000 years.'))]);
  scope(L.scoped, 'From the Second Arkonan Age to the Fourth Arkonan Age');
  w.rebuildTree();
  const { before } = await w.migrate();
  built = (
    await ownerClient(w).post('/chronology/migration-map', {
      confirm: true,
      project: PROJECT,
      snapshotId: before,
    })
  ).json;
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
const onBlock = (block: string) => prose().filter((f) => f.blockId === block);
const brief = (fs: readonly Finding[]) => fs.map((f) => `${f.code}:${String(f.evidence.mention)}`);

describe('rule 1: a date with no year is not a finding', () => {
  it('a month and day alone (of the same year, before words, after a qualifier, a day range) are no finding', () => {
    for (const b of ['r1a', 'r1b', 'r1c', 'r1d']) expect(brief(onBlock(b)), b).toEqual([]);
  });
  it('a legacy era, and a year missing its era, stay unreadable', () => {
    expect(brief(onBlock('r1e'))).toEqual(['chronology_prose_unreadable:Pahan 1st']);
    expect(brief(onBlock('r1f'))).toEqual(['chronology_prose_unreadable:Selaphos 636']);
  });
  it('a date with its comma left out is read: a current date is no finding, an old one is fixed in its own form', () => {
    expect(brief(onBlock('r1g'))).toEqual([]);
    const f = onBlock('o1');
    expect(brief(f)).toEqual(['chronology_prose_old_date:Azah 2nd 2A 6,000']);
    expect(f[0]!.evidence.new).toBe('Azah 2nd 2A 3,000');
  });
});

describe('rule 2: held by an old and a current row, compared at the mention’s precision', () => {
  it('the Fourth Age’s refinements within the year and its deleted rows make nothing ambiguous', () => {
    for (const b of ['r2a', 'r2b', 'r2c', 'r2d', 'r2e']) expect(brief(onBlock(b)), b).toEqual([]);
  });
  it('an old row of the key moved away and a current row holds it: settled by the year rule (v3 F14.2, A2)', () => {
    // F14.1 reported this as "could be either". v3 F14.2 (A2): a year that still holds a current row stands as current
    // unless the event's words clearly choose a moved old row; here they do not ("war" is both rows' word), so it is no
    // finding, counted as resolved. The day-precision "could be either" is test/f14/event-words.test.ts's.
    expect(brief(onBlock('o2'))).toEqual([]);
    const run = w.stack.runtime.chronologyProse.lastRun(PROJECT);
    expect(run?.coverage.resolvedAsCurrent).toBeGreaterThanOrEqual(1);
  });
});

describe('rule 3: an interpolation only between two rows that both moved', () => {
  it('a range between two Third Age rows that did not move is no finding', () => {
    expect(brief(onBlock('r3a'))).toEqual([]);
  });
  it('a date between two First Age rows that moved is suggested', () => {
    const f = onBlock('o3');
    expect(brief(f)).toEqual(['chronology_prose_review:1A 9,500']);
    expect(f[0]!.evidence.why).toBe('interpolated');
  });
});

describe('rule 4: a duration only where the compressed ages are in view', () => {
  it('is listed on a page that mentions a compressed age’s date, or whose Temporal Scope reaches into one', () => {
    expect(onBlock('o4').map((f) => f.evidence.why)).toEqual(['duration']);
    expect(onBlock('s1').map((f) => f.evidence.why)).toEqual(['duration']);
  });
  it('is not listed on a page of the later ages only, and the coverage says how many were left out', () => {
    expect(onBlock('r4a')).toEqual([]);
    expect(onBlock('q1')).toEqual([]);
    const run = w.stack.runtime.chronologyProse.lastRun(PROJECT);
    expect(run?.coverage.durationMinYears).toBe(1000);
    expect(run?.coverage.notes.join(' ')).toMatch(/2 durations not listed: .*\(AA, 1A, 2A\)/);
  });
});

describe('rule 5: the map names the old date its structural reader could not read', () => {
  it('counts it and lists it on the panel', async () => {
    expect(built.map.counts.oldUnreadable).toBe(1);
    const r = (await ownerClient(w).get(`/chronology/migration-map?project=${PROJECT}`)).json;
    expect(r.oldUnreadable).toEqual([
      { rowId: 'x1', age: 'Fourth Age', text: 'Pahan 1st, 3E 139', kcy: null },
    ]);
  });
});
