/**
 * W2a (ADR 0105): the owner's commands for the import and the shadow period. Run on the server as the service user:
 *
 *   sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run --silent wiki:import -- --plan
 *   sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run --silent wiki:import -- --wiki /path/to/scratch-wiki.db
 *   sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run --silent wiki:shadow -- --wiki /path/to/scratch-wiki.db
 *
 * - `wiki:import --plan` (W2a.1, ADR 0106): classifies every page and writes nothing at all (no wiki file is needed or
 *   opened): the counts by disposition and by type with five example pages each, the dispositions-by-type table, and
 *   each governance page with what claimed it. It says whether a real import would refuse.
 * - `wiki:import`: imports the newest complete full snapshot, with the change snapshots after it laid over, into the
 *   wiki file named by --wiki (created and migrated when missing). Re-running it changes only what changed. With
 *   --check it writes nothing to the wiki (a drift check: what an import would change) and records only its run. A
 *   writing import whose plan is implausible (the sanity guard; thresholds WIKI_IMPORT_*) writes nothing and exits 3
 *   with the reasons.
 * - `wiki:shadow`: the shadow comparison report (the snapshots against the wiki, page by page). Writes nothing.
 * - W2b (ADR 0108): `wiki:import` also brings every image in, from the snapshot store's bytes, into the image
 *   directory: --images <dir>, default `wiki-images` beside the --wiki file (so a scratch wiki in a folder of its own
 *   keeps its images apart from the live ones); --no-images skips the image pass. This process holds no LegendKeeper client, so an image no
 *   snapshot holds stays missing and listed; the running bridge's shadow sync fetches it through the governor.
 *   --rulings <file.json> records the owner's rulings (identity, image authority) in the wiki before the import obeys
 *   them (ADR 0108).
 * - W3b (ADR 0114): a writing import into a primary wiki (the canon, WIKI_MODE=primary) is refused. `--rebuild
 *   --confirm-rebuild <wiki slug>` lays LegendKeeper over it all the same; the slug, typed by the owner, is the
 *   confirmation. A refusal exits 2 and says why. A dry run (--check) or a plan is never refused.
 * - `wiki:images`: the image completeness report (clean, or what is not). Writes nothing. --quick checks that each file
 *   exists without hashing it. Exits 0 when clean, 1 when not.
 *
 * Both read the bridge's database (DB_PATH, default ./data/bridge.db) read-only and the snapshot store's files
 * (--snapshots, or SNAPSHOT_DIR, or `snapshots` beside the database) without writing them, and make no LegendKeeper
 * request. Options: --project <name> (default: the bridge's default project), --report <file> (the full report as
 * JSON, written to that file), --json (print JSON only), --batch <pages per batch>.
 */
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { WikiService } from '../service.js';
import { completenessReport, summariseCompleteness } from '../images/completeness.js';
import { runImport } from './importer.js';
import { readRulingsFile } from './rulings.js';
import { summarisePlan } from './plan.js';
import { reportJson, summarise } from './report.js';
import { shadowCompare, summariseShadow } from './shadow.js';
import { BridgeReader, openBridgeReadOnly, storeSource } from './source.js';
import { WikiError } from '../store.js';
import { LOCKED_EXIT, lockForCommand } from '../writer-lock.js';

function arg(argv: readonly string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

export async function main(command: string, argv: readonly string[]): Promise<number> {
  const planOnly = command === 'import' && argv.includes('--plan');
  const wikiPath = planOnly ? ':memory:' : arg(argv, '--wiki');
  if (!wikiPath) {
    process.stderr.write(
      'Name the wiki file: --wiki /path/to/wiki.db (a scratch file for a first import).\n',
    );
    return 2;
  }
  // OPS3 (ADR 0115): one writer at a time. Every command here but a plan opens the wiki file (and may create and migrate
  // it), so each takes the writer lock beside it first; a second one refuses at once, naming the holder.
  const lock = planOnly ? null : lockForCommand(wikiPath, `wiki:${command} ${argv.join(' ')}`.trim());
  if (!planOnly && !lock) return LOCKED_EXIT;
  try {
    return await runLocked(command, argv, wikiPath, planOnly);
  } finally {
    lock?.release();
  }
}

async function runLocked(
  command: string,
  argv: readonly string[],
  wikiPath: string,
  planOnly: boolean,
): Promise<number> {
  const dbPath = process.env.DB_PATH ?? './data/bridge.db';
  const snapshots =
    arg(argv, '--snapshots') ?? process.env.SNAPSHOT_DIR ?? join(dirname(dbPath), 'snapshots');
  const project = arg(argv, '--project');
  const json = argv.includes('--json');
  const reportFile = arg(argv, '--report');
  const batch = arg(argv, '--batch');
  const bridgeDb = openBridgeReadOnly(dbPath);
  let refusedFresh = false;
  const fresh = !planOnly && !existsSync(wikiPath);
  // A plan opens no wiki file: it reads the bridge's calendar, and an in-memory wiki it never writes to.
  const svc = WikiService.open(wikiPath, planOnly ? {} : { bridgeDbPath: dbPath });
  try {
    const reader = new BridgeReader(bridgeDb);
    const source = storeSource(reader, snapshots);
    const images = argv.includes('--no-images')
      ? undefined
      : (arg(argv, '--images') ?? join(dirname(wikiPath === ':memory:' ? '.' : wikiPath), 'wiki-images'));
    if (command === 'images') {
      const p = reader.project(project);
      const slug = arg(argv, '--wiki-slug') ?? p.name;
      const raw = reader.setting('LK_ASSET_HOSTS');
      const hosts = (typeof raw === 'string' ? raw : '')
        .split(',')
        .map((h) => h.trim().toLowerCase())
        .filter(Boolean);
      const r = completenessReport(svc.db, slug, images ?? join(dirname(wikiPath), 'wiki-images'), {
        ...(hosts.length ? { hosts } : {}),
        verifyBytes: !argv.includes('--quick'),
      });
      if (reportFile) writeFileSync(reportFile, `${JSON.stringify(r, null, 2)}\n`);
      process.stdout.write(json ? `${JSON.stringify(r)}\n` : `${summariseCompleteness(r)}\n`);
      return r.clean ? 0 : 1;
    }
    if (command === 'import') {
      const check = argv.includes('--check');
      const rulingsFile = arg(argv, '--rulings');
      const rulings = rulingsFile ? readRulingsFile(rulingsFile) : undefined;
      const num = (key: string, dflt: number) => {
        const v = Number(reader.setting(key));
        return Number.isFinite(v) && v > 0 ? v : dflt;
      };
      const rebuild = argv.includes('--rebuild');
      if (rebuild && !check) {
        const primary = svc.db
          .prepare<[], { slug: string }>('SELECT slug FROM wikis WHERE primary_since IS NOT NULL')
          .all()
          .map((w) => w.slug);
        const confirmed = arg(argv, '--confirm-rebuild');
        if (!confirmed || !primary.includes(confirmed)) {
          process.stderr.write(
            primary.length
              ? `--rebuild lays LegendKeeper over a primary wiki, replacing what was written in it since. Confirm by ` +
                  `naming it: --confirm-rebuild ${primary.join(' or ')}. Take a backup first.\n`
              : '--rebuild is only for a primary wiki, and this file has none: run the import without it.\n',
          );
          return 2;
        }
      }
      let r: Awaited<ReturnType<typeof runImport>>;
      try {
        r = await runImport(svc, reader, source, {
          ...(rebuild && !check ? { rebuild: true } : {}),
          ...(rulings ? { rulings } : {}),
          ...(images && !planOnly ? { imageDir: images } : {}),
          imageConcurrency: Math.min(4, num('WIKI_IMAGE_CONCURRENCY', 2)),
          imageLimits: {
            maxPixels: num('IMAGE_MAX_PIXELS', 100_000_000),
            maxFrames: num('IMAGE_MAX_FRAMES', 300),
            timeoutMs: num('IMAGE_CONVERT_TIMEOUT_MS', 60_000),
          },
          ...(project ? { project } : {}),
          ...(batch ? { batch: Number(batch) } : {}),
          ...(check ? { dryRun: true, kind: 'check' as const } : {}),
          ...(planOnly ? { planOnly: true } : {}),
          ...(json ? {} : { log: (m: string) => process.stderr.write(`${m}\n`) }),
        });
      } catch (e) {
        // A primary wiki: the refusal says why and what to do, without a stack trace.
        if (e instanceof WikiError && e.code === 'WIKI_PRIMARY') {
          process.stderr.write(`${e.message}\n`);
          return 2;
        }
        throw e;
      }
      if (planOnly) {
        if (reportFile) writeFileSync(reportFile, `${JSON.stringify(r.plan, null, 2)}\n`);
        process.stdout.write(
          json
            ? `${JSON.stringify({ plan: r.plan, refused: r.refused, warnings: r.warnings })}\n`
            : `${summarisePlan(r.plan!, r.refused)}\n${r.warnings.map((w) => `Warning: ${w}\n`).join('')}`,
        );
        return 0;
      }
      if (reportFile) writeFileSync(reportFile, `${JSON.stringify(reportJson(r), null, 2)}\n`);
      process.stdout.write(json ? `${JSON.stringify(reportJson(r))}\n` : `${summarise(r)}\n`);
      if (r.refused.length) {
        if (json) process.stderr.write(`Refused: ${r.refused.join('; ')}\n`);
        refusedFresh = fresh;
        return 3;
      }
      return r.failures.length > 0 ? 1 : 0;
    }
    if (command === 'shadow') {
      const p = reader.project(project);
      const r = await shadowCompare(svc, source, p.id, p.name);
      if (reportFile) writeFileSync(reportFile, `${JSON.stringify(r, null, 2)}\n`);
      process.stdout.write(json ? `${JSON.stringify(r)}\n` : `${summariseShadow(r)}\n`);
      return 0;
    }
    process.stderr.write(`Unknown command ${command}: import, shadow or images.\n`);
    return 2;
  } finally {
    svc.close();
    bridgeDb.close();
    // A refused import into a file this run created leaves no file behind: nothing was written to it but its schema.
    if (refusedFresh)
      for (const f of [wikiPath, `${wikiPath}-wal`, `${wikiPath}-shm`]) rmSync(f, { force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command = '', ...rest] = process.argv.slice(2);
  main(command, rest).then(
    (code) => {
      process.exitCode = code;
    },
    (e: unknown) => {
      process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
      process.exitCode = 1;
    },
  );
}
