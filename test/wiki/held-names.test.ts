/**
 * ADR 0114, amended in W4c (the held names): “a name not held then” counts as held a name, alias, given name or surname
 * held at the date, or a whole-word part of a name held then, possessives aside; it flags only words equal to a name
 * held at another time and matching nothing held at the date. At start, the open findings of that kind are checked
 * again under the rule and those no longer found are resolved (not dismissed).
 */
import { describe, expect, it } from 'vitest';
import type { BlockContent, Inline } from '../../src/wiki/content.js';
import { cleanTextDate } from '../../src/wiki/written-dates.js';
import { Findings } from '../../src/wiki/checks/findings.js';
import { HELD_NAMES_REASON, recheckHeldNames } from '../../src/wiki/checks/held-names.js';
import { createWikiRuntime } from '../../src/wiki/runtime.js';
import { importTypedWiki, WIKI } from './helpers.js';

const t = (text: string): Inline => ({ type: 'text', text });
const m = (entity: string, words: string): Inline => ({ type: 'mention', entity, words });
const p = (...content: Inline[]): BlockContent => ({ type: 'paragraph', content });
const AUTHOR = { author: 'mcp:Claude desktop/writer' };

/**
 * Bailu: born Alvina (3A 20), named Bailu from 3A 67, Yue Bailu from 3A 90; her given name Bailu from 3A 67 with no
 * end. Mehrana al-Khalid, named so throughout.
 */
function world(o: { givenName?: boolean } = {}) {
  const w = importTypedWiki();
  const d = (text: string) => cleanTextDate(w.calendar(WIKI), text)!;
  const r = w.edit(WIKI, AUTHOR, [
    {
      op: 'create_entity',
      ref: '$b',
      type: 'character',
      name: 'Alvina',
      firstLife: '$b1',
      nameStart: d('3A 20'),
    },
    // The person and her life renamed together.
    ...(['$b', '$b1'] as const).flatMap((entity) => [
      { op: 'rename_entity' as const, entity, name: 'Bailu', start: d('3A 67') },
      { op: 'rename_entity' as const, entity, name: 'Yue Bailu', start: d('3A 90') },
    ]),
    ...(o.givenName === false
      ? []
      : [
          {
            op: 'set_fact' as const,
            subject: '$b1',
            property: 'given_name',
            value: { text: 'Bailu' },
            start: d('3A 67'),
          },
        ]),
    { op: 'create_entity', ref: '$mk', type: 'character', name: 'Mehrana al-Khalid' },
    { op: 'create_document', ref: '$doc', entity: '$b', name: 'Biography' },
    ...['Qadir'].map((name) => ({ op: 'resolve_name' as const, name, notEntity: 'a test place' })),
  ]);
  return { w, d, r: r.refs as Record<string, string> };
}

/** The finding texts a sentence raises. */
function flags(w: ReturnType<typeof world>['w'], doc: string, content: BlockContent): string[] {
  const e = w.edit(WIKI, AUTHOR, [{ op: 'insert_block', document: doc, content }]);
  return (e.findings ?? []).map((f) => f.text);
}

describe('a name not held then (ADR 0114, amended: the held names)', () => {
  it('“Bailu” and “Yue” in 3A 91 are not flagged: her given name, and parts of the name she held', () => {
    const { w, r } = world();
    expect(flags(w, r.$doc!, p(t('In 3A 91 '), m(r.$b!, 'Bailu'), t(' sailed for Qadir.')))).toEqual([]);
    expect(flags(w, r.$doc!, p(t('In 3A 91 '), m(r.$b!, 'Yue'), t(' sailed for Qadir.')))).toEqual([]);
    expect(flags(w, r.$doc!, p(t('In 3A 91 '), m(r.$b!, 'Bailu’s'), t(' ship sailed for Qadir.')))).toEqual(
      [],
    );
  });

  it('a whole-word part of the name held then is enough, with no given name', () => {
    const { w, r } = world({ givenName: false });
    expect(flags(w, r.$doc!, p(t('In 3A 91 '), m(r.$b!, 'Bailu'), t(' sailed for Qadir.')))).toEqual([]);
    expect(flags(w, r.$doc!, p(t('In 3A 91 '), m(r.$mk!, 'Mehrana'), t(' sailed for Qadir.')))).toEqual([]);
  });

  it('“Alvina” in 3A 91 is still caught', () => {
    const { w, r } = world();
    expect(flags(w, r.$doc!, p(t('In 3A 91 she was known as '), m(r.$b!, 'Alvina'), t('.')))).toEqual([
      expect.stringMatching(
        /says Yue Bailu was called “Alvina” in 3A 91, a name not held then \(f_\w+, f_\w+\); then the name was “Yue Bailu”\. If the sentence is right, leave it and say so: tell the owner it stands \(only the owner dismisses this finding\)\.$/,
      ),
    ]);
  });

  it('“Bailu” in 3A 30, before she took the name, is flagged', () => {
    const { w, r } = world();
    expect(flags(w, r.$doc!, p(t('In 3A 30 she was called '), m(r.$b!, 'Bailu'), t('.')))).toEqual([
      expect.stringMatching(
        /says Yue Bailu was called “Bailu” in 3A 30, a name not held then \(f_\w+, f_\w+\); then the name was “Alvina”\. If the sentence is right, leave it and say so: tell the owner it stands \(only the owner dismisses this finding\)\.$/,
      ),
    ]);
  });
});

describe('the recheck at start', () => {
  it('resolves (never dismisses) the open findings the rule no longer finds, and leaves the rest open', () => {
    const { w, r } = world();
    const e = w.edit(WIKI, AUTHOR, [
      {
        op: 'insert_block',
        ref: '$ok',
        document: r.$doc!,
        content: p(t('In 3A 91 '), m(r.$b!, 'Bailu'), t(' sailed for Qadir.')),
      },
      {
        op: 'insert_block',
        ref: '$bad',
        document: r.$doc!,
        content: p(t('In 3A 91 she was known as '), m(r.$b!, 'Alvina'), t('.')),
      },
    ]);
    const wikiId = w.wiki(WIKI).id;
    const entity = w.store.entity(r.$b!).uid;
    const ok = w.store.block(e.refs.$ok!);
    // What the old rule raised on the first sentence (its key as the check makes it).
    const findings = new Findings(w.store);
    const old = findings.reconcile(wikiId, null, { kinds: [], items: new Set() }, [
      {
        kind: 'prose',
        key: `prose:${ok.uid}:${entity}:name:bailu:3A 91`,
        entity: w.store.entity(r.$b!).id,
        item: { kind: 'block', id: ok.id },
        text: '“In 3A 91 Bailu sailed for Qadir.” calls Yue Bailu “Bailu” in 3A 91, a name not held then.',
      },
    ]).raised[0]!;
    const stillBad = e.findings!.find((f) => /“Alvina”/.test(f.text))!;
    const before = w.db.prepare('SELECT COUNT(*) AS n FROM finding_dismissals').get() as { n: number };

    const done = recheckHeldNames(w.store);
    expect(done.checked).toBe(2);
    expect(done.resolved.map((f) => f.uid)).toEqual([old.uid]);
    expect(findings.finding(old.uid)).toMatchObject({ state: 'resolved', reason: HELD_NAMES_REASON });
    expect(findings.finding(stillBad.uid).state).toBe('open');
    expect(w.db.prepare('SELECT COUNT(*) AS n FROM finding_dismissals').get()).toEqual(before);
    // Once current, it finds nothing more to do.
    expect(recheckHeldNames(w.store)).toEqual({ checked: 1, resolved: [] });
  });
});

describe('at start', () => {
  it('the runtime checks the open findings again when the live wiki is attached, and logs the count', () => {
    const { w, r } = world();
    const e = w.edit(WIKI, AUTHOR, [
      {
        op: 'insert_block',
        ref: '$ok',
        document: r.$doc!,
        content: p(t('In 3A 91 '), m(r.$b!, 'Bailu'), t(' sailed for Qadir.')),
      },
    ]);
    const ok = w.store.block(e.refs.$ok!);
    const findings = new Findings(w.store);
    const old = findings.reconcile(w.wiki(WIKI).id, null, { kinds: [], items: new Set() }, [
      {
        kind: 'prose',
        key: `prose:${ok.uid}:${w.store.entity(r.$b!).uid}:name:bailu:3A 91`,
        entity: w.store.entity(r.$b!).id,
        item: { kind: 'block', id: ok.id },
        text: 'the old rule’s finding',
      },
    ]).raised[0]!;
    // W4d.2 (ADR 0129), W5a (ADR 0133), W4g (ADR 0136) and W4h (ADR 0147): the prose rule upgrades, once, would recheck this finding first; here they
    // have already run, so the check made at every start is the one that resolves it.
    for (const name of [
      'w4d2-prose-owners-rule',
      'w5a-prose-feedback-rule',
      'w4g-prose-naming-rule',
      'w4h-checks-recheck',
    ])
      w.db.prepare("INSERT INTO wiki_upgrades (name, applied_at, report) VALUES (?, 0, '{}')").run(name);
    const logged: object[] = [];
    const rt = createWikiRuntime({
      mode: 'primary',
      log: { info: (o) => logged.push(o), warn: (o) => logged.push(o) },
    });
    rt.attach(w);
    expect(findings.finding(old.uid).state).toBe('resolved');
    expect(logged).toContainEqual({ checked: 1, resolved: 1 });
  });
});
