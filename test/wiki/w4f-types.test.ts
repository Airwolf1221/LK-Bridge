/* eslint-disable @typescript-eslint/no-unsafe-assignment -- asymmetric matchers */
/**
 * W4f (ADR 0135): types can be changed, as revisions (src/wiki/type-changes.ts): a type added, a field added in each
 * value kind (and used straight after), vocabulary values added, a label reworded, more types allowed; applied and
 * reverted. What facts still use is never taken away: every such change is refused with the counts of facts and where,
 * and a revert while facts use what it added becomes a question. A later change to the same type is reverted first.
 */
import { describe, expect, it } from 'vitest';
import { WikiError } from '../../src/wiki/store.js';
import { importTypedWiki, WIKI, yearOf } from './helpers.js';

const AGENT = { author: 'mcp:Claude desktop/writer', summary: 'A type change the owner asked for' };
const OWNER = { author: 'owner' };

function world() {
  const w = importTypedWiki();
  const r = w.edit(WIKI, OWNER, [
    { op: 'create_entity', ref: '$m', type: 'character', name: 'Mehrana al-Khalid', firstLife: '$m1' },
    { op: 'create_entity', ref: '$t', type: 'character', name: 'Tarek Voss', firstLife: '$t1' },
    { op: 'create_entity', ref: '$arka', type: 'place', name: 'Arka' },
    { op: 'create_entity', ref: '$ashar', type: 'polity', name: 'Kingdom of Ashar' },
  ]);
  return { w, ...(r.refs as Record<'$m' | '$m1' | '$t' | '$t1' | '$arka' | '$ashar', string>) };
}

const refused = (fn: () => unknown): WikiError => {
  try {
    fn();
  } catch (e) {
    if (e instanceof WikiError) return e;
    throw e;
  }
  throw new Error('not refused');
};

const factsOf = (w: ReturnType<typeof world>['w'], property: string) =>
  w.db
    .prepare<[string], { n: number }>('SELECT COUNT(*) AS n FROM facts WHERE property = ? AND deleted = 0')
    .get(property)!.n;

const typeOf = (w: ReturnType<typeof world>['w'], key: string) => w.store.typeDef(w.wiki(WIKI).id, key);

describe('adding a type and fields', () => {
  it('adds a type with fields, takes an entity at once, and reverts (and a revert of the revert puts it back)', () => {
    const { w, $arka } = world();
    const r = w.edit(WIKI, AGENT, [
      {
        op: 'add_type',
        key: 'vessel_class',
        label: 'Vessel class',
        about: 'A class of ships built to one design.',
        lifecycle: ['launched', 'retired'],
        fields: [
          {
            key: 'built_at',
            label: 'Built at',
            value: 'entity',
            types: ['place'],
            about: 'The yard it was built in.',
          },
          { key: 'hulls', label: 'Hulls built', value: 'number', about: 'How many were built.' },
        ],
      },
      { op: 'create_entity', ref: '$c', type: 'vessel_class', name: 'Tide-runner' },
      { op: 'set_fact', subject: '$c', property: 'built_at', value: { entity: $arka } },
      { op: 'set_fact', subject: '$c', property: 'hulls', value: { number: 12 } },
    ]);
    expect(typeOf(w, 'vessel_class')).toMatchObject({
      label: 'Vessel class',
      about: 'A class of ships built to one design.',
      lifecycle: ['launched', 'retired'],
    });
    expect(w.entity(WIKI, 'Tide-runner').type).toBe('vessel_class');
    const words = w.revisionInWords(r.revision).changes.join('\n');
    expect(words).toMatch(/added the type vessel_class “Vessel class”/);
    expect(words).toMatch(/added the field built_at “Built at”, an entity \(place\) to vessel_class/);

    // Reverting it takes back its facts and entity first, then the type: nothing of it is left.
    const back = w.revert(WIKI, r.revision, OWNER);
    expect(back.revert!.questions).toEqual([]);
    expect(typeOf(w, 'vessel_class')).toBeNull();
    expect(w.store.typeKeys(w.wiki(WIKI).id)).not.toContain('vessel_class');
    w.revert(WIKI, back.revision, OWNER);
    expect(typeOf(w, 'vessel_class')?.fields.map((f) => f.key)).toEqual(['built_at', 'hulls']);
  });

  it('adds a field of each value kind, one at a time, each usable straight after', () => {
    const { w, $arka, $ashar } = world();
    const fields = [
      { key: 'harbour_master', label: 'Harbour master', value: 'text', about: 'Who keeps the harbour.' },
      {
        key: 'port_of',
        label: 'Port of',
        value: 'entity',
        types: ['polity'],
        about: 'The polity it serves.',
      },
      { key: 'charter', label: 'Chartered', value: 'date', about: 'When its charter was granted.' },
      { key: 'berths', label: 'Berths', value: 'number', about: 'How many ships it berths.' },
      { key: 'tide', label: 'Tide', value: 'vocabulary', values: ['high', 'low'], about: 'Its usual tide.' },
    ] as const;
    for (const f of fields) w.edit(WIKI, AGENT, [{ op: 'add_field', type: 'place', field: f }]);
    w.edit(WIKI, AGENT, [
      { op: 'set_fact', subject: $arka, property: 'harbour_master', value: { text: 'Old Sefu' } },
      { op: 'set_fact', subject: $arka, property: 'port_of', value: { entity: $ashar } },
      { op: 'set_fact', subject: $arka, property: 'charter', value: { date: yearOf(902) } },
      { op: 'set_fact', subject: $arka, property: 'berths', value: { number: 40 } },
      { op: 'set_fact', subject: $arka, property: 'tide', value: { enum: 'high' } },
    ]);
    const kinds = typeOf(w, 'place')!.fields.filter((f) => fields.some((x) => x.key === f.key));
    expect(kinds.map((f) => [f.key, f.value])).toEqual([
      ['harbour_master', 'text'],
      ['port_of', 'entity'],
      ['charter', 'date'],
      ['berths', 'number'],
      ['tide', 'enum'],
    ]);
    // A value the field does not allow is refused as before.
    expect(() =>
      w.edit(WIKI, AGENT, [{ op: 'set_fact', subject: $arka, property: 'tide', value: { enum: 'slack' } }]),
    ).toThrow(/one of high, low/);
    expect(() =>
      w.edit(WIKI, AGENT, [
        { op: 'set_fact', subject: $arka, property: 'port_of', value: { entity: $arka } },
      ]),
    ).toThrow(/points at a polity, not a place/);
  });

  it('a life-level field of a type with lives is held by the lives; a person-level one by the person', () => {
    const { w, $m, $m1 } = world();
    w.edit(WIKI, AGENT, [
      {
        op: 'add_field',
        type: 'character',
        field: {
          key: 'oath',
          label: 'Oath',
          value: 'text',
          level: 'life',
          about: 'The oath sworn in that life.',
        },
      },
      {
        op: 'add_field',
        type: 'character',
        field: {
          key: 'patron',
          label: 'Patron',
          value: 'text',
          level: 'person',
          about: 'A patron across lives.',
        },
      },
    ]);
    expect(typeOf(w, 'incarnation')!.fields.some((f) => f.key === 'oath')).toBe(true);
    w.edit(WIKI, AGENT, [
      { op: 'set_fact', subject: $m1, property: 'oath', value: { text: 'To the crown' } },
      { op: 'set_fact', subject: $m, property: 'patron', value: { text: 'The Sun' } },
    ]);
    expect(() =>
      w.edit(WIKI, AGENT, [{ op: 'set_fact', subject: $m, property: 'oath', value: { text: 'x' } }]),
    ).toThrow(/belongs to one incarnation/);
    // Without a level, a type with lives asks for one.
    expect(() =>
      w.edit(WIKI, AGENT, [
        {
          op: 'add_field',
          type: 'character',
          field: { key: 'motto', label: 'Motto', value: 'text', about: 'A motto.' },
        },
      ]),
    ).toThrow(/belongs to the person or to one life/);
  });
});

describe('changing a field', () => {
  it('adds vocabulary values, rewords the label and line, lets it name more types; applied and reverted', () => {
    const { w, $arka } = world();
    w.edit(WIKI, AGENT, [
      {
        op: 'add_field',
        type: 'place',
        field: {
          key: 'climate',
          label: 'Climate',
          value: 'vocabulary',
          values: ['arid'],
          about: 'Its climate.',
        },
      },
      {
        op: 'add_field',
        type: 'place',
        field: {
          key: 'ruler',
          label: 'Ruler',
          value: 'entity',
          types: ['character'],
          about: 'Who rules it.',
        },
      },
    ]);
    const r = w.edit(WIKI, AGENT, [
      {
        op: 'change_field',
        type: 'place',
        field: 'climate',
        addValues: ['temperate', 'humid'],
        label: 'Usual climate',
      },
      {
        op: 'change_field',
        type: 'place',
        field: 'ruler',
        addTypes: ['polity'],
        about: 'Who or what rules it.',
      },
    ]);
    const place = typeOf(w, 'place')!;
    expect(place.fields.find((f) => f.key === 'climate')).toMatchObject({
      label: 'Usual climate',
      values: ['arid', 'temperate', 'humid'],
    });
    expect(place.fields.find((f) => f.key === 'ruler')).toMatchObject({
      entityTypes: ['character', 'polity'],
      about: 'Who or what rules it.',
    });
    expect(w.revisionInWords(r.revision).changes.join('\n')).toMatch(
      /changed the field place.climate: label “Climate” → “Usual climate”; values added: temperate, humid/,
    );
    w.edit(WIKI, AGENT, [{ op: 'set_fact', subject: $arka, property: 'climate', value: { enum: 'humid' } }]);
    // A fact now uses a value the change added: reverting it is a question, and nothing changes.
    const back = w.revert(WIKI, r.revision, OWNER);
    expect(back.revert!.questions).toEqual([
      expect.objectContaining({
        kind: 'type',
        uid: 'place',
        why: expect.stringMatching(/the value “humid” of climate: 1 fact on 1 entity \(Arka\)/),
      }),
    ]);
    expect(typeOf(w, 'place')!.fields.find((f) => f.key === 'climate')!.values).toContain('humid');
    expect(factsOf(w, 'climate')).toBe(1);
  });
});

describe('what is refused, with the counts of facts and where', () => {
  function used() {
    const x = world();
    x.w.edit(WIKI, AGENT, [
      {
        op: 'add_field',
        type: 'place',
        field: {
          key: 'tide',
          label: 'Tide',
          value: 'vocabulary',
          values: ['high', 'low'],
          about: 'Its tide.',
        },
      },
      {
        op: 'add_field',
        type: 'place',
        field: { key: 'ruler', label: 'Ruler', value: 'entity', about: 'Who rules it.' },
      },
    ]);
    x.w.edit(WIKI, OWNER, [
      { op: 'set_fact', subject: x.$arka, property: 'tide', value: { enum: 'high' } },
      { op: 'set_fact', subject: x.$arka, property: 'ruler', value: { entity: x.$ashar } },
    ]);
    return x;
  }

  it('removing a field in use', () => {
    const { w } = used();
    const e = refused(() => w.edit(WIKI, AGENT, [{ op: 'remove_field', type: 'place', field: 'tide' }]));
    expect(e.code).toBe('TYPE_IN_USE');
    expect(e.message).toMatch(
      /Removing the field tide is refused: the wiki still uses it\. the field tide: 1 fact on 1 entity \(Arka\)/,
    );
  });

  it('changing a value kind in use', () => {
    const { w } = used();
    const e = refused(() =>
      w.edit(WIKI, AGENT, [{ op: 'change_field', type: 'place', field: 'tide', value: 'text' }]),
    );
    expect(e.message).toMatch(/the field tide holding vocabulary: 1 fact on 1 entity \(Arka\)/);
  });

  it('narrowing the types a field names, while a fact names one of them', () => {
    const { w } = used();
    const e = refused(() =>
      w.edit(WIKI, AGENT, [{ op: 'change_field', type: 'place', field: 'ruler', removeTypes: ['polity'] }]),
    );
    expect(e.message).toMatch(/ruler naming polity: 1 fact on 1 entity \(Arka\)/);
  });

  it('removing a vocabulary value in use', () => {
    const { w } = used();
    const e = refused(() =>
      w.edit(WIKI, AGENT, [{ op: 'change_field', type: 'place', field: 'tide', removeValues: ['high'] }]),
    );
    expect(e.message).toMatch(/the value “high” of tide: 1 fact on 1 entity \(Arka\)/);
    // A value nothing uses goes.
    w.edit(WIKI, AGENT, [{ op: 'change_field', type: 'place', field: 'tide', removeValues: ['low'] }]);
    expect(typeOf(w, 'place')!.fields.find((f) => f.key === 'tide')!.values).toEqual(['high']);
  });

  it('a field nothing uses is removed, and a revert puts it back', () => {
    const { w } = world();
    w.edit(WIKI, AGENT, [
      { op: 'add_field', type: 'place', field: { key: 'moot', label: 'Moot', value: 'text', about: 'x' } },
    ]);
    const r = w.edit(WIKI, AGENT, [{ op: 'remove_field', type: 'place', field: 'moot' }]);
    expect(typeOf(w, 'place')!.fields.some((f) => f.key === 'moot')).toBe(false);
    w.revert(WIKI, r.revision, OWNER);
    expect(typeOf(w, 'place')!.fields.some((f) => f.key === 'moot')).toBe(true);
  });
});

describe('reverting a type change', () => {
  it('while facts use the field it added: a revert_overlap question, the field and the facts kept', () => {
    const { w, $m1 } = world();
    const r = w.edit(WIKI, AGENT, [
      {
        op: 'add_field',
        type: 'character',
        field: { key: 'oath', label: 'Oath', value: 'text', level: 'life', about: 'x' },
      },
    ]);
    w.edit(WIKI, OWNER, [
      { op: 'set_fact', subject: $m1, property: 'oath', value: { text: 'To the crown' } },
    ]);
    const back = w.revert(WIKI, r.revision, OWNER);
    const q = back.revert!.questions[0]!;
    expect(q.kind).toBe('type');
    expect(q.why).toMatch(/the field oath: 1 fact on 1 entity/);
    const open = w.overlapQuestions(WIKI).find((x) => x.question === q.question)!;
    expect(open.text).toMatch(/A type revert never deletes facts/);
    expect(typeOf(w, 'character')!.fields.some((f) => f.key === 'oath')).toBe(true);
    expect(typeOf(w, 'incarnation')!.fields.some((f) => f.key === 'oath')).toBe(true);
    expect(factsOf(w, 'oath')).toBe(1);
  });

  it('a later change to the same type is reverted first', () => {
    const { w } = world();
    const a = w.edit(WIKI, AGENT, [
      { op: 'add_field', type: 'place', field: { key: 'moot', label: 'Moot', value: 'text', about: 'x' } },
    ]);
    const b = w.edit(WIKI, AGENT, [{ op: 'change_field', type: 'place', field: 'moot', label: 'Moot hall' }]);
    expect(() => w.revert(WIKI, a.revision, OWNER)).toThrow(
      new RegExp(`The type place has changed since \\(${b.revision}\\)`),
    );
    w.revertTogether(WIKI, [a.revision, b.revision], OWNER);
    expect(typeOf(w, 'place')!.fields.some((f) => f.key === 'moot')).toBe(false);
  });

  it('a preview or a refused apply leaves no type behind', () => {
    const { w } = world();
    const d = w.openRevision(WIKI, AGENT);
    w.addOperations(d, [
      { op: 'add_field', type: 'place', field: { key: 'moot', label: 'Moot', value: 'text', about: 'x' } },
    ]);
    expect(typeOf(w, 'place')!.fields.some((f) => f.key === 'moot')).toBe(false);
    w.preview(d);
    expect(typeOf(w, 'place')!.fields.some((f) => f.key === 'moot')).toBe(false);
    expect(() =>
      w.edit(WIKI, AGENT, [
        { op: 'add_field', type: 'place', field: { key: 'moot', label: 'Moot', value: 'text', about: 'x' } },
        { op: 'set_fact', subject: 'e_nope', property: 'moot', value: { text: 'x' } },
      ]),
    ).toThrow();
    expect(typeOf(w, 'place')!.fields.some((f) => f.key === 'moot')).toBe(false);
  });
});
