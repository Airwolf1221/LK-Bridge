/**
 * TOOL-7 (issue #340, the December audit's finding T-5): the prose checks stop objecting to correct sentences. Each
 * correct sentence raises nothing, and beside it a control that must still be caught.
 *
 * The passages are written as the import writes (unchecked) and the check run on them directly, so the test is the
 * check's own judgement, not the names gate's.
 */
import { describe, expect, it } from 'vitest';
import { checkLifeSpans, checkProse, PROSE_LEAVE_IT } from '../../src/wiki/checks/live.js';
import { nameWords, similarNames } from '../../src/wiki/checks/same-event.js';
import type { BlockContent, Inline } from '../../src/wiki/content.js';
import { cleanTextDate } from '../../src/wiki/written-dates.js';
import { EVENT_CATEGORIES, runUpgrades } from '../../src/wiki/upgrades.js';
import { importTypedWiki, WIKI } from './helpers.js';

const t = (text: string): Inline => ({ type: 'text', text });
const m = (entity: string, words: string): Inline => ({ type: 'mention', entity, words });
const p = (...content: Inline[]): BlockContent => ({ type: 'paragraph', content });
const IMPORT = { author: 'importer' };

function world() {
  const w = importTypedWiki();
  // The event categories, with the owner's own “Funeral” among them.
  runUpgrades(w, [EVENT_CATEGORIES]);
  w.edit(WIKI, { author: 'owner', summary: 'Type change' }, [
    {
      op: 'change_field',
      type: 'event',
      field: 'category',
      addValues: ['Funeral'],
      colours: { Funeral: '#3d7a8a' },
    },
  ]);
  const d = (text: string) => cleanTextDate(w.calendar(WIKI), text)!;
  const r = w.edit(WIKI, IMPORT, [
    // Koharu: Maria from her birth in 4A 175 until 4A 190, then Koharu.
    {
      op: 'create_entity',
      ref: '$k',
      type: 'character',
      name: 'Maria',
      firstLife: '$k1',
      nameStart: d('4A 175'),
    },
    { op: 'rename_entity', entity: '$k', name: 'Koharu', start: d('4A 190') },
    { op: 'set_fact', subject: '$k1', property: 'born', value: { date: d('4A 175') } },
    // Hana: Human, Khayali; died 4A 600.
    { op: 'create_entity', ref: '$h', type: 'character', name: 'Hana', firstLife: '$h1' },
    { op: 'set_fact', subject: '$h1', property: 'born', value: { date: d('4A 540') } },
    { op: 'set_fact', subject: '$h1', property: 'died', value: { date: d('4A 600') } },
    { op: 'set_fact', subject: '$h1', property: 'species', value: { text: 'Human' } },
    { op: 'set_fact', subject: '$h1', property: 'culture', value: { text: 'Khayali' } },
    // Mio, a Vampire, and Li, a Canthan: the vocabulary holds both values.
    { op: 'create_entity', ref: '$mio', type: 'character', name: 'Mio', firstLife: '$mio1' },
    { op: 'set_fact', subject: '$mio1', property: 'species', value: { text: 'Vampire' } },
    { op: 'set_fact', subject: '$mio1', property: 'culture', value: { text: 'Canthan' } },
    { op: 'create_entity', ref: '$li', type: 'character', name: 'Li Rangi', firstLife: '$li1' },
    { op: 'set_fact', subject: '$li1', property: 'culture', value: { text: 'Rangawan' } },
    // Soraya: born 5A 800; Tianluan until 5A 820, Menkheti until 5A 850, Khayali from 5A 850.
    { op: 'create_entity', ref: '$s', type: 'character', name: 'Soraya', firstLife: '$s1' },
    { op: 'set_fact', subject: '$s1', property: 'born', value: { date: d('Isar 1st, 5A 800') } },
    {
      op: 'set_fact',
      subject: '$s1',
      property: 'culture',
      value: { text: 'Tianluan' },
      end: d('5A 820'),
    },
    {
      op: 'set_fact',
      subject: '$s1',
      property: 'culture',
      value: { text: 'Menkheti' },
      start: d('5A 820'),
      end: d('5A 850'),
    },
    { op: 'set_fact', subject: '$s1', property: 'culture', value: { text: 'Khayali' }, start: d('5A 850') },
    { op: 'create_document', ref: '$doc', entity: '$h', name: 'Biography' },
  ]).refs as Record<string, string>;
  const check = (...content: Inline[]) => {
    const blk = w.edit(WIKI, IMPORT, [
      { op: 'insert_block', ref: '$x', document: r.$doc!, content: p(...content) },
    ]).refs.$x!;
    return checkProse(w.store, w.wiki(WIKI).id, [w.store.block(blk).id]).found.map((f) => f.text);
  };
  /** The life-span findings of an event dated `date`, named `name`, in which Hana takes part as `role`. */
  const event = (name: string, date: string, o: { role?: string; category?: string } = {}) => {
    const e = w.edit(WIKI, IMPORT, [
      { op: 'create_entity', ref: '$e', type: 'event', name },
      { op: 'set_fact', subject: '$e', property: 'date', value: { date: d(date) } },
      ...(o.category
        ? [{ op: 'set_fact' as const, subject: '$e', property: 'category', value: { enum: o.category } }]
        : []),
      {
        op: 'set_fact',
        ref: '$pf',
        subject: '$e',
        property: 'participant',
        value: { entity: r.$h1! },
        ...(o.role ? { role: o.role } : {}),
      },
    ]);
    const fact = w.store.fact(e.refs.$pf!);
    return checkLifeSpans(w.store, w.wiki(WIKI).id, [{ kind: 'fact', id: fact.id, before: null, after: {} }])
      .found;
  };
  return { w, r, d, check, event };
}

describe('TOOL-7: every prose finding says that a right sentence is left alone', () => {
  it('a value finding and a name finding both end with the advice', () => {
    const { r, check } = world();
    const found = [
      ...check(m(r.$h!, 'Hana'), t(' was a Vampire.')),
      ...check(t('In 4A 175 she was named '), m(r.$k!, 'Koharu'), t('.')),
    ];
    expect(found).toHaveLength(2);
    for (const f of found) expect(f.endsWith(PROSE_LEAVE_IT)).toBe(true);
    expect(PROSE_LEAVE_IT).toMatch(/^If the sentence is right, leave it and say so: /);
  });
});

describe('TOOL-7: names', () => {
  it('TOOL-7 “born to”, “born of”, “born in” are not “born X”; “born Koharu” still is', () => {
    const { r, check } = world();
    expect(check(m(r.$h!, 'Hana'), t(' was born to '), m(r.$k!, 'Koharu'), t('.'))).toEqual([]);
    expect(check(m(r.$h!, 'Hana'), t(' was born of '), m(r.$k!, 'Koharu'), t(' and a sailor.'))).toEqual([]);
    expect(check(t('A daughter was born in '), m(r.$k!, 'Koharu'), t('’s house.'))).toEqual([]);
    // Control: Koharu was born Maria.
    expect(check(m(r.$k!, 'Koharu'), t(', born '), m(r.$k!, 'Koharu'), t(', grew up by the sea.'))).toEqual([
      expect.stringContaining('was called “Koharu” at birth'),
    ]);
  });

  it('TOOL-7 “named Koharu regent” is an appointment; “she was named Koharu” in 4A 175 is still caught', () => {
    const { r, check } = world();
    expect(check(t('In 4A 188 the abbess named '), m(r.$k!, 'Koharu'), t(' regent.'))).toEqual([]);
    expect(check(t('In 4A 188 the abbess named '), m(r.$k!, 'Koharu'), t(' her heir.'))).toEqual([]);
    expect(check(t('In 4A 188 the abbess named '), m(r.$k!, 'Koharu'), t(' High Priestess.'))).toEqual([]);
    // Controls.
    expect(check(t('In 4A 175 she was named '), m(r.$k!, 'Koharu'), t('.'))).toEqual([
      expect.stringContaining('was called “Koharu” in 4A 175'),
    ]);
    expect(check(t('In 4A 175 her mother named her '), m(r.$k!, 'Koharu'), t('.'))).toEqual([
      expect.stringContaining('was called “Koharu” in 4A 175'),
    ]);
  });
});

describe('TOOL-7: values said of the subject', () => {
  it('TOOL-7 a word describing another noun (“a Vampire hunter”) is not said of the subject; “Hana was a Vampire” is', () => {
    const { r, check } = world();
    expect(check(m(r.$h!, 'Hana'), t(' was a Vampire hunter.'))).toEqual([]);
    expect(check(m(r.$h!, 'Hana'), t(' was a Canthan tailor in Isar.'))).toEqual([]);
    // Controls.
    expect(check(m(r.$h!, 'Hana'), t(' was a Vampire.'))).toEqual([
      expect.stringContaining('calls Hana Vampire'),
    ]);
    expect(check(m(r.$h!, 'Hana'), t(' was a Vampire living in the hills.'))).toEqual([
      expect.stringContaining('calls Hana Vampire'),
    ]);
    expect(check(m(r.$h!, 'Hana'), t(' was Canthan by birth.'))).toEqual([
      expect.stringContaining('calls Hana Canthan'),
    ]);
  });

  it('TOOL-7 a rumour or a claim is not what the page claims; the page saying it still is', () => {
    const { r, check } = world();
    expect(
      check(t('Rumour had it that '), m(r.$h!, 'Hana'), t(' was Canthan; the rumour was false.')),
    ).toEqual([]);
    expect(check(m(r.$h!, 'Hana'), t(' was said to be Canthan.'))).toEqual([]);
    expect(check(t('Her enemies claimed that '), m(r.$h!, 'Hana'), t(' was a Vampire.'))).toEqual([]);
    expect(check(m(r.$h!, 'Hana'), t(' was supposedly a Vampire.'))).toEqual([]);
    expect(
      check(t('Gossip said '), m(r.$k!, 'Koharu'), t(' was called '), m(r.$k!, 'Koharu'), t(' in 4A 175.')),
    ).toEqual([]);
    // Control: a sentence beside a rumour, saying it plainly.
    expect(check(m(r.$h!, 'Hana'), t(' was Canthan; nobody doubted it.'))).toEqual([
      expect.stringContaining('calls Hana Canthan'),
    ]);
  });
});

describe('TOOL-7: when a claim is judged', () => {
  it('TOOL-7 a present-tense statement is not judged at another verb’s date (amends ADR 0136)', () => {
    const { r, check } = world();
    expect(check(m(r.$s!, 'Soraya'), t(' is Khayali and was born on Isar 1st, 5A 800.'))).toEqual([]);
    // Control: the past, at that date.
    expect(check(t('On Isar 1st, 5A 800, '), m(r.$s!, 'Soraya'), t(' was Khayali.'))).toEqual([
      expect.stringContaining('calls Soraya Khayali in Isar 1st, 5A 800'),
    ]);
    // Control: present tense, never Rangawan at all.
    expect(check(m(r.$s!, 'Soraya'), t(' is Rangawan and was born on Isar 1st, 5A 800.'))).toEqual([
      expect.stringContaining('calls Soraya Rangawan'),
    ]);
  });

  it('TOOL-7 “formerly”, “once”, “previously” mean any earlier time (the owner’s decision; amends ADR 0129)', () => {
    const { r, check } = world();
    expect(check(m(r.$s!, 'Soraya'), t(' was formerly Menkheti.'))).toEqual([]);
    expect(check(m(r.$s!, 'Soraya'), t(' was once Menkheti.'))).toEqual([]);
    expect(check(m(r.$s!, 'Soraya'), t(' was previously Menkheti.'))).toEqual([]);
    // Controls: no record bears it out; “originally” and “at first” still mean the beginning.
    expect(check(m(r.$s!, 'Soraya'), t(' was formerly Rangawan.'))).toEqual([
      expect.stringContaining('calls Soraya Rangawan'),
    ]);
    expect(check(m(r.$s!, 'Soraya'), t(' was originally Menkheti.'))).toEqual([
      expect.stringContaining('calls Soraya Menkheti at the beginning of that life'),
    ]);
    expect(check(t('At first '), m(r.$s!, 'Soraya'), t(' was Menkheti.'))).toEqual([
      expect.stringContaining('calls Soraya Menkheti at the beginning of that life'),
    ]);
  });
});

describe('TOOL-7: the dead at their own funeral', () => {
  it('TOOL-7 a funeral, burial, memorial, trial of the dead or resurrection after death raises nothing', () => {
    const { event } = world();
    expect(event('Funeral of Hana', '4A 601')).toEqual([]);
    expect(event('The Rites at Qadir', '4A 601', { role: 'buried' })).toEqual([]);
    expect(event('Hana’s Memorial', '4A 610')).toEqual([]);
    expect(event('The Trial of the Dead Queen', '4A 602')).toEqual([]);
    expect(event('Return from the Grave', '4A 605', { role: 'resurrected' })).toEqual([]);
    expect(event('Rites at Qadir', '4A 605', { category: 'Funeral' })).toEqual([]);
  });

  it('TOOL-7 control: an ordinary battle fought after death, or a funeral before birth, is still raised', () => {
    const { event } = world();
    expect(event('Battle of Qadir', '4A 602').map((f) => f.text)).toEqual([
      expect.stringMatching(/^Hana takes part in Battle of Qadir \(4A 602\), certainly after/),
    ]);
    expect(event('Funeral of the Old King', '4A 500').map((f) => f.text)).toEqual([
      expect.stringMatching(/certainly before/),
    ]);
  });
});

describe('TOOL-7: likely duplicate events', () => {
  const similar = (a: string, b: string) =>
    similarNames(nameWords(a), nameWords(b), a.toLowerCase(), b.toLowerCase());

  it('TOOL-7 names that differ in an ordinal or a number are not similar for that reason', () => {
    expect(similar('First Siege of Duskcairn', 'Second Siege of Duskcairn')).toBe(false);
    expect(similar('Siege of Duskcairn I', 'Siege of Duskcairn II')).toBe(false);
    expect(similar('1st Siege of Duskcairn', 'Second Siege of Duskcairn')).toBe(false);
    expect(similar('Third Council of Isar', 'Council of Isar III')).toBe(true);
  });

  it('TOOL-7 control: a real duplicate with the same ordinal, or none, is still found', () => {
    expect(similar('First Siege of Duskcairn', 'The First Siege of Duskcairn')).toBe(true);
    expect(similar('Second Siege of Duskcairn', 'Siege of Duskcairn, the second')).toBe(true);
    expect(similar('Siege of Duskcairn', 'The Duskcairn Siege')).toBe(true);
  });
});
