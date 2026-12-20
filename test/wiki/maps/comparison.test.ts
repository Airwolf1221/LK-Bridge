import { rmSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { comparisonEvents, mapComparison } from '../../../src/wiki/maps/comparison.js';
import { readDate } from '../../../src/wiki/reader.js';
import { mapWorld, WIKI, type FrozenMapWorld } from './map-world.js';

let world: FrozenMapWorld;
let refs: Record<string, string>;
const date = (year: number) => readDate(world.svc, WIKI, '4A ' + year);
const compare = (a: number, b: number) =>
  mapComparison(world.svc, WIKI, refs.$map!, refs.$kingdom!, date(a), date(b));

beforeAll(() => {
  world = mapWorld();
  const { svc } = world;
  const map = svc.db
    .prepare<[], { uid: string }>(
      "SELECT uid FROM entities WHERE display_name = 'Ranalore - Map' AND type_key = 'map'",
    )
    .get()!.uid;
  const pin = (entity: string, x: number, hidden = false) => ({
    op: 'add_feature',
    map,
    type: 'pin',
    name: 'Port',
    geometry: { point: [x, 30] },
    entity,
    hidden,
  });
  const d = (year: number) => date(year).spec;
  const event = (ref: string, name: string, year: number) => [
    { op: 'create_entity', ref, type: 'event', name },
    { op: 'set_fact', subject: ref, property: 'date', value: { date: d(year) } },
  ];
  const result = svc.edit(WIKI, { author: 'owner' }, [
    { op: 'create_entity', ref: '$kingdom', type: 'polity', name: 'The Crown' },
    { op: 'create_entity', ref: '$other', type: 'polity', name: 'The Crown', distinct: true },
    { op: 'create_entity', ref: '$port', type: 'place', name: 'South Port' },
    { op: 'create_entity', ref: '$also', type: 'place', name: 'South Port', distinct: true },
    { op: 'create_entity', ref: '$hidden', type: 'place', name: 'Hidden Harbour' },
    pin('$port', 10),
    pin('$port', 900),
    // The second place has no pin. The first is also pinned twice.
    { op: 'change_map', map, places: ['$port', '$also'] },
    pin('$hidden', 100, true),
    { op: 'link', from: '$hidden', property: 'controlled_by', to: '$kingdom', start: d(210) },
    { op: 'link', from: '$port', property: 'contained_in', to: '$also', start: d(210) },
    { op: 'link', from: '$port', property: 'controlled_by', to: '$kingdom', start: d(210), end: d(349) },
    { op: 'link', from: '$port', property: 'controlled_by', to: '$other', start: d(350) },
    { op: 'link', from: '$port', property: 'sovereign', to: '$kingdom', start: d(210) },
    { op: 'link', from: '$port', property: 'claimed_by', to: '$other' },
    { op: 'link', from: '$also', property: 'claimed_by', to: '$kingdom', start: d(350) },
    { op: 'link', from: '$also', property: 'claimed_by', to: '$other', start: d(210) },
    { op: 'link', ref: '$a', from: '$also', property: 'sovereign', to: '$kingdom', start: d(210) },
    { op: 'link', ref: '$b', from: '$also', property: 'sovereign', to: '$other', start: d(210) },
    {
      op: 'open_contest',
      subject: '$also',
      property: 'sovereign',
      facts: ['$a', '$b'],
      description: 'Two chronicles disagree.',
    },
    { op: 'create_entity', ref: '$person', type: 'character', name: 'The Envoy', firstLife: '$life' },
    ...event('$treaty', 'Treaty of the Port', 350),
    { op: 'link', from: '$treaty', property: 'place', to: '$port' },
    {
      op: 'set_fact',
      subject: '$treaty',
      property: 'participant',
      value: { entity: '$life' },
      role: 'witness',
      side: { text: 'Delegation' },
    },
    ...event('$absent', 'Transfer of command', 345),
    { op: 'link', from: '$absent', property: 'participant', to: '$kingdom' },
    ...event('$empty', 'Festival without participants', 340),
    { op: 'link', from: '$empty', property: 'place', to: '$port' },
    ...event('$elsewhere', 'A distant council', 325),
    { op: 'link', from: '$elsewhere', property: 'place', to: '$also' },
    { op: 'link', from: '$elsewhere', property: 'participant', to: '$kingdom' },
    { op: 'create_entity', ref: '$span', type: 'event', name: 'The blockade' },
    {
      op: 'set_fact',
      subject: '$span',
      property: 'date',
      value: { date: readDate(svc, WIKI, '4A 290 - 4A 310').spec },
    },
    { op: 'link', from: '$span', property: 'place', to: '$also' },
    { op: 'link', from: '$span', property: 'participant', to: '$kingdom' },
    ...event('$past', 'Earlier treaty', 299),
    { op: 'link', from: '$past', property: 'place', to: '$port' },
    { op: 'link', from: '$past', property: 'participant', to: '$life' },
  ]);
  refs = { ...result.refs, $map: map };
});
afterAll(() => {
  world.svc.close();
  rmSync(world.dir, { recursive: true, force: true });
});

describe('P-10 · compare a polity before and after a treaty', () => {
  it('keeps namesakes distinct and duplicate pins together, irrespective of geometry and containment', () => {
    const { rows } = compare(300, 400);
    expect(rows.map((r) => r.uid).sort()).toEqual([refs.$port, refs.$also].sort());
    const port = rows.find((r) => r.uid === refs.$port)!;
    expect(port.changes.map((c) => c.result)).toEqual(['changed', 'unchanged', 'uncertain']);
    expect(port.changes[0]).toMatchObject({
      before: [{ uid: refs.$kingdom }],
      after: [{ uid: refs.$other }],
    });
    const other = rows.find((r) => r.uid === refs.$also)!;
    expect(other.changes.map((c) => c.result)).toEqual(['missing coverage', 'contested', 'changed']);
    expect(other.changes[1]!.after.map((h) => h.truth)).toEqual(['contested', 'contested']);
    expect(other.changes[2]!.after).toHaveLength(2);
    expect(compare(400, 300).rows.find((r) => r.uid === refs.$port)!.changes[0]!.after[0]!.uid).toBe(
      refs.$kingdom,
    );
    expect(() => mapComparison(world.svc, WIKI, refs.$map!, refs.$port!, date(300), date(400))).toThrow(
      /polity/,
    );
  });

  it('includes events crossing an endpoint in timeline order and leaves the wiki untouched', () => {
    const changes = () => world.svc.db.prepare('SELECT total_changes() AS n').get();
    const before = changes();
    compare(300, 325);
    const events = comparisonEvents(world.svc, WIKI, refs.$also!, false, date(325), date(300));
    expect(events.map((e) => e.name)).toEqual(['The blockade', 'A distant council']);
    expect(changes()).toEqual(before);
  });

  it('requires both facts, preserves the recorded life, role and side, and separates unlocated polity events', () => {
    const located = comparisonEvents(world.svc, WIKI, refs.$port!, false, date(400), date(300));
    expect(located).toMatchObject([
      {
        name: 'Treaty of the Port',
        date: '4A 350',
        location: 'true',
        sides: [{ side: 'Delegation', participants: [{ uid: refs.$life, life: 1, role: 'witness' }] }],
      },
    ]);
    const unlocated = comparisonEvents(world.svc, WIKI, refs.$kingdom!, true, date(300), date(400));
    expect(unlocated.map((e) => e.name)).toEqual(['Transfer of command']);
  });
});
