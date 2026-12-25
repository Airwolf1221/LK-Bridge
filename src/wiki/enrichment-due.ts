/** ADR 0160. The only calculator of due reasons. Called by the background
 * queue, and for the bounded selection just before a handout. */
import { processActivities } from '../observability/watchdog.js';
import { URL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { databaseFile } from '../db/open.js';
import { Slicer, SLICE_MS, yieldToLoop } from '../observability/slices.js';
import {
  JournalCache,
  changesSince,
  latestTypeEdit,
  affectedNeighbours,
  ordinary,
  typeChangeMakesDue,
} from './enrichment-changes.js';
import type { Reason, Check } from './enrichment-types.js';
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
  completed: number;
  start: number;
  /** TOOL-5: the latest attempt's handout, for whether a skipped or partly done page waits. */
  attemptSeq: number | null;
  attemptType: string | null;
  attemptChecklist: number | null;
  attemptFields: number | null;
  attemptRevisions: string | null;
  attemptFlag: number | null;
  /** An inferred record (unfinished work found in an old workstream) was never an attempt: it never waits. */
  attemptHanded: number;
}
export const priority = ['owner', 'never', 'own', 'checklist'] as const;
interface Page extends Candidate {
  reasons: Reason[];
  checks: Check[];
  previous: Version | null;
  /** TOOL-5: still due, but its latest attempt was skipped or partly done and nothing has changed since. */
  waiting: boolean;
}
export function summary(p: Page) {
  const state: 'enriched' | 'never' | 'due' | 'waiting' = !p.reasons.length
    ? 'enriched'
    : p.waiting
      ? 'waiting'
      : p.reasons.some((r) => r.kind === 'never')
        ? 'never'
        : 'due';
  return { entity: p.entity, name: p.name, type: p.type, state, last: p.last, reasons: p.reasons };
}

/**
 * TOOL-5 (the owner's decision of 24 December 2026): a page whose latest attempt (from a handout; an inferred partial
 * record is left out) was skipped or partly done waits until
 * something about it changes, or an agent asks for it (`next` with `retry`). It wakes when, since that attempt: the page
 * or one of its lives was changed by a revision the record doesn't cite (someone else's, or the agent's own uncited
 * edit; never a housekeeping or start-up pass); its type changed in a way that makes finished pages due, or it was
 * retyped; the owner flagged it or its type; or a question about it was answered. A waiting page stays due.
 */
function waits(
  svc: WikiService,
  wikiId: number,
  p: Page,
  typeRevisions: Map<string, ReturnType<typeof latestTypeEdit>>,
) {
  if ((p.outcome !== 'skipped' && p.outcome !== 'partly') || !p.attemptHanded) return false;
  const seq = p.attemptSeq ?? 0;
  const at = p.last ?? 0;
  const changed = svc.db
    .prepare(
      `SELECT 1 FROM revision_entities t JOIN revisions r ON r.id=t.revision_id
       WHERE t.person_id=@id AND r.application_seq>@seq AND r.housekeeping=0 AND r.author NOT GLOB 'bridge (*)'
         AND r.uid NOT IN (SELECT value FROM json_each(@cited)) LIMIT 1`,
    )
    .get({ id: p.id, seq, cited: p.attemptRevisions ?? '[]' });
  if (changed) return false;
  if (p.attemptType !== null && p.attemptType !== p.type) return false;
  if (!typeRevisions.has(p.type)) typeRevisions.set(p.type, latestTypeEdit(svc, wikiId, p.type));
  const change = typeRevisions.get(p.type);
  if (
    change &&
    (change.version === null || p.attemptChecklist === null
      ? change.seq > seq
      : change.version > Math.max(p.attemptChecklist, p.attemptFields ?? 0))
  )
    return false;
  const flagged = svc.db
    .prepare(
      `SELECT 1 FROM enrichment_flags WHERE entity_id=@id
         AND (CASE WHEN @flag IS NULL THEN flagged_at>@at ELSE id>@flag END) LIMIT 1`,
    )
    .get({ id: p.id, flag: p.attemptFlag, at });
  if (flagged) return false;
  const answered = svc.db
    .prepare(
      `SELECT 1 FROM question_entities qe JOIN questions q ON q.id=qe.question_id
       WHERE qe.entity_id IN (SELECT id FROM entities WHERE id=@id OR person_id=@id) AND q.state='answered'
         AND (CASE WHEN q.answered_rev IS NULL THEN q.answered_at>@at
           ELSE (SELECT application_seq FROM revisions WHERE id=q.answered_rev)>@seq END) LIMIT 1`,
    )
    .get({ id: p.id, at, seq });
  return !answered;
}

/**
 * `ownOnly`: the page's own changes, for a due handout. `pairs` (PERF-3), for a check handout: for each page, the
 * neighbours whose checks are wanted; a page then carries only those checks (each exactly as the whole circle gives
 * it, or none if that neighbour has left the circle) and no reasons at all.
 */
export function computePages(
  svc: WikiService,
  wikiId: number,
  ids: number[],
  options: { cache?: JournalCache; ownOnly?: boolean; pairs?: ReadonlyMap<number, readonly number[]> } = {},
) {
  const { pairs } = options;
  const rows = svc.db
    .prepare<[string, number], Candidate>(
      `SELECT e.id,e.uid entity,e.display_name name,e.type_key type,v.checklist_version checklist,v.fields_version fields,
    c.id credit,c.outcome='enriched' completed,c.application_seq seq,c.type_key previousType,c.checklist_version oldChecklist,c.fields_version oldFields,
    a.id attempt,a.recorded_at last,a.outcome,a.note,a.application_seq attemptSeq,a.type_key attemptType,
    a.checklist_version attemptChecklist,a.fields_version attemptFields,a.revisions attemptRevisions,
    (SELECT flag_id FROM enrichment_handed WHERE token=a.handout_token) attemptFlag,a.handout_token IS NOT NULL attemptHanded,
    -- An imported history can already have credit when a page first enters
    -- the index. A record from a live handout never advances check coverage.
    max((SELECT seq FROM enrichment_check_start),
        coalesce((SELECT application_seq FROM revisions WHERE id=e.created_rev),0),
        coalesce((SELECT initial.application_seq FROM enrichments initial
          WHERE initial.id=(SELECT min(id) FROM enrichments WHERE entity_id=e.id)
            AND initial.outcome='enriched' AND initial.handout_token IS NULL),0)) start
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
  const retype = svc.db.prepare<{ id: number; seq: number }, { uid: string }>(`
      SELECT r.uid FROM changes c JOIN revisions r ON r.id=c.revision_id
      WHERE c.item_kind='entity' AND c.item_id=@id AND r.application_seq>@seq AND ${ordinary}
        AND r.housekeeping=0 AND r.author NOT GLOB 'bridge (*)'
        AND c.before ->> 'type' IS NOT c.after ->> 'type'
      ORDER BY r.application_seq DESC LIMIT 1`);

  for (const row of rows) {
    const reasons: Reason[] = [];
    const previous =
      row.seq === null
        ? null
        : { type: row.previousType!, checklist: row.oldChecklist!, fields: row.oldFields! };
    if (pairs) {
      pages.set(row.id, { ...row, previous, reasons, checks: [], waiting: false });
      continue;
    }
    if (!row.completed) reasons.push({ kind: 'never' });
    if (previous) {
      if (row.type !== previous.type || row.checklist > previous.checklist || row.fields > previous.fields) {
        const key = row.type;
        if (!typeRevisions.has(key)) typeRevisions.set(key, latestTypeEdit(svc, wikiId, row.type));
        const change = typeRevisions.get(key);
        const moved = row.type !== previous.type ? retype.get({ id: row.id, seq: row.seq! }) : null;
        if (moved) reasons.push({ kind: 'checklist', revision: moved.uid });
        // FB-150: by version, not by sequence. An inferred record keeps the old work's sequence but the versions
        // it was inferred at, so an edit those versions include is not new to it, whatever came after. Only when
        // the page's type is still the record's: a pass's retype leaves versions of two types, which don't compare.
        else if (
          change &&
          (change.version === null || row.type !== previous.type
            ? change.seq > row.seq!
            : change.version > Math.max(previous.checklist, previous.fields))
        )
          reasons.push({ kind: 'checklist', revision: change.uid });
        else if (change === undefined && row.type === previous.type)
          reasons.push({ kind: 'checklist', revision: null });
      }
    }
    pages.set(row.id, { ...row, previous, reasons, checks: [], waiting: false });
  }
  if (!pairs)
    for (const f of svc.db
      .prepare<[string], { id: number; origin: string; note: string | null; at: number }>(
        'SELECT entity_id id,origin,note,flagged_at at FROM enrichment_flags f WHERE entity_id IN (SELECT value FROM json_each(?)) ORDER BY f.id',
      )
      .all(JSON.stringify(ids)))
      pages.get(f.id)?.reasons.push({ kind: 'owner', origin: f.origin, note: f.note, at: f.at });
  const changes = changesSince(svc, rows, options.cache, pairs ?? (options.ownOnly ? 'own' : 'circle'));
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
    const groups = new Map<string, Check>();
    for (const { page, entity, name, revision, own, person, seq, baseline } of changes) {
      const p = pages.get(page)!;
      if (own) {
        if (cited.has(page + ':' + revision)) continue;
        const reason = p.reasons.find((r) => r.kind === 'own');
        if (reason) {
          reason.revision = revision;
          reason.revisions.push(revision);
        } else p.reasons.push({ kind: 'own', revision, revisions: [revision] });
        continue;
      }
      const key = page + ':' + entity;
      const existing = groups.get(key);
      if (existing) {
        existing.revision = revision;
        existing.revisions.push(revision);
        continue;
      }
      const check = {
        entity,
        name,
        revision,
        revisions: [revision],
        oldest: seq,
        baseline,
        neighbour: person,
      };
      groups.set(key, check);
      p.checks.push(check);
    }
  }
  for (const p of pages.values()) {
    p.reasons.sort((a, b) => priority.indexOf(a.kind) - priority.indexOf(b.kind));
    if (!pairs && p.reasons.length) p.waiting = waits(svc, wikiId, p, typeRevisions);
  }
  return [...pages.values()];
}

// Only the worker keeps a read cursor across turns. No writer transaction
// spans a yield. Replay after a failure is harmless (INSERT OR IGNORE).
// PERF-2: `whole` is false only for a revision's first time through the queue;
// see affectedNeighbours for what an enrichment run's revision then queues.
function* invalidate(svc: WikiService, revision: number, whole: boolean) {
  const subjects = svc.db.prepare<[number, number, number], { id: number }>(`
    SELECT person_id id FROM revision_entities WHERE revision_id=?
    UNION ALL
    SELECT e.id FROM type_changes t JOIN revisions r ON r.id=t.revision_id
    JOIN entities e ON e.wiki_id=r.wiki_id AND e.type_key=t.type_key AND e.deleted=0 AND e.person_id IS NULL
    WHERE t.revision_id=? AND ${typeChangeMakesDue}
    UNION ALL
    SELECT coalesce(e.person_id,e.id) FROM revisions r, json_each(r.ops) op
    JOIN questions q ON q.uid=op.value ->> '$.question' AND q.answered_rev=r.id
    JOIN question_entities qe ON qe.question_id=q.id JOIN entities e ON e.id=qe.entity_id
    WHERE r.id=? AND op.value ->> '$.op'='answer_question'`);
  // TOOL-5: an answered question wakes a waiting page it is about.
  const rows = subjects.iterate(revision, revision, revision);
  for (const { id } of svc.db.readonly ? rows : [...rows]) yield id;
  yield* affectedNeighbours(svc, revision, whole);
}

// The same reader runs inline for in-memory fixtures, which have no second
// connection. Return only the columns to write, even for a very large history.
// A revision without `whole` takes its whole circle.
export type DueRequest = { revision: number; whole?: boolean } | { wiki: number; ids: number[] };
export function dueReader(svc: WikiService) {
  const cache = new JournalCache();
  let walk: { key: string; steps: ReturnType<typeof invalidate> } | undefined;
  return (request: DueRequest) => {
    if ('revision' in request) {
      const whole = request.whole ?? true;
      const key = request.revision + ':' + whole;
      // The reader can outlive a drain (PERF-2): a walk left by a failed one
      // is closed, never continued for another revision.
      if (walk && walk.key !== key) {
        walk.steps.return(undefined);
        walk = undefined;
      }
      walk ??= { key, steps: invalidate(svc, request.revision, whole) };
      const slice = new Slicer();
      const ids: number[] = [];
      do {
        const step = walk.steps.next();
        if (step.done) {
          walk = undefined;
          return { ids, done: true };
        }
        if (step.value !== undefined) ids.push(step.value);
      } while (!slice.due() && ids.length < 512);
      return { ids, done: false };
    }
    const pages = svc.db.transaction(() =>
      computePages(svc, request.wiki, request.ids, { cache }).map((p) => ({
        id: p.id,
        type: p.type,
        state: summary(p).state,
        reasons: JSON.stringify(p.reasons),
        checks: JSON.stringify(p.checks),
        count: p.checks.length,
        mask: p.reasons.reduce((bits, r) => bits | (1 << priority.indexOf(r.kind)), 0),
        rank: p.reasons.length ? priority.indexOf(p.reasons[0]!.kind) : null,
        last: p.last,
        name: p.name,
        uid: p.entity,
      })),
    )();
    return { pages };
  };
}
type Reply = ReturnType<ReturnType<typeof dueReader>>;

interface Target {
  id: number;
  wiki: number;
  slug: string;
}
interface Progress {
  changed: Set<string>;
  settled: Set<number>;
  count: number;
}

/** PERF-2: how long the kept reader waits idle before its worker is ended. */
const READER_IDLE_MS = 60_000;

class DueIndex {
  private seed: Generator<void> | undefined;
  private running: Promise<void> | undefined;
  private rebuildStart: number | undefined;
  private log: StartupLog | undefined;
  private readonly urgent = new Map<number, (() => void)[]>();
  // PERF-2: one reader (and its worker) kept between drains, so a record with
  // an empty queue does not wait for a worker to start. It is closed after a
  // minute idle, after a failed drain (no cursor is ever left open in it), once
  // the database has closed, and on close(). Its JournalCache empties itself
  // whenever a revision is applied, so only the start-up is saved.
  private reader: Reader | undefined;
  private idle: ReturnType<typeof setTimeout> | undefined;
  constructor(private readonly svc: WikiService) {}

  private openReader() {
    clearTimeout(this.idle);
    this.idle = undefined;
    return (this.reader ??= new Reader(this.svc));
  }
  private releaseReader(failed: boolean) {
    if (failed || !this.svc.db.open) {
      void this.closeReader();
      return;
    }
    clearTimeout(this.idle);
    this.idle = setTimeout(() => void this.closeReader(), READER_IDLE_MS);
    this.idle.unref();
  }
  private closeReader() {
    clearTimeout(this.idle);
    this.idle = undefined;
    const reader = this.reader;
    this.reader = undefined;
    return reader?.close() ?? Promise.resolve();
  }
  /** Ends the kept reader: at shutdown, and before anything replaces the database file. */
  async close() {
    await this.closeReader();
  }

  rebuild(log?: StartupLog) {
    this.log = log;
    this.rebuildStart = performance.now();
    this.seed = this.rebuildSteps();
    return this.drain();
  }
  private *rebuildSteps() {
    const { db } = this.svc;
    // Only discard pre-rebuild hints. Drafts with lower ids may apply later.
    const seq = db.prepare<[], { n: number }>('SELECT max(application_seq) n FROM revisions').get()!.n;
    for (;;) {
      const result = db
        .prepare(
          `DELETE FROM enrichment_pending WHERE revision_id IN (
        SELECT p.revision_id FROM enrichment_pending p JOIN revisions r ON r.id=abs(p.revision_id)
        WHERE r.application_seq<=? LIMIT 512)`,
        )
        .run(seq);
      if (!result.changes) break;
      yield;
    }
    // Include obsolete rows so deletions and moves into lives remove old pages.
    for (const sql of [
      'SELECT entity_id id FROM enrichment_due WHERE entity_id>?',
      'SELECT id FROM entities WHERE id>? AND deleted=0 AND person_id IS NULL',
    ]) {
      const next = db.prepare<[number], { id: number }>(sql + ' ORDER BY id LIMIT 512');
      let after = 0;
      for (;;) {
        const rows = next.all(after);
        if (!rows.length) break;
        this.mark(rows.map((r) => r.id));
        after = rows.at(-1)!.id;
        yield;
      }
    }
  }
  private mark(ids: number[]) {
    this.svc.db
      .prepare('INSERT OR IGNORE INTO enrichment_dirty SELECT value FROM json_each(?)')
      .run(JSON.stringify(ids));
  }
  // A new page can open before its first row exists. Await just this page,
  // leaving unknown, deleted and out-of-wiki ids to the usual 404.
  async ensurePage(wiki: number, entity: string) {
    const missing = this.svc.db
      .prepare<[number, string], { id: number }>(
        `
      SELECT e.id FROM entities e WHERE e.wiki_id=? AND e.uid=? AND e.deleted=0 AND e.person_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM enrichment_due d WHERE d.entity_id=e.id)`,
      )
      .get(wiki, entity);
    if (missing) {
      this.mark([missing.id]);
      await this.prioritise(missing.id);
    }
  }
  // A record also replies with the new state. Give that page first place
  // without waiting for an entire type to finish.
  prioritise(id: number) {
    return new Promise<void>((resolve, reject) => {
      const waiting = this.urgent.get(id) ?? [];
      waiting.push(resolve);
      this.urgent.set(id, waiting);
      void this.drain().catch(reject);
    });
  }
  drain() {
    this.running ??= this.run();
    return this.running;
  }
  // PERF-2 (migration 0052): a revision's first time through waits as its id
  // negated; a plain id (every reclassification) takes the whole circle.
  private async expand(reader: Reader, pending: number) {
    const { db } = this.svc;
    const revision = Math.abs(pending);
    const whole = pending > 0;
    const end = processActivities.begin('task', 'wiki:enrichment-due', { phase: 'invalidate', revision });
    try {
      // Keep this revision pending until the last slice has committed. Finish
      // its cursor before lending the reader to any page computation.
      while (db.open) {
        const result = await reader.read({ revision, whole });
        if (!db.open) return;
        if (!result.ids) throw new Error('Expected enrichment invalidation');
        this.mark(result.ids);
        if (result.done) {
          // The whole circle covers a first pass still waiting. A revision
          // reclassified during a first pass keeps its plain id, for next.
          db.prepare('DELETE FROM enrichment_pending WHERE revision_id IN (?,?)').run(
            pending,
            whole ? -revision : pending,
          );
          return;
        }
        await yieldToLoop();
      }
    } finally {
      end();
    }
  }

  private async refresh(reader: Reader, rows: Target[], progress: Progress) {
    const { db } = this.svc;
    const { wiki, slug } = rows[0]!;
    const ids = rows.filter((r) => r.wiki === wiki).map((r) => r.id);
    const end = processActivities.begin('task', 'wiki:enrichment-due', {
      phase: 'batch',
      first: ids[0],
      batch: ids.length,
    });
    try {
      // Claim before reading. A flag, record or removed edge arriving
      // meanwhile can now enqueue the same id again without being lost.
      db.prepare('DELETE FROM enrichment_dirty WHERE entity_id IN (SELECT value FROM json_each(?))').run(
        JSON.stringify(ids),
      );
      const result = await reader.read({ wiki, ids });
      if (!db.open) return 0;
      if (!result.pages) throw new Error('Expected enrichment pages');
      const pages = new Map(result.pages.map((p) => [p.id, p]));
      const dirty = db.prepare('SELECT 1 FROM enrichment_dirty WHERE entity_id=?');
      const due = db.prepare('SELECT 1 FROM enrichment_due WHERE entity_id=? AND priority IS NOT NULL');
      const remove = db.prepare('DELETE FROM enrichment_due WHERE entity_id=?');
      const put =
        db.prepare(`INSERT INTO enrichment_due(entity_id,wiki_id,type_key,state,reasons,mask,priority,last_attempt,name,uid,checks,check_count)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(entity_id) DO UPDATE SET
          type_key=excluded.type_key,state=excluded.state,reasons=excluded.reasons,mask=excluded.mask,
          priority=excluded.priority,last_attempt=excluded.last_attempt,name=excluded.name,checks=excluded.checks,check_count=excluded.check_count
          WHERE (type_key,state,reasons,last_attempt,name,checks) IS NOT
            (excluded.type_key,excluded.state,excluded.reasons,excluded.last_attempt,excluded.name,excluded.checks)`);
      let cursor = 0;
      const save = db.transaction(() => {
        const slice = new Slicer();
        const saved: number[] = [];
        do {
          const id = ids[cursor++]!;
          if (dirty.get(id)) continue;
          const p = pages.get(id);
          if (p && this.rebuildStart !== undefined) {
            if (p.rank !== null) progress.settled.delete(id);
            else if (due.get(id)) progress.settled.add(id);
          }
          const write = p
            ? put.run(
                id,
                wiki,
                p.type,
                p.state,
                p.reasons,
                p.mask,
                p.rank,
                p.last,
                p.name,
                p.uid,
                p.checks,
                p.count,
              )
            : remove.run(id);
          if (write.changes) progress.changed.add(slug);
          saved.push(id);
        } while (cursor < ids.length && !slice.due());
        return saved;
      });
      while (db.open) {
        for (const id of save()) {
          for (const resolve of this.urgent.get(id) ?? []) resolve();
          this.urgent.delete(id);
          progress.count++;
        }
        if (cursor === ids.length) break;
        await yieldToLoop();
      }
      return ids.length;
    } catch (error) {
      if (db.open) this.mark(ids);
      throw error;
    } finally {
      end();
    }
  }

  private async run() {
    const { db } = this.svc;
    const progress: Progress = { changed: new Set(), settled: new Set(), count: 0 };
    const reader = this.openReader();
    let failed = false;
    let width = 1;
    const slice = new Slicer();
    try {
      for (;;) {
        await slice.turn();
        if (!db.open) {
          if (this.urgent.size) throw new Error('Wiki closed during enrichment update');
          return;
        }
        if (this.seed && !this.urgent.size) {
          const end = processActivities.begin('task', 'wiki:enrichment-due', { phase: 'rebuild' });
          try {
            while (!slice.due()) {
              if (this.seed.next().done) {
                this.seed = undefined;
                break;
              }
            }
          } finally {
            end();
          }
          continue;
        }
        if (!this.urgent.size) {
          // A plain id before its negated one: the whole circle wins.
          const pending = db
            .prepare<[], { id: number }>(
              'SELECT revision_id id FROM enrichment_pending ORDER BY abs(revision_id),revision_id DESC LIMIT 1',
            )
            .get();
          if (pending) {
            await this.expand(reader, pending.id);
            continue;
          }
        }
        do {
          const first = this.urgent.keys().next().value;
          const rows = db
            .prepare<[number, number], Target>(
              `
          SELECT d.entity_id id,e.wiki_id wiki,w.slug FROM enrichment_dirty d
          LEFT JOIN entities e ON e.id=d.entity_id LEFT JOIN wikis w ON w.id=e.wiki_id
          WHERE d.entity_id>=? ORDER BY d.entity_id LIMIT ?`,
            )
            .all(first ?? 0, first === undefined ? width : 1);
          if (!rows.length) break;
          const start = performance.now();
          const n = await this.refresh(reader, rows, progress);
          // Target one slice per database round trip. Bound the message size
          // and double at most, but shrink immediately after an expensive read.
          const elapsed = performance.now() - start;
          width = Math.max(1, Math.min(n * 2, Math.round((n * SLICE_MS) / elapsed), 128));
        } while (db.open && !slice.due() && !this.urgent.size && !this.seed);
        if (
          db.open &&
          !this.seed &&
          !this.urgent.size &&
          !db
            .prepare('SELECT 1 FROM enrichment_dirty UNION ALL SELECT 1 FROM enrichment_pending LIMIT 1')
            .get()
        )
          break;
      }
    } catch (error) {
      failed = true;
      this.urgent.clear();
      throw error;
    } finally {
      // Release the drain in the same turn as the empty-queue check. A
      // record continuation can enqueue its next page in the next microtask.
      this.running = undefined;
      this.releaseReader(failed);
    }
    if (this.rebuildStart !== undefined) {
      const conversion = db
        .prepare<[], { converted: number }>(
          'SELECT converted FROM enrichment_check_start WHERE converted IS NOT NULL',
        )
        .get();
      if (conversion) db.exec('UPDATE enrichment_check_start SET converted=NULL');
      this.log?.info(
        {
          pages: progress.count,
          ...(conversion ? { checksCreated: conversion.converted } : {}),
          noLongerDue: progress.settled.size,
          // TOOL-5: beside the enrichment-citations-marked pass's openChecksBefore.
          openChecks: db
            .prepare<[], { n: number }>('SELECT coalesce(sum(check_count),0) n FROM enrichment_due')
            .get()!.n,
          ms: Math.round(performance.now() - this.rebuildStart),
        },
        'wiki: enrichment due state rebuilt',
      );
      this.rebuildStart = undefined;
    }
    for (const wiki of progress.changed) wikiChanged({ wiki, change: 'enrichment', scope: {} });
  }
}

class Reader {
  private worker: Worker | undefined;
  private readonly local;
  private file: string | null | undefined;
  constructor(private readonly svc: WikiService) {
    this.local = dueReader(svc);
  }
  private closed = false;
  async read(job: DueRequest): Promise<Reply> {
    // A drain still running when the queue is closed fails, rather than start a worker nothing would end.
    if (this.closed) throw new Error('Enrichment reader closed');
    if (this.file === undefined) this.file = databaseFile(this.svc.db);
    const file = this.file;
    if (!file) return this.local(job);
    if (!this.worker) {
      const source = import.meta.url.endsWith('.ts');
      const entry = new URL(source ? './enrichment-worker.ts' : './enrichment-worker.js', import.meta.url);
      const started = new Worker(entry, { workerData: file, execArgv: source ? ['--import', 'tsx'] : [] });
      // PERF-2: kept between drains, it never holds up a shutdown; one that
      // stops or fails while idle is dropped (and a read waiting on it fails).
      started.unref();
      const drop = () => {
        if (this.worker === started) this.worker = undefined;
      };
      started.on('error', drop);
      started.on('exit', drop);
      this.worker = started;
    }
    const worker = this.worker;
    return new Promise<Reply>((resolve, reject) => {
      const cleanup = () => {
        worker.unref();
        worker.off('message', message);
        worker.off('error', failed);
        worker.off('exit', exit);
      };
      const message = (result: Reply) => {
        cleanup();
        resolve(result);
      };
      const failed = (err: Error) => {
        cleanup();
        reject(err);
      };
      const exit = (code: number) => failed(new Error('Enrichment reader stopped (exit ' + code + ')'));
      worker.once('message', message);
      worker.once('error', failed);
      worker.once('exit', exit);
      // Referenced only while a read is waiting, so a script awaiting it runs on.
      worker.ref();
      worker.postMessage(job);
    });
  }
  async close() {
    this.closed = true;
    const worker = this.worker;
    this.worker = undefined;
    await worker?.terminate();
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
