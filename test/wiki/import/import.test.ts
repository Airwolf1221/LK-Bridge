/* eslint-disable @typescript-eslint/no-unsafe-assignment -- expect's asymmetric matchers */

/**
 * W2a (ADR 0105): the structural import, on a fixture world shaped like Arkona's AI REPOSITORY (fixture.ts): a
 * character index with owner pages, a relationship page, an event page, a chronology's timeline, a Working page, an
 * archived page, the Legacy Canon Archive, a governance page, navigation, an unclassified page; nested lists, a table
 * with a merged cell, a layout with an image, external and internal links, mentions (one of an owner page, one of an
 * archived page), a rename, legacy and imprecise dates, an unknown sidebar field. Nothing touches a live system: the
 * bridge's database is an in-memory fixture, the snapshots are in memory.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { BlockContent, ListContent } from '../../../src/wiki/content.js';
import { runImport } from '../../../src/wiki/import/importer.js';
import { reportJson, type ImportReport } from '../../../src/wiki/import/report.js';
import { BridgeReader } from '../../../src/wiki/import/source.js';
import { WikiService } from '../../../src/wiki/service.js';
import { buildFixture, entryOf, PROJECT, type Built, type PageSpec } from './fixture.js';

const WIKI = 'arkona';

async function imported(
  o: { specs?: PageSpec[] } = {},
): Promise<{ f: Built; svc: WikiService; r: ImportReport }> {
  const f = buildFixture(o);
  const svc = WikiService.open(':memory:');
  const r = await runImport(svc, new BridgeReader(f.db), f.world, { wiki: WIKI });
  return { f, svc, r };
}

const blocksOf = (svc: WikiService, entity: string, doc: string): BlockContent[] => {
  const d = svc.entity(WIKI, entity).documents.find((x) => x.name === doc);
  if (!d) throw new Error(`no document ${doc} on ${entity}`);
  return svc.document(d.uid).blocks.map((b) => b.content);
};

describe('the first import', () => {
  let f: Built;
  let svc: WikiService;
  let r: ImportReport;
  beforeAll(async () => {
    ({ f, svc, r } = await imported());
  });

  it('places every page, and lists what it did not import by name, with its reason and count', () => {
    expect(r.failures).toEqual([]);
    expect(r.pages.total).toBe(f.specs.size);
    const sum = Object.values(r.pages.byDisposition).reduce((a, b) => a + b, 0);
    expect(sum).toBe(f.specs.size);
    const listed = (d: string) => r.notImported.filter((n) => n.disposition === d).flatMap((n) => n.pages);
    expect(listed('archived')).toEqual(['[BARC] Old Mehrana Notes', '[INDEX] Archived']);
    expect(listed('legacy')).toContain('[BSRC] The Old Canon');
    expect(listed('navigation')).toEqual(
      expect.arrayContaining(['[INDEX] Characters', '[NAV] Guides', '[INDEX] Working', '[INDEX] Polities']),
    );
    for (const n of r.notImported) {
      expect(n.reason).not.toBe('');
      expect(n.count).toBe(n.pages.length);
    }
    expect(r.unclassified).toEqual([{ page: '[BSRC] Mysterious Thing', why: expect.any(String) }]);
    expect(svc.entity(WIKI, 'Mysterious Thing').type).toBe('unclassified');
    // Archived pages are not in the wiki.
    expect(() => svc.entity(WIKI, 'Old Mehrana Notes')).toThrow(/No entity/);
  });

  it('a character index and its owner pages become one character, with one incarnation and the pages as documents', () => {
    const e = svc.entity(WIKI, 'Mehrana al-Khalid');
    expect(e.type).toBe('character');
    expect(e.incarnations).toHaveLength(1);
    // W4a.1: the document made from the [INDEX] page comes last, marked routing (the import records the page).
    expect(e.documents.map((d) => d.name)).toEqual(['Character Core', 'Biography', 'Index']);
    expect(e.documents.map((d) => d.routing)).toEqual([false, false, true]);
    const recorded = svc.db
      .prepare<[], { name: string; page_id: string; routing: number }>(
        `SELECT d.name, i.page_id, i.routing FROM import_documents i JOIN documents d ON d.uid = i.document_uid
          WHERE d.entity_id = (SELECT id FROM entities WHERE uid = '${e.uid}') ORDER BY d.id`,
      )
      .all();
    expect(recorded.map((r) => [r.name, r.routing])).toEqual([
      ['Index', 1],
      ['Character Core', 0],
      ['Biography', 0],
    ]);
    expect(recorded.every((r) => r.page_id !== '')).toBe(true);
    expect(e.documents.find((d) => d.name === 'Character Core')!.scope).toEqual(['Identity and life']);
    // Identity facts sit on the life; the sidebar's unestablished value is not a fact.
    const at = svc.asOf(WIKI, e.uid, svc.present(WIKI)!.date);
    const life = at.incarnations[0]!.facts.map((x) => [
      x.property,
      typeof x.value === 'object' && 'name' in x.value ? x.value.name : x.value,
    ]);
    expect(life).toEqual(
      expect.arrayContaining([
        ['species', 'Human'],
        ['culture', 'Khalidi'],
        ['member_of', 'Kingdom of Ashar'],
      ]),
    );
    expect(life.find(([p]) => p === 'given_name')).toBeUndefined();
    expect(r.facts.unestablished).toBe(1);
  });

  it('a relationship page becomes a relationship entity with both participants', () => {
    const rel = svc.entity(WIKI, 'Mehrana al-Khalid & Tarek Voss');
    expect(rel.type).toBe('relationship');
    for (const who of ['Mehrana al-Khalid', 'Tarek Voss']) {
      const at = svc.asOf(WIKI, who, svc.present(WIKI)!.date);
      expect(at.relationships.map((x) => x.uid)).toEqual([rel.uid]);
    }
    expect(r.enrichment).toEqual([]);
  });

  it('an event page becomes an event; timeline events become events with their dates at their precision', () => {
    expect(svc.entity(WIKI, 'Battle of Red Ford').type).toBe('event');
    const dateOf = (name: string) =>
      svc.asOf(WIKI, name, svc.present(WIKI)!.date).facts.find((x) => x.property === 'date');
    const coronation = dateOf('Coronation of Ashar')!;
    expect((coronation.value as { date: unknown }).date).toEqual({ kind: 'year', year: expect.any(Number) });
    expect((coronation.value as { text: string }).text).toBe('5A 900');
    const ford = dateOf('The Red Ford')!;
    // W4d.1 (ADR 0128): a timeline range lasted from its start to its end: a span, not a moment between them.
    expect((ford.value as { date: { kind: string } }).date.kind).toBe('span');
    expect((ford.value as { text: string }).text).toBe('Isar 3rd, 5A 910 – Isar 5th, 5A 910');
    // The coronation's participant (its uri), and no date given to the undated one.
    const parts = svc
      .asOf(WIKI, 'Coronation of Ashar', svc.present(WIKI)!.date)
      .facts.filter((x) => x.property === 'participant');
    expect(parts.map((x) => (x.value as { name: string }).name)).toEqual(['Kingdom of Ashar']);
    expect(dateOf('An undated rumour')).toBeUndefined();
    expect(r.events).toEqual({
      total: 3,
      dated: 2,
      undated: [{ event: 'An undated rumour', why: 'no date' }],
      fromTableRows: 0,
      placeholders: 0,
    });
    // The chronology page itself is generated: listed, not imported.
    expect(r.notImported.find((n) => n.disposition === 'generated')!.pages).toEqual([
      '[BSRC] Fifth Age Chronology - Chronology Reference',
    ]);
  });

  it('a Working page becomes an unapplied draft revision in its own workstream', () => {
    const drafts = svc.db
      .prepare(
        "SELECT r.state, r.author, r.ops, w.title FROM revisions r JOIN workstreams w ON w.id = r.workstream_id WHERE r.state = 'draft'",
      )
      .all() as { state: string; author: string; ops: string; title: string }[];
    expect(drafts).toHaveLength(1);
    expect(drafts[0]!.title).toBe('Mehrana al-Khalid - Personality & Lifestyle');
    expect(drafts[0]!.author).toBe('importer');
    expect(drafts[0]!.ops).toContain('Draft: she hums when thinking.');
    // Not applied: the character has no such document.
    expect(svc.entity(WIKI, 'Mehrana al-Khalid').documents.map((d) => d.name)).not.toContain(
      'Personality & Lifestyle (working)',
    );
    expect(r.working).toEqual([
      { page: '[BWRK] Mehrana al-Khalid - Personality & Lifestyle', subject: 'Mehrana al-Khalid' },
    ]);
  });

  it('governance pages become wiki-level documents of kind governance', () => {
    const gov = svc.governance(WIKI);
    expect(gov.map((g) => g.name)).toEqual(['Source Formatting', 'Tagging Standard']);
    const d = svc.document(gov[0]!.uid);
    expect(d.entity).toBeNull();
    expect(d.kind).toBe('governance');
    expect(d.blocks[0]!.content).toMatchObject({ type: 'heading', level: 1 });
  });

  it('converts nested lists, tables, layouts, images, links and mentions, keeping the words written', () => {
    const b = blocksOf(svc, 'Mehrana al-Khalid', 'Character Core');
    const para = b[1]!;
    expect(para.type).toBe('paragraph');
    const runs = (para as { content: unknown[] }).content;
    expect(runs).toContainEqual({
      type: 'text',
      text: 'Archive of Tides',
      href: 'https://example.org/tides',
    });
    expect(runs).toContainEqual({ type: 'text', text: 'al-Khalid', marks: ['bold'] });
    const mehrana = svc.entity(WIKI, 'Mehrana al-Khalid').uid;
    const ashar = svc.entity(WIKI, 'Kingdom of Ashar').uid;
    // A mention of an owner page (the biography) points at its subject; the words stay as written.
    expect(runs).toContainEqual({ type: 'mention', entity: mehrana, words: 'biography' });
    // An lk:// link to a page is a mention too.
    expect(runs).toContainEqual({ type: 'mention', entity: ashar, words: 'the kingdom' });
    // A mention of an archived page keeps its words as text, and is listed.
    expect(JSON.stringify(b[2])).toContain('a mention of old notes');
    expect(r.mentions.unresolved).toEqual([
      {
        page: '[BSRC] Mehrana al-Khalid - Character Core',
        words: 'old notes',
        target: expect.stringContaining('archived'),
        why: 'target not imported (archived)',
      },
    ]);
    // Nested list: the ordered list inside the second item keeps its start.
    const list = b[3] as ListContent & { type: 'list' };
    expect(list.type).toBe('list');
    expect(list.items[1]!.children![0]).toMatchObject({ ordered: true, start: 3 });
    // Table with a header row; the merged cell's paragraphs joined by a break, and the merge counted.
    const table = b[4] as { type: string; headerRow?: boolean; rows: unknown[][] };
    expect(table).toMatchObject({ type: 'table', headerRow: true });
    expect(table.rows[1]![1]).toEqual([
      { type: 'text', text: 'Born' },
      { type: 'break' },
      { type: 'text', text: 'in Ashar' },
    ]);
    expect(r.content.mergedCells).toBe(1);
    // Layout columns are frames; the image is preserved, awaiting download (W2b), with its asset.
    expect(b[5]!.frames).toEqual([{ kind: 'column', key: 'col1', column: 0, layout: 'lay1' }]);
    expect(b[6]).toMatchObject({
      type: 'image',
      source: 'https://assets.example/mehrana.png',
      asset: 'as_mehrana',
      state: 'awaiting_download',
      alt: 'Mehrana in court dress',
    });
    expect(b[7]!.frames).toEqual([expect.objectContaining({ kind: 'callout', tone: 'warning' })]);
    // What could not come is listed with its reason (never dropped silently).
    expect(r.content.notImported.map((n) => n.kind).sort()).toEqual(['embed', 'unsupported']);
    expect(r.content.droppedMarks).toEqual({ colour: 1 });
    expect(r.sidebarImages).toEqual([
      // W2b: the report keeps no LegendKeeper image address.
      expect.objectContaining({ page: '[BSRC] Mehrana al-Khalid - Character Core', local: false }),
    ]);
  });

  it('keeps every block id stable both ways (import_blocks), duplicate LegendKeeper ids keyed by position', () => {
    const rows = svc.db
      .prepare("SELECT lk_block, block_uid FROM import_blocks WHERE lk_document = 'd-core' ORDER BY lk_block")
      .all() as { lk_block: string; block_uid: string }[];
    const core = svc.document(
      svc.entity(WIKI, 'Mehrana al-Khalid').documents.find((d) => d.name === 'Character Core')!.uid,
    );
    // Every wiki block of the document has exactly one LegendKeeper key, and every key one block.
    expect(new Set(rows.map((x) => x.block_uid))).toEqual(new Set(core.blocks.map((b) => b.uid)));
    expect(rows.map((x) => x.lk_block)).toEqual(expect.arrayContaining(['h1', 'p1', 'l1', 'tb1']));
    // The repeated id 'dup' keys neither block: their positions do.
    expect(rows.filter((x) => x.lk_block === 'dup')).toHaveLength(0);
    expect(rows.filter((x) => x.lk_block.startsWith('#')).length).toBeGreaterThanOrEqual(2);
  });

  it('maps sidebar fields by the checked-in table: structure, dropped metadata, typed links, unknown fields listed', () => {
    expect(r.facts.dropped).toEqual(
      new Map([
        ['Status', 1],
        ['Last Major Revision', 1],
      ]),
    );
    expect(reportJson(r)).toMatchObject({ facts: { unknownFields: { 'Mystery Field': { count: 1 } } } });
    const links = svc.links(WIKI, 'Mehrana al-Khalid');
    expect(links.outgoing).toEqual([
      { rel: 'depends_on', uid: svc.entity(WIKI, 'Tarek Voss').uid, name: 'Tarek Voss', type: 'character' },
      {
        rel: 'related',
        uid: svc.entity(WIKI, 'Battle of Red Ford').uid,
        name: 'Battle of Red Ford',
        type: 'event',
      },
    ]);
    expect(svc.links(WIKI, 'Tarek Voss').incoming.map((x) => x.name)).toEqual(['Mehrana al-Khalid']);
  });

  it('dates: life dates keep their precision; a legacy era date is converted to the year and recorded', () => {
    const born = (who: string) =>
      svc.asOf(WIKI, who, svc.present(WIKI)!.date).incarnations[0]!.facts.find((x) => x.property === 'born')!;
    expect((born('Mehrana al-Khalid').value as { date: { kind: string } }).date.kind).toBe('exact');
    const tarek = born('Tarek Voss');
    expect(tarek.value).toMatchObject({ date: { kind: 'year' }, text: '4A 200' });
    expect(tarek.note).toBe('converted from a legacy date: 3E 200 → 4A 200');
    expect(r.lifeDates.legacy).toEqual([
      { subject: 'Tarek Voss', kind: 'birth', converted: '3E 200 → 4A 200' },
    ]);
  });

  it('a fact imported without dates is given none: it began at an unknown time by the present', () => {
    const f = svc
      .asOf(WIKI, 'Kingdom of Ashar', svc.present(WIKI)!.date)
      .facts.find((x) => x.property === 'name' && x.value === 'Kingdom of Ashar')!;
    expect(f.start).toBe('unknown (by 5A 931)');
    expect(f.end).toBeNull();
    expect(f.note).toBe('imported without dates');
  });

  it('names: a renamed page’s former name is kept, undated, and finds the entity', () => {
    const e = svc.entity(WIKI, 'Ashari Realm');
    expect(e.name).toBe('Kingdom of Ashar');
    // W4f (ADR 0135): each name carries its fact (the order of names refers to it).
    expect(e.names).toContainEqual({
      name: 'Ashari Realm',
      start: 'unknown',
      end: 'unknown (by 5A 931)',
      current: false,
      fact: expect.stringMatching(/^f_/),
    });
    expect(svc.search(WIKI, 'Ashari').facts).toContainEqual(
      expect.objectContaining({ formerly: true, value: 'Ashari Realm' }),
    );
  });

  it('the owner’s answers and decisions become rulings; retired descriptions a wiki-level list', () => {
    const rulings = svc.db.prepare('SELECT summary, words FROM rulings ORDER BY summary').all();
    expect(rulings).toEqual([
      {
        summary: 'Mehrana al-Khalid: birthplace',
        words: 'She was born in Ashar; Tidegate is where she grew up.',
      },
      { summary: 'Tarek Voss: intentional (two ages given)', words: 'Deliberate: he lies about his age.' },
    ]);
    const retired = svc.db.prepare('SELECT subject, terms, replacement_term FROM retired_descriptions').all();
    expect(retired).toEqual([
      { subject: 'Mehrana al-Khalid', terms: '["silver-haired"]', replacement_term: 'dark-haired' },
    ]);
  });

  it('every write is an importer revision, applied', () => {
    const authors = svc.db.prepare("SELECT DISTINCT author FROM revisions WHERE state = 'applied'").all();
    expect(authors).toEqual([{ author: 'importer' }]);
    expect(r.revisions).toBeGreaterThan(0);
  });
});

describe('re-running', () => {
  it('changes nothing when nothing changed (idempotent)', async () => {
    const { f, svc } = await imported();
    const before = svc.db.prepare('SELECT COUNT(*) AS n FROM revisions').get();
    const r2 = await runImport(svc, new BridgeReader(f.db), f.world, { wiki: WIKI });
    expect(r2.failures).toEqual([]);
    expect(r2.revisions).toBe(0);
    expect(r2.entities.created + r2.entities.updated).toBe(0);
    expect(svc.db.prepare('SELECT COUNT(*) AS n FROM revisions').get()).toEqual(before);
  });

  it('a change snapshot re-imports only the pages it captured', async () => {
    const { f, svc } = await imported();
    const bio = { ...f.specs.get('bio')! };
    bio.docs = [
      {
        id: 'd-bio',
        name: 'Main',
        blocks: [
          { id: 'b1', kind: 'paragraph', content: [{ text: 'Mehrana was born in Ashar, by the river.' }] },
        ],
      },
    ];
    // Ashar changes too, but is not in the run's pages: it must not be written.
    const ashar = { ...f.specs.get('ashar')! };
    ashar.docs = [
      {
        id: 'd-ashar',
        name: 'Main',
        blocks: [{ id: 'k1', kind: 'paragraph', content: [{ text: 'A river kingdom, changed.' }] }],
      },
    ];
    f.world.addSnapshot('change', Date.UTC(2026, 11, 12, 1), [
      entryOf(f.world, bio),
      entryOf(f.world, ashar),
    ]);
    const blockUid = svc.entity(WIKI, 'Mehrana al-Khalid').documents.find((d) => d.name === 'Biography')!.uid;
    const r = await runImport(svc, new BridgeReader(f.db), f.world, {
      wiki: WIKI,
      only: new Set(['bio']),
      kind: 'change',
    });
    expect(r.failures).toEqual([]);
    expect(r.entities.updated).toBe(1);
    expect(svc.document(blockUid).blocks[0]!.text).toBe('Mehrana was born in Ashar, by the river.');
    expect(blocksOf(svc, 'Kingdom of Ashar', 'Polity Reference')[0]).toMatchObject({
      content: [{ text: 'A river kingdom.' }],
    });
    // The block kept its uid (its LegendKeeper id keys it).
    const run = svc.db.prepare('SELECT kind, pages FROM import_runs ORDER BY id DESC LIMIT 1').get();
    expect(run).toMatchObject({ kind: 'change' });
  });

  it('a check (dry run) writes nothing and reports the drift', async () => {
    const { f, svc } = await imported();
    const ashar = { ...f.specs.get('ashar')! };
    ashar.docs = [
      {
        id: 'd-ashar',
        name: 'Main',
        blocks: [{ id: 'k1', kind: 'paragraph', content: [{ text: 'Changed.' }] }],
      },
    ];
    f.world.addSnapshot('change', Date.UTC(2026, 11, 12, 1), [entryOf(f.world, ashar)]);
    const revs = svc.db.prepare('SELECT COUNT(*) AS n FROM revisions').get();
    const r = await runImport(svc, new BridgeReader(f.db), f.world, {
      wiki: WIKI,
      dryRun: true,
      kind: 'check',
    });
    expect(r.drift.map((d) => d.subject)).toEqual(['Kingdom of Ashar']);
    expect(svc.db.prepare('SELECT COUNT(*) AS n FROM revisions').get()).toEqual(revs);
  });

  it('reads the bridge database only through SELECTs (a read-only handle refuses writes)', async () => {
    const f = buildFixture();
    const before = f.db.prepare('SELECT total_changes() AS n').get();
    const svc = WikiService.open(':memory:');
    await runImport(svc, new BridgeReader(f.db), f.world, { wiki: WIKI, project: PROJECT });
    expect(f.db.prepare('SELECT total_changes() AS n').get()).toEqual(before);
  });
});
