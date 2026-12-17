/**
 * W4g.2 part 2f (ADR 0138; the owner's decision 7 of 16 December 2026, FB-012): retyping into a type with lives makes
 * the first life. Its names and life-level facts (born, died, offices, titles) move to the life; person-level facts and
 * documents stay with the person, which keeps one name, the present one. Revert puts everything back exactly. The other
 * way (a person into a type without lives) stays refused.
 */
import { describe, expect, it } from 'vitest';
import type { DatePoint } from '../../src/wiki/dates.js';
import { cleanTextDate } from '../../src/wiki/written-dates.js';
import { freshWiki, WIKI } from './helpers.js';
import { AGENT, OWNER } from './w5a-tools.js';

describe('2f: retype into a type with lives', () => {
  it('makes the first life, moves its life-level facts, and reverts exactly', () => {
    const w = freshWiki();
    const d = (t: string) => cleanTextDate(w.calendar(WIKI), t)!;
    w.setPresent(WIKI, d('5A 931') as DatePoint);
    // FB-012: a person imported as an artefact (its export case is not in this repository; the shape is).
    const r = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$x', type: 'artefact', name: 'Tamamo', nameStart: d('4A 300') },
      { op: 'create_entity', ref: '$p', type: 'polity', name: 'Devlet' },
      { op: 'set_fact', ref: '$held', subject: '$x', property: 'held_by', value: { entity: '$p' } },
      { op: 'create_document', ref: '$doc', entity: '$x', name: 'Tamamo' },
    ]).refs as Record<string, string>;
    w.edit(WIKI, OWNER, [{ op: 'rename_entity', entity: r.$x!, name: 'Yue Bailu', start: d('4A 400') }]);
    const before = w.db
      .prepare<[string], { uid: string; subject_id: number; property: string }>(
        'SELECT f.uid, f.subject_id, f.property FROM facts f JOIN entities e ON e.id = f.subject_id WHERE e.uid = ? AND f.deleted = 0 ORDER BY f.id',
      )
      .all(r.$x!);
    const retyped = w.edit(WIKI, AGENT, [
      {
        op: 'retype',
        entity: r.$x!,
        type: 'character',
        fields: { held_by: 'allegiance' },
        firstLife: '$life',
      },
    ]);
    const life = (retyped.refs as Record<string, string>).$life!;
    const e = w.store.entity(r.$x!);
    const l = w.store.entity(life);
    expect(e.type_key).toBe('character');
    expect([l.type_key, l.person_id, l.ordinal, l.display_name]).toEqual([
      'incarnation',
      e.id,
      1,
      'Yue Bailu',
    ]);
    const on = (id: number) =>
      w.db
        .prepare<[number], { property: string; v: string | null }>(
          'SELECT property, COALESCE(value_text, value_entity) AS v FROM facts WHERE subject_id = ? AND deleted = 0 ORDER BY id',
        )
        .all(id)
        .map((x) => `${x.property}:${x.v}`);
    // The names and the allegiance (a life-level field) are the life's; the person has its present name.
    expect(on(l.id)).toEqual(['name:Tamamo', `allegiance:${w.store.entity(r.$p!).id}`, 'name:Yue Bailu']);
    expect(on(e.id)).toEqual(['name:Yue Bailu']);
    expect(w.store.document(r.$doc!).entity_id).toBe(e.id);
    // As of 4A 350 the life lived as Tamamo.
    expect(
      w.asOf(WIKI, r.$x!, d('4A 350')).incarnations[0]!.facts.find((f) => f.property === 'name')!.value,
    ).toBe('Tamamo');
    w.revert(WIKI, retyped.revision, OWNER);
    expect(w.store.entity(r.$x!).type_key).toBe('artefact');
    expect(w.store.entity(life).deleted).toBe(1);
    expect(
      w.db
        .prepare<[string], { uid: string; subject_id: number; property: string }>(
          'SELECT f.uid, f.subject_id, f.property FROM facts f JOIN entities e ON e.id = f.subject_id WHERE e.uid = ? AND f.deleted = 0 ORDER BY f.id',
        )
        .all(r.$x!),
    ).toEqual(before);
  });

  it('a person with lives does not become a type without them', () => {
    const w = freshWiki();
    const m = (
      w.edit(WIKI, OWNER, [{ op: 'create_entity', ref: '$m', type: 'character', name: 'Mehrana' }])
        .refs as Record<string, string>
    ).$m!;
    expect(() => w.edit(WIKI, AGENT, [{ op: 'retype', entity: m, type: 'artefact' }])).toThrow(
      /a Character has lives and an Artefact does not/,
    );
  });
});
