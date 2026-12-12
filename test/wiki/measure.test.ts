/**
 * W1 (ADR 0104): the measurement script reads a snapshot store and reports counts only. A tiny store is built here
 * (two pages, a timeline, an image); the script must count it exactly, write nothing, and print no name or text.
 */
import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { measureWorld, report } from '../../src/wiki/measure.js';

let dir = '';
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = '';
});

function store() {
  dir = mkdtempSync(join(tmpdir(), 'wiki-measure-'));
  const dbPath = join(dir, 'bridge.db');
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE snapshots (id TEXT PRIMARY KEY, project_id TEXT, kind TEXT, state TEXT, taken_at INTEGER, pages INTEGER);
    CREATE TABLE snapshot_pieces (snapshot_id TEXT, project_id TEXT, page_id TEXT, piece TEXT, ref TEXT DEFAULT '',
      doc_type TEXT, name TEXT, sha256 TEXT, size INTEGER DEFAULT 0, taken_at INTEGER);`);
  const put = (piece: unknown) => {
    const bytes = Buffer.from(JSON.stringify(piece));
    const sha = createHash('sha256').update(bytes).digest('hex');
    mkdirSync(join(dir, 'snapshots', 'objects', sha.slice(0, 2)), { recursive: true });
    writeFileSync(join(dir, 'snapshots', 'objects', sha.slice(0, 2), `${sha}.gz`), gzipSync(bytes));
    return sha;
  };
  const para = (text: string) => ({ kind: 'paragraph', content: [{ text }] });
  db.prepare("INSERT INTO snapshots VALUES ('s1', 'arkona', 'full', 'complete', 1765500000000, 2)").run();
  db.prepare("INSERT INTO snapshots VALUES ('s0', 'arkona', 'change', 'complete', 1765600000000, 1)").run();
  const piece = db.prepare('INSERT INTO snapshot_pieces VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)');
  piece.run(
    's1',
    'arkona',
    'p1',
    'resource',
    '',
    null,
    'Mehrana al-Azraq',
    put({ name: 'Mehrana al-Azraq' }),
    10,
  );
  piece.run('s1', 'arkona', 'p2', 'resource', '', null, 'Hamadan', put({ name: 'Hamadan' }), 10);
  piece.run(
    's1',
    'arkona',
    'p1',
    'sidebar',
    '',
    null,
    null,
    put({
      properties: [
        { kind: 'keyValue', rows: [{}, {}, {}] },
        { kind: 'resourceLink', items: [{}] },
      ],
    }),
    10,
  );
  piece.run(
    's1',
    'arkona',
    'p1',
    'document',
    'd1',
    'page',
    'Biography',
    put({
      settings: { type: 'page' },
      blocks: [
        para('Born in Al-Qudah.'), // 17
        { kind: 'heading', content: [{ text: 'Youth' }] }, // 5
        {
          kind: 'paragraph',
          content: [{ text: 'She met ' }, { text: 'Leyla', mention: { resourceId: 'p3' } }],
        }, // 13
      ],
    }),
    100,
  );
  piece.run(
    's1',
    'arkona',
    'p2',
    'document',
    'd2',
    'page',
    'Chronology',
    put({
      settings: { type: 'page' },
      // W2a part 1: nested blocks live in `children` (src/markdown/limits.ts), runs in `content`.
      blocks: [
        {
          kind: 'table',
          children: [
            { kind: 'tableRow', children: [{ kind: 'tableCell', children: [para('611')] }] },
            { kind: 'tableRow', children: [{ kind: 'tableCell', children: [para('612')] }] },
          ],
        },
        {
          kind: 'bulletList',
          children: [
            {
              kind: 'listItem',
              children: [
                para('One'), // 3
                {
                  kind: 'orderedList',
                  children: [
                    { kind: 'listItem', children: [para('Two')] }, // 3
                    {
                      kind: 'listItem',
                      children: [
                        { kind: 'paragraph', content: [{ text: 'Al', mention: { resourceId: 'p1' } }] },
                      ],
                    }, // 2, a mention
                  ],
                },
              ],
            },
          ],
        },
        {
          kind: 'layout',
          children: [
            { kind: 'layoutColumn', children: [para('Left')] }, // 4
            { kind: 'layoutColumn', children: [{ kind: 'heading', content: [{ text: 'Right' }] }] }, // 5
          ],
        },
      ],
    }),
    100,
  );
  piece.run(
    's1',
    'arkona',
    'p2',
    'document',
    'd3',
    'timeline',
    'Timeline',
    put({ settings: { type: 'timeline' }, lanes: [], events: [{}, {}, {}, {}] }),
    10,
  );
  piece.run('s1', 'arkona', 'p2', 'image', 'https://img/1', null, null, 'aa', 5000);
  piece.run('s1', 'arkona', 'lib', 'asset', 'a1', null, null, 'bb', 7000);
  db.close();
  return dbPath;
}

describe('measuring the world from the snapshot store', () => {
  it('counts pages, documents, blocks, text, images, facts and chronology from the newest full snapshot', () => {
    const dbPath = store();
    const before = readdirSync(dir).map((f) => [f, statSync(join(dir, f)).mtimeMs]);
    const [c] = measureWorld(dbPath);
    expect(c).toMatchObject({
      project: 'arkona',
      snapshot: { kind: 'full', pages: 2 },
      pages: 2,
      documents: 3,
      documentsByType: { page: 2, timeline: 1 },
      // Biography 3; the table 7 (a table, 2 rows, 2 cells, 2 paragraphs); the lists 8 (the outer
      // list, its item and paragraph, the inner list, its 2 items and their 2 paragraphs); the layout 5.
      blocks: { topLevel: 6, all: 3 + 7 + 8 + 5 },
      textPerDocument: { count: 2, total: 35 + 6 + 8 + 9, max: 35 },
      charactersByKind: { paragraph: 30, heading: 5, table: 6, bulletList: 8, layout: 9 },
      mentions: 2,
      images: { count: 1, bytes: 5000, libraryAssets: 1 },
      facts: { infoboxRows: 3, linkItems: 1, sidebars: 1 },
      chronology: { timelineEvents: 4, tableRows: 2, tables: 1 },
      unreadable: 0,
    });
    // Read-only: no file in the directory changed, and no -wal or -journal file was created.
    expect(readdirSync(dir).map((f) => [f, statSync(join(dir, f)).mtimeMs])).toEqual(before);
    // Counts only: no name and no text in what it prints.
    const printed = report(c!) + JSON.stringify(c);
    for (const secret of ['Mehrana', 'Hamadan', 'Biography', 'Qudah', 'Leyla', 'p1', 'd1', 'img/1'])
      expect(printed).not.toContain(secret);
  });
});
