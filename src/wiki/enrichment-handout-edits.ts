/**
 * TOOL-5b (brief #401; ADR 0160 amendment of 25 December 2026): the once-only start-up pass
 * `enrichment-handout-edits-marked`. Most enrichment before TOOL-5 was done with the everyday write tools, which cited
 * nothing, so its edits still raise checks as ordinary edits. The owner's decision: an agent's uncited revision is
 * enrichment when the agent held the handout for a page when it made the revision, **and the revision touches that
 * page**. Every other revision keeps its checks.
 *
 * For each handout that ended in a record (`enrichments.handout_token`; inferred records have none), the revisions marked
 * are those:
 * - by the handout's holder (`creator_principal` = the handout's principal; with no principal, the same author);
 * - unmixed;
 * - applied after the handout and no later than the record (`application_seq` above the handout's, `applied_at` at or
 *   before `recorded_at`: the record keeps the handout's sequence, not one of its own, so its time bounds the window);
 * - not already enrichment (`enrichment_runs`, `enrichment_fixes`);
 * - touching the handed-out page by {@link citationTouchesPage}, the rule TOOL-5 cites by.
 * They are marked with {@link markEnrichment}, as `record` marks a citation. Released, replaced, cancelled and
 * unrecorded handouts have no record, so they mark nothing.
 *
 * The pass runs after the bridge is listening. It reads in steps that give the loop a turn ({@link runSliced}); the
 * marking writes no revision (it adds rows to `enrichment_fixes`), so it is one short transaction with the pass's record in
 * `wiki_upgrades`, whose report lists every revision it marked (`markedRevisions`). {@link unmarkHandoutEdits} takes
 * them out again (`npm run wiki:unmark-handout-edits -- <wiki.db>`, with the bridge stopped). The due state is rebuilt after it, the ordinary way, and the
 * rebuild logs `openChecks`.
 */
import { performance } from 'node:perf_hooks';
import { runSliced, type Steps } from '../observability/slices.js';
import { citationTouchesPage, markEnrichment } from './enrichment.js';
import type { WikiService } from './service.js';

export const ENRICHMENT_HANDOUT_EDITS = 'enrichment-handout-edits-marked';

/** How many revisions are read at a time, and looked at, between chances to give the loop a turn. */
const STEP_REVISIONS = 2000;
const STEP_WINDOW = 100;

export interface HandoutEditsCounts {
  /** Recorded handouts read. */
  readonly handouts: number;
  /**
   * Revisions considered: those applied within any handout's window, and every other revision by a holder of one. Each
   * is counted once, under the first of: marked, alreadyMarked, then why it was left.
   */
  readonly considered: number;
  readonly marked: number;
  readonly alreadyMarked: number;
  /** Why the rest were left. */
  readonly left: {
    /** Applied within handouts held by others only. */
    readonly anotherPrincipal: number;
    /** The holder's own, within its window, but with changes by another or unidentified writer. */
    readonly mixed: number;
    /** The holder's own, but applied outside every handout it held. */
    readonly outsideWindow: number;
    /** The holder's own, unmixed, within its window, but touching none of the pages it held then. */
    readonly notTouching: number;
  };
  /** The open checks before the pass (the rebuild after it logs `openChecks`). */
  readonly openChecksBefore: number;
  readonly readMs: number;
  readonly writeMs: number;
}

/**
 * The report stored in `wiki_upgrades`: the counts, and every revision marked (its row id, which {@link
 * unmarkHandoutEdits} reads, and its uid, for people), so they can be unmarked.
 */
export interface HandoutEditsReport extends HandoutEditsCounts {
  readonly markedIds: readonly number[];
  readonly markedRevisions: readonly string[];
}

interface Rev {
  readonly id: number;
  readonly uid: string;
  readonly wiki: number;
  readonly seq: number;
  readonly at: number | null;
  readonly creator: string | null;
  readonly author: string;
  readonly mixed: number;
  readonly marked: number;
}

interface Handout {
  readonly page: number;
  readonly wiki: number;
  readonly seq: number;
  readonly recorded: number;
  readonly principal: string | null;
  readonly author: string;
}

interface Plan {
  readonly handouts: number;
  readonly marks: Rev[];
  readonly counts: Omit<
    HandoutEditsCounts,
    'handouts' | 'marked' | 'openChecksBefore' | 'readMs' | 'writeMs'
  >;
}

/** Whether the pass has run on this wiki file. */
export function handoutEditsDone(svc: WikiService): boolean {
  return !!svc.db.prepare('SELECT 1 FROM wiki_upgrades WHERE name = ?').get(ENRICHMENT_HANDOUT_EDITS);
}

const holderOf = (h: Handout) => (h.principal !== null ? `p:${h.principal}` : `a:${h.author}`);
const ownedBy = (r: Rev, h: Handout) =>
  h.principal !== null ? r.creator === h.principal : r.author === h.author;

/** The first index in `revs` (ordered by sequence) whose sequence is above `seq`. */
function after(revs: readonly Rev[], seq: number) {
  let lo = 0;
  let hi = revs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (revs[mid]!.seq <= seq) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Reads what the pass would mark, in steps. */
export function* planHandoutEdits(svc: WikiService): Steps<Plan> {
  const { db } = svc;
  // Every applied revision, in the order applied (a page at a time).
  const page = db.prepare<[number], Rev>(
    `SELECT r.id,r.uid,r.wiki_id wiki,r.application_seq seq,r.applied_at at,r.creator_principal creator,r.author,
       r.mixed_authorship mixed,
       (EXISTS (SELECT 1 FROM enrichment_runs WHERE id=r.workstream_id)
         OR EXISTS (SELECT 1 FROM enrichment_fixes WHERE id=r.id)) marked
     FROM revisions r WHERE r.application_seq>? ORDER BY r.application_seq LIMIT ${STEP_REVISIONS}`,
  );
  const revs: Rev[] = [];
  for (let last = Number.MIN_SAFE_INTEGER; ;) {
    const rows = page.all(last);
    if (!rows.length) break;
    revs.push(...rows);
    last = rows.at(-1)!.seq;
    yield;
  }
  const handouts = db
    .prepare<[], Handout>(
      `SELECT h.entity_id page,e.wiki_id wiki,h.application_seq seq,a.recorded_at recorded,h.principal_id principal,
         h.author
       FROM enrichments a JOIN enrichment_handed h ON h.token=a.handout_token JOIN entities e ON e.id=h.entity_id
       WHERE a.inferred=0 AND h.state='recorded' ORDER BY a.id`,
    )
    .all();
  yield;

  const holders = new Set(handouts.map(holderOf));
  const inWindow = new Set<number>(); // within some handout's window
  const ownWindow = new Set<number>(); // within a window of a handout its holder held
  const mixed = new Set<number>();
  const marks = new Map<number, Rev>();
  let looked = 0;
  for (const h of handouts) {
    for (let i = after(revs, h.seq); i < revs.length; i++) {
      if (++looked % STEP_WINDOW === 0) yield;
      const r = revs[i]!;
      // Applied in order, so the first one after the record ends the window.
      if (r.at === null || r.at > h.recorded) break;
      if (r.wiki !== h.wiki) continue;
      inWindow.add(r.id);
      if (!ownedBy(r, h)) continue;
      ownWindow.add(r.id);
      if (r.marked || marks.has(r.id)) continue;
      if (r.mixed) {
        mixed.add(r.id);
        continue;
      }
      if (citationTouchesPage(svc, h.page, r.id, r.seq)) marks.set(r.id, r);
    }
    yield;
  }

  const left = { anotherPrincipal: 0, mixed: 0, outsideWindow: 0, notTouching: 0 };
  let considered = 0;
  let alreadyMarked = 0;
  for (const r of revs) {
    const holder = (r.creator !== null && holders.has(`p:${r.creator}`)) || holders.has(`a:${r.author}`);
    if (!inWindow.has(r.id) && !holder) continue;
    considered++;
    if (marks.has(r.id)) continue;
    if (r.marked) alreadyMarked++;
    else if (ownWindow.has(r.id)) {
      if (mixed.has(r.id)) left.mixed++;
      else left.notTouching++;
    } else if (holder) left.outsideWindow++;
    else left.anotherPrincipal++;
  }
  return {
    handouts: handouts.length,
    marks: [...marks.values()],
    counts: { considered, alreadyMarked, left },
  };
}

const openChecks = (svc: WikiService) =>
  svc.db.prepare<[], { n: number }>('SELECT coalesce(sum(check_count),0) n FROM enrichment_due').get()!.n;

/**
 * Runs the pass once (null when it has run already, or the wiki closed while it read): reads in steps, then marks and
 * records the pass in one transaction. The caller rebuilds the due state after it.
 */
export async function runHandoutEditsMarked(
  svc: WikiService,
  alive: () => boolean = () => true,
): Promise<HandoutEditsCounts | null> {
  if (!svc.db.open || handoutEditsDone(svc)) return null;
  const openChecksBefore = openChecks(svc);
  const t0 = performance.now();
  const plan = await runSliced(planHandoutEdits(svc));
  if (!alive() || !svc.db.open) return null;
  const readMs = Math.round(performance.now() - t0);
  const t1 = performance.now();
  return svc.db.transaction(() => {
    if (handoutEditsDone(svc)) return null;
    // A revision marked meanwhile (by a record citing it) is already enrichment; markEnrichment counts only the new.
    const fresh = svc.db.prepare('SELECT 1 FROM enrichment_fixes WHERE id=?');
    const marking = plan.marks.filter((r) => !fresh.get(r.id));
    const marked = markEnrichment(
      svc,
      marking.map((r) => r.id),
    );
    const counts: HandoutEditsCounts = {
      handouts: plan.handouts,
      considered: plan.counts.considered,
      marked,
      alreadyMarked: plan.counts.alreadyMarked + plan.marks.length - marking.length,
      left: plan.counts.left,
      openChecksBefore,
      readMs,
      writeMs: Math.round(performance.now() - t1),
    };
    const report: HandoutEditsReport = {
      ...counts,
      markedIds: marking.map((r) => r.id),
      markedRevisions: marking.map((r) => r.uid),
    };
    svc.db
      .prepare('INSERT INTO wiki_upgrades (name, applied_at, report) VALUES (?, ?, ?)')
      .run(ENRICHMENT_HANDOUT_EDITS, svc.store.now(), JSON.stringify(report));
    return counts;
  })();
}

/** The pass's one log line. */
export function handoutEditsLogLine(c: HandoutEditsCounts): string {
  const l = c.left;
  return `wiki upgrade ${ENRICHMENT_HANDOUT_EDITS}: ${c.handouts} recorded handout(s) read, ${c.considered} revision(s) considered, ${c.marked} marked as enrichment, ${c.alreadyMarked} already enrichment; left: ${l.anotherPrincipal} by another principal, ${l.mixed} mixed, ${l.outsideWindow} outside the window, ${l.notTouching} not touching the page; openChecksBefore ${c.openChecksBefore} (the rebuild after it logs openChecks)`;
}

/**
 * Undoes the pass: the revisions it marked are ordinary edits again, and queued so the checks they raised come back.
 * The pass stays recorded (so it does not run again), its report saying when it was undone. Returns how many were
 * unmarked, or null when the pass has not run or was undone already. The due state is put right by the next drain or
 * start-up rebuild.
 */
export function unmarkHandoutEdits(db: WikiService['db'], now: number = Date.now()): number | null {
  return db.transaction(() => {
    const row = db
      .prepare<[string], { report: string }>('SELECT report FROM wiki_upgrades WHERE name = ?')
      .get(ENRICHMENT_HANDOUT_EDITS);
    if (!row) return null;
    const report = JSON.parse(row.report) as HandoutEditsReport & { undoneAt?: number };
    if (report.undoneAt !== undefined) return null;
    const unfix = db.prepare('DELETE FROM enrichment_fixes WHERE id=?');
    const pending = db.prepare('INSERT OR IGNORE INTO enrichment_pending VALUES(?)');
    let unmarked = 0;
    for (const id of report.markedIds) {
      unmarked += unfix.run(id).changes;
      pending.run(id);
    }
    db.prepare('UPDATE wiki_upgrades SET report=? WHERE name=?').run(
      JSON.stringify({ ...report, undoneAt: now, unmarked }),
      ENRICHMENT_HANDOUT_EDITS,
    );
    return unmarked;
  })();
}
