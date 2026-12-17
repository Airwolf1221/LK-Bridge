/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-explicit-any -- tool JSON */
/**
 * W4g.2 (ADR 0138, 2g): convert_field, a text field made an entity field. The preview proposes an entity for each value
 * by name or alias, singular or plural (“Faerie” → Faeries), lists the unmatched and the ambiguous apart and never
 * guesses; the conversion is refused while a value is unmapped; one revision converts every fact in place (uid, dates,
 * status and sources kept) and the field's kind; a revert puts the text and the kind back exactly; the prose check then
 * compares the species by the entity's names. Fixtures only.
 */
import { describe, expect, it } from 'vitest';
import { canonical } from '../../src/wiki/store.js';
import { vocabulary } from '../../src/wiki/checks/live.js';
import type { WikiService } from '../../src/wiki/service.js';
import { importTypedWiki, WIKI } from './helpers.js';
import { typeCall } from './w4g2-helpers.js';

const AGENT = { author: 'mcp:claude-desktop/writer' };
const OWNER = { author: 'owner' };

function world() {
  const w = importTypedWiki(1, { liveChecks: false });
  const r = w.edit(WIKI, AGENT, [
    { op: 'create_entity', ref: '$fae', type: 'species', name: 'Faeries' },
    { op: 'create_entity', ref: '$hum', type: 'species', name: 'Human' },
    { op: 'create_entity', ref: '$elf1', type: 'species', name: 'Moon Elf' },
    { op: 'create_entity', ref: '$elf2', type: 'species', name: 'Moon Elves', distinct: true },
    { op: 'create_entity', ref: '$kit', type: 'species', name: 'Nine-tails' },
    { op: 'set_fact', subject: '$kit', property: 'alias', value: { text: 'Kitsune' } },
    { op: 'create_entity', ref: '$mira', type: 'character', name: 'Mira', firstLife: '$mira1' },
    { op: 'create_entity', ref: '$oren', type: 'character', name: 'Oren', firstLife: '$oren1' },
    { op: 'create_entity', ref: '$tal', type: 'character', name: 'Tal', firstLife: '$tal1' },
    { op: 'create_entity', ref: '$yue', type: 'character', name: 'Yue', firstLife: '$yue1' },
    {
      op: 'set_fact',
      ref: '$f1',
      subject: '$mira1',
      property: 'species',
      value: { text: 'Faerie' },
      start: { kind: 'year', year: 900 },
    },
    { op: 'set_fact', subject: '$oren1', property: 'species', value: { text: 'Faerie' } },
    { op: 'set_fact', subject: '$tal1', property: 'species', value: { text: 'Human' } },
    { op: 'set_fact', subject: '$tal1', property: 'culture', value: { text: 'Menkheti' } },
    { op: 'set_fact', subject: '$yue1', property: 'species', value: { text: 'Kitsune' } },
    { op: 'set_fact', subject: '$oren1', property: 'species', value: { text: 'Moon Elf' } },
    { op: 'set_fact', subject: '$mira1', property: 'species', value: { text: 'Dragonkin' } },
  ]).refs;
  return { w, r };
}

const speciesFacts = (w: WikiService) =>
  w.db
    .prepare(
      "SELECT uid, subject_id, value_kind, value_text, value_entity, start_date, status, version FROM facts WHERE property = 'species' AND deleted = 0 ORDER BY id",
    )
    .all() as {
    uid: string;
    value_kind: string;
    value_text: string | null;
    value_entity: number | null;
    version: number;
  }[];
const typeDefs = (w: WikiService) =>
  canonical(['character', 'incarnation'].map((k) => w.store.typeDef(w.wiki(WIKI).id, k)));

describe('2g: convert_field', () => {
  it('previews by name, alias, singular or plural; lists unmatched and ambiguous apart', () => {
    const { w, r } = world();
    const p = w.previewConvertField(WIKI, 'character', 'species', ['species']);
    expect(p.facts).toBe(6);
    expect(p.from).toBe('text');
    expect(p.matched.map((m) => [m.value, m.facts, m.entity.uid])).toEqual([
      ['Faerie', 2, r.$fae],
      ['Human', 1, r.$hum],
      ['Kitsune', 1, r.$kit],
    ]);
    expect(p.unmatched).toEqual([{ value: 'Dragonkin', facts: 1 }]);
    expect(p.ambiguous.map((a) => [a.value, a.candidates.map((c) => c.uid)])).toEqual([
      ['Moon Elf', [r.$elf1, r.$elf2]],
    ]);
    expect(() => w.previewConvertField(WIKI, 'character', 'birthday', ['species'])).toThrow(/not a field/);
    expect(() => w.previewConvertField(WIKI, 'character', 'species', ['nation'])).toThrow(/no type “nation”/);
  });

  it('is refused while a value is unmapped; converts in one revision; reverts exactly', () => {
    const { w, r } = world();
    const before = speciesFacts(w);
    const defs = typeDefs(w);
    const map = [
      { value: 'Faerie', entity: r.$fae },
      { value: 'Human', entity: r.$hum },
      { value: 'Kitsune', entity: r.$kit },
    ];
    expect(() =>
      w.edit(WIKI, OWNER, [
        { op: 'convert_field', type: 'character', field: 'species', types: ['species'], map },
      ]),
    ).toThrow(
      /2 values of character\.species are not mapped: “Moon Elf” \(1\), “Dragonkin” \(1\)|not mapped: .*Moon Elf.*Dragonkin|not mapped: .*Dragonkin.*Moon Elf/,
    );
    expect(speciesFacts(w)).toEqual(before);
    // A value mapped to an entity of another type is refused.
    expect(() =>
      w.edit(WIKI, OWNER, [
        {
          op: 'convert_field',
          type: 'character',
          field: 'species',
          types: ['species'],
          map: [...map, { value: 'Moon Elf', entity: r.$mira }, { value: 'Dragonkin', stub: 'species' }],
        },
      ]),
    ).toThrow(/a character: the field will name species/);

    const done = w.edit(WIKI, OWNER, [
      {
        op: 'convert_field',
        type: 'character',
        field: 'species',
        types: ['species'],
        map: [...map, { value: 'Moon Elf', entity: r.$elf1 }, { value: 'Dragonkin', stub: 'species' }],
      },
    ]);
    const after = speciesFacts(w);
    // In place: the same facts, each now an entity, dates and status kept.
    expect(after.map((f) => f.uid)).toEqual(before.map((f) => f.uid));
    expect(after.every((f) => f.value_kind === 'entity' && f.value_text === null)).toBe(true);
    expect(after[0]).toMatchObject({ start_date: (before[0] as any).start_date, status: 'established' });
    const dragonkin = w.db
      .prepare<[], { uid: string }>(
        "SELECT uid FROM entities WHERE display_name = 'Dragonkin' AND type_key = 'species'",
      )
      .get()!.uid;
    expect(w.store.entity(after[after.length - 1]!.value_entity!).uid).toBe(dragonkin);
    const species = w.store.typeDef(w.wiki(WIKI).id, 'incarnation')!.fields.find((f) => f.key === 'species')!;
    expect(species).toMatchObject({ value: 'entity', entityTypes: ['species'] });
    // The culture field is untouched.
    expect(
      w.db.prepare("SELECT value_kind FROM facts WHERE property = 'culture' AND deleted = 0").get(),
    ).toEqual({ value_kind: 'text' });
    expect(w.operationsInWords(done.revision).join(' ')).toMatch(
      /converts the field character\.species from text to entities \(species\): 5 values mapped, 1 to new stubs/,
    );

    // The prose check compares the species by the entity's names, singular or plural.
    const v = vocabulary(w.store, w.wiki(WIKI).id);
    expect(v.phrases.get('faerie')).toEqual([{ property: 'species', value: 'Faeries' }]);
    expect(v.phrases.get('faeries')).toEqual([{ property: 'species', value: 'Faeries' }]);

    w.revert(WIKI, done.revision, OWNER);
    const back = speciesFacts(w);
    expect(back.map(({ version: _v, ...x }) => x)).toEqual(before.map(({ version: _v, ...x }: any) => x));
    expect(typeDefs(w)).toBe(defs);
    expect(w.store.entity(dragonkin).deleted).toBe(1);
  });

  it('wiki_type previews without the owner’s words, and converts only with them', async () => {
    const { w, r } = world();
    const change = { op: 'convert_field', type: 'character', field: 'species', types: ['species'] };
    const p = await typeCall(w, { change, preview: true, ownerWords: undefined });
    expect(p.isError).toBe(false);
    expect(p.body.preview.unmatched).toEqual([{ value: 'Dragonkin', facts: 1 }]);
    expect(p.body.next).toMatch(/unmatched and ambiguous/);
    const map = [
      { value: 'Faerie', entity: r.$fae },
      { value: 'Human', entity: r.$hum },
      { value: 'Kitsune', entity: r.$kit },
      { value: 'Moon Elf', entity: r.$elf2 },
      { value: 'Dragonkin', stub: 'species' },
    ];
    const without = await typeCall(w, { change: { ...change, map }, ownerWords: undefined });
    expect(without.body.error.code).toBe('OWNER_WORDS_REQUIRED');
    const ok = await typeCall(w, { change: { ...change, map } });
    expect(ok.isError).toBe(false);
    expect(speciesFacts(w).every((f) => f.value_kind === 'entity')).toBe(true);
  });
});
