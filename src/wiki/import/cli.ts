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
import { runImport } from './importer.js';
import { summarisePlan } from './plan.js';
import { reportJson, summarise } from './report.js';
import { shadowCompare, summariseShadow } from './shadow.js';
import { BridgeReader, openBridgeReadOnly, storeSource } from './source.js';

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
    if (command === 'import') {
      const check = argv.includes('--check');
      const r = await runImport(svc, reader, source, {
        ...(project ? { project } : {}),
        ...(batch ? { batch: Number(batch) } : {}),
        ...(check ? { dryRun: true, kind: 'check' as const } : {}),
        ...(planOnly ? { planOnly: true } : {}),
        ...(json ? {} : { log: (m: string) => process.stderr.write(`${m}\n`) }),
      });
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
    process.stderr.write(`Unknown command ${command}: import or shadow.\n`);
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
