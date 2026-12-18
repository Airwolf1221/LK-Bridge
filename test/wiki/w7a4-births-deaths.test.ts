/**
 * W7a.4 (ADR 0145, decision 5, gap 2): a life's births and deaths, which the life-span check takes as its bounds and
 * so never judged, compared with each other and with the events of them (kind `lifespan`, on the fact).
 */
import { describe, expect, it } from 'vitest';
import { cleanTextDate } from '../../src/wiki/written-dates.js';
import { importTypedWiki, WIKI } from './helpers.js';
import { AGENT, IMPORT } from './w5a-tools.js';

function world() {
  const w = importTypedWiki();
  const d = (text: string) => cleanTextDate(w.calendar(WIKI), text)!;
  const r = w.edit(WIKI, IMPORT, [
    { op: 'create_entity', ref: '$a', type: 'character', name: 'Alvina', firstLife: '$a1' },
    { op: 'create_entity', ref: '$e', type: 'event', name: 'Birth of Alvina' },
    { op: 'set_fact', subject: '$e', property: 'date', value: { date: d('4A 100') } },
  ]).refs as Record<string, string>;
  const open = () =>
    w.db
      .prepare<[], { key: string; text: string }>(
        "SELECT key, text FROM findings WHERE state = 'open' AND kind = 'lifespan' ORDER BY id",
      )
      .all();
  const set = (property: string, date: string, extra: Record<string, unknown> = {}) =>
    w.edit(WIKI, AGENT, [
      { op: 'set_fact', ref: '$f', subject: r.$a1!, property, value: { date: d(date) }, ...extra },
    ]).refs.$f!;
  return { w, r, d, open, set };
}

describe('W7a.4 gap 2: births and deaths', () => {
  it('raises a birth certainly after the death, and resolves it when the birth is corrected', () => {
    const { w, open, set, d } = world();
    set('died', '4A 90');
    const born = set('born', '4A 100');
    expect(open().map((f) => f.key)).toEqual([`lifespan:${born}:after-death`]);
    expect(open()[0]!.text).toMatch(
      /^Alvina is born 4A 100 \(f_\w+\), certainly after Alvina’s death 4A 90/u,
    );
    w.edit(WIKI, AGENT, [{ op: 'set_fact', fact: born, value: { date: d('4A 20') } }]);
    expect(open()).toEqual([]);
  });

  it('raises a second birth that cannot be the first one’s date, and a second death that ends the life', () => {
    const { open, set } = world();
    set('born', '4A 10');
    const later = set('born', '4A 12');
    expect(open().map((f) => f.key)).toEqual([`lifespan:${later}:second-birth`]);
    set('died', '4A 80');
    const death = set('died', '4A 85');
    expect(open().map((f) => f.key)).toContain(`lifespan:${death}:second-death`);
  });

  it('never for one date written twice, a death with a resuscitation, or a birth that may be the same', () => {
    const { open, set, d } = world();
    set('born', '4A 10');
    set('born', '4A 10');
    set('died', '4A 40', { end: d('4A 41') });
    set('died', '4A 60');
    expect(open()).toEqual([]);
  });

  it('raises an event of the birth dated where the birth cannot be', () => {
    const { w, r, open, set } = world();
    set('born', '4A 20');
    const p = w.edit(WIKI, AGENT, [
      {
        op: 'set_fact',
        ref: '$p',
        subject: r.$e!,
        property: 'participant',
        role: 'born',
        value: { entity: r.$a1! },
      },
    ]).refs.$p!;
    expect(open().map((f) => f.key)).toEqual([`lifespan:${p}:birth-event`]);
    expect(open()[0]!.text).toContain(
      'Birth of Alvina is Alvina’s birth (4A 100), but Alvina’s birth is 4A 20',
    );
  });
});
