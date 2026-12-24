/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-explicit-any -- tool JSON */
/**
 * MERGE-1 (the December audit of the agents' tools): the duplicate-events check pairs “The Siege of Ashar begins”
 * with “The Siege of Ashar”, and the guide says to merge a span's start or end into it. The merge then contested the
 * two dates, although they said the same thing. Now a lone date that is exactly a span's first or last date (the same
 * date at the same precision, by the calendar) folds into the span: the span is kept, the lone date's notes, sources
 * and citations go to it, and the answer and the preview say so. Real disagreements are still contested.
 */
import { describe, expect, it } from 'vitest';
import type { McpToolProvider } from '../../src/mcp/server.js';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { wikiTools } from '../../src/mcp/tools/wiki.js';
import { wikiWriteTools } from '../../src/mcp/tools/wiki-write.js';
import { eventFolds } from '../../src/wiki/event-facts.js';
import type { FactRow } from '../../src/wiki/store.js';
import { cleanTextDate } from '../../src/wiki/written-dates.js';
import { importTypedWiki, WIKI } from './helpers.js';

const IMPORT = { author: 'import' };
const AGENT = { author: 'mcp:claude-desktop/writer' };
const OWNER = { author: 'owner' };
const deps = {
  selector: { select: () => ({ ok: true, project: { id: 'p1', name: WIKI, isDefault: true } }) },
  projects: { anyClient: () => undefined, agentDefault: () => ({ id: 'p1', name: WIKI }) },
} as unknown as ToolDeps;
const CTX = { principal: { principalId: 'grant_1', profile: 'writer', label: 'Claude desktop' } } as never;

function setup() {
  const w = importTypedWiki(1, { liveChecks: true });
  const cal = w.calendar(WIKI);
  const d = (text: string) => cleanTextDate(cal, text)!;
  const span = (from: string, to: string) => ({ kind: 'span', from: d(from), to: d(to) });
  w.setPresent(WIKI, { kind: 'year', year: (d('4A 300') as { year: number }).year });
  /** Events, each with its one date (and any extra fields), by name. */
  const events = (dates: Record<string, { date: unknown; note?: string; sources?: string[] }>) => {
    const names = Object.keys(dates);
    const refs = w.edit(WIKI, IMPORT, [
      ...names.map((name, i) => ({ op: 'create_entity', type: 'event', name, ref: `$e${i}` })),
      ...names.map((name, i) => ({
        op: 'set_fact',
        subject: `$e${i}`,
        property: 'date',
        ref: `$d${i}`,
        value: { date: dates[name]!.date },
        ...(dates[name]!.note ? { note: dates[name]!.note } : {}),
        ...(dates[name]!.sources ? { sources: dates[name]!.sources } : {}),
      })),
    ]).refs;
    return names.map((_, i) => ({ entity: refs[`$e${i}`]!, date: refs[`$d${i}`]! }));
  };
  const dates = (entity: string) =>
    w.db
      .prepare<[string], FactRow>(
        "SELECT f.* FROM facts f JOIN entities e ON e.id = f.subject_id WHERE e.uid = ? AND f.property = 'date' AND f.deleted = 0 ORDER BY f.id",
      )
      .all(entity);
  const values = (entity: string) => dates(entity).map((f) => JSON.parse(f.value_date!) as unknown);
  const contested = (entity: string) => dates(entity).filter((f) => f.contest_id !== null).length;
  const tools = new Map<string, McpToolProvider>(
    [
      ...wikiTools(deps, () => w, { mode: 'primary' }),
      ...wikiWriteTools(deps, () => w, { mode: 'primary' }),
    ].map((x) => [x.name, x]),
  );
  const call = async (name: string, args: Record<string, unknown>) => {
    const x = tools.get(name)!;
    const r = await x.handler(x.inputSchema.parse(args), CTX);
    const text = (r.content[0] as { text: string }).text;
    let body: any;
    try {
      body = JSON.parse(text.split('\n')[0]!);
    } catch {
      body = undefined;
    }
    return { isError: r.isError === true, text, body };
  };
  return { w, d, span, events, dates, values, contested, call };
}

const SIEGE = ['Isar 2nd, 4A 190', 'Isar 9th, 4A 190'] as const;

describe('MERGE-1 a span’s first day folds into it', () => {
  for (const reverse of [false, true])
    it(`MERGE-1 a span's first day folds into it (merged ${reverse ? 'span into day' : 'day into span'})`, () => {
      const { w, d, span, events, values, contested } = setup();
      const [siege, begins] = events({
        'The Siege of Ashar': { date: span(...SIEGE) },
        'The Siege of Ashar begins': { date: d(SIEGE[0]) },
      });
      const into = reverse ? begins! : siege!;
      const r = w.edit(WIKI, AGENT, [
        { op: 'merge_entities', from: (reverse ? siege : begins)!.entity, into: into.entity },
      ]);
      expect(values(into.entity)).toEqual([span(...SIEGE)]);
      expect(contested(into.entity)).toBe(0);
      expect(w.db.prepare('SELECT COUNT(*) AS n FROM contests').get()).toEqual({ n: 0 });
      expect(r.findings ?? []).toEqual([]);
      expect(r.spanFolds).toEqual([
        expect.stringMatching(/2nd, 4A 190 is the span’s first day: kept once\.$/),
      ]);
    });

  it("MERGE-1 a span's last day folds into it", () => {
    const { w, d, span, events, values, contested } = setup();
    const [siege, ends] = events({
      'The Siege of Ashar': { date: span(...SIEGE) },
      'The Siege of Ashar ends': { date: d(SIEGE[1]) },
    });
    const r = w.edit(WIKI, AGENT, [{ op: 'merge_entities', from: ends!.entity, into: siege!.entity }]);
    expect(values(siege!.entity)).toEqual([span(...SIEGE)]);
    expect(contested(siege!.entity)).toBe(0);
    expect(r.spanFolds).toEqual([expect.stringMatching(/9th, 4A 190 is the span’s last day: kept once\.$/)]);
  });

  it("MERGE-1 a span's first and last days both fold, and a year span's first year", () => {
    const { w, d, span, events, values, contested } = setup();
    const [siege, begins, ends, war, warBegins] = events({
      'The Siege of Ashar': { date: span(...SIEGE) },
      'The Siege of Ashar begins': { date: d(SIEGE[0]) },
      'The Siege of Ashar ends': { date: d(SIEGE[1]) },
      'The Long War': { date: span('4A 100', '4A 105') },
      'The Long War begins': { date: d('4A 100') },
    });
    const r = w.edit(WIKI, AGENT, [
      { op: 'merge_entities', from: begins!.entity, into: siege!.entity },
      { op: 'merge_entities', from: siege!.entity, into: ends!.entity },
      { op: 'merge_entities', from: warBegins!.entity, into: war!.entity },
    ]);
    expect(values(ends!.entity)).toEqual([span(...SIEGE)]);
    expect(values(war!.entity)).toEqual([span('4A 100', '4A 105')]);
    expect(contested(ends!.entity) + contested(war!.entity)).toBe(0);
    expect(r.spanFolds).toHaveLength(3);
    expect(r.spanFolds![2]).toMatch(/4A 100 is the span’s first year: kept once\./);
  });
});

describe('MERGE-1 real conflicts are still contested', () => {
  const cases: [
    string,
    (s: ReturnType<typeof setup>) => unknown,
    (s: ReturnType<typeof setup>) => unknown,
  ][] = [
    ['a day in the middle', (s) => s.span(...SIEGE), (s) => s.d('Isar 5th, 4A 190')],
    ['a day before', (s) => s.span(...SIEGE), (s) => s.d('Isar 1st, 4A 190')],
    ['a day after', (s) => s.span(...SIEGE), (s) => s.d('Isar 10th, 4A 190')],
    ['two spans sharing a first day', (s) => s.span(...SIEGE), (s) => s.span(SIEGE[0], 'Isar 12th, 4A 190')],
    ['two lone days', (s) => s.d(SIEGE[0]), (s) => s.d(SIEGE[1])],
  ];
  for (const [what, a, b] of cases)
    it(`MERGE-1 real conflicts are still contested: ${what}`, () => {
      const s = setup();
      const [x, y] = s.events({
        'The Siege of Ashar': { date: a(s) },
        'The Siege of Ashar begins': { date: b(s) },
      });
      const r = s.w.edit(WIKI, AGENT, [{ op: 'merge_entities', from: y!.entity, into: x!.entity }]);
      expect(s.contested(x!.entity)).toBe(2);
      expect(r.spanFolds).toBeUndefined();
    });
});

for (const [what, lone] of [
  ['a day against a year', 'Isar 2nd, 4A 100'],
  ['a time of day against a day', null],
] as const)
  it(`MERGE-1 a more precise date isn’t folded: ${what}`, () => {
    const s = setup();
    const precise = lone ? s.d(lone) : { ...s.d(SIEGE[0]), hour: 6 };
    const [x, y] = s.events({
      'The Long War': { date: lone ? s.span('4A 100', '4A 105') : s.span(...SIEGE) },
      'The Long War begins': { date: precise },
    });
    const r = s.w.edit(WIKI, AGENT, [{ op: 'merge_entities', from: y!.entity, into: x!.entity }]);
    expect(s.values(x!.entity)).toHaveLength(2);
    expect(s.values(x!.entity)).toContainEqual(precise);
    expect(s.contested(x!.entity)).toBe(2);
    expect(r.spanFolds).toBeUndefined();
  });

it('MERGE-1 the folded date’s note and sources are kept, and what cited it cites the span', async () => {
  const s = setup();
  const src = s.w.edit(WIKI, IMPORT, [
    { op: 'create_entity', type: 'place', name: 'Ashar', ref: '$p' },
    { op: 'create_entity', type: 'place', name: 'Ardhan', ref: '$q' },
    { op: 'create_entity', type: 'place', name: 'Kesh', ref: '$r' },
    { op: 'set_fact', subject: '$p', property: 'contained_in', value: { entity: '$q' }, ref: '$b' },
  ]).refs;
  const [siege, begins] = s.events({
    'The Siege of Ashar': { date: s.span(...SIEGE) },
    'The Siege of Ashar begins': { date: s.d(SIEGE[0]), note: 'The gates shut at dusk.', sources: [src.$b!] },
  });
  s.w.edit(WIKI, IMPORT, [
    {
      op: 'set_fact',
      subject: src.$q!,
      property: 'contained_in',
      value: { entity: src.$r! },
      sources: [begins!.date],
      ref: '$c',
    },
  ]);
  const r = await s.call('wiki_merge', { from: begins!.entity, into: siege!.entity });
  expect(r.isError, r.text).toBe(false);
  expect(r.body.datesKeptOnce).toEqual([expect.stringMatching(/the span’s first day: kept once\./)]);
  const kept = s.w.store.fact(siege!.date);
  expect(kept.note).toBe('The gates shut at dusk.');
  expect(s.w.store.factState(kept).sources).toContain(src.$b);
  expect(s.w.store.fact(begins!.date).deleted).toBe(1);
  const cites = s.w.db
    .prepare<[number], { from_id: number }>(
      "SELECT from_id FROM refs WHERE to_kind = 'fact' AND to_id = ? AND from_kind = 'fact'",
    )
    .all(kept.id);
  expect(cites.length).toBeGreaterThan(0);
  expect(
    s.w.db
      .prepare<[number], { n: number }>("SELECT COUNT(*) AS n FROM refs WHERE to_kind = 'fact' AND to_id = ?")
      .get(s.w.store.fact(begins!.date).id)!.n,
  ).toBe(0);
});

it('MERGE-1 the preview says it before the merge is applied', () => {
  const s = setup();
  const [siege, begins] = s.events({
    'The Siege of Ashar': { date: s.span(...SIEGE) },
    'The Siege of Ashar begins': { date: s.d(SIEGE[0]) },
  });
  const draft = s.w.openRevision(WIKI, AGENT);
  s.w.addOperations(draft, [{ op: 'merge_entities', from: begins!.entity, into: siege!.entity }]);
  expect(s.w.previewInWords(draft).result.spanFolds).toEqual([
    expect.stringMatching(/the span’s first day: kept once\./),
  ]);
  expect(s.dates(begins!.entity)).toHaveLength(1);
  s.w.abandon(WIKI, draft);
});

it('MERGE-1 revert puts both back', () => {
  const s = setup();
  const [siege, begins] = s.events({
    'The Siege of Ashar': { date: s.span(...SIEGE) },
    'The Siege of Ashar begins': { date: s.d(SIEGE[0]), note: 'At dusk.' },
  });
  const r = s.w.edit(WIKI, AGENT, [{ op: 'merge_entities', from: begins!.entity, into: siege!.entity }]);
  s.w.revert(WIKI, r.revision, OWNER);
  expect(s.w.store.entity(begins!.entity).deleted).toBe(0);
  expect(s.values(siege!.entity)).toEqual([s.span(...SIEGE)]);
  expect(s.values(begins!.entity)).toEqual([s.d(SIEGE[0])]);
  expect(s.w.store.fact(siege!.date).note).toBeNull();
  expect(s.w.store.fact(begins!.date).note).toBe('At dusk.');
});

it('MERGE-1 eventFolds (the old start-up pass’s step) still never folds a date into a span', () => {
  const s = setup();
  const [siege, begins] = s.events({
    'The Siege of Ashar': { date: s.span(...SIEGE) },
    'The Siege of Ashar begins': { date: s.d(SIEGE[0]) },
  });
  const rows = [...s.dates(siege!.entity), ...s.dates(begins!.entity)].map((f) => ({ ...f, subject_id: 1 }));
  expect(eventFolds(rows, 'dates')).toEqual([]);
});
