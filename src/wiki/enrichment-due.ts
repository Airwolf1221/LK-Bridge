/** ADR 0160. The only calculator of due reasons. Called by the background
 * queue, and for the bounded selection just before a handout. */
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { changesSince, latestTypeEdit, affectedNeighbours, outsideRun } from './enrichment-changes.js';
import type { Reason } from './enrichment-types.js';
import type { WikiService } from './service.js';
import { wikiChanged } from './events.js';
import type { StartupLog } from './startup.js';

export type Outcome = 'enriched' | 'partly' | 'skipped';
export interface Version {
  type: string;
  checklist: number;
  fields: number;
}
interface Candidate extends Version {
  id: number;
  entity: string;
  name: string;
  seq: number | null;
  last: number | null;
  previousType: string | null;
  oldChecklist: number | null;
  oldFields: number | null;
  attempt: number | null;
  outcome: Outcome | null;
  note: string | null;
  credit: number | null;
  stream: number | null;
}
export const priority = ['owner', 'never', 'partly', 'skipped', 'own', 'checklist', 'connected'] as const;
interface Page extends Candidate {
  reasons: Reason[];
  previous: Version | null;
}
export function summary(p: Page) {
  const state: 'enriched' | 'never' | 'due' = !p.reasons.length
    ? 'enriched'
    : p.outcome === null
      ? 'never'
      : 'due';
  return { entity: p.entity, name: p.name, type: p.type, state, last: p.last, reasons: p.reasons };
}

export function computePages(svc: WikiService, wikiId: number, ids: number[]) {
  const rows = svc.db
    .prepare<[string, number], Candidate>(
      `SELECT e.id,e.uid entity,e.display_name name,e.type_key type,v.checklist_version checklist,v.fields_version fields,
    c.id credit,c.application_seq seq,c.type_key previousType,c.checklist_version oldChecklist,c.fields_version oldFields,
    a.id attempt,a.workstream_id stream,a.recorded_at last,a.outcome,a.note
   FROM entities e JOIN enrichment_types v ON v.wiki_id=e.wiki_id AND v.type_key=e.type_key
   LEFT JOIN enrichments c ON c.id=coalesce(
     (SELECT max(id) FROM enrichments WHERE entity_id=e.id AND outcome='enriched'),
     (SELECT min(id) FROM enrichments WHERE entity_id=e.id AND outcome='partly'))
   LEFT JOIN enrichments a ON a.id=(SELECT max(id) FROM enrichments WHERE entity_id=e.id)
   WHERE e.id IN (SELECT value FROM json_each(?)) AND e.wiki_id=? AND e.deleted=0 AND e.person_id IS NULL
   ORDER BY e.display_name COLLATE NOCASE,e.uid`,
    )
    .all(JSON.stringify(ids), wikiId);
  const pages = new Map<number, Page>();
  const typeRevisions = new Map<string, ReturnType<typeof latestTypeEdit>>();
  const retype = svc.db.prepare<{ id: number; seq: number; stream: number | null }, { uid: string }>(`
      SELECT r.uid FROM changes c JOIN revisions r ON r.id=c.revision_id
      WHERE c.item_kind='entity' AND c.item_id=@id AND r.application_seq>@seq AND ${outsideRun('@stream')}
        AND r.housekeeping=0 AND r.author NOT GLOB 'bridge (*)'
        AND c.before ->> 'type' IS NOT c.after ->> 'type'
      ORDER BY r.application_seq DESC LIMIT 1`);
  const bases: { id: number; seq: number; stream: number | null }[] = [];
  for (const row of rows) {
    const reasons: Reason[] = [];
    const previous =
      row.seq === null
        ? null
        : { type: row.previousType!, checklist: row.oldChecklist!, fields: row.oldFields! };
    if (!previous) reasons.push({ kind: 'never' });
    else {
      bases.push({ id: row.id, seq: row.seq!, stream: row.stream });
      if (row.type !== previous.type || row.checklist > previous.checklist || row.fields > previous.fields) {
        const key = JSON.stringify([row.type, row.stream]);
        if (!typeRevisions.has(key))
          typeRevisions.set(key, latestTypeEdit(svc, wikiId, row.type, row.stream));
        const change = typeRevisions.get(key);
        const moved =
          row.type !== previous.type ? retype.get({ id: row.id, seq: row.seq!, stream: row.stream }) : null;
        if (moved) reasons.push({ kind: 'checklist', revision: moved.uid });
        else if (change && change.seq > row.seq!) reasons.push({ kind: 'checklist', revision: change.uid });
        else if (change === undefined && row.type === previous.type)
          reasons.push({ kind: 'checklist', revision: null });
      }
    }
    if (row.outcome && row.outcome !== 'enriched') reasons.push({ kind: row.outcome, note: row.note! });
    pages.set(row.id, { ...row, previous, reasons });
  }
  for (const f of svc.db
    .prepare<[string], { id: number; origin: string; note: string | null; at: number }>(
      'SELECT entity_id id,origin,note,flagged_at at FROM enrichment_flags f WHERE entity_id IN (SELECT value FROM json_each(?)) ORDER BY f.id',
    )
    .all(JSON.stringify(ids)))
    pages.get(f.id)?.reasons.push({ kind: 'owner', origin: f.origin, note: f.note, at: f.at });
  const changes = changesSince(svc, bases);
  if (changes.length) {
    const cited = new Set(
      svc.db
        .prepare<[string], { key: string }>(
          `SELECT a.entity_id||':'||j.value AS key
       FROM json_each(?) p JOIN enrichments a ON a.entity_id=p.value ->> 'id' AND a.id>=p.value ->> 'credit'
       JOIN json_each(a.revisions) j`,
        )
        .all(JSON.stringify([...pages.values()].map(({ id, credit }) => ({ id, credit }))))
        .map((x) => x.key),
    );
    // changesSince is in application order, even for a draft opened earlier.
    const groups = new Map<string, Extract<Reason, { kind: 'connected' | 'own' }>>();
    for (const { page, entity, name, revision, own } of changes) {
      if (cited.has(page + ':' + revision)) continue;
      const key = page + ':' + entity;
      const existing = groups.get(key);
      if (existing) {
        existing.revision = revision;
        existing.revisions.push(revision);
        continue;
      }
      const group: Extract<Reason, { kind: 'connected' | 'own' }> = own
        ? { kind: 'own', revision, revisions: [revision] }
        : { kind: 'connected', entity, name, revision, revisions: [revision] };
      groups.set(key, group);
      pages.get(page)!.reasons.push(group);
    }
  }
  for (const p of pages.values())
    p.reasons.sort((a, b) => priority.indexOf(a.kind) - priority.indexOf(b.kind));
  return [...pages.values()];
}

// The journal and graph are read only after commit. Category-only batches,
// housekeeping and local notes do not fan out to every participant.
function invalidate(svc: WikiService, revision: number) {
  const db = svc.db;
  db.prepare(
    `INSERT OR IGNORE INTO enrichment_dirty
    SELECT person_id FROM revision_entities WHERE revision_id=?`,
  ).run(revision);
  db.prepare(
    `INSERT OR IGNORE INTO enrichment_dirty
    SELECT e.id FROM type_changes t JOIN revisions r ON r.id=t.revision_id
    JOIN entities e ON e.wiki_id=r.wiki_id AND e.type_key=t.type_key AND e.deleted=0 AND e.person_id IS NULL
    WHERE t.revision_id=? AND json_extract(t.before,'$.checklist','$.fields','$.lifecycle','$.incarnations')
      IS NOT json_extract(t.after,'$.checklist','$.fields','$.lifecycle','$.incarnations')`,
  ).run(revision);
  const mark = db.prepare('INSERT OR IGNORE INTO enrichment_dirty VALUES (?)');
  for (const { id } of affectedNeighbours(svc, revision)) mark.run(id);
  db.prepare('DELETE FROM enrichment_pending WHERE revision_id=?').run(revision);
}

const BATCH = 32;
class DueIndex {
  private running: Promise<void> | undefined;
  private rebuildStart: number | undefined;
  private log: StartupLog | undefined;
  private readonly urgent = new Map<number, (() => void)[]>();
  constructor(private readonly svc: WikiService) {}

  rebuild(log?: StartupLog) {
    this.log = log;
    this.rebuildStart = performance.now();
    // Preserve the previous snapshot while it is refreshed. Include obsolete
    // rows so that a deletion or a move into a life also removes its old page.
    this.svc.db.transaction(() => {
      this.svc.db.exec(`DELETE FROM enrichment_pending;
        INSERT OR IGNORE INTO enrichment_dirty SELECT entity_id FROM enrichment_due;
        INSERT OR IGNORE INTO enrichment_dirty SELECT id FROM entities WHERE deleted=0 AND person_id IS NULL;`);
    })();
    return this.drain();
  }
  // A record replies with the new state. Give that page first place in the
  // next background turn without waiting for an entire type to finish.
  recorded(id: number) {
    return new Promise<void>((resolve, reject) => {
      const waiting = this.urgent.get(id) ?? [];
      waiting.push(resolve);
      this.urgent.set(id, waiting);
      void this.drain().catch(reject);
    });
  }
  drain() {
    this.running ??= this.run().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }
  private async run() {
    const { svc } = this;
    const db = svc.db;
    const changed = new Set<string>();
    let count = 0;
    const settled = new Set<number>();
    for (;;) {
      await yieldTurn();
      if (!db.open) {
        if (this.urgent.size) throw new Error('Wiki closed during enrichment update');
        return;
      }
      const pending = db
        .prepare<[], { id: number }>('SELECT revision_id id FROM enrichment_pending LIMIT 1')
        .get();
      if (pending && !this.urgent.size) {
        db.transaction(() => invalidate(svc, pending.id))();
        continue;
      }
      const first = this.urgent.keys().next().value;
      const rows =
        first === undefined
          ? db.prepare<[], { id: number }>(`SELECT entity_id id FROM enrichment_dirty LIMIT ${BATCH}`).all()
          : [{ id: first }];
      if (!rows.length) break;
      db.transaction(() => {
        const ids = JSON.stringify(rows.map((r) => r.id));
        const groups = db
          .prepare<[string], { id: number; slug: string; ids: string }>(
            `
          SELECT w.id,w.slug,json_group_array(e.id) ids FROM entities e JOIN wikis w ON w.id=e.wiki_id
          WHERE e.id IN (SELECT value FROM json_each(?)) GROUP BY w.id`,
          )
          .all(ids);
        const previouslyDue =
          this.rebuildStart === undefined
            ? undefined
            : new Set(
                db
                  .prepare<[string], { id: number }>(
                    'SELECT entity_id id FROM enrichment_due WHERE priority IS NOT NULL AND entity_id IN (SELECT value FROM json_each(?))',
                  )
                  .all(ids)
                  .map((r) => r.id),
              );
        const put =
          db.prepare(`INSERT INTO enrichment_due(entity_id,wiki_id,type_key,state,reasons,mask,priority,last_attempt,name,uid)
          VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(entity_id) DO UPDATE SET
          type_key=excluded.type_key,state=excluded.state,reasons=excluded.reasons,mask=excluded.mask,
          priority=excluded.priority,last_attempt=excluded.last_attempt,name=excluded.name
          WHERE (type_key,state,reasons,last_attempt,name) IS NOT
            (excluded.type_key,excluded.state,excluded.reasons,excluded.last_attempt,excluded.name)`);
        for (const g of groups) {
          const remaining = new Set(JSON.parse(g.ids) as number[]);
          for (const p of computePages(svc, g.id, [...remaining])) {
            remaining.delete(p.id);
            const mask = p.reasons.reduce((bits, r) => bits | (1 << priority.indexOf(r.kind)), 0);
            const rank = p.reasons.length ? priority.indexOf(p.reasons[0]!.kind) : null;
            if (rank !== null) settled.delete(p.id);
            else if (previouslyDue?.has(p.id)) settled.add(p.id);
            if (
              put.run(
                p.id,
                g.id,
                p.type,
                summary(p).state,
                JSON.stringify(p.reasons),
                mask,
                rank,
                p.last,
                p.name,
                p.entity,
              ).changes
            )
              changed.add(g.slug);
          }
          for (const id of remaining)
            if (db.prepare('DELETE FROM enrichment_due WHERE entity_id=?').run(id).changes)
              changed.add(g.slug);
        }
        db.prepare('DELETE FROM enrichment_dirty WHERE entity_id IN (SELECT value FROM json_each(?))').run(
          ids,
        );
      })();
      if (first !== undefined) {
        for (const resolve of this.urgent.get(first)!) resolve();
        this.urgent.delete(first);
      }
      count += rows.length;
    }
    if (this.rebuildStart !== undefined) {
      this.log?.info(
        { pages: count, noLongerDue: settled.size, ms: Math.round(performance.now() - this.rebuildStart) },
        'wiki: enrichment due state rebuilt',
      );
      this.rebuildStart = undefined;
    }
    for (const wiki of changed) wikiChanged({ wiki, change: 'enrichment', scope: {} });
  }
}
const workers = new WeakMap<WikiService, DueIndex>();
export function dueIndex(svc: WikiService) {
  let index = workers.get(svc);
  if (!index) {
    index = new DueIndex(svc);
    workers.set(svc, index);
  }
  return index;
}
