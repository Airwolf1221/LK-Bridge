/**
 * W5a.1 part 1 (ADR 0133): outfits are entities. On the imported fixture world, as the live wiki stood before W5a:
 *
 * - `w5a-outfits` defines the outfit type and the image type whose outfit names one, and makes each text outfit an
 *   outfit entity: one per distinct text per wearer, worn by them; the fact keeps its uid, dates and authorship; couple
 *   art gains a fact for its second wearer. Counted; a second start changes nothing.
 * - `w5a-lk-outfits` carried the LegendKeeper-era records over from the bridge's database. W7a.3 (ADR 0145, decision 4)
 *   retired it: where it has not run it records itself, carrying nothing, and says so.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanTextDate } from '../../src/wiki/written-dates.js';
import { LK_OUTFITS, OUTFITS, runUpgrades } from '../../src/wiki/upgrades.js';
import { AGENT } from './w5a-tools.js';
import { imageWorld, WIKI, type ImageWorld } from './w5a-world.js';

let x: ImageWorld;
beforeEach(async () => {
  x = await imageWorld();
});
afterEach(() => x.close());

const outfitFacts = (image: string) =>
  x.svc.db
    .prepare<
      [string],
      {
        uid: string;
        value_kind: string;
        value_entity: number | null;
        start_date: string | null;
        created_rev: number;
      }
    >(
      `SELECT f.uid, f.value_kind, f.value_entity, f.start_date, f.created_rev FROM facts f JOIN entities e ON e.id = f.subject_id
        WHERE e.uid = ? AND f.property = 'outfit' AND f.deleted = 0 ORDER BY f.id`,
    )
    .all(image);
const outfit = (id: number) => {
  const e = x.svc.store.entity(id);
  const wornBy = x.svc.db
    .prepare<[number], { name: string }>(
      `SELECT w.display_name AS name FROM facts f JOIN entities w ON w.id = f.value_entity
        WHERE f.subject_id = ? AND f.property = 'worn_by' AND f.deleted = 0`,
    )
    .all(id)
    .map((r) => r.name);
  const aliases = x.svc.db
    .prepare<[number], { value_text: string }>(
      "SELECT value_text FROM facts WHERE subject_id = ? AND property = 'alias' AND deleted = 0",
    )
    .all(id)
    .map((r) => r.value_text);
  return { type: e.type_key, name: e.display_name, wornBy, aliases };
};

/** Text outfits as agents wrote them before W5a. */
function textOutfits() {
  const d = (text: string) => cleanTextDate(x.svc.calendar(WIKI), text)!;
  x.svc.edit(WIKI, AGENT, [
    {
      op: 'set_fact',
      subject: x.imageOf('as_art1'),
      property: 'outfit',
      value: { text: 'Court dress' },
      start: d('4A 300'),
    },
    { op: 'set_fact', subject: x.imageOf('as_art2'), property: 'outfit', value: { text: 'court  Dress' } },
    {
      op: 'set_fact',
      subject: x.imageOf('as_couple'),
      property: 'outfit',
      value: { text: 'Riding leathers' },
    },
  ]);
}

describe('w5a-outfits: text outfits become outfit entities', () => {
  it('one outfit per distinct text per wearer; the fact keeps its uid, dates and authorship', () => {
    textOutfits();
    const before = outfitFacts(x.imageOf('as_art1'))[0]!;
    const [report] = runUpgrades(x.svc, [OUTFITS]);
    expect(report!.counts).toMatchObject({
      textFacts: 3,
      outfitsCreated: 3,
      factsConverted: 3,
      factsAdded: 1,
      noWearer: 0,
    });
    const after = outfitFacts(x.imageOf('as_art1'))[0]!;
    expect(after).toMatchObject({
      uid: before.uid,
      value_kind: 'entity',
      start_date: before.start_date,
      created_rev: before.created_rev,
    });
    expect(outfit(after.value_entity!)).toMatchObject({
      type: 'outfit',
      name: 'Court dress',
      wornBy: ['Mehrana al-Khalid'],
    });
    // The same text (spacing and case aside) for the same wearer: the same outfit.
    expect(outfitFacts(x.imageOf('as_art2'))[0]!.value_entity).toBe(after.value_entity);
    // Couple art: an outfit for each person it depicts.
    const couple = outfitFacts(x.imageOf('as_couple'));
    expect(couple).toHaveLength(2);
    expect(couple.map((f) => outfit(f.value_entity!).wornBy[0]).sort()).toEqual([
      'Mehrana al-Khalid',
      'Tarek Voss',
    ]);
    // The types are the approved W5a ones.
    expect(
      x.svc.store.typeDef(x.svc.wiki(WIKI).id, 'image')!.fields.find((f) => f.key === 'outfit'),
    ).toMatchObject({
      value: 'entity',
      entityTypes: ['outfit'],
    });
    // One revision by the import, revertible.
    const revs = x.svc.db
      .prepare<[], { n: number }>(
        "SELECT COUNT(*) AS n FROM revisions WHERE summary LIKE 'Outfits are entities%'",
      )
      .get()!.n;
    expect(revs).toBe(1);
    // A second start changes nothing.
    expect(runUpgrades(x.svc, [OUTFITS])).toEqual([]);
  });

  it('a wiki with no text outfits only gains the types', () => {
    const [report] = runUpgrades(x.svc, [OUTFITS]);
    expect(report!.counts).toMatchObject({ textFacts: 0, outfitsCreated: 0, typesDefined: 2 });
  });
});

describe('w5a-lk-outfits: retired in W7a.3', () => {
  it('records itself where it has not run, carrying nothing, and says so; it never runs again', () => {
    const [report] = runUpgrades(x.svc, [LK_OUTFITS]);
    expect(report).toMatchObject({ name: 'w5a-lk-outfits', counts: { carried: 0 } });
    expect(report!.words).toMatch(/not carried over: this pass was retired in W7a\.3/);
    expect(x.svc.db.prepare("SELECT 1 AS ok FROM wiki_upgrades WHERE name = 'w5a-lk-outfits'").get()).toEqual(
      { ok: 1 },
    );
    expect(x.svc.db.prepare("SELECT COUNT(*) AS n FROM entities WHERE type_key = 'outfit'").get()).toEqual({
      n: 0,
    });
    expect(runUpgrades(x.svc, [LK_OUTFITS])).toEqual([]);
  });
});
