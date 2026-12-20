/**
 * W4b.2 (ADR 0121): the nightly sweeps. A sweeping agent reviews the wiki a few entities at a time: this hands out the
 * next ones (those changed since their last review first, then the least recently reviewed, never reviewed first of all,
 * up to the night's cap), each with its documents and facts; records each review at the revision the entity stood at;
 * raises what the agent could not fix as a finding of kind `sweep` (never one the owner dismissed); and sums the night up.
 *
 * The agent applies plain fixes as ordinary revisions and raises canon conflicts with wiki_ask, never picking a side:
 * this module only keeps the night's account (migration 0012). Nothing here writes LegendKeeper.
 */
import { wikiChanged } from './events.js';
import { createHash } from 'node:crypto';
import { blocksToMarkdown } from './markdown.js';
import { Findings } from './checks/findings.js';
import type { WikiService } from './service.js';
import { WikiError, type FactRow } from './store.js';

export type SweepOutcome = 'clean' | 'fixed' | 'asked' | 'left';

interface RunRow {
  readonly id: number;
  readonly uid: string;
  readonly wiki_id: number;
  readonly cap: number;
  readonly handed: number;
  readonly started_at: number;
  readonly finished_at: number | null;
  readonly active_at: number | null;
}

/** How much of each document a handed-out entity carries (the rest: wiki_read, from nextBlock). */
const DOC_CHARS = 6000;
const FACTS_SHOWN = 80;
/**
 * W4d.1 (ADR 0128, item 7): how long an unfinished run still holds the entities it handed out and has not recorded:
 * while it has had activity within this time and is not summarised, another run leaves them out.
 */
export const SWEEP_HOLD_MS = 6 * 60 * 60 * 1000;

/**
 * The latest revision that changed an entity: itself, its lives, their facts, documents and blocks. Deleted rows count
 * (a retraction or a deleted passage is a change), so the partial indexes cannot serve it: each part is a seek on a
 * whole-table index ending in `updated_rev` (migration 0014), the entity's own facts and its lives' apart (an `OR` would
 * scan the table).
 */
export const LAST_REV = `MAX(
  COALESCE(e.updated_rev, 0),
  COALESCE((SELECT MAX(x.updated_rev) FROM entities x WHERE x.person_id = e.id), 0),
  COALESCE((SELECT MAX(f.updated_rev) FROM facts f WHERE f.subject_id = e.id), 0),
  COALESCE((SELECT MAX(f.updated_rev) FROM entities x JOIN facts f ON f.subject_id = x.id WHERE x.person_id = e.id), 0),
  COALESCE((SELECT MAX(d.updated_rev) FROM documents d WHERE d.entity_id = e.id), 0),
  COALESCE((SELECT MAX(b.updated_rev) FROM documents d JOIN blocks b ON b.document_id = d.id WHERE d.entity_id = e.id), 0)
)`;

export class Sweeps {
  constructor(
    readonly svc: WikiService,
    readonly wiki: string,
  ) {}

  private get db() {
    return this.svc.db;
  }

  private get w() {
    return this.svc.wiki(this.wiki);
  }

  private revisionUid(id: number): string | null {
    if (!id) return null;
    return (
      this.db.prepare<[number], { uid: string }>('SELECT uid FROM revisions WHERE id = ?').get(id)?.uid ??
      null
    );
  }

  private run(uid: string): RunRow {
    const r = this.db
      .prepare<[string, number], RunRow>('SELECT * FROM sweep_runs WHERE uid = ? AND wiki_id = ?')
      .get(uid, this.w.id);
    if (!r) throw new WikiError('NOT_FOUND', `No sweep run ${uid} in this wiki.`);
    return r;
  }

  /** A new night's run, with its cap. */
  start(cap: number): RunRow {
    const uid = this.svc.store.uid('sw');
    this.db
      .prepare('INSERT INTO sweep_runs (uid, wiki_id, cap, started_at, active_at) VALUES (?, ?, ?, ?, ?)')
      .run(uid, this.w.id, cap, this.svc.store.now(), this.svc.store.now());
    return this.run(uid);
  }

  /** A run's last activity: handing out or recording. */
  private touch(run: RunRow): void {
    this.db.prepare('UPDATE sweep_runs SET active_at = ? WHERE id = ?').run(this.svc.store.now(), run.id);
  }

  /**
   * The entities to review next, in order, leaving out those this run has handed out and (W4d.1, ADR 0128) those
   * another unfinished run still holds: handed out there and not yet recorded, while that run has had activity within
   * SWEEP_HOLD_MS and is not summarised. A run abandoned for longer lets them go.
   */
  private queue(run: RunRow, limit: number) {
    const since = this.svc.store.now() - SWEEP_HOLD_MS;
    return this.db
      .prepare<
        [number, number, number, number, number],
        {
          id: number;
          uid: string;
          name: string;
          type: string;
          last_rev: number;
          reviewed_at: number | null;
          reviewed_rev: number | null;
        }
      >(
        `WITH cand AS (
           SELECT e.id, e.uid, e.display_name AS name, e.type_key AS type, ${LAST_REV} AS last_rev,
                  (SELECT r.reviewed_at FROM sweep_reviews r WHERE r.entity_id = e.id ORDER BY r.reviewed_at DESC, r.id DESC LIMIT 1) AS reviewed_at,
                  (SELECT r.revision_id FROM sweep_reviews r WHERE r.entity_id = e.id ORDER BY r.reviewed_at DESC, r.id DESC LIMIT 1) AS reviewed_rev
             FROM entities e
            WHERE e.wiki_id = ? AND e.deleted = 0 AND e.person_id IS NULL
              -- W5a (ADR 0133): images are worked through the gallery's queues (wiki_image), never handed out here.
              AND e.type_key <> 'image'
              AND NOT EXISTS (SELECT 1 FROM sweep_handed h WHERE h.run_id = ? AND h.entity_id = e.id)
              AND NOT EXISTS (
                SELECT 1 FROM sweep_handed h JOIN sweep_runs o ON o.id = h.run_id
                 WHERE h.entity_id = e.id AND o.wiki_id = e.wiki_id AND o.id <> ? AND o.finished_at IS NULL
                   AND COALESCE(o.active_at, o.started_at) >= ?
                   AND NOT EXISTS (SELECT 1 FROM sweep_reviews r WHERE r.run_id = o.id AND r.entity_id = e.id)))
         SELECT * FROM cand
          ORDER BY (reviewed_at IS NOT NULL AND last_rev > COALESCE(reviewed_rev, 0)) DESC,
                   reviewed_at IS NOT NULL, reviewed_at, id
          LIMIT ?`,
      )
      .all(this.w.id, run.id, run.id, since, limit);
  }

  /**
   * The next entities for review (at most `limit`, and never past the run's cap), each with its documents (the first
   * part of each, as annotated Markdown) and facts. A run is started when none is given.
   */
  next(o: { run?: string; limit?: number; cap: number }) {
    const run = o.run ? this.run(o.run) : this.start(o.cap);
    if (run.finished_at !== null)
      throw new WikiError('INVALID', `Sweep run ${run.uid} is finished: start a new one (leave run out).`);
    const room = Math.max(0, run.cap - run.handed);
    const want = Math.min(o.limit ?? 5, room);
    const picked = want > 0 ? this.queue(run, want) : [];
    const hand = this.db.prepare('INSERT OR IGNORE INTO sweep_handed (run_id, entity_id) VALUES (?, ?)');
    for (const p of picked) hand.run(run.id, p.id);
    this.db.prepare('UPDATE sweep_runs SET handed = handed + ? WHERE id = ?').run(picked.length, run.id);
    this.touch(run);
    const ctx = this.svc.markdownContext();
    const revUid = (id: number) => this.revisionUid(id);
    const when = (ms: number) => new Date(ms).toISOString().slice(0, 10);
    return {
      run: run.uid,
      cap: run.cap,
      handedOut: run.handed + picked.length,
      remaining: room - picked.length,
      entities: picked.map((p) => {
        const e = this.svc.entity(this.wiki, p.uid);
        const docs = e.documents.map((d) => {
          const doc = this.svc.document(d.uid);
          let used = 0;
          let n = 0;
          for (const b of doc.blocks) {
            used += b.text.length + 2;
            if (used > DOC_CHARS && n > 0) break;
            n++;
          }
          return {
            document: d.uid,
            name: d.name,
            ...(d.routing ? { routing: true } : {}),
            totalBlocks: doc.blocks.length,
            markdown: blocksToMarkdown(doc.blocks.slice(0, n), ctx),
            ...(n < doc.blocks.length
              ? { nextBlock: doc.blocks[n]!.uid, more: 'read on with wiki_read (from)' }
              : {}),
          };
        });
        const facts = this.db
          .prepare<[number, number], FactRow>(
            `SELECT * FROM facts WHERE deleted = 0 AND (subject_id = ? OR subject_id IN (SELECT id FROM entities WHERE person_id = ? AND deleted = 0))
              ORDER BY subject_id, property, start_lo, id`,
          )
          .all(p.id, p.id);
        return {
          entity: p.uid,
          name: p.name,
          type: p.type,
          why:
            p.reviewed_at === null
              ? 'never reviewed'
              : p.last_rev > (p.reviewed_rev ?? 0)
                ? `changed since its last review (${when(p.reviewed_at)})`
                : `least recently reviewed (${when(p.reviewed_at)})`,
          ...(revUid(p.last_rev) ? { revision: revUid(p.last_rev) } : {}),
          documents: docs,
          facts: facts.slice(0, FACTS_SHOWN).map((f) => {
            const v = this.svc.factView(f);
            return {
              fact: v.fact,
              ...(f.subject_id !== p.id ? { life: this.svc.store.uidOf('entity', f.subject_id) } : {}),
              property: v.property,
              value: v.value,
              ...(v.start ? { start: v.start } : {}),
              ...(v.end ? { end: v.end } : {}),
              ...(v.canon !== 'established' ? { status: v.canon } : {}),
            };
          }),
          ...(facts.length > FACTS_SHOWN ? { moreFacts: facts.length - FACTS_SHOWN } : {}),
          openFindings: this.svc.findings(this.wiki, { entity: p.uid, state: 'open' }).findings.length,
        };
      }),
      ...(picked.length < want || room - picked.length === 0
        ? {
            done:
              picked.length < want
                ? 'Every entity has been handed out, or is held by another unfinished run active in the last 6 hours: review these, then ask for the summary (wiki_sweep summary).'
                : `The night’s cap (${run.cap}) is reached: review these, then ask for the summary (wiki_sweep summary).`,
          }
        : {}),
    };
  }

  /**
   * One entity's review recorded, at the revision it stands at now (after any fix). `left`: what could not be fixed after
   * one retry becomes a finding of kind `sweep` (not raised again once the owner dismissed it).
   */
  record(o: {
    run: string;
    entity: string;
    outcome: SweepOutcome;
    revisions?: readonly string[];
    questions?: readonly string[];
    left?: string;
    note?: string;
  }) {
    const run = this.run(o.run);
    const e = this.svc.store.follow(this.svc.store.entity(this.svc.resolveMention(this.wiki, o.entity)));
    const handed = this.db
      .prepare<[number, number], { n: number }>(
        'SELECT 1 AS n FROM sweep_handed WHERE run_id = ? AND entity_id = ?',
      )
      .get(run.id, e.id);
    if (!handed) throw new WikiError('INVALID', `${e.display_name} was not handed out in ${run.uid}.`);
    const revs = [...new Set(o.revisions ?? [])];
    for (const r of revs) this.svc.revisionOf(this.wiki, r);
    const qs = [...new Set(o.questions ?? [])];
    if (o.outcome === 'fixed' && !revs.length)
      throw new WikiError('INVALID', 'A fix names the revisions that made it (revisions).');
    if (o.outcome === 'asked' && !qs.length)
      throw new WikiError('INVALID', 'Asked: name the questions raised with wiki_ask (questions).');
    if (o.outcome === 'left' && !o.left?.trim())
      throw new WikiError('INVALID', 'Left: say what could not be fixed, and why (left).');
    let finding: { id: number; uid: string } | null = null;
    let dismissedBefore = false;
    if (o.outcome === 'left') {
      const text = o.left!.trim().slice(0, 600);
      const key = `sweep:${e.uid}:${createHash('sha1').update(text.toLowerCase().replace(/\s+/g, ' ')).digest('hex').slice(0, 16)}`;
      const r = new Findings(this.svc.store).reconcile(this.w.id, null, { kinds: [], items: new Set() }, [
        { kind: 'sweep', key, entity: e.id, item: null, text, details: { run: run.uid } },
      ]);
      const f = r.raised[0] ?? r.again[0];
      if (f) finding = { id: f.id, uid: f.uid };
      else dismissedBefore = true;
    }
    const lastRev = this.db
      .prepare<[number], { r: number }>(`SELECT ${LAST_REV} AS r FROM entities e WHERE e.id = ?`)
      .get(e.id)!.r;
    this.db
      .prepare(
        `INSERT INTO sweep_reviews (wiki_id, run_id, entity_id, revision_id, outcome, revisions, questions, finding_id, note, reviewed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        this.w.id,
        run.id,
        e.id,
        lastRev || null,
        o.outcome,
        JSON.stringify(revs),
        JSON.stringify(qs),
        finding?.id ?? null,
        o.note?.slice(0, 500) ?? null,
        this.svc.store.now(),
      );
    this.touch(run);
    // W4c.5 (ADR 0126): the revisions a review names as its fixes are the nightly sweep's, an author of its own on Review.
    if (revs.length)
      this.db
        .prepare(`UPDATE revisions SET sweep = 1 WHERE uid IN (${revs.map(() => '?').join(', ')})`)
        .run(...revs);
    if (finding || revs.length)
      wikiChanged({
        wiki: this.wiki,
        change: finding ? 'finding' : 'applied',
        scope: { entities: [e.uid], ...(finding ? { findings: [finding.uid] } : {}) },
      });
    return {
      run: run.uid,
      entity: e.uid,
      name: e.display_name,
      outcome: o.outcome,
      ...(lastRev ? { reviewedAt: this.revisionUid(lastRev) } : {}),
      ...(finding ? { finding: finding.uid } : {}),
      ...(dismissedBefore
        ? { note: 'The owner dismissed this before: it is remembered, so no finding was raised again.' }
        : {}),
    };
  }

  /** The night's summary: reviewed, fixed, asked, left (the run report). The run is finished. */
  summary(runUid: string) {
    const run = this.run(runUid);
    const rows = this.db
      .prepare<
        [number],
        {
          entity: string;
          name: string;
          outcome: SweepOutcome;
          revisions: string;
          questions: string;
          finding: string | null;
          note: string | null;
        }
      >(
        `SELECT e.uid AS entity, e.display_name AS name, r.outcome, r.revisions, r.questions, f.uid AS finding, r.note
           FROM sweep_reviews r JOIN entities e ON e.id = r.entity_id LEFT JOIN findings f ON f.id = r.finding_id
          WHERE r.run_id = ? ORDER BY r.id`,
      )
      .all(run.id);
    // The last record of each entity counts (an entity reviewed twice in a night: its later outcome).
    const last = new Map(rows.map((r) => [r.entity, r]));
    const of = (k: SweepOutcome) => [...last.values()].filter((r) => r.outcome === k);
    const now = this.svc.store.now();
    if (run.finished_at === null)
      this.db.prepare('UPDATE sweep_runs SET finished_at = ? WHERE id = ?').run(now, run.id);
    const unreviewed = run.handed - last.size;
    return {
      run: run.uid,
      started: new Date(run.started_at).toISOString(),
      finished: new Date(run.finished_at ?? now).toISOString(),
      cap: run.cap,
      counts: {
        reviewed: last.size,
        clean: of('clean').length,
        fixed: of('fixed').length,
        asked: of('asked').length,
        left: of('left').length,
        ...(unreviewed > 0 ? { handedOutNotReviewed: unreviewed } : {}),
      },
      fixed: of('fixed').map((r) => ({
        entity: r.entity,
        name: r.name,
        revisions: JSON.parse(r.revisions) as string[],
      })),
      asked: of('asked').map((r) => ({
        entity: r.entity,
        name: r.name,
        questions: JSON.parse(r.questions) as string[],
      })),
      left: of('left').map((r) => ({
        entity: r.entity,
        name: r.name,
        ...(r.finding ? { finding: r.finding } : {}),
      })),
      report: `Sweep ${run.uid}: ${last.size} reviewed (${of('clean').length} clean), ${of('fixed').length} fixed, ${of('asked').length} asked, ${of('left').length} left${unreviewed > 0 ? `; ${unreviewed} handed out but not reviewed` : ''}.`,
    };
  }
}
