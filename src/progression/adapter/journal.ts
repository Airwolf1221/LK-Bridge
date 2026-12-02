import type { Db } from '../../db/open.js';
import type { LedgerEvent } from '../core/types.js';
import { digest } from '../core/values.js';

export interface PendingNativeJob {
  readonly event: LedgerEvent;
  readonly jobId: string;
  readonly keys: readonly string[];
  readonly head: string | null;
}

export class SkillsJournal {
  private readonly active = new Set<string>();
  constructor(private readonly db: Db) {}
  async writer<T>(project: string, page: string, run: () => Promise<T>): Promise<T> {
    const key = JSON.stringify([project, page]);
    if (this.active.has(key)) throw new Error('WRITER_BUSY');
    this.active.add(key);
    try {
      return await run();
    } finally {
      this.active.delete(key);
    }
  }
  intent(project: string, page: string, event: LedgerEvent) {
    this.db
      .prepare(
        'INSERT OR IGNORE INTO skills_operations(project,page,event_id,event_hash,intent) VALUES (?,?,?,?,?)',
      )
      .run(project, page, event.eventId, digest(event), JSON.stringify(event));
  }
  entry(project: string, page: string, id: string, hash: string) {
    const row = this.db
      .prepare(
        'SELECT steps FROM skills_operations WHERE project=? AND page=? AND event_id=? AND event_hash=?',
      )
      .get(project, page, id, hash) as { steps: string } | undefined;
    return (
      row && {
        steps: JSON.parse(row.steps) as Record<string, string>,
      }
    );
  }
  step(project: string, page: string, id: string, hash: string, step: string, outcome: string) {
    this.db
      .prepare(
        'UPDATE skills_operations SET steps=json_patch(steps,?) WHERE project=? AND page=? AND event_id=? AND event_hash=?',
      )
      .run(JSON.stringify({ [step]: outcome }), project, page, id, hash);
  }
  queue(project: string, page: string, { event, ...pending }: PendingNativeJob) {
    this.db
      .prepare(
        'UPDATE skills_operations SET pending_job=? WHERE project=? AND page=? AND event_id=? AND event_hash=?',
      )
      .run(JSON.stringify(pending), project, page, event.eventId, digest(event));
  }
  pending(project: string, page: string): PendingNativeJob | undefined {
    const row = this.db
      .prepare<[string, string], { intent: string; pending_job: string }>(
        'SELECT intent,pending_job FROM skills_operations WHERE project=? AND page=? AND pending_job IS NOT NULL',
      )
      .get(project, page);
    if (row)
      return {
        ...(JSON.parse(row.pending_job) as Omit<PendingNativeJob, 'event'>),
        event: JSON.parse(row.intent) as LedgerEvent,
      };
  }
  settle(
    project: string,
    page: string,
    { event, keys }: PendingNativeJob,
    outcome: 'verified' | 'unconfirmed',
  ) {
    this.db
      .prepare(
        'UPDATE skills_operations SET pending_job=NULL,steps=json_patch(steps,?) WHERE project=? AND page=? AND event_id=? AND event_hash=?',
      )
      .run(
        JSON.stringify(Object.fromEntries(keys.map((key) => [key, outcome]))),
        project,
        page,
        event.eventId,
        digest(event),
      );
  }
  ap(project: string, page: string, property: string) {
    return this.db
      .prepare('SELECT item,position FROM skills_ap_items WHERE project=? AND page=? AND property=?')
      .get(project, page, property) as { item: string; position: number } | undefined;
  }
  rememberAp(project: string, page: string, property: string, item: string, position: number) {
    this.db
      .prepare(
        'INSERT INTO skills_ap_items VALUES (?,?,?,?,?) ON CONFLICT DO UPDATE SET item=excluded.item,position=excluded.position',
      )
      .run(project, page, property, item, position);
  }
}
