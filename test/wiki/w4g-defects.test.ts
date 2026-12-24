/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- tool JSON */
/**
 * W4g.1 part 1 (ADR 0136): the defects the second enrichment found, and the three retests after the deploy of
 * 16 December 2026.
 *
 * - FB-044: a fact named in wiki_set_facts or a raw set_fact or retract_fact belongs to the entity named (or its person,
 *   or one of its lives), or the change is refused saying whose it is.
 * - FB-047: a mention inside a mention's words, or two that overlap, is refused saying where, never escaped; the preview
 *   shows each block as stored; a block holding escaped mention syntax is a finding (live, and a once-only pass).
 * - FB-048: overlaps in a one-at-a-time field are a live finding raised at apply; duplicates are named; a once-only pass
 *   raises those already stored.
 * - FB-045: every unresolved point in wiki_entity says its state, open ones too.
 * - FB-027: a death undone holds from the first moment after its end, saying it was undone after the last day dead.
 * - FB-029: words inside any mention are never unlinked text; they are listed apart.
 * - FB-050: every date input reads every form the wiki shows a date in.
 */
import { describe, expect, it } from 'vitest';
import { dateOf } from '../../src/mcp/tools/wiki.js';
import { describer } from '../../src/wiki/asof.js';
import type { DateSpec } from '../../src/wiki/dates.js';
import { entityImpact } from '../../src/wiki/impact.js';
import { cleanTextDate } from '../../src/wiki/written-dates.js';
import { parseInlines } from '../../src/wiki/mdparse.js';
import { ESCAPED_MENTIONS, runUpgrades, STORED_OVERLAPS } from '../../src/wiki/upgrades.js';
import { checkedWiki, freshWiki, importTypedWiki, WIKI } from './helpers.js';
import { AGENT, call as callOn, IMPORT, OWNER, toolsOf } from './w5a-tools.js';

const para = (...content: unknown[]) => ({ type: 'paragraph', content });
const lifeOf = (w: ReturnType<typeof freshWiki>, person: string) =>
  w.db
    .prepare<[number], { uid: string }>('SELECT uid FROM entities WHERE person_id = ? ORDER BY ordinal')
    .get(w.store.entity(person).id)!.uid;
const openOf = (w: ReturnType<typeof freshWiki>, kind: string) =>
  w.findings(WIKI, { kind: kind as never }).findings.filter((f) => f.state === 'open');

describe('FB-044: a fact named must be the entity’s own', () => {
  function world() {
    const w = checkedWiki();
    const tools = toolsOf(w);
    const call = (name: string, args: Record<string, unknown>) => callOn(tools, name, args);
    const r = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$a', type: 'place', name: 'Ashar' },
      { op: 'create_entity', ref: '$b', type: 'place', name: 'Bayt Lahm' },
      { op: 'create_entity', ref: '$q', type: 'place', name: 'Qarn' },
      { op: 'create_entity', ref: '$j', type: 'place', name: 'Jabal' },
      { op: 'set_fact', ref: '$fb', subject: '$b', property: 'contained_in', value: { entity: '$q' } },
      { op: 'set_fact', ref: '$fa', subject: '$a', property: 'contained_in', value: { entity: '$q' } },
      { op: 'create_entity', ref: '$m', type: 'character', name: 'Mehrana al-Khalid' },
    ]).refs;
    return { w, r, call };
  }

  it('wiki_set_facts refuses to change or retract another entity’s fact, saying whose it is', async () => {
    const { w, r, call } = world();
    const changed = await call('wiki_set_facts', {
      entity: 'Ashar',
      facts: [{ fact: r.$fb, value: { entity: 'Jabal' } }],
    });
    expect(changed.isError).toBe(true);
    expect(changed.text).toMatch(/Not changed: fact f_\S+ \(contained_in\) is Bayt Lahm’s .*not Ashar’s/);
    const retracted = await call('wiki_set_facts', {
      entity: 'Ashar',
      facts: [{ fact: r.$fb, retract: true }],
    });
    expect(retracted.isError).toBe(true);
    expect(retracted.text).toMatch(/Not retracted: fact f_\S+ \(contained_in\) is Bayt Lahm’s/);
    expect(w.store.fact(r.$fb!)).toMatchObject({ deleted: 0, value_entity: w.store.entity(r.$q!).id });
    // Its own fact: changed.
    const own = await call('wiki_set_facts', {
      entity: 'Ashar',
      facts: [{ fact: r.$fa, value: { entity: 'Jabal' } }],
    });
    expect(own.isError, own.text).toBe(false);
  });

  it('raw set_fact and retract_fact: refused when the fact is not the subject’s or the named entity’s', () => {
    const { w, r } = world();
    // set_fact with a fact and another subject used to move the fact silently.
    expect(() =>
      w.edit(WIKI, AGENT, [{ op: 'set_fact', fact: r.$fb!, subject: r.$a!, value: { entity: r.$j! } }]),
    ).toThrow(/Not moved: fact f_\S+ \(contained_in\) is Bayt Lahm’s/);
    expect(() => w.edit(WIKI, AGENT, [{ op: 'retract_fact', fact: r.$fb!, of: r.$a! }])).toThrow(
      /Not retracted: .*Bayt Lahm’s/,
    );
    expect(w.store.fact(r.$fb!).subject_id).toBe(w.store.entity(r.$b!).id);
    // A person's fact named by its life, and a life's by its person: allowed (the family is one).
    const life = lifeOf(w, r.$m!);
    const f = w.edit(WIKI, AGENT, [
      { op: 'set_fact', ref: '$f', subject: life, property: 'culture', value: { text: 'Menkheti' } },
    ]).refs.$f!;
    const ok = w.edit(WIKI, AGENT, [{ op: 'set_fact', fact: f, of: r.$m!, value: { text: 'Jabalian' } }]);
    expect(w.store.fact(f).value_text).toBe('Jabalian');
    // Revert puts it back exactly.
    w.revert(WIKI, ok.revision, OWNER);
    expect(w.store.fact(f).value_text).toBe('Menkheti');
  });
});

describe('FB-047: a mention inside a mention’s words is refused, never escaped', () => {
  it('the parser refuses a mention inside another’s words, and two that overlap, saying where', () => {
    expect(() => parseInlines('The [[Jabalian Ulema|Ulema of [[Ashar]] and more]] met.')).toThrow(
      /a mention inside another mention’s words, or two mentions that overlap, at “The \[\[Jabalian Ulema\|Ulema of \[\[Ashar/,
    );
    expect(() => parseInlines('[[A|one [[B|two]] three]]')).toThrow(/MENTION_NESTED|inside another mention/);
    // An escaped bracket is text, and two mentions side by side are fine.
    expect(parseInlines('[[A|one]] and [[B|two]]').filter((x) => x.type === 'mention')).toHaveLength(2);
    expect(parseInlines('a \\[\\[literal\\]\\] pair')).toEqual([
      { type: 'text', text: 'a [[literal]] pair' },
    ]);
  });

  it('wiki_edit refuses it; the preview shows each block as stored', async () => {
    const w = checkedWiki();
    const tools = toolsOf(w);
    const call = (name: string, args: Record<string, unknown>) => callOn(tools, name, args);
    const r = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$u', type: 'institution', name: 'Jabalian Ulema' },
      { op: 'create_entity', ref: '$a', type: 'place', name: 'Ashar' },
      { op: 'create_document', ref: '$d', entity: '$u', name: 'Institution' },
      { op: 'insert_block', ref: '$b', document: '$d', content: para({ type: 'text', text: 'They met.' }) },
    ]).refs;
    const bad = await call('wiki_edit', {
      document: r.$d,
      block: r.$b,
      markdown: 'The [[Jabalian Ulema|Ulema of [[Ashar]]]] met.',
    });
    expect(bad.isError).toBe(true);
    expect(bad.text).toMatch(/inside another mention’s words/);
    expect(w.store.blockState(w.store.block(r.$b!)).content).toEqual(
      para({ type: 'text', text: 'They met.' }),
    );

    const open = await call('wiki_revision', { action: 'open' });
    const rev = open.body.revision as string;
    // WRITE-1 (ADR 0164): the block as read, with the mark of the read, as an agent sends it.
    const add = await call('wiki_edit', {
      document: r.$d,
      block: `${r.$b}@${w.readMark()}`,
      markdown: 'The [[Jabalian Ulema|Ulema]] of [[Ashar]] met.',
      revision: rev,
    });
    expect(add.isError, add.text).toBe(false);
    const preview = await call('wiki_revision', { action: 'preview', revision: rev });
    expect(preview.isError, preview.text).toBe(false);
    expect(preview.body.asStored).toEqual([
      {
        block: r.$b,
        markdown: expect.stringMatching(/\[\[Jabalian Ulema\|Ulema\]\] of \[\[Ashar\]\] met\./),
      },
    ]);
  });

  it('a block holding mention syntax as text is a finding, resolved when an edit repairs it', () => {
    const w = checkedWiki();
    const r = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$u', type: 'institution', name: 'Jabalian Ulema' },
      { op: 'create_document', ref: '$d', entity: '$u', name: 'Institution' },
    ]).refs;
    const put = w.edit(WIKI, OWNER, [
      {
        op: 'insert_block',
        ref: '$b',
        document: r.$d!,
        content: para({ type: 'text', text: 'The [[Jabalian Ulema|Ulema]] met.' }),
      },
    ]);
    const [f] = openOf(w, 'mention');
    expect(f).toMatchObject({ kind: 'mention' });
    expect(f!.text).toMatch(/holds mention syntax as plain text .*Repair it/);
    w.edit(WIKI, AGENT, [
      {
        op: 'edit_block',
        block: put.refs.$b!,
        content: para(
          { type: 'mention', entity: r.$u!, words: 'The Ulema' },
          { type: 'text', text: ' met.' },
        ),
      },
    ]);
    expect(openOf(w, 'mention')).toEqual([]);
  });

  it('the once-only pass raises a finding on each stored block, once (a second run changes nothing)', () => {
    const w = importTypedWiki();
    const r = w.edit(WIKI, IMPORT, [
      { op: 'create_entity', ref: '$u', type: 'institution', name: 'Jabalian Ulema' },
      { op: 'create_document', ref: '$d', entity: '$u', name: 'Institution' },
      {
        op: 'insert_block',
        ref: '$b',
        document: '$d',
        content: para({ type: 'text', text: 'The [[Jabalian Ulema|Ulema]] met.' }),
      },
      { op: 'insert_block', ref: '$c', document: '$d', content: para({ type: 'text', text: 'Plain.' }) },
    ]).refs;
    expect(openOf(w, 'mention')).toEqual([]);
    w.db.exec(`DELETE FROM wiki_upgrades WHERE name = '${ESCAPED_MENTIONS.name}'`);
    expect(runUpgrades(w, [ESCAPED_MENTIONS])[0]!.counts).toEqual({ blocks: 1, raised: 1 });
    expect(openOf(w, 'mention').map((f) => f.item?.uid)).toEqual([r.$b]);
    w.db.exec(`DELETE FROM wiki_upgrades WHERE name = '${ESCAPED_MENTIONS.name}'`);
    expect(runUpgrades(w, [ESCAPED_MENTIONS])[0]!.counts).toEqual({ blocks: 1, raised: 0 });
    expect(openOf(w, 'mention')).toHaveLength(1);
  });
});

describe('FB-048: overlaps in a one-at-a-time field are a live finding', () => {
  function world(checked = true) {
    const w = checked ? checkedWiki() : importTypedWiki();
    const d = (text: string) => cleanTextDate(w.calendar(WIKI), text)!;
    const m = w.edit(WIKI, checked ? OWNER : IMPORT, [
      { op: 'create_entity', ref: '$n', type: 'character', name: 'Nahla' },
    ]).refs.$n!;
    return { w, d, life: lifeOf(w, m) };
  }

  it('raises one at apply, names a duplicate as one, and resolves when a fact is ended', () => {
    const { w, d, life } = world();
    const a = w.edit(WIKI, AGENT, [
      {
        op: 'set_fact',
        ref: '$f',
        subject: life,
        property: 'culture',
        value: { text: 'Faerie' },
        start: d('4A 100'),
        end: d('4A 300'),
      },
      {
        op: 'set_fact',
        ref: '$g',
        subject: life,
        property: 'culture',
        value: { text: 'Menkheti' },
        start: d('4A 200'),
      },
    ]);
    const [o] = openOf(w, 'overlap');
    expect(o!.text).toMatch(
      /culture is one at a time, but fact f_\S+ \(Faerie\) and fact f_\S+ \(Menkheti\) both hold from/,
    );
    expect(a.findings?.some((f) => f.kind === 'overlap')).toBe(true);
    // Ending the first the day before the second begins resolves it.
    w.edit(WIKI, AGENT, [{ op: 'set_fact', fact: a.refs.$f!, end: d('4A 199') }]);
    expect(openOf(w, 'overlap')).toEqual([]);
    // The same value twice at once: a duplicate.
    w.edit(WIKI, AGENT, [
      {
        op: 'set_fact',
        ref: '$h',
        subject: life,
        property: 'culture',
        value: { text: 'Menkheti' },
        start: d('4A 250'),
      },
    ]);
    const [dup] = openOf(w, 'overlap');
    expect(dup!.text).toMatch(/are duplicates: both say Menkheti .*Retract one/);
    expect(
      JSON.parse(
        w.db
          .prepare<[string], { details: string }>('SELECT details FROM findings WHERE uid = ?')
          .get(dup!.finding)!.details,
      ),
    ).toMatchObject({ duplicate: true });
    // Retracting the duplicate (the partner of the finding's fact) resolves it.
    const h = w.db
      .prepare<[], { uid: string }>(
        "SELECT uid FROM facts WHERE property = 'culture' AND deleted = 0 ORDER BY id DESC LIMIT 1",
      )
      .get()!.uid;
    w.edit(WIKI, AGENT, [{ op: 'retract_fact', fact: h }]);
    expect(openOf(w, 'overlap')).toEqual([]);
  });

  it('the once-only pass raises those already stored, once', () => {
    const { w, d, life } = world(false);
    w.edit(WIKI, IMPORT, [
      { op: 'set_fact', subject: life, property: 'culture', value: { text: 'Faerie' }, start: d('4A 100') },
      { op: 'set_fact', subject: life, property: 'culture', value: { text: 'Menkheti' }, start: d('4A 200') },
      { op: 'set_fact', subject: life, property: 'species', value: { text: 'Faerie' } },
      { op: 'set_fact', subject: life, property: 'species', value: { text: 'Faerie' } },
    ]);
    expect(openOf(w, 'overlap')).toEqual([]);
    w.db.exec(`DELETE FROM wiki_upgrades WHERE name = '${STORED_OVERLAPS.name}'`);
    expect(runUpgrades(w, [STORED_OVERLAPS])[0]!.counts).toMatchObject({
      overlaps: 2,
      duplicates: 1,
      raised: 2,
    });
    w.db.exec(`DELETE FROM wiki_upgrades WHERE name = '${STORED_OVERLAPS.name}'`);
    expect(runUpgrades(w, [STORED_OVERLAPS])[0]!.counts).toMatchObject({ overlaps: 2, raised: 0 });
    expect(openOf(w, 'overlap')).toHaveLength(2);
  });
});

describe('FB-027: a death undone, from the first moment after its end (the retest’s exact case)', () => {
  it('Mehrana’s second life as of Camue 1st, 5A 1: the death holds, undone after Zahras 36th, 4A 950', () => {
    const w = freshWiki();
    const d = (text: string) => cleanTextDate(w.calendar(WIKI), text)!;
    const m = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$m', type: 'character', name: 'Mehrana al-Khalid' },
    ]).refs.$m!;
    const life = lifeOf(w, m);
    const died = { ...d('Zahras 36th, 4A 950'), hour: 15 } as DateSpec;
    w.edit(WIKI, OWNER, [
      {
        op: 'set_fact',
        subject: life,
        property: 'died',
        value: { date: died },
        start: died,
        end: d('Zahras 36th, 4A 950'),
      },
    ]);
    const at = (text: string) =>
      w.asOf(WIKI, m, d(text)).incarnations[0]!.facts.find((f) => f.property === 'died');
    expect(at('Camue 1st, 5A 1')).toMatchObject({ truth: 'true' });
    expect(at('Camue 1st, 5A 1')!.reason).toMatch(
      /^It happened, and was undone after Zahras 36th, 4A 950 \(the last day dead\): resuscitated\./,
    );
    // On the last day dead it is not yet undone.
    expect(at('Zahras 36th, 4A 950')?.reason ?? '').not.toMatch(/undone/);
  });
});

describe('FB-045 and FB-029', () => {
  it('an open point says state: open', async () => {
    const w = checkedWiki();
    const tools = toolsOf(w);
    const r = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$a', type: 'place', name: 'Ashar' },
      { op: 'record_point', ref: '$p', entity: '$a', text: 'Who founded it.' },
    ]).refs;
    expect(r.$p).toMatch(/^u_/);
    const got = await callOn(tools, 'wiki_entity', { entity: 'Ashar', asOf: '4A 640' });
    const e = got.body;
    expect(e?.unresolvedPoints, got.text.slice(0, 400)).toBeDefined();
    expect(e.unresolvedPoints).toEqual([expect.objectContaining({ text: 'Who founded it.', state: 'open' })]);
  });

  it('words inside a mention of another entity are never unlinked text; they are listed apart', () => {
    const w = freshWiki();
    const r = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$ulema', type: 'institution', name: 'Ulema' },
      { op: 'create_entity', ref: '$j', type: 'institution', name: 'Jabalian Ulema' },
      { op: 'create_document', ref: '$d', entity: '$j', name: 'Institution' },
      {
        op: 'insert_block',
        ref: '$inside',
        document: '$d',
        content: para(
          { type: 'text', text: 'The ' },
          { type: 'mention', entity: '$j', words: 'Ulema' },
          { type: 'text', text: ' met.' },
        ),
      },
      {
        op: 'insert_block',
        ref: '$plain',
        document: '$d',
        content: para({ type: 'text', text: 'The Ulema wrote.' }),
      },
    ]).refs;
    const text = entityImpact(w.store, r.$ulema!).unlinkedText;
    expect(text.blocks.map((b) => b.block)).toEqual([r.$plain]);
    expect(text.insideMentions).toEqual([
      expect.objectContaining({
        block: r.$inside,
        words: 'Ulema',
        ofName: 'Jabalian Ulema',
        label: 'inside a mention of Jabalian Ulema',
      }),
    ]);
  });
});

describe('FB-050: every date input reads every form the wiki shows a date in', () => {
  it('formats each kind of date, reads the words back, and gets the same date', () => {
    const w = freshWiki();
    const r = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$w', type: 'event', name: 'The Wedding at Ashar' },
      { op: 'create_entity', ref: '$x', type: 'event', name: 'The Long Blackout' },
    ]).refs;
    const cal = w.calendar(WIKI);
    const d = (text: string) => cleanTextDate(cal, text)!;
    const say = describer(w.store, w.wiki(WIKI).id);
    const exact = d('Azah 16th, 4A 640') as Extract<DateSpec, { kind: 'exact' }>;
    const month = d('Azah 4A 640');
    const year = d('4A 640');
    const dates: DateSpec[] = [
      exact,
      { ...exact, hour: 14, minute: 30 },
      { ...exact, hour: 29, minute: 59 },
      month,
      year,
      { kind: 'approximate', year: exact.year, tolerance: { amount: 5, unit: 'years' } },
      {
        kind: 'approximate',
        year: exact.year,
        month: exact.month,
        day: 16,
        tolerance: { amount: 1, unit: 'days' },
      },
      { kind: 'bounded', from: year as never, to: d('4A 650') as never },
      { kind: 'span', from: exact, to: d('Surion 10th, 4A 641') as never },
      { kind: 'span', from: { ...exact, hour: 8, minute: 0 }, to: { ...exact, hour: 20, minute: 0 } },
      { kind: 'event', event: r.$w! },
      { kind: 'relative', after: [r.$w!] },
      { kind: 'relative', before: [r.$x!] },
      { kind: 'relative', after: [r.$w!], before: [r.$x!] },
      { kind: 'relative', after: [r.$w!, r.$x!] },
      { kind: 'unknown' },
      { kind: 'unknown', by: d('Surion 10th, 4A 580') as never },
    ];
    for (const date of dates) {
      const words = say.date(date);
      expect(dateOf(w, WIKI, words), words).toEqual(date);
    }
    expect(dateOf(w, WIKI, 'by Surion 10th, 4A 580')).toEqual({
      kind: 'unknown',
      by: d('Surion 10th, 4A 580'),
    });
    // A time of day outside the calendar's day is refused from the calendar's figures.
    expect(() => dateOf(w, WIKI, 'Azah 16th, 4A 640, 30:00')).toThrow(/Arkona’s day has 30 hours \(0–29\)/);
    expect(() => dateOf(w, WIKI, 'Azah 16th, 4A 640, 14:60')).toThrow(
      /Arkona’s hour has 60 minutes \(0–59\)/,
    );
  });
});
