/**
 * W4g.1 part 0 (ADR 0136): the prose checker after the second enrichment.
 *
 * - FB-049: each name is judged against the date of its own clause.
 * - The owner's decision 1 (16 December 2026): a later name may refer back. Only a sentence that says what someone was
 *   called is checked, and only the name it says they were called.
 * - The owner's decision 2 (FB-003): the identity-copy check is retired; its open findings are resolved.
 * - The once-only passes, each run twice (the second changes nothing).
 */
import { describe, expect, it } from 'vitest';
import { checkProse } from '../../src/wiki/checks/live.js';
import { Findings } from '../../src/wiki/checks/findings.js';
import type { BlockContent, Inline } from '../../src/wiki/content.js';
import { cleanTextDate } from '../../src/wiki/written-dates.js';
import {
  CHECK_RETIRED_REASON,
  IDENTITY_COPY_RETIRED,
  NO_LONGER_FOUND_REASON,
  PROSE_NAMING_RULE,
  runUpgrades,
} from '../../src/wiki/upgrades.js';
import { importTypedWiki, WIKI } from './helpers.js';
import { IMPORT } from './w5a-tools.js';

const t = (text: string): Inline => ({ type: 'text', text });
const m = (entity: string, words: string): Inline => ({ type: 'mention', entity, words });
const p = (...content: Inline[]): BlockContent => ({ type: 'paragraph', content });

function world() {
  const w = importTypedWiki();
  const d = (text: string) => cleanTextDate(w.calendar(WIKI), text)!;
  const r = w.edit(WIKI, IMPORT, [
    // Maria from her birth in 4A 175 until 4A 190, then Koharu.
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
    // Rita von Katzen, who took the name Yamato on her wedding day.
    { op: 'create_entity', ref: '$y', type: 'character', name: 'Rita von Katzen', firstLife: '$y1' },
    { op: 'rename_entity', entity: '$y', name: 'Yamato', start: d('Azah 16th, 4A 640') },
    { op: 'create_entity', ref: '$s', type: 'character', name: 'Shinji', firstLife: '$s1' },
    // Cantha: a kingdom from 2A 60,000, the Jade Empire from Camue 33rd, 2A 63,361.
    { op: 'create_entity', ref: '$c', type: 'polity', name: 'Kingdom of Cantha', nameStart: d('2A 60,000') },
    { op: 'rename_entity', entity: '$c', name: 'Jade Empire of Cantha', start: d('Camue 33rd, 2A 63,361') },
    { op: 'create_entity', ref: '$t', type: 'character', name: 'Tianlong', firstLife: '$t1' },
    // Raiko, whose earlier identity was Xurynth.
    {
      op: 'create_entity',
      ref: '$r',
      type: 'character',
      name: 'Xurynth',
      firstLife: '$r1',
      nameStart: d('4A 10'),
    },
    { op: 'rename_entity', entity: '$r', name: 'Raiko', start: d('4A 400') },
    // Reuna al-Awal, who earned the Canthan name Fangyi on Surion 15th, 4A 141.
    {
      op: 'create_entity',
      ref: '$f',
      type: 'character',
      name: 'Reuna al-Awal',
      firstLife: '$f1',
      nameStart: d('4A 120'),
    },
    { op: 'rename_entity', entity: '$f', name: 'Fangyi', start: d('Surion 15th, 4A 141') },
    { op: 'create_document', ref: '$doc', entity: '$k', name: 'Biography' },
  ]).refs as Record<string, string>;
  const put = (...content: Inline[]) =>
    w.store.block(
      w.edit(WIKI, IMPORT, [{ op: 'insert_block', ref: '$x', document: r.$doc!, content: p(...content) }])
        .refs.$x!,
    );
  const check = (...content: Inline[]) =>
    checkProse(w.store, w.wiki(WIKI).id, [put(...content).id]).found.map((f) => f.text);
  return { w, r, check, put };
}

describe('FB-049 and the owner’s decision 1: what the checker reads as a claim of a name', () => {
  it('the quoted correct prose raises nothing', () => {
    const { r, check } = world();
    // FB-049: two names, two clauses, two dates.
    expect(
      check(
        t('The '),
        m(r.$c!, 'Kingdom of Cantha'),
        t(' emerged from the river lords’ leagues in 2A 60,000; '),
        m(r.$t!, 'Tianlong'),
        t(' founded the '),
        m(r.$c!, 'Jade Empire of Cantha'),
        t(' at Shenjing on Camue 33rd, 2A 63,361.'),
      ),
    ).toEqual([]);
    // A later name may refer back.
    expect(check(m(r.$k!, 'Koharu'), t('’s birth in 4A 175 was quiet.'))).toEqual([]);
    expect(check(t('In 4A 180 '), m(r.$k!, 'Koharu'), t(' learnt to ride.'))).toEqual([]);
    // The name-change sentence itself names the old name on the day the new one starts.
    expect(
      check(
        t('On Azah 16th, 4A 640, '),
        m(r.$y!, 'Rita von Katzen'),
        t(' adopts the name '),
        m(r.$y!, 'Yamato'),
        t('.'),
      ),
    ).toEqual([]);
    // A wedding names the bride by her maiden name.
    expect(
      check(
        t('On Azah 16th, 4A 640, '),
        m(r.$y!, 'Rita von Katzen'),
        t(' married '),
        m(r.$s!, 'Shinji'),
        t('.'),
      ),
    ).toEqual([]);
    // “born X”, and a scope line naming the birth name beside the current one.
    expect(check(m(r.$k!, 'Koharu'), t(' was born '), m(r.$k!, 'Maria'), t(' in 4A 175.'))).toEqual([]);
    expect(
      check(m(r.$k!, 'Koharu'), t(' (born '), m(r.$k!, 'Maria'), t(', 4A 175) is the subject here.')),
    ).toEqual([]);
    // An earlier identity of the same entity named in a later sentence.
    expect(
      check(
        t('In 4A 520 '),
        m(r.$r!, 'Raiko'),
        t(' bore the vessel containing the willing '),
        m(r.$r!, 'Xurynth'),
        t('.'),
      ),
    ).toEqual([]);
  });

  it('a real contradiction is still raised: “In 4A 175 she was named Koharu”, for someone named Maria until 4A 190, citing her life’s name too (TOOL-3)', () => {
    const { check, r } = world();
    expect(check(t('In 4A 175 she was named '), m(r.$k!, 'Koharu'), t('.'))).toEqual([
      expect.stringMatching(
        /says Koharu was called “Koharu” in 4A 175, a name not held then \(f_\w+, f_\w+\); then the name was “Maria”\. If the sentence is right, leave it and say so: tell the owner it stands \(only the owner dismisses this finding\)\.$/,
      ),
    ]);
  });

  it('each name is judged against its own clause’s date (FB-049): checked twice, found once', () => {
    const { r, check } = world();
    // Both right.
    expect(
      check(
        t('In 2A 60,000 the realm was named the '),
        m(r.$c!, 'Kingdom of Cantha'),
        t('; '),
        m(r.$t!, 'Tianlong'),
        t(' renamed it the '),
        m(r.$c!, 'Jade Empire of Cantha'),
        t(' on Camue 33rd, 2A 63,361.'),
      ),
    ).toEqual([]);
    // The first clause wrong, the second right: one finding, at the first clause’s date only.
    expect(
      check(
        t('In 2A 60,000 the realm was named the '),
        m(r.$c!, 'Jade Empire of Cantha'),
        t('; '),
        m(r.$t!, 'Tianlong'),
        t(' renamed it the '),
        m(r.$c!, 'Jade Empire of Cantha'),
        t(' on Camue 33rd, 2A 63,361.'),
      ),
    ).toEqual([
      expect.stringMatching(/was called “Jade Empire of Cantha” in 2A 60,000, a name not held then/),
    ]);
  });

  it('the naming words: called, known as, took the name, renamed, as X then was', () => {
    const { r, check } = world();
    const wrong = /says Koharu was called “Koharu” in 4A 180/;
    expect(check(t('In 4A 180 she was called '), m(r.$k!, 'Koharu'), t('.'))).toEqual([
      expect.stringMatching(wrong),
    ]);
    expect(check(t('In 4A 180 she was known as '), m(r.$k!, 'Koharu'), t('.'))).toEqual([
      expect.stringMatching(wrong),
    ]);
    expect(check(t('In 4A 180 she took the name '), m(r.$k!, 'Koharu'), t('.'))).toEqual([
      expect.stringMatching(wrong),
    ]);
    expect(check(t('In 4A 180 she was renamed '), m(r.$k!, 'Koharu'), t('.'))).toEqual([
      expect.stringMatching(wrong),
    ]);
    expect(
      check(t('In 4A 180 '), m(r.$k!, 'Koharu'), t(', as '), m(r.$k!, 'Koharu'), t(' then was, sailed.')),
    ).toEqual([expect.stringMatching(wrong)]);
    // Not namings: a summons, an appointment, a negation, a name looked forward to.
    expect(check(t('In 4A 180 the abbess called '), m(r.$k!, 'Koharu'), t(' to her side.'))).toEqual([]);
    expect(check(t('In 4A 180 the abbess named '), m(r.$k!, 'Koharu'), t(' as her heir.'))).toEqual([]);
    expect(check(t('In 4A 180 she was never called '), m(r.$k!, 'Koharu'), t('.'))).toEqual([]);
    expect(check(t('In 4A 180 she, later known as '), m(r.$k!, 'Koharu'), t(', sailed.'))).toEqual([]);
    // Held then: no finding.
    expect(check(t('In 4A 180 she was named '), m(r.$k!, 'Maria'), t('.'))).toEqual([]);
  });
});

describe('a name change is known by its shape: the old name, the new, and the date the new one starts', () => {
  const reuna = (r: Record<string, string>, verb: string, date = 'Surion 15th, 4A 141') => [
    m(r.$f!, 'Reuna al-Awal'),
    t(` ${verb} `),
    m(r.$f!, 'Fangyi'),
    t(` on ${date}.`),
  ];

  it('the retest’s sentence and others like it raise nothing', () => {
    const { r, check } = world();
    for (const verb of [
      'earned the Canthan name',
      'was granted the name',
      'was given the name',
      'was bestowed the name',
      'assumed the name',
      'was styled',
    ])
      expect(check(...reuna(r, verb)), verb).toEqual([]);
  });

  it('a naming dated before the new name begins is still raised', () => {
    const { r, check } = world();
    expect(check(t('In 4A 130 she was named '), m(r.$f!, 'Fangyi'), t('.'))).toEqual([
      expect.stringMatching(/says Fangyi was called “Fangyi” in 4A 130, a name not held then/),
    ]);
  });

  it('the W4g recheck closes the finding left open after the deploy (fi_97z7tjekg1yrmf65’s case)', () => {
    const { w, r, put } = world();
    const b = put(...reuna(r, 'earned the Canthan name'));
    const e = w.store.entity(r.$f!);
    const f = new Findings(w.store);
    const [open] = f.reconcile(w.wiki(WIKI).id, null, { kinds: [], items: new Set() }, [
      {
        kind: 'prose',
        key: `prose:${b.uid}:${e.uid}:name:fangyi:Surion 15th, 4A 141`,
        entity: e.id,
        item: { kind: 'block', id: b.id },
        text: 'the W5a.1 rule’s finding',
      },
    ]).raised;
    w.db.exec("DELETE FROM wiki_upgrades WHERE name = 'w4g-prose-naming-rule'");
    expect(runUpgrades(w, [PROSE_NAMING_RULE])[0]!.counts).toMatchObject({ checked: 1, resolved: 1 });
    expect(f.finding(open!.uid)).toMatchObject({ state: 'resolved', reason: NO_LONGER_FOUND_REASON });
  });
});

describe('the once-only passes', () => {
  it('w4g-prose-naming-rule resolves the open prose findings no longer found (“no longer found”), once', () => {
    const { w, r, put } = world();
    const old = put(t('In 4A 180 '), m(r.$k!, 'Koharu'), t(' learnt to ride.'));
    const still = put(t('In 4A 180 she was named '), m(r.$k!, 'Koharu'), t('.'));
    const wikiId = w.wiki(WIKI).id;
    const k = w.store.entity(r.$k!);
    const f = new Findings(w.store);
    const raised = f.reconcile(wikiId, null, { kinds: [], items: new Set() }, [
      {
        kind: 'prose',
        key: `prose:${old.uid}:${k.uid}:name:koharu:4A 180`,
        entity: k.id,
        item: { kind: 'block', id: old.id },
        text: 'old rule',
      },
      ...checkProse(w.store, wikiId, [still.id]).found,
    ]).raised;
    expect(raised).toHaveLength(2);
    w.db.exec("DELETE FROM wiki_upgrades WHERE name = 'w4g-prose-naming-rule'");
    const [rep] = runUpgrades(w, [PROSE_NAMING_RULE]);
    expect(rep!.counts).toMatchObject({ checked: 2, resolved: 1, name: 1, stillOpen: 1 });
    expect(f.finding(raised[0]!.uid)).toMatchObject({ state: 'resolved', reason: NO_LONGER_FOUND_REASON });
    expect(f.finding(raised[1]!.uid).state).toBe('open');
    expect(runUpgrades(w, [PROSE_NAMING_RULE])).toEqual([]);
    // Run again by hand (a second pass over the same data): it changes nothing.
    w.db.exec("DELETE FROM wiki_upgrades WHERE name = 'w4g-prose-naming-rule'");
    expect(runUpgrades(w, [PROSE_NAMING_RULE])[0]!.counts).toMatchObject({ checked: 1, resolved: 0 });
  });

  it('w4g-identity-copy-retired resolves every open identity-copy finding (“check retired”), never dismissed', () => {
    const { w, r } = world();
    const wikiId = w.wiki(WIKI).id;
    const f = new Findings(w.store);
    const [a] = f.reconcile(wikiId, null, { kinds: [], items: new Set() }, [
      {
        kind: 'identity_copy',
        key: 'identity_copy:x:culture',
        entity: w.store.entity(r.$k!).id,
        item: null,
        text: 'a copy',
      },
    ]).raised;
    w.db.exec("DELETE FROM wiki_upgrades WHERE name = 'w4g-identity-copy-retired'");
    expect(runUpgrades(w, [IDENTITY_COPY_RETIRED])[0]!.counts).toEqual({ open: 1, resolved: 1 });
    expect(f.finding(a!.uid)).toMatchObject({ state: 'resolved', reason: CHECK_RETIRED_REASON });
    expect(w.db.prepare('SELECT COUNT(*) AS n FROM finding_dismissals').get()).toEqual({ n: 0 });
    w.db.exec("DELETE FROM wiki_upgrades WHERE name = 'w4g-identity-copy-retired'");
    expect(runUpgrades(w, [IDENTITY_COPY_RETIRED])[0]!.counts).toEqual({ open: 0, resolved: 0 });
  });
});
