/**
 * OPS1 amendment (ADR 0111): what takes the room in a bridge database, for the owner to decide what to do about its
 * growth (the compressed copy grew by 35% between 1 and 13 December 2026). Read-only, meant for a backup copy:
 *
 *   npm run db:sizes -- --db /var/lib/lk-bridge/backups/nightly-<UTC time>.db.gz   (unpacked to a temporary file first)
 *   npm run db:sizes -- --db <file>.db [--top 20]
 *
 * It prints the ten largest tables and indexes by SQLite's own page count (the dbstat table), each with its share of the
 * file and its rows (an index: its table's rows). It opens the file read-only and changes nothing; no retention is
 * changed by it or anywhere in OPS1: the owner decides once the numbers are in.
 */
import { createReadStream, createWriteStream, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import { createGunzip } from 'node:zlib';
import Database from 'better-sqlite3';

export interface SizeRow {
  readonly name: string;
  readonly kind: 'table' | 'index';
  /** The table an index belongs to (a table: itself). */
  readonly table: string;
  readonly bytes: number;
  readonly share: number;
  readonly rows: number | null;
}

export interface SizesReport {
  readonly file: string;
  readonly fileBytes: number;
  readonly pageSize: number;
  readonly pages: number;
  readonly freePages: number;
  readonly top: SizeRow[];
}

/** The largest tables and indexes of an open database (read-only queries only). */
export function databaseSizes(db: Database.Database, file: string, top = 10): SizesReport {
  const pageSize = db.pragma('page_size', { simple: true }) as number;
  const pages = db.pragma('page_count', { simple: true }) as number;
  const freePages = db.pragma('freelist_count', { simple: true }) as number;
  const fileBytes = pageSize * pages;
  const sized = db
    .prepare('SELECT name, SUM(pgsize) AS bytes FROM dbstat GROUP BY name ORDER BY bytes DESC, name')
    .all() as { name: string; bytes: number }[];
  const schema = new Map(
    (
      db.prepare("SELECT name, type, tbl_name FROM sqlite_schema WHERE type IN ('table', 'index')").all() as {
        name: string;
        type: 'table' | 'index';
        tbl_name: string;
      }[]
    ).map((r) => [r.name, r]),
  );
  const counts = new Map<string, number | null>();
  const rowsOf = (table: string): number | null => {
    if (!counts.has(table)) {
      try {
        const r = db.prepare(`SELECT count(*) AS n FROM "${table.replace(/"/g, '""')}"`).get() as {
          n: number;
        };
        counts.set(table, r.n);
      } catch {
        counts.set(table, null);
      }
    }
    return counts.get(table) ?? null;
  };
  const rows: SizeRow[] = [];
  for (const s of sized) {
    if (rows.length >= top) break;
    const meta = schema.get(s.name);
    // sqlite_schema itself, and an index SQLite made for a constraint (sqlite_autoindex_…), are named by the table.
    const kind: SizeRow['kind'] = meta?.type ?? (s.name.startsWith('sqlite_autoindex_') ? 'index' : 'table');
    const table = meta?.tbl_name ?? s.name.replace(/^sqlite_autoindex_(.+)_\d+$/, '$1');
    rows.push({
      name: s.name,
      kind,
      table,
      bytes: s.bytes,
      share: fileBytes > 0 ? s.bytes / fileBytes : 0,
      rows: rowsOf(table),
    });
  }
  return { file, fileBytes, pageSize, pages, freePages, top: rows };
}

export function formatSizes(r: SizesReport): string {
  const mb = (n: number) => `${(n / 1_000_000).toFixed(1)} MB`;
  const lines = [
    `${r.file}: ${mb(r.fileBytes)} (${r.pages.toLocaleString('en-GB')} pages of ${r.pageSize} bytes; ${r.freePages.toLocaleString('en-GB')} free)`,
    '',
    `The ${r.top.length} largest tables and indexes:`,
    '',
  ];
  const w = Math.max(4, ...r.top.map((x) => x.name.length));
  lines.push(`  ${'name'.padEnd(w)}  kind   ${'size'.padStart(10)}  share  rows`);
  for (const x of r.top)
    lines.push(
      `  ${x.name.padEnd(w)}  ${x.kind.padEnd(5)}  ${mb(x.bytes).padStart(10)}  ${`${(x.share * 100).toFixed(1)}%`.padStart(5)}  ${
        x.rows === null ? '?' : x.rows.toLocaleString('en-GB')
      }${x.kind === 'index' ? ` (of ${x.table})` : ''}`,
    );
  return lines.join('\n');
}

export async function runSizes(argv: readonly string[], out: (s: string) => void): Promise<number> {
  const at = argv.indexOf('--db');
  const file = at >= 0 ? argv[at + 1] : undefined;
  const topAt = argv.indexOf('--top');
  const top = topAt >= 0 ? Number(argv[topAt + 1]) : 10;
  if (!file || !Number.isInteger(top) || top < 1) {
    out(
      'usage: npm run db:sizes -- --db <file.db | file.db.gz> [--top N]   (read-only; best run on a backup copy)',
    );
    return 2;
  }
  try {
    statSync(file);
  } catch {
    out(`ERROR: no file at ${file}.`);
    return 1;
  }
  let tmp: string | null = null;
  let path = file;
  try {
    if (file.endsWith('.gz')) {
      tmp = mkdtempSync(join(tmpdir(), 'lkb-db-sizes-'));
      path = join(tmp, basename(file).replace(/\.gz$/, ''));
      out(`Unpacking ${file} to a temporary file ...`);
      await pipeline(createReadStream(file), createGunzip(), createWriteStream(path, { mode: 0o600 }));
    }
    const db = new Database(path, { readonly: true, fileMustExist: true });
    try {
      out(formatSizes(databaseSizes(db, file, top)));
    } finally {
      db.close();
    }
    return 0;
  } catch (e) {
    out(`ERROR: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  } finally {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void runSizes(process.argv.slice(2), (s) => process.stdout.write(`${s}\n`)).then((c) => process.exit(c));
}
