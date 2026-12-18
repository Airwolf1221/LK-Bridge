/**
 * W4g.2 part 2a (ADR 0138; the owner's decision 3 of 16 December 2026): lifelong fields and undated facts as of a date.
 *
 * - A lifelong field's undated fact holds across its subject's whole life, and never before birth or after death.
 * - Any other undated fact reads “possibly” before the present: not dated, known only by the present.
 * - “unknown (by X)” holds from X, possibly before; never before the life begins.
 * - Dated, event-anchored and relative facts are judged as before.
 */
import { describe, expect, it } from 'vitest';
import type { DatePoint } from '../../src/wiki/dates.js';
import { cleanTextDate } from '../../src/wiki/written-dates.js';
import { LIFELONG_FIELDS, runUpgrades } from '../../src/wiki/upgrades.js';
import { UNDATED_REASON } from '../../src/wiki/asof.js';
import { freshWiki, WIKI } from './helpers.js';
import { IMPORT, OWNER } from './w5a-tools.js';

function world() {
  const w = freshWiki();
  const d = (text: string) => cleanTextDate(w.calendar(WIKI), text)!;
  w.setPresent(WIKI, d('5A 931') as DatePoint);
  const r = w.edit(WIKI, OWNER, [
    { op: 'create_entity', ref: '$m', type: 'character', name: 'Mehrana al-Khalid', firstLife: '$l' },
    { op: 'set_fact', subject: '$l', property: 'born', value: { date: d('4A 600') } },
    { op: 'set_fact', subject: '$l', property: 'died', value: { date: d('4A 950') } },
    // FB-006: an office imported without dates.
    { op: 'create_entity', ref: '$o', type: 'office', name: 'Grand Vizier of Ashar' },
    { op: 'set_fact', ref: '$office', subject: '$l', property: 'office', value: { entity: '$o' } },
    { op: 'set_fact', ref: '$race', subject: '$l', property: 'species', value: { text: 'Human' } },
    { op: 'set_fact', ref: '$soul', subject: '$m', property: 'soul', value: { text: 'Old' } },
    {
      op: 'set_fact',
      ref: '$culture',
      subject: '$l',
      property: 'culture',
      value: { text: 'Menkheti' },
      start: { kind: 'unknown', by: d('4A 700') as DatePoint },
    },
    // FB-007: a marriage whose phase was imported undated.
    { op: 'create_entity', ref: '$rel', type: 'relationship', name: 'Marriage of Mehrana and Idris' },
    { op: 'set_fact', subject: '$rel', property: 'participant', value: { entity: '$m' } },
    { op: 'set_fact', ref: '$phase', subject: '$rel', property: 'phase', value: { text: 'married' } },
  ]).refs as Record<string, string>;
  const fact = (at: string, uid: string) => {
    const a = w.asOf(WIKI, r.$m!, d(at), { includeFalse: true });
    const all = [...a.facts, ...a.incarnations.flatMap((l) => l.facts)];
    return all.find((f) => f.fact === uid);
  };
  return { w, d, r, fact };
}

describe('2a: lifelong fields and undated facts', () => {
  it('character species and soul are lifelong; a lifelong undated fact holds from birth to death', () => {
    const { w, r, fact } = world();
    const def = w.store.typeDef(w.wiki(WIKI).id, 'character')!;
    expect(def.fields.filter((f) => f.lifelong).map((f) => f.key)).toEqual(['species', 'soul']);
    expect(fact('4A 600', r.$race!)).toMatchObject({ truth: 'true' });
    expect(fact('4A 900', r.$race!)).toMatchObject({ truth: 'true' });
    expect(fact('4A 500', r.$race!)).toMatchObject({ truth: 'false' });
    expect(fact('5A 10', r.$race!)).toMatchObject({ truth: 'false' });
    // The person's soul: across its lives.
    expect(fact('4A 700', r.$soul!)).toMatchObject({ truth: 'true' });
    expect(fact('4A 100', r.$soul!)).toMatchObject({ truth: 'false' });
  });

  it('FB-006: an undated office is not claimed at birth; it reads “possibly”, known only by the present', () => {
    const { r, fact } = world();
    expect(fact('4A 600', r.$office!)).toMatchObject({ truth: 'possibly', reason: UNDATED_REASON });
    expect(fact('4A 500', r.$office!)).toMatchObject({ truth: 'false' });
  });

  it('FB-007: an undated marriage phase centuries before is “possibly”, not true', () => {
    const { w, d, r } = world();
    const a = w.asOf(WIKI, r.$m!, d('4A 610'));
    const phase = a.relationships[0]!.phases.find((p) => p.fact === r.$phase);
    expect(phase).toMatchObject({ truth: 'possibly', reason: UNDATED_REASON });
    // At the present it holds.
    const now = w.asOf(WIKI, r.$rel!, d('5A 931')).facts.find((f) => f.fact === r.$phase);
    expect(now).toMatchObject({ truth: 'true' });
  });

  it('“unknown (by X)” holds from X, possibly before, never before birth', () => {
    const { r, fact } = world();
    expect(fact('4A 720', r.$culture!)).toMatchObject({ truth: 'true' });
    expect(fact('4A 650', r.$culture!)).toMatchObject({ truth: 'possibly' });
    expect(fact('4A 550', r.$culture!)).toMatchObject({ truth: 'false' });
  });

  it('a dated fact is judged as before', () => {
    const { w, d, r, fact } = world();
    const f = w.edit(WIKI, OWNER, [
      {
        op: 'set_fact',
        ref: '$t',
        subject: w.store.uidOf('entity', w.store.fact(r.$race!).subject_id),
        property: 'title',
        value: { text: 'Lady of Ashar' },
        start: d('4A 620'),
      },
    ]).refs.$t!;
    expect(fact('4A 700', f)).toMatchObject({ truth: 'true' });
    expect(fact('4A 610', f)).toMatchObject({ truth: 'false' });
  });

  it('the once-only pass makes species and soul lifelong on a wiki made before, as one revertible revision', () => {
    const w = freshWiki();
    const wikiId = w.wiki(WIKI).id;
    const strip = (type: string) => {
      const def = w.store.typeDef(wikiId, type)!;
      w.store.defineType(
        wikiId,
        type,
        { ...def, fields: def.fields.map(({ lifelong: _l, ...f }) => f) },
        true,
      );
    };
    strip('character');
    strip('incarnation');
    w.db.exec(`DELETE FROM wiki_upgrades WHERE name = '${LIFELONG_FIELDS.name}'`);
    expect(runUpgrades(w, [LIFELONG_FIELDS])[0]!.counts).toEqual({ wikis: 1, made: 2, had: 0 });
    const lifelong = (type: string) =>
      w.store
        .typeDef(wikiId, type)!
        .fields.filter((f) => f.lifelong)
        .map((f) => f.key);
    expect(lifelong('character')).toEqual(['species', 'soul']);
    expect(lifelong('incarnation')).toEqual(['species']);
    w.db.exec(`DELETE FROM wiki_upgrades WHERE name = '${LIFELONG_FIELDS.name}'`);
    expect(runUpgrades(w, [LIFELONG_FIELDS])[0]!.counts).toEqual({ wikis: 1, made: 0, had: 2 });
    const rev = w.db
      .prepare<[], { uid: string }>(
        "SELECT uid FROM revisions WHERE author = 'importer' ORDER BY id DESC LIMIT 1",
      )
      .get()!.uid;
    w.revert(WIKI, rev, OWNER);
    expect(lifelong('character')).toEqual([]);
    void IMPORT;
  });
});
