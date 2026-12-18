/**
 * W4g.2 part 2d (ADR 0138; the owner's decision 5 of 16 December 2026, FB-017): a side on an entity-valued fact. A
 * battle's participants each fought on a side (words or an entity) in a role (attacker, defender, mediator); the event's
 * page groups them by side, `wiki_entity` returns the side, a merge carries it, and a revert restores it exactly.
 */
import { describe, expect, it } from 'vitest';
import type { DatePoint } from '../../src/wiki/dates.js';
import { cleanTextDate } from '../../src/wiki/written-dates.js';
import { entityPage, readDate } from '../../src/wiki/reader.js';
import { freshWiki, WIKI } from './helpers.js';
import { AGENT, OWNER } from './w5a-tools.js';

function world() {
  const w = freshWiki();
  const d = (t: string) => cleanTextDate(w.calendar(WIKI), t)!;
  w.setPresent(WIKI, d('5A 931') as DatePoint);
  const r = w.edit(WIKI, OWNER, [
    { op: 'create_entity', ref: '$b', type: 'event', name: 'Battle of the Reed Ford' },
    { op: 'set_fact', subject: '$b', property: 'date', value: { date: d('Azah 16th, 4A 640') } },
    { op: 'create_entity', ref: '$dev', type: 'polity', name: 'Devlet' },
    { op: 'create_entity', ref: '$dev2', type: 'polity', name: 'Devlet-i Aliyye' },
    { op: 'create_entity', ref: '$m', type: 'character', name: 'Mehrana', firstLife: '$ml' },
    { op: 'create_entity', ref: '$t', type: 'character', name: 'Tarek' },
    { op: 'create_entity', ref: '$k', type: 'character', name: 'Kulu' },
  ]).refs as Record<string, string>;
  return { w, r };
}

describe('2d: sides on event participants', () => {
  it('groups the event’s participants by side, with roles; wiki_entity returns the side; reverts exactly', () => {
    const { w, r } = world();
    const made = w.edit(WIKI, AGENT, [
      {
        op: 'set_fact',
        ref: '$p1',
        subject: r.$b!,
        property: 'participant',
        value: { entity: r.$m! },
        role: 'attacker',
        side: { entity: r.$dev! },
      },
      {
        op: 'set_fact',
        ref: '$p2',
        subject: r.$b!,
        property: 'participant',
        value: { entity: r.$t! },
        role: 'defender',
        side: { text: 'the river clans' },
      },
      {
        op: 'set_fact',
        ref: '$p3',
        subject: r.$b!,
        property: 'participant',
        value: { entity: r.$k! },
        role: 'mediator',
      },
    ]);
    const refs = made.refs as Record<string, string>;
    const page = entityPage(w, WIKI, r.$b!, readDate(w, WIKI, '4A 640'));
    expect(
      page.sidebar.participants.map((g) => [
        g.side?.name ?? null,
        g.participants.map((p) => [p.name, p.role]),
      ]),
    ).toEqual([
      ['Devlet', [['Mehrana', 'attacker']]],
      ['the river clans', [['Tarek', 'defender']]],
      [null, [['Kulu', 'mediator']]],
    ]);
    expect(page.sidebar.participants[0]!.side!.href).toBeTruthy();
    const facts = w.asOf(WIKI, r.$b!, cleanTextDate(w.calendar(WIKI), '4A 640')!).facts;
    expect(facts.find((f) => f.fact === refs.$p1)!.side).toEqual({ entity: r.$dev, name: 'Devlet' });
    expect(facts.find((f) => f.fact === refs.$p2)!.side).toEqual({ text: 'the river clans' });
    expect(facts.find((f) => f.fact === refs.$p3)!.side).toBeUndefined();
    // Mehrana's events say her side.
    const ev = w.asOf(WIKI, r.$m!, cleanTextDate(w.calendar(WIKI), '4A 640')!).events;
    expect(ev.map((e) => [e.name, e.role, e.side])).toEqual([
      ['Battle of the Reed Ford', 'attacker', 'Devlet'],
    ]);
    // Changed and taken away, each reverted exactly.
    const moved = w.edit(WIKI, AGENT, [{ op: 'set_fact', fact: refs.$p2!, side: { entity: r.$dev! } }]);
    expect(w.store.factState(w.store.fact(refs.$p2!)).side).toEqual({ entity: r.$dev });
    const cleared = w.edit(WIKI, AGENT, [{ op: 'set_fact', fact: refs.$p1!, side: null }]);
    expect(w.store.factState(w.store.fact(refs.$p1!)).side).toBeUndefined();
    w.revert(WIKI, cleared.revision, OWNER);
    w.revert(WIKI, moved.revision, OWNER);
    expect(w.store.factState(w.store.fact(refs.$p1!)).side).toEqual({ entity: r.$dev });
    expect(w.store.factState(w.store.fact(refs.$p2!)).side).toEqual({ text: 'the river clans' });
    w.revert(WIKI, made.revision, OWNER);
    expect(entityPage(w, WIKI, r.$b!, readDate(w, WIKI, '4A 640')).sidebar.participants).toEqual([]);
  });

  it('a side qualifies only an entity-valued fact; a merge of the side’s entity carries it', () => {
    const { w, r } = world();
    expect(() =>
      w.edit(WIKI, AGENT, [
        {
          op: 'set_fact',
          subject: r.$ml!,
          property: 'culture',
          value: { text: 'Khalidi' },
          side: { text: 'x' },
        },
      ]),
    ).toThrow(/only on a fact whose value is an entity/);
    const p = (
      w.edit(WIKI, AGENT, [
        {
          op: 'set_fact',
          ref: '$p',
          subject: r.$b!,
          property: 'participant',
          value: { entity: r.$m! },
          side: { entity: r.$dev2! },
        },
      ]).refs as Record<string, string>
    ).$p!;
    const merged = w.edit(WIKI, OWNER, [{ op: 'merge_entities', from: r.$dev2!, into: r.$dev! }]);
    expect(w.store.factState(w.store.fact(p)).side).toEqual({ entity: r.$dev });
    w.revert(WIKI, merged.revision, OWNER);
    expect(w.store.factState(w.store.fact(p)).side).toEqual({ entity: r.$dev2 });
  });
});
