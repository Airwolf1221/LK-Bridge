/**
 * WRITE-2: nothing live ever sits on a page, or in a document, that is deleted or merged away.
 *
 * 1. Reverting a page's creation keeps what a question left behind, and its document, its page and the page's name.
 * 2. Documents and questions follow a merge (and are refused on a page deleted outright); a revert that restores a
 *    document puts it on the surviving page; the integrity check refuses anything live on a deleted page.
 * 3. Reverting a page's creation counts the smaller things later work put on it (a point, a tag, a link, a question,
 *    a list entry) as later work.
 * 4. A document a revert brings back has its index rebuilt from its words, and is checked like any other write.
 */
import { describe, expect, it } from 'vitest';
import type { BlockContent, Inline } from '../../src/wiki/content.js';
import { revertPreview } from '../../src/wiki/review.js';
import type { WikiService } from '../../src/wiki/service.js';
import { checkedWiki, freshWiki, WIKI } from './helpers.js';

const OWNER = { author: 'owner' };
const AGENT = { author: 'mcp:Claude desktop/writer' };
const OTHER = { author: 'mcp:Claude Code/writer' };

const t = (text: string): Inline => ({ type: 'text', text });
const p = (...content: Inline[]): BlockContent => ({ type: 'paragraph', content });
const para = (text: string) => p(t(text));
const m = (entity: string, words: string): Inline => ({ type: 'mention', entity, words });

/** Everything live that sits on a deleted entity (merged or not), or in a deleted document. */
function stranded(w: WikiService): string[] {
  const all = (sql: string) =>
    w.db
      .prepare<[], { what: string }>(sql)
      .all()
      .map((r) => r.what);
  return [
    ...all(`SELECT 'document ' || d.uid || ' on ' || e.uid AS what FROM documents d JOIN entities e ON e.id = d.entity_id
             WHERE d.deleted = 0 AND e.deleted = 1`),
    ...all(`SELECT 'question ' || q.uid || ' on ' || e.uid AS what FROM questions q
              JOIN question_items i ON i.question_id = q.id AND i.item_kind = 'entity' JOIN entities e ON e.id = i.item_id
             WHERE q.state = 'open' AND e.deleted = 1
               AND NOT EXISTS (SELECT 1 FROM question_withdrawals qw WHERE qw.question_id = q.id)`),
    ...all(`SELECT 'point ' || p.uid || ' on ' || e.uid AS what FROM points p JOIN entities e ON e.id = p.entity_id
             WHERE p.state = 'open' AND e.deleted = 1`),
    ...all(`SELECT 'tag ' || t.tag || ' on ' || e.uid AS what FROM tags t JOIN entities e ON e.id = t.entity_id
             WHERE e.deleted = 1`),
    ...all(`SELECT 'link from ' || f.uid AS what FROM links l JOIN entities f ON f.id = l.from_entity WHERE f.deleted = 1
            UNION ALL
            SELECT 'link to ' || e.uid AS what FROM links l JOIN entities e ON e.id = l.to_entity WHERE e.deleted = 1`),
    ...all(`SELECT 'list entry ' || e.uid || ' in ' || c.uid AS what FROM collections c, json_each(c.items) j
              JOIN entities e ON e.uid = json_extract(j.value, '$.entity')
             WHERE c.deleted = 0 AND c.kind = 'list' AND e.deleted = 1 AND e.redirect_id IS NULL`),
    ...all(`SELECT 'fact ' || f.uid || ' on ' || e.uid AS what FROM facts f JOIN entities e ON e.id = f.subject_id
             WHERE f.deleted = 0 AND e.deleted = 1`),
  ];
}

const live = (w: WikiService, table: 'entities' | 'documents' | 'blocks' | 'facts', uid: string) =>
  w.db.prepare<[string], { deleted: number }>(`SELECT deleted FROM ${table} WHERE uid = ?`).get(uid)
    ?.deleted === 0;

const nameFacts = (w: WikiService, entity: string) =>
  w.db
    .prepare<[string], { n: number }>(
      "SELECT COUNT(*) AS n FROM facts f JOIN entities e ON e.id = f.subject_id WHERE e.uid = ? AND f.property = 'name' AND f.deleted = 0",
    )
    .get(entity)!.n;

describe('1. reverting a page’s creation keeps what later work stands on', () => {
  /** An agent makes a page, a document and a passage in one revision. */
  function made(w: WikiService) {
    const regions = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$coast', type: 'place', name: 'Sahil' },
      { op: 'create_entity', ref: '$cliffs', type: 'place', name: 'Jurf' },
    ]).refs as Record<'$coast' | '$cliffs', string>;
    const made = w.edit(WIKI, AGENT, [
      { op: 'create_entity', ref: '$e', type: 'place', name: 'Qasr al-Bahr' },
      { op: 'create_document', ref: '$d', entity: '$e', name: 'History' },
      { op: 'insert_block', ref: '$b', document: '$d', content: para('The palace stood by the sea.') },
      {
        op: 'set_fact',
        ref: '$f',
        subject: '$e',
        property: 'contained_in',
        value: { entity: regions.$coast },
      },
    ]);
    return { rev: made.revision, ...regions, ...(made.refs as Record<'$e' | '$d' | '$b' | '$f', string>) };
  }

  for (const answer of ['keep', 'put_back'] as const)
    it(`WRITE-2 a passage the owner rewrote keeps its document, page and name (answered “${answer}”)`, () => {
      const w = freshWiki(3);
      const r = made(w);
      w.edit(WIKI, OWNER, [
        { op: 'edit_block', block: r.$b, content: para('The palace stood by the grey sea.') },
      ]);
      const back = w.revert(WIKI, r.rev, OWNER);
      const asked = back.revert!.questions;
      expect(asked.map((q) => q.uid)).toEqual(expect.arrayContaining([r.$b, r.$d, r.$e]));
      expect(live(w, 'blocks', r.$b)).toBe(true);
      expect(live(w, 'documents', r.$d)).toBe(true);
      expect(live(w, 'entities', r.$e)).toBe(true);
      expect(nameFacts(w, r.$e)).toBe(1);
      // The fact nobody touched since goes, as it should.
      expect(live(w, 'facts', r.$f)).toBe(false);
      expect(stranded(w)).toEqual([]);
      const q = asked.find((x) => x.uid === r.$b)!.question;
      w.settleOverlap(WIKI, q, answer);
      expect(live(w, 'blocks', r.$b)).toBe(answer === 'keep');
      expect(live(w, 'documents', r.$d)).toBe(true);
      expect(live(w, 'entities', r.$e)).toBe(true);
      expect(stranded(w)).toEqual([]);
    });

  it('WRITE-2 a fact the owner changed keeps its page and name', () => {
    const w = freshWiki(4);
    const r = made(w);
    w.edit(WIKI, OWNER, [{ op: 'set_fact', fact: r.$f, value: { entity: r.$cliffs } }]);
    const back = w.revert(WIKI, r.rev, OWNER);
    expect(back.revert!.questions.map((q) => q.uid)).toEqual(expect.arrayContaining([r.$f, r.$e]));
    expect(live(w, 'facts', r.$f)).toBe(true);
    expect(live(w, 'entities', r.$e)).toBe(true);
    expect(nameFacts(w, r.$e)).toBe(1);
    // Nothing of the page's own is in the way, so the document and passage go.
    expect(live(w, 'documents', r.$d)).toBe(false);
    expect(stranded(w)).toEqual([]);
  });

  it('WRITE-2 reverting the revert restores everything', () => {
    const w = freshWiki(5);
    const r = made(w);
    w.edit(WIKI, OWNER, [
      { op: 'edit_block', block: r.$b, content: para('The palace stood by the grey sea.') },
    ]);
    const back = w.revert(WIKI, r.rev, OWNER);
    w.revert(WIKI, back.revision, OWNER);
    for (const [table, uid] of [
      ['entities', r.$e],
      ['documents', r.$d],
      ['blocks', r.$b],
      ['facts', r.$f],
    ] as const)
      expect(live(w, table, uid), uid).toBe(true);
    expect(nameFacts(w, r.$e)).toBe(1);
    expect(stranded(w)).toEqual([]);
  });

  it('WRITE-2 a person’s page keeps its first life with it', () => {
    const w = freshWiki(6);
    const made = w.edit(WIKI, AGENT, [
      { op: 'create_entity', ref: '$c', type: 'character', name: 'Yusra Tahan', firstLife: '$l' },
      { op: 'create_document', ref: '$d', entity: '$c', name: 'Biography' },
      { op: 'insert_block', ref: '$b', document: '$d', content: para('She kept the harbour lights.') },
    ]);
    const r = made.refs as Record<string, string>;
    w.edit(WIKI, OWNER, [
      { op: 'edit_block', block: r.$b, content: para('She kept the harbour lights lit.') },
    ]);
    w.revert(WIKI, made.revision, OWNER);
    expect(live(w, 'entities', r.$c!)).toBe(true);
    expect(live(w, 'entities', r.$l!)).toBe(true);
    expect(nameFacts(w, r.$c!)).toBe(1);
    expect(nameFacts(w, r.$l!)).toBe(1);
    expect(stranded(w)).toEqual([]);
  });
});

describe('2. documents and questions land on the page that survives', () => {
  function two(w: WikiService) {
    return w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$a', type: 'place', name: 'Bayt Nur' },
      { op: 'create_entity', ref: '$b', type: 'place', name: 'Dar Nur' },
      { op: 'create_entity', ref: '$c', type: 'place', name: 'Qal‘at Nur' },
    ]).refs as Record<'$a' | '$b' | '$c', string>;
  }

  it('WRITE-2 a draft’s document follows a merge, and the answer says so', () => {
    const w = freshWiki(7);
    const r = two(w);
    const draft = w.openRevision(WIKI, AGENT);
    w.addOperations(draft, [
      { op: 'create_document', ref: '$d', entity: r.$a, name: 'Notes' },
      { op: 'insert_block', document: '$d', content: para('A house of light.') },
    ]);
    w.edit(WIKI, OTHER, [{ op: 'merge_entities', from: r.$a, into: r.$b }]);
    const applied = w.apply(draft);
    const d = applied.refs.$d!;
    expect(w.store.document(d).entity_id).toBe(w.store.entity(r.$b).id);
    expect(applied.followed).toEqual([
      expect.objectContaining({ kind: 'document', uid: d, from: r.$a, onto: r.$b }),
    ]);
    expect(stranded(w)).toEqual([]);
  });

  it('WRITE-2 a page merged twice: the document lands on the last', () => {
    const w = freshWiki(8);
    const r = two(w);
    const draft = w.openRevision(WIKI, AGENT);
    w.addOperations(draft, [{ op: 'create_document', ref: '$d', entity: r.$a, name: 'Notes' }]);
    w.edit(WIKI, OTHER, [{ op: 'merge_entities', from: r.$a, into: r.$b }]);
    w.edit(WIKI, OTHER, [{ op: 'merge_entities', from: r.$b, into: r.$c }]);
    const applied = w.apply(draft);
    expect(w.store.document(applied.refs.$d!).entity_id).toBe(w.store.entity(r.$c).id);
    expect(applied.followed?.[0]).toMatchObject({ from: r.$a, onto: r.$c });
    expect(stranded(w)).toEqual([]);
  });

  it('WRITE-2 a document on a page deleted outright is refused', () => {
    const w = freshWiki(9);
    const r = two(w);
    const draft = w.openRevision(WIKI, AGENT);
    w.addOperations(draft, [{ op: 'create_document', ref: '$d', entity: r.$a, name: 'Notes' }]);
    w.edit(WIKI, OTHER, [{ op: 'delete_entity', entity: r.$a }]);
    expect(() => w.apply(draft)).toThrow(/deleted/);
    expect(stranded(w)).toEqual([]);
  });

  it('WRITE-2 a question asked from a draft follows the merge', () => {
    const w = freshWiki(10);
    const r = two(w);
    const draft = w.openRevision(WIKI, AGENT);
    w.addOperations(draft, [{ op: 'open_question', ref: '$q', text: 'Was it ever lit?', items: [r.$a] }]);
    w.edit(WIKI, OTHER, [{ op: 'merge_entities', from: r.$a, into: r.$b }]);
    const applied = w.apply(draft);
    const on = w.db
      .prepare<[string], { uid: string }>(
        "SELECT e.uid FROM question_items i JOIN questions q ON q.id = i.question_id JOIN entities e ON e.id = i.item_id WHERE q.uid = ? AND i.item_kind = 'entity'",
      )
      .all(applied.refs.$q!)
      .map((x) => x.uid);
    expect(on).toEqual([r.$b]);
    expect(applied.followed?.[0]).toMatchObject({ kind: 'question', from: r.$a, onto: r.$b });
    expect(stranded(w)).toEqual([]);
  });

  it('WRITE-2 a question on a page deleted outright is refused', () => {
    const w = freshWiki(11);
    const r = two(w);
    const draft = w.openRevision(WIKI, AGENT);
    w.addOperations(draft, [{ op: 'open_question', text: 'Was it ever lit?', items: [r.$a] }]);
    w.edit(WIKI, OTHER, [{ op: 'delete_entity', entity: r.$a }]);
    expect(() => w.apply(draft)).toThrow(/deleted/);
  });

  for (const twice of [false, true])
    it(`WRITE-2 reverting a retirement puts the document on the page that survives${twice ? ' (merged twice)' : ''}`, () => {
      const w = freshWiki(12);
      const r = two(w);
      const d = w.edit(WIKI, OWNER, [
        { op: 'create_document', ref: '$d', entity: r.$a, name: 'Notes' },
        { op: 'insert_block', document: '$d', content: para('A house of light.') },
      ]).refs.$d!;
      const retired = w.edit(WIKI, AGENT, [{ op: 'retire_document', document: d }]).revision;
      w.edit(WIKI, OTHER, [{ op: 'merge_entities', from: r.$a, into: r.$b }]);
      if (twice) w.edit(WIKI, OTHER, [{ op: 'merge_entities', from: r.$b, into: r.$c }]);
      const back = w.revert(WIKI, retired, OWNER);
      const onto = twice ? r.$c : r.$b;
      expect(live(w, 'documents', d)).toBe(true);
      expect(w.store.document(d).entity_id).toBe(w.store.entity(onto).id);
      expect(back.revert!.restored).toEqual([expect.objectContaining({ kind: 'document', uid: d, onto })]);
      expect(stranded(w)).toEqual([]);
    });

  it('WRITE-2 reverting a retirement onto a page deleted outright leaves it retired, asking', () => {
    const w = freshWiki(13);
    const r = two(w);
    const d = w.edit(WIKI, OWNER, [{ op: 'create_document', ref: '$d', entity: r.$a, name: 'Notes' }]).refs
      .$d!;
    const retired = w.edit(WIKI, AGENT, [{ op: 'retire_document', document: d }]).revision;
    const deleted = w.edit(WIKI, OTHER, [{ op: 'delete_entity', entity: r.$a }]).revision;
    const back = w.revert(WIKI, retired, OWNER);
    expect(live(w, 'documents', d)).toBe(false);
    expect(back.revert!.questions).toEqual([
      expect.objectContaining({ kind: 'document', uid: d, later: [deleted] }),
    ]);
    expect(stranded(w)).toEqual([]);
  });

  it('WRITE-2 the integrity check refuses a document, question, point, tag, link or list entry left on a deleted page', async () => {
    const { checkIntegrity } = await import('../../src/wiki/checks/live.js');
    const w = checkedWiki(14);
    const r = two(w);
    const ids = w.edit(WIKI, OWNER, [
      { op: 'create_document', ref: '$d', entity: r.$a, name: 'Notes' },
      { op: 'record_point', ref: '$p', entity: r.$a, text: 'Where was the door?' },
      { op: 'open_question', ref: '$q', text: 'Who built it?', items: [r.$a] },
      { op: 'add_tag', entity: r.$a, tag: 'Ruins' },
      { op: 'set_link', from: r.$b, rel: 'related', to: r.$a },
      { op: 'create_collection', ref: '$l', title: 'Houses', list: [{ entity: r.$a }] },
    ]).refs as Record<string, string>;
    expect(ids.$d).toBeDefined();
    // Marked deleted behind the operations' backs: the check names each thing still standing on it.
    const a = w.store.entity(r.$a);
    w.db.prepare('UPDATE entities SET deleted = 1 WHERE id = ?').run(a.id);
    const changed = [
      { kind: 'entity' as const, id: a.id, before: { deleted: false }, after: { deleted: true } },
    ];
    let problems: string[] = [];
    try {
      checkIntegrity(w.store, changed);
    } catch (e) {
      problems = (e as { details: { problems: string[] } }).details.problems;
    }
    const said = problems.join(' ');
    for (const what of ['document', 'question', 'unresolved point', 'tag', 'link', 'list'])
      expect(said, what).toContain(what);
  });
});

describe('3. reverting a creation counts the smaller things later work put on the page', () => {
  it('WRITE-2 a point, a tag, a link, a question and a list entry keep the page, and the preview says so', () => {
    const w = freshWiki(15);
    const other = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$o', type: 'place', name: 'Bab al-Sharq' },
    ]).refs.$o!;
    const made = w.edit(WIKI, AGENT, [
      { op: 'create_entity', ref: '$e', type: 'place', name: 'Suq al-Layl' },
    ]);
    const e = made.refs.$e!;
    const later = w.edit(WIKI, OTHER, [
      { op: 'record_point', entity: e, text: 'Did it close at dawn?' },
      { op: 'add_tag', entity: e, tag: 'Markets' },
      { op: 'set_link', from: other, rel: 'related', to: e },
      { op: 'open_question', text: 'Who ran it?', items: [e] },
      { op: 'create_collection', title: 'Markets', list: [{ entity: e }] },
    ]).revision;
    const preview = revertPreview(w, WIKI, [made.revision]);
    expect(preview.overlaps).toEqual([expect.objectContaining({ later: [later] })]);
    w.revert(WIKI, made.revision, OWNER);
    expect(live(w, 'entities', e)).toBe(true);
    expect(nameFacts(w, e)).toBe(1);
    expect(stranded(w)).toEqual([]);
  });

  for (const what of ['point', 'tag', 'link', 'question', 'list'] as const)
    it(`WRITE-2 a ${what} alone keeps the page`, () => {
      const w = freshWiki(16);
      const other = w.edit(WIKI, OWNER, [
        { op: 'create_entity', ref: '$o', type: 'place', name: 'Bab al-Sharq' },
      ]).refs.$o!;
      const made = w.edit(WIKI, AGENT, [
        { op: 'create_entity', ref: '$e', type: 'place', name: 'Suq al-Layl' },
      ]);
      const e = made.refs.$e!;
      w.edit(WIKI, OTHER, [
        what === 'point'
          ? { op: 'record_point', entity: e, text: 'Did it close at dawn?' }
          : what === 'tag'
            ? { op: 'add_tag', entity: e, tag: 'Markets' }
            : what === 'link'
              ? { op: 'set_link', from: other, rel: 'related', to: e }
              : what === 'question'
                ? { op: 'open_question', text: 'Who ran it?', items: [e] }
                : { op: 'create_collection', title: 'Markets', list: [{ entity: e }] },
      ]);
      w.revert(WIKI, made.revision, OWNER);
      expect(live(w, 'entities', e)).toBe(true);
      expect(stranded(w)).toEqual([]);
    });

  it('WRITE-2 what the reverted revision itself put on its page goes with it', () => {
    const w = freshWiki(17);
    const other = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$o', type: 'place', name: 'Bab al-Sharq' },
    ]).refs.$o!;
    const made = w.edit(WIKI, AGENT, [
      { op: 'create_entity', ref: '$e', type: 'place', name: 'Suq al-Layl' },
      { op: 'record_point', entity: '$e', text: 'Did it close at dawn?' },
      { op: 'add_tag', entity: '$e', tag: 'Markets' },
      { op: 'set_link', from: other, rel: 'related', to: '$e' },
      { op: 'open_question', text: 'Who ran it?', items: ['$e'] },
      { op: 'create_collection', title: 'Markets', list: [{ entity: '$e' }] },
    ]);
    const back = w.revert(WIKI, made.revision, OWNER);
    expect(back.revert!.questions).toEqual([]);
    expect(live(w, 'entities', made.refs.$e!)).toBe(false);
    expect(stranded(w)).toEqual([]);
  });

  it('WRITE-2 deleting a page drops its list entries with its tags', () => {
    const w = freshWiki(18);
    const e = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$e', type: 'place', name: 'Suq al-Layl' },
      { op: 'create_collection', title: 'Markets', list: [{ entity: '$e' }] },
      { op: 'add_tag', entity: '$e', tag: 'Markets' },
    ]).refs.$e!;
    const gone = w.edit(WIKI, OWNER, [{ op: 'delete_entity', entity: e }]).revision;
    expect(stranded(w)).toEqual([]);
    w.revert(WIKI, gone, OWNER);
    const items = w.db
      .prepare<[], { items: string }>("SELECT items FROM collections WHERE title = 'Markets'")
      .get()!.items;
    expect(JSON.parse(items)).toEqual([{ entity: e }]);
  });
});

describe('4. a restored document’s index is rebuilt from its words', () => {
  const mentions = (w: WikiService, entity: string) =>
    w.db
      .prepare<[string], { n: number }>(
        "SELECT COUNT(*) AS n FROM refs r JOIN entities e ON e.id = r.to_id WHERE r.to_kind = 'entity' AND r.rel = 'mention' AND e.uid = ?",
      )
      .get(entity)!.n;

  it('WRITE-2 a mention edited in and retired in one revision leaves the index when reverted', () => {
    const w = freshWiki(19);
    const r = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$h', type: 'place', name: 'Hammam Zayn' },
      { op: 'create_entity', ref: '$k', type: 'place', name: 'Kufa' },
      { op: 'create_document', ref: '$d', entity: '$h', name: 'Notes' },
      { op: 'insert_block', ref: '$b', document: '$d', content: para('Built of stone.') },
    ]).refs as Record<string, string>;
    const both = w.edit(WIKI, AGENT, [
      { op: 'edit_block', block: r.$b, content: p(t('Built of stone from '), m(r.$k!, 'Kufa'), t('.')) },
      { op: 'retire_document', document: r.$d },
    ]).revision;
    w.revert(WIKI, both, OWNER);
    expect(live(w, 'documents', r.$d!)).toBe(true);
    expect(mentions(w, r.$k!)).toBe(0);
    // So Kufa can be deleted.
    w.edit(WIKI, OWNER, [{ op: 'delete_entity', entity: r.$k! }]);
    expect(stranded(w)).toEqual([]);
  });

  it('WRITE-2 a restored document that mentions a page deleted since is refused by the integrity check', () => {
    const w = checkedWiki(20);
    const r = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$h', type: 'place', name: 'Hammam Zayn' },
      { op: 'create_entity', ref: '$k', type: 'place', name: 'Kufa' },
      { op: 'create_document', ref: '$d', entity: '$h', name: 'Notes' },
      { op: 'insert_block', document: '$d', content: p(t('Built of stone from '), m('$k', 'Kufa'), t('.')) },
    ]).refs as Record<string, string>;
    const retired = w.edit(WIKI, OWNER, [{ op: 'retire_document', document: r.$d }]).revision;
    w.edit(WIKI, OWNER, [{ op: 'delete_entity', entity: r.$k! }]);
    expect(() => w.revert(WIKI, retired, OWNER)).toThrow(/Kufa.*deleted/);
    expect(live(w, 'documents', r.$d!)).toBe(false);
  });
});

describe('WRITE-2 random edits and reverts', () => {
  /** A small deterministic generator (mulberry32). */
  const seeded = (seed: number) => {
    let s = seed >>> 0;
    return () => {
      s = (s + 0x6d2b79f5) >>> 0;
      let x = s;
      x = Math.imul(x ^ (x >>> 15), x | 1);
      x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
      return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
    };
  };

  it('WRITE-2 leaves nothing live on a deleted page after any step (the live checks on, as the bridge runs)', () => {
    let steps = 0;
    const kinds = new Set<string>();
    for (const seed of [1, 2, 3, 4]) {
      const w = checkedWiki(100 + seed);
      const rnd = seeded(seed * 7_919);
      const pick = <T>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)]!;
      const authors = [OWNER, AGENT, OTHER];
      const revisions: string[] = [];
      const pages = () =>
        w.db
          .prepare<[], { uid: string }>(
            "SELECT uid FROM entities WHERE deleted = 0 AND type_key = 'place' ORDER BY id",
          )
          .all()
          .map((r) => r.uid);
      const docs = () =>
        w.db
          .prepare<[], { uid: string }>(
            "SELECT d.uid FROM documents d JOIN entities e ON e.id = d.entity_id WHERE d.deleted = 0 AND d.kind = 'entity' AND e.deleted = 0 ORDER BY d.id",
          )
          .all()
          .map((r) => r.uid);
      const blocks = () =>
        w.db
          .prepare<[], { uid: string }>(
            'SELECT b.uid FROM blocks b JOIN documents d ON d.id = b.document_id WHERE b.deleted = 0 AND d.deleted = 0 ORDER BY b.id',
          )
          .all()
          .map((r) => r.uid);
      let n = 0;
      for (let step = 0; step < 80; step++) {
        const roll = rnd();
        const ps = pages();
        let kind: string;
        let ops: Record<string, unknown>[];
        if (roll < 0.15 || ps.length < 2) {
          kind = 'create';
          ops = [
            { op: 'create_entity', ref: '$e', type: 'place', name: `Madina ${seed}-${++n}` },
            { op: 'create_document', ref: '$d', entity: '$e', name: 'Notes' },
            { op: 'insert_block', document: '$d', content: para(`Founded in year ${n}.`) },
          ];
        } else if (roll < 0.3 && blocks().length) {
          kind = 'edit';
          ops = [{ op: 'edit_block', block: pick(blocks()), content: para(`Rewritten at step ${step}.`) }];
        } else if (roll < 0.36 && docs().length) {
          kind = 'passage';
          ops = [{ op: 'insert_block', document: pick(docs()), content: para(`Added at step ${step}.`) }];
        } else if (roll < 0.42) {
          kind = 'point';
          ops = [{ op: 'record_point', entity: pick(ps), text: `Unsure at step ${step}?` }];
        } else if (roll < 0.48) {
          kind = 'tag';
          ops = [{ op: 'add_tag', entity: pick(ps), tag: pick(['Ruins', 'Ports', 'Holy']) }];
        } else if (roll < 0.54) {
          kind = 'link';
          const [a, b] = [pick(ps), pick(ps)];
          ops = [{ op: 'set_link', from: a, rel: 'related', to: b }];
        } else if (roll < 0.6) {
          kind = 'question';
          ops = [{ op: 'open_question', text: `Who ruled it at step ${step}?`, items: [pick(ps)] }];
        } else if (roll < 0.65) {
          kind = 'list';
          ops = [{ op: 'create_collection', title: `List ${step}`, list: [{ entity: pick(ps) }] }];
        } else if (roll < 0.7) {
          kind = 'merge';
          const [a, b] = [pick(ps), pick(ps)];
          ops = [{ op: 'merge_entities', from: a, into: b }];
        } else if (roll < 0.75 && docs().length) {
          kind = 'retire';
          ops = [{ op: 'retire_document', document: pick(docs()) }];
        } else if (revisions.length) {
          kind = 'revert';
          try {
            revisions.push(w.revert(WIKI, pick(revisions), OWNER).revision);
            kinds.add(kind);
            steps++;
          } catch {
            // A revert the later history refuses.
          }
          expect(stranded(w), `seed ${seed}, step ${step} (${kind})`).toEqual([]);
          continue;
        } else continue;
        try {
          revisions.push(w.edit(WIKI, pick(authors), ops).revision);
          kinds.add(kind);
          steps++;
        } catch {
          // Refused (a merge into itself, a retirement with links to it): the mix goes on.
        }
        expect(stranded(w), `seed ${seed}, step ${step} (${kind})`).toEqual([]);
      }
      w.close();
    }
    expect(steps).toBeGreaterThan(150);
    expect([...kinds].sort()).toEqual(
      [
        'create',
        'edit',
        'link',
        'list',
        'merge',
        'passage',
        'point',
        'question',
        'retire',
        'revert',
        'tag',
      ].sort(),
    );
  });
});

describe('WRITE-2 in words', () => {
  it('WRITE-2 a revert says where it put a document back', () => {
    const w = freshWiki(21);
    const r = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$a', type: 'place', name: 'Bayt Nur' },
      { op: 'create_entity', ref: '$b', type: 'place', name: 'Dar Nur' },
      { op: 'create_document', ref: '$d', entity: '$a', name: 'Notes' },
      { op: 'create_document', entity: '$b', name: 'Notes' },
    ]).refs as Record<string, string>;
    const retired = w.edit(WIKI, AGENT, [{ op: 'retire_document', document: r.$d }]).revision;
    w.edit(WIKI, OTHER, [{ op: 'merge_entities', from: r.$a, into: r.$b }]);
    const back = w.revert(WIKI, retired, OWNER);
    expect(w.store.document(r.$d!).name).toBe('Notes (from Bayt Nur)');
    expect(w.revertInWords(back)).toContain(
      `put the document ${r.$d} on Dar Nur, which its page was merged into, as “Notes (from Bayt Nur)”`,
    );
  });
});

describe('WRITE-2 a revert never puts something back on a page deleted since', () => {
  for (const what of ['point', 'tag'] as const)
    it(`WRITE-2 reverting the revert of a ${what} on a page deleted since is refused`, () => {
      const w = checkedWiki(22);
      const a = w.edit(WIKI, OWNER, [{ op: 'create_entity', ref: '$a', type: 'place', name: 'Bayt Nur' }])
        .refs.$a!;
      const made = w.edit(WIKI, AGENT, [
        what === 'point'
          ? { op: 'record_point', entity: a, text: 'Where was the door?' }
          : { op: 'add_tag', entity: a, tag: 'Ruins' },
      ]).revision;
      const undone = w.revert(WIKI, made, OWNER).revision;
      w.edit(WIKI, OWNER, [{ op: 'delete_entity', entity: a }]);
      expect(() => w.revert(WIKI, undone, OWNER)).toThrow(/Bayt Nur.*has been deleted/);
      expect(stranded(w)).toEqual([]);
    });
});
