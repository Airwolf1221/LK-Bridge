/**
 * W7a.4 (ADR 0145, decision 5, gap 1): the owner's retired descriptions, read by the prose check (kind `prose`).
 *
 * The declarations came into `retired_descriptions` with the import; nothing read them until this check, ported from
 * the old inconsistencies engine on the wiki's own tokens: a term said of its subject (attributive, possessive,
 * appositive or predicative), never of someone else, and never through a pronoun. Negated mentions are marked; a
 * retirement statement is skipped on the subject's own page and marked elsewhere.
 */
import { describe, expect, it } from 'vitest';
import { checkProse } from '../../src/wiki/checks/live.js';
import type { BlockContent, Inline } from '../../src/wiki/content.js';
import { importTypedWiki, WIKI } from './helpers.js';
import { AGENT, IMPORT } from './w5a-tools.js';

const t = (text: string): Inline => ({ type: 'text', text });
const m = (entity: string, words: string): Inline => ({ type: 'mention', entity, words });
const p = (...content: Inline[]): BlockContent => ({ type: 'paragraph', content });

function world(o: { linked?: boolean } = {}) {
  const w = importTypedWiki();
  const r = w.edit(WIKI, IMPORT, [
    { op: 'create_entity', ref: '$m', type: 'character', name: 'Mehrana al-Khalid', firstLife: '$m1' },
    { op: 'create_entity', ref: '$z', type: 'character', name: 'Zainab', firstLife: '$z1' },
    { op: 'create_document', ref: '$own', entity: '$m', name: 'Biography' },
    { op: 'create_document', ref: '$other', entity: '$z', name: 'Biography' },
  ]).refs as Record<string, string>;
  const wikiId = w.wiki(WIKI).id;
  w.db
    .prepare(
      `INSERT INTO retired_descriptions (wiki_id, source_id, subject, entity_id, terms, replacement_term, created_at)
       VALUES (?, 'rd_1', 'Mehrana al-Khalid', ?, '["silver-haired", "blue violet"]', 'dark-haired', 0)`,
    )
    .run(wikiId, o.linked === false ? null : w.store.entity(r.$m!).id);
  const put = (doc: string, ...content: Inline[]) =>
    w.store.block(
      w.edit(WIKI, IMPORT, [{ op: 'insert_block', ref: '$x', document: doc, content: p(...content) }]).refs
        .$x!,
    );
  const check = (doc: string, ...content: Inline[]) =>
    checkProse(w.store, wikiId, [put(doc, ...content).id]).found.filter((f) => f.key.includes(':retired:'));
  const M = (words = 'Mehrana') => m(r.$m!, words);
  return { w, r, check, M, own: r.$own!, other: r.$other! };
}

describe('W7a.4 gap 1: a retired description said of its subject', () => {
  it('raises one for each way a description is said of her, naming the replacement', () => {
    const { check, M, other } = world();
    const said = [
      [M(), t(' is silver-haired.')],
      [t('The silver-haired '), M(), t(' rode out.')],
      [M('Mehrana’s'), t(' long, silver-haired look was famous.')],
      [M(), t(', silver-haired and fierce, rode out.')],
      [M(), t(' was said to have blue-violet eyes.')],
      [M('Mehrana’s'), t(' eyes are blue violet.')],
      [M(), t(', whose eyes were blue violet, rode out.')],
    ];
    for (const s of said) {
      const f = check(other, ...s);
      expect(f, JSON.stringify(s)).toHaveLength(1);
      expect(f[0]!.text).toContain('a retired description (now: dark-haired).');
      expect(f[0]!.details).toMatchObject({ how: 'plain', declaration: 'rd_1', replacement: 'dark-haired' });
    }
  });

  it('never for someone else, a pronoun, or another clause', () => {
    const { check, M, r, other } = world();
    for (const s of [
      [m(r.$z!, 'Zainab'), t(' is silver-haired.')],
      [t('She is silver-haired.')],
      [M(), t(' met a silver-haired woman.')],
      [M(), t(' is the daughter of a silver-haired man.')],
      [M(), t(' rode out; the guards were silver-haired.')],
      [M(), t(' saw that the horse was silver-haired.')],
      [t('The silver-haired guards saluted.')],
    ])
      expect(check(other, ...s), JSON.stringify(s)).toEqual([]);
  });

  it('marks a negated mention, and a retirement statement away from her own page', () => {
    const { check, M, own, other } = world();
    const negated = check(other, M('Mehrana’s'), t(' hair is copper, not silver-haired.'));
    expect(negated.map((f) => f.details?.how)).toEqual(['negated']);
    expect(negated[0]!.text).toContain('It is negated');
    const statement = [M(), t(' was originally silver-haired, a design since retired.')] as const;
    expect(check(own, ...statement)).toEqual([]);
    const elsewhere = check(other, ...statement);
    expect(elsewhere.map((f) => f.details?.how)).toEqual(['retirement']);
  });

  it('finds the subject by name where the import could not link the declaration', () => {
    const { check, M, other } = world({ linked: false });
    expect(check(other, M(), t(' is silver-haired.'))).toHaveLength(1);
  });

  it('is raised by a revision and resolved by the one that rewrites the sentence', () => {
    const { w, M, other } = world();
    const r = w.edit(WIKI, AGENT, [
      { op: 'insert_block', ref: '$b', document: other, content: p(M(), t(' is silver-haired.')) },
    ]);
    const open = () =>
      w.db
        .prepare<[], { key: string }>(
          "SELECT key FROM findings WHERE state = 'open' AND kind = 'prose' AND key LIKE '%:retired:%'",
        )
        .all();
    expect(open()).toHaveLength(1);
    w.edit(WIKI, AGENT, [{ op: 'edit_block', block: r.refs.$b!, content: p(M(), t(' is dark-haired.')) }]);
    expect(open()).toEqual([]);
  });
});
