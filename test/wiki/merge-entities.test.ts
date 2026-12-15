/**
 * W3a (ADR 0113; design 5D): rehoming a document and merging entities, on the backlog's own shapes, and reverting each.
 *
 * - Salahad Desert split out of Salahad as a place: a new entity and the rehome in one revision; the document keeps its
 *   uid and its facts go with it.
 * - Devlet-i Aliyye-i Mehraniye's six pages merged in as documents: names clash and are told apart, mentions keep their
 *   words, the old addresses and names still lead to the empire.
 * - “Canthan Culture - Foundations & Identity” merged into Canthan: a duplicate fact collapses, a conflicting single
 *   value is contested, tags, links and question scope follow, and the merge reverts with a later edit merged three ways.
 */
import { describe, expect, it } from 'vitest';
import type { BlockContent, Inline } from '../../src/wiki/content.js';
import type { WikiService } from '../../src/wiki/service.js';
import { freshWiki, WIKI } from './helpers.js';

const t = (text: string): Inline => ({ type: 'text', text });
const p = (...content: Inline[]): BlockContent => ({ type: 'paragraph', content });
const m = (entity: string, words: string): Inline => ({ type: 'mention', entity, words });
const owner = { author: 'owner' };
const agent = { author: 'mcp:claude-desktop/writer' };

const docsOf = (w: WikiService, ref: string) =>
  w
    .entity(WIKI, ref)
    .documents.map((d) => d.name)
    .sort();
const blockText = (w: WikiService, uid: string) => w.store.block(uid).text;

describe('rehoming a document', () => {
  it('splits Salahad Desert out of Salahad as a place, its facts going with it, and reverts', () => {
    const w = freshWiki();
    const r = w.edit(WIKI, owner, [
      { op: 'create_entity', ref: '$s', type: 'polity', name: 'Salahad' },
      { op: 'create_entity', ref: '$a', type: 'place', name: 'Ardhan' },
      { op: 'create_document', ref: '$ov', entity: '$s', name: 'Overview' },
      { op: 'create_document', ref: '$de', entity: '$s', name: 'The Desert', scope: ['contained_in'] },
      { op: 'insert_block', ref: '$b', document: '$de', content: p(t('Sand and salt flats.')) },
      {
        op: 'set_fact',
        ref: '$in',
        subject: '$s',
        property: 'contained_in',
        value: { entity: '$a' },
        document: '$de',
      },
    ]).refs;
    const split = w.edit(WIKI, agent, [
      { op: 'create_entity', ref: '$d', type: 'place', name: 'Salahad Desert' },
      { op: 'rehome_document', document: r.$de, to: '$d', facts: 'move' },
    ]);
    const desert = split.refs.$d!;
    expect(w.document(r.$de!)).toMatchObject({ uid: r.$de, entity: desert, name: 'The Desert' });
    expect(w.store.fact(r.$in!).subject_id).toBe(w.store.entity(desert).id);
    expect(docsOf(w, 'Salahad')).toEqual(['Overview']);
    expect(w.revisionInWords(split.revision).changes.join('\n')).toMatch(
      /moves document “The Desert” from Salahad to Salahad Desert/,
    );

    w.revert(WIKI, split.revision, owner);
    expect(w.document(r.$de!).entity).toBe(r.$s);
    expect(w.store.fact(r.$in!).subject_id).toBe(w.store.entity(r.$s!).id);
    expect(w.store.entity(desert).deleted).toBe(1);
    expect(blockText(w, r.$b!)).toBe('Sand and salt flats.');
  });

  it('keeps the facts with the entity they describe when asked', () => {
    const w = freshWiki();
    const r = w.edit(WIKI, owner, [
      { op: 'create_entity', ref: '$s', type: 'polity', name: 'Salahad' },
      { op: 'create_entity', ref: '$a', type: 'place', name: 'Ardhan' },
      { op: 'create_entity', ref: '$d', type: 'place', name: 'Salahad Desert' },
      { op: 'create_document', ref: '$de', entity: '$s', name: 'The Desert' },
      {
        op: 'set_fact',
        ref: '$in',
        subject: '$s',
        property: 'contained_in',
        value: { entity: '$a' },
        document: '$de',
      },
    ]).refs;
    w.edit(WIKI, agent, [{ op: 'rehome_document', document: r.$de, to: r.$d, facts: 'keep' }]);
    const f = w.store.fact(r.$in!);
    expect(f.subject_id).toBe(w.store.entity(r.$s!).id);
    expect(f.document_id).toBeNull();
  });
});

describe('merging entities', () => {
  function mehraniye() {
    const w = freshWiki();
    const pages = ['Military', 'Economy', 'Court', 'Provinces', 'Religion', 'History'];
    const ops: unknown[] = [
      { op: 'create_entity', ref: '$e', type: 'polity', name: 'Devlet-i Aliyye-i Mehraniye' },
      { op: 'create_document', ref: '$main', entity: '$e', name: 'Overview' },
      { op: 'create_entity', ref: '$c', type: 'character', name: 'Mehrana al-Azraq' },
      { op: 'create_document', ref: '$bio', entity: '$c', name: 'Biography' },
    ];
    pages.forEach((name, i) => {
      ops.push(
        { op: 'create_entity', ref: `$p${i}`, type: 'polity', name: `Devlet-i Aliyye-i Mehraniye - ${name}` },
        { op: 'create_document', ref: `$d${i}`, entity: `$p${i}`, name: 'Overview' },
        {
          op: 'insert_block',
          ref: `$b${i}`,
          document: `$d${i}`,
          content: p(t(`On the empire’s ${name.toLowerCase()}.`)),
        },
        {
          op: 'insert_block',
          ref: `$m${i}`,
          document: '$bio',
          content: p(t('See '), m(`$p${i}`, `her ${name.toLowerCase()}`), t('.')),
        },
      );
    });
    const r = w.edit(WIKI, owner, ops).refs;
    return { w, r, pages };
  }

  it('merges Devlet-i Aliyye-i Mehraniye’s six pages in as documents; old addresses and names still lead to it; reverts', () => {
    const { w, r, pages } = mehraniye();
    const merges = pages.map((_n, i) =>
      w.edit(WIKI, agent, [{ op: 'merge_entities', from: r[`$p${i}`], into: r.$e }]),
    );
    const docs = docsOf(w, r.$e!);
    expect(docs).toHaveLength(7);
    expect(docs).toContain('Overview (from Devlet-i Aliyye-i Mehraniye - Military)');
    // Mentions point at the empire, their words kept.
    const mention = (w.document(r.$bio!).blocks[0]!.content as { content: Inline[] }).content[1] as Extract<
      Inline,
      { type: 'mention' }
    >;
    expect(mention).toMatchObject({ entity: r.$e, words: 'her military' });
    // The old pages redirect: by uid, by address, and by name.
    expect(w.entity(WIKI, r.$p0!).uid).toBe(r.$e);
    expect(w.entity(WIKI, 'devlet-i-aliyye-i-mehraniye-military').uid).toBe(r.$e);
    expect(w.resolveMention(WIKI, 'Devlet-i Aliyye-i Mehraniye - Economy')).toBe(r.$e);
    expect(w.entity(WIKI, r.$e!).name).toBe('Devlet-i Aliyye-i Mehraniye');
    // Lists leave the redirects out.
    expect(
      w.db.prepare("SELECT COUNT(*) AS n FROM entities WHERE type_key = 'polity' AND deleted = 0").get(),
    ).toEqual({ n: 1 });

    for (const mg of [...merges].reverse()) w.revert(WIKI, mg.revision, owner);
    expect(docsOf(w, r.$e!)).toEqual(['Overview']);
    expect(docsOf(w, r.$p3!)).toEqual(['Overview']);
    expect(w.entity(WIKI, r.$p3!).uid).toBe(r.$p3);
    expect(w.resolveMention(WIKI, 'Devlet-i Aliyye-i Mehraniye - Provinces')).toBe(r.$p3);
    const back = (w.document(r.$bio!).blocks[3]!.content as { content: Inline[] }).content[1];
    expect(back).toMatchObject({ entity: r.$p3, words: 'her provinces' });
  });

  function canthan() {
    const w = freshWiki();
    w.defineType(
      WIKI,
      'culture',
      {
        label: 'Culture',
        fields: [
          { key: 'language', label: 'Language', value: 'text' },
          { key: 'homeland', label: 'Homeland', value: 'entity', single: true },
        ],
      },
      { approved: true },
    );
    const r = w.edit(WIKI, owner, [
      { op: 'create_entity', ref: '$c', type: 'culture', name: 'Canthan' },
      { op: 'create_entity', ref: '$f', type: 'culture', name: 'Canthan Culture - Foundations & Identity' },
      { op: 'create_entity', ref: '$h1', type: 'place', name: 'Cantha' },
      { op: 'create_entity', ref: '$h2', type: 'place', name: 'Old Cantha' },
      { op: 'create_entity', ref: '$x', type: 'character', name: 'Ren Daiyu', firstLife: '$x1' },
      { op: 'create_document', ref: '$cd', entity: '$c', name: 'Overview' },
      { op: 'create_document', ref: '$fd', entity: '$f', name: 'Foundations' },
      {
        op: 'insert_block',
        ref: '$fb',
        document: '$fd',
        content: p(t('The Canthan way rests on three pillars of old.')),
      },
      { op: 'set_fact', ref: '$l1', subject: '$c', property: 'language', value: { text: 'Canthan' } },
      { op: 'set_fact', ref: '$l2', subject: '$f', property: 'language', value: { text: 'Canthan' } },
      { op: 'set_fact', ref: '$hc', subject: '$c', property: 'homeland', value: { entity: '$h1' } },
      { op: 'set_fact', ref: '$hf', subject: '$f', property: 'homeland', value: { entity: '$h2' } },
      { op: 'set_fact', subject: '$x1', property: 'culture', value: { text: 'Canthan' } },
      { op: 'create_document', ref: '$xd', entity: '$x', name: 'Biography' },
      {
        op: 'insert_block',
        ref: '$xb',
        document: '$xd',
        content: p(t('Raised in '), m('$f', 'the Canthan tradition'), t('.')),
      },
      {
        op: 'insert_block',
        ref: '$lb',
        document: '$cd',
        content: p(t('They speak {{lang}}: '), { type: 'fact', fact: '$l2' }),
      },
      { op: 'open_question', ref: '$q', text: 'When were the pillars set?', items: ['$f'] },
      { op: 'create_entity', ref: '$rel', type: 'relationship', name: 'Ren Daiyu and the Canthan tradition' },
      {
        op: 'set_fact',
        ref: '$part',
        subject: '$rel',
        property: 'participant',
        value: { entity: '$f' },
        role: 'tradition',
      },
    ]).refs;
    const id = (u: string) => w.store.entity(u).id;
    w.db.prepare('INSERT INTO tags (wiki_id, entity_id, tag) VALUES (1, ?, ?)').run(id(r.$f!), 'Philosophy');
    w.db.prepare('INSERT INTO tags (wiki_id, entity_id, tag) VALUES (1, ?, ?)').run(id(r.$c!), 'Philosophy');
    w.db
      .prepare("INSERT INTO links (wiki_id, from_entity, rel, to_entity) VALUES (1, ?, 'related', ?)")
      .run(id(r.$x!), id(r.$f!));
    return { w, r, id };
  }

  it('merges “Canthan Culture - Foundations & Identity” into Canthan: duplicates collapse, conflicts are contested', () => {
    const { w, r, id } = canthan();
    const mg = w.edit(WIKI, agent, [{ op: 'merge_entities', from: r.$f, into: r.$c }]);
    // The duplicate language fact folded into Canthan's own; the block citing it now cites that one.
    expect(w.store.fact(r.$l2!).deleted).toBe(1);
    expect(JSON.stringify(w.document(r.$cd!).blocks.map((b) => b.content))).toContain(r.$l1);
    // Two homelands at once: contested, neither taken as the truth.
    const hf = w.store.fact(r.$hf!);
    expect(hf.subject_id).toBe(id(r.$c!));
    expect(hf.contest_id).not.toBeNull();
    expect(w.store.fact(r.$hc!).contest_id).toBe(hf.contest_id);
    // Its name is an alias of Canthan's (Canthan keeps its own); its documents, tags, links and questions follow.
    expect(w.entity(WIKI, r.$c!).name).toBe('Canthan');
    expect(w.resolveMention(WIKI, 'Canthan Culture - Foundations & Identity')).toBe(r.$c);
    expect(docsOf(w, r.$c!)).toEqual(['Foundations', 'Overview']);
    expect(w.tags(WIKI, r.$c!)).toEqual(['Philosophy']);
    expect(w.db.prepare('SELECT to_entity FROM links').get()).toEqual({ to_entity: id(r.$c!) });
    expect(w.db.prepare("SELECT item_id FROM question_items WHERE item_kind = 'entity'").get()).toEqual({
      item_id: id(r.$c!),
    });
    expect((w.document(r.$xd!).blocks[0]!.content as { content: Inline[] }).content[1]).toMatchObject({
      entity: r.$c,
      words: 'the Canthan tradition',
    });

    // Relationship participation follows.
    expect(w.store.fact(r.$part!).value_entity).toBe(id(r.$c!));

    // A later edit to the moved block, in other words than any the merge touched.
    w.edit(WIKI, owner, [
      { op: 'edit_block', block: r.$fb, content: p(t('The Canthan way rests on four pillars of old.')) },
    ]);
    w.edit(WIKI, owner, [
      {
        op: 'edit_block',
        block: r.$xb,
        content: p(t('Raised from birth in '), m(r.$c!, 'the Canthan tradition'), t('.')),
      },
    ]);
    const rv = w.revert(WIKI, mg.revision, owner);
    // Both entities stand again, each with its own; the later edits are kept, merged three ways.
    expect(w.store.entity(r.$f!).deleted).toBe(0);
    expect(w.entity(WIKI, r.$f!).name).toBe('Canthan Culture - Foundations & Identity');
    expect(docsOf(w, r.$f!)).toEqual(['Foundations']);
    expect(blockText(w, r.$fb!)).toBe('The Canthan way rests on four pillars of old.');
    expect((w.document(r.$xd!).blocks[0]!.content as { content: Inline[] }).content).toEqual([
      t('Raised from birth in '),
      m(r.$f!, 'the Canthan tradition'),
      t('.'),
    ]);
    expect(rv.revert?.questions).toEqual([]);
    expect(w.store.fact(r.$l2!).deleted).toBe(0);
    expect(w.store.fact(r.$part!).value_entity).toBe(id(r.$f!));
    expect(w.store.fact(r.$hf!).contest_id).toBeNull();
    expect(w.db.prepare('SELECT state FROM contests').get()).toEqual({ state: 'settled' });
    expect(w.tags(WIKI, r.$f!)).toEqual(['Philosophy']);
    expect(w.db.prepare('SELECT to_entity FROM links').get()).toEqual({ to_entity: id(r.$f!) });
    expect(w.db.prepare("SELECT item_id FROM question_items WHERE item_kind = 'entity'").get()).toEqual({
      item_id: id(r.$f!),
    });

    // A revert of the revert merges them again.
    w.revert(WIKI, rv.revision, owner);
    expect(w.store.entity(r.$f!).redirect_id).toBe(id(r.$c!));
    expect(w.tags(WIKI, r.$c!)).toEqual(['Philosophy']);
    expect(w.db.prepare('SELECT to_entity FROM links').get()).toEqual({ to_entity: id(r.$c!) });
  });

  it('refuses to merge entities of different types unless told the type may change', () => {
    const { w, r } = canthan();
    expect(() => w.edit(WIKI, agent, [{ op: 'merge_entities', from: r.$h2, into: r.$c }])).toThrow(
      /Old Cantha is a place and Canthan a culture: merging would change what it is\. Pass allowTypeChange: true/,
    );
    w.edit(WIKI, agent, [{ op: 'merge_entities', from: r.$h2, into: r.$c, allowTypeChange: true }]);
    expect(w.entity(WIKI, 'Old Cantha').uid).toBe(r.$c);
  });

  it('merges two characters life by life', () => {
    const w = freshWiki();
    const r = w.edit(WIKI, owner, [
      { op: 'create_entity', ref: '$a', type: 'character', name: 'Leyla', firstLife: '$a1' },
      { op: 'create_entity', ref: '$b', type: 'character', name: 'Leyla bint Harun', firstLife: '$b1' },
      { op: 'create_entity', ref: '$b2', type: 'incarnation', name: 'Leyla Reborn', person: '$b' },
      { op: 'set_fact', subject: '$b1', property: 'title', value: { text: 'Archivist' } },
    ]).refs;
    w.edit(WIKI, agent, [{ op: 'merge_entities', from: r.$b, into: r.$a }]);
    const lives = w.db
      .prepare<[number], { uid: string; ordinal: number }>(
        'SELECT uid, ordinal FROM entities WHERE person_id = ? AND deleted = 0 ORDER BY ordinal',
      )
      .all(w.store.entity(r.$a!).id);
    expect(lives.map((l) => l.uid)).toEqual([r.$a1, r.$b2]);
    expect(w.db.prepare("SELECT subject_id FROM facts WHERE property = 'title'").get()).toEqual({
      subject_id: w.store.entity(r.$a1!).id,
    });
  });
});

describe('a merge’s links, reverted after their ids were taken', () => {
  // Links as the table holds them: "from → to" by name, with ids, in id order.
  const linksOf = (w: WikiService) =>
    w.db
      .prepare<[], { id: number; link: string }>(
        `SELECT l.id, f.display_name || ' → ' || t.display_name AS link FROM links l
           JOIN entities f ON f.id = l.from_entity JOIN entities t ON t.id = l.to_entity ORDER BY l.id`,
      )
      .all();
  const world = () => {
    const w = freshWiki();
    const r = w.edit(WIKI, owner, [
      { op: 'create_entity', ref: '$y', type: 'polity', name: 'Varesh' },
      { op: 'create_entity', ref: '$x', type: 'polity', name: 'Kingdom of Varesh' },
      { op: 'create_entity', ref: '$z', type: 'place', name: 'Tollan' },
      { op: 'create_entity', ref: '$v', type: 'place', name: 'Ombra' },
    ]).refs;
    const link = (from: string, to: string, remove?: true) =>
      w.edit(WIKI, owner, [{ op: 'set_link', from, rel: 'related', to, ...(remove ? { remove } : {}) }]);
    return { w, r, link };
  };

  it('puts back a link the merge dropped, though a later link took its id', () => {
    const { w, r, link } = world();
    link(r.$y!, r.$z!);
    link(r.$x!, r.$z!); // the highest id; Varesh already has it, so the merge drops it
    const mg = w.edit(WIKI, agent, [{ op: 'merge_entities', from: r.$x, into: r.$y }]);
    expect(linksOf(w).map((l) => l.link)).toEqual(['Varesh → Tollan']);
    link(r.$y!, r.$v!); // takes the dropped link's freed id
    const ombra = linksOf(w).find((l) => l.link === 'Varesh → Ombra')!;

    w.revert(WIKI, mg.revision, owner);
    const now = linksOf(w);
    expect(now.filter((l) => l.link === 'Kingdom of Varesh → Tollan')).toHaveLength(1);
    expect(now.filter((l) => l.link === 'Varesh → Tollan')).toHaveLength(1);
    expect(now.filter((l) => l.link === 'Varesh → Ombra')).toEqual([ombra]);
    expect(now).toHaveLength(3);
  });

  it('never changes another link that took a re-pointed link’s id', () => {
    const { w, r, link } = world();
    link(r.$x!, r.$z!);
    const mg = w.edit(WIKI, agent, [{ op: 'merge_entities', from: r.$x, into: r.$y }]);
    expect(linksOf(w).map((l) => l.link)).toEqual(['Varesh → Tollan']);
    link(r.$y!, r.$z!, true); // the re-pointed link removed, freeing its id…
    link(r.$y!, r.$v!); // …which this one takes
    const ombra = linksOf(w).find((l) => l.link === 'Varesh → Ombra')!;

    w.revert(WIKI, mg.revision, owner);
    const now = linksOf(w);
    expect(now.filter((l) => l.link === 'Varesh → Ombra')).toEqual([ombra]);
    expect(now.filter((l) => l.link === 'Kingdom of Varesh → Tollan')).toHaveLength(1);
    expect(now).toHaveLength(2);
  });
});
