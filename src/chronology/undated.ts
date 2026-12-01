import { randomUUID } from 'node:crypto';
import { dateField, unknownSlot } from './undated-phrases.js';
import { AuditError } from '../audits/errors.js';
import type { AuditStore, CommitRows } from '../audits/store.js';
import { runSliced } from '../observability/slices.js';
import {
  scanSnapshot,
  kinds,
  type ScanDeps,
  type Report,
  type Submission,
  type Kind,
} from './undated-scan.js';

export const decisions = ['dated', 'unresolved', 'not_event', 'duplicate'] as const;
type Decision = (typeof decisions)[number];
export interface Resolution {
  key: string;
  decision: Decision;
  date?: string | undefined;
  duplicateOf?: string | undefined;
  note?: string | undefined;
}
interface DecisionRow {
  decision: Decision;
  date: string | null;
  duplicateOf: string | null;
  note: string | null;
  actor: string;
}
export interface QueueFilter {
  page?: string | undefined;
  kind?: Kind | undefined;
  decided?: boolean | undefined;
  decision?: Decision | undefined;
  offset?: number | undefined;
  limit?: number | undefined;
  afterId?: number | undefined;
}
const label = (decision: Decision) => (decision === 'unresolved' ? 'deliberately unresolved' : decision);
const join = `FROM audit_findings f LEFT JOIN undated_decisions d ON d.project_id=f.project_id AND d.key=f.fingerprint
 WHERE f.project_id=? AND f.category='undated_events' AND f.state='open'`;

interface ScanOptions {
  runId?: string;
  auditRows?: CommitRows;
  reports?: readonly Report[];
  actor?: string;
}

export class UndatedEvents {
  private readonly pending = new Map<string, Promise<unknown>>();
  constructor(
    private readonly d: ScanDeps,
    private readonly audit: AuditStore,
  ) {}

  scan(project: string, options: ScanOptions = {}) {
    const p = (this.pending.get(project) ?? Promise.resolve())
      .catch(() => {})
      .then(() => this.reconcile(project, options));
    this.pending.set(project, p);
    return p.finally(() => {
      if (this.pending.get(project) === p) this.pending.delete(project);
    });
  }

  private async reconcile(project: string, options: ScanOptions) {
    const { db } = this.d;
    const runId = options.runId ?? `undated_${randomUUID()}`;
    const reports = options.reports ?? [];
    const actor = options.actor ?? '';
    if (
      options.reports &&
      (!actor ||
        !reports.length ||
        reports.length > 100 ||
        reports.some((r) => !r.quote.trim() || !!r.block === !!r.field))
    )
      throw new AuditError(
        'INVALID_REPORT',
        'Supply one to 100 quotes, each with a page and exactly one block or field.',
      );
    const cal = this.d.chronology.calendar(project);
    if (!cal) {
      if (options.auditRows)
        return {
          keys: [],
          snapshot: null,
          counts: this.audit.commitPrepared(project, runId, options.auditRows, { except: 'undated_events' }),
        };
      throw new AuditError('NO_CALENDAR', 'The project needs a stored chronology calendar to check dates.');
    }
    const saved = db
      .prepare('SELECT key,actor,quote,note FROM undated_reports WHERE project_id=?')
      .all(project) as Submission[];
    const result = await scanSnapshot(this.d, project, cal, saved, reports, actor);
    const prepared = await runSliced(this.audit.commitRows(project, runId, result.drafts));
    const { state } = await this.d.reader(project);
    if (
      state.newestSnapshotId !== result.snapshot ||
      state.changes !== result.changes ||
      state.baseSnapshotId !== result.base
    )
      throw new AuditError('SNAPSHOT_CHANGED', 'A newer snapshot arrived during this scan. Run it again.');
    return db.transaction(() => {
      const insert =
        db.prepare(`INSERT INTO undated_reports(project_id,key,actor,quote,note) VALUES(?,?,?,?,?)
        ON CONFLICT(project_id,key,actor,quote) DO UPDATE SET note=excluded.note`);
      reports.forEach((r, i) => insert.run(project, result.keys[i], actor, r.quote, r.note ?? null));
      // A decision follows the sentence even when its neighbouring evidence changes.
      const updateAck = db.prepare(`UPDATE audit_acks SET evidence_hash=? WHERE project_id=? AND fingerprint=?
        AND EXISTS(SELECT 1 FROM undated_decisions WHERE project_id=? AND key=?)`);
      for (const row of prepared.rows)
        updateAck.run(row.evidenceHash, project, row.fingerprint, project, row.fingerprint);
      const all = options.auditRows;
      const counts = this.audit.commitPrepared(
        project,
        runId,
        all ? { ...all, rows: [...all.rows, ...prepared.rows] } : prepared,
        all ? undefined : { only: 'undated_events' },
      );
      return { keys: result.keys, snapshot: result.snapshot, counts };
    })();
  }

  list(project: string, f: QueueFilter = {}) {
    const where: string[] = [];
    const args: (string | number)[] = [project];
    if (f.page) {
      where.push('f.page_id=?');
      args.push(f.page);
    }
    if (f.kind) {
      where.push('f.code=?');
      args.push(f.kind);
    }
    if (f.decision) {
      where.push('d.decision=?');
      args.push(f.decision);
    }
    if (f.decided !== undefined) where.push(f.decided ? 'd.key IS NOT NULL' : 'd.key IS NULL');
    if (f.afterId !== undefined) {
      where.push('f.id>?');
      args.push(f.afterId);
    }
    const filtered = join + where.map((w) => ' AND ' + w).join('');
    const total = (this.d.db.prepare('SELECT COUNT(*) AS n ' + filtered).get(...args) as { n: number }).n;
    const offset = f.offset ?? 0;
    const ids = this.d.db
      .prepare('SELECT f.id ' + filtered + ' ORDER BY f.id LIMIT ? OFFSET ?')
      .all(...args, f.limit ?? 25, offset) as { id: number }[];
    const items = ids.flatMap(({ id }) => {
      const finding = this.audit.get(project, id);
      if (!finding || !Object.hasOwn(finding.evidence, 'sentence')) return [];
      return [
        {
          key: finding.fingerprint,
          kind: finding.code,
          page: finding.pageId,
          pageName: finding.pageName,
          block: finding.blockId,
          document: finding.documentId,
          ...finding.evidence,
          decision: this.decision(project, finding.fingerprint),
        },
      ];
    });
    const more = offset + ids.length < total;
    return {
      items,
      total,
      nextOffset: more ? offset + ids.length : null,
      nextAfterId: more ? ids.at(-1)?.id : null,
    };
  }

  counts(project: string) {
    const byKind: Record<string, number> = Object.fromEntries(kinds.map((k) => [k, 0]));
    const byDecision: Record<string, number> = Object.fromEntries(
      ['undecided', ...decisions].map((k) => [k, 0]),
    );
    for (const r of this.d.db
      .prepare(
        "SELECT f.code,coalesce(d.decision,'undecided') AS decision,count(*) AS n " +
          join +
          ' GROUP BY f.code,d.decision',
      )
      .all(project) as { code: Kind; decision: string; n: number }[]) {
      byKind[r.code]! += r.n;
      byDecision[r.decision]! += r.n;
    }
    return { byKind, byDecision };
  }

  private decision(project: string, key: string) {
    const r = this.d.db
      .prepare(
        'SELECT decision,date,duplicate_of AS duplicateOf,note,actor FROM undated_decisions WHERE project_id=? AND key=?',
      )
      .get(project, key) as DecisionRow | undefined;
    return r ? { ...r, label: label(r.decision) } : null;
  }
  private current(project: string, key: string) {
    const row = this.d.db
      .prepare(
        "SELECT id FROM audit_findings WHERE project_id=? AND fingerprint=? AND category='undated_events' AND state='open'",
      )
      .get(project, key) as { id: number } | undefined;
    const f = row ? this.audit.get(project, row.id) : null;
    if (!f || typeof f.evidence.sentence !== 'string')
      throw new AuditError('UNKNOWN_KEY', 'No current undated event has that key in this project.');
    return f;
  }

  resolve(project: string, r: Resolution, actor: string) {
    const f = this.current(project, r.key);
    if (
      !actor ||
      (r.decision === 'dated') !== (r.date !== undefined) ||
      (r.decision === 'duplicate') !== (r.duplicateOf !== undefined)
    )
      throw new AuditError(
        'INVALID_DECISION',
        'A dated decision requires a date. A duplicate requires another key.',
      );
    if (r.duplicateOf) {
      this.current(project, r.duplicateOf);
      const seen = new Set([r.key]);
      let next: string | null = r.duplicateOf;
      while (next) {
        if (seen.has(next)) throw new AuditError('DUPLICATE_CYCLE', 'The duplicate link would make a cycle.');
        seen.add(next);
        next = this.decision(project, next)?.duplicateOf ?? null;
      }
    }
    let suggestions;
    if (r.date !== undefined) {
      const cal = this.d.chronology.calendar(project);
      if (!cal) throw new AuditError('NO_CALENDAR', 'The project has no stored chronology calendar.');
      const parsed = cal.parser.parse(r.date, this.d.chronology.config(project).style.date);
      const sentence = String(f.evidence.sentence);
      const field = typeof f.evidence.field === 'string' && f.documentId === null ? f.evidence.field : null;
      const isDateField = field && dateField(field);
      const description =
        !sentence || (isDateField && unknownSlot(sentence))
          ? `${f.pageName ?? f.pageId} — ${field ?? 'Date'}`
          : sentence;
      suggestions = {
        scope: 'propose',
        chronologyRow: {
          date: parsed.text,
          description,
          tool: f.evidence.rowId ? 'update_timeline_event' : 'create_timeline_event',
          args: f.evidence.rowId
            ? { event: { row_id: f.evidence.rowId }, date: r.date }
            : { name: description.slice(0, 500), description, date: r.date },
        },
        proseInsert: f.evidence.rowId
          ? {
              tool: 'write_page',
              text: `${description} (${parsed.text})`,
              location: 'Choose the source page that describes this chronology event.',
            }
          : {
              tool: field ? 'set_facts' : 'write_page',
              page: f.pageId,
              document: f.documentId,
              block: f.blockId,
              field,
              quote: sentence,
              text: isDateField ? r.date : `Recorded date: ${parsed.text}.`,
            },
      };
    }
    this.d.db.transaction(() => {
      this.d.db
        .prepare(
          `INSERT INTO undated_decisions(project_id,key,decision,date,duplicate_of,note,actor) VALUES(?,?,?,?,?,?,?)
        ON CONFLICT(project_id,key) DO UPDATE SET decision=excluded.decision,date=excluded.date,duplicate_of=excluded.duplicate_of,note=excluded.note,actor=excluded.actor`,
        )
        .run(project, r.key, r.decision, r.date ?? null, r.duplicateOf ?? null, r.note ?? null, actor);
      this.audit.acknowledge(project, f.id, label(r.decision), actor);
    })();
    return { key: r.key, decision: this.decision(project, r.key), ...(suggestions ? { suggestions } : {}) };
  }
}
