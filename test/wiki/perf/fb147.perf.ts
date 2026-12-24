/**
 * FB-147 (the owner's decision of 22 December 2026): the reader's Life tab stays fast. A world of its own:
 *
 * - an ordinary character (two lives, four names, a dozen dated facts, two relationships, four events): p95 under 150 ms;
 * - a full one (one life, ten names, 500 events and 100 relationships, 120 dated facts): p95 under 300 ms.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { lifeTab } from '../../../src/wiki/life-tab.js';
import { readDate, type ReaderDate } from '../../../src/wiki/reader.js';
import { WikiService } from '../../../src/wiki/service.js';
import { seededRandom } from '../../../src/wiki/ids.js';
import { textDate } from '../../../src/wiki/written-dates.js';
import type { DateSpec } from '../../../src/wiki/dates.js';
import { buildReaderWorld } from '../reader-world.js';
import { addLifeTabWorld } from '../life-tab-world.js';
import { MULTIPLIER, record, sample, stats, summarise } from './results.js';

const W = 'arkona';
let svc: WikiService;
let ordinary: string;
let full: string;
let date: ReaderDate;

beforeAll(() => {
  let t = Date.UTC(2026, 11, 24);
  svc = WikiService.open(':memory:', {
    now: () => (t += 1000),
    random: seededRandom(147),
    liveChecks: false,
  });
  buildReaderWorld(svc, W);
  ordinary = addLifeTabWorld(svc, W).aria;
  const d = (text: string): DateSpec => {
    const r = textDate(svc.calendar(W), text);
    if ('why' in r) throw new Error(r.why);
    return r.date;
  };
  const ops: Parameters<WikiService['edit']>[2][number][] = [
    { op: 'create_entity', ref: '$p', type: 'character', name: 'Name 0', firstLife: '$l' },
    { op: 'set_fact', subject: '$l', property: 'born', value: { date: d('5A 400') } },
    { op: 'create_entity', ref: '$polity', type: 'polity', name: 'The Long Realm' },
  ];
  for (let i = 0; i < 500; i++)
    ops.push(
      { op: 'create_entity', ref: `$e${i}`, type: 'event', name: `Event ${i}` },
      { op: 'set_fact', subject: `$e${i}`, property: 'date', value: { date: d(`5A ${400 + (i % 500)}`) } },
      { op: 'link', from: `$e${i}`, property: 'participant', to: '$l' },
    );
  for (let i = 0; i < 100; i++)
    ops.push(
      { op: 'create_entity', ref: `$o${i}`, type: 'character', name: `Other ${i}`, firstLife: `$ol${i}` },
      { op: 'create_entity', ref: `$r${i}`, type: 'relationship', name: `Tie ${i}` },
      { op: 'link', from: `$r${i}`, property: 'participant', to: '$l', start: d(`5A ${410 + i * 4}`) },
      { op: 'link', from: `$r${i}`, property: 'participant', to: `$ol${i}` },
      {
        op: 'set_fact',
        subject: `$r${i}`,
        property: 'phase',
        value: { text: 'Friends' },
        start: d(`5A ${410 + i * 4}`),
      },
    );
  for (let i = 0; i < 120; i++)
    ops.push({
      op: 'link',
      from: '$l',
      property: i % 2 ? 'member_of' : 'allegiance',
      to: '$polity',
      start: d(`5A ${402 + i * 4}`),
      end: d(`5A ${404 + i * 4}`),
    });
  const r = svc.edit(W, { author: 'importer' }, ops).refs;
  full = r.$p!;
  for (let i = 1; i < 10; i++)
    svc.edit(W, { author: 'importer' }, [
      { op: 'rename_entity', entity: r.$l!, name: `Name ${i}`, start: d(`5A ${400 + i * 50}`) },
    ]);
  date = readDate(svc, W, '5A 880');
}, 600_000);
afterAll(() => {
  svc.close();
  summarise('Wiki performance budgets (FB-147: the Life tab)', `Budget multiplier ${MULTIPLIER}.`);
});

const budget = (name: string, xs: number[], limit: number) => {
  const m = record({ name, unit: 'ms', ...stats(xs), budget: limit });
  console.log(`${name}: p50 ${m.p50.toFixed(2)} ms, p95 ${m.p95.toFixed(2)} ms, max ${m.max.toFixed(2)} ms`);
  expect(m.p95, `${name} p95 (budget ${limit} ms × ${MULTIPLIER})`).toBeLessThanOrEqual(limit * MULTIPLIER);
};

describe('the Life tab', () => {
  it('an ordinary character: under 150 ms', () => {
    const xs = sample(100, () => {
      expect(lifeTab(svc, W, ordinary, date).lives).toHaveLength(2);
    });
    budget('Life tab: an ordinary character', xs, 150);
  });

  it('500 events and 100 relationships: under 300 ms', () => {
    const xs = sample(30, () => {
      const t = lifeTab(svc, W, full, date);
      expect(t.lives[0]!.chapters).toHaveLength(10);
    });
    budget('Life tab: 500 events and 100 relationships', xs, 300);
  });
});
