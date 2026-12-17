/* eslint-disable @typescript-eslint/no-unsafe-member-access -- tool JSON */
/**
 * W4i (ADR 0150, the owner's decision of 17 December 2026): a name, a given name and a surname are each one at a time.
 *
 * - The overlap check covers them: the preview and apply warnings and the `overlap` finding, never a refusal. Aliases,
 *   retrospective names and values in one order are exempt; the same value twice is a duplicate, as W4g made it.
 * - The once-only clean-up (`w4i-names-one-at-a-time`): an earlier value with no end is ended where the next value's
 *   known start allows (the day before an exact start, "before" any other), one revision by the bridge with a note on
 *   each; what it cannot end from a start is raised as an overlap finding for the sweeps.
 * - The filed case: Zhuang Fangyi held every one of her names at once from 2A 68190 on.
 */
import { describe, expect, it } from 'vitest';
import { dateOf } from '../../src/mcp/tools/wiki.js';
import type { DateSpec } from '../../src/wiki/dates.js';
import {
  endedBeforeNote,
  endedDayBeforeNote,
  NAMES_PASS_AUTHOR,
} from '../../src/wiki/names-one-at-a-time.js';
import type { WikiService } from '../../src/wiki/service.js';
import { NAMES_ONE_AT_A_TIME, runUpgrades, UPGRADES } from '../../src/wiki/upgrades.js';
import { checkedWiki, freshWiki, WIKI } from './helpers.js';
import { AGENT, call, IMPORT, OWNER, toolsOf } from './w5a-tools.js';

/** A wiki holding names as the agents left them (written unchecked, as stored data is), and a date reader. */
function world(checked = true) {
  const w = checked ? checkedWiki() : freshWiki();
  w.defineType(
    WIKI,
    'persona',
    {
      label: 'Persona',
      fields: [
        { key: 'given_name', label: 'Given name', value: 'text' },
        { key: 'surname', label: 'Surname', value: 'text' },
      ],
    },
    { approved: true },
  );
  const d = (text: string): DateSpec => dateOf(w, WIKI, text);
  return { w, d };
}

const run = (w: WikiService) => {
  w.db.prepare('DELETE FROM wiki_upgrades WHERE name = ?').run(NAMES_ONE_AT_A_TIME.name);
  return runUpgrades(w, [NAMES_ONE_AT_A_TIME])[0]?.counts as Record<string, number | string[]> | undefined;
};
const fact = (w: WikiService, uid: string) => w.store.fact(uid);
const endOf = (w: WikiService, uid: string) => {
  const f = fact(w, uid);
  return f.end_date ? (JSON.parse(f.end_date) as DateSpec) : null;
};
const openOverlaps = (w: WikiService) =>
  w.findings(WIKI, { kind: 'overlap' as never }).findings.filter((f) => f.state === 'open');
const describe_ = (w: WikiService, uid: string) => w.factView(fact(w, uid)).end;

describe('the filed case: Zhuang Fangyi’s names', () => {
  function fangyi() {
    const { w, d } = world();
    const r = w.edit(WIKI, IMPORT, [
      {
        op: 'create_entity',
        ref: '$z',
        type: 'character',
        name: 'Zhuang Fangyi',
        nameStart: d('Surion 15th, 4A 141'),
      },
    ]).refs as Record<string, string>;
    const born = d('Kumikas 9th, 2A 68172');
    const s = w.edit(WIKI, IMPORT, [
      {
        op: 'set_fact',
        ref: '$t',
        subject: r.$z,
        property: 'name',
        value: { text: 'Tiscynyth' },
        start: born,
      },
      {
        op: 'set_fact',
        ref: '$s',
        subject: r.$z,
        property: 'name',
        value: { text: 'Shahrazad al-Misir' },
        start: d('Selyros 27th, 2A 68190'),
      },
    ]).refs as Record<string, string>;
    const f = w.db
      .prepare<[number], { uid: string }>(
        "SELECT uid FROM facts WHERE subject_id = ? AND property = 'name' AND value_text = 'Zhuang Fangyi'",
      )
      .get(w.store.entity(r.$z!).id)!.uid;
    return { w, d, z: r.$z!, t: s.$t!, s: s.$s!, f };
  }

  it('before the pass she holds every name at once from 2A 68190 on', () => {
    const { w, d, z } = fangyi();
    expect(
      w
        .asOf(WIKI, z, d('Kumikas 1st, 4A 200'))
        .names.map((n) => n.name)
        .sort(),
    ).toEqual(['Shahrazad al-Misir', 'Tiscynyth', 'Zhuang Fangyi']);
  });

  it('the pass ends each earlier name the day before the next, with a note citing the rule', () => {
    const { w, d, t, s, f } = fangyi();
    const c = run(w)!;
    expect(c).toMatchObject({ 'name.endedDayBefore': 2, 'name.endedBefore': 0 });
    expect(endOf(w, t)).toEqual(d('Selyros 26th, 2A 68190'));
    expect(endOf(w, s)).toEqual(d('Surion 14th, 4A 141'));
    expect(endOf(w, f)).toBeNull();
    expect(fact(w, t).note).toBe(endedDayBeforeNote('Shahrazad al-Misir'));
    expect(fact(w, s).note).toBe(endedDayBeforeNote('Zhuang Fangyi'));
    expect(fact(w, t).note).toBe(
      'Ended the day before Shahrazad al-Misir began: names are one at a time (the owner’s decision, 17 December 2026).',
    );
  });

  it('as of a date in each period the as-of view gives exactly one name, and namesAsOf lists no other', async () => {
    const { w, z } = fangyi();
    run(w);
    const tools = toolsOf(w);
    for (const [date, name] of [
      ['Kumikas 9th, 2A 68172', 'Tiscynyth'],
      ['2A 68180', 'Tiscynyth'],
      ['Selyros 26th, 2A 68190', 'Tiscynyth'],
      ['Selyros 27th, 2A 68190', 'Shahrazad al-Misir'],
      ['4A 100', 'Shahrazad al-Misir'],
      ['Surion 14th, 4A 141', 'Shahrazad al-Misir'],
      ['Surion 15th, 4A 141', 'Zhuang Fangyi'],
      ['4A 300', 'Zhuang Fangyi'],
    ] as const) {
      const at = w.asOf(WIKI, z, dateOf(w, WIKI, date));
      expect(
        at.names.map((n) => n.name),
        date,
      ).toEqual([name]);
      const r = await call(tools, 'wiki_entity', { entity: z, asOf: date });
      expect(r.isError, r.text).toBe(false);
      expect(r.body.nameAsOf, date).toBe(name);
      expect(r.body.namesAsOf, date).toBeUndefined();
    }
  });

  it('is one revision by the bridge, on Review with each fact, and its revert restores every end', () => {
    const { w, t, s } = fangyi();
    const c = run(w)!;
    const [uid] = c.revisions as string[];
    expect(c.revisions).toHaveLength(1);
    const rev = w.revisionOf(WIKI, uid!);
    expect(rev.author).toBe(NAMES_PASS_AUTHOR);
    expect(rev.housekeeping).toBe(0);
    expect(rev.summary).toMatch(/^Names one at a time \(W4i, ADR 0150/);
    const changed = w.db
      .prepare<[number], { uid: string }>(
        "SELECT f.uid FROM changes c JOIN facts f ON f.id = c.item_id WHERE c.revision_id = ? AND c.item_kind = 'fact'",
      )
      .all(rev.id)
      .map((x) => x.uid)
      .sort();
    expect(changed).toEqual([t, s].sort());
    w.revert(WIKI, uid!, OWNER);
    expect(endOf(w, t)).toBeNull();
    expect(endOf(w, s)).toBeNull();
    expect(fact(w, t).note).toBeNull();
  });

  it('runs once, and finds nothing more to do run again', () => {
    const { w } = fangyi();
    expect(runUpgrades(w, [NAMES_ONE_AT_A_TIME])).toHaveLength(1);
    expect(runUpgrades(w, [NAMES_ONE_AT_A_TIME])).toEqual([]);
    const again = run(w)!;
    expect(again.revisions).toEqual([]);
    expect(again['name.endedDayBefore']).toBe(0);
    expect(UPGRADES.at(-1)).toBe(NAMES_ONE_AT_A_TIME);
  });
});

describe('each start precision', () => {
  /** A persona whose names (or given names, or surnames) are `values`, each [words, start, end?]. */
  function named(values: readonly (readonly [string, string, string?])[], property = 'name') {
    const { w, d } = world();
    const [first, ...rest] = values;
    const own = property === 'name';
    const p = w.edit(WIKI, IMPORT, [
      {
        op: 'create_entity',
        ref: '$p',
        type: 'persona',
        name: own ? first![0] : 'Anonyma',
        ...(own ? { nameStart: d(first![1]) } : {}),
      },
    ]).refs.$p!;
    const given = own ? rest : values;
    const refs = w.edit(
      WIKI,
      IMPORT,
      given.map(([text, start, end], i) => ({
        op: 'set_fact',
        ref: `$v${i}`,
        subject: p,
        property,
        value: { text },
        start: d(start),
        ...(end ? { end: d(end) } : {}),
      })),
    ).refs as Record<string, string>;
    const v = given.map((_, i) => refs[`$v${i}`]!);
    if (own) {
      const uid = w.db
        .prepare<[number], { uid: string }>(
          "SELECT uid FROM facts WHERE subject_id = ? AND property = 'name' ORDER BY id",
        )
        .get(w.store.entity(p).id)!.uid;
      if (first![2]) w.edit(WIKI, IMPORT, [{ op: 'set_fact', fact: uid, end: d(first![2]) }]);
      v.unshift(uid);
    }
    return { w, d, p, v };
  }

  it('an exact start ends the earlier the day before, across a month’s end, and for a start with a time', () => {
    const { w, d, v } = named([
      ['Ana', 'Surion 3rd, 4A 10'],
      ['Bel', 'Isar 1st, 4A 12'],
      ['Cass', 'Isar 5th, 4A 14, 14:30'],
    ]);
    run(w);
    const cal = w.calendar(WIKI);
    const end = endOf(w, v[0]!) as Extract<DateSpec, { kind: 'exact' }>;
    const next = d('Isar 1st, 4A 12') as Extract<DateSpec, { kind: 'exact' }>;
    expect(end.kind).toBe('exact');
    expect(end.month).not.toBe(next.month);
    expect(cal.dayRange(end.year, end.month, end.day).hi).toBe(
      cal.dayRange(next.year, next.month, next.day).lo,
    );
    expect(endOf(w, v[1]!)).toEqual(d('Isar 4th, 4A 14'));
    expect(endOf(w, v[2]!)).toBeNull();
  });

  it('a year, bounded or approximate start ends the earlier “before” it, between its own start and that date', () => {
    const { w, d, v } = named([
      ['Ana', 'Surion 3rd, 4A 10'],
      ['Bel', '4A 20'],
      ['Cass', 'between 4A 30 and 4A 32'],
      ['Dara', 'c. 4A 40 (± 2 years)'],
    ]);
    const c = run(w)!;
    expect(c).toMatchObject({ 'name.endedBefore': 3, 'name.endedDayBefore': 0 });
    expect(endOf(w, v[0]!)).toEqual({ kind: 'bounded', from: d('Surion 3rd, 4A 10'), to: d('4A 20') });
    expect(describe_(w, v[0]!)).toBe('between Surion 3rd, 4A 10 and 4A 20');
    expect(endOf(w, v[1]!)).toEqual({ kind: 'bounded', from: d('4A 20'), to: d('4A 32') });
    expect(endOf(w, v[2]!)).toEqual({ kind: 'bounded', from: d('4A 30'), to: d('4A 42') });
    expect(endOf(w, v[3]!)).toBeNull();
    expect(fact(w, v[0]!).note).toBe(endedBeforeNote('Bel'));
    // None of them overlaps the next any more.
    expect(openOverlaps(w)).toEqual([]);
  });

  it('a note already there is kept, the new one added after it', () => {
    const { w, v } = named([
      ['Ana', 'Surion 3rd, 4A 10'],
      ['Bel', 'Surion 3rd, 4A 12'],
    ]);
    w.edit(WIKI, IMPORT, [{ op: 'set_fact', fact: v[0]!, note: 'From the family register' }]);
    run(w);
    expect(fact(w, v[0]!).note).toBe(`From the family register. ${endedDayBeforeNote('Bel')}`);
  });

  it('an unknown or “by” start is untouched and raised', () => {
    const { w, v } = named([
      ['Ana', 'Surion 3rd, 4A 10'],
      ['Bel', 'by 4A 20'],
    ]);
    const c = run(w)!;
    expect(endOf(w, v[0]!)).toBeNull();
    expect(endOf(w, v[1]!)).toBeNull();
    expect(c).toMatchObject({
      'name.endedDayBefore': 0,
      'name.endedBefore': 0,
      'name.findings.unknownStart': 1,
    });
    const [o] = openOverlaps(w);
    expect(o!.text).toMatch(/name is one at a time, but fact f_\S+ \(Ana\) and fact f_\S+ \(Bel\) both hold/);
  });

  it('an undated name beside dated ones: the dated are ended, and each overlap with the undated is raised and counted', () => {
    const { w, d } = world();
    const p = w.edit(WIKI, IMPORT, [{ op: 'create_entity', ref: '$p', type: 'persona', name: 'Ordo' }]).refs
      .$p!;
    const r = w.edit(WIKI, IMPORT, [
      {
        op: 'set_fact',
        ref: '$a',
        subject: p,
        property: 'name',
        value: { text: 'Ana' },
        start: d('Surion 3rd, 4A 10'),
      },
      {
        op: 'set_fact',
        ref: '$b',
        subject: p,
        property: 'name',
        value: { text: 'Bel' },
        start: d('Isar 5th, 4A 12'),
      },
    ]).refs as Record<string, string>;
    const c = run(w)!;
    // Ana's overlap with the undated name is raised by the revision's own checks as it ends her; Bel's after it.
    expect(c).toMatchObject({
      'name.endedDayBefore': 1,
      'name.findingsRaised': 2,
      'name.findings.unknownStart': 2,
    });
    expect(endOf(w, r.$a!)).toEqual(d('Isar 4th, 4A 12'));
    expect(openOverlaps(w)).toHaveLength(2);
  });

  it('two starts on the same day, and dates set deliberately, are raised, not changed', () => {
    const same = named([
      ['Ana', 'Surion 3rd, 4A 10'],
      ['Bel', 'Surion 3rd, 4A 10'],
    ]);
    expect(run(same.w)).toMatchObject({ 'name.endedDayBefore': 0, 'name.findings.sameDay': 1 });
    expect(endOf(same.w, same.v[0]!)).toBeNull();
    expect(endOf(same.w, same.v[1]!)).toBeNull();
    // Two times of one day: the day before would come before the first began.
    const times = named([
      ['Ana', 'Surion 3rd, 4A 10, 10:00'],
      ['Bel', 'Surion 3rd, 4A 10, 14:30'],
    ]);
    expect(run(times.w)).toMatchObject({ 'name.endedDayBefore': 0, 'name.findings.sameDay': 1 });
    expect(endOf(times.w, times.v[0]!)).toBeNull();
    const set = named([
      ['Ana', 'Surion 3rd, 4A 10', '4A 30'],
      ['Bel', 'Surion 3rd, 4A 20'],
    ]);
    expect(run(set.w)).toMatchObject({ 'name.endedDayBefore': 0, 'name.findings.setDates': 1 });
    expect(endOf(set.w, set.v[0]!)).toEqual(set.d('4A 30'));
    expect(openOverlaps(set.w)).toHaveLength(1);
  });

  it('the same value twice is left a duplicate, for the sweeps to retract', () => {
    const { w, v } = named([
      ['Ana', 'Surion 3rd, 4A 10'],
      ['Ana', 'Surion 3rd, 4A 20'],
    ]);
    expect(run(w)).toMatchObject({ 'name.endedDayBefore': 0, 'name.findings.duplicate': 1 });
    expect(endOf(w, v[0]!)).toBeNull();
    expect(openOverlaps(w)[0]!.text).toMatch(/are duplicates/);
  });

  it('given names and surnames are covered as names are', () => {
    for (const property of ['given_name', 'surname']) {
      const { w, d, v } = named(
        [
          ['Ana', 'Surion 3rd, 4A 10'],
          ['Bel', 'Isar 5th, 4A 12'],
          ['Cass', '4A 20'],
          ['Dara', 'by 4A 30'],
        ],
        property,
      );
      const c = run(w)!;
      expect(c, property).toMatchObject({
        [`${property}.endedDayBefore`]: 1,
        [`${property}.endedBefore`]: 1,
        [`${property}.findings.unknownStart`]: 1,
      });
      expect(endOf(w, v[0]!)).toEqual(d('Isar 4th, 4A 12'));
      expect(endOf(w, v[1]!)).toEqual({ kind: 'bounded', from: d('Isar 5th, 4A 12'), to: d('4A 20') });
      expect(endOf(w, v[2]!)).toBeNull();
    }
  });
});

describe('exemptions: aliases, retrospective names and values in an order', () => {
  it('raise nothing and are untouched', () => {
    const { w, d } = world();
    const r = w.edit(WIKI, IMPORT, [
      { op: 'create_entity', ref: '$m', type: 'persona', name: 'Mehrana al-Khalid', nameStart: d('4A 200') },
      { op: 'create_entity', ref: '$o', type: 'persona', name: 'Ordo' },
    ]).refs as Record<string, string>;
    const s = w.edit(WIKI, IMPORT, [
      // Two aliases at once, and a retrospective name over the lived one.
      {
        op: 'set_fact',
        ref: '$a1',
        subject: r.$m,
        property: 'name',
        role: 'alias',
        value: { text: 'Mehra' },
      },
      {
        op: 'set_fact',
        ref: '$a2',
        subject: r.$m,
        property: 'name',
        role: 'alias',
        value: { text: 'The Lioness' },
      },
      {
        op: 'set_fact',
        ref: '$r',
        subject: r.$m,
        property: 'name',
        role: 'retrospective',
        value: { text: 'Mehrana I al-Khalid' },
        start: d('4A 250'),
      },
      // Two undated names, then put in order.
      { op: 'set_fact', ref: '$u', subject: r.$o, property: 'name', value: { text: 'Ordo the Younger' } },
    ]).refs as Record<string, string>;
    w.edit(WIKI, IMPORT, [{ op: 'order_names', entity: r.$o, names: ['Ordo', 'Ordo the Younger'] }]);
    const before = w.db.prepare('SELECT uid, end_date, note FROM facts ORDER BY id').all();
    const c = run(w)!;
    expect(c.revisions).toEqual([]);
    expect(w.db.prepare('SELECT uid, end_date, note FROM facts ORDER BY id').all()).toEqual(before);
    expect(openOverlaps(w)).toEqual([]);
    expect(Object.entries(c).filter(([k, n]) => k.includes('.findings') && n !== 0)).toEqual([]);
    // And the check raises nothing when an alias or a retrospective name is written alongside a name.
    const live = w.edit(WIKI, AGENT, [
      {
        op: 'set_fact',
        subject: r.$m,
        property: 'name',
        role: 'alias',
        value: { text: 'Rana' },
        start: d('4A 300'),
      },
    ]);
    expect(live.overlaps ?? []).toEqual([]);
    expect(s.$r).toBeDefined();
  });
});

describe('the check: a dated name added while another is current', () => {
  it('warns in the preview and the apply result, naming both and the days they share, and still applies', async () => {
    const { w, d } = world(true);
    const tools = toolsOf(w);
    const p = w.edit(WIKI, OWNER, [{ op: 'create_entity', ref: '$p', type: 'persona', name: 'Ashar' }]).refs
      .$p!;
    const current = w.db
      .prepare<[number], { uid: string }>("SELECT uid FROM facts WHERE subject_id = ? AND property = 'name'")
      .get(w.store.entity(p).id)!.uid;
    const rev = (await call(tools, 'wiki_revision', { action: 'open' })).body.revision as string;
    await call(tools, 'wiki_revision', {
      action: 'add',
      revision: rev,
      operations: [
        {
          op: 'set_fact',
          subject: p,
          property: 'name',
          value: { text: 'Great Ashar' },
          start: d('Isar 5th, 4A 100'),
        },
      ],
    });
    const pv = await call(tools, 'wiki_revision', { action: 'preview', revision: rev });
    expect(pv.isError, pv.text).toBe(false);
    expect(pv.body.overlapWarnings).toHaveLength(1);
    expect(pv.body.overlapWarnings[0].facts).toContain(current);
    expect(pv.body.overlapWarnings[0].days).toBe('from Isar 5th, 4A 100');
    expect(pv.body.overlapWarnings[0].text).toMatch(
      /^Great Ashar’s name is one at a time, but fact f_\S+ \(Great Ashar\) and fact f_\S+ \(Ashar\) both hold from Isar 5th, 4A 100/,
    );
    const ap = await call(tools, 'wiki_revision', { action: 'apply', revision: rev });
    expect(ap.isError, ap.text).toBe(false);
    expect(ap.body.overlapWarnings).toHaveLength(1);
    expect(openOverlaps(w)).toHaveLength(1);
  });

  it('a given name and a surname warn the same way', () => {
    const { w, d } = world(true);
    const p = w.edit(WIKI, OWNER, [{ op: 'create_entity', ref: '$p', type: 'persona', name: 'Ashar' }]).refs
      .$p!;
    for (const property of ['given_name', 'surname']) {
      const r = w.edit(WIKI, AGENT, [
        { op: 'set_fact', subject: p, property, value: { text: 'Ana' }, start: d('4A 10') },
        { op: 'set_fact', subject: p, property, value: { text: 'Bel' }, start: d('Isar 5th, 4A 20') },
      ]);
      expect(
        r.overlaps?.map((o) => o.property),
        property,
      ).toEqual([property]);
    }
  });

  it('a rename from an exact day ends the old name the day before: nothing to warn of', () => {
    const { w, d } = world(true);
    const p = w.edit(WIKI, OWNER, [{ op: 'create_entity', ref: '$p', type: 'persona', name: 'Ashar' }]).refs
      .$p!;
    const old = w.db
      .prepare<[number], { uid: string }>("SELECT uid FROM facts WHERE subject_id = ? AND property = 'name'")
      .get(w.store.entity(p).id)!.uid;
    const r = w.edit(WIKI, OWNER, [
      { op: 'rename_entity', entity: p, name: 'Great Ashar', start: d('Isar 5th, 4A 100') },
    ]);
    expect(r.overlaps ?? []).toEqual([]);
    expect(endOf(w, old)).toEqual(d('Isar 4th, 4A 100'));
    expect(w.asOf(WIKI, p, d('Isar 4th, 4A 100')).names.map((n) => n.name)).toEqual(['Ashar']);
    expect(w.asOf(WIKI, p, d('Isar 5th, 4A 100')).names.map((n) => n.name)).toEqual(['Great Ashar']);
  });
});
