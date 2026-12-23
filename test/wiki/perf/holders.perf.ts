/**
 * FB-135 (the owner's decisions of 22 December 2026): the reader's “Holders and members” tab stays fast on a large
 * polity. A world of its own: 1,250 people, each with four facts naming one polity (member of, nationality, residence
 * and allegiance; a quarter undated, the rest over successive intervals, some ended), so 5,000 facts point at it.
 *
 * - The tab's first page (every section, 50 entries each, current first then Former): under 50 ms.
 * - Whether the page has the tab at all (the one `EXISTS` look): reported within the generated tabs' budget (W4a).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generatedTabs, holdersTab, readDate, type ReaderDate } from '../../../src/wiki/reader.js';
import { WikiService } from '../../../src/wiki/service.js';
import { seededRandom } from '../../../src/wiki/ids.js';
import { IMPORT_TYPES } from '../../../src/wiki/types.js';
import { textDate } from '../../../src/wiki/written-dates.js';
import type { DateSpec } from '../../../src/wiki/dates.js';
import { ARKONA_CALENDAR } from '../helpers.js';
import { MULTIPLIER, record, sample, stats, summarise } from './results.js';

const W = 'arkona';
const PEOPLE = 1_250;
let svc: WikiService;
let polity: string;
let date: ReaderDate;

beforeAll(() => {
  let t = Date.UTC(2026, 11, 22);
  svc = WikiService.open(':memory:', {
    now: () => (t += 1000),
    random: seededRandom(135),
    liveChecks: false,
  });
  svc.createWiki(W, 'Arkona', ARKONA_CALENDAR);
  for (const [key, def] of Object.entries(IMPORT_TYPES)) svc.defineType(W, key, def, { approved: true });
  const cal = svc.calendar(W);
  const d = (text: string): DateSpec => {
    const r = textDate(cal, text);
    if ('why' in r) throw new Error(r.why);
    return r.date;
  };
  svc.setPresent(W, d('5A 931') as Parameters<WikiService['setPresent']>[1]);
  polity = svc.edit(W, { author: 'importer' }, [
    { op: 'create_entity', ref: '$p', type: 'polity', name: 'Devlet-i Aliyye-i Mehraniye' },
  ]).refs.$p!;
  const props = ['member_of', 'nationality', 'residence', 'allegiance'];
  for (let from = 0; from < PEOPLE; from += 250) {
    const ops: Parameters<WikiService['edit']>[2][number][] = [];
    for (let i = from; i < Math.min(PEOPLE, from + 250); i++) {
      ops.push({
        op: 'create_entity',
        ref: `$c${i}`,
        type: 'character',
        name: `Subject ${i}`,
        firstLife: `$l${i}`,
      });
      for (const [k, property] of props.entries()) {
        const year = 600 + ((i * 7 + k * 13) % 320);
        const undated = i % 4 === 0;
        ops.push({
          op: 'link',
          from: `$l${i}`,
          property,
          to: polity,
          ...(undated ? {} : { start: d(`5A ${year}`) }),
          ...(!undated && i % 3 === 0 ? { end: d(`5A ${year + 5}`) } : {}),
        });
      }
    }
    svc.edit(W, { author: 'importer' }, ops);
  }
  date = readDate(svc, W, undefined);
}, 600_000);
afterAll(() => {
  svc.close();
  summarise('Wiki performance budgets (FB-135: Holders and members)', `Budget multiplier ${MULTIPLIER}.`);
});

const budget = (name: string, xs: number[], limit: number | null) => {
  const m = record({ name, unit: 'ms', ...stats(xs), budget: limit });
  console.log(`${name}: p50 ${m.p50.toFixed(2)} ms, p95 ${m.p95.toFixed(2)} ms, max ${m.max.toFixed(2)} ms`);
  if (limit !== null)
    expect(m.p95, `${name} p95 (budget ${limit} ms × ${MULTIPLIER})`).toBeLessThanOrEqual(limit * MULTIPLIER);
  return m;
};

describe('Holders and members on a polity 5,000 facts name', () => {
  it('the world has them', () => {
    const n = svc.db
      .prepare<[string], { n: number }>(
        'SELECT COUNT(*) AS n FROM facts WHERE deleted = 0 AND value_entity = (SELECT id FROM entities WHERE uid = ?)',
      )
      .get(polity)!.n;
    expect(n).toBe(PEOPLE * 4);
  });

  it('the first page of every section: under 50 ms', () => {
    const xs = sample(100, () => {
      const t = holdersTab(svc, W, polity, date);
      expect(t.sections.map((s) => s.label)).toEqual(['Nationals', 'Residents', 'Sworn to it', 'Members']);
      for (const s of t.sections) expect(s.entries).toHaveLength(50);
    });
    budget('Holders and members: the first page, 5,000 facts', xs, 50);
  });

  it('whether the page has the tab (one EXISTS look): reported', () => {
    const e = svc.store.entity(polity);
    const xs = sample(300, () => {
      expect(generatedTabs(svc, svc.wiki(W).id, e, false).map((g) => g.key)).toContain('holders');
    });
    budget('Holders and members: whether the tab shows', xs, null);
  });
});
