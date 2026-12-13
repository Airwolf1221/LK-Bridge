/**
 * OPS1 amendment (ADR 0111): `npm run db:sizes -- --db <file>` prints a bridge database's largest tables and indexes
 * (SQLite's dbstat) with their rows, read-only, from a database file or a compressed backup copy.
 */
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runSizes } from '../../src/db/sizes.js';

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'lkb-db-sizes-'));
  file = join(dir, 'bridge.db');
  const db = new Database(file);
  db.exec(`
    CREATE TABLE big (id INTEGER PRIMARY KEY, body TEXT);
    CREATE INDEX big_body ON big (body);
    CREATE TABLE small (k TEXT PRIMARY KEY, v TEXT);
  `);
  const ins = db.prepare('INSERT INTO big (body) VALUES (?)');
  db.transaction(() => {
    for (let i = 0; i < 2000; i++) ins.run(`${'x'.repeat(200)}-${i}`);
  })();
  db.prepare("INSERT INTO small VALUES ('a', 'b')").run();
  db.close();
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const run = async (args: string[]) => {
  const out: string[] = [];
  const code = await runSizes(args, (s) => out.push(s));
  return { code, text: out.join('\n') };
};

describe('npm run db:sizes', () => {
  it('lists the largest tables and indexes, largest first, with their rows, and changes nothing', async () => {
    const before = readFileSync(file);
    const mtime = statSync(file).mtimeMs;
    const r = await run(['--db', file]);
    expect(r.code).toBe(0);
    const rows = r.text.split('\n').filter((l) => /^ {2}\S/.test(l) && !/^ {2}name /.test(l));
    // The two largest are the big table and its index (whichever is larger), each with the table's rows.
    expect(rows.slice(0, 2).sort()).toEqual([
      expect.stringMatching(/^ {2}big +table +[\d.]+ MB +[\d.]+% +2,000$/),
      expect.stringMatching(/^ {2}big_body +index +[\d.]+ MB +[\d.]+% +2,000 \(of big\)$/),
    ]);
    // Largest first.
    const mb = rows.map((l) => Number(/([\d.]+) MB/.exec(l)![1]));
    expect([...mb].sort((a, b) => b - a)).toEqual(mb);
    expect(r.text).toMatch(/sqlite_autoindex_small_1 +index .* 1 \(of small\)/);
    expect(r.text).toMatch(/^.*bridge\.db: [\d.]+ MB \(\d+ pages of \d+ bytes; \d+ free\)/);
    expect(readFileSync(file)).toEqual(before);
    expect(statSync(file).mtimeMs).toBe(mtime);
  });

  it('reads a compressed backup copy, and keeps to --top', async () => {
    const gz = join(dir, 'nightly-20261213T041500Z.db.gz');
    writeFileSync(gz, gzipSync(readFileSync(file)));
    const r = await run(['--db', gz, '--top', '1']);
    expect(r.code).toBe(0);
    expect(r.text).toMatch(/Unpacking .*\.db\.gz to a temporary file/);
    expect(r.text).toMatch(/The 1 largest tables and indexes:/);
    expect(r.text).not.toMatch(/small/);
    expect(r.text.split('\n').filter((l) => /^ {2}big/.test(l))).toHaveLength(1);
  });

  it('says how to use it, and when there is no file', async () => {
    expect((await run([])).code).toBe(2);
    const r = await run(['--db', join(dir, 'missing.db')]);
    expect(r.code).toBe(1);
    expect(r.text).toMatch(/no file at/);
  });
});
