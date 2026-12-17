/**
 * W3b (ADR 0114, part 10): the switch-over check. The switch from shadow to primary is the owner's decision and a
 * runbook procedure (docs/runbook-wiki-switch-over.md); this command only says which of its steps are done and which
 * are not, and how to go back. It changes nothing.
 *
 *   sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run --silent wiki:switchover
 *
 * Options: --wiki <file> (default WIKI_DB_PATH, or wiki.db beside DB_PATH), --wiki-slug <slug> (default the bridge
 * project's name), --project <name>, --images <dir> (default WIKI_IMAGE_DIR, or wiki-images beside DB_PATH),
 * --quick (images: check that each file exists without hashing it), --json.
 *
 * Reads the bridge's database read-only, the snapshot store, the wiki file and the backup directory. Makes no
 * LegendKeeper request. Exits 0 when steps 1 to 4 are ready (or the wiki is already primary and verified), else 1.
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Db } from '../db/open.js';
import { completenessReport } from './images/completeness.js';
import { shadowCompare } from './import/shadow.js';
import { BridgeReader, openBridgeReadOnly, storeSource } from './import/source.js';
import { primaryRevisions, type WikiMode } from './mode.js';
import { FROZEN_JOBS, LK_STOPS, STOPPED_AFTER_SWITCH_OVER } from './freeze.js';
import { WikiService } from './service.js';
import { LOCKED_EXIT, lockForCommand } from './writer-lock.js';

/** What the check found, gathered from the files (and given directly in tests). */
export interface SwitchoverFacts {
  readonly wiki: string;
  /** The WIKI_MODE setting as the env file has it now (a bootstrap setting: it takes effect at a restart). */
  readonly mode: WikiMode;
  /** When the bridge first started with this wiki primary, or null. */
  readonly primarySince: number | null;
  readonly newestFull: { readonly id: string; readonly takenAt: number } | null;
  /** The newest snapshot of any kind (the full one, or a change snapshot after it). */
  readonly newestSnapshot: { readonly id: string; readonly takenAt: number } | null;
  /** The newest finished import that wrote (full or change). */
  readonly lastImport: {
    readonly kind: string;
    readonly lastSnapshot: string | null;
    readonly startedAt: number;
    readonly finishedAt: number;
  } | null;
  readonly images: { readonly clean: boolean; readonly verdict: string } | null;
  readonly shadow: { readonly compared: number; readonly differences: number } | null;
  /** The wiki's last change: the newest applied revision or finished import. */
  readonly lastWikiChange: number | null;
  readonly backup: { readonly file: string; readonly at: number } | null;
  readonly offsite: { readonly at: number } | null;
  /** Revisions since primary (the import's, and edits reverted since, aside). */
  readonly primaryRevisions: number;
  /** The switch-over's test edit and its revert, made since primary. */
  readonly verification: { readonly revision: string; readonly revert: string } | null;
  /**
   * W4b.2 (ADR 0121): LegendKeeper's automation since the wiki became primary, read from the bridge's database: change
   * snapshots taken, runs of the frozen maintenance jobs that did not skip, and audits run. Null in shadow, or when the
   * bridge's database could not say.
   */
  readonly lkSincePrimary?: {
    readonly changeSnapshots: number;
    readonly frozenRuns: readonly { readonly job: string; readonly runs: number }[];
    readonly audits: number;
  } | null;
}

export type StepState = 'ready' | 'not_ready' | 'owner' | 'done' | 'later';

export interface SwitchoverStep {
  readonly step: number;
  readonly title: string;
  readonly state: StepState;
  readonly why: string;
}

export interface SwitchoverCheck {
  readonly wiki: string;
  readonly steps: readonly SwitchoverStep[];
  /** Steps 1 to 4 are ready: the owner may set primary and restart (step 5) when they decide to. */
  readonly readyToSwitch: boolean;
  /** One sentence: where the switch-over stands. */
  readonly verdict: string;
  /** How to go back to shadow from where things stand: retired once the wiki is primary (W4f, ADR 0135). */
  readonly goingBack: string;
}

const when = (ms: number) => new Date(ms).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';

/** Judges the facts (pure: the steps, the verdict and how to go back). */
export function judgeSwitchover(f: SwitchoverFacts): SwitchoverCheck {
  const steps: SwitchoverStep[] = [];
  const primary = f.primarySince !== null;

  // 1. A full snapshot, then a catch-up that imported up to the newest snapshot.
  if (!f.newestFull)
    steps.push({
      step: 1,
      title: 'A full snapshot, then a catch-up',
      state: 'not_ready',
      why: 'The bridge has no complete full snapshot: take one on the Snapshots page.',
    });
  else if (!f.lastImport || f.lastImport.startedAt < f.newestFull.takenAt)
    steps.push({
      step: 1,
      title: 'A full snapshot, then a catch-up',
      state: 'not_ready',
      why: `The newest full snapshot (${f.newestFull.id}, ${when(f.newestFull.takenAt)}) has not been imported since it was taken: run a catch-up on the Wiki page.`,
    });
  else if (f.newestSnapshot && f.lastImport.lastSnapshot !== f.newestSnapshot.id)
    steps.push({
      step: 1,
      title: 'A full snapshot, then a catch-up',
      state: 'not_ready',
      why: `The wiki was imported up to ${f.lastImport.lastSnapshot ?? 'an unknown snapshot'}, but the newest is ${f.newestSnapshot.id} (${when(f.newestSnapshot.takenAt)}): run a catch-up.`,
    });
  else
    steps.push({
      step: 1,
      title: 'A full snapshot, then a catch-up',
      state: 'ready',
      why: `Full snapshot ${f.newestFull.id} (${when(f.newestFull.takenAt)}), imported up to the newest snapshot at ${when(f.lastImport.finishedAt)}.`,
    });

  // 2. Image completeness clean.
  steps.push(
    !f.images
      ? {
          step: 2,
          title: 'Image completeness clean',
          state: 'not_ready',
          why: 'The image check could not run (no wiki yet).',
        }
      : {
          step: 2,
          title: 'Image completeness clean',
          state: f.images.clean ? 'ready' : 'not_ready',
          why: f.images.verdict,
        },
  );

  // 3. Shadow comparison at 0 differences.
  steps.push(
    !f.shadow
      ? {
          step: 3,
          title: 'Shadow comparison at 0 differences',
          state: 'not_ready',
          why: 'The comparison could not run (no wiki or no full snapshot).',
        }
      : f.shadow.differences === 0
        ? {
            step: 3,
            title: 'Shadow comparison at 0 differences',
            state: 'ready',
            why: `${f.shadow.compared} pages compared: no differences.`,
          }
        : {
            step: 3,
            title: 'Shadow comparison at 0 differences',
            state: 'not_ready',
            why: `${f.shadow.differences} difference${f.shadow.differences === 1 ? '' : 's'} of ${f.shadow.compared} pages compared: npm run wiki:shadow lists them.`,
          },
  );

  // 4. A backup and an off-site copy, both newer than the wiki's last change.
  const since = f.lastWikiChange ?? 0;
  const local = f.backup && f.backup.at >= since;
  const away = f.offsite && f.offsite.at >= since;
  steps.push({
    step: 4,
    title: 'A backup and an off-site copy',
    state: local && away ? 'ready' : 'not_ready',
    why:
      local && away
        ? `Wiki backup ${f.backup.file} (${when(f.backup.at)}) and an off-site copy (${when(f.offsite.at)}), both after the wiki's last change.`
        : [
            local
              ? null
              : f.backup
                ? `The newest wiki backup (${when(f.backup.at)}) is older than the wiki's last change (${when(since)}): run deploy/backup.sh.`
                : 'There is no wiki backup: run deploy/backup.sh.',
            away
              ? null
              : f.offsite
                ? `The newest off-site copy (${when(f.offsite.at)}) is older than the wiki's last change: start one on the Off-site page.`
                : 'There is no off-site copy yet: start one on the Off-site page.',
          ]
            .filter(Boolean)
            .join(' '),
  });

  const ready = steps.every((s) => s.state === 'ready');
  // In primary, steps 1 to 4 are history: the wiki now differs from LegendKeeper by design, so they are not re-judged.
  if (primary)
    for (const [i, s] of steps.entries())
      steps[i] = { ...s, state: 'done', why: 'Done before the switch-over (not checked again in primary).' };

  // 5. The owner sets primary and restarts.
  steps.push(
    primary
      ? {
          step: 5,
          title: 'Set WIKI_MODE=primary and restart',
          state: 'done',
          why: `The wiki has been primary since ${when(f.primarySince)}.`,
        }
      : f.mode === 'primary'
        ? {
            step: 5,
            title: 'Set WIKI_MODE=primary and restart',
            state: 'owner',
            why: 'WIKI_MODE is primary in the env file, but the bridge has not restarted with it yet.',
          }
        : {
            step: 5,
            title: 'Set WIKI_MODE=primary and restart',
            state: 'owner',
            why: ready
              ? 'Ready when the owner decides: set WIKI_MODE=primary on the Settings page, then restart.'
              : 'Not before steps 1 to 4 are ready.',
          },
  );

  // 6. A test edit in the live wiki, then its revert.
  steps.push(
    !primary
      ? {
          step: 6,
          title: 'Verify with a test edit, then revert it',
          state: 'later',
          why: 'After the restart in primary.',
        }
      : f.verification
        ? {
            step: 6,
            title: 'Verify with a test edit, then revert it',
            state: 'done',
            why: `Test edit ${f.verification.revision}, reverted by ${f.verification.revert}.`,
          }
        : {
            step: 6,
            title: 'Verify with a test edit, then revert it',
            state: 'not_ready',
            why: 'Make a one-block edit in the live wiki (the Wiki review page shows it), then revert it there.',
          },
  );

  // 7. W4b.2 (ADR 0121): LegendKeeper frozen: its automation stopped once primary (and, OPS4, the nightly full snapshot).
  const lk = f.lkSincePrimary ?? null;
  const ran = lk
    ? [
        ...(lk.changeSnapshots > 0
          ? [`${lk.changeSnapshots} change snapshot${lk.changeSnapshots === 1 ? '' : 's'}`]
          : []),
        ...lk.frozenRuns
          .filter((r) => r.runs > 0)
          .map((r) => `${r.job} ran ${r.runs} time${r.runs === 1 ? '' : 's'}`),
        ...(lk.audits > 0 ? [`${lk.audits} audit${lk.audits === 1 ? '' : 's'}`] : []),
      ]
    : [];
  steps.push(
    !primary
      ? {
          step: 7,
          title: 'LegendKeeper automation stopped',
          state: 'later',
          why: `In primary: ${LK_STOPS.join('; ')}.`,
        }
      : lk === null
        ? {
            step: 7,
            title: 'LegendKeeper automation stopped',
            state: 'not_ready',
            why: 'The bridge’s database could not say what ran since the switch-over.',
          }
        : ran.length === 0
          ? {
              step: 7,
              title: 'LegendKeeper automation stopped',
              state: 'done',
              why: `Stopped since ${when(f.primarySince)}: no change snapshot, audit, automation, block-id sweep, chronology check or link sweep ran. The nightly full snapshot has stopped too (OPS4); the last full one is kept.`,
            }
          : {
              step: 7,
              title: 'LegendKeeper automation stopped',
              state: 'not_ready',
              why: `Since ${when(f.primarySince)}: ${ran.join(', ')}. Was the bridge restarted with WIKI_MODE=primary? It stops them at start.`,
            },
  );

  const goingBack = !primary
    ? f.mode === 'primary'
      ? 'Set WIKI_MODE=shadow again before restarting: nothing has changed yet.'
      : 'The wiki is in shadow: there is nothing to go back from.'
    : `Retired (W4f): the wiki has been primary since ${when(f.primarySince)}, and the bridge refuses to start with WIKI_MODE=shadow. To recover the wiki, restore its own backup (docs/runbook-wiki-switch-over.md, "Recovery").`;

  const verdict = primary
    ? f.verification
      ? ran.length > 0
        ? 'The wiki is primary and verified, but LegendKeeper automation ran since: see step 7.'
        : 'The wiki is primary and verified.'
      : 'The wiki is primary: verify it with a test edit and its revert.'
    : ready
      ? 'Ready to switch over when the owner decides.'
      : `Not ready: step${steps.filter((s) => s.step <= 4 && s.state !== 'ready').length === 1 ? '' : 's'} ${steps
          .filter((s) => s.step <= 4 && s.state !== 'ready')
          .map((s) => s.step)
          .join(', ')} still to do.`;

  return { wiki: f.wiki, steps, readyToSwitch: ready && !primary, verdict, goingBack };
}

const MARK: Record<StepState, string> = {
  ready: 'ready',
  not_ready: 'NOT READY',
  owner: 'owner',
  done: 'done',
  later: 'later',
};

export function summariseSwitchover(c: SwitchoverCheck): string {
  return [
    `Switch-over check for the wiki ${c.wiki}: ${c.verdict}`,
    ...c.steps.map((s) => `  ${s.step}. ${s.title} — ${MARK[s.state]}: ${s.why}`),
    `Going back to shadow: ${c.goingBack}`,
  ].join('\n');
}

/** The newest wiki backup in the directory (backup.sh names them wiki-<label>-<UTC timestamp>.db.gz). */
export function newestWikiBackup(dir: string): { file: string; at: number } | null {
  if (!existsSync(dir)) return null;
  let best: { file: string; at: number } | null = null;
  for (const name of readdirSync(dir)) {
    if (!/^wiki-.+\.db\.gz$/u.test(name)) continue;
    const at = statSync(join(dir, name)).mtimeMs;
    if (!best || at > best.at) best = { file: name, at };
  }
  return best;
}

/** The facts the wiki file holds (the rest come from the bridge, the store and the backup directory). */
export function wikiFacts(db: Db, slug: string) {
  const w = db
    .prepare<[string], { id: number; primary_since: number | null }>(
      'SELECT id, primary_since FROM wikis WHERE slug = ?',
    )
    .get(slug);
  if (!w) return null;
  const last = db
    .prepare<
      [number],
      { kind: string; last_snapshot: string | null; started_at: number; finished_at: number }
    >(
      "SELECT kind, last_snapshot, started_at, finished_at FROM import_runs WHERE wiki_id = ? AND kind IN ('full', 'change') AND finished_at IS NOT NULL ORDER BY finished_at DESC, id DESC LIMIT 1",
    )
    .get(w.id);
  const change = db
    .prepare<[number, number], { at: number | null }>(
      `SELECT MAX(at) AS at FROM (
         SELECT MAX(applied_at) AS at FROM revisions WHERE wiki_id = ? AND state IN ('applied', 'verified')
         UNION ALL SELECT MAX(finished_at) FROM import_runs WHERE wiki_id = ? AND kind IN ('full', 'change'))`,
    )
    .get(w.id, w.id)!.at;
  const verification =
    w.primary_since === null
      ? undefined
      : db
          .prepare<[number, number], { revision: string; revert: string }>(
            `SELECT r.uid AS revision, v.uid AS revert FROM revisions r JOIN revisions v ON v.reverts = r.id
              WHERE r.wiki_id = ? AND r.applied_at >= ? AND r.author <> 'importer' AND v.state IN ('applied', 'verified')
              ORDER BY v.applied_at DESC LIMIT 1`,
          )
          .get(w.id, w.primary_since);
  return {
    primarySince: w.primary_since,
    lastImport: last
      ? {
          kind: last.kind,
          lastSnapshot: last.last_snapshot,
          startedAt: last.started_at,
          finishedAt: last.finished_at,
        }
      : null,
    lastWikiChange: change ?? null,
    primaryRevisions: w.primary_since === null ? 0 : primaryRevisions(db, w.id, w.primary_since),
    verification: verification ?? null,
  };
}

function arg(argv: readonly string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

/** W4b.2 (ADR 0121): what LegendKeeper automation ran since `since` (null when the bridge's database cannot say). */
function lkSince(
  db: ReturnType<typeof openBridgeReadOnly>,
  projectId: string,
  since: number,
  source: ReturnType<typeof storeSource>,
): NonNullable<SwitchoverFacts['lkSincePrimary']> | null {
  try {
    // OPS4 (ADR 0137): the nightly full snapshot was kept in primary until OPS4 stopped it, and W5a.3 (ADR 0139) the
    // tree, asset and template sweeps, so their runs since the switch-over are not automation that should have stopped.
    const jobs = [...FROZEN_JOBS].filter((j) => !STOPPED_AFTER_SWITCH_OVER.has(j));
    const rows = db
      .prepare<unknown[], { job_id: string; n: number }>(
        `SELECT job_id, COUNT(*) AS n FROM maintenance_runs
          WHERE started_at >= ? AND outcome <> 'skipped' AND job_id IN (${jobs.map(() => '?').join(', ')})
          GROUP BY job_id`,
      )
      .all(since, ...jobs);
    const audits = db
      .prepare<[string, number], { n: number }>(
        "SELECT COUNT(*) AS n FROM audit_runs WHERE project_id = ? AND started_at >= ? AND state <> 'skipped'",
      )
      .get(projectId, since)!.n;
    return {
      changeSnapshots: source.changesAfter(projectId, since).length,
      frozenRuns: rows.map((r) => ({ job: r.job_id, runs: r.n })),
      audits,
    };
  } catch {
    return null;
  }
}

export async function main(argv: readonly string[]): Promise<number> {
  const dbPath = process.env.DB_PATH ?? './data/bridge.db';
  const dataDir = dirname(dbPath);
  const wikiPath = arg(argv, '--wiki') ?? process.env.WIKI_DB_PATH ?? join(dataDir, 'wiki.db');
  if (!existsSync(wikiPath)) {
    process.stderr.write(`There is no wiki file at ${wikiPath}: name it with --wiki.\n`);
    return 2;
  }
  const snapshots = process.env.SNAPSHOT_DIR ?? join(dataDir, 'snapshots');
  const imageDir = arg(argv, '--images') ?? process.env.WIKI_IMAGE_DIR ?? join(dataDir, 'wiki-images');
  const backupDir = process.env.BACKUP_DIR ?? join(dataDir, 'backups');
  const mode: WikiMode = process.env.WIKI_MODE === 'primary' ? 'primary' : 'shadow';
  // OPS3 (ADR 0115): it opens the wiki through WikiService (which may migrate it) and reads it whole: never while an
  // import or another writer holds it, which would also make the check read a wiki half written.
  const lock = lockForCommand(wikiPath, `wiki:switchover ${argv.join(' ')}`.trim());
  if (!lock) return LOCKED_EXIT;
  const bridgeDb = openBridgeReadOnly(dbPath);
  const svc = WikiService.open(wikiPath, {});
  try {
    const reader = new BridgeReader(bridgeDb);
    const p = reader.project(arg(argv, '--project'));
    const slug = arg(argv, '--wiki-slug') ?? p.name;
    const source = storeSource(reader, snapshots);
    const full = source.fulls(p.id)[0] ?? null;
    const changes = full ? source.changesAfter(p.id, full.takenAt) : [];
    const own = wikiFacts(svc.db, slug);
    const raw = reader.setting('LK_ASSET_HOSTS');
    const hosts = (typeof raw === 'string' ? raw : '')
      .split(',')
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean);
    const images = own
      ? completenessReport(svc.db, slug, imageDir, {
          ...(hosts.length ? { hosts } : {}),
          verifyBytes: !argv.includes('--quick'),
        })
      : null;
    const shadow = own && full ? await shadowCompare(svc, source, p.id, slug) : null;
    let offsite: { at: number } | null = null;
    try {
      const row = bridgeDb
        .prepare<[], { at: number | null }>(
          "SELECT MAX(started_at) AS at FROM offsite_runs WHERE kind = 'copy' AND state = 'succeeded'",
        )
        .get();
      if (row?.at) offsite = { at: row.at };
    } catch {
      offsite = null; // no off-site copy configured on this bridge
    }
    const c = judgeSwitchover({
      wiki: slug,
      mode,
      primarySince: own?.primarySince ?? null,
      newestFull: full,
      newestSnapshot: changes.at(-1) ?? full,
      lastImport: own?.lastImport ?? null,
      images: images ? { clean: images.clean, verdict: images.verdict } : null,
      shadow: shadow
        ? {
            compared: shadow.pages.compared,
            differences: shadow.pages.differing + shadow.collections.differing.length,
          }
        : null,
      lastWikiChange: own?.lastWikiChange ?? null,
      backup: newestWikiBackup(backupDir),
      offsite,
      primaryRevisions: own?.primaryRevisions ?? 0,
      verification: own?.verification ?? null,
      lkSincePrimary: own?.primarySince ? lkSince(bridgeDb, p.id, own.primarySince, source) : null,
    });
    process.stdout.write(argv.includes('--json') ? `${JSON.stringify(c)}\n` : `${summariseSwitchover(c)}\n`);
    const through = c.steps.every((s) => s.state === 'done' || s.state === 'ready');
    return c.readyToSwitch || through ? 0 : 1;
  } finally {
    svc.close();
    bridgeDb.close();
    lock.release();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (e: unknown) => {
      process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
      process.exitCode = 1;
    },
  );
}
