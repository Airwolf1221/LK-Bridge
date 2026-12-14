/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-explicit-any -- block and tool JSON */
/**
 * W2a.2 (ADR 0107): what the first real import lost or mishandled. Sidebar link collections become typed links,
 * tree tags become free tags (lifecycle, placeholder, race, culture and type tags dropped), body collections become
 * lists of mentions or are dropped as navigation, material for agents becomes wiki-level guides and narrative
 * documents, two entities may share a name, and event pages are paired with timeline events but never merged.
 */
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDatabase } from '../../../src/db/open.js';
import { runMigrations } from '../../../src/db/migrate.js';
import type { McpToolProvider } from '../../../src/mcp/server.js';
import type { ToolDeps } from '../../../src/mcp/tools/shape.js';
import { markdownContext, wikiTools } from '../../../src/mcp/tools/wiki.js';
import { blocksToMarkdown } from '../../../src/wiki/markdown.js';
import { wikiMigrationsDir } from '../../../src/wiki/db.js';
import { IMPORT_VERSION, runImport } from '../../../src/wiki/import/importer.js';
import { summarise, type ImportReport } from '../../../src/wiki/import/report.js';
import { BridgeReader } from '../../../src/wiki/import/source.js';
import { WikiService } from '../../../src/wiki/service.js';
import { Fiction } from '../../../src/wiki/fiction.js';
import { datelineOf, narrativeDoc } from '../../../src/wiki/narrative.js';
import { PROJECT } from './fixture.js';
import { buildW2a2 } from './w2a2world.js';

const WIKI = 'arkona';
let svc: WikiService;
let r: ImportReport;
let f: ReturnType<typeof buildW2a2>;

beforeAll(async () => {
  f = buildW2a2();
  svc = WikiService.open(':memory:');
  r = await runImport(svc, new BridgeReader(f.db), f.world, { wiki: WIKI, guard: false });
});

const blocksOf = (entity: string, doc: string) => {
  const d = svc.entity(WIKI, entity).documents.find((x) => x.name === doc)!;
  return svc.document(d.uid).blocks.map((b) => b.content as any);
};

describe('the import version', () => {
  it('is bumped, so every page is written again', () => {
    // W3b.2 (ADR 0117): placeholders in name fields make no fact (W3b.1: identity copies on positive evidence;
    // W3b: places gained contained_in).
    // W4b.1 (ADR 0120): narrative documents structured, guides marked superseded, the mononym ruling.
    expect(IMPORT_VERSION).toBe('w4b-1');
  });
});

describe('sidebar link collections', () => {
  it('become typed links: Dependencies depend, Related Sources relate, each to its entity or document', () => {
    const out = svc.links(WIKI, 'shenxia').outgoing;
    const polity = svc.entity(WIKI, 'shenxia-polity');
    expect(out).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          rel: 'depends_on',
          uid: polity.uid,
          type: 'polity',
          document: expect.objectContaining({ name: 'Polity Reference' }),
        }),
        expect.objectContaining({
          rel: 'depends_on',
          document: expect.objectContaining({ name: 'Fiction Writing Reference', kind: 'guide' }),
        }),
        expect.objectContaining({ rel: 'related', uid: polity.uid }),
        expect.objectContaining({ rel: 'related', name: 'Battle of the Jade Ford', type: 'event' }),
      ]),
    );
    expect(out).toHaveLength(4);
    expect(
      svc
        .links(WIKI, 'shenxia-polity')
        .incoming.map((l) => l.rel)
        .sort(),
    ).toEqual(['depends_on', 'related']);
  });

  it('are counted, and an unknown title is listed, never guessed', () => {
    const t = r.typedLinks;
    expect(t.collections).toBe(2);
    expect(t.items).toBe(7);
    expect(t.byRel).toEqual({ depends_on: 2, related: 2 });
    expect(t.toDocuments).toBe(2);
    expect(t.self).toBe(1);
    expect(t.duplicates).toBe(1);
    expect(t.unresolved).toEqual([
      expect.objectContaining({
        collection: 'Dependencies',
        target: 'gone',
        why: expect.stringContaining('missing'),
      }),
    ]);
    expect([...t.unknownTitles.keys()]).toEqual(['See Also']);
    expect(svc.links(WIKI, 'Lin Mei').incoming).toEqual([]);
  });
});

describe('tags', () => {
  it('are read from the tree where it has them, and only free tags are imported', () => {
    expect(r.tags.source).toEqual({ tree: 1, snapshot: 25 }); // W4b.1: and a life map with its index
    expect(svc.tags(WIKI, 'Lin Mei')).toEqual(['Favourite']);
    expect(svc.tags(WIKI, 'shenxia')).toEqual(['Geography', 'Jade']);
    expect(r.tags.groups).toEqual({
      lifecycle: { CANON: 2 },
      placeholder: { Unknown: 1 },
      race: { Foxian: 1 },
      culture: { Canthan: 1 },
      type: { Place: 1, Character: 1 },
      free: { Geography: 1, Jade: 1, Favourite: 1 },
    });
    expect(r.tags.imported).toBe(3);
    // Foxian is the species fact; Canthan is no fact Lin Mei has (her culture is Shenxian): listed for enrichment.
    expect(r.tags.notBackedByFact).toEqual([{ subject: 'Lin Mei', tag: 'Canthan', group: 'culture' }]);
  });
});

describe('body collections', () => {
  it('become lists of mentions, marked as converted from a collection', () => {
    const list = blocksOf('shenxia', 'Place Reference').find((b) => b.type === 'list');
    expect(list.collection).toEqual({ title: 'Great Rivers' });
    expect(list.items.map((i: any) => i.content[0].words)).toEqual(['Shenxia', 'Battle of the Jade Ford']);
    const d = svc.entity(WIKI, 'shenxia').documents.find((x) => x.name === 'Place Reference')!;
    const md = blocksToMarkdown(svc.document(d.uid).blocks, markdownContext(svc));
    expect(md).toContain('converted from a collection “Great Rivers”');
  });

  it('are dropped as navigation where they are LegendKeeper’s list of a page’s children', () => {
    expect(r.collections.converted).toBe(1);
    expect(r.collections.items).toBe(2);
    expect(Object.values(r.collections.navigation).reduce((a, b) => a + b, 0)).toBe(2);
    expect(blocksOf('shenxia', 'Index').some((b) => b.type === 'list')).toBe(false);
  });
});

describe('material for agents', () => {
  it('becomes wiki-level guides and narrative documents, with no entity', () => {
    const docs = svc.wikiDocuments(WIKI);
    const guides = docs
      .filter((d) => d.kind === 'guide')
      .map((d) => d.name)
      .sort();
    expect(guides).toEqual([
      'Arkona - Narrative Story Planning & Drafting Workflow',
      'Fiction Writing Reference',
      'Welcome',
    ]);
    expect(docs.filter((d) => d.kind === 'governance').map((d) => d.name)).toEqual(['Source Formatting']);
    expect(r.unlistedTabs).toEqual([
      { name: 'Welcome', kind: 'guide' },
      { name: 'Story Map', kind: 'narrative' },
    ]);
    expect(r.unclassified).toEqual([]);
    expect(svc.matches(WIKI, 'Fiction Writing Reference')).toEqual([]);
  });

  it('keeps the narrative order and folders, and links between narrative pages', () => {
    const n = svc
      .wikiDocuments(WIKI, 'narrative')
      .filter((d) => d.folder === 'Main CANON › The Hollow Crown')
      .sort((a, b) => a.position! - b.position!);
    expect(n.map((d) => d.name)).toEqual([
      'Story Map',
      'Act 2 Map',
      'Chapter 1 Plan',
      'Act 3 Map',
      'Chapter 1 - The Gate',
    ]);
    // W4b.1 (ADR 0120): a story's documents share its folder; acts and numbers are fields, not folders.
    expect(n[2]!.folder).toBe('Main CANON › The Hollow Crown');
    const storyMap = n[0]!.uid;
    const para = blocksOf('shenxia', 'Place Reference')[0];
    expect(para.content).toContainEqual({
      type: 'text',
      text: 'story map',
      href: `wiki:document/${storyMap}`,
    });
  });
});

describe('W4b.1 (ADR 0120): narratives are wiki data', () => {
  const doc = (name: string, folder = 'Main CANON › The Hollow Crown') =>
    narrativeDoc(
      svc.db,
      svc.wikiDocuments(WIKI, 'narrative').find((d) => d.name === name && d.folder === folder)!.uid,
    )!;

  it('a story, its acts, its plan and its chapter carry their fields, linked to one another', () => {
    const story = doc('Story Map');
    expect(story.narrative).toMatchObject({
      role: 'story',
      continuity: 'Main CANON',
      title: 'The Hollow Crown',
    });
    expect(doc('Act 2 Map').narrative).toMatchObject({ role: 'act', act: 2, story: story.uid });
    expect(doc('Act 3 Map').narrative).toMatchObject({ role: 'act', act: 3, story: story.uid });
    const plan = doc('Chapter 1 Plan');
    const chapter = doc('Chapter 1 - The Gate');
    expect(plan.narrative).toMatchObject({ role: 'plan', number: 1, act: 2, story: story.uid, gate: 'open' });
    expect(plan.narrative.date).toMatchObject({ kind: 'exact', month: expect.any(String), day: 1 });
    expect(chapter.narrative).toMatchObject({
      role: 'chapter',
      number: 1,
      title: 'The Gate',
      story: story.uid,
      plan: plan.uid,
      status: 'Draft',
    });
    expect(plan.narrative.chapter).toBe(chapter.uid);
    expect(datelineOf(svc.calendar(WIKI), chapter.narrative)).toMatch(/4A 645/);
    expect(r.narrative).toMatchObject({
      stories: 1,
      acts: 2,
      plans: 1,
      chapters: 1,
      lifeMaps: 1,
      gates: { open: 1, closed: 0 },
    });
  });

  it('a life map is the person’s, in its continuity', () => {
    const lm = doc('Life Map', 'Main CANON › Lin Mei');
    expect(lm.narrative).toMatchObject({
      role: 'lifeMap',
      continuity: 'Main CANON',
      title: 'Lin Mei',
      subject: svc.entity(WIKI, 'Lin Mei').uid,
    });
  });

  it('the story reads as acts and chapters in order; its Drafting Gate is the imported Question Gate', () => {
    const f = new Fiction(svc, WIKI);
    const v = f.view(f.story('The Hollow Crown'));
    expect(v.acts.map((a) => a.act)).toEqual([2, 3]);
    expect(v.chapters).toEqual([
      expect.objectContaining({ number: 1, act: 2, plan: expect.objectContaining({ gate: 'open' }) }),
    ]);
  });

  it('a guide naming the old narrative tools is marked superseded, pointing to the fiction topic', () => {
    const g = svc.wikiDocuments(WIKI, 'guide').find((d) => d.name === 'Fiction Writing Reference')!;
    expect(svc.document(g.uid).superseded).toEqual({
      note: expect.stringContaining('wiki_guide topic fiction'),
      tools: ['arkona_chapter_save'],
    });
    expect(r.supersededGuides).toEqual([
      { name: 'Fiction Writing Reference', tools: ['arkona_chapter_save'] },
    ]);
    const other = svc.wikiDocuments(WIKI, 'guide').find((d) => d.name.startsWith('Arkona - Narrative'))!;
    expect(svc.document(other.uid).superseded).toBeUndefined();
  });
});

describe('two entities with one name', () => {
  it('get distinct addresses, and a lookup returns both, labelled by type', () => {
    const m = svc.matches(WIKI, 'Shenxia');
    expect(m.map((x) => [x.type, x.address])).toEqual([
      ['place', 'shenxia'],
      ['polity', 'shenxia-polity'],
    ]);
    expect(svc.matches(WIKI, 'shenxia-polity')).toHaveLength(1);
  });

  it('each mention resolves by the page it points at', () => {
    const [place, polity] = svc.matches(WIKI, 'Shenxia');
    const para = blocksOf('shenxia', 'Place Reference')[0];
    const mentions = para.content.filter((i: any) => i.type === 'mention');
    expect(mentions.map((i: any) => i.entity)).toEqual([place!.uid, polity!.uid, polity!.uid]);
    const lin = blocksOf('lin-mei', 'Character Core')[0];
    expect(lin.content.find((i: any) => i.type === 'mention').entity).toBe(place!.uid);
  });

  it('wiki_entity answers with both', async () => {
    const deps = {
      selector: { select: () => ({ ok: true, project: { id: PROJECT, name: 'arkona', isDefault: true } }) },
      projects: { anyClient: () => undefined, agentDefault: () => ({ id: PROJECT, name: 'arkona' }) },
    } as unknown as ToolDeps;
    const t = wikiTools(deps, () => svc).find((x) => x.name === 'wiki_entity') as McpToolProvider;
    const res = await t.handler(t.inputSchema.parse({ entity: 'Shenxia' }), {} as never);
    const body = JSON.parse((res.content[0] as { text: string }).text.split('\n')[0]!);
    expect(body.matches.map((x: any) => x.type)).toEqual(['place', 'polity']);
  });
});

describe('event pages and timeline events', () => {
  it('are never merged; likely pairs are listed', () => {
    expect(r.eventPairs).toEqual([
      {
        eventPage: '[BSRC] Battle of the Jade Ford - Conflict Reference',
        timelineEvent: 'Battle of the Jade Ford',
        why: 'the same name',
      },
      {
        eventPage: '[BSRC] Siege of Lanzhou - Conflict Reference',
        timelineEvent: 'The Lanzhou Siege',
        why: 'the same date (5A 912)',
      },
    ]);
    const jade = svc.matches(WIKI, 'Battle of the Jade Ford');
    expect(jade.map((m) => m.address)).toEqual(['battle-of-the-jade-ford', 'battle-of-the-jade-ford-2']);
  });
});

describe('the report', () => {
  it('counts each entity once, and names the detail', () => {
    expect(r.entities.created).toBe(r.entities.written);
    expect(r.entities.updated).toBe(0);
    const text = summarise(r);
    expect(text).toContain('Unknown sidebar fields (1');
    expect(text).toContain('“See Also”');
    expect(text).toContain('Typed links: 4 written');
    expect(text).toContain('free tags imported');
    expect(text).toContain('Body collections: 1 converted');
    expect(text).toContain('Welcome (guide); Story Map (narrative)');
    expect(text).toContain('likely the same event (2');
    expect(text).not.toMatch(/created, \d+ updated/);
  });

  it('a second import of the same snapshots writes nothing', async () => {
    const again = await runImport(svc, new BridgeReader(f.db), f.world, { wiki: WIKI, guard: false });
    expect(again.revisions).toBe(0);
    expect(again.entities.created).toBe(0);
    expect(svc.links(WIKI, 'shenxia').outgoing).toHaveLength(4);
    expect(svc.tags(WIKI, 'shenxia')).toEqual(['Geography', 'Jade']);
  });
});

const dir = mkdtempSync(join(tmpdir(), 'wiki-0003-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it('migration 0003 keeps a W2a wiki’s documents and links', () => {
  for (const m of ['0001_wiki_init.sql', '0002_w2a_import.sql'])
    copyFileSync(join(wikiMigrationsDir(), m), join(dir, m));
  const db = openDatabase(':memory:');
  runMigrations(db, dir);
  db.exec(`
    INSERT INTO wikis (id, slug, name, created_at) VALUES (1, 'w', 'W', 0);
    INSERT INTO entities (id, uid, wiki_id, type_key, slug, display_name) VALUES
      (1, 'e_0000000000000001', 1, 'place', 'p', 'P'), (2, 'e_0000000000000002', 1, 'place', 'q', 'Q');
    INSERT INTO documents (id, uid, wiki_id, entity_id, kind, name) VALUES
      (1, 'd_0000000000000001', 1, 1, 'entity', 'Main'), (2, 'd_0000000000000002', 1, NULL, 'governance', 'G');
    INSERT INTO links (wiki_id, from_entity, rel, to_entity) VALUES (1, 1, 'related', 2);
  `);
  runMigrations(db, wikiMigrationsDir());
  expect(db.prepare('SELECT id, kind, folder, position FROM documents ORDER BY id').all()).toEqual([
    { id: 1, kind: 'entity', folder: '', position: null },
    { id: 2, kind: 'governance', folder: '', position: null },
  ]);
  expect(db.prepare('SELECT from_entity, rel, to_entity, to_document FROM links').all()).toEqual([
    { from_entity: 1, rel: 'related', to_entity: 2, to_document: null },
  ]);
  db.prepare(
    "INSERT INTO documents (uid, wiki_id, entity_id, kind, name) VALUES ('d_0000000000000003', 1, NULL, 'guide', 'H')",
  ).run();
  db.prepare('INSERT INTO links (wiki_id, from_entity, rel, to_document) VALUES (1, 1, ?, 3)').run(
    'depends_on',
  );
  expect(() =>
    db.prepare('INSERT INTO links (wiki_id, from_entity, rel) VALUES (1, 1, ?)').run('related'),
  ).toThrow(/CHECK/);
  db.prepare("INSERT INTO tags (wiki_id, entity_id, tag) VALUES (1, 1, 'Jade')").run();
  db.close();
});
