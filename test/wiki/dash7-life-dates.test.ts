/**
 * DASH-7 (#329): a link's preview gives one life's dates, and a death that was undone is not the end of a life.
 *
 * - The preview's span is the life open at the date read, else the latest begun by then; for someone alive then,
 *   “born …” with no death; for a person with several lives, which one (“second life, born 5A 906”).
 * - A death with a resuscitation is an episode: the life ends at its last death without one (W4d.3, ADR 0130), on the
 *   card and in the life switcher.
 * - One life, no lives, and an event's date are as before.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { DateSpec } from '../../src/wiki/dates.js';
import { seededRandom } from '../../src/wiki/ids.js';
import { entityPage, linkPreview, readDate } from '../../src/wiki/reader.js';
import { WikiService } from '../../src/wiki/service.js';
import { textDate } from '../../src/wiki/written-dates.js';
import { buildReaderWorld, type ReaderWorld } from './reader-world.js';

const W = 'arkona';
const OWNER = { author: 'owner' };

let svc: WikiService;
let x: ReaderWorld;
let d: (text: string) => DateSpec;
beforeEach(() => {
  let now = Date.UTC(2026, 11, 24);
  svc = WikiService.open(':memory:', {
    now: () => (now += 1000),
    random: seededRandom(29),
    liveChecks: true,
  });
  x = buildReaderWorld(svc, W);
  d = (text) => {
    const r = textDate(svc.calendar(W), text);
    if ('why' in r) throw new Error(r.why);
    return r.date;
  };
});

const span = (ref: string, at?: string) => linkPreview(svc, W, ref, readDate(svc, W, at)).span;
const person = (name: string, lives: { born?: string; died?: { date: string; end?: string }[] }[]) => {
  const refs = svc.edit(W, OWNER, [
    { op: 'create_entity', ref: '$p', type: 'character', name, firstLife: '$l0' },
    ...lives.slice(1).map((_, i) => ({
      op: 'create_entity' as const,
      ref: `$l${i + 1}`,
      type: 'incarnation',
      person: '$p',
      name,
    })),
    ...lives.flatMap((l, i) => [
      ...(l.born
        ? [{ op: 'set_fact' as const, subject: `$l${i}`, property: 'born', value: { date: d(l.born) } }]
        : []),
      ...(l.died ?? []).map((death) => ({
        op: 'set_fact' as const,
        subject: `$l${i}`,
        property: 'died',
        value: { date: d(death.date) },
        ...(death.end ? { end: d(death.end) } : {}),
      })),
    ]),
  ]).refs as Record<string, string>;
  return refs.$p!;
};

describe('DASH-7: one life’s dates on the card', () => {
  it('DASH-7 a person in a second life is shown alive', () => {
    expect(span(x.mehrana)).toBe('second life, born 5A 906');
    // As of a date in the first life: the first life's dates, and alive then.
    expect(span(x.mehrana, '5A 890')).toBe('first life, born 5A 880');
  });

  it('DASH-7 between two lives, the card gives the life that ended', () => {
    const p = person('Idris Qamar', [{ born: '5A 850', died: [{ date: '5A 880' }] }, { born: '5A 900' }]);
    expect(span(p, '5A 890')).toBe('first life, 5A 850 – 5A 880');
    expect(span(p)).toBe('second life, born 5A 900');
    // Before either life: the first, with its dates.
    expect(span(p, '5A 800')).toBe('first life, 5A 850 – 5A 880');
  });

  it('DASH-7 a resuscitation doesn’t end a life, and a later death does', () => {
    const p = person('Saba Rahim', [
      { born: '5A 800', died: [{ date: '5A 850', end: '5A 851' }, { date: '5A 870' }] },
    ]);
    expect(span(p)).toBe('5A 800 – 5A 870');
    expect(span(p, '5A 860')).toBe('born 5A 800');
    const life = entityPage(svc, W, p, readDate(svc, W, undefined), { onPerson: true }).lives;
    expect(life.map((l) => l.dates)).toEqual(['5A 800 – 5A 870']);

    // While alive again, the life has no death.
    const q = person('Nasim Hadi', [{ born: '5A 800', died: [{ date: '5A 850', end: '5A 851' }] }]);
    expect(span(q)).toBe('born 5A 800');
    const life2 = entityPage(svc, W, q, readDate(svc, W, undefined), { onPerson: true }).lives;
    expect(life2.map((l) => l.dates)).toEqual(['from 5A 800']);
  });

  it('DASH-7 one life, no lives, and an event’s date are as before', () => {
    const one = person('Layla Farouk', [{ born: '5A 820', died: [{ date: '5A 860' }] }]);
    expect(span(one)).toBe('5A 820 – 5A 860');
    expect(span(x.coronation)).toBe('5A 890');
    const none = svc.edit(W, OWNER, [
      { op: 'create_entity', ref: '$n', type: 'place', name: 'Oasis of Tamar' },
    ]).refs.$n!;
    expect(span(none)).toBeNull();
  });
});
