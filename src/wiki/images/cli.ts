/**
 * W2b (ADR 0108): the owner's image completeness report on a wiki file, as the off-site restore rehearsal runs it on a
 * restored copy (docs/runbook-deploy.md):
 *
 *   sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run --silent wiki:images -- --wiki /path/to/wiki.db
 *
 * Clean, or what is not: every image the wiki refers to held, and none left at a LegendKeeper address. Writes nothing.
 * --images <dir> (default `wiki-images` beside the --wiki file); --wiki-slug <slug> (default: the file's only wiki);
 * --quick checks that each file exists without hashing it; --report <file> writes the full report as JSON; --json
 * prints JSON only. LegendKeeper's asset hosts are LK_ASSET_HOSTS where it is set in the environment, else the defaults.
 * Exits 0 when clean, 1 when not, 2 on a usage error, 4 while another command holds the wiki.
 *
 * W7a.3 (ADR 0145): until then this was a command of the importer's (`src/wiki/import/cli.ts`, which read the slug and
 * the hosts from the bridge's database); the importer has gone, and the report stays for the restore rehearsal.
 */
import { existsSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { WikiService } from '../service.js';
import { LOCKED_EXIT, lockForCommand } from '../writer-lock.js';
import { completenessReport, summariseCompleteness } from './completeness.js';

function arg(argv: readonly string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

export function main(argv: readonly string[]): number {
  const wikiPath = arg(argv, '--wiki');
  if (!wikiPath) {
    process.stderr.write('Name the wiki file: --wiki /path/to/wiki.db\n');
    return 2;
  }
  // OPS3 (ADR 0115): opening the file may migrate it, so the command holds the writer lock beside it while it runs.
  const lock = lockForCommand(wikiPath, `wiki:images ${argv.join(' ')}`.trim());
  if (!lock) return LOCKED_EXIT;
  try {
    // BACKUP-1 (issue #321): a report never creates the wiki's file (opening a missing one would make an empty wiki).
    if (!existsSync(wikiPath)) {
      process.stderr.write(`There is no wiki file at ${wikiPath}: nothing was created.\n`);
      return 2;
    }
    const svc = WikiService.open(wikiPath, { bridgeDbPath: process.env.DB_PATH ?? './data/bridge.db' });
    try {
      let slug = arg(argv, '--wiki-slug');
      if (!slug) {
        const wikis = svc.db
          .prepare<[], { slug: string }>('SELECT slug FROM wikis ORDER BY id')
          .all()
          .map((w) => w.slug);
        if (wikis.length !== 1) {
          process.stderr.write(
            `This file holds ${wikis.length === 0 ? 'no wiki' : `${wikis.length} wikis (${wikis.join(', ')})`}: name one with --wiki-slug.\n`,
          );
          return 2;
        }
        slug = wikis[0]!;
      }
      const hosts = (process.env.LK_ASSET_HOSTS ?? '')
        .split(',')
        .map((h) => h.trim().toLowerCase())
        .filter(Boolean);
      const r = completenessReport(
        svc.db,
        slug,
        arg(argv, '--images') ?? join(dirname(wikiPath), 'wiki-images'),
        {
          ...(hosts.length ? { hosts } : {}),
          verifyBytes: !argv.includes('--quick'),
        },
      );
      const reportFile = arg(argv, '--report');
      if (reportFile) writeFileSync(reportFile, `${JSON.stringify(r, null, 2)}\n`);
      process.stdout.write(
        argv.includes('--json') ? `${JSON.stringify(r)}\n` : `${summariseCompleteness(r)}\n`,
      );
      return r.clean ? 0 : 1;
    } finally {
      svc.close();
    }
  } finally {
    lock.release();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href)
  process.exitCode = main(process.argv.slice(2));
