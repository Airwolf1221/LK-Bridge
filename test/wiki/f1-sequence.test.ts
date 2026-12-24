/* eslint-disable @typescript-eslint/no-unsafe-member-access -- MCP responses */
import { expect, it } from 'vitest';
import { checkedWiki, day, WIKI, yearOf } from './helpers.js';
import { AGENT, OWNER, toolsOf, call } from './w5a-tools.js';
import { entityPage, readDate } from '../../src/wiki/reader.js';
import { timelineView } from '../../src/wiki/timeline.js';
import { moveEvent } from '../../src/wiki/owner-pages.js';
import { makeTimeline, readTimeline } from '../../src/wiki/timelines.js';
import { runUpgrades, EVENT_AFTER, SAVED_FACT_ROWS } from '../../src/wiki/upgrades.js';
import { buildTimelineWorld } from './w5b1-timeline-world.js';
import type { DateSpec } from '../../src/wiki/dates.js';

const date = day(5400, 'jan', 10);
const link = (subject: string, entity: string) => ({
  op: 'set_fact',
  subject,
  property: 'after',
  value: { entity },
});
function world() {
  const w = checkedWiki();
  w.setPresent(WIKI, day(5410, 'jan', 1));
  const make = (name: string, d: DateSpec = date) =>
    w.edit(WIKI, AGENT, [
      { op: 'create_entity', type: 'event', name, ref: '$e', distinct: true },
      { op: 'set_fact', subject: '$e', property: 'date', value: { date: d } },
    ]).refs.$e!;
  const asOf = readDate(w, WIKI, null);
  const view = () =>
    timelineView(w, WIKI, { lanes: [{ kind: 'all' }], asOf, list: true }).lanes[0]!.rows[0]!.marks;
  const order = () => view().map((m) => m.entity);
  const flags = () => w.findings(WIKI, { kind: 'sequence', state: 'open' }).findings;
  return { w, make, order, flags, asOf, view };
}
it('uses recording order, then links across overlapping ranges, leaving the dates intact', () => {
  const { w, make, order, view } = world();
  const z = make('Zephyr'),
    a = make('Amber'),
    year = make('Return', yearOf(5400));
  expect(order()).toEqual([year, z, a]);
  w.edit(WIKI, AGENT, [link(z, a), link(year, z)]);
  expect(order()).toEqual([a, z, year]);
  expect(view().at(-1)?.precision).toBe('year');
  expect(w.chronologyView(WIKI).events.map((e) => e.uid)).toEqual(order());
});
it('wiki_set_facts records multiple predecessors, wiki_entity and wiki_timeline show both directions, and Revert removes them', async () => {
  const { w, make, order, asOf } = world();
  const a = make('Victory'),
    b = make('Attack'),
    c = make('Assault');
  const tools = toolsOf(w);
  const r = await call(tools, 'wiki_set_facts', {
    entity: a,
    facts: [b, c].map((entity) => ({ property: 'after', value: { entity }, note: 'Then came the victory.' })),
  });
  expect(r.isError, r.text).toBe(false);
  expect(order()).toEqual([b, c, a]);
  expect((await call(tools, 'wiki_entity', { entity: b })).body.followedBy).toMatchObject([{ uid: a }]);
  expect((await call(tools, 'wiki_entity', { entity: a })).body.after).toHaveLength(2);
  expect(entityPage(w, WIKI, b, asOf).sidebar.links).toContainEqual(
    expect.objectContaining({ rel: 'Followed by', name: 'Victory' }),
  );
  const timeline = await call(tools, 'wiki_timeline', { action: 'read', all: {} });
  expect(timeline.body.marks).toMatchObject([
    { uid: b, followedBy: [{ uid: a }] },
    { uid: c },
    { uid: a, after: [{ uid: b }, { uid: c }] },
  ]);
  w.revert(WIKI, r.body.revision as string, OWNER);
  expect(order()).toEqual([a, b, c]);
  expect(w.entity(WIKI, b).followedBy).toBeUndefined();
});
it('names cycles and links against dates, including the end of a span', () => {
  const { w, make, order, flags } = world();
  const a = make('Attack'),
    b = make('Retreat'),
    c = make('War', { kind: 'span', from: day(5400, 'jan', 1), to: day(5400, 'jan', 11) });
  const r = w.edit(WIKI, AGENT, [link(a, b), link(b, a), link(a, c)]);
  expect(
    flags()
      .map((f) => f.text)
      .join(' '),
  ).toMatch(/Cycle.*Attack.*Retreat.*f_/);
  expect(
    flags()
      .map((f) => f.text)
      .join(' '),
  ).toMatch(/dates disagree.*Attack.*War.*f_/);
  expect(order()).toEqual([c, a, b]);
  w.revert(WIKI, r.revision, OWNER);
  expect(flags()).toEqual([]);
});
it('moves each way, refuses stale moves and contradictory orders, drops the ranks with the last link, and reverts both', () => {
  const { w, make, order, flags } = world();
  const z = make('Zephyr'),
    a = make('Amber'),
    b = make('River');
  const move = (direction: 'earlier' | 'later') => moveEvent(w, WIKI, { event: a, direction, neighbour: z });
  const first = move('earlier');
  expect(order()).toEqual([a, z, b]);
  expect(flags()).toHaveLength(3);
  expect(flags()[0]!.text).toContain('ordered by hand: record before-and-after links');
  expect(() => move('earlier')).toThrow(/changed/);
  const second = move('later');
  expect(order()).toEqual([z, a, b]);
  w.revert(WIKI, second.revision, OWNER);
  expect(order()).toEqual([a, z, b]);
  const partial = w.edit(WIKI, AGENT, [link(z, a)]);
  expect(flags()).toHaveLength(3);
  expect(() => w.edit(WIKI, OWNER, [{ op: 'order_day', events: [z, a, b] }])).toThrow(/disagrees/);
  const complete = w.edit(WIKI, AGENT, [link(b, z)]);
  expect(flags()).toEqual([]);
  expect(w.store.entityState(w.store.entity(z)).dayOrder).toBeUndefined();
  w.revert(WIKI, complete.revision, OWNER);
  expect(flags()).toHaveLength(3);
  expect(w.store.entityState(w.store.entity(z)).dayOrder).toBeTruthy();
  w.revert(WIKI, partial.revision, OWNER);
  w.revert(WIKI, first.revision, OWNER);
  expect(order()).toEqual([z, a, b]);
  expect(flags()).toEqual([]);
});
it('moves an untimed event either side of a known time without reversing two known times', () => {
  const { w, make, order } = world();
  const morning = make('Dawn', { ...date, hour: 6, minute: 0 });
  const noon = make('Noon', { ...date, hour: 12, minute: 0 });
  const free = make('Arrival');
  const ask = (events: string[]) =>
    w.edit(WIKI, AGENT, [{ op: 'order_day', events, ownerWords: 'Put the arrival at this point.' }]);
  expect(() => w.edit(WIKI, AGENT, [{ op: 'order_day', events: [morning, free, noon] }])).toThrow(/owner/);
  ask([morning, free, noon]);
  expect(order()).toEqual([morning, free, noon]);
  ask([morning, noon, free]);
  expect(order()).toEqual([morning, noon, free]);
  ask([free, morning, noon]);
  expect(order()).toEqual([free, morning, noon]);
  expect(() => ask([noon, morning, free])).toThrow(/disagrees/);
});
it('closes just the flags whose places are settled and keeps the other ranks', () => {
  const { w, make, flags, order } = world();
  const a = make('Attack'),
    b = make('Ambush'),
    c = make('Siege');
  w.edit(WIKI, OWNER, [{ op: 'order_day', events: [c, b, a] }]);
  w.edit(WIKI, AGENT, [link(a, c), link(b, c)]);
  expect(flags()).toHaveLength(2);
  expect(w.store.entityState(w.store.entity(c)).dayOrder).toBeUndefined();
  expect(order()).toEqual([c, b, a]);
  w.edit(WIKI, AGENT, [link(b, a)]);
  expect(flags()).toHaveLength(0);
  expect(order()).toEqual([c, a, b]);
});
it('FB-129 a hand-ordered event inside a same-day span needs no link to it', () => {
  const { w, make, flags, order } = world();
  const phase = make('Phase II', { kind: 'span', from: date, to: day(5400, 'jan', 13) });
  const arrival = make('Arrival at the library');
  const scholars = make('Scholarly institutions', { kind: 'span', from: date, to: day(5400, 'jan', 12) });
  const visit = make('Visit to the library');
  w.edit(WIKI, OWNER, [{ op: 'order_day', events: [phase, arrival, visit, scholars] }]);
  // The spans start the day and end after it, so no link to them could agree with the dates.
  // Only the two single-day events still need placing against each other.
  expect(flags().map((f) => f.text)).toEqual(
    expect.arrayContaining([expect.stringContaining('“Arrival at the library” ordered by hand')]),
  );
  expect(flags()).toHaveLength(2);
  w.edit(WIKI, AGENT, [link(visit, arrival)]);
  expect(flags()).toEqual([]);
  // Nothing but the owner's rank places the visit against the spans, so the rank stays.
  expect(order()).toEqual([phase, arrival, visit, scholars]);
  expect(w.store.entityState(w.store.entity(visit)).dayOrder).toBeTruthy();
});
it('FB-129 two single-day events ordered by hand still need a link, and linked ones still clear', () => {
  const { w, make, flags } = world();
  const a = make('Attack'),
    b = make('Ambush');
  w.edit(WIKI, OWNER, [{ op: 'order_day', events: [b, a] }]);
  expect(flags()).toHaveLength(2);
  expect(flags()[0]!.text).toContain('ordered by hand: record before-and-after links');
  w.edit(WIKI, AGENT, [link(a, b)]);
  expect(flags()).toEqual([]);
  expect(w.store.entityState(w.store.entity(a)).dayOrder).toBeUndefined();
});
it('keeps facts in saved rows alone, counts the timelines once and keeps life bands', () => {
  const w = checkedWiki();
  const t = buildTimelineWorld(w, WIKI);
  const asOf = readDate(w, WIKI, null);
  const lanes = [
    { kind: 'entity' as const, entity: t.kael, rows: { title: true, office: true } },
    { kind: 'entity' as const, entity: t.mehrana },
    { kind: 'all' as const },
  ];
  const saved = makeTimeline(w, WIKI, { title: 'Titles', lanes }).timeline!;
  makeTimeline(w, WIKI, { title: 'Events', lanes: [{ kind: 'entity', entity: t.kael }] });
  for (const list of [false, true]) {
    const v = timelineView(w, WIKI, { lanes, asOf, list });
    expect(v.lanes[0]!.bands).toHaveLength(2);
    for (const l of v.lanes) {
      expect(l.rows.map((r) => r.key)).toEqual(['events']);
      expect(l.rows[0]!.marks.every((m) => m.kind === 'event')).toBe(true);
      expect(l).not.toHaveProperty('switches');
    }
  }
  expect(readTimeline(w, WIKI, saved.uid, asOf).view.lanes[0]!.rows.map((r) => r.key)).toContain('title');
  const legacy = makeTimeline(w, WIKI, {
    title: 'Before 0036',
    lanes: [{ kind: 'entity', entity: t.kael }],
  }).timeline!;
  w.db.prepare('UPDATE timelines SET legacy_rows=1 WHERE uid=?').run(legacy.uid);
  expect(readTimeline(w, WIKI, legacy.uid, asOf).view.lanes[0]!.rows.map((r) => r.key)).toContain('office');
  const modified = timelineView(w, WIKI, {
    asOf,
    lanes: [{ kind: 'entity', entity: t.kael, rows: { species: true } }],
    saved: { legacy: true, lanes: [{ kind: 'entity', entity: t.kael }] },
  });
  expect(modified.lanes[0]!.rows.map((r) => r.key)).toEqual(['events']);
  expect(runUpgrades(w, [SAVED_FACT_ROWS])[0]!.counts).toEqual({ saved: 3, withFactRows: 2 });
  expect(runUpgrades(w, [SAVED_FACT_ROWS])).toEqual([]);
});
it('keeps a date alone off the generated tabs and carries links on undated agent items', async () => {
  const { w, make, asOf } = world();
  const a = make('Dawn');
  expect(entityPage(w, WIKI, a, asOf).generated.map((g) => g.label)).not.toContain('Lived timeline');
  const b = w.edit(WIKI, AGENT, [
    { op: 'create_entity', type: 'event', name: 'Arrival', ref: '$b' },
    link('$b', a),
  ]).refs.$b!;
  const r = await call(toolsOf(w), 'wiki_timeline', { action: 'read', all: {} });
  expect(r.body.lanes[0].rows[0].undatedLinks).toMatchObject([{ uid: b, after: [{ uid: a }] }]);
});
it('adds the missing field once, in a reversible revision, and lists it in the event guide', async () => {
  const { w } = world();
  const def = w.store.typeDef(w.wiki(WIKI).id, 'event')!;
  w.defineType(
    WIKI,
    'event',
    { ...def, fields: def.fields.filter((f) => f.key !== 'after') },
    { approved: true },
  );
  const report = runUpgrades(w, [EVENT_AFTER])[0]!;
  expect(runUpgrades(w, [EVENT_AFTER])).toEqual([]);
  expect((await call(toolsOf(w), 'wiki_guide', { topic: 'enrichment', type: 'event' })).body.guide).toContain(
    'After (after)',
  );
  w.revert(WIKI, (report.counts.revisions as string[])[0]!, OWNER);
  expect(w.store.typeDef(w.wiki(WIKI).id, 'event')!.fields).toEqual(
    def.fields.filter((f) => f.key !== 'after'),
  );
});
