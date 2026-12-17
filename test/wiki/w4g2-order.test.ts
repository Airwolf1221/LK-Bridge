/**
 * W4g.2 part 2b (ADR 0138; the owner's decision 4 of 16 December 2026): any one-at-a-time field can be put in order
 * without dates, as names could (`order_names` with `field`). An order the dates contradict is refused naming both; the
 * last placed value not ended is current; at a past date each placed only by the order is “possibly”. Names keep
 * “formerly” and “also known as”.
 */
import { describe, expect, it } from 'vitest';
import type { DatePoint } from '../../src/wiki/dates.js';
import { cleanTextDate } from '../../src/wiki/written-dates.js';
import { runUpgrades, UNDATED_OVERLAPS } from '../../src/wiki/upgrades.js';
import { checkedWiki, WIKI } from './helpers.js';
import { AGENT, OWNER } from './w5a-tools.js';

function world() {
  const w = checkedWiki();
  const d = (text: string) => cleanTextDate(w.calendar(WIKI), text)!;
  w.setPresent(WIKI, d('5A 931') as DatePoint);
  // Nahla (e_95rwenv5wdpvdcv9 in the live wiki): Faerie, then Menkheti, neither dated.
  const r = w.edit(WIKI, OWNER, [
    { op: 'create_entity', ref: '$n', type: 'character', name: 'Nahla', firstLife: '$l' },
    { op: 'set_fact', ref: '$faerie', subject: '$l', property: 'culture', value: { text: 'Faerie' } },
    { op: 'set_fact', ref: '$menkheti', subject: '$l', property: 'culture', value: { text: 'Menkheti' } },
  ]).refs as Record<string, string>;
  const culture = (at: string) =>
    Object.fromEntries(
      w
        .asOf(WIKI, r.$n!, d(at), { includeFalse: true })
        .incarnations[0]!.facts.filter((f) => f.property === 'culture')
        .map((f) => [f.value as string, f.truth]),
    );
  return { w, d, r, culture };
}

describe('2b: an order without dates for any one-at-a-time field', () => {
  it('Nahla’s culture: Faerie, then Menkheti; current at the present, possibly before; revertible', () => {
    const { w, r, culture } = world();
    const open = () =>
      w.findings(WIKI, { kind: 'overlap' as never }).findings.filter((f) => f.state === 'open');
    // Two cultures at once: an overlap finding.
    expect(open()).toHaveLength(1);
    const applied = w.edit(WIKI, AGENT, [
      { op: 'order_names', entity: r.$l!, field: 'culture', names: ['Faerie', 'Menkheti'] },
    ]);
    expect(culture('5A 931')).toEqual({ Faerie: 'false', Menkheti: 'true' });
    expect(culture('4A 300')).toEqual({ Faerie: 'possibly', Menkheti: 'possibly' });
    const reason = w
      .asOf(WIKI, r.$n!, cleanTextDate(w.calendar(WIKI), '4A 300')!)
      .incarnations[0]!.facts.find((f) => f.value === 'Faerie')!.reason;
    expect(reason).toBe('not dated: placed only by its order (before Menkheti)');
    // In order, they no longer overlap.
    expect(open()).toEqual([]);
    w.revert(WIKI, applied.revision, OWNER);
    expect(w.store.fact(r.$menkheti!).role).toBeNull();
    expect(culture('5A 931')).toEqual({ Faerie: 'true', Menkheti: 'true' });
  });

  it('an order the dates contradict is refused, naming both', () => {
    const { w, d, r } = world();
    w.edit(WIKI, OWNER, [
      { op: 'set_fact', fact: r.$faerie!, start: d('4A 500') },
      { op: 'set_fact', fact: r.$menkheti!, end: d('4A 300') },
    ]);
    expect(() =>
      w.edit(WIKI, AGENT, [
        { op: 'order_names', entity: r.$l!, field: 'culture', names: ['Faerie', 'Menkheti'] },
      ]),
    ).toThrow(/order of Nahla.*culture is refused: “Menkheti” \(f_\S+.*\) would come after “Faerie”/);
  });

  it('refuses a field that holds many values at once, or one the type does not have', () => {
    const { w, r } = world();
    w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$a', type: 'institution', name: 'Ulema' },
      { op: 'create_entity', ref: '$b', type: 'institution', name: 'Guild' },
      { op: 'set_fact', subject: r.$l!, property: 'member_of', value: { entity: '$a' } },
      { op: 'set_fact', subject: r.$l!, property: 'member_of', value: { entity: '$b' } },
    ]);
    expect(() =>
      w.edit(WIKI, AGENT, [
        { op: 'order_names', entity: r.$l!, field: 'member_of', names: ['Ulema', 'Guild'] },
      ]),
    ).toThrow(/member_of holds many values at once/);
    expect(() =>
      w.edit(WIKI, AGENT, [{ op: 'order_names', entity: r.$l!, field: 'colour', names: ['a', 'b'] }]),
    ).toThrow(/“colour” is not a field/);
  });

  it('2h: an overlap of two undated values says to put them in order; the pass rewords those raised, once', () => {
    const { w } = world();
    const open = () =>
      w.findings(WIKI, { kind: 'overlap' as never }).findings.filter((f) => f.state === 'open');
    expect(open()).toHaveLength(1);
    expect(open()[0]!.text).toMatch(
      /Nahla’s culture is one at a time, but fact f_\w+ \(Faerie\) and fact f_\w+ \(Menkheti\) are both undated, so both hold by the present, at once\. If one came before the other, put them in order \(order_names, field culture: earliest first; no date is written\); if their dates are known, give each its period\./,
    );
    // One raised before W4g.2, in the old words.
    const id = w.db.prepare<[], { id: number }>("SELECT id FROM findings WHERE kind = 'overlap'").get()!.id;
    w.db
      .prepare('UPDATE findings SET text = ? WHERE id = ?')
      .run('… both hold at all times (neither has dates).', id);
    w.db.exec(`DELETE FROM wiki_upgrades WHERE name = '${UNDATED_OVERLAPS.name}'`);
    expect(runUpgrades(w, [UNDATED_OVERLAPS])[0]!.counts).toEqual({ open: 1, undated: 1, rewritten: 1 });
    expect(open()[0]!.text).toMatch(/put them in order/);
    w.db.exec(`DELETE FROM wiki_upgrades WHERE name = '${UNDATED_OVERLAPS.name}'`);
    expect(runUpgrades(w, [UNDATED_OVERLAPS])[0]!.counts).toEqual({ open: 1, undated: 1, rewritten: 0 });
  });
});
