/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- the service's JSON answers */
/**
 * C1.1 (ADR 0099, addendum 10): a large subject's context at every offset. Mehrana al-Khalid has 6,633 passages, and
 * inconsistency_subject_context timed out from offset 3,000: each passage's changedAt normalised every snapshot of its
 * page again, so a page of the context on long, much-snapshotted pages took minutes. Here a subject named in 7,000
 * passages (80 long pages of 100 sentences each, some archived, every page with 30 snapshots of about 15 kB): the whole context pages
 * through quickly, each page piece's history is read once, a deep offset read again comes from the cache, and the
 * filters narrow it. Synthetic (./../inconsistencies/scale-world.ts); never LegendKeeper.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Inconsistencies } from '../../src/inconsistencies/service.js';
import type { HistoryState } from '../../src/inconsistencies/evidence.js';
import { PROJECT, scaleWorld, type ScaleUnit, type ScaleWorld } from '../inconsistencies/scale-world.js';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 240_000 });

const PAGES = 80;
const PER_PAGE = 100;
const STATES = 30;

let s: ScaleWorld;
let inc: Inconsistencies;
let historyReads = 0;
const bigPages: string[] = [];

beforeAll(() => {
  s = scaleWorld({ subjects: 40, lorePages: 140 });
  const hero = s.hero.name;
  for (const pageId of s.lore.slice(20, 20 + PAGES)) {
    const units: ScaleUnit[] = [];
    for (let i = 0; i < PER_PAGE; i++)
      units.push({
        unit: 'text',
        text: `${hero} rode to the ford of ${pageId} in the ${i + 1}th spring, and the herders remember it well.`,
        documentId: `doc-${pageId}`,
        blockId: `b${i}`,
        field: null,
        section: null,
      });
    s.editPage(pageId, units);
    bigPages.push(pageId);
  }
  // Each page piece: 30 snapshots of its text and some more, about 15 kB each (newest first).
  const pieceHistory = (_project: string, pageId: string): Promise<HistoryState[]> => {
    historyReads++;
    const text = s
      .unitsOf(pageId)
      .map((u) => u.text)
      .join('\n');
    const padding = ' Older notes of the herders, kept as they were.'.repeat(
      Math.max(0, 15_000 - text.length) / 48,
    );
    return Promise.resolve(
      Array.from({ length: STATES }, (_, i) => ({
        takenAt: Date.UTC(2026, 10, 30 - i),
        text: i < STATES - 2 ? `${text}${padding}` : padding,
      })),
    );
  };
  inc = new Inconsistencies({ ...s.deps, pieceHistory });
}, 240_000);
afterAll(() => s?.close());

describe('a subject of 7,000 passages', () => {
  it('pages through to the end quickly; each page piece’s history is read once', async () => {
    const times: number[] = [];
    let offset = 0;
    let total: number;
    let seen = 0;
    for (;;) {
      const t0 = performance.now();
      const r = (await inc.context(PROJECT, s.hero.key, { limit: 500, offset })) as any;
      times.push(performance.now() - t0);
      total = r.total as number;
      seen += (r.passages as unknown[]).length;
      if (r.nextOffset === null) break;
      offset = r.nextOffset as number;
    }
    expect(total).toBeGreaterThanOrEqual(7_000);
    expect(seen).toBe(total);
    // Before C1.1 a page of 500 passages here took tens of seconds; each now takes well under a few seconds, and the
    // deepest no longer than the first by much.
    expect(Math.max(...times), JSON.stringify(times.map(Math.round))).toBeLessThan(5_000);
    // One history read per page piece (the long pages, and the few others naming the subject).
    expect(historyReads).toBeLessThanOrEqual(PAGES + 200);
  });

  it('a deep offset read again comes from the cache: no history read, quick', async () => {
    const before = historyReads;
    const t0 = performance.now();
    const r = (await inc.context(PROJECT, s.hero.key, { limit: 500, offset: 6_500 })) as any;
    expect(performance.now() - t0).toBeLessThan(2_000);
    expect((r.passages as unknown[]).length).toBeGreaterThan(0);
    expect(historyReads).toBe(before);
    // The evidence is there: the words stood since before the last two snapshots.
    expect(r.passages.some((p: any) => typeof p.changedAt === 'string')).toBe(true);
  });

  it('the filters: one page, authority or elsewhere, a term', async () => {
    const page = bigPages[5]!;
    const one = (await inc.context(PROJECT, s.hero.key, { limit: 500, offset: 0, page })) as any;
    expect(one.total).toBe(PER_PAGE);
    expect(one.unfiltered).toBeGreaterThanOrEqual(7_000);
    expect(new Set(one.passages.map((p: any) => p.page.id))).toEqual(new Set([page]));
    const auth = (await inc.context(PROJECT, s.hero.key, {
      limit: 500,
      offset: 0,
      where: 'authority',
    })) as any;
    expect(auth.passages.every((p: any) => p.authority === true)).toBe(true);
    const elsewhere = (await inc.context(PROJECT, s.hero.key, {
      limit: 10,
      offset: 0,
      where: 'elsewhere',
    })) as any;
    expect(auth.total + elsewhere.total).toBe(one.unfiltered);
    const term = (await inc.context(PROJECT, s.hero.key, {
      limit: 500,
      offset: 0,
      term: `ford of ${bigPages[7]!}`,
    })) as any;
    expect(term.total).toBe(PER_PAGE);
    expect(term.filter).toEqual({ term: `ford of ${bigPages[7]!}` });
  });
});
