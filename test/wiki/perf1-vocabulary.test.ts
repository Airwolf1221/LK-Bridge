/**
 * PERF-1 (the performance audit of 22 December 2026, finding 1): the closed vocabularies read the aliases of all their
 * values in one query, instead of one scan of every name fact per value. The vocabulary is the same.
 */
import { afterEach, expect, it, vi } from 'vitest';
import {
  type AliasReader,
  aliasesByValue,
  buildVocabulary,
  type Vocabulary,
} from '../../src/wiki/checks/live.js';
import { NameDictionary } from '../../src/wiki/checks/names.js';
import type { WikiService } from '../../src/wiki/service.js';
import { importTypedWiki, WIKI } from './helpers.js';

const AUTHOR = { author: 'importer' };
const OWNER = { author: 'owner' };

/** The reference: the per-value query `buildVocabulary` ran before PERF-1, once for each value, as it did. */
const OLD_SQL = `SELECT a.value_text FROM facts n JOIN facts a ON a.subject_id = n.subject_id AND a.property = 'alias' AND a.deleted = 0
       JOIN entities e ON e.id = n.subject_id AND e.deleted = 0
      WHERE n.wiki_id = ? AND n.property = 'name' AND n.deleted = 0 AND n.value_text = ? AND a.value_text IS NOT NULL`;
const perValue: AliasReader = (store, wikiId, values) => {
  const aliasesOf = store.db.prepare<[number, string], { value_text: string }>(OLD_SQL);
  const out = new Map<string, string[]>();
  for (const v of values) {
    const rows = aliasesOf.all(wikiId, v).map((r) => r.value_text);
    if (rows.length) out.set(v, [...(out.get(v) ?? []), ...rows]);
  }
  return out;
};

/** Everything a vocabulary holds, Maps and Sets as arrays in their order, so that order is compared too. */
const plain = (v: Vocabulary) => ({
  phrases: [...v.phrases],
  longest: v.longest,
  impliedRaceWords: [...v.impliedRaceWords],
  entities: [...v.entities],
});

let open: WikiService | undefined;
afterEach(() => {
  vi.restoreAllMocks();
  open?.close();
  open = undefined;
});

it('PERF-1 the vocabulary is the same read in one query', () => {
  const w = (open = importTypedWiki(1, { liveChecks: false }));
  const wiki = w.wiki(WIKI).id;
  const alias = (subject: string, text: string, ref?: string) => ({
    op: 'set_fact',
    ...(ref ? { ref } : {}),
    subject,
    property: 'alias',
    value: { text },
  });
  const { refs } = w.edit(WIKI, AUTHOR, [
    // Values held as entities, with several aliases.
    { op: 'create_entity', ref: '$faeries', type: 'species', name: 'Faeries' },
    alias('$faeries', 'Fae'),
    alias('$faeries', 'Fair Folk'),
    { op: 'create_entity', ref: '$menkheti', type: 'culture', name: 'Menkheti' },
    alias('$menkheti', 'River People'),
    alias('$menkheti', 'Menkhet'),
    { op: 'create_entity', ref: '$khayali', type: 'culture', name: 'Khayali' },
    alias('$khayali', 'Khayal'),
    // Two entities sharing a name; one alias of the second is deleted below.
    { op: 'create_entity', ref: '$drakeA', type: 'species', name: 'Drake' },
    alias('$drakeA', 'Fire Drake'),
    { op: 'create_entity', ref: '$drakeB', type: 'species', name: 'Drake' },
    alias('$drakeB', 'Ash Drake'),
    alias('$drakeB', 'Old Drake', '$oldDrake'),
    // An entity deleted below, whose name is still a value held as text.
    { op: 'create_entity', ref: '$vitra', type: 'species', name: 'Vitra' },
    alias('$vitra', 'Starborn'),
    { op: 'create_entity', ref: '$kitsune', type: 'species', name: 'Kitsune' },
    alias('$kitsune', 'Fox Spirit'),
    // An entity whose alias is shared with another value's name.
    { op: 'create_entity', ref: '$moon', type: 'species', name: 'Moon Elf' },
    alias('$moon', 'Fae'),
    // The people holding the values: several per field. Cultures are made entities below; races stay text.
    { op: 'create_entity', ref: '$a', type: 'character', name: 'Mera', firstLife: '$al' },
    { op: 'set_fact', subject: '$al', property: 'species', value: { text: 'Faeries' } },
    { op: 'set_fact', subject: '$al', property: 'culture', value: { text: 'Menkheti' } },
    { op: 'set_fact', subject: '$al', property: 'life_state', value: { text: 'Deceased' } },
    { op: 'create_entity', ref: '$b', type: 'character', name: 'Nelo', firstLife: '$bl' },
    { op: 'set_fact', subject: '$bl', property: 'species', value: { text: 'Drake' } },
    { op: 'set_fact', subject: '$bl', property: 'culture', value: { text: 'Khayali' } },
    { op: 'set_fact', subject: '$bl', property: 'life_state', value: { text: 'Undead' } },
    { op: 'create_entity', ref: '$c', type: 'character', name: 'Leto', firstLife: '$cl' },
    { op: 'set_fact', subject: '$cl', property: 'species', value: { text: 'Vitra' } },
    { op: 'set_fact', subject: '$cl', property: 'species', value: { text: ' Kitsune ' } },
    { op: 'set_fact', subject: '$cl', property: 'species', value: { text: 'Moon Elf' } },
    { op: 'set_fact', subject: '$cl', property: 'culture', value: { text: 'Menkheti' } },
    { op: 'create_entity', ref: '$d', type: 'character', name: 'Daro', firstLife: '$dl' },
    { op: 'set_fact', subject: '$dl', property: 'species', value: { text: 'Drake' } },
    { op: 'set_fact', subject: '$dl', property: 'culture', value: { text: 'Steppe Clans' } },
  ]);
  // Cultures held as entities (W4g.2's conversion), one of them a new stub with no aliases.
  w.edit(WIKI, OWNER, [
    {
      op: 'convert_field',
      type: 'character',
      field: 'culture',
      types: ['culture'],
      map: [
        { value: 'Menkheti', entity: refs.$menkheti! },
        { value: 'Khayali', entity: refs.$khayali! },
        { value: 'Steppe Clans', stub: 'culture' },
      ],
    },
  ]);
  expect(
    w.db
      .prepare(
        "SELECT COUNT(*) n FROM facts WHERE property = 'culture' AND deleted = 0 AND value_entity IS NOT NULL",
      )
      .get(),
  ).toEqual({ n: 4 });
  // The first Drake's name dated: it now comes after the second's in the name index, though made first.
  const nameOf = (uid: string) =>
    w.db
      .prepare<[string], { uid: string }>(
        "SELECT f.uid FROM facts f JOIN entities e ON e.id = f.subject_id WHERE e.uid = ? AND f.property = 'name' AND f.deleted = 0",
      )
      .get(uid)!.uid;
  w.edit(WIKI, AUTHOR, [
    { op: 'set_fact', fact: nameOf(refs.$drakeA!), start: { kind: 'year', year: 1_250_000 } },
  ]);
  w.edit(WIKI, AUTHOR, [{ op: 'retract_fact', fact: refs.$oldDrake! }]);
  w.edit(WIKI, AUTHOR, [{ op: 'delete_entity', entity: refs.$vitra! }]);

  const dict = () => new NameDictionary(w.db, wiki);
  const now = buildVocabulary(w.store, wiki, dict());
  const before = buildVocabulary(w.store, wiki, dict(), perValue);
  expect(plain(now)).toEqual(plain(before));

  // The fixture reaches what it means to: aliases of several entities, both entities of a shared name, and nothing
  // from a deleted alias or a deleted entity.
  const phrase = (p: string) => now.phrases.get(p)?.map((x) => `${x.property}:${x.value}`);
  expect(phrase('fair folk')).toEqual(['species:Faeries']);
  expect(phrase('fae')).toEqual(['species:Faeries', 'species:Moon Elf']);
  expect(phrase('river people')).toEqual(['culture:Menkheti']);
  expect(phrase('khayal')).toEqual(['culture:Khayali']);
  expect(phrase('fire drake')).toEqual(['species:Drake']);
  expect(phrase('ash drake')).toEqual(['species:Drake']);
  expect(phrase('fox spirit')).toEqual(['species:Kitsune']);
  expect(phrase('old drake')).toBeUndefined();
  expect(phrase('starborn')).toBeUndefined();
  expect(phrase('vitra')).toEqual(['species:Vitra']);

  // The reader itself, value by value, with the values as stored: a value with surrounding spaces names nothing.
  const values = [
    'Faeries',
    'Menkheti',
    'Khayali',
    'Drake',
    'Vitra',
    'Kitsune',
    ' Kitsune ',
    'Moon Elf',
    'Nobody',
  ];
  const one = aliasesByValue(w.store, wiki, values);
  const reference = perValue(w.store, wiki, values);
  expect(one.size).toBe(reference.size);
  for (const v of values) expect(one.get(v) ?? [], v).toEqual(reference.get(v) ?? []);
  expect(one.has(' Kitsune ')).toBe(false);
  expect(one.get('Drake')).toEqual(['Ash Drake', 'Fire Drake']);
  expect(aliasesByValue(w.store, wiki, []).size).toBe(0);
});

it('PERF-1 building the vocabulary reads aliases once', () => {
  const w = (open = importTypedWiki(1, { liveChecks: false }));
  const wiki = w.wiki(WIKI).id;
  const people = (from: number, to: number) => {
    const ops: unknown[] = [];
    for (let i = from; i < to; i++) {
      const race = `Race ${String.fromCharCode(65 + i)}`;
      ops.push(
        { op: 'create_entity', ref: `$r${i}`, type: 'species', name: race },
        { op: 'set_fact', subject: `$r${i}`, property: 'alias', value: { text: `${race}kin` } },
        { op: 'create_entity', ref: `$p${i}`, type: 'character', name: `Person ${i}`, firstLife: `$l${i}` },
        { op: 'set_fact', subject: `$l${i}`, property: 'species', value: { text: race } },
      );
    }
    w.edit(WIKI, AUTHOR, ops);
  };
  // Count every run of a statement that reads aliases by name (the name dictionary's full-text reads aside).
  // Statements are cached and handed out again: each is wrapped once.
  const runs: string[] = [];
  const wrapped = new WeakSet<object>();
  const prepare = w.db.prepare.bind(w.db);
  vi.spyOn(w.db, 'prepare').mockImplementation((sql: string) => {
    const statement = prepare(sql);
    if (!sql.includes("'alias'") || sql.includes('facts_fts') || wrapped.has(statement)) return statement;
    wrapped.add(statement);
    for (const m of ['all', 'get', 'iterate', 'run'] as const) {
      const real = (statement[m] as (...a: unknown[]) => unknown).bind(statement);
      Object.defineProperty(statement, m, {
        value: (...a: unknown[]) => {
          runs.push(sql);
          return real(...a);
        },
      });
    }
    return statement;
  });
  const reads = () => {
    runs.length = 0;
    const vocab = buildVocabulary(w.store, wiki, new NameDictionary(w.db, wiki));
    return { reads: runs.length, values: vocab.phrases.size };
  };

  people(0, 5);
  const few = reads();
  people(5, 20);
  const many = reads();
  expect(many.values).toBeGreaterThan(few.values);
  expect(few.reads).toBe(1);
  expect(many.reads).toBe(few.reads);
});
