/**
 * W7a.1 (ADR 0145): the generator of the frozen fixture worlds. Run once, while the importer still existed, to store
 * each world the tests used to build by running the importer (and, for the map worlds, the map import) over an
 * in-memory snapshot. Each world is stored in test/fixtures/wiki-worlds/ as:
 *
 * - `<name>.sqlite.gz`: the wiki's database exactly as the import left it (SQLite's own file, gzipped);
 * - `<name>.json`: what the world is, its schema (the migrations applied), the wiki's slug and the import's report;
 * - `<name>.images.json.gz` (worlds with images): the image store's files, by their path under the image directory.
 *
 * The tests open them with test/wiki/frozen/worlds.ts, which migrates them forward as a live wiki is migrated at the
 * bridge's start. This file goes with the importer (W7a's removal): nothing can regenerate the worlds once it has
 * gone. A later migration keeps them current by running on them in every test; `refreeze.ts` stores them migrated
 * forward when the owner of a change wants the stored files to catch up (ADR 0145, "Keeping the frozen worlds current").
 *
 *   npx tsx test/wiki/frozen/freeze.ts [name ...]     every world, or the ones named
 *
 * Each world is built exactly as the tests built it before W7a.1 (the same fixture, the same import options, the same
 * schema set-up for the migration tests' worlds).
 */
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runMigrations } from '../../../src/db/migrate.js';
import { openDatabase, type Db } from '../../../src/db/open.js';
import { WIKI_APPLICATION_ID, wikiMigrationsDir } from '../../../src/wiki/db.js';
import { runImport } from '../../../src/wiki/import/importer.js';
import type { ImportReport } from '../../../src/wiki/import/report.js';
import { BridgeReader } from '../../../src/wiki/import/source.js';
import { importLkMaps } from '../../../src/wiki/maps/lk-import.js';
import { WikiService } from '../../../src/wiki/service.js';
import { buildFixture, entryOf, PROJECT, pageSpecs, type PageSpec } from '../import/fixture.js';
import { buildRealShaped } from '../import/realshape.js';
import { buildW2a2 } from '../import/w2a2world.js';
import { importedMapWorld, mapSpecs, png } from '../maps/map-world.js';
import { importedImageWorld } from '../w5a-world.js';
import { storeWorld, WORLDS, type WorldName } from './worlds.js';

const t = (text: string) => ({ text });

export interface Built {
  readonly db: Db;
  readonly report: ImportReport;
  readonly imageDir?: string;
}

/** A wiki database at the schema the given migration files make, as the migration tests made it. */
function atSchema(keep: (file: string) => boolean, o: { sideColumns?: boolean } = {}): Db {
  const dir = mkdtempSync(join(tmpdir(), 'wiki-freeze-schema-'));
  for (const f of readdirSync(wikiMigrationsDir()).filter((f) => /^\d{4}_.*\.sql$/.test(f) && keep(f)))
    copyFileSync(join(wikiMigrationsDir(), f), join(dir, f));
  const db = openDatabase(':memory:', { allowWiki: true });
  db.pragma(`application_id = ${WIKI_APPLICATION_ID}`);
  runMigrations(db, `${dir}/`);
  rmSync(dir, { recursive: true, force: true });
  // W4g.2 (ADR 0138): the side columns of 0023, which the import writes; the tests added them before importing.
  if (o.sideColumns)
    db.exec('ALTER TABLE facts ADD COLUMN side_text TEXT; ALTER TABLE facts ADD COLUMN side_entity INTEGER;');
  return db;
}

/** The fixture world (test/wiki/import/fixture.ts) imported into a wiki. */
async function imported(
  svc: WikiService,
  o: { wiki?: string; guard?: boolean; specs?: PageSpec[] } = {},
): Promise<Built> {
  const f = buildFixture(o.specs ? { specs: o.specs } : {});
  const report = await runImport(svc, new BridgeReader(f.db), f.world, {
    wiki: o.wiki ?? 'arkona',
    ...(o.guard === false ? { guard: false } : {}),
  });
  return { db: svc.db, report };
}

/** A world the round-trip tests built themselves, imported as they imported it (`guard: false`). */
async function importedFrom(f: ReturnType<typeof buildFixture>): Promise<Built> {
  const svc = WikiService.open(':memory:');
  const report = await runImport(svc, new BridgeReader(f.db), f.world, { wiki: 'arkona', guard: false });
  return { db: svc.db, report };
}

/** A world at an older schema, the fixture imported into it (`guard: false`, as the migration tests imported). */
const before =
  (keep: (file: string) => boolean, o: { sideColumns?: boolean } = {}) =>
  () =>
    imported(new WikiService(atSchema(keep, o)), { guard: false });

/** tools.test.ts's large ledger: a table of 2,000 rows under its head, and a block of 25,000 characters. */
function bigLedgerSpecs(): PageSpec[] {
  const ROWS = 2_000;
  const cell = (id: string, text: string) => ({
    id,
    kind: 'tableCell',
    ...(id.startsWith('h') ? { header: true } : {}),
    children: [{ id: `${id}p`, kind: 'paragraph', content: [{ text }] }],
  });
  const rows = [
    { id: 'hr', kind: 'tableRow', children: [cell('h1', 'Event'), cell('h2', 'Date')] },
    ...Array.from({ length: ROWS }, (_, i) => ({
      id: `r${i}`,
      kind: 'tableRow',
      children: [
        cell(`r${i}a`, `Row ${i + 1}: ${'a long description of what happened '.repeat(2)}`),
        cell(`r${i}b`, `5A ${i}`),
      ],
    })),
  ];
  return [
    { id: 'root', parentId: null, name: 'AI REPOSITORY' },
    {
      id: 'big',
      parentId: 'root',
      name: '[BSRC] Big Ledger',
      docs: [
        {
          id: 'd-big',
          name: 'Main',
          blocks: [
            { id: 'before', kind: 'paragraph', content: [{ text: 'Before the table.' }] },
            { id: 'tbl', kind: 'table', children: rows },
            { id: 'long', kind: 'paragraph', content: [{ text: 'word '.repeat(5_000) }] },
            { id: 'after', kind: 'paragraph', content: [{ text: 'After it all.' }] },
          ],
        },
      ],
    },
  ];
}

/** migration-0017.test.ts's world: a mononym's surname and an "Unresolved Material" section of three items. */
const UNRESOLVED_ITEMS = [
  'Whether she kept the seal of Ashar after the crossing.',
  'Who taught her the old Khalidi script.',
  'The year her first tutor died.',
];
export function unresolvedSpecs(): PageSpec[] {
  const row = (id: string, key: string, ...content: unknown[]) => ({ id, rank: id, key, content });
  const specs = pageSpecs();
  (specs.find((s) => s.id === 'core')!.rows as unknown[]).push(
    row('y', 'Family / Surname', t('None established (mononym)')),
  );
  const bio = specs.find((s) => s.id === 'bio')!.docs![0]!;
  bio.blocks!.push(
    { id: 'bu', kind: 'heading', level: 2, content: [t('Unresolved Material')] },
    {
      id: 'bul',
      kind: 'bulletList',
      children: UNRESOLVED_ITEMS.map((text, i) => ({
        id: `bul${i}`,
        kind: 'listItem',
        children: [{ id: `bul${i}p`, kind: 'paragraph', content: [t(text)] }],
      })),
    },
  );
  return specs;
}

/** The map world (test/wiki/maps/map-world.ts) with its maps imported from the snapshot. */
async function maps(wiki: string): Promise<Built> {
  const w = await importedMapWorld({ wiki });
  await importLkMaps(w.svc, wiki, w.f.world, PROJECT);
  return { db: w.svc.db, report: w.imported, imageDir: w.dir };
}

/** How each world was built before W7a.1. */
export const BUILDERS: Record<WorldName, () => Promise<Built>> = {
  fixture: () => imported(WikiService.open(':memory:')),
  'fixture-test': () => imported(WikiService.open(':memory:'), { wiki: 'test' }),
  'real-shaped': () => importedFrom(buildRealShaped()),
  w2a2: () => importedFrom(buildW2a2()),
  'big-ledger': () => imported(WikiService.open(':memory:'), { specs: bigLedgerSpecs() }),
  unresolved: () => imported(WikiService.open(':memory:'), { guard: false, specs: unresolvedSpecs() }),
  images: async () => {
    const x = await importedImageWorld();
    return { db: x.svc.db, report: x.report, imageDir: x.dir };
  },
  maps: () => maps('arkona'),
  'maps-test': () => maps('test'),
  'before-0013': before((f) => f < '0013' || (f >= '0016' && f < '0022'), { sideColumns: true }),
  'before-0014': before((f) => f < '0014' || (f >= '0016' && f < '0022'), { sideColumns: true }),
  'before-0015': before((f) => f < '0015' || f >= '0016'),
  'before-0021': before((f) => f < '0021', { sideColumns: true }),
  'before-0022': before((f) => f < '0022', { sideColumns: true }),
  'before-0023': before((f) => f < '0023', { sideColumns: true }),
  'before-0024': before((f) => f < '0024'),
  'before-0025': before((f) => f < '0025'),
  'before-0026': before((f) => f < '0026'),
  'before-0027': before((f) => f < '0027'),
  'before-0028': before((f) => !f.startsWith('0028')),
  'before-0030': async () => {
    const svc = new WikiService(atSchema((f) => f < '0030'));
    const bytes = { a: await png(1000, 500, 10), b: await png(2000, 1000, 200), c: await png(600, 600, 120) };
    const f = buildFixture({ specs: mapSpecs(bytes) });
    f.world.snapshots.length = 0;
    f.world.manifests.clear();
    f.world.addSnapshot(
      'full',
      Date.UTC(2026, 11, 12),
      mapSpecs(bytes).map((s) => entryOf(f.world, s)),
    );
    const imageDir = mkdtempSync(join(tmpdir(), 'wiki-freeze-0030-'));
    const report = await runImport(svc, new BridgeReader(f.db), f.world, {
      wiki: 'arkona',
      guard: false,
      imageDir,
    });
    return { db: svc.db, report, imageDir };
  },
  'before-0031': before((f) => f < '0031'),
};

async function main(names: string[]): Promise<void> {
  const chosen = names.length ? names : (Object.keys(WORLDS) as WorldName[]);
  for (const name of chosen) {
    if (!(name in BUILDERS)) throw new Error(`no world named ${name}`);
    const built = await BUILDERS[name as WorldName]();
    const r = storeWorld(name as WorldName, built.db, built.report, built.imageDir);
    built.db.close();
    if (built.imageDir) rmSync(built.imageDir, { recursive: true, force: true });
    process.stdout.write(`${name}: ${r.bytes} bytes (${r.gzipped} gzipped), ${r.images} image files\n`);
  }
}

if (process.argv[1] && /freeze\.ts$/.test(process.argv[1])) {
  mkdirSync(join(import.meta.dirname, '../../fixtures/wiki-worlds'), { recursive: true });
  main(process.argv.slice(2)).catch((e: unknown) => {
    process.stderr.write(`${e instanceof Error ? (e.stack ?? e.message) : String(e)}\n`);
    process.exit(1);
  });
}
