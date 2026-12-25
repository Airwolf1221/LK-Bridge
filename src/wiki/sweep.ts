/**
 * W4b.2 (ADR 0121): the nightly sweeps. A sweeping agent reviews the wiki a few entities at a time: this hands out the
 * next ones (those changed since their last review first, then the least recently reviewed, never reviewed first of all,
 * up to the night's cap), each with its documents and facts; records each review at the version handed out;
 * raises what the agent could not fix as a finding of kind `sweep` (never one the owner dismissed); and sums the night up.
 *
 * The agent applies plain fixes as ordinary revisions and raises canon conflicts with wiki_ask, never picking a side:
 * this module only keeps the night's account (migration 0012). Nothing here writes LegendKeeper.
 */
import { wikiChanged } from './events.js';
import { createHash } from 'node:crypto';
import { markdownPage } from './markdown-page.js';
import { marked } from './read-marks.js';
import { factDetails, HANDOUT_NOTE_CHARS } from './fact-details.js';
import { Findings, type FindingRow } from './checks/findings.js';
import type { WikiService } from './service.js';
import { hasWikiTable, WikiError, type FactRow } from './store.js';
import { connectionWords } from './holders.js';
import { OWNER_AUTHOR } from './revisions.js';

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
  /** TOOL-9 (migration 0057): the connection that began it, and its author label (null: from before). */
  readonly principal_id?: string | null;
  readonly author?: string | null;
}

/** One rendered Markdown allowance across all documents and lives in the batch. */
const BATCH_CHARS = 6000;
const FACTS_SHOWN = 80;
/**
 * W4d.1 (ADR 0128, item 7): how long an unfinished run still holds the entities it handed out and has not recorded:
 * while it has had activity within this time and is not summarised, another run leaves them out.
 */
export const SWEEP_HOLD_MS = 6 * 60 * 60 * 1000;

/**
 * Latest applied change to the person or any life, including departures and deletions. Since
 * migration 0048 the sweep queue reads this value stored per person in `sweep_rank` instead of
 * evaluating the expression per page; the expression remains the definition the stored table
 * maintains (and what the queue's equivalence test compares against).
 */
export const LAST_APPLICATION = `COALESCE((SELECT MAX(r.application_seq) FROM revision_entities t
  CROSS JOIN revisions r ON r.id=t.revision_id WHERE t.person_id=e.id),0)`;

/** An entity as handed out: its queue row, or (FB-134) its outstanding handout read back. */
interface HandoutRow {
  readonly id: number;
  readonly uid: string;
  readonly name: string;
  readonly type: string;
  readonly last_seq: number;
  readonly reviewed_at: number | null;
  readonly reviewed_seq: number | null;
}

interface SweepRecord {
  run: string;
  entity: string;
  outcome: SweepOutcome;
  revisions?: readonly string[];
  questions?: readonly string[];
  left?: string;
  note?: string;
  /** TOOL-8: with left, the page's existing sweep note this is (its finding uid). */
  sameAs?: string;
  /** TOOL-8: with left, this is not one of the page's existing sweep notes. */
  different?: boolean;
}

export class Sweeps {
  constructor(
    readonly svc: WikiService,
    readonly wiki: string,
    private readonly author?: string,
    /** TOOL-9 (brief #342): the calling connection's principal id; its runs are its own. */
    private readonly principal?: string,
  ) {}

  /**
   * TOOL-9 (brief #342, ADR 0170): only the connection that began a run, or the owner, hands out more on it, records
   * in it or summarises it. A run from before connections were recorded may be used by anyone, as before.
   */
  private mayChange(run: RunRow, action: string): void {
    if (!run.principal_id || this.author === OWNER_AUTHOR || this.principal === run.principal_id) return;
    throw new WikiError(
      'ANOTHER_CONNECTION',
      `Sweep run ${run.uid} is ${connectionWords(run.author)}’s: only that connection or the owner may ${action} it. Start a run of your own (wiki_sweep next without run); wiki_sweep handed without run lists yours.`,
      { run: run.uid, holder: connectionWords(run.author) },
    );
  }

  /**
   * TOOL-9: this connection's unfinished runs, newest activity first, so a run id lost when the chat was shortened can
   * be found again: each with when it began and was last active, what it handed out and has not recorded, and whether
   * it still holds those pages (active within SWEEP_HOLD_MS).
   */
  openRuns(limit = 20) {
    if (!this.principal) return { runs: [], total: 0 };
    const rows = this.db
      .prepare<[string, number], RunRow & { outstanding: number }>(
        `SELECT o.*, (SELECT count(*) FROM sweep_handed h WHERE h.run_id = o.id
                   AND NOT EXISTS (SELECT 1 FROM sweep_reviews r WHERE r.run_id = o.id AND r.entity_id = h.entity_id)) AS outstanding
           FROM sweep_runs o WHERE o.principal_id = ? AND o.wiki_id = ? AND o.finished_at IS NULL
          ORDER BY COALESCE(o.active_at, o.started_at) DESC, o.id DESC`,
      )
      .all(this.principal, this.w.id);
    const since = this.svc.store.now() - SWEEP_HOLD_MS;
    return {
      runs: rows.slice(0, limit).map((r) => ({
        run: r.uid,
        started: new Date(r.started_at).toISOString(),
        active: new Date(r.active_at ?? r.started_at).toISOString(),
        cap: r.cap,
        handedOut: r.handed,
        outstanding: r.outstanding,
        holding: (r.active_at ?? r.started_at) >= since,
      })),
      total: rows.length,
    };
  }

  private get db() {
    return this.svc.db;
  }

  private get w() {
    return this.svc.wiki(this.wiki);
  }

  private revisionUid(seq: number): string | null {
    if (!seq) return null;
    return (
      this.db
        .prepare<[number], { uid: string }>('SELECT uid FROM revisions WHERE application_seq = ?')
        .get(seq)?.uid ?? null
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
      .prepare(
        'INSERT INTO sweep_runs (uid, wiki_id, cap, started_at, active_at, principal_id, author) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        uid,
        this.w.id,
        cap,
        this.svc.store.now(),
        this.svc.store.now(),
        this.principal ?? null,
        this.author ?? null,
      );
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
    // A page without a review cannot be "changed since review". Skip its
    // history during ranking and read the actual handout versions only for
    // the selected batch. The latest review is one indexed seek per page.
    // Performance review, finding 3: the latest applied sequence comes from sweep_rank
    // (migration 0048), which stores exactly LAST_APPLICATION per person, maintained by
    // trigger as revisions apply - the queue no longer re-derives it over every person's
    // whole revision history on each handout. A database built by hand at an older
    // migration has no stored ranking: the same queue, deriving it as before.
    const stored = hasWikiTable(this.db, 'sweep_rank');
    const lastSeq = stored ? 'COALESCE(sr.last_seq, 0)' : LAST_APPLICATION;
    const rankJoin = stored ? 'LEFT JOIN sweep_rank sr ON sr.person_id = e.id' : '';
    return this.db
      .prepare<
        [number, number, number, number, number, number],
        {
          id: number;
          uid: string;
          name: string;
          type: string;
          last_seq: number;
          reviewed_at: number | null;
          reviewed_seq: number | null;
        }
      >(
        // FB-146 (#272): a page with an open loose end (a passage still saying what a correction changed) comes before
        // the ordinary due pages; the answers to carry out come before the queue altogether.
        `WITH loose AS MATERIALIZED (
           SELECT DISTINCT COALESCE(le.person_id, le.id) AS id
             FROM findings f JOIN entities le ON le.id = f.entity_id
            WHERE f.wiki_id = ? AND f.kind = 'loose_end' AND f.state = 'open'),
         cand AS MATERIALIZED (
           SELECT e.id, r.reviewed_at, v.application_seq AS reviewed_seq,
                  e.id IN (SELECT id FROM loose) AS loose,
                  ${lastSeq} AS last_seq,
                  CASE WHEN r.id IS NULL THEN 0
                       ELSE ${lastSeq} > COALESCE(v.application_seq, 0) END AS changed
             FROM entities e
             ${rankJoin}
             LEFT JOIN sweep_reviews r ON r.id = (
               SELECT s.id FROM sweep_reviews s WHERE s.entity_id = e.id
                ORDER BY s.reviewed_at DESC, s.id DESC LIMIT 1)
             LEFT JOIN revisions v ON v.id = r.revision_id
            WHERE e.wiki_id = ? AND e.deleted = 0 AND e.person_id IS NULL
              -- W5a (ADR 0133): images are worked through the gallery's queues (wiki_image), never handed out here.
              AND e.type_key <> 'image'
              AND NOT EXISTS (SELECT 1 FROM sweep_handed h WHERE h.run_id = ? AND h.entity_id = e.id)
              AND NOT EXISTS (
                SELECT 1 FROM sweep_handed h JOIN sweep_runs o ON o.id = h.run_id
                 WHERE h.entity_id = e.id AND o.wiki_id = e.wiki_id AND o.id <> ? AND o.finished_at IS NULL
                   AND COALESCE(o.active_at, o.started_at) >= ?
                   AND NOT EXISTS (SELECT 1 FROM sweep_reviews r WHERE r.run_id = o.id AND r.entity_id = e.id))
            ORDER BY loose DESC, changed DESC, r.reviewed_at, e.id LIMIT ?)
         SELECT e.id, e.uid, e.display_name AS name, e.type_key AS type, c.last_seq,
                c.reviewed_at, c.reviewed_seq
           FROM cand c JOIN entities e ON e.id = c.id
          ORDER BY c.loose DESC, c.changed DESC, c.reviewed_at, e.id`,
      )
      .all(this.w.id, this.w.id, run.id, run.id, since, limit);
  }

  /**
   * The next entities for review (at most `limit`, and never past the run's cap), each with its documents (the first
   * part of each, as annotated Markdown) and facts. A run is started when none is given.
   */
  next(o: { run?: string; limit?: number; cap: number }) {
    const result = this.db.transaction(() => this.handout(o)).immediate();
    wikiChanged({ wiki: this.wiki, change: 'review', sweep: true });
    return result;
  }

  private handout(o: { run?: string; limit?: number; cap: number }) {
    const run = o.run ? this.run(o.run) : this.start(o.cap);
    if (run.finished_at !== null)
      throw new WikiError('INVALID', `Sweep run ${run.uid} is finished: start a new one (leave run out).`);
    this.mayChange(run, 'hand out more on');
    const room = Math.max(0, run.cap - run.handed);
    const want = Math.min(o.limit ?? 5, room);
    const picked = want > 0 ? this.queue(run, want) : [];
    const hand = this.db.prepare('INSERT INTO sweep_handed (run_id, entity_id, handed_seq) VALUES (?, ?, ?)');
    for (const p of picked) hand.run(run.id, p.id, p.last_seq || null);
    this.db.prepare('UPDATE sweep_runs SET handed = handed + ? WHERE id = ?').run(picked.length, run.id);
    this.touch(run);
    return {
      run: run.uid,
      cap: run.cap,
      handedOut: run.handed + picked.length,
      remaining: room - picked.length,
      entities: this.present(picked),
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
   * FB-134: what this run has handed out and not yet recorded, in the shape next hands it out, without handing out
   * anything new, so a lost reply can be read again. Each entity carries the version it was handed out at, as a
   * record will credit it. Never touches the run's count, its cap or its last activity. `limit` lists the first
   * outstanding ones in entity order (the order of handout is not kept), and `more` counts the rest.
   */
  handed(o: { run: string; limit?: number }) {
    const run = this.run(o.run);
    if (run.finished_at !== null)
      throw new WikiError(
        'INVALID',
        `Sweep run ${run.uid} is finished. Read its report with wiki_sweep summary.`,
      );
    const rows = this.db
      .prepare<[number, number, number], HandoutRow>(
        `SELECT e.id, e.uid, e.display_name AS name, e.type_key AS type, COALESCE(h.handed_seq, 0) AS last_seq,
                r.reviewed_at, v.application_seq AS reviewed_seq
           FROM sweep_handed h
           JOIN entities e ON e.id = h.entity_id
           LEFT JOIN sweep_reviews r ON r.id = (
             SELECT s.id FROM sweep_reviews s WHERE s.entity_id = e.id
              ORDER BY s.reviewed_at DESC, s.id DESC LIMIT 1)
           LEFT JOIN revisions v ON v.id = r.revision_id
          WHERE h.run_id = ? AND e.wiki_id = ?
            AND NOT EXISTS (SELECT 1 FROM sweep_reviews x WHERE x.run_id = ? AND x.entity_id = h.entity_id)
          ORDER BY e.id`,
      )
      .all(run.id, this.w.id, run.id);
    const shown = o.limit === undefined ? rows : rows.slice(0, o.limit);
    return {
      run: run.uid,
      cap: run.cap,
      handedOut: run.handed,
      remaining: Math.max(0, run.cap - run.handed),
      outstanding: rows.length,
      entities: this.present(shown),
      ...(rows.length > shown.length
        ? {
            more: rows.length - shown.length,
            note: 'Record these, then ask for handed again for the rest.',
          }
        : {}),
    };
  }

  /** Each handed-out entity with its documents (sharing one Markdown allowance) and facts, as next and handed give them. */
  private present(picked: readonly HandoutRow[]) {
    // WRITE-1 (ADR 0164): what a sweep hands out is an agent's read: anchors and facts carry its moment.
    const mark = this.svc.readMark();
    const ctx = { ...this.svc.markdownContext(), readMark: mark };
    let remaining = BATCH_CHARS;
    const excerpt = (uid: string) => {
      // Below wiki_read's minimum page size leave a pointer, without loading all the omitted prose.
      if (remaining < 500) {
        const row = this.db
          .prepare<[string], { totalBlocks: number; nextBlock: string | null }>(
            `SELECT COUNT(*) AS totalBlocks, (SELECT uid FROM blocks WHERE document_id=d.id AND deleted=0 ORDER BY position, id LIMIT 1) AS nextBlock
             FROM documents d JOIN blocks b ON b.document_id=d.id WHERE d.uid=? AND b.deleted=0`,
          )
          .get(uid)!;
        return {
          markdown: '',
          totalBlocks: row.totalBlocks,
          ...(row.nextBlock ? { nextBlock: row.nextBlock } : {}),
        };
      }
      const page = markdownPage(ctx, this.svc.document(uid).blocks, remaining);
      remaining -= page.markdown.length;
      return page;
    };
    const subjects =
      'deleted = 0 AND (subject_id = ? OR subject_id IN (SELECT id FROM entities WHERE person_id = ? AND deleted = 0))';
    const when = (ms: number) => new Date(ms).toISOString().slice(0, 10);
    const looseOf = this.db.prepare<[number, number], FindingRow>(
      `SELECT f.* FROM findings f JOIN entities le ON le.id = f.entity_id
        WHERE (le.id = ? OR le.person_id = ?) AND f.kind = 'loose_end' AND f.state = 'open' ORDER BY f.id LIMIT 20`,
    );
    return picked.map((p) => {
      const e = this.svc.entity(this.wiki, p.uid);
      const loose = looseOf.all(p.id, p.id);
      const documents = (owner: typeof e, life?: string) =>
        owner.documents.map((d) => ({
          document: d.uid,
          name: d.name,
          ...(life ? { life } : {}),
          ...(d.routing ? { routing: true } : {}),
          ...excerpt(d.uid),
        }));
      const docs = documents(e);
      for (const life of e.incarnations) {
        const owner = this.svc.entity(this.wiki, life.uid);
        docs.push(...documents(owner, life.uid));
        if (owner.description) {
          const uid = owner.description.document;
          docs.push({ document: uid, name: 'Description', life: life.uid, ...excerpt(uid) });
        }
      }
      const facts = this.db
        .prepare<[number, number, number], FactRow>(
          `SELECT * FROM facts WHERE ${subjects} ORDER BY subject_id, property, start_lo, id LIMIT ?`,
        )
        .all(p.id, p.id, FACTS_SHOWN);
      const moreFacts =
        facts.length < FACTS_SHOWN
          ? 0
          : this.db
              .prepare<[number, number], { n: number }>(`SELECT COUNT(*) AS n FROM facts WHERE ${subjects}`)
              .get(p.id, p.id)!.n - FACTS_SHOWN;
      return {
        entity: p.uid,
        name: p.name,
        type: p.type,
        why: loose.length
          ? `an open loose end to work through: ${loose.length === 1 ? 'a passage still says' : `${loose.length} passages still say`} what a correction changed: fix the words, or resolve one that is right as it is (wiki_findings resolve, with a reason) so the page stops coming first`
          : p.reviewed_at === null
            ? 'never reviewed'
            : p.last_seq > (p.reviewed_seq ?? 0)
              ? `changed since its last review (${when(p.reviewed_at)})`
              : `least recently reviewed (${when(p.reviewed_at)})`,
        revision: this.revisionUid(p.last_seq),
        description: e.description?.text ?? null,
        documents: docs,
        facts: facts.map((f) => {
          const v = this.svc.factView(f);
          // TOOL-4 (brief #337): role, side, note, kind of name and point, as wiki_entity gives them (one function),
          // so that an attacker and a defender, or an alias and a name, never look alike. The note is cut here only.
          const { nameKind, role, point, ...details } = factDetails(v, { noteChars: HANDOUT_NOTE_CHARS });
          return {
            fact: marked(v.fact, mark),
            ...(f.subject_id !== p.id ? { life: this.svc.store.uidOf('entity', f.subject_id) } : {}),
            property: v.property,
            ...(nameKind ? { nameKind } : {}),
            ...(role ? { role } : {}),
            value: v.value,
            ...(v.start ? { start: v.start } : {}),
            ...(v.end ? { end: v.end } : {}),
            ...(v.canon !== 'established' ? { status: v.canon } : {}),
            ...details,
            ...(point ? { point: marked(point, mark) } : {}),
          };
        }),
        ...(moreFacts ? { moreFacts } : {}),
        // TOOL-8 (brief #341): the person's lives included, saying how many are on each life.
        ...this.openFindingsOf(p.id, p.uid),
        // TOOL-8: the page's open and dismissed sweep notes, so a note already left is not left again in other words.
        ...this.sweepNotesFor(p.id),
        // FB-146 (#272): fix the words, or resolve one that is right as it is (FB-146c, #399): the sweep raises none of its own.
        ...(loose.length
          ? {
              looseEnds: loose.map((f) => {
                const d = JSON.parse(f.details) as {
                  words?: string;
                  old?: { words?: string; text?: string };
                };
                return { finding: f.uid, words: d.words ?? f.text, old: d.old?.words ?? d.old?.text ?? '' };
              }),
            }
          : {}),
      };
    });
  }

  /** TOOL-8: open findings on a page, its lives included, with how many are on each life. */
  private openFindingsOf(
    id: number,
    uid: string,
  ): { openFindings: number; openFindingsOnLives?: Record<string, number> } {
    const total = this.svc.findings(this.wiki, { entity: uid, state: 'open', limit: 1 }).total;
    const lives = this.db
      .prepare<[number], { uid: string; n: number }>(
        `SELECT e.uid, COUNT(*) AS n FROM findings f JOIN entities e ON e.id = f.entity_id
          WHERE e.person_id = ? AND e.id <> e.person_id AND f.state = 'open' GROUP BY e.id ORDER BY e.id`,
      )
      .all(id);
    return {
      openFindings: total,
      ...(lives.length ? { openFindingsOnLives: Object.fromEntries(lives.map((l) => [l.uid, l.n])) } : {}),
    };
  }

  /** TOOL-8: the open and dismissed sweep notes on a page and its lives, newest first. */
  private notesOn(
    id: number,
  ): { id: number; uid: string; key: string; state: string; text: string; details: string }[] {
    return this.db
      .prepare<
        [number, number],
        { id: number; uid: string; key: string; state: string; text: string; details: string }
      >(
        `SELECT f.id, f.uid, f.key, f.state, f.text, f.details FROM findings f JOIN entities e ON e.id = f.entity_id
          WHERE (e.id = ? OR e.person_id = ?) AND f.kind = 'sweep' AND f.state IN ('open', 'dismissed')
          ORDER BY f.id DESC LIMIT 20`,
      )
      .all(id, id);
  }

  private sweepNotesFor(id: number) {
    const notes = this.notesOn(id);
    return notes.length
      ? { sweepNotes: notes.map((n) => ({ finding: n.uid, state: n.state, text: n.text })) }
      : {};
  }

  /**
   * One entity's review recorded, at handout, plus fully accounted-for fixes. `left`: what could not be fixed after
   * one retry becomes a finding of kind `sweep` (not raised again once the owner dismissed it).
   */
  record(o: SweepRecord) {
    const result = this.db.transaction(() => this.save(o)).immediate();
    wikiChanged({
      wiki: this.wiki,
      sweep: true,
      change: result.finding ? 'finding' : o.revisions?.length ? 'applied' : 'review',
      scope: { entities: [result.entity], ...(result.finding ? { findings: [result.finding] } : {}) },
    });
    return result;
  }

  private save(o: SweepRecord) {
    const run = this.run(o.run);
    if (run.finished_at !== null)
      throw new WikiError(
        'INVALID',
        `Sweep run ${run.uid} is finished. Read its report with wiki_sweep summary.`,
      );
    this.mayChange(run, 'record in');
    const e = this.svc.store.follow(this.svc.store.entity(this.svc.resolveMention(this.wiki, o.entity)));
    const handed = this.db
      .prepare<[number, number], { handed_seq: number | null }>(
        'SELECT handed_seq FROM sweep_handed WHERE run_id = ? AND entity_id = ?',
      )
      .get(run.id, e.id);
    if (!handed) throw new WikiError('INVALID', `${e.display_name} was not handed out in ${run.uid}.`);
    const revs = [...new Set(o.revisions ?? [])];
    const qs = [...new Set(o.questions ?? [])];
    if (o.outcome === 'fixed' && !revs.length)
      throw new WikiError('INVALID', 'A fix names the revisions that made it (revisions).');
    if (o.outcome === 'asked' && !qs.length)
      throw new WikiError('INVALID', 'Asked: name the questions raised with wiki_ask (questions).');
    if (o.outcome === 'left' && !o.left?.trim())
      throw new WikiError('INVALID', 'Left: say what could not be fixed, and why (left).');
    for (const q of qs) {
      if (!this.db.prepare('SELECT 1 FROM questions WHERE wiki_id=? AND uid=?').get(this.w.id, q))
        throw new WikiError('NOT_FOUND', `No question ${q} in this wiki.`);
    }
    if ((o.sameAs !== undefined || o.different) && o.outcome !== 'left')
      throw new WikiError('INVALID', 'sameAs and different go with left only.');
    if (o.sameAs !== undefined && o.different)
      throw new WikiError('INVALID', 'Give sameAs or different, not both.');
    // TOOL-8 (brief #341): a note in other words may be one the page already has (open or dismissed). Nothing is
    // recorded until the agent says whether it is the same.
    const notes = o.outcome === 'left' ? this.notesOn(e.id) : [];
    const leftText = o.outcome === 'left' ? o.left!.trim().slice(0, 600) : '';
    const leftKey = `sweep:${e.uid}:${createHash('sha1').update(leftText.toLowerCase().replace(/\s+/g, ' ')).digest('hex').slice(0, 16)}`;
    const same = o.sameAs !== undefined ? notes.find((n) => n.uid === o.sameAs) : undefined;
    if (o.sameAs !== undefined && !same)
      throw new WikiError(
        'INVALID',
        `${o.sameAs} is not an open or dismissed sweep note on ${e.display_name}.${notes.length ? ` Its notes: ${notes.map((n) => n.uid).join(', ')}.` : ' It has none: record without sameAs.'}`,
      );
    if (
      o.outcome === 'left' &&
      !same &&
      !o.different &&
      notes.length &&
      !notes.some((n) => n.key === leftKey)
    )
      throw new WikiError(
        'INVALID',
        `${e.display_name} already has ${notes.length === 1 ? 'a sweep note' : `${notes.length} sweep notes`}: ${notes
          .map((n) => `${n.uid} (${n.state}): “${n.text}”`)
          .join(
            '; ',
          )}. Is this the same? Record again with sameAs (the finding) if it is, or with different: true if it is not. Nothing was recorded.`,
        { notes: notes.map((n) => ({ finding: n.uid, state: n.state, text: n.text })) },
      );

    // The application sequence, unlike a draft id or clock, orders commits. The
    // subject index includes both sides of moves, life passages and deletions.
    const baseline = handed.handed_seq;
    const changes = this.db
      .prepare<[number, number], { uid: string; seq: number }>(
        `SELECT DISTINCT r.uid, r.application_seq AS seq FROM revision_entities t
        JOIN revisions r ON r.id=t.revision_id
        WHERE t.person_id=? AND r.application_seq>? ORDER BY seq`,
      )
      .all(e.id, baseline ?? 0);
    for (const uid of revs) {
      const fix = this.svc.revisionOf(this.wiki, uid);
      if (fix.application_seq === null || !['applied', 'verified'].includes(fix.state))
        throw new WikiError('INVALID', `Fix ${uid} must be applied or verified.`);
      if (this.author !== undefined && fix.author !== this.author)
        throw new WikiError('INVALID', `Fix ${uid} must be your own revision.`);
      if (!changes.some((c) => c.uid === uid))
        throw new WikiError('INVALID', `Fix ${uid} must change this page or a life after handout.`);
    }
    const unread = baseline === null ? [] : changes.filter((c) => !revs.includes(c.uid)).map((c) => c.uid);
    const credited = baseline !== null && !unread.length ? (changes.at(-1)?.seq ?? baseline) : baseline;
    this.db
      .prepare('UPDATE sweep_handed SET unread=? WHERE run_id=? AND entity_id=?')
      .run(JSON.stringify(unread), run.id, e.id);
    let finding: { id: number; uid: string } | null = null;
    let dismissedBefore = false;
    if (same) {
      // The same as a note the page has: an open one stands for it; a dismissed one stays dismissed.
      if (same.state === 'open') finding = { id: same.id, uid: same.uid };
      else dismissedBefore = true;
    } else if (o.outcome === 'left') {
      const r = new Findings(this.svc.store).reconcile(this.w.id, null, { kinds: [], items: new Set() }, [
        { kind: 'sweep', key: leftKey, entity: e.id, item: null, text: leftText, details: { run: run.uid } },
      ]);
      const f = r.raised[0] ?? r.again[0];
      if (f) finding = { id: f.id, uid: f.uid };
      else dismissedBefore = true;
    }
    // TOOL-8: a page recorded clean or fixed closes the notes this run left on it; older open ones are offered.
    const closed: string[] = [];
    const older: { finding: string; text: string }[] = [];
    if (o.outcome === 'clean' || o.outcome === 'fixed') {
      const fixIds = revs.map((u) => this.svc.revisionOf(this.wiki, u).id);
      for (const n of this.notesOn(e.id)) {
        if (n.state !== 'open') continue;
        if ((JSON.parse(n.details) as { run?: string }).run === run.uid) {
          new Findings(this.svc.store).resolveSweep(
            this.w.id,
            n.uid,
            `recorded ${o.outcome} later in the same sweep run`,
            fixIds,
          );
          closed.push(n.uid);
        } else older.push({ finding: n.uid, text: n.text });
      }
    }
    this.db
      .prepare(
        `INSERT INTO sweep_reviews (wiki_id, run_id, entity_id, revision_id, outcome, revisions, questions, finding_id, note, reviewed_at)
         VALUES (?, ?, ?, (SELECT id FROM revisions WHERE application_seq=?), ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        this.w.id,
        run.id,
        e.id,
        credited,
        o.outcome,
        JSON.stringify(revs),
        JSON.stringify(qs),
        finding?.id ?? null,
        o.note?.slice(0, 500) ?? null,
        this.svc.store.now(),
      );
    this.touch(run);
    // W4c.5 (ADR 0126): the revisions a review names as its fixes are the nightly sweep's, an author of its own on Review.
    if (revs.length) {
      this.db
        .prepare(`UPDATE revisions SET sweep = 1 WHERE uid IN (${revs.map(() => '?').join(', ')})`)
        .run(...revs);
      // Reclassify even unscoped edits already seen by the due worker.
      this.db
        .prepare(
          `INSERT OR IGNORE INTO enrichment_pending SELECT id FROM revisions
        WHERE uid IN (SELECT value FROM json_each(?))`,
        )
        .run(JSON.stringify(revs));
    }
    return {
      run: run.uid,
      entity: e.uid,
      name: e.display_name,
      outcome: o.outcome,
      ...(credited ? { reviewedAt: this.revisionUid(credited) } : {}),
      ...(!credited ? { warning: 'Unverified: the version handed out is unknown.' } : {}),
      ...(unread.length
        ? {
            warning: 'Changed during review',
            changes: unread.map((revision) => ({ revision, link: '/ui/review?revision=' + revision })),
          }
        : {}),
      ...(finding ? { finding: finding.uid } : {}),
      ...(dismissedBefore
        ? { note: 'The owner dismissed this before: it is remembered, so no finding was raised again.' }
        : {}),
      ...(closed.length ? { closedNotes: closed } : {}),
      ...(older.length
        ? {
            olderNotes: older,
            offer:
              'These sweep notes from earlier runs are still open on this page. If this review put them right, resolve each (wiki_findings resolve, with the reason and the revisions).',
          }
        : {}),
    };
  }

  /** The last record for each page wins. Reading this never touches a reservation or the clock. */
  private outcomes(run: RunRow) {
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
          text: string | null;
          note: string | null;
          unread: string | null;
          handed_seq: number | null;
        }
      >(
        `SELECT e.uid AS entity, e.display_name AS name, r.outcome, r.revisions, r.questions,
            f.uid AS finding, f.text, r.note, h.unread, h.handed_seq
         FROM (SELECT MAX(id) AS id FROM sweep_reviews WHERE run_id=? GROUP BY entity_id) last
         JOIN sweep_reviews r ON r.id=last.id JOIN entities e ON e.id=r.entity_id
         LEFT JOIN sweep_handed h ON h.run_id=r.run_id AND h.entity_id=r.entity_id
         LEFT JOIN findings f ON f.id=r.finding_id ORDER BY r.id`,
      )
      .all(run.id);
    const reviewed = rows.map((r) => ({
      entity: r.entity,
      name: r.name,
      outcome: r.outcome,
      revisions: JSON.parse(r.revisions) as string[],
      questions: JSON.parse(r.questions) as string[],
      finding: r.finding,
      text: r.text,
      note: r.note,
      unverified: r.handed_seq === null,
      unread: JSON.parse(r.unread ?? '[]') as string[],
    }));
    const of = (k: SweepOutcome) => reviewed.filter((r) => r.outcome === k);
    const unreviewed = run.handed - reviewed.length;
    return {
      run: run.uid,
      handedOut: run.handed,
      lastActivity: run.active_at ?? run.started_at,
      finishedAt: run.finished_at,
      counts: {
        reviewed: reviewed.length,
        clean: of('clean').length,
        fixed: of('fixed').length,
        asked: of('asked').length,
        left: of('left').length,
        ...(unreviewed > 0 ? { handedOutNotReviewed: unreviewed } : {}),
      },
      reviewed,
    };
  }

  /** TOOL-8: the sweep notes this run raised that are still open. */
  private stillOpen(run: RunRow): number {
    return this.db
      .prepare<[number, string], { n: number }>(
        "SELECT COUNT(*) AS n FROM findings WHERE wiki_id = ? AND kind = 'sweep' AND state = 'open' AND json_extract(details, '$.run') = ?",
      )
      .get(this.w.id, run.uid)!.n;
  }

  private stillOpenNote(run: RunRow, left: number): string {
    const open = this.stillOpen(run);
    return open === left ? '' : ` ${open} of the night’s notes ${open === 1 ? 'is' : 'are'} still open.`;
  }

  /** Overview includes the newest run even if it is still in progress. */
  latest() {
    return this.db.transaction(() => {
      const run = this.db
        .prepare<[number], RunRow>(
          'SELECT * FROM sweep_runs WHERE wiki_id=? ORDER BY started_at DESC, id DESC LIMIT 1',
        )
        .get(this.w.id);
      if (!run) return null;
      const result = this.outcomes(run);
      const changes = result.reviewed.flatMap((r) => [...r.revisions, ...r.unread]);
      const questions = result.reviewed.flatMap((r) => r.questions);
      const labels = this.db
        .prepare<[number, string, number, string], { uid: string; label: string }>(
          `SELECT uid,summary AS label FROM revisions WHERE wiki_id=? AND uid IN (SELECT value FROM json_each(?))
         UNION ALL SELECT uid,text FROM questions WHERE wiki_id=? AND uid IN (SELECT value FROM json_each(?))`,
        )
        .all(run.wiki_id, JSON.stringify(changes), run.wiki_id, JSON.stringify(questions));
      return { ...result, labels: Object.fromEntries(labels.map((r) => [r.uid, r.label])) };
    })();
  }

  /** Only the agent's summary ends the run. Repeated reads keep the original finish time. */
  summary(runUid: string) {
    return this.db
      .transaction(() => {
        const run = this.run(runUid);
        // TOOL-9: reading a finished run's report again is anyone's; ending a run is its connection's.
        if (run.finished_at === null) this.mayChange(run, 'summarise (and so end)');
        const { reviewed, counts } = this.outcomes(run);
        const finished = run.finished_at ?? this.svc.store.now();
        if (run.finished_at === null) {
          this.db.prepare('UPDATE sweep_runs SET finished_at = ? WHERE id = ?').run(finished, run.id);
          wikiChanged({ wiki: this.wiki, change: 'review', sweep: true });
        }
        const of = (k: SweepOutcome) => reviewed.filter((r) => r.outcome === k);
        const unreviewed = counts.handedOutNotReviewed ?? 0;
        return {
          run: run.uid,
          started: new Date(run.started_at).toISOString(),
          finished: new Date(finished).toISOString(),
          cap: run.cap,
          counts,
          fixed: of('fixed').map(({ entity, name, revisions }) => ({ entity, name, revisions })),
          asked: of('asked').map(({ entity, name, questions }) => ({ entity, name, questions })),
          left: of('left').map(({ entity, name, finding }) => ({
            entity,
            name,
            ...(finding ? { finding } : {}),
          })),
          recheck: reviewed
            .filter((r) => r.unverified || r.unread.length)
            .map(({ entity, unverified, unread }) => ({ entity, unverified, unread })),
          // TOOL-8: what the night left that is really still open (a note closed by a later record is not).
          stillOpen: this.stillOpen(run),
          report: `Sweep ${run.uid}: ${counts.reviewed} reviewed (${counts.clean} clean), ${counts.fixed} fixed, ${counts.asked} asked, ${counts.left} left${unreviewed > 0 ? `; ${unreviewed} handed out but not reviewed` : ''}.${this.stillOpenNote(run, counts.left)}`,
        };
      })
      .immediate();
  }
}
