/**
 * W4d.2 (ADR 0129, item 8): the prose check flags only clear claims (the owner's decision of 15 December 2026). The
 * entity is the clause's subject; nothing negated; a word putting the claim at another time compares with that time's
 * facts, and a fact only possibly holding then never contradicts; the date compared is the clause's; free text is never
 * compared. Every case of the feedback log, both ways: the false positive gone, a true contradiction still found.
 *
 * The passages are written as the import writes (unchecked) and the check run on them directly, so the test is the
 * check's own judgement, not the names gate's.
 */
import { describe, expect, it } from 'vitest';
import { Findings } from '../../src/wiki/checks/findings.js';
import { checkProse } from '../../src/wiki/checks/live.js';
import type { BlockContent, Inline } from '../../src/wiki/content.js';
import { cleanTextDate } from '../../src/wiki/written-dates.js';
import { PROSE_OWNERS_RULE, runUpgrades } from '../../src/wiki/upgrades.js';
import { importTypedWiki, WIKI } from './helpers.js';

const t = (text: string): Inline => ({ type: 'text', text });
const m = (entity: string, words: string): Inline => ({ type: 'mention', entity, words });
const p = (...content: Inline[]): BlockContent => ({ type: 'paragraph', content });
const IMPORT = { author: 'importer' };

function world() {
  const w = importTypedWiki();
  const d = (text: string) => cleanTextDate(w.calendar(WIKI), text)!;
  const r = w.edit(WIKI, IMPORT, [
    // Yue Bailu: Alvina Keating until her awakening, Bailu from Pahan 21st, 3A 67, Yue Bailu from 3A 90; Foxian.
    {
      op: 'create_entity',
      ref: '$b',
      type: 'character',
      name: 'Alvina Keating',
      firstLife: '$b1',
      nameStart: d('3A 40'),
    },
    { op: 'rename_entity', entity: '$b', name: 'Bailu', start: d('Pahan 21st, 3A 67') },
    { op: 'rename_entity', entity: '$b', name: 'Yue Bailu', start: d('Selyros 27th, 3A 90') },
    {
      op: 'set_fact',
      subject: '$b1',
      property: 'given_name',
      value: { text: 'Bailu' },
      start: d('Pahan 21st, 3A 67'),
    },
    { op: 'set_fact', subject: '$b1', property: 'born', value: { date: d('3A 40') } },
    { op: 'set_fact', subject: '$b1', property: 'species', value: { text: 'Foxian' } },
    { op: 'set_fact', subject: '$b1', property: 'culture', value: { text: 'Tianluan' } },
    {
      op: 'set_fact',
      subject: '$b1',
      property: 'life_state',
      value: { text: 'Alive at 5A 931; nine-tailed Kitsune; Divine Spark awakened and ascension underway' },
    },
    // Purandukht, a Vitra; Kazim, Immortal (a life state that is a recognised value).
    { op: 'create_entity', ref: '$p', type: 'character', name: 'Purandukht', firstLife: '$p1' },
    { op: 'set_fact', subject: '$p1', property: 'species', value: { text: 'Vitra' } },
    { op: 'set_fact', subject: '$p1', property: 'life_state', value: { text: 'Immortal' } },
    { op: 'set_fact', subject: '$p1', property: 'culture', value: { text: 'Faerie' } },
    // Nahla: born 4A 100; Menkheti, adopted at a date not established (it begins unknown).
    { op: 'create_entity', ref: '$k', type: 'character', name: 'Kazim Orhan', firstLife: '$k1' },
    { op: 'set_fact', subject: '$k1', property: 'life_state', value: { text: 'Mortal' } },
    { op: 'create_entity', ref: '$n', type: 'character', name: 'Nahla Abd al-Khalid', firstLife: '$n1' },
    { op: 'set_fact', subject: '$n1', property: 'born', value: { date: d('4A 100') } },
    {
      op: 'set_fact',
      ref: '$nm',
      subject: '$n1',
      property: 'culture',
      value: { text: 'Menkheti' },
      start: { kind: 'unknown' },
    },
    { op: 'create_document', ref: '$doc', entity: '$b', name: 'Biography' },
  ]).refs as Record<string, string>;
  /** The prose findings the check makes of one passage. */
  const check = (...content: Inline[]) => {
    const blk = w.edit(WIKI, IMPORT, [
      { op: 'insert_block', ref: '$x', document: r.$doc!, content: p(...content) },
    ]).refs.$x!;
    return checkProse(w.store, w.wiki(WIKI).id, [w.store.block(blk).id]).found.map((f) => f.text);
  };
  return { w, r, d, check };
}

describe('race and culture: the subject, negation and the clause’s date', () => {
  it('BR-025: a Vitra predicated of another, beside a possessive denied identity, is no finding', () => {
    const { r, check } = world();
    expect(
      check(
        m(r.$p!, 'Purandukht'),
        t(' is a separate historical Vitra and was not '),
        m(r.$b!, 'Alvina'),
        t('’s earlier identity; their histories remain independent.'),
      ),
    ).toEqual([]);
  });

  it('a true contradiction still fires: “In 4A 600, Bailu was a Vitra.”', () => {
    const { r, check } = world();
    expect(check(t('In 4A 600, '), m(r.$b!, 'Bailu'), t(' was a Vitra.'))).toEqual([
      expect.stringMatching(
        /calls Yue Bailu Vitra in 4A 600, but Yue Bailu’s race then is Foxian \(f_\w+\)\. If the sentence is right, leave it and say so: tell the owner it stands \(only the owner dismisses this finding\)\.$/,
      ),
    ]);
    // Undated, the same claim is found against any race she has had.
    expect(check(m(r.$b!, 'Bailu'), t(' was a Vitra.'))).toHaveLength(1);
  });

  it('negation never contradicts', () => {
    const { r, check } = world();
    expect(check(m(r.$b!, 'Bailu'), t(' was not a Vitra.'))).toEqual([]);
    expect(check(m(r.$b!, 'Bailu'), t(' was never Faerie.'))).toEqual([]);
    expect(check(m(r.$b!, 'Bailu'), t(' wasn’t a Vitra in 4A 600.'))).toEqual([]);
  });

  it('the value must be said of the subject: an object, a preposition’s object or another’s kin is not', () => {
    const { r, check } = world();
    expect(check(m(r.$b!, 'Bailu'), t(' fought the Vitra raiders.'))).toEqual([]);
    expect(check(t('The daughter of '), m(r.$b!, 'Bailu'), t(' was a Vitra.'))).toEqual([]);
    expect(check(m(r.$b!, 'Bailu'), t(' was the ward of a Vitra.'))).toEqual([]);
  });
});

describe('another time: “original”, “later”, “until”', () => {
  it('BR-027: Nahla’s original Faerie culture and later Menkheti raise nothing', () => {
    const { r, check } = world();
    expect(
      check(
        m(r.$n!, 'Nahla'),
        t('’s original culture was Faerie, and she later adopted the Menkheti naming culture.'),
      ),
    ).toEqual([]);
    // Said of her: originally Faerie; her Menkheti only possibly held at her birth (it began at an unknown date).
    expect(check(t('Originally, '), m(r.$n!, 'Nahla'), t(' was Faerie.'))).toEqual([]);
    expect(check(m(r.$n!, 'Nahla'), t(' was later Faerie.'))).toEqual([]);
    expect(check(m(r.$n!, 'Nahla'), t(' was Faerie until her marriage.'))).toEqual([]);
  });

  it('“originally” still finds a contradiction when the facts at birth certainly disagree', () => {
    const { w, r, d, check } = world();
    w.edit(WIKI, IMPORT, [{ op: 'set_fact', fact: r.$nm, start: d('4A 100') }]);
    expect(check(t('Originally, '), m(r.$n!, 'Nahla'), t(' was Faerie.'))).toEqual([
      expect.stringMatching(
        /calls Nahla Abd al-Khalid Faerie at the beginning of that life, but Nahla Abd al-Khalid’s naming culture then is Menkheti/,
      ),
    ]);
  });
});

describe('life state: free text is never compared, ordinary words are not assertions', () => {
  it('BR-026: “began living as Bailu”, “remained living aboard” are no findings', () => {
    const { r, check } = world();
    expect(
      check(
        t('On that date, '),
        m(r.$b!, 'Alvina Keating'),
        t(' ceased to be her chosen public and professional identity, and she began living as Bailu.'),
      ),
    ).toEqual([]);
    expect(
      check(
        m(r.$b!, 'Alvina'),
        t(' remained living aboard Victory while the crew built livelihoods in the city.'),
      ),
    ).toEqual([]);
    expect(check(m(r.$b!, 'Bailu'), t(' remained alive.'))).toEqual([]);
  });

  it('a recognised life-state value predicated of someone it does not fit is still found', () => {
    const { r, check } = world();
    // Bailu's own life state is free text: nothing is compared with it.
    expect(check(m(r.$b!, 'Bailu'), t(' was Immortal.'))).toEqual([]);
    // Purandukht's is a recognised value (Immortal), and so is Kazim's (Mortal): that clash is found.
    expect(check(m(r.$p!, 'Purandukht'), t(' was Immortal.'))).toEqual([]);
    expect(check(m(r.$p!, 'Purandukht'), t(' was Mortal.'))).toEqual([
      expect.stringMatching(/calls Purandukht Mortal, but Purandukht’s life state is Immortal/),
    ]);
  });
});

describe('a name at a date: the clause’s date', () => {
  it('BR-018: “awoke on Camue 11th, 3A 67 … on Pahan 21st, began using the name Bailu” is no finding', () => {
    const { r, check } = world();
    expect(
      check(
        t('When '),
        m(r.$b!, 'Alvina'),
        t(' awoke on Camue 11th, 3A 67, she chose a new life and, on Pahan 21st, began using the name '),
        m(r.$b!, 'Bailu'),
        t('.'),
      ),
    ).toEqual([]);
  });

  it('BR-018: her given name in 3A 95 is held, though her full name then is Yue Bailu', () => {
    const { r, check } = world();
    expect(check(t('On Malakh 9th, 3A 95, '), m(r.$b!, 'Bailu'), t(' defeated Guji.'))).toEqual([]);
  });

  it('a name not held at the clause’s date is still found', () => {
    const { r, check } = world();
    expect(check(t('On Camue 11th, 3A 67, she was called '), m(r.$b!, 'Bailu'), t('.'))).toEqual([
      expect.stringMatching(/says Yue Bailu was called “Bailu” in Camue 11th, 3A 67, a name not held then/),
    ]);
    // W4g (ADR 0136, the owner's decision 1): a later name may refer back; only what someone was called is checked.
    expect(check(t('On Camue 11th, 3A 67, '), m(r.$b!, 'Bailu'), t(' awoke.'))).toEqual([]);
  });
});

describe('the pass at start', () => {
  it('resolves an open finding the old check raised that the owner’s rule does not find, and keeps a true one', () => {
    const { w, r } = world();
    const put = (...content: Inline[]) =>
      w.store.block(
        w.edit(WIKI, IMPORT, [{ op: 'insert_block', ref: '$x', document: r.$doc!, content: p(...content) }])
          .refs.$x!,
      );
    const denied = put(
      m(r.$p!, 'Purandukht'),
      t(' is a Vitra and was not '),
      m(r.$b!, 'Alvina'),
      t('’s identity.'),
    );
    const wrong = put(t('In 4A 600, '), m(r.$b!, 'Bailu'), t(' was a Vitra.'));
    const raise = w.db.prepare(
      "INSERT INTO findings (uid, wiki_id, kind, key, entity_id, item_kind, item_id, text, details, state, created_at) VALUES (?, 1, 'prose', ?, ?, 'block', ?, 'old', ?, 'open', 1)",
    );
    const bailu = w.store.entity(r.$b!).id;
    const details = (block: string) => JSON.stringify({ block, property: 'species', written: 'Vitra' });
    raise.run(
      'fi_aaaaaaaaaaaaaaaa',
      `prose:${denied.uid}:x:species:vitra`,
      bailu,
      denied.id,
      details(denied.uid),
    );
    const kept = checkProse(w.store, w.wiki(WIKI).id, [wrong.id]).found[0]!;
    raise.run('fi_bbbbbbbbbbbbbbbb', kept.key, bailu, wrong.id, details(wrong.uid));
    w.db.exec("DELETE FROM wiki_upgrades WHERE name = 'w4d2-prose-owners-rule'");
    const [rep] = runUpgrades(w, [PROSE_OWNERS_RULE]);
    expect(rep!.counts).toMatchObject({ checked: 2, resolved: 1, race: 1 });
    const f = new Findings(w.store);
    expect(f.finding('fi_aaaaaaaaaaaaaaaa').state).toBe('resolved');
    expect(f.finding('fi_bbbbbbbbbbbbbbbb').state).toBe('open');
  });
});
