/**
 * W4g.2 (ADR 0138, FB-056): order_lives renumbers a person's lives, earliest first. Nothing else changes; the entity
 * view, the as-of answer and each life's address follow the new ordinals; revert restores the old order exactly. The
 * case: Yue Bailu's first life, Tamamo-no-Mae, recorded after her later life.
 */
import { describe, expect, it } from 'vitest';
import { freshWiki, WIKI } from './helpers.js';

const AGENT = { author: 'mcp:claude-desktop/writer' };
const OWNER = { author: 'owner' };

describe('FB-056: order_lives', () => {
  it('makes Tamamo-no-Mae the first life, follows in the views, and reverts exactly', () => {
    const w = freshWiki();
    const r = w.edit(WIKI, AGENT, [
      { op: 'create_entity', ref: '$p', type: 'character', name: 'Yue Bailu', firstLife: '$later' },
      { op: 'create_entity', ref: '$first', type: 'incarnation', name: 'Tamamo-no-Mae', person: '$p' },
      { op: 'set_fact', subject: '$first', property: 'title', value: { text: 'Consort' } },
    ]).refs;
    const state = () =>
      w.db
        .prepare<[string], { uid: string; ordinal: number; slug: string; display_name: string }>(
          'SELECT e.uid, e.ordinal, e.slug, e.display_name FROM entities e JOIN entities p ON p.id = e.person_id WHERE p.uid = ? ORDER BY e.id',
        )
        .all(r.$p!);
    const before = state();
    expect(before.map((l) => [l.display_name, l.ordinal])).toEqual([
      ['Yue Bailu', 1],
      ['Tamamo-no-Mae', 2],
    ]);
    const facts = () =>
      w.db.prepare('SELECT uid, subject_id, value_text, version FROM facts ORDER BY id').all();
    const factsBefore = facts();

    // Every life once, earliest first.
    expect(() =>
      w.edit(WIKI, AGENT, [{ op: 'order_lives', person: r.$p!, lives: [r.$first!, r.$first!] }]),
    ).toThrow(/named twice/);
    expect(() =>
      w.edit(WIKI, AGENT, [{ op: 'order_lives', person: r.$p!, lives: [r.$later!, r.$first!] }]),
    ).toThrow(/already in that order/);
    expect(() =>
      w.edit(WIKI, AGENT, [{ op: 'order_lives', person: r.$later!, lives: [r.$later!, r.$first!] }]),
    ).toThrow(/has no lives|not a life/);

    const done = w.edit(WIKI, AGENT, [{ op: 'order_lives', person: r.$p!, lives: [r.$first!, r.$later!] }]);
    expect(w.operationsInWords(done.revision).join(' ')).toMatch(
      /renumbers .*lives, earliest first: .*Tamamo-no-Mae.*, then .*Yue Bailu/,
    );
    expect(state().map((l) => [l.display_name, l.ordinal, l.slug])).toEqual([
      ['Yue Bailu', 2, 'yue-bailu-life-2'],
      ['Tamamo-no-Mae', 1, 'tamamo-no-mae-life-1'],
    ]);
    // Nothing else changed.
    expect(facts()).toEqual(factsBefore);
    // The entity view and the as-of answer list the lives in the new order.
    expect(w.entity(WIKI, r.$p!).incarnations.map((l) => [l.name, l.ordinal])).toEqual([
      ['Tamamo-no-Mae', 1],
      ['Yue Bailu', 2],
    ]);
    expect(
      w.asOf(WIKI, r.$p!, { kind: 'year', year: 1000 }).incarnations.map((l: { name: string }) => l.name),
    ).toEqual(['Tamamo-no-Mae', 'Yue Bailu']);
    // The old address still leads to the life.
    expect(w.entity(WIKI, 'tamamo-no-mae-life-2').uid).toBe(r.$first);

    w.revert(WIKI, done.revision, OWNER);
    expect(state()).toEqual(before);
    expect(w.entity(WIKI, r.$p!).incarnations.map((l) => l.name)).toEqual(['Yue Bailu', 'Tamamo-no-Mae']);
  });
});
