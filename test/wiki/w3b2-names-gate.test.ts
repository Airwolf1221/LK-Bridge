/**
 * W3b.2 (ADR 0117; the owner's trial of W3b, 14 December): the names gate checks only the words a revision adds or
 * changes.
 *
 * - Folding the Devlet's six polity pages in re-points the mentions of them; those blocks' words do not change, so their
 *   unlinked names are not asked about (the trial refused the fold with 42 such names).
 * - Linking one name in the Nuhket Raptor sentence asks about nothing else: the sentence's other names were there
 *   before, and are listed as information ("also unlinked in this block").
 * - A possessive is set aside before a name is looked up ("Mehrana’s", "Scriptorium's").
 */
import { describe, expect, it } from 'vitest';
import type { BlockContent, Inline } from '../../src/wiki/content.js';
import { namesIn, normName } from '../../src/wiki/checks/names.js';
import { checkedWiki, importTypedWiki, WIKI } from './helpers.js';

const t = (text: string): Inline => ({ type: 'text', text });
const m = (entity: string, words: string): Inline => ({ type: 'mention', entity, words });
const p = (...content: Inline[]): BlockContent => ({ type: 'paragraph', content });
const importer = { author: 'importer' };
const agent = { author: 'mcp:claude-desktop/writer' };

const EMPIRE = 'Devlet-i Aliyye-i Mehraniye';
const PAGES = [
  'Census and Territorial Records',
  'Imperial and Eyalet Defence Interface',
  'Treasury and Revenue Office',
  'Divan of Petitions',
  'Office of Succession',
  'Provincial Governance',
];
/** Seven names nobody has linked, in each block that mentions a page: 42 in all, as in the trial. */
const UNLINKED = (i: number) =>
  ` under Sultana Mehrana II counted Shahrastan ${i}, Kel Varrin ${i}, the Uzun Marches ${i}, Qasr Anbar ${i}, Dar al-Tirdad ${i} and Old Hisar ${i}.`;

describe('the names gate checks what changed', () => {
  it('the Devlet fold (six fold_entity operations) applies, asking about none of the unlinked names', () => {
    const w = checkedWiki();
    const ops: unknown[] = [
      { op: 'create_entity', ref: '$e', type: 'polity', name: EMPIRE },
      { op: 'create_document', ref: '$main', entity: '$e', name: 'Polity' },
      { op: 'create_entity', ref: '$c', type: 'character', name: 'Mehrana al-Azraq' },
      { op: 'create_document', ref: '$bio', entity: '$c', name: 'Biography' },
    ];
    PAGES.forEach((name, i) => {
      ops.push(
        { op: 'create_entity', ref: `$p${i}`, type: 'institution', name: `${EMPIRE} ${name}` },
        { op: 'create_document', ref: `$d${i}`, entity: `$p${i}`, name: 'Polity' },
        { op: 'insert_block', document: `$d${i}`, content: p(t(`On the empire’s ${name}.`)) },
        {
          op: 'insert_block',
          ref: `$m${i}`,
          document: '$bio',
          content: p(t('The '), m(`$p${i}`, name), t(UNLINKED(i))),
        },
      );
    });
    // The imported world: prose with names nobody has linked yet (the import writes unchecked).
    const r = w.edit(WIKI, importer, ops).refs;
    const fold = w.edit(
      WIKI,
      agent,
      PAGES.map((_n, i) => ({ op: 'fold_entity', from: r[`$p${i}`], into: r.$e })),
    );
    expect(fold.checked).toBe(true);
    expect(fold.names).toBeUndefined();
    // Re-pointed mentions are not changed prose: nothing to report as unlinked either.
    expect(fold.alsoUnlinked).toBeUndefined();
    const mention = (w.document(r.$bio!).blocks[0]!.content as { content: Inline[] }).content[1]!;
    expect(mention).toMatchObject({ type: 'mention', entity: r.$e, words: PAGES[0] });
    expect(
      w
        .entity(WIKI, r.$e!)
        .documents.map((d) => d.name)
        .sort(),
    ).toEqual([...PAGES, 'Polity'].sort());
  });

  it('the Nuhket edit (one name linked) applies with nothing else to resolve; the others are information', () => {
    const w = importTypedWiki();
    const r = w.edit(WIKI, importer, [
      { op: 'create_entity', ref: '$n', type: 'species', name: 'Nuhket Raptor' },
      { op: 'create_document', ref: '$doc', entity: '$n', name: 'Overview' },
      {
        op: 'insert_block',
        ref: '$b',
        document: '$doc',
        content: p(
          t('Across the Steppe the Nuhket Raptor is hunted by True Dragons, Dragonkin and Wyrmkin.'),
        ),
      },
    ]).refs;
    const e = w.edit(WIKI, agent, [
      {
        op: 'edit_block',
        block: r.$b,
        content: p(
          t('Across the Steppe the '),
          m(r.$n!, 'Nuhket Raptor'),
          t(' is hunted by True Dragons, Dragonkin and Wyrmkin.'),
        ),
      },
    ]);
    expect(e.names).toBeUndefined();
    expect(e.alsoUnlinked).toEqual([
      { block: r.$b, names: ['Steppe', 'True Dragons', 'Dragonkin', 'Wyrmkin'] },
    ]);
    // A name the edit adds is still asked about, and the refusal tells the rest apart.
    expect(() =>
      w.edit(WIKI, agent, [
        {
          op: 'edit_block',
          block: r.$b,
          content: p(
            t('Across the Steppe the '),
            m(r.$n!, 'Nuhket Raptor'),
            t(' is hunted by True Dragons, Dragonkin, Wyrmkin and the Ashen Hunt.'),
          ),
        },
      ]),
    ).toThrow(
      /“Ashen Hunt”.*Not asked \(already in the words before, still unlinked\): also unlinked in b_\w+: “Steppe”, “True Dragons”, “Dragonkin”, “Wyrmkin”/s,
    );
  });

  it('a name moved to another block in the same revision is not asked about', () => {
    const w = checkedWiki();
    const r = w.edit(WIKI, importer, [
      { op: 'create_entity', ref: '$n', type: 'place', name: 'Qadir' },
      { op: 'create_document', ref: '$doc', entity: '$n', name: 'Overview' },
      { op: 'insert_block', ref: '$b', document: '$doc', content: p(t('Its walls faced Kel Varrin.')) },
    ]).refs;
    const moved = w.edit(WIKI, agent, [
      { op: 'delete_block', block: r.$b },
      { op: 'insert_block', document: r.$doc, content: p(t('Its old walls faced Kel Varrin.')) },
    ]);
    expect(moved.names).toBeUndefined();
    expect(moved.alsoUnlinked?.[0]?.names).toEqual(['Kel Varrin']);
  });

  it('sets a possessive aside before looking a name up', () => {
    const hits = namesIn(
      p(t('She read Mehrana’s letters in the Scriptorium’s hall and the Sultans’ annals.')),
      {
        inDictionary: () => false,
      },
    );
    expect(hits.map((h) => h.name)).toEqual(['Mehrana', 'Scriptorium', 'Sultans']);
    expect(hits[0]!.norm).toBe(normName('Mehrana'));

    const w = checkedWiki();
    const r = w.edit(WIKI, importer, [
      { op: 'create_entity', ref: '$m', type: 'character', name: 'Mehrana' },
      { op: 'create_document', ref: '$doc', entity: '$m', name: 'Biography' },
      { op: 'insert_block', ref: '$b', document: '$doc', content: p(t('Kept in the Scriptorium’s vault.')) },
    ]).refs;
    // Mehrana's is Mehrana (linked, its words kept); Scriptorium's was there before.
    const e = w.edit(WIKI, agent, [
      { op: 'edit_block', block: r.$b, content: p(t('Kept in the Scriptorium’s vault by Mehrana’s order.')) },
      { op: 'resolve_name', name: 'Mehrana', entity: r.$m },
    ]);
    expect(e.alsoUnlinked).toEqual([{ block: r.$b, names: ['Scriptorium'] }]);
    const content = (w.store.block(r.$b!).content && JSON.parse(w.store.block(r.$b!).content)) as {
      content: Inline[];
    };
    expect(content.content).toContainEqual({ type: 'mention', entity: r.$m, words: 'Mehrana' });
  });
});
