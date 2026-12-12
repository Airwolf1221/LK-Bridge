/**
 * W1 (ADR 0104): how big Arkona is, measured from the bridge's snapshot store, so the wiki's fixture world and its
 * performance budgets rest on real sizes rather than estimates. Read-only, and it prints counts only: no page name, no
 * text, no id ever leaves the server.
 *
 * Run it on the server as the service user (it needs to read /var/lib/lk-bridge):
 *
 *   sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run --silent wiki:measure
 *
 * If SNAPSHOT_DIR is set in /etc/lk-bridge/lk-bridge.env, pass it (lk-run.sh exports DB_PATH only):
 *
 *   sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run --silent wiki:measure -- --snapshots /path/to/snapshots
 *
 * What it reads: the newest complete full snapshot of each project (the `snapshots` and `snapshot_pieces` tables,
 * opened read-only), then each of that snapshot's document and sidebar objects from the store (gzip JSON, read, never
 * written). Images are counted from the piece sizes, without reading them. Nothing is written: the database is opened
 * with `readonly` and `fileMustExist`, and the store is only read.
 *
 * Output: a table for reading, then the same counts as one JSON line (`--json` prints the JSON only).
 */
import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

export interface Distribution {
  readonly count: number;
  readonly total: number;
  readonly p50: number;
  readonly p95: number;
  readonly max: number;
}

export interface WorldCounts {
  readonly project: string;
  readonly snapshot: { readonly kind: string; readonly takenAt: string; readonly pages: number };
  readonly pages: number;
  readonly documents: number;
  readonly documentsByType: Readonly<Record<string, number>>;
  /** Top-level blocks of page documents, and every block at any depth. */
  readonly blocks: { readonly topLevel: number; readonly all: number };
  /** Characters of text per page document (the text of its runs). */
  readonly textPerDocument: Distribution;
  /** Characters of text by top-level block kind. */
  readonly charactersByKind: Readonly<Record<string, number>>;
  /** Characters per top-level block. */
  readonly textPerBlock: Distribution;
  /** Mentions (links to other pages) in page text. */
  readonly mentions: number;
  readonly images: { readonly count: number; readonly bytes: number; readonly libraryAssets: number };
  /** Infobox rows (key-value properties) and linked-page items in sidebars: the facts the bridge reads today. */
  readonly facts: { readonly infoboxRows: number; readonly linkItems: number; readonly sidebars: number };
  /** Chronology: timeline events, and rows of tables in page documents (the chronology ages are tables). */
  readonly chronology: {
    readonly timelineEvents: number;
    readonly tableRows: number;
    readonly tables: number;
  };
  /** Objects the store did not have (a partial store is reported, never guessed around). */
  readonly unreadable: number;
}

function distribution(values: number[]): Distribution {
  const v = [...values].sort((a, b) => a - b);
  const at = (q: number) => (v.length === 0 ? 0 : v[Math.min(v.length - 1, Math.floor(q * v.length))]!);
  return {
    count: v.length,
    total: v.reduce((a, b) => a + b, 0),
    p50: at(0.5),
    p95: at(0.95),
    max: v.length === 0 ? 0 : v[v.length - 1]!,
  };
}

/**
 * The text characters under a block (its runs' `text`), its mentions, and its blocks at any depth. A block's inline
 * runs are in `content` and its nested blocks (list items, table rows and cells, layout columns) in `children`, as the
 * bridge's documents hold them (src/markdown/limits.ts); W1's walk followed `content` only, so lists, tables and layouts
 * were never entered (W2a part 1).
 */
export function walk(
  block: unknown,
  acc: { chars: number; mentions: number; blocks: number; rows: number; tables: number },
) {
  if (!isObj(block)) return;
  if (typeof block.kind === 'string') {
    acc.blocks++;
    if (block.kind === 'tableRow') acc.rows++;
    if (block.kind === 'table') acc.tables++;
  }
  if (typeof block.text === 'string') acc.chars += block.text.length;
  if (isObj(block.mention)) acc.mentions++;
  if (Array.isArray(block.content)) for (const c of block.content) walk(c, acc);
  if (Array.isArray(block.children)) for (const c of block.children) walk(c, acc);
}

export interface MeasureOptions {
  /** The snapshot store's directory; default `snapshots/` next to the database. */
  readonly snapshotDir?: string;
}

/** Measures every project's newest complete full snapshot (else its newest complete snapshot of any kind). */
export function measureWorld(dbPath: string, o: MeasureOptions = {}): WorldCounts[] {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    const dir = o.snapshotDir ?? join(dirname(dbPath), 'snapshots');
    const read = (sha: string): unknown => {
      const bytes = readFileSync(join(dir, 'objects', sha.slice(0, 2), `${sha}.gz`));
      return JSON.parse(gunzipSync(bytes).toString('utf8')) as unknown;
    };
    const projects = db
      .prepare<[], { project_id: string }>(
        "SELECT DISTINCT project_id FROM snapshots WHERE state = 'complete'",
      )
      .all();
    const out: WorldCounts[] = [];
    for (const { project_id: project } of projects) {
      const snap = db
        .prepare<[string], { id: string; kind: string; taken_at: number; pages: number }>(
          `SELECT id, kind, taken_at, pages FROM snapshots WHERE project_id = ? AND state = 'complete'
           ORDER BY (kind = 'full') DESC, taken_at DESC LIMIT 1`,
        )
        .get(project);
      if (!snap) continue;
      const pieces = db
        .prepare<
          [string],
          { page_id: string; piece: string; doc_type: string | null; sha256: string | null; size: number }
        >('SELECT page_id, piece, doc_type, sha256, size FROM snapshot_pieces WHERE snapshot_id = ?')
        .all(snap.id);
      const pages = new Set<string>();
      const byType: Record<string, number> = {};
      const byKind: Record<string, number> = {};
      const perDoc: number[] = [];
      const perBlock: number[] = [];
      let documents = 0;
      let topLevel = 0;
      let all = 0;
      let mentions = 0;
      let images = 0;
      let imageBytes = 0;
      let assets = 0;
      let infoboxRows = 0;
      let linkItems = 0;
      let sidebars = 0;
      let events = 0;
      let rows = 0;
      let tables = 0;
      let unreadable = 0;
      for (const p of pieces) {
        if (p.piece === 'deleted') continue;
        if (p.piece === 'resource') pages.add(p.page_id);
        if (p.piece === 'image') {
          images++;
          imageBytes += p.size;
          continue;
        }
        if (p.piece === 'asset') {
          assets++;
          continue;
        }
        if ((p.piece !== 'document' && p.piece !== 'sidebar') || !p.sha256) continue;
        let piece: unknown;
        try {
          piece = read(p.sha256);
        } catch {
          unreadable++;
          continue;
        }
        if (!isObj(piece)) continue;
        if (p.piece === 'sidebar') {
          sidebars++;
          for (const prop of Array.isArray(piece.properties) ? piece.properties : []) {
            if (!isObj(prop)) continue;
            if (Array.isArray(prop.rows)) infoboxRows += prop.rows.length;
            if (Array.isArray(prop.items)) linkItems += prop.items.length;
          }
          continue;
        }
        documents++;
        const type =
          p.doc_type ??
          (isObj(piece.settings) && typeof piece.settings.type === 'string'
            ? piece.settings.type
            : 'unknown');
        byType[type] = (byType[type] ?? 0) + 1;
        if (Array.isArray(piece.events)) events += piece.events.length;
        if (!Array.isArray(piece.blocks)) continue;
        let docChars = 0;
        for (const b of piece.blocks) {
          const acc = { chars: 0, mentions: 0, blocks: 0, rows: 0, tables: 0 };
          walk(b, acc);
          topLevel++;
          all += acc.blocks;
          mentions += acc.mentions;
          rows += acc.rows;
          tables += acc.tables;
          docChars += acc.chars;
          perBlock.push(acc.chars);
          const kind = isObj(b) && typeof b.kind === 'string' ? b.kind : 'unknown';
          byKind[kind] = (byKind[kind] ?? 0) + acc.chars;
        }
        perDoc.push(docChars);
      }
      out.push({
        project,
        snapshot: { kind: snap.kind, takenAt: new Date(snap.taken_at).toISOString(), pages: snap.pages },
        pages: pages.size,
        documents,
        documentsByType: byType,
        blocks: { topLevel, all },
        textPerDocument: distribution(perDoc),
        charactersByKind: byKind,
        textPerBlock: distribution(perBlock),
        mentions,
        images: { count: images, bytes: imageBytes, libraryAssets: assets },
        facts: { infoboxRows, linkItems, sidebars },
        chronology: { timelineEvents: events, tableRows: rows, tables },
        unreadable,
      });
    }
    return out;
  } finally {
    db.close();
  }
}

const n = (x: number) => x.toLocaleString('en-GB');

export function report(c: WorldCounts): string {
  const d = (x: Distribution) =>
    `${n(x.total)} total; median ${n(x.p50)}, p95 ${n(x.p95)}, largest ${n(x.max)}`;
  const lines = [
    `Project ${c.project}: ${c.snapshot.kind} snapshot of ${c.snapshot.takenAt}`,
    `  pages                 ${n(c.pages)}`,
    `  documents             ${n(c.documents)} (${Object.entries(c.documentsByType)
      .map(([k, v]) => `${k} ${n(v)}`)
      .join(', ')})`,
    `  blocks                ${n(c.blocks.topLevel)} top-level, ${n(c.blocks.all)} at any depth`,
    `  text per document     ${d(c.textPerDocument)} characters`,
    `  text per block        ${d(c.textPerBlock)} characters`,
    `  characters by kind    ${Object.entries(c.charactersByKind)
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `${k} ${n(v)}`)
      .join(', ')}`,
    `  mentions              ${n(c.mentions)}`,
    `  images                ${n(c.images.count)} on pages, ${n(c.images.bytes)} bytes; ${n(c.images.libraryAssets)} library assets`,
    `  facts                 ${n(c.facts.infoboxRows)} infobox rows, ${n(c.facts.linkItems)} linked-page items, in ${n(c.facts.sidebars)} sidebars`,
    `  chronology            ${n(c.chronology.timelineEvents)} timeline events; ${n(c.chronology.tableRows)} table rows in ${n(c.chronology.tables)} tables`,
  ];
  if (c.unreadable > 0) lines.push(`  unreadable objects    ${n(c.unreadable)} (the store is missing them)`);
  return lines.join('\n');
}

function main(argv: readonly string[]): number {
  const json = argv.includes('--json');
  const at = argv.indexOf('--snapshots');
  const snapshotDir = at >= 0 ? argv[at + 1] : process.env.SNAPSHOT_DIR;
  const dbPath = process.env.DB_PATH ?? './data/bridge.db';
  const counts = measureWorld(dbPath, snapshotDir ? { snapshotDir } : {});
  if (counts.length === 0) {
    console.error(
      'No complete snapshot in this database: take a full snapshot first (dashboard, Snapshots).',
    );
    return 1;
  }
  if (!json) for (const c of counts) console.log(`${report(c)}\n`);
  console.log(JSON.stringify(counts));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
