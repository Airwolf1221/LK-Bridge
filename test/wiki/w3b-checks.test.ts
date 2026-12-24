/**
 * W3b (ADR 0114; W3 part 7): the live checks. Integrity refuses; life spans, prose against facts and deductions are
 * findings: a revision with one stays applied, one with none is verified, and a finding closes when a later revision
 * resolves it (its revision then verified) or the owner dismisses it (remembered: never raised again).
 */
import { describe, expect, it } from 'vitest';
import type { BlockContent, Inline } from '../../src/wiki/content.js';
import { cleanTextDate } from '../../src/wiki/written-dates.js';
import { Findings } from '../../src/wiki/checks/findings.js';
import type { WikiService } from '../../src/wiki/service.js';
import { checkedWiki, WIKI } from './helpers.js';

const t = (text: string): Inline => ({ type: 'text', text });
const m = (entity: string, words: string): Inline => ({ type: 'mention', entity, words });
const p = (...content: Inline[]): BlockContent => ({ type: 'paragraph', content });
const AUTHOR = { author: 'mcp:Claude desktop/writer' };

/** Soraya (Khayali, formerly Rangawan; born 5A 800, died 5A 850), Zayn (Menkheti), a court, a document. */
function world() {
  const w = checkedWiki();
  const d = (text: string) => cleanTextDate(w.calendar(WIKI), text)!;
  const r = w.edit(WIKI, AUTHOR, [
    {
      op: 'create_entity',
      ref: '$s',
      type: 'character',
      name: 'Soraya Rangawan',
      firstLife: '$s1',
      nameStart: d('Kumikas 3rd, 5A 800'),
    },
    { op: 'rename_entity', entity: '$s', name: 'Soraya bint al-Noor', start: d('5A 830') },
    {
      op: 'set_fact',
      ref: '$born',
      subject: '$s1',
      property: 'born',
      value: { date: d('Kumikas 3rd, 5A 800') },
    },
    {
      op: 'set_fact',
      ref: '$died',
      subject: '$s1',
      property: 'died',
      value: { date: d('Kumikas 3rd, 5A 850') },
    },
    { op: 'set_fact', subject: '$s1', property: 'culture', value: { text: 'Rangawan' }, end: d('5A 830') },
    {
      op: 'set_fact',
      ref: '$cult',
      subject: '$s1',
      property: 'culture',
      value: { text: 'Khayali' },
      start: d('5A 830'),
    },
    { op: 'create_entity', ref: '$z', type: 'character', name: 'Zayn al-Mulk', firstLife: '$z1' },
    { op: 'set_fact', subject: '$z1', property: 'culture', value: { text: 'Menkheti' } },
    { op: 'create_document', ref: '$doc', entity: '$s', name: 'Biography' },
    {
      op: 'insert_block',
      ref: '$b0',
      document: '$doc',
      content: p(m('$s', 'Soraya'), t(' kept a quiet house.')),
    },
    // The test world's vocabulary and places are not entities here (remembered, so the names check never asks).
    ...['Menkheti', 'Rangawan', 'Khayali', 'Qadir'].map((name) => ({
      op: 'resolve_name',
      name,
      notEntity: 'not an entity in this test world',
    })),
  ]);
  return { w, d, r: r.refs as Record<string, string>, first: r };
}

const state = (w: WikiService, rev: string) => w.revisions.revision(rev).state;

describe('the live checks', () => {
  it('a revision with nothing to find is verified', () => {
    const { first, w } = world();
    expect(first.checked).toBe(true);
    expect(first.findings).toEqual([]);
    expect(state(w, first.revision)).toBe('verified');
  });

  describe('a. integrity (refuses)', () => {
    it('refuses retracting a fact a passage still shows, naming the block; nothing applies', () => {
      const { w, r } = world();
      w.edit(WIKI, AUTHOR, [
        {
          op: 'insert_block',
          ref: '$b',
          document: r.$doc!,
          content: p(m(r.$s!, 'Soraya'), t(' was '), { type: 'fact', fact: r.$cult! }, t('.')),
        },
      ]);
      expect(() => w.edit(WIKI, AUTHOR, [{ op: 'retract_fact', fact: r.$cult! }])).toThrow(
        /integrity check refused this revision; nothing was applied\. fact f_\w+ is deleted by this revision, but block b_\w+ still refers to it \(factref\)/,
      );
      expect(w.store.fact(r.$cult!).deleted).toBe(0);
      // The refused revision is abandoned, with no changes of its own.
      const refused = w.revisions.revision(first(w));
      expect(refused.state).toBe('abandoned');
      expect(w.db.prepare('SELECT COUNT(*) AS n FROM changes WHERE revision_id = ?').get(refused.id)).toEqual(
        { n: 0 },
      );
    });

    it('refuses a new mention of an entity merged away, naming the one it was merged into', () => {
      const { w, r } = world();
      const dup = w.edit(WIKI, AUTHOR, [
        { op: 'create_entity', ref: '$x', type: 'character', name: 'Zayn of the Court', distinct: true },
      ]).refs.$x!;
      w.edit(WIKI, AUTHOR, [{ op: 'merge_entities', from: dup, into: r.$z! }]);
      expect(() =>
        w.edit(WIKI, AUTHOR, [
          { op: 'insert_block', document: r.$doc!, content: p(m(dup, 'Zayn'), t(' came too.')) },
        ]),
      ).toThrow(
        /refers to Zayn of the Court \(e_\w+\), which was merged into Zayn al-Mulk \(e_\w+\): refer to that instead/,
      );
    });
  });

  describe('b. life spans', () => {
    it('finds a fact dated after a death (certainly) and one possibly after it; a later revision resolves both', () => {
      const { w, d, r } = world();
      const late = w.edit(WIKI, AUTHOR, [
        {
          op: 'set_fact',
          ref: '$res',
          subject: r.$s1!,
          property: 'title',
          value: { text: 'Vizier' },
          start: d('5A 860'),
        },
        {
          op: 'set_fact',
          ref: '$res2',
          subject: r.$s1!,
          property: 'title',
          value: { text: 'Envoy' },
          start: d('5A 850'),
        },
      ]);
      expect(state(w, late.revision)).toBe('applied');
      expect(late.findings!.map((f) => f.text)).toEqual([
        expect.stringMatching(
          /^Soraya bint al-Noor’s title \(from 5A 860\) begins certainly after death \(Kumikas 3(rd)?, 5A 850\)\./,
        ),
        expect.stringMatching(/^Soraya bint al-Noor’s title \(from 5A 850\) begins possibly after death/),
      ]);
      // She lived longer: both resolve, and the revision that raised them is verified.
      const fix = w.edit(WIKI, AUTHOR, [{ op: 'set_fact', fact: r.$died!, value: { date: d('5A 900') } }]);
      expect(fix.resolved!.map((f) => f.kind)).toEqual(['lifespan', 'lifespan']);
      expect(state(w, late.revision)).toBe('verified');
      expect(state(w, fix.revision)).toBe('verified');
    });

    it('finds an event a person takes part in before their birth, and says unresolved when the bound is an open question', () => {
      const { w, d, r } = world();
      const ev = w.edit(WIKI, AUTHOR, [
        { op: 'create_entity', ref: '$e', type: 'event', name: 'The Siege of Qadir' },
        { op: 'set_fact', subject: '$e', property: 'date', value: { date: d('5A 780') } },
        { op: 'set_fact', subject: '$e', property: 'participant', value: { entity: r.$s1! } },
      ]);
      expect(ev.findings![0]!.text).toMatch(
        /takes part in The Siege of Qadir \(5A 780\), certainly before .*birth/,
      );
      // Her birth becomes an open question: the finding stays, unresolved, never invented certainty.
      const q = w.edit(WIKI, AUTHOR, [
        { op: 'open_question', ref: '$q', text: 'When was Soraya born?' },
        { op: 'set_fact', fact: r.$born!, status: 'unresolved', question: '$q' },
      ]);
      expect(q.findings![0]).toMatchObject({ kind: 'lifespan', again: true });
      const f = new Findings(w.store).finding(ev.findings![0]!.uid);
      expect(f.state).toBe('open');
    });

    it('finds an institution’s fact dated after its dissolution', () => {
      const { w, d } = world();
      const r = w.edit(WIKI, AUTHOR, [
        { op: 'create_entity', ref: '$i', type: 'institution', name: 'The Tide Archive' },
        { op: 'create_entity', ref: '$a', type: 'event', name: 'The Archive founded' },
        { op: 'set_fact', subject: '$a', property: 'date', value: { date: d('5A 100') } },
        {
          op: 'set_fact',
          subject: '$a',
          property: 'participant',
          role: 'established',
          value: { entity: '$i' },
        },
        { op: 'create_entity', ref: '$b', type: 'event', name: 'The Archive closed' },
        { op: 'set_fact', subject: '$b', property: 'date', value: { date: d('5A 200') } },
        {
          op: 'set_fact',
          subject: '$b',
          property: 'participant',
          role: 'dissolved',
          value: { entity: '$i' },
        },
        { op: 'create_entity', ref: '$pl', type: 'place', name: 'Qadir' },
        { op: 'set_fact', subject: '$i', property: 'seat', value: { entity: '$pl' }, start: d('5A 250') },
      ]);
      expect(r.findings!.map((f) => f.text)).toEqual([
        expect.stringMatching(
          /^The Tide Archive’s seat \(from 5A 250\) begins certainly after dissolution \(5A 200\)/,
        ),
      ]);
    });
  });

  describe('c. prose against facts', () => {
    it('finds “Soraya Menkheti (formerly Rangawan)” against Soraya’s Khayali, quoting the sentence and the fact', () => {
      const { w, r } = world();
      const e = w.edit(WIKI, AUTHOR, [
        {
          op: 'insert_block',
          document: r.$doc!,
          content: p(m(r.$s!, 'Soraya'), t(' Menkheti (formerly Rangawan) came to court in the spring.')),
        },
      ]);
      expect(e.findings).toHaveLength(1);
      expect(e.findings![0]!.text).toMatch(
        /^“Soraya Menkheti \(formerly Rangawan\) came to court in the spring\.” calls Soraya bint al-Noor Menkheti, but Soraya bint al-Noor’s naming culture is Rangawan or Khayali \(f_\w+, f_\w+\)\. If the sentence is right, leave it and say so: tell the owner it stands \(only the owner dismisses this finding\)\.$/,
      );
      expect(state(w, e.revision)).toBe('applied');
    });

    it('high precision: the value beside someone it fits, a hedge, a former value, or a name others share is no finding', () => {
      const { w, r } = world();
      const e = w.edit(WIKI, AUTHOR, [
        {
          op: 'insert_block',
          document: r.$doc!,
          content: p(
            m(r.$s!, 'Soraya'),
            t(' met '),
            m(r.$z!, 'Zayn'),
            t(', a Menkheti noble. '),
            t('Soraya kept her Menkheti heritage quietly. '),
            m(r.$s!, 'Soraya'),
            t(' the Rangawan girl grew up by the sea.'),
          ),
        },
      ]);
      expect(e.findings).toEqual([]);
      expect(state(w, e.revision)).toBe('verified');
    });

    it('finds a name the entity did not hold at a date the sentence gives, citing its life’s name too (TOOL-3)', () => {
      const { w, r } = world();
      const e = w.edit(WIKI, AUTHOR, [
        {
          op: 'insert_block',
          document: r.$doc!,
          content: p(t('In 5A 810 she was known as '), m(r.$s!, 'Soraya bint al-Noor'), t('.')),
        },
      ]);
      expect(e.findings!.map((f) => f.text)).toEqual([
        expect.stringMatching(
          /says Soraya bint al-Noor was called “Soraya bint al-Noor” in 5A 810, a name not held then \(f_\w+, f_\w+\); then the name was “Soraya Rangawan”\. If the sentence is right, leave it and say so: tell the owner it stands \(only the owner dismisses this finding\)\.$/,
        ),
      ]);
    });

    it('closes when the block is put right; a dismissed finding is never raised again', () => {
      const { w, r } = world();
      const bad = p(m(r.$s!, 'Soraya'), t(' Menkheti came to court.'));
      const e = w.edit(WIKI, AUTHOR, [{ op: 'insert_block', ref: '$b', document: r.$doc!, content: bad }]);
      const b = e.refs.$b!;
      const fixed = w.edit(WIKI, AUTHOR, [
        { op: 'edit_block', block: b, content: p(m(r.$s!, 'Soraya'), t(' Khayali came to court.')) },
      ]);
      expect(fixed.resolved!.map((f) => f.uid)).toEqual([e.findings![0]!.uid]);
      expect(state(w, e.revision)).toBe('verified');
      const again = w.edit(WIKI, AUTHOR, [{ op: 'edit_block', block: b, content: bad }]);
      expect(again.findings).toHaveLength(1);
      const findings = new Findings(w.store);
      findings.dismiss(w.wiki(WIKI).id, again.findings![0]!.uid, 'a nickname at court');
      expect(state(w, again.revision)).toBe('verified');
      // The same words again: not raised (remembered), so the revision is verified.
      w.edit(WIKI, AUTHOR, [{ op: 'edit_block', block: b, content: p(t('x')) }]);
      const back = w.edit(WIKI, AUTHOR, [{ op: 'edit_block', block: b, content: bad }]);
      expect(back.findings).toEqual([]);
      expect(state(w, back.revision)).toBe('verified');
    });
  });

  describe('d. deductions', () => {
    it('finds a necessary deduction whose source changed, and the passage showing it; setting it again resolves both', () => {
      const { w, r, d } = world();
      const set = w.edit(WIKI, AUTHOR, [
        {
          op: 'set_fact',
          ref: '$ded',
          subject: r.$s1!,
          property: 'title',
          value: { text: 'Lady of the Khayali' },
          status: 'deduction',
          sources: [r.$cult!],
          start: d('5A 831'),
        },
        {
          op: 'insert_block',
          ref: '$bp',
          document: r.$doc!,
          content: p(t('Her style: '), { type: 'fact', fact: '$ded' }, t('.')),
        },
      ]);
      const change = w.edit(WIKI, AUTHOR, [
        { op: 'set_fact', fact: r.$cult!, value: { text: 'Khayali of the coast' } },
      ]);
      expect(change.stale).toBe(1);
      expect(change.findings!.map((f) => f.text)).toEqual([
        expect.stringMatching(
          /^Soraya bint al-Noor’s title \(Lady of the Khayali\) is a necessary deduction \(f_\w+\) from f_\w+, and one of those has changed since/,
        ),
        expect.stringMatching(
          /^Block b_\w+ shows Soraya bint al-Noor’s title \(Lady of the Khayali\), a necessary deduction whose sources have changed/,
        ),
      ]);
      const again = w.edit(WIKI, AUTHOR, [
        { op: 'set_fact', fact: set.refs.$ded!, value: { text: 'Lady of the Khayali coast' } },
      ]);
      expect(again.resolved).toHaveLength(2);
      expect(state(w, change.revision)).toBe('verified');
    });
  });

  it('lists findings by entity (any name), kind and revision, open by default (wiki_findings)', () => {
    const { w, r } = world();
    const e = w.edit(WIKI, AUTHOR, [
      {
        op: 'insert_block',
        document: r.$doc!,
        content: p(m(r.$s!, 'Soraya'), t(' Menkheti came to court.')),
      },
    ]);
    const byName = w.findings(WIKI, { entity: 'Soraya Rangawan' });
    expect(byName.total).toBe(1);
    expect(byName.findings[0]).toMatchObject({
      kind: 'prose',
      state: 'open',
      entityName: 'Soraya bint al-Noor',
      raisedBy: e.revision,
      item: { kind: 'block' },
    });
    expect(w.findings(WIKI, { revision: e.revision }).total).toBe(1);
    expect(w.findings(WIKI, { kind: 'lifespan' }).total).toBe(0);
    expect(w.findings(WIKI, { entity: r.$z! }).total).toBe(0);
    w.dismissFinding(WIKI, byName.findings[0]!.finding, 'a nickname');
    expect(w.findings(WIKI).total).toBe(0);
    expect(w.findings(WIKI, { state: 'dismissed' }).findings[0]).toMatchObject({ reason: 'a nickname' });
    expect(w.reviewPage(WIKI).revisions.find((x) => x.revision === e.revision)!.findings).toEqual([
      expect.objectContaining({ state: 'dismissed' }),
    ]);
  });

  it('a preview shows the findings and keeps none of them', () => {
    const { w, r } = world();
    const rev = w.openRevision(WIKI, AUTHOR);
    w.addOperations(rev, [
      { op: 'insert_block', document: r.$doc!, content: p(m(r.$s!, 'Soraya'), t(' Menkheti came.')) },
    ]);
    const pv = w.previewInWords(rev);
    expect(pv.result.findings).toHaveLength(1);
    expect(new Findings(w.store).list(w.wiki(WIKI).id).total).toBe(0);
  });
});

/** The newest revision's uid. */
function first(w: WikiService): string {
  return w.db.prepare<[], { uid: string }>('SELECT uid FROM revisions ORDER BY id DESC LIMIT 1').get()!.uid;
}
