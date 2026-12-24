/**
 * DASH-6 (brief #328, from the December dashboard audit): Review says what really changed. A fact's sentence uses the
 * same words as the diff in words (value, kind of name, side, dates and status); a rewritten note is shown as a
 * difference; a link that now goes elsewhere, or was added or taken away, is said; two identical sentences are never
 * the whole story (the fields that changed are named); and "and N more" counts every page a revision touched.
 */
import { describe, expect, it } from 'vitest';
import type { BlockContent, Inline } from '../../src/wiki/content.js';
import { cleanTextDate } from '../../src/wiki/written-dates.js';
import { reviewDetail, reviewList, type FactChange } from '../../src/wiki/review.js';
import type { Op as EditOp } from '../../src/wiki/revisions.js';
import { freshWiki, WIKI } from './helpers.js';

const t = (text: string): Inline => ({ type: 'text', text });
const m = (entity: string, words: string): Inline => ({ type: 'mention', entity, words });
const p = (...content: Inline[]): BlockContent => ({ type: 'paragraph', content });
const OWNER = { author: 'owner' };
const AGENT = { author: 'mcp:Claude desktop/writer', tool: 'wiki_edit' };

function world() {
  const w = freshWiki();
  const d = (s: string) => cleanTextDate(w.calendar(WIKI), s)!;
  const r = w.edit(WIKI, OWNER, [
    { op: 'create_entity', ref: '$b', type: 'event', name: 'Battle of the Reed Ford' },
    { op: 'create_entity', ref: '$dev', type: 'polity', name: 'Devlet' },
    { op: 'create_entity', ref: '$ward', type: 'polity', name: 'the Ward' },
    { op: 'create_entity', ref: '$t', type: 'character', name: 'Tarek Voss' },
    { op: 'create_entity', ref: '$k', type: 'character', name: 'Kael Dorn' },
    { op: 'create_document', ref: '$doc', entity: '$t', name: 'Character Core' },
    {
      op: 'insert_block',
      ref: '$blk',
      document: '$doc',
      content: p(t('He served '), m('$t', 'the captain'), t('.')),
    },
    {
      op: 'set_fact',
      ref: '$p',
      subject: '$b',
      property: 'participant',
      value: { entity: '$t' },
      role: 'attacker',
      side: { entity: '$dev' },
      note: 'From the chronicle of the ford.',
    },
    {
      op: 'set_fact',
      ref: '$date',
      subject: '$b',
      property: 'date',
      value: { date: d('Azah 16th, 4A 640') },
    },
    {
      op: 'create_ruling',
      ref: '$ru',
      summary: 'Tarek fought',
      words: 'He fought.',
      decidedOn: '2026-12-20',
    },
  ]).refs as Record<string, string>;
  return { w, r, d };
}

/** The one fact change a revision of `ops` makes, as Review shows it. */
function factChange(w: ReturnType<typeof world>['w'], ops: EditOp[]): FactChange {
  const e = w.edit(WIKI, AGENT, ops);
  const facts = reviewDetail(w, WIKI, e.revision).facts;
  expect(facts).toHaveLength(1);
  return facts[0]!;
}

describe('DASH-6 Review says which part of a fact changed', () => {
  it('DASH-6 Review says which side changed', () => {
    const { w, r } = world();
    const f = factChange(w, [{ op: 'set_fact', fact: r.$p!, side: { entity: r.$ward! } }]);
    expect(f.before).toMatch(/on the side of Devlet/);
    expect(f.after).toMatch(/on the side of the Ward/);
    expect(f.before).not.toBe(f.after);
  });

  it('DASH-6 Review shows a rewritten note as a difference', () => {
    const { w, r } = world();
    const f = factChange(w, [{ op: 'set_fact', fact: r.$p!, note: 'From the annals of the ford.' }]);
    expect(f.note).toBe('From the [-chronicle-]{+annals+} of the ford.');
    // The sentences are the same, so the field is named.
    expect(f.same).toBe(true);
    expect(f.fields).toEqual(['note']);
  });

  it('DASH-6 Review says which kind of name changed', () => {
    const { w, r } = world();
    const name = w.entity(WIKI, r.$t!).names[0]!.fact;
    const f = factChange(w, [{ op: 'set_fact', fact: name, nameKind: 'assumed' }]);
    expect(f.after).toBe('Tarek Voss’s name is “Tarek Voss” (assumed).');
    expect(f.before).not.toBe(f.after);
  });

  it('DASH-6 Review says which source changed', () => {
    const { w, r } = world();
    const name = w.entity(WIKI, r.$t!).names[0]!.fact;
    const f = factChange(w, [{ op: 'set_fact', fact: r.$p!, sources: [name] }]);
    expect(f.fields).toEqual([`sources: added ${name}`]);
  });

  it('DASH-6 Review says which ruling changed', () => {
    const { w, r } = world();
    const f = factChange(w, [{ op: 'set_fact', fact: r.$p!, rulings: [r.$ru!] }]);
    expect(f.fields).toEqual([`rulings: added ${r.$ru}`]);
  });

  it('DASH-6 Review says which status changed, in the words the diff in words uses', () => {
    const { w, r } = world();
    const f = factChange(w, [{ op: 'set_fact', fact: r.$p!, status: 'deduction', sources: [r.$date!] }]);
    expect(f.before).not.toMatch(/deduction/);
    expect(f.after).toMatch(/ \(a deduction\)\.$/);
  });

  it('DASH-6 Review says which link changed in a passage', () => {
    const { w, r } = world();
    const e = w.edit(WIKI, AGENT, [
      { op: 'edit_block', block: r.$blk!, content: p(t('He served '), m(r.$k!, 'the captain'), t('.')) },
    ]);
    const [prose] = reviewDetail(w, WIKI, e.revision).prose;
    expect(prose!.textChanges).toEqual([]);
    expect(prose!.links).toEqual(['“the captain” now links to Kael Dorn (was Tarek Voss)']);
  });

  it('DASH-6 Review says a link added or taken away, and nothing of links kept', () => {
    const { w, r } = world();
    const added = w.edit(WIKI, AGENT, [
      {
        op: 'edit_block',
        block: r.$blk!,
        content: p(m(r.$k!, 'He'), t(' served '), m(r.$t!, 'the captain'), t('.')),
      },
    ]);
    expect(reviewDetail(w, WIKI, added.revision).prose[0]!.links).toEqual(['“He” now links to Kael Dorn']);
    const gone = w.edit(WIKI, AGENT, [
      { op: 'edit_block', block: r.$blk!, content: p(t('He served the captain.')) },
    ]);
    expect(reviewDetail(w, WIKI, gone.revision).prose[0]!.links).toEqual([
      '“He” no longer links to Kael Dorn',
      '“the captain” no longer links to Tarek Voss',
    ]);
  });

  it('DASH-6 a passage whose words and links are the same says no link changed', () => {
    const { w, r } = world();
    const e = w.edit(WIKI, AGENT, [
      {
        op: 'edit_block',
        block: r.$blk!,
        content: p({ type: 'text', text: 'He served ', marks: ['bold'] }, m(r.$t!, 'the captain'), t('.')),
      },
    ]);
    expect(reviewDetail(w, WIKI, e.revision).prose[0]!.links).toEqual([]);
  });
});

describe('DASH-6 no fact change ever prints the same sentence twice', () => {
  it('DASH-6 no fact change ever prints the same sentence twice', () => {
    const { w, r, d } = world();
    const name = w.entity(WIKI, r.$t!).names[0]!.fact;
    // Each field of a fact in turn (on the battle's participant), with what Review must say of it.
    const cases: [string, EditOp][] = [
      ['value', { op: 'set_fact', fact: r.$p!, value: { entity: r.$k! } }],
      ['role', { op: 'set_fact', fact: r.$p!, role: 'defender' }],
      ['side', { op: 'set_fact', fact: r.$p!, side: { text: 'the river clans' } }],
      ['side', { op: 'set_fact', fact: r.$p!, side: null }],
      ['start', { op: 'set_fact', fact: r.$p!, start: d('4A 640') }],
      ['end', { op: 'set_fact', fact: r.$p!, end: d('4A 641') }],
      ['status', { op: 'set_fact', fact: r.$p!, status: 'deduction', sources: [name] }],
      ['sources', { op: 'set_fact', fact: r.$p!, sources: [r.$date!] }],
      ['rulings', { op: 'set_fact', fact: r.$p!, rulings: [r.$ru!] }],
      ['note', { op: 'set_fact', fact: r.$p!, note: 'Another note.' }],
      ['note', { op: 'set_fact', fact: r.$p!, note: null }],
    ];
    for (const [field, op] of cases) {
      const f = factChange(w, [op]);
      expect(f.what, field).toBe('changed');
      expect(f.before, field).not.toBeNull();
      // The two sentences differ but for their tense, or the field is named.
      if (f.before!.replace(/ was /, ' is ') === f.after) {
        expect(f.same, field).toBe(true);
        expect(f.fields?.join(' '), field).toContain(field);
      }
    }
  });
});

describe('DASH-6 and N more', () => {
  it('DASH-6 a revision touching 260 pages counts them all', () => {
    const w = freshWiki();
    const ops: EditOp[] = Array.from({ length: 260 }, (_, i) => ({
      op: 'create_entity' as const,
      type: 'place',
      name: `Place ${String(i).padStart(3, '0')}`,
    }));
    const e = w.edit(WIKI, AGENT, ops);
    const item = reviewList(w, WIKI, { state: 'all' }).items.find((x) => x.revision === e.revision)!;
    expect(item.entities).toHaveLength(8);
    expect(item.moreEntities).toBe(252);
  });
});
