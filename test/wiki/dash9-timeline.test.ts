/**
 * DASH-9 (brief #331): a lane typed as a name two pages share asks which, and the timeline's other lanes are drawn (it
 * was “Something went wrong on the server” for the whole timeline). Fixtures only: the timeline world.
 */
import { describe, expect, it } from 'vitest';
import { readDate } from '../../src/wiki/reader.js';
import { timelineView } from '../../src/wiki/timeline.js';
import { freshWiki, WIKI } from './helpers.js';
import { buildTimelineWorld } from './w5b1-timeline-world.js';

describe('DASH-9', () => {
  it('DASH-9 an ambiguous lane doesn’t break the others', () => {
    const svc = freshWiki(331);
    const w = buildTimelineWorld(svc, WIKI);
    const made = svc.edit(WIKI, { author: 'owner' }, [
      { op: 'create_entity', type: 'character', name: 'Aren Hollow', ref: '$a' },
      { op: 'create_entity', type: 'place', name: 'Aren Hollow', ref: '$b', distinct: true },
    ]).refs;
    const asOf = readDate(svc, WIKI, null);
    const v = timelineView(svc, WIKI, {
      lanes: [
        { kind: 'entity', entity: 'Aren Hollow' },
        { kind: 'entity', entity: w.kael },
        { kind: 'all', participant: 'Aren Hollow' },
      ],
      asOf,
    });
    const [shared, kael, all] = v.lanes;
    expect(shared!.ambiguous?.ref).toBe('Aren Hollow');
    expect(shared!.ambiguous?.choices.map((c) => c.uid).sort()).toEqual([made.$a, made.$b].sort());
    expect(shared!.rows).toEqual([]);
    expect(shared!.gone).toBeUndefined();
    // The other lanes are drawn.
    expect(kael!.name).toBe('Kael Dorn');
    expect(kael!.rows.some((r) => r.marks.length > 0)).toBe(true);
    // The whole wiki narrowed to a participant typed as the shared name asks the same.
    expect(all!.ambiguous?.choices).toHaveLength(2);
    expect(all!.rows).toEqual([]);
  });
});
