/**
 * FB-151 (brief #315): wiki_entity lists the owner's rulings scoped to an entity, and a revision's words name each
 * ruling it recorded, whether or not the operation had a `ref`.
 */
import { describe, expect, it } from 'vitest';
import type { DatePoint } from '../../src/wiki/dates.js';
import { cleanTextDate } from '../../src/wiki/written-dates.js';
import { freshWiki, WIKI } from './helpers.js';
import { OWNER, call, toolsOf } from './w5a-tools.js';

/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-explicit-any -- tool JSON */

function world() {
  const w = freshWiki();
  const d = (t: string) => cleanTextDate(w.calendar(WIKI), t)!;
  w.setPresent(WIKI, d('5A 931') as DatePoint);
  const r = w.edit(WIKI, OWNER, [
    { op: 'create_entity', ref: '$m', type: 'character', name: 'Mehrana' },
    { op: 'create_entity', ref: '$t', type: 'character', name: 'Tarek' },
    { op: 'create_entity', ref: '$b', type: 'event', name: 'Battle of the Reed Ford' },
    { op: 'set_fact', ref: '$f', subject: '$b', property: 'date', value: { date: d('Azah 16th, 4A 640') } },
  ]).refs as Record<string, string>;
  return { w, r, tools: toolsOf(w) };
}

const rule = (scope: string[], summary: string, extra: Record<string, unknown> = {}) => ({
  op: 'create_ruling' as const,
  summary,
  words: `The owner said: ${summary}.`,
  decidedOn: '2026-12-20',
  scope,
  ...extra,
});

describe('FB-151 rulings on wiki_entity and in a revision’s words', () => {
  it("FB-151 wiki_entity lists the owner's rulings scoped to it", async () => {
    const { w, r, tools } = world();
    const made = w.edit(WIKI, OWNER, [rule([r.$m!], 'Mehrana was never crowned')]);
    const ruling = (w.db.prepare('SELECT uid FROM rulings ORDER BY id DESC LIMIT 1').get() as { uid: string })
      .uid;

    const got = await call(tools, 'wiki_entity', { entity: r.$m });
    expect(got.isError).toBe(false);
    expect(got.body.rulings).toEqual([
      {
        ruling,
        summary: 'Mehrana was never crowned',
        words: 'The owner said: Mehrana was never crowned.',
        decidedOn: '2026-12-20',
        recordedIn: made.revision,
      },
    ]);
    // An entity with none says so with an empty list.
    expect((await call(tools, 'wiki_entity', { entity: r.$t })).body.rulings).toEqual([]);
  });

  it("FB-151 a revision's words name a ruling it recorded without a ref", () => {
    const { w, r } = world();
    const made = w.edit(WIKI, OWNER, [rule([r.$m!], 'Mehrana was never crowned')]);
    const ruling = (w.db.prepare('SELECT uid FROM rulings ORDER BY id DESC LIMIT 1').get() as { uid: string })
      .uid;
    expect(w.revisionInWords(made.revision).changes).toContain(
      `records a ruling ${ruling}: “Mehrana was never crowned”`,
    );
  });

  it('a superseded ruling stays listed and names what superseded it; newest first', async () => {
    const { w, r, tools } = world();
    const first = w.edit(WIKI, OWNER, [rule([r.$m!], 'Mehrana was crowned', { ref: '$a' })]).refs as Record<
      string,
      string
    >;
    w.edit(WIKI, OWNER, [
      rule([r.$m!], 'Mehrana was never crowned', {
        ref: '$b',
        supersedes: first.$a,
        decidedOn: '2026-12-22',
      }),
    ]);
    const later = (w.db.prepare('SELECT uid FROM rulings ORDER BY id DESC LIMIT 1').get() as { uid: string })
      .uid;
    const got = (await call(tools, 'wiki_entity', { entity: r.$m })).body.rulings as any[];
    expect(got.map((x) => x.ruling)).toEqual([later, first.$a]);
    expect(got[0]).not.toHaveProperty('supersededBy');
    expect(got[1]).toMatchObject({ ruling: first.$a, supersededBy: later });
  });

  it('a ruling scoped to a fact only does not appear on the entity', async () => {
    const { w, r, tools } = world();
    w.edit(WIKI, OWNER, [rule([r.$f!], 'The battle was fought in spring')]);
    expect((await call(tools, 'wiki_entity', { entity: r.$b })).body.rulings).toEqual([]);
  });

  it('after a merge, the entity merged into lists the merged entity’s rulings', async () => {
    const { w, r, tools } = world();
    w.edit(WIKI, OWNER, [rule([r.$t!], 'Tarek is Mehrana’s brother')]);
    w.edit(WIKI, OWNER, [{ op: 'merge_entities', from: r.$t!, into: r.$m! }]);
    const got = (await call(tools, 'wiki_entity', { entity: r.$m })).body.rulings as any[];
    expect(got.map((x) => x.summary)).toEqual(['Tarek is Mehrana’s brother']);
  });

  it('the list is capped at 20, with moreRulings counting the rest', async () => {
    const { w, r, tools } = world();
    w.edit(
      WIKI,
      OWNER,
      Array.from({ length: 23 }, (_, i) => rule([r.$m!], `Ruling ${i + 1}`)),
    );
    const got = await call(tools, 'wiki_entity', { entity: r.$m });
    expect(got.body.rulings).toHaveLength(20);
    expect(got.body.moreRulings).toBe(3);
    expect(got.body.rulings[0].summary).toBe('Ruling 23');
  });
});
