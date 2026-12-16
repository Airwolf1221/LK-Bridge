/**
 * OPS4 (ADR 0136, part 5): a bridge database shaped like the live one at the switch-over, for the LegendKeeper-era
 * archive's tests and its measurement. Built through the real migrations; rows are written raw (every NOT NULL column
 * given a plain value unless the fixture names it), so the archive sees exactly the tables it will meet on the server.
 *
 * `scale` multiplies the row counts; `pad` is the size of each payload. At scale 1 it is small (a test); the measurement
 * (scripts in the ADR) uses a larger scale with the live database's proportions.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { openDatabase, type Db } from '../../src/db/open.js';
import { runMigrations } from '../../src/db/migrate.js';
import { SWITCH_OVER_AT } from '../../src/db/lk-archive.js';
import { SnapshotPageIndex } from '../../src/snapshots/page-index.js';

export const P = 'proj_arkona';
export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
export const BEFORE = SWITCH_OVER_AT - 2 * DAY;
export const AFTER = SWITCH_OVER_AT + 6 * HOUR;
/** The connection that made the jobs, proposals and journal entries. */
export const AGENT = 'grant_agent';

interface Col {
  name: string;
  type: string;
  notnull: number;
  dflt_value: unknown;
  pk: number;
}
const colsCache = new Map<string, Col[]>();

/** Inserts one row, filling every NOT NULL column the caller did not give with a plain value of its type. */
export function row(db: Db, table: string, values: Record<string, unknown>): void {
  let cols = colsCache.get(table);
  if (!cols) {
    cols = db.prepare(`PRAGMA table_info("${table}")`).all() as Col[];
    colsCache.set(table, cols);
  }
  const v: Record<string, unknown> = { ...values };
  for (const c of cols) {
    if (c.name in v || !c.notnull || c.dflt_value !== null) continue;
    if (c.pk && /INT/i.test(c.type) && cols.filter((x) => x.pk).length === 1) continue;
    v[c.name] = /INT|REAL|NUM/i.test(c.type) ? 0 : /BLOB/i.test(c.type) ? Buffer.alloc(0) : '{}';
  }
  const names = Object.keys(v);
  db.prepare(
    `INSERT INTO "${table}" (${names.map((n) => `"${n}"`).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`,
  ).run(...names.map((n) => (typeof v[n] === 'boolean' ? (v[n] ? 1 : 0) : v[n])));
}

export interface Fixture {
  readonly db: Db;
  readonly dbPath: string;
  readonly backupDir: string;
  readonly snapshotDir: string;
  /** What must go, and what must stay. */
  readonly archived: {
    jobs: string[];
    proposals: string[];
    journal: number[];
    snapshots: string[];
    snapshotRuns: string[];
    appraisalRuns: string[];
    auditRuns: string[];
  };
  readonly kept: {
    jobs: string[];
    proposals: string[];
    journal: number[];
    snapshot: string;
    snapshotRun: string;
    appraisalRuns: string[];
    auditRuns: string[];
  };
}

const json = (pad: number, tag: string) => JSON.stringify({ tag, pad: 'x'.repeat(pad) });

export async function makeFixture(
  dir: string,
  o: {
    scale?: number;
    pad?: number;
    autoVacuum?: 'incremental' | 'none';
    /** The measurement's large fixture: written without waiting for the disk (synchronous OFF while it is built). */
    bulk?: boolean;
  } = {},
): Promise<Fixture> {
  const scale = o.scale ?? 1;
  const pad = o.pad ?? 200;
  const dbPath = join(dir, 'bridge.db');
  const backupDir = join(dir, 'backups');
  const snapshotDir = join(dir, 'snapshots');
  mkdirSync(backupDir, { recursive: true });
  if (o.autoVacuum === 'none') {
    // A database made before OPS2 (no auto-vacuum): the mode is set before the first table.
    const raw = openDatabase(dbPath);
    raw.close();
  }
  let db = openDatabase(dbPath);
  if (o.autoVacuum === 'none') {
    db.pragma('auto_vacuum = NONE');
    db.exec('VACUUM');
  }
  runMigrations(db);
  db.close();
  db = openDatabase(dbPath);
  if (o.bulk === true) db.pragma('synchronous = OFF');
  row(db, 'projects', { id: P, name: 'arkona', created_at: BEFORE - 40 * DAY, updated_at: BEFORE });

  const archived: Fixture['archived'] = {
    jobs: [],
    proposals: [],
    journal: [],
    snapshots: [],
    snapshotRuns: [],
    appraisalRuns: [],
    auditRuns: [],
  };
  const kept: Omit<Fixture['kept'], 'snapshot' | 'snapshotRun'> = {
    jobs: [],
    proposals: [],
    journal: [],
    appraisalRuns: [],
    auditRuns: [],
  };

  const job = (id: string, status: string, finishedAt: number | null, steps: number, artefacts: number) => {
    row(db, 'jobs', {
      id,
      project_id: P,
      kind: 'batch_ops',
      title: `job ${id}`,
      principal_id: AGENT,
      origin: '{}',
      status,
      on_error: 'stop',
      priority: 'P1',
      steps_total: steps,
      created_at: (finishedAt ?? AFTER) - HOUR,
      updated_at: finishedAt ?? AFTER,
      finished_at: finishedAt,
    });
    for (let s = 1; s <= steps; s++)
      row(db, 'steps', {
        job_id: id,
        project_id: P,
        step_no: s,
        op_id: 'updateDocument',
        op_kind: 'write',
        params: json(pad, `${id}.${s}`),
        status: status === 'running' ? 'pending' : 'succeeded',
        result_summary: json(pad / 2, `r${s}`),
      });
    for (let a = 0; a < artefacts; a++) {
      row(db, 'job_artifacts', {
        id: `${id}_a${a}`,
        job_id: id,
        project_id: P,
        step_no: 1,
        kind: 'result',
        data: json(pad * 4, 'artefact'),
        created_at: finishedAt ?? AFTER,
        updated_at: finishedAt ?? AFTER,
      });
      row(db, 'job_artifact_items', {
        artifact_id: `${id}_a${a}`,
        project_id: P,
        idx: 0,
        data: json(pad, 'item'),
      });
    }
  };

  // Jobs: most finished before the switch-over (archived); a few after, and one never finished (kept).
  const n = 20 * scale;
  for (let i = 0; i < n; i++) {
    const id = `job_before_${i}`;
    job(id, i % 7 === 0 ? 'failed' : 'succeeded', BEFORE - i * HOUR, 6, 1);
    archived.jobs.push(id);
    if (i % 3 === 0)
      row(db, 'direct_writes', {
        job_id: id,
        project_id: P,
        principal_id: 'agent',
        profile: 'default',
        tool: 'write_page',
        created_at: BEFORE - i * HOUR,
      });
    if (i % 5 === 0)
      row(db, 'job_stops', {
        project_id: P,
        job_id: id,
        kind: 'package',
        reason: 'stopped',
        status: 'cancelled',
        stopped_at: BEFORE - i * HOUR,
      });
    if (i % 9 === 0)
      row(db, 'job_reverts', {
        project_id: P,
        job_id: id,
        revert_job_id: `${id}_revert`,
        state: 'succeeded',
        targets: '[]',
        created_at: BEFORE - i * HOUR,
      });
  }
  for (let i = 0; i < 3; i++) {
    job(`job_after_${i}`, 'succeeded', AFTER + i * HOUR, 2, 1);
    kept.jobs.push(`job_after_${i}`);
  }
  job('job_running', 'running', null, 3, 0);
  kept.jobs.push('job_running');
  row(db, 'direct_writes', {
    job_id: 'job_after_0',
    project_id: P,
    principal_id: 'agent',
    profile: 'default',
    tool: 'write_page',
    created_at: AFTER,
  });

  // The write journal.
  const journal = (at: number, jobId: string) => {
    const r = db
      .prepare(
        `INSERT INTO write_journal (project_id, at, job_id, step_no, op_id, principal_id, risk, target_kind, target_id, bytes, outcome, pre_image)
         VALUES (?, ?, ?, 1, 'updateDocument', ?, 'safe', 'document', ?, ?, 'applied', ?)`,
      )
      .run(P, at, jobId, AGENT, `doc_${jobId}`, pad * 4, json(pad * 4, 'pre'));
    const id = Number(r.lastInsertRowid);
    row(db, 'write_journal_targets', { target_id: `doc_${jobId}`, journal_id: id, project_id: P });
    return id;
  };
  for (let i = 0; i < 2 * n; i++) archived.journal.push(journal(BEFORE - i * HOUR, `job_before_${i % n}`));
  kept.journal.push(journal(AFTER, 'job_after_0'));
  // How an unknown outcome was settled: it hangs from its entry (ON DELETE CASCADE), so it goes with it.
  for (const id of [archived.journal[0]!, kept.journal[0]!])
    row(db, 'write_reconciliations', {
      journal_id: id,
      project_id: P,
      state: 'settled',
      outcome: 'applied',
      first_at: BEFORE,
    });

  // Proposals: final ones before the switch-over go; a pending one, and one after it, stay.
  const proposal = (id: string, state: string, at: number) => {
    row(db, 'proposals', {
      id,
      project_id: P,
      principal_id: AGENT,
      principal_label: 'Agent',
      profile: 'default',
      origin: '{}',
      job_kind: 'batch_ops',
      title: id,
      priority: 'P1',
      on_error: 'stop',
      summary: 'a proposal',
      state,
      created_at: at,
      updated_at: at,
      expires_at: at + 7 * DAY,
    });
    for (let k = 0; k < 3; k++)
      row(db, 'proposal_ops', {
        proposal_id: id,
        project_id: P,
        idx: k,
        op_id: 'updateDocument',
        op_kind: 'write',
        params: json(pad, 'op'),
        params_hash: `h${k}`,
      });
  };
  for (let i = 0; i < 4 * scale; i++) {
    proposal(`prop_before_${i}`, i % 2 ? 'executed' : 'rejected', BEFORE - i * HOUR);
    archived.proposals.push(`prop_before_${i}`);
  }
  proposal('prop_pending', 'pending', BEFORE);
  proposal('prop_after', 'rejected', AFTER);
  kept.proposals.push('prop_pending', 'prop_after');

  // The appraisal and the audits.
  for (const [id, at, list] of [
    ['appr_before', BEFORE, archived.appraisalRuns],
    ['appr_after', AFTER, kept.appraisalRuns],
  ] as const) {
    row(db, 'appraisal_runs', {
      id,
      project_id: P,
      tool: 'appraise',
      scope_key: id,
      scope: '{}',
      actor: 'agent',
      started_at: at,
      finished_at: at,
      duration_ms: 1,
      source: '{}',
      counts: '{}',
    });
    row(db, 'appraisal_findings', {
      project_id: P,
      run_id: id,
      id: `${id}_f`,
      tool: 'appraise',
      check_id: 'c',
      page_id: 'pg',
      finding: json(pad, 'f'),
    });
    list.push(id);
  }
  for (const [id, at, list] of [
    ['audit_before', BEFORE, archived.auditRuns],
    ['audit_after', AFTER, kept.auditRuns],
  ] as const) {
    row(db, 'audit_runs', {
      id,
      project_id: P,
      trigger: 'schedule',
      state: 'succeeded',
      started_at: at,
      finished_at: at,
    });
    row(db, 'audit_findings', {
      project_id: P,
      fingerprint: `fp_${id}`,
      code: 'X',
      category: 'tags',
      severity: 'warning',
      message: 'm',
      evidence: '{}',
      evidence_hash: 'e',
      source: '{}',
      state: 'open',
      first_seen_run: id,
      first_seen_at: at,
      last_seen_run: id,
      last_seen_at: at,
    });
    list.push(id);
  }

  // Snapshots: nightly fulls (the newest kept) and change snapshots, each with pieces, a manifest file and a run.
  const pages = 10 * scale;
  const index = new SnapshotPageIndex(db);
  const snapshot = async (id: string, kind: 'full' | 'change', at: number) => {
    const path = `manifests/${P}/${id}.json.gz`;
    row(db, 'snapshots', {
      id,
      project_id: P,
      kind,
      state: 'complete',
      taken_at: at,
      started_at: at - HOUR,
      pages: kind === 'full' ? pages : 1,
      pieces: kind === 'full' ? pages * 2 : 2,
      path,
      trigger: 'schedule',
      paged: 0,
    });
    mkdirSync(join(snapshotDir, 'manifests', P), { recursive: true });
    writeFileSync(
      join(snapshotDir, path),
      gzipSync(Buffer.from(JSON.stringify({ format: 'lk-bridge-snapshot', id }))),
    );
    const count = kind === 'full' ? pages : 1;
    for (let p = 0; p < count; p++)
      for (const piece of ['settings', 'document'])
        row(db, 'snapshot_pieces', {
          snapshot_id: id,
          project_id: P,
          page_id: `page_${p}`,
          piece,
          ref: piece === 'document' ? `doc_${p}` : '',
          doc_type: piece === 'document' ? 'page' : null,
          name: `Page ${p}`,
          // Pages that do not change share their pieces between snapshots (as the store does).
          sha256: `${piece}${p}${p % 2 === 0 ? '' : id}`.padEnd(64, '0').slice(0, 64),
          size: pad,
          taken_at: at,
        });
    row(db, 'snapshot_runs', {
      id: `run_${id}`,
      project_id: P,
      kind: kind === 'full' ? 'full' : 'daily',
      state: 'succeeded',
      trigger: 'schedule',
      started_at: at - HOUR,
      updated_at: at,
      finished_at: at,
      snapshot_id: id,
    });
    row(db, 'snapshot_run_pages', {
      run_id: `run_${id}`,
      page_id: 'page_0',
      seq: 0,
      state: 'done',
      entry: '{}',
    });
    await index.apply(id);
  };
  const fulls = 5;
  for (let d = fulls; d >= 1; d--) {
    await snapshot(`full_${d}`, 'full', BEFORE - d * DAY);
    archived.snapshots.push(`full_${d}`);
    archived.snapshotRuns.push(`run_full_${d}`);
  }
  for (let c = 0; c < 3 * scale; c++) {
    await snapshot(`change_${c}`, 'change', BEFORE - c * HOUR);
    archived.snapshots.push(`change_${c}`);
    archived.snapshotRuns.push(`run_change_${c}`);
  }
  row(db, 'delete_copies', {
    project_id: P,
    job_id: 'job_before_0',
    step_no: 1,
    op: 'deleteResource',
    snapshot_id: 'change_0',
    at: BEFORE,
  });
  // The last full snapshot: after the switch-over, as the nightly snapshot kept running until OPS4.
  await snapshot('full_last', 'full', AFTER);

  // What nothing may touch: the tool-call audit, the dashboard's audit log, budget samples, off-site records.
  row(db, 'tool_calls', {
    at: BEFORE,
    principal_id: 'agent',
    profile: 'default',
    scope: 'write',
    tool: 'write_page',
    project: P,
    outcome: 'success',
    job_id: 'job_before_0',
  });
  row(db, 'tool_calls', {
    at: AFTER,
    principal_id: 'agent',
    profile: 'default',
    scope: 'write',
    tool: 'wiki_edit',
    project: P,
    outcome: 'success',
  });
  row(db, 'audit_log', { at: BEFORE, actor: 'owner', action: 'login', target: 'dashboard' });
  row(db, 'budget_samples', { project_id: P, at: AFTER, data: '{}' });
  row(db, 'offsite_runs', {
    kind: 'copy',
    trigger: 'schedule',
    generation: 1,
    folder: 'f',
    started_at: AFTER,
    state: 'succeeded',
  });

  if (o.bulk === true) db.pragma('synchronous = NORMAL');
  return {
    db,
    dbPath,
    backupDir,
    snapshotDir,
    archived,
    kept: { ...kept, snapshot: 'full_last', snapshotRun: 'run_full_last' },
  };
}
