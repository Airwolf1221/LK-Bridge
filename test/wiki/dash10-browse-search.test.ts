/**
 * DASH-10 (the owner's decisions of 24 December 2026): Browse and Search count correctly, ignore accents and show
 * everything. On the reader's world (Mehrana's first life human, her second a djinn; Tarek human), with names in
 * several scripts, a crowd of Velmoor names, titles and passages to page through, and a passage with brackets of its own.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import {
  browse,
  MATCH_CLOSE,
  MATCH_OPEN,
  readDate,
  resolve,
  search,
  type BrowseFilter,
} from '../../src/wiki/reader.js';
import { foldName } from '../../src/wiki/fold.js';
import { WikiService } from '../../src/wiki/service.js';
import { seededRandom } from '../../src/wiki/ids.js';
import { textDate } from '../../src/wiki/written-dates.js';
import { buildReaderWorld, type ReaderWorld } from './reader-world.js';

const W = 'arkona';
let svc: WikiService;
let x: ReaderWorld;
const at = (text?: string) => readDate(svc, W, text);
const names = (r: { entities: { name: string }[] }) => r.entities.map((e) => e.name);

const SCRIPTS = ['Élan Harbour', 'Ōkami Shrine', 'Şahin Kaya', 'İzmir Gate', 'Işık Demir', 'الزهراء', '李白'];

beforeAll(() => {
  let t = Date.UTC(2026, 11, 24);
  svc = WikiService.open(':memory:', { now: () => (t += 1000), random: seededRandom(10), liveChecks: false });
  x = buildReaderWorld(svc, W);
  const d = (s: string) => {
    const r = textDate(svc.calendar(W), s);
    if ('why' in r) throw new Error(r.why);
    return r.date;
  };
  svc.edit(W, { author: 'importer' }, [
    ...SCRIPTS.map((name, i) => ({ op: 'create_entity' as const, ref: `$s${i}`, type: 'place', name })),
    // 25 places named Velmoor, each with a fact and a passage that say Velmoor too.
    ...Array.from({ length: 25 }, (_, i) => [
      {
        op: 'create_entity' as const,
        ref: `$v${i}`,
        type: 'place',
        name: `Velmoor ${String(i + 1).padStart(2, '0')}`,
      },
      // Mehrana's second life held 25 titles of Velmoor.
      {
        op: 'set_fact' as const,
        subject: x.life2,
        property: 'title',
        value: { text: `Warden of Velmoor ${i}` },
      },
      { op: 'create_document' as const, ref: `$vd${i}`, entity: `$v${i}`, name: 'Notes' },
      {
        op: 'insert_block' as const,
        document: `$vd${i}`,
        content: { type: 'paragraph', content: [{ type: 'text', text: `The Velmoor road, mile ${i}.` }] },
      },
    ]).flat(),
    { op: 'create_entity', ref: '$arch', type: 'place', name: 'Sealed Archive' },
    { op: 'create_document', ref: '$ad', entity: '$arch', name: 'Records' },
    {
      op: 'insert_block',
      document: '$ad',
      content: {
        type: 'paragraph',
        content: [{ type: 'text', text: 'The keepers wrote [sic] in the margin of the cartulary and left.' }],
      },
    },
    // An ended title, to see its dates in search.
    {
      op: 'set_fact',
      subject: x.life2,
      property: 'title',
      value: { text: 'Lanternwright' },
      start: d('5A 900'),
      end: d('5A 915'),
    },
  ]);
});

describe('DASH-10 Browse', () => {
  it('DASH-10 a filter follows the life open at the date', () => {
    // Now (5A 931) Mehrana's page shows her second life, a djinn: Human is Tarek's alone.
    expect(names(browse(svc, W, at(), { type: 'character', species: 'Human' }))).toEqual(['Tarek Voss']);
    expect(names(browse(svc, W, at(), { type: 'character', species: 'Djinn' }))).toEqual([
      'Mehrana the Twice-Born',
    ]);
    // In her first life (5A 890) she was human, and no djinn yet (Browse lists each by its present name).
    expect(names(browse(svc, W, at('5A 890'), { type: 'character', species: 'Human' }))).toEqual([
      'Mehrana the Twice-Born',
      'Tarek Voss',
    ]);
    expect(browse(svc, W, at('5A 890'), { type: 'character', species: 'Djinn' }).total).toBe(0);
  });

  it('DASH-10 every count equals what choosing it gives', () => {
    for (const date of [at(), at('5A 890'), at('5A 925')])
      for (const start of [
        {},
        { type: 'character' },
        { type: 'character', species: 'Human' },
        { culture: 'Mehrani' },
      ] as BrowseFilter[]) {
        const r = browse(svc, W, date, start);
        const facets = r.facets;
        for (const k of ['species', 'culture', 'lifeState'] as const)
          for (const o of facets[k]) {
            const chosen = browse(svc, W, date, { ...start, [k]: o.value });
            expect(chosen.total, `${date.text} ${JSON.stringify(start)} ${k}=${o.value}`).toBe(o.n);
            if (start[k] === undefined || foldName(start[k]) !== foldName(o.value))
              expect(o.n, `${k}=${o.value} offered with nothing`).toBeGreaterThan(0);
          }
        for (const o of facets.memberOf)
          expect(browse(svc, W, date, { ...start, memberOf: o.uid }).total).toBe(o.n);
        // A type's count is what choosing it gives (its filters start afresh; the words and stubs stay).
        for (const t of r.types)
          expect(
            browse(svc, W, date, { type: t.type, ...(start.text ? { text: start.text } : {}) }).total,
          ).toBe(t.n);
      }
    // Membership of Ashar holds from 5A 912: at 5A 910 it isn't offered, unless it is the one chosen (with nothing).
    expect(browse(svc, W, at('5A 910'), {}).facets.memberOf).toEqual([]);
    expect(browse(svc, W, at('5A 910'), { memberOf: x.ashar }).facets.memberOf).toEqual([
      { uid: x.ashar, name: 'Kingdom of Ashar', n: 0 },
    ]);
    // A value that would give nothing at the date isn't offered: no djinn in 5A 890.
    expect(browse(svc, W, at('5A 890'), {}).facets.species.map((s) => s.value)).toEqual(['Human']);
    // The words and the filters together: the counts follow the words.
    const words = browse(svc, W, at(), { text: 'tarek' });
    // Tarek, and his relationship with Mehrana (its name has his).
    expect(words.types).toEqual([
      { type: 'character', n: 1, label: 'Character' },
      { type: 'relationship', n: 1, label: 'Relationship' },
    ]);
    expect(words.facets.species).toEqual([{ value: 'Human', n: 1 }]);
  });

  it('DASH-10 accents and case don’t matter in a name’s words', () => {
    const find = (text: string) => names(browse(svc, W, at(), { type: 'place', text }));
    expect(find('elan')).toEqual(['Élan Harbour']);
    expect(find('ÉLAN')).toEqual(['Élan Harbour']);
    expect(find('okami')).toEqual(['Ōkami Shrine']);
    expect(find('sahin')).toEqual(['Şahin Kaya']);
    expect(find('izmir')).toEqual(['İzmir Gate']);
    expect(find('İZMİR')).toEqual(['İzmir Gate']);
    expect(find('isik')).toEqual(['Işık Demir']);
    expect(find('IŞIK')).toEqual(['Işık Demir']);
    expect(find('الزهراء')).toEqual(['الزهراء']);
    expect(find('李白')).toEqual(['李白']);
    // A filter's value too: “human” is Human.
    expect(names(browse(svc, W, at(), { type: 'character', species: 'HUMAN' }))).toEqual(['Tarek Voss']);
  });
});

describe('DASH-10 name matching', () => {
  it('DASH-10 accents and case don’t matter when a name is matched, in the reader and the agents’ tools', () => {
    const cases: [string, string][] = [
      ['elan harbour', 'Élan Harbour'],
      ['OKAMI SHRINE', 'Ōkami Shrine'],
      ['sahin kaya', 'Şahin Kaya'],
      ['izmir gate', 'İzmir Gate'],
      ['isik demir', 'Işık Demir'],
      ['IŞIK DEMİR', 'Işık Demir'],
      ['ışık demir', 'Işık Demir'],
      ['الزهراء', 'الزهراء'],
      ['李白', '李白'],
    ];
    for (const [typed, name] of cases) {
      const uid = svc.resolveMention(W, typed);
      expect(svc.store.entity(uid).display_name, typed).toBe(name);
      expect(svc.store.entity(resolve(svc, W, typed).uid).display_name, typed).toBe(name);
      expect(
        search(svc, W, typed).names.map((n) => n.name),
        typed,
      ).toContain(name);
    }
    expect(foldName('İstanbul')).toBe(foldName('istanbul'));
    expect(foldName('Işık')).toBe('isik');
  });
});

describe('DASH-10 Search', () => {
  it('DASH-10 search says how many there are, and shows the rest', () => {
    const first = search(svc, W, 'Velmoor');
    expect(first.names).toHaveLength(20);
    expect(first.passages).toHaveLength(20);
    expect(first.facts).toHaveLength(20);
    expect(first.totals).toMatchObject({ names: 25, passages: 25, facts: 25 });
    for (const kind of ['names', 'passages', 'facts'] as const) {
      const rest = search(svc, W, 'Velmoor', { kind, offset: 20 });
      expect(rest[kind], kind).toHaveLength(5);
      const key = (r: object) => JSON.stringify(r);
      const all = [...first[kind], ...rest[kind]].map(key);
      expect(new Set(all).size, `${kind}: no row twice`).toBe(25);
      // Only the kind asked for.
      for (const other of ['names', 'passages', 'facts'] as const)
        if (other !== kind) expect(rest[other], `${kind} asked: ${other}`).toEqual([]);
      expect(rest.totals[kind]).toBe(25);
    }
    // An exact name comes first and is counted once.
    const exact = search(svc, W, 'Velmoor 07');
    expect(exact.names[0]!.name).toBe('Velmoor 07');
    expect(exact.totals.names).toBe(exact.names.length);
    // A type keeps its own, in the totals too.
    expect(search(svc, W, 'Velmoor', { type: 'character' }).totals).toMatchObject({
      names: 0,
      passages: 0,
      facts: 0,
    });
  });

  it('DASH-10 an ended fact shows its dates', () => {
    const now = search(svc, W, 'Lanternwright', { date: at() }).facts;
    expect(now).toEqual([
      expect.objectContaining({ property: 'title', start: '5A 900', end: '5A 915', when: 'ended' }),
    ]);
    const then = search(svc, W, 'Lanternwright', { date: at('5A 910') }).facts;
    expect(then[0]).toMatchObject({ start: '5A 900', end: '5A 915' });
    expect(then[0]).not.toHaveProperty('when');
    expect(search(svc, W, 'Lanternwright', { date: at('5A 890') }).facts[0]).toMatchObject({ when: 'later' });
  });

  it('DASH-10 brackets in prose stay as written', () => {
    const [p] = search(svc, W, 'cartulary').passages;
    expect(p!.snippet).toContain('[sic]');
    expect(p!.snippet).toContain(`${MATCH_OPEN}cartulary${MATCH_CLOSE}`);
    expect(p!.snippet).not.toContain('[cartulary]');
    // The agents' search keeps its own brackets.
    expect(svc.search(W, 'cartulary').blocks[0]!.snippet).toContain('[cartulary]');
  });
});
