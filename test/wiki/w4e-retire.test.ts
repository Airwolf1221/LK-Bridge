/**
 * W4e (ADR 0132): retiring a document. Soft, like a folded or deleted entity: the document and its blocks stay in
 * history and leave the entity's tabs, the reader, search and as-of answers; its uid says it was retired, and by which
 * revision. Typed links are refused without a redirect and re-pointed with one; owned facts move, never lost; points
 * and questions keep their items; open findings on its blocks are resolved ("document retired") and raised again by a
 * revert where they still hold. A revert restores everything exactly, after a later edit elsewhere too.
 */
import { describe, expect, it } from 'vitest';
import type { BlockContent, Inline } from '../../src/wiki/content.js';
import { cleanTextDate } from '../../src/wiki/import/dates.js';
import type { WikiService } from '../../src/wiki/service.js';
import { checkedWiki, WIKI } from './helpers.js';

const t = (text: string): Inline => ({ type: 'text', text });
const m = (entity: string, words: string): Inline => ({ type: 'mention', entity, words });
const p = (...content: Inline[]): BlockContent => ({ type: 'paragraph', content });
const AGENT = { author: 'mcp:Claude desktop/writer' };

/** Soraya (Khayali from 5A 830), Zayn, Qadir; Soraya has a Biography and a Sensory Crisis Interval document. */
function world() {
  const w = checkedWiki();
  const d = (text: string) => cleanTextDate(w.calendar(WIKI), text)!;
  const r = w.edit(WIKI, AGENT, [
    { op: 'create_entity', ref: '$s', type: 'character', name: 'Soraya Rangawan', firstLife: '$s1' },
    { op: 'set_fact', subject: '$s1', property: 'culture', value: { text: 'Khayali' } },
    { op: 'create_entity', ref: '$z', type: 'character', name: 'Zayn al-Mulk', firstLife: '$z1' },
    { op: 'set_fact', subject: '$z1', property: 'culture', value: { text: 'Menkheti' } },
    { op: 'create_entity', ref: '$q', type: 'character', name: 'Qadir Sefa', firstLife: '$q1' },
    { op: 'create_document', ref: '$bio', entity: '$s', name: 'Biography' },
    {
      op: 'insert_block',
      ref: '$b0',
      document: '$bio',
      content: p(m('$s', 'Soraya'), t(' kept a quiet house.')),
    },
    { op: 'create_document', ref: '$int', entity: '$s', name: 'Sensory Crisis Interval' },
    {
      op: 'insert_block',
      ref: '$i0',
      document: '$int',
      content: p(
        t('The interval passed in silence while '),
        m('$z', 'Zayn'),
        t(' watched the lamps gutter.'),
      ),
    },
    { op: 'insert_block', ref: '$i1', document: '$int', content: p(t('Afterwards the lamps were trimmed.')) },
    ...['Menkheti', 'Rangawan', 'Khayali'].map((name) => ({
      op: 'resolve_name',
      name,
      notEntity: 'not an entity in this test world',
    })),
  ]);
  return { w, d, r: r.refs as Record<string, string> };
}

const tabs = (w: WikiService, e: string) => w.entity(WIKI, e).documents.map((x) => x.name);

describe('retire_document: the basics', () => {
  it('retires a document without links: gone from tabs, reading and search; its uid says retired, by which revision', () => {
    const { w, r } = world();
    expect(w.search(WIKI, 'gutter').blocks).toHaveLength(1);
    const x = w.edit(WIKI, AGENT, [{ op: 'retire_document', document: r.$int! }]);
    expect(tabs(w, r.$s!)).toEqual(['Biography']);
    expect(w.search(WIKI, 'gutter').blocks).toHaveLength(0);
    expect(() => w.document(r.$int!)).toThrow(
      new RegExp(
        `“Sensory Crisis Interval” of Soraya Rangawan \\(${r.$int}\\) was retired, by ${x.revision}`,
      ),
    );
    // The blocks stay as they were, with their history; what they mention no longer counts as referred to.
    expect(w.store.block(r.$i0!).deleted).toBe(0);
    const changes = w.db
      .prepare<[number], { item_kind: string; n: number }>(
        'SELECT item_kind, COUNT(*) AS n FROM changes WHERE revision_id = ? GROUP BY item_kind ORDER BY item_kind',
      )
      .all(w.revisions.revision(x.revision).id);
    expect(changes).toEqual([{ item_kind: 'document', n: 1 }]);
    const zayn = w.store.entity(r.$z!).id;
    expect(
      w.db.prepare("SELECT 1 FROM refs WHERE to_kind = 'entity' AND to_id = ? AND rel = 'mention'").get(zayn),
    ).toBeUndefined();
    // Its blocks cannot be changed while it is retired.
    expect(() =>
      w.edit(WIKI, AGENT, [{ op: 'edit_block', block: r.$i1!, content: p(t('Trimmed.')) }]),
    ).toThrow(/is in the retired document “Sensory Crisis Interval” of Soraya Rangawan .*retired by r_/);
    // Retiring it again says so.
    expect(() => w.edit(WIKI, AGENT, [{ op: 'retire_document', document: r.$int! }])).toThrow(
      /already retired/,
    );
  });

  it('refuses a wiki-level document, and a redirect that is neither another document nor the entity itself', () => {
    const { w, r } = world();
    expect(() =>
      w.edit(WIKI, AGENT, [{ op: 'retire_document', document: r.$int!, redirect: r.$z! }]),
    ).toThrow(/not to Zayn al-Mulk/);
    expect(() =>
      w.edit(WIKI, AGENT, [{ op: 'retire_document', document: r.$int!, redirect: r.$int! }]),
    ).toThrow(/its own redirect/);
  });

  it('refuses while typed links point at it; with a redirect re-points each, by what the link joins', () => {
    const { w, r } = world();
    w.edit(WIKI, AGENT, [
      { op: 'set_link', from: r.$z!, rel: 'related', to: r.$s!, document: r.$int! },
      { op: 'set_link', from: r.$q!, rel: 'depends_on', document: r.$int! },
    ]);
    expect(() => w.edit(WIKI, AGENT, [{ op: 'retire_document', document: r.$int! }])).toThrow(
      /2 typed links point at “Sensory Crisis Interval” \(from Zayn al-Mulk, Qadir Sefa\): give a redirect/,
    );
    const preview = w.retirePreview(WIKI, { document: r.$int!, redirect: r.$bio! });
    expect(preview.links.map((l) => [l.from.name, l.to?.name])).toEqual([
      ['Zayn al-Mulk', 'Biography'],
      ['Qadir Sefa', 'Biography'],
    ]);
    w.edit(WIKI, AGENT, [{ op: 'retire_document', document: r.$int!, redirect: r.$bio! }]);
    expect(w.links(WIKI, r.$z!).outgoing.map((l) => [l.uid, l.document?.name])).toEqual([
      [r.$s!, 'Biography'],
    ]);
    expect(w.links(WIKI, r.$q!).outgoing.map((l) => [l.uid, l.document?.name])).toEqual([
      [undefined, 'Biography'],
    ]);
  });

  it('redirects to the entity itself; a link the entity already has absorbs it', () => {
    const { w, r } = world();
    w.edit(WIKI, AGENT, [
      { op: 'set_link', from: r.$z!, rel: 'related', to: r.$s!, document: r.$int! },
      { op: 'set_link', from: r.$z!, rel: 'related', to: r.$s! },
      { op: 'set_link', from: r.$q!, rel: 'related', to: r.$s!, document: r.$int! },
    ]);
    const preview = w.retirePreview(WIKI, { document: r.$int!, redirect: r.$s! });
    expect(preview.links.map((l) => [l.from.name, l.to?.kind, l.absorbed ?? false])).toEqual([
      ['Zayn al-Mulk', 'entity', true],
      ['Qadir Sefa', 'entity', false],
    ]);
    w.edit(WIKI, AGENT, [{ op: 'retire_document', document: r.$int!, redirect: r.$s! }]);
    expect(w.links(WIKI, r.$z!).outgoing.map((l) => [l.uid, l.document])).toEqual([[r.$s!, undefined]]);
    expect(w.links(WIKI, r.$q!).outgoing.map((l) => [l.uid, l.document])).toEqual([[r.$s!, undefined]]);
  });

  it('moves the facts it owns to the entity by default, or to another document of the entity', () => {
    const { w, r } = world();
    const f = w.edit(WIKI, AGENT, [
      {
        op: 'set_fact',
        ref: '$f',
        subject: r.$s1!,
        property: 'culture',
        value: { text: 'Menkheti' },
        document: r.$int!,
      },
    ]).refs.$f!;
    const preview = w.retirePreview(WIKI, { document: r.$int! });
    expect(preview.facts).toEqual([
      {
        uid: f,
        words: expect.stringMatching(/culture Menkheti/) as string,
        to: { kind: 'entity', uid: r.$s!, name: 'Soraya Rangawan' },
      },
    ]);
    expect(preview.words).toMatch(/1 fact it owns move to Soraya Rangawan itself/);
    w.edit(WIKI, AGENT, [{ op: 'retire_document', document: r.$int! }]);
    expect(w.store.fact(f).document_id).toBeNull();
    expect(w.store.fact(f).deleted).toBe(0);

    const two = world();
    const g = two.w.edit(WIKI, AGENT, [
      {
        op: 'set_fact',
        ref: '$f',
        subject: two.r.$s1!,
        property: 'culture',
        value: { text: 'Menkheti' },
        document: two.r.$int!,
      },
    ]).refs.$f!;
    two.w.edit(WIKI, AGENT, [{ op: 'retire_document', document: two.r.$int!, facts: { to: two.r.$bio! } }]);
    expect(two.w.store.fact(g).document_id).toBe(two.w.store.document(two.r.$bio!).id);
    expect(() =>
      two.w.edit(WIKI, AGENT, [{ op: 'retire_document', document: two.r.$bio!, facts: { to: two.r.$int! } }]),
    ).toThrow(/No document/);
  });

  it('keeps the items of points and questions citing its blocks, and lists them', () => {
    const { w, r } = world();
    const x = w.edit(WIKI, AGENT, [
      {
        op: 'record_point',
        ref: '$pt',
        entity: r.$s!,
        text: 'How long the interval lasted.',
        items: [r.$i0!],
      },
      { op: 'open_question', ref: '$qq', text: 'Was Zayn present?', items: [r.$i0!] },
    ]).refs;
    const preview = w.retirePreview(WIKI, { document: r.$int! });
    expect(preview.points.map((p) => p.uid)).toEqual([x.$pt]);
    expect(preview.questions.map((q) => q.uid)).toEqual([x.$qq]);
    w.edit(WIKI, AGENT, [{ op: 'retire_document', document: r.$int! }]);
    const pt = w.points(WIKI, { entities: [r.$s!] }).points[0]!;
    expect(pt.items).toEqual([r.$i0!]);
    expect(pt.retired).toEqual([r.$i0!]);
    expect(w.openQuestions(WIKI).find((q) => q.question === x.$qq)!.items).toEqual([r.$i0!]);
  });
});

describe('retire_document: findings', () => {
  it('resolves the open findings on its blocks (document retired); a revert raises again those that still hold', () => {
    const { w, r } = world();
    const e = w.edit(WIKI, AGENT, [
      {
        op: 'insert_block',
        document: r.$int!,
        content: p(m(r.$s!, 'Soraya'), t(' Menkheti came to court in the spring.')),
      },
    ]);
    expect(e.findings).toHaveLength(1);
    const found = e.findings![0]!;
    expect(w.retirePreview(WIKI, { document: r.$int! }).findings.map((f) => f.uid)).toEqual([found.uid]);
    const x = w.edit(WIKI, AGENT, [{ op: 'retire_document', document: r.$int! }]);
    const closed = w.db
      .prepare<[string], { state: string; reason: string; closed_rev: number }>(
        'SELECT state, reason, closed_rev FROM findings WHERE uid = ?',
      )
      .get(found.uid)!;
    expect(closed).toEqual({
      state: 'resolved',
      reason: 'document retired',
      closed_rev: w.revisions.revision(x.revision).id,
    });
    const back = w.revert(WIKI, x.revision, AGENT);
    expect(back.findings?.map((f) => f.text)).toEqual([found.text]);
  });
});

describe('retire_document: revert', () => {
  const snapshot = (w: WikiService, doc: string) => {
    const d = w.store.document(doc);
    return {
      doc: w.store.documentState(d),
      version: d.uid,
      blocks: w.db
        .prepare(
          'SELECT uid, position, content, text, deleted FROM blocks WHERE document_id = ? ORDER BY position',
        )
        .all(d.id),
      refs: w.db
        .prepare(
          "SELECT r.* FROM refs r JOIN blocks b ON r.from_kind = 'block' AND b.id = r.from_id WHERE b.document_id = ? ORDER BY 1, 2, 3, 4, 5",
        )
        .all(d.id),
      links: w.db
        .prepare(
          'SELECT wiki_id, from_entity, rel, to_entity, to_document, to_view FROM links ORDER BY 2, 3, 4, 5',
        )
        .all(),
      facts: w.db.prepare('SELECT uid, document_id, deleted FROM facts ORDER BY id').all(),
    };
  };

  it('restores the document, its blocks and uids, the links re-pointed back and the facts on it, after a later edit elsewhere', () => {
    const { w, r } = world();
    w.edit(WIKI, AGENT, [
      { op: 'set_link', from: r.$z!, rel: 'related', to: r.$s!, document: r.$int! },
      {
        op: 'set_fact',
        subject: r.$s1!,
        property: 'culture',
        value: { text: 'Menkheti' },
        document: r.$int!,
      },
    ]);
    const before = snapshot(w, r.$int!);
    const x = w.edit(WIKI, AGENT, [{ op: 'retire_document', document: r.$int!, redirect: r.$bio! }]);
    // A later edit elsewhere on the entity.
    w.edit(WIKI, AGENT, [
      { op: 'edit_block', block: r.$b0!, content: p(m(r.$s!, 'Soraya'), t(' kept a quieter house.')) },
    ]);
    const back = w.revert(WIKI, x.revision, AGENT);
    expect(back.revert?.questions).toEqual([]);
    expect(snapshot(w, r.$int!)).toEqual(before);
    expect(tabs(w, r.$s!)).toEqual(['Biography', 'Sensory Crisis Interval']);
    expect(w.search(WIKI, 'gutter').blocks).toHaveLength(1);
    expect(w.document(r.$bio!).blocks[0]!.text).toMatch(/quieter/);
    // Reverting the revert retires it again, and the uid says so.
    const again = w.revert(WIKI, back.revision, AGENT);
    expect(() => w.document(r.$int!)).toThrow(new RegExp(`was retired, by ${again.revision}`));
  });
});

describe('retire_document: a routing document', () => {
  it('warns of each entity it mentions that the owner does not otherwise reach (never refuses)', () => {
    const { w, r } = world();
    // The Interval stands in for an index page: it mentions Zayn; Qadir is mentioned too, and also linked.
    w.edit(WIKI, AGENT, [
      { op: 'insert_block', document: r.$int!, content: p(m(r.$q!, 'Qadir'), t(' kept the index.')) },
      { op: 'set_link', from: r.$s!, rel: 'related', to: r.$q! },
    ]);
    const wikiId = w.wiki(WIKI).id;
    w.db
      .prepare(
        "INSERT INTO import_documents (wiki_id, document_uid, page_id, routing) VALUES (?, ?, 'page-1', 1)",
      )
      .run(wikiId, r.$int!);
    const preview = w.retirePreview(WIKI, { document: r.$int! });
    expect(preview.document.routing).toBe(true);
    expect(preview.notReached.map((e) => e.name)).toEqual(['Zayn al-Mulk']);
    expect(preview.words).toMatch(/not otherwise reached from Soraya Rangawan .*: Zayn al-Mulk/);
    // A relationship or a mention in another document reaches it too.
    w.edit(WIKI, AGENT, [
      { op: 'insert_block', document: r.$bio!, content: p(t('She knew '), m(r.$z!, 'Zayn'), t(' well.')) },
    ]);
    expect(w.retirePreview(WIKI, { document: r.$int! }).notReached).toEqual([]);
    w.edit(WIKI, AGENT, [{ op: 'retire_document', document: r.$int! }]);
    expect(tabs(w, r.$s!)).toEqual(['Biography']);
  });
});

describe('retire_document on the imported fixture world', () => {
  it('retires a LegendKeeper index of a real import (preview first), and a revert puts every record back', async () => {
    const { runImport } = await import('../../src/wiki/import/importer.js');
    const { BridgeReader } = await import('../../src/wiki/import/source.js');
    const { buildFixture } = await import('./import/fixture.js');
    const w = checkedWiki();
    const f = buildFixture();
    await runImport(w, new BridgeReader(f.db), f.world, { wiki: WIKI, guard: false });
    const e = w.entity(WIKI, 'Mehrana al-Khalid');
    const index = e.documents.find((d) => d.routing)!;
    const preview = w.retirePreview(WIKI, {
      document: index.uid,
      redirect: e.uid,
    });
    expect(preview.document).toMatchObject({ name: 'Index', routing: true });
    // Each entity listed is mentioned by the index and by none of Mehrana's other documents.
    const others = e.documents.filter((d) => !d.routing).map((d) => JSON.stringify(w.document(d.uid).blocks));
    const index_ = JSON.stringify(w.document(index.uid).blocks);
    for (const x of preview.notReached) {
      expect(index_).toContain(x.uid);
      for (const o of others) expect(o).not.toContain(x.uid);
    }
    const tables = [
      'documents',
      'blocks',
      'refs',
      'links',
      'facts',
      'findings',
      'point_items',
      'question_items',
    ];
    const snap = () =>
      Object.fromEntries(
        tables.map((t) => [
          t,
          w.db
            .prepare(`SELECT * FROM ${t} ORDER BY 1, 2, 3`)
            .all()
            .map((r) => {
              const { version: _v, updated_rev: _u, closed_at: _c, ...rest } = r as Record<string, unknown>;
              return rest;
            }),
        ]),
      );
    const before = snap();
    const x = w.edit(WIKI, AGENT, [{ op: 'retire_document', document: index.uid, redirect: e.uid }]);
    expect(w.entity(WIKI, e.uid).documents.map((d) => d.name)).toEqual(['Character Core', 'Biography']);
    w.revert(WIKI, x.revision, AGENT);
    expect(snap()).toEqual(before);
    expect(w.entity(WIKI, e.uid).documents.map((d) => d.name)).toEqual([
      'Character Core',
      'Biography',
      'Index',
    ]);
  });
});

describe('wiki_delete with a document (the agent’s tool)', () => {
  it('previews, then retires; the entity form is unchanged', async () => {
    const { wikiWriteTools } = await import('../../src/mcp/tools/wiki-write.js');
    const { w, r } = world();
    const deps = {
      selector: { select: () => ({ ok: true, project: { id: 'p1', name: WIKI, isDefault: true } }) },
      projects: { anyClient: () => undefined, agentDefault: () => ({ id: 'p1', name: WIKI }) },
    } as never;
    const tools = new Map(
      wikiWriteTools(
        deps,
        () => w,
        () => null,
        { mode: 'primary', sweepCap: () => 50 },
      ).map((x) => [x.name, x]),
    );
    const CTX = {
      principal: { principalId: 'grant_1', profile: 'writer', label: 'Claude desktop' },
    } as never;
    const call = async (args: Record<string, unknown>) => {
      const tool = tools.get('wiki_delete')!;
      const res = await tool.handler(tool.inputSchema.parse(args), CTX);
      return JSON.parse((res.content[0] as { text: string }).text.split('\n')[0]!) as Record<string, unknown>;
    };
    const p = await call({
      entity: 'Soraya Rangawan',
      documentName: 'Sensory Crisis Interval',
      preview: true,
    });
    expect(p).toMatchObject({ preview: true, applied: false, document: { uid: r.$int, blocks: 2 } });
    expect(tabs(w, r.$s!)).toHaveLength(2);
    const done = await call({ document: r.$int! });
    expect(done).toMatchObject({ applied: true });
    expect(tabs(w, r.$s!)).toEqual(['Biography']);
    expect(JSON.stringify(await call({ document: r.$int! }))).toMatch(/already retired/);
  });
});
