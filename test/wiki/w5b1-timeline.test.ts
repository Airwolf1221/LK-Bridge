/**
 * W5b.1 (ADR 0140; the owner's decisions of 17 December 2026): the timeline's lanes, its drawing and scale, and saved
 * timelines. Fixtures only: the reader's world with the timeline's additions (test/wiki/w5b1-timeline-world.ts).
 */
import { describe, expect, it } from 'vitest';
import { makeCollection } from '../../src/wiki/collections.js';
import { readDate } from '../../src/wiki/reader.js';
import { occurrences, readRecurring } from '../../src/wiki/recurring.js';
import { axisTicks, agesOf } from '../../src/wiki/timeaxis.js';
import {
  laneFromParam,
  laneParam,
  readTimelineSearch,
  timelineSearch,
} from '../../src/wiki/timeline-lanes.js';
import { viewOf, xOf, zoomView } from '../../src/wiki/timescale.js';
import { timelineScale, timelineView, together, type Lane, type Mark } from '../../src/wiki/timeline.js';
import {
  addToTimeline,
  changeTimeline,
  deleteTimeline,
  listTimelines,
  makeTimeline,
  readTimeline,
  timelinesOf,
} from '../../src/wiki/timelines.js';
import type { WikiService } from '../../src/wiki/service.js';
import { freshWiki, WIKI } from './helpers.js';
import { buildTimelineWorld, type TimelineWorld } from './w5b1-timeline-world.js';

function world(): { svc: WikiService; w: TimelineWorld } {
  const svc = freshWiki(51);
  return { svc, w: buildTimelineWorld(svc, WIKI) };
}

const at = (svc: WikiService, text?: string) => readDate(svc, WIKI, text ?? null);
const row = (l: Lane, id: string) => l.rows.find((r) => r.id === id || r.key === id);
const mark = (l: Lane, label: string): Mark => {
  for (const r of l.rows) for (const m of r.marks) if (m.label === label) return m;
  throw new Error(`no mark ${label} in ${l.name}`);
};

// Only a saved view can still use the W5b.1 row defaults. Keep their drawing tests.
function legacyView(
  svc: Parameters<typeof timelineView>[0],
  slug: string,
  r: Parameters<typeof timelineView>[2],
) {
  return timelineView(svc, slug, { ...r, saved: { legacy: true, lanes: r.lanes } });
}

describe('lanes', () => {
  it('saved rows — a person with two lives: each life a band, a death that ended leaves a gap, events with role and side', () => {
    const { svc, w } = world();
    const [lane] = legacyView(svc, WIKI, {
      lanes: [{ kind: 'entity', entity: 'Kael Dorn' }],
      asOf: at(svc),
    }).lanes;
    expect(lane!.name).toBe('Kael Dorn');
    expect(lane!.bands.map((b) => b.name)).toEqual(['Kael Dorn', 'Kael the Returned']);
    const life = row(lane!, 'life')!;
    expect(life.marks.map((m) => m.date)).toEqual(['5A 800 – 5A 870', '5A 880 – not ended']);
    const first = life.marks[0]!.shape;
    expect(first.kind === 'span' && first.gaps?.length).toBe(1);
    expect(life.marks[0]!.reason).toMatch(/dead from 5A 850, back 5A 851/);
    const second = life.marks[1]!.shape;
    expect(second.kind === 'span' && second.open).toBe('present');
    const siege = mark(lane!, 'Siege of the Ford');
    expect(siege).toMatchObject({ role: 'defender', side: 'the Ward', life: 'Kael Dorn', kind: 'event' });
    // Rows by the defaults: life, events, office, title, residence (relationships when it has one); race is off.
    expect(lane!.rows.map((r) => r.key)).toEqual(['life', 'events', 'residence', 'title', 'office']);
    expect(row(lane!, 'species')).toBeUndefined();
    // A switch turns a row on: race, undated but lifelong, drawn across the life.
    const on = legacyView(svc, WIKI, {
      lanes: [{ kind: 'entity', entity: w.kael, rows: { species: true, events: false } }],
      asOf: at(svc),
    }).lanes[0]!;
    expect(on.rows.map((r) => r.key)).not.toContain('events');
    const race = row(on, 'species')!.marks[0]!;
    expect(race.shape).toMatchObject({ kind: 'span', lifelong: true });
    expect(race.date).toBe('lifelong (not dated)');
  });

  it('saved rows — a single life is a lane of its own; the undated is listed beside it, never placed', () => {
    const { svc, w } = world();
    const lane = legacyView(svc, WIKI, {
      lanes: [{ kind: 'entity', entity: w.kael1, rows: { culture: true } }],
      asOf: at(svc),
    }).lanes[0]!;
    expect(lane.name).toBe('Kael Dorn');
    expect(lane.bands).toEqual([]);
    expect(row(lane, 'events')!.undated.map((u) => u.label)).toEqual(['A Night Unremembered']);
    expect(row(lane, 'events')!.undated[0]!.entity).toBe(w.undated);
    const culture = lane.rows.find((r) => r.key === 'culture')!;
    expect(culture.marks).toEqual([]);
    expect(culture.undated[0]).toMatchObject({ label: 'Culture: Ashari', reason: 'not dated' });
  });

  it('saved rows — a polity’s control changing hands: one row, one span after another', () => {
    const { svc, w } = world();
    const lane = legacyView(svc, WIKI, { lanes: [{ kind: 'entity', entity: w.keep }], asOf: at(svc) })
      .lanes[0]!;
    const control = row(lane, 'controlled_by')!;
    expect(control.marks.map((m) => [m.label, m.date])).toEqual([
      ['Kingdom of Ashar', '5A 880 – 5A 905'],
      ['Salahad Republic', '5A 905 – the present'],
    ]);
    // The polity's lane: what it controls is a row of its own, off at first.
    const ashar = legacyView(svc, WIKI, {
      lanes: [{ kind: 'entity', entity: w.ashar, rows: { 'in:controlled_by': true } }],
      asOf: at(svc),
    }).lanes[0]!;
    expect(row(ashar, 'in:controlled_by')!.marks.map((m) => m.label)).toEqual(['Red Ford Keep']);
    expect(row(ashar, 'in:member_of')).toBeUndefined();
  });

  it('saved rows — a relationship’s phases show on each participant’s lane, and the relationship is a lane of its own', () => {
    const { svc, w } = world();
    const v = legacyView(svc, WIKI, {
      lanes: [
        { kind: 'entity', entity: w.mehrana },
        { kind: 'entity', entity: w.tarek },
        { kind: 'entity', entity: w.relationship },
      ],
      asOf: at(svc),
    });
    for (const l of v.lanes.slice(0, 2))
      expect(l.rows.find((r) => r.key === 'relationships')!.marks.map((m) => m.label)).toEqual([
        'Rivals',
        'Allies',
      ]);
    expect(row(v.lanes[2]!, 'phase')!.marks.map((m) => m.label)).toEqual(['Rivals', 'Allies']);
  });

  it('a collection: one row per member; a member merged since reads as the one it went into', () => {
    const { svc, w } = world();
    const c = makeCollection(svc, WIKI, {
      title: 'Wardens',
      list: [{ entity: w.kael }, { entity: w.mehrana }, { entity: w.wastes }],
    });
    const lane = timelineView(svc, WIKI, {
      lanes: [{ kind: 'collection', collection: c.collection!.uid }],
      asOf: at(svc),
    }).lanes[0]!;
    expect(lane.name).toBe('Wardens');
    // The Salahad Wastes were merged into the Salahad Desert.
    expect(lane.rows.map((r) => r.member?.name)).toEqual([
      'Kael Dorn',
      'Mehrana the Twice-Born',
      'Salahad Desert',
    ]);
    expect(lane.rows[0]!.marks.some((m) => m.label === 'Siege of the Ford')).toBe(true);
  });

  it('a saved query: its members as of the reader’s date, as Browse has them', () => {
    const { svc, w } = world();
    const lane = (date: string) =>
      timelineView(svc, WIKI, {
        lanes: [{ kind: 'query', query: { memberOf: w.ashar } }],
        asOf: at(svc, date),
      }).lanes[0]!;
    expect(lane('5A 910').rows).toEqual([]);
    expect(lane('5A 920').rows.map((r) => r.member?.name)).toEqual(['Mehrana the Twice-Born']);
    expect(lane('5A 920').name).toMatch(/member of Kingdom of Ashar, as of 5A 920/);
  });

  it('the whole wiki: every dated event, narrowed by participant, type or words', () => {
    const { svc, w } = world();
    const names = (spec: Parameters<typeof laneParam>[0]) =>
      timelineView(svc, WIKI, { lanes: [spec], asOf: at(svc) }).lanes[0]!.rows[0]!.marks.map((m) => m.label);
    expect(names({ kind: 'all' })).toContain('Battle of Red Ford');
    expect(names({ kind: 'all', participant: w.tarek })).toEqual(['Siege of the Ford', 'Battle of Red Ford']);
    expect(names({ kind: 'all', text: 'siege ford' })).toEqual(['Siege of the Ford']);
    expect(names({ kind: 'all', type: 'character' })).not.toContain('Feast');
    const all = timelineView(svc, WIKI, { lanes: [{ kind: 'all' }], asOf: at(svc) }).lanes[0]!;
    expect(all.rows[0]!.undated.map((u) => u.label)).toContain('A Night Unremembered');
  });

  it('a gone entity or collection says so and draws nothing', () => {
    const { svc } = world();
    const v = timelineView(svc, WIKI, {
      lanes: [
        { kind: 'entity', entity: 'e_0000000000000000' },
        { kind: 'collection', collection: 'co_0000000000000000' },
      ],
      asOf: at(svc),
    });
    expect(v.lanes.map((l) => l.gone)).toEqual(['no longer in the wiki', 'no longer in the wiki']);
  });
});

describe('drawing: never more precise than stored', () => {
  it('each kind of date has its own shape; a year’s precision is not a span', () => {
    const { svc, w } = world();
    const lane = timelineView(svc, WIKI, { lanes: [{ kind: 'entity', entity: w.kael }], asOf: at(svc) })
      .lanes[0]!;
    const shape = (name: string) => mark(lane, name).shape;
    expect(shape('Founding of the Ward').kind).toBe('point');
    expect(shape('Muster of Isar')).toMatchObject({ kind: 'within', unit: 'month' });
    expect(shape('Year of the Flood')).toMatchObject({ kind: 'within', unit: 'year' });
    const approx = shape('The Long Ride');
    expect(approx.kind).toBe('approximate');
    if (approx.kind === 'approximate') {
      expect(approx.centre.lo).toBeGreaterThan(approx.lo);
      expect(approx.centre.hi).toBeLessThan(approx.hi);
    }
    expect(shape('The Quiet Treaty').kind).toBe('bounded');
    const siege = shape('Siege of the Ford');
    expect(siege.kind).toBe('span');
    const rel = shape('The Reckoning');
    expect(rel).toMatchObject({ kind: 'relative', hi: null });
    expect(rel.kind === 'relative' && rel.anchors.map((a) => [a.uid, a.rel])).toEqual([[w.siege, 'after']]);
    if (rel.kind === 'relative' && siege.kind === 'span') expect(rel.lo).toBe(siege.from!.lo);
    // The year of the flood is the extent it falls within, drawn unlike the siege's span.
    expect(shape('Year of the Flood').kind).not.toBe(siege.kind);
    // Contested: each claim drawn and marked.
    const duel = lane.rows.flatMap((r) => r.marks).filter((m) => m.label === 'The Disputed Duel');
    expect(duel.map((m) => [m.date, m.truth])).toEqual([
      ['5A 852', 'contested'],
      ['5A 853', 'contested'],
    ]);
    expect(duel[0]!.reason).toMatch(/The chronicles disagree/);
  });

  it('saved rows — a fact’s start and end: an open end runs to its subject’s end, an unknown start leads in faded', () => {
    const { svc, w } = world();
    const lane = legacyView(svc, WIKI, { lanes: [{ kind: 'entity', entity: w.kael }], asOf: at(svc) })
      .lanes[0]!;
    const title = mark(lane, 'Lord of the Ford');
    expect(title.shape).toMatchObject({ kind: 'span', open: 'subject' });
    expect(title.date).toBe('5A 822 – its end');
    const home = mark(lane, 'Ashar City');
    expect(home.shape.kind === 'span' && typeof home.shape.lead?.lo).toBe('number');
    expect(home.truth).toBe('possibly');
    expect(home.reason).toMatch(/its start is unknown \(by 5A 830\)/);
  });

  it('saved rows — a number shows its value at its date; a recurring date its occurrences, or its words when too many', () => {
    const { svc, w } = world();
    const lane = legacyView(svc, WIKI, { lanes: [{ kind: 'entity', entity: w.keep }], asOf: at(svc) })
      .lanes[0]!;
    expect(row(lane, 'garrison')!.marks[0]!.shape).toMatchObject({ kind: 'value', value: '300' });
    const fest = row(lane, 'festival')!.marks[0]!;
    expect(fest.shape.kind === 'recurring' && fest.shape.ticks?.length).toBe(32);
    expect(fest.label).toBe('Festival: every year on Kumikas 16th');
    // Over the whole span from 5A 900 there are 32 at the present; with a narrower limit they are said in words.
    const { info } = timelineScale(svc, WIKI);
    const cal = svc.calendar(WIKI);
    if (fest.shape.kind === 'recurring')
      for (const t of fest.shape.ticks!) expect(cal.format(t, 3)).toMatch(/^Kumikas 16th, 5A 9\d\d$/);
    expect(info.present!.text).toBe('5A 931');
  });
});

describe('scale and axis', () => {
  it('every Age is readable at overview, beside the Archon Age, and nothing is drawn where it is not', () => {
    const { svc } = world();
    const { info, scale } = timelineScale(svc, WIKI);
    expect(info.ages.map((a) => a.abbr)).toEqual(['AA', '1A', '2A', '3A', '4A', '5A']);
    expect(info.ages[5]!.years).toBe(931);
    const v = viewOf(scale, scale.lo, scale.hi, 1200);
    const widths = scale.bandsIn(v.u0, v.u1).map((b) => ((b.u1 - b.u0) / (v.u1 - v.u0)) * 1200);
    // 5A is at least 80 pixels wide beside AA's, at 1,200 pixels for the whole span.
    expect(widths[5]!).toBeGreaterThan(80);
    expect(widths[0]! / widths[5]!).toBeLessThan(3);
    // Strictly increasing, and the inverse puts every position back where it was.
    const cal = svc.calendar(WIKI);
    let last = -Infinity;
    for (const a of info.ages)
      for (const f of [0, 0.25, 0.5, 0.999]) {
        const p = Math.floor(a.lo + (a.hi - a.lo) * f);
        const u = scale.u(p);
        expect(u).toBeGreaterThan(last);
        last = u;
        expect(Math.abs(scale.p(u) - p)).toBeLessThanOrEqual(Math.max(2, (a.hi - a.lo) * 1e-12));
      }
    // The overview's axis labels each Age from the calendar.
    const axis = axisTicks(cal, scale, v);
    expect(axis.major.map((t) => t.label)).toEqual(expect.arrayContaining(['5A 1', '4A 1', '1A 1']));
    expect(agesOf(cal, info.end)).toEqual(info.ages);
  });

  it('zoomed to a day the axis shows the 30-hour day; to seconds, the seconds; every label from the calendar', () => {
    const { svc } = world();
    const { scale } = timelineScale(svc, WIKI);
    const cal = svc.calendar(WIKI);
    const day = cal.dayRange(
      (readDate(svc, WIKI, 'Isar 3rd, 5A 910').spec as { year: number }).year,
      'feb',
      3,
    );
    const dayView = viewOf(scale, day.lo, day.hi, 3200);
    const hours = axisTicks(cal, scale, dayView);
    expect(hours.unit).toBe('hour');
    const labels = hours.minor.map((t) => t.label);
    expect(labels).toContain('29:00');
    expect(labels).not.toContain('30:00');
    for (const t of hours.minor) expect(t.label).toBe(cal.part(t.p, 'time'));
    for (const t of hours.major) expect(t.label).toBe(cal.format(t.p, 3));
    // Zoom in to the least the view allows: a second at a time.
    let v = dayView;
    for (let i = 0; i < 40; i++) v = zoomView(scale, v, 4, 800, 10);
    const secs = axisTicks(cal, scale, v);
    expect(secs.unit).toBe('second');
    for (const t of secs.minor) expect(t.label).toBe(cal.part(t.p, 'second'));
    for (const t of secs.minor) expect(Math.abs(xOf(scale, v, t.p) - t.x)).toBeLessThan(1e-6);
  });

  it('a point chosen on the axis reads back as the date set (the as-of cursor), at the axis’s detail', () => {
    const { svc } = world();
    const { scale } = timelineScale(svc, WIKI);
    const cal = svc.calendar(WIKI);
    const v = viewOf(scale, cal.yearRange(1252166).lo, cal.yearRange(1252167).hi, 1200);
    const axis = axisTicks(cal, scale, v);
    const p = scale.p(v.u0 + 0.5 * (v.u1 - v.u0));
    const text = cal.format(p, axis.detail);
    const back = readDate(svc, WIKI, text);
    const q = svc.asOfRange(WIKI, back.spec);
    expect(q.lo).toBeLessThanOrEqual(p);
    expect(q.hi).toBeGreaterThan(p);
  });
});

describe('the address', () => {
  it('keeps the as-of date, the lanes and the range', () => {
    const s = timelineSearch({
      lanes: [
        { kind: 'entity', entity: 'e_1', rows: { species: true, events: false } },
        { kind: 'all', text: 'siege' },
        { kind: 'query', query: { type: 'character', memberOf: 'e_2' } },
      ],
      from: '5A 800',
      to: '5A 931',
      asOf: 'Isar 5A 910',
    });
    expect(readTimelineSearch(s)).toEqual({
      lanes: [
        { kind: 'entity', entity: 'e_1', rows: { species: true, events: false } },
        { kind: 'all', text: 'siege' },
        { kind: 'query', query: { type: 'character', memberOf: 'e_2' } },
      ],
      from: '5A 800',
      to: '5A 931',
      asOf: 'Isar 5A 910',
    });
    expect(laneFromParam(laneParam({ kind: 'collection', collection: 'co_x' }))).toEqual({
      kind: 'collection',
      collection: 'co_x',
    });
    expect(laneFromParam('nonsense')).toBeNull();
  });
});

describe('together', () => {
  it('saved rows — says where lanes’ stretches overlap, certain or possible', () => {
    const { svc, w } = world();
    const v = legacyView(svc, WIKI, {
      lanes: [
        { kind: 'entity', entity: w.mehrana },
        { kind: 'entity', entity: w.kael },
      ],
      asOf: at(svc),
    });
    const t = together(svc, WIKI, v.lanes);
    expect(t.map((x) => x.words)).toContain('Mehrana alive while Kael the Returned alive: 5A 907–5A 930');
  });
});

describe('saved timelines', () => {
  it('saved, renamed on a version, refused on an older one, deleted, each reverted exactly', () => {
    const { svc, w } = world();
    const made = makeTimeline(svc, WIKI, {
      title: 'The Ford',
      description: 'Who held the ford.',
      lanes: [
        { kind: 'entity', entity: 'Kael Dorn', rows: { species: true } },
        { kind: 'entity', entity: w.keep },
      ],
      from: '5A 800',
      to: '5A 931',
    });
    const t = made.timeline!;
    expect(t).toMatchObject({
      title: 'The Ford',
      slug: 'the-ford',
      lanes: 2,
      from: '5A 800',
      to: '5A 931',
      version: 1,
    });
    expect(t.uid).toMatch(/^tl_/);
    expect(listTimelines(svc, WIKI).timelines.map((x) => x.title)).toEqual(['The Ford']);
    // Its entities are kept by uid; read by uid or address.
    const read = readTimeline(svc, WIKI, 'the-ford', at(svc));
    expect(read.state.lanes[0]).toEqual({ kind: 'entity', entity: w.kael, rows: { species: true } });
    expect(read.view.lanes.map((l) => l.name)).toEqual(['Kael Dorn', 'Red Ford Keep']);
    expect(read.view.range.lo).toBe(svc.asOfRange(WIKI, readDate(svc, WIKI, '5A 800').spec).lo);

    const renamed = changeTimeline(svc, WIKI, { timeline: t.uid, version: 1, title: 'Wardens of the Ford' });
    expect(renamed.timeline).toMatchObject({ slug: 'wardens-of-the-ford', version: 2 });
    // The old address still leads to it.
    expect(readTimeline(svc, WIKI, 'the-ford', at(svc)).title).toBe('Wardens of the Ford');
    expect(() => changeTimeline(svc, WIKI, { timeline: t.uid, version: 1, title: 'Stale' })).toThrow(
      /was changed while you had it open/,
    );
    const before = svc.db.prepare('SELECT * FROM timelines WHERE uid = ?').get(t.uid) as Record<
      string,
      unknown
    >;
    const gone = deleteTimeline(svc, WIKI, { timeline: t.uid, version: 2 });
    expect(gone.timeline).toBeNull();
    expect(listTimelines(svc, WIKI).timelines).toEqual([]);
    svc.revert(WIKI, gone.revision, { author: 'owner' });
    const back = svc.db.prepare('SELECT * FROM timelines WHERE uid = ?').get(t.uid) as Record<
      string,
      unknown
    >;
    const strip = (r: Record<string, unknown>) => ({ ...r, version: 0, updated_rev: 0, updated_at: 0 });
    expect(strip(back)).toEqual(strip(before));
    svc.revert(WIKI, renamed.revision, { author: 'owner' });
    expect(listTimelines(svc, WIKI).timelines[0]).toMatchObject({ title: 'The Ford', slug: 'the-ford' });
    svc.revert(WIKI, made.revision, { author: 'owner' });
    expect(listTimelines(svc, WIKI).timelines).toEqual([]);
    // Review says what each did.
    const words = svc.revisionInWords(renamed.revision).changes;
    expect(words).toContain('changes the saved timeline “Wardens of the Ford”: renamed from “The Ford”');
  });

  it('a merged member reads as the one it went into; a deleted one as no longer in the wiki', () => {
    const { svc, w } = world();
    const lost = svc.edit(WIKI, { author: 'owner' }, [
      { op: 'create_entity', ref: '$x', type: 'place', name: 'Lost Fort' },
    ]).refs.$x!;
    const made = makeTimeline(svc, WIKI, {
      title: 'Merged and gone',
      lanes: [
        { kind: 'entity', entity: w.tarek },
        { kind: 'entity', entity: lost },
      ],
    });
    svc.edit(WIKI, { author: 'owner' }, [{ op: 'merge_entities', from: w.tarek, into: w.kael }]);
    svc.edit(WIKI, { author: 'owner' }, [{ op: 'delete_entity', entity: lost }]);
    const v = readTimeline(svc, WIKI, made.timeline!.uid, at(svc)).view;
    expect(v.lanes[0]!.name).toBe('Kael Dorn');
    expect(v.lanes[1]!.gone).toBe('no longer in the wiki');
    expect(listTimelines(svc, WIKI).timelines[0]!.words).toMatch(/no longer in the wiki/);
  });

  it('“Add to timeline” from an entity page, once', () => {
    const { svc, w } = world();
    const made = makeTimeline(svc, WIKI, { title: 'Rivals', lanes: [{ kind: 'entity', entity: w.mehrana }] });
    expect(timelinesOf(svc, WIKI, w.tarek).timelines[0]).toMatchObject({ title: 'Rivals', has: false });
    const added = addToTimeline(svc, WIKI, { timeline: made.timeline!.uid, entity: w.tarek });
    expect('revision' in added && added.timeline!.lanes).toBe(2);
    expect(timelinesOf(svc, WIKI, w.tarek).timelines[0]!.has).toBe(true);
    expect(addToTimeline(svc, WIKI, { timeline: made.timeline!.uid, entity: 'Tarek Voss' })).toMatchObject({
      already: true,
    });
  });
});

it('unknown after is inclusive at its own precision, then possible in as-of, reader and timeline', async () => {
  const { svc, w } = world();
  const { toolsOf, call } = await import('./w5a-tools.js');
  const { entityPage } = await import('../../src/wiki/reader.js');
  const { formDate, readDateInput } = await import('../../src/wiki/owner-facts.js');
  const fact = svc
    .asOf(WIKI, w.kael1, at(svc, '5A 825').spec)
    .facts.find((f) => f.property === 'title')!.fact;
  const end = 'unknown after 5A 840';
  const out = await call(toolsOf(svc), 'wiki_set_facts', { entity: w.kael1, facts: [{ fact, end }] });
  expect(out.isError, out.text).toBe(false);
  const d = readDateInput(svc, WIKI, { kind: 'unknown_after', text: '5A 840' });
  expect(d.words).toBe(end);
  expect(formDate(svc, WIKI, d.date).input).toEqual({ kind: 'unknown_after', text: '5A 840' });
  expect(svc.store.fact(fact).end_date).toBe(JSON.stringify(d.date));
  for (const [text, truth] of [
    ['5A 839', 'true'],
    ['5A 840', 'true'],
    ['5A 841', 'possibly'],
  ] as const) {
    const date = at(svc, text);
    expect(svc.asOf(WIKI, w.kael1, date.spec).facts.find((f) => f.fact === fact)).toMatchObject({
      truth,
      end,
    });
    expect(
      entityPage(svc, WIKI, w.kael, date)
        .lives.flatMap((l) => l.facts)
        .find((f) => f.fact === fact),
    ).toMatchObject({ truth, end });
    const lane = legacyView(svc, WIKI, { lanes: [{ kind: 'entity', entity: w.kael }], asOf: date }).lanes[0]!;
    expect(mark(lane, 'Lord of the Ford')).toMatchObject({ truth, date: '5A 822 – ' + end });
  }
});

it('FB-121: saved recurring rows show unphased words and clip phased ticks to fact bounds', () => {
  const { svc, w } = world();
  const cal = svc.calendar(WIKI);
  const year = (n: number) => ({
    kind: 'year' as const,
    year: cal.calendar.parser.parse(`5A ${n}`).kcy.start,
  });
  const first = 'every 25 years on Kumikas 16th';
  const second = 'every 13 years on Kumikas 16th (anchor 5A 820)';
  svc.edit(WIKI, { author: 'owner' }, [
    {
      op: 'set_fact',
      subject: w.keep,
      property: 'festival',
      value: { recurring: first },
      start: year(800),
      end: year(819),
    },
    {
      op: 'set_fact',
      subject: w.keep,
      property: 'festival',
      value: { recurring: second },
      start: year(821),
      end: year(846),
    },
  ]);
  const lane = legacyView(svc, WIKI, { lanes: [{ kind: 'entity', entity: w.keep }], asOf: at(svc) })
    .lanes[0]!;
  expect(mark(lane, `Festival: ${first}`).shape).toMatchObject({
    kind: 'recurring',
    words: first,
    ticks: null,
  });
  expect(mark(lane, `Festival: ${second}`).shape).toMatchObject({
    kind: 'recurring',
    words: second,
    ticks: [833, 846].map((n) => cal.dayRange(year(n).year, 'jan', 16).lo),
  });
});

it('FB-121: a corrected calendar preserves an unplaceable saved anchor and suppresses its ticks', () => {
  const { svc, w } = world();
  const before = svc.calendar(WIKI);
  const words = 'every 13 years on Azah 18th (anchor 4A 1)';
  const valid = words.replace('18th', '20th');
  const spec = readRecurring(before, words);
  const record = (recurring: string) =>
    svc.edit(WIKI, { author: 'owner' }, [
      { op: 'set_fact', ref: '$f', subject: w.keep, property: 'festival', value: { recurring } },
    ]).refs.$f!;
  const id = record(words);
  const other = record(valid);
  const era = spec.anchorEra!;
  svc.setCalendar(
    WIKI,
    {
      ...before.definition,
      ageStarts: { ...before.ageStarts, [era]: { ...before.ageStarts[era], day: 19 } },
    },
    'correct the first day of the Age',
  );
  const cal = svc.calendar(WIKI);
  const view = svc.factView(svc.store.fact(id)).value;
  const explanation = words + ' — the current calendar cannot place this schedule';
  expect(view).toMatchObject({ recurring: spec, text: explanation });
  expect(svc.factView(svc.store.fact(other)).value).toMatchObject({ text: valid });
  const { lo, hi } = cal.yearRange(spec.anchorYear!);
  expect(occurrences(cal, spec, lo, hi)).toBeNull();
  expect(occurrences(cal, readRecurring(cal, valid), lo, hi)).toHaveLength(1);
  expect(() => record(words)).toThrow(/anchor/);
  const lane = legacyView(svc, WIKI, { lanes: [{ kind: 'entity', entity: w.keep }], asOf: at(svc), lo, hi })
    .lanes[0]!;
  expect(lane.rows.flatMap((row) => row.marks).find((m) => m.fact === id)?.shape).toMatchObject({
    kind: 'recurring',
    ticks: null,
    words: explanation,
  });
});

it.each([
  ['shortened final year', 'Surion 17th (anchor 5A 931)', 'Surion 15th (anchor 5A 931)'],
  ['newly split year', 'Azah 18th (anchor 4A 2)', 'Azah 20th (anchor 5A 2)'],
  ['shortened hour', 'Azah 18th (anchor 4A 2), 12:59', 'Azah 18th (anchor 4A 2), 12:49'],
  ['invalid range end', 'Azah 18th (anchor 4A 2), 12:10–12:59', 'Azah 18th (anchor 4A 2), 12:10–12:49'],
  ['shortened minute', 'Azah 18th (anchor 4A 2), 12:10–12:11:59', 'Azah 18th (anchor 4A 2), 12:10–12:11:49'],
])('FB-121: %s preserves recorded words until the calendar is restored', (kind, invalid, valid) => {
  const { svc, w } = world();
  const initial = svc.calendar(WIKI);
  const words = [invalid, valid].map((s) => 'every 13 years on ' + s);
  const specs = words.map((s) => readRecurring(initial, s));
  const ids = specs.map(
    (recurring) =>
      svc.edit(WIKI, { author: 'owner' }, [
        { op: 'set_fact', ref: '$f', subject: w.keep, property: 'festival', value: { recurring } },
      ]).refs.$f!,
  );
  const base = { ...initial.definition, ageStarts: initial.ageStarts };
  const era = initial.calendar.parser.parse('4A 2').era.id;
  const change =
    kind === 'shortened final year'
      ? { maxMinutes: initial.calendar.engine.maxMinute - initial.calendar.engine.minutesPerDay }
      : kind === 'newly split year'
        ? {
            ageStarts: {
              ...base.ageStarts,
              [era]: { ...base.ageStarts[era], year: specs[0]!.anchorYear!, day: 19 },
            },
          }
        : kind === 'shortened minute'
          ? { secondsInMinute: 50 }
          : { minutesInHour: 50 };
  for (const restored of [false, true]) {
    svc.setCalendar(WIKI, restored ? base : { ...base, ...change }, kind);
    const cal = svc.calendar(WIKI);
    for (const [i, spec] of specs.entries()) {
      const invalidNow = !restored && i === 0;
      const text = words[i] + (invalidNow ? ' — the current calendar cannot place this schedule' : '');
      expect(svc.factView(svc.store.fact(ids[i]!)).value).toMatchObject({ recurring: spec, text });
      const { lo, hi } = cal.yearRange(spec.anchorYear!);
      const ticks = occurrences(cal, spec, lo, hi);
      if (invalidNow) expect(ticks).toBeNull();
      else expect(ticks).toHaveLength(1);
      const lane = legacyView(svc, WIKI, {
        lanes: [{ kind: 'entity', entity: w.keep }],
        asOf: at(svc),
        lo,
        hi,
      }).lanes[0]!;
      expect(lane.rows.flatMap((row) => row.marks).find((m) => m.fact === ids[i])?.shape).toMatchObject({
        words: text,
        ticks,
      });
    }
  }
});
