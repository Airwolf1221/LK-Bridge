/**
 * W5b.3 (ADR 0144): answers carried out. The owner answers questions on the Questions page; whether an answer has been
 * carried out into the wiki is recorded here (migration 0027), so the nightly sweep works a queue instead of re-reading
 * every old answer.
 *
 * An answered question is, besides answered:
 * - `to_carry_out`: nothing recorded about this answer yet (or the record is about an earlier answer, since reverted);
 * - `carried_out`: an agent applied the revisions that carry it out, and said which;
 * - `nothing_to_change`: an agent found canon already said so, and said why.
 *
 * Recording it is not a revision (like resolving a finding: a record about canon, not canon). The owner sets any back to
 * “to carry out” on the Questions page. Only an answer the owner gave counts: a revert's overlap is carried out by its
 * own choice, and a date the calendar can place again is answered by the bridge itself.
 */
import type { WikiStore } from './store.js';
import { WikiError } from './store.js';

/** The bridge's own answer to a date question once the calendar can place the date again (src/wiki/store.ts). */
export const DATES_PLACED_AGAIN = 'The dates can be placed again.';

export type AnswerState = 'to_carry_out' | 'carried_out' | 'nothing_to_change';

/** What is recorded about an answer, as the tools and the Questions page show it. */
export interface AnswerOutcome {
  readonly state: AnswerState;
  /** carried_out: the revisions that did it. */
  readonly revisions?: readonly string[];
  /** nothing_to_change: why (canon already said so). */
  readonly reason?: string;
  readonly by?: string;
  readonly at?: number;
}

/** SQL: an answered question whose answer is the owner's to carry out (alias `q`). */
export const CARRIES_OUT = `q.state = 'answered' AND q.became_point IS NULL AND q.kind <> 'revert_overlap'
  AND q.answered_at IS NOT NULL AND COALESCE(q.answer, '') <> '${DATES_PLACED_AGAIN.replace(/'/g, "''")}'`;

/** SQL: such a question with nothing recorded about its present answer (alias `q`). */
export const TO_CARRY_OUT = `${CARRIES_OUT} AND NOT EXISTS (SELECT 1 FROM answer_outcomes o
  WHERE o.question_id = q.id AND o.answered_at = q.answered_at)`;

interface QuestionRow {
  id: number;
  uid: string;
  wiki_id: number;
  kind: string;
  state: string;
  answer: string | null;
  answered_at: number | null;
  became_point: number | null;
}

export class Answers {
  constructor(private readonly store: WikiStore) {}

  private get db() {
    return this.store.db;
  }

  private question(wikiId: number, uid: string): QuestionRow {
    const q = this.db
      .prepare<[string, number], QuestionRow>(
        'SELECT id, uid, wiki_id, kind, state, answer, answered_at, became_point FROM questions WHERE uid = ? AND wiki_id = ?',
      )
      .get(uid, wikiId);
    if (!q || q.became_point !== null) throw new WikiError('NOT_FOUND', `No question ${uid} in this wiki.`);
    return q;
  }

  /** Whether a question's answer is one to carry out (answered by the owner, not a revert's overlap or the bridge). */
  private carries(q: QuestionRow): boolean {
    return (
      q.state === 'answered' &&
      q.answered_at !== null &&
      q.kind !== 'revert_overlap' &&
      (q.answer ?? '') !== DATES_PLACED_AGAIN
    );
  }

  /** What is recorded about a question's present answer (undefined: not an answer to carry out). */
  outcome(q: QuestionRow): AnswerOutcome | undefined {
    if (!this.carries(q)) return undefined;
    const o = this.db
      .prepare<
        [number, number],
        {
          outcome: 'carried_out' | 'nothing_to_change';
          reason: string | null;
          author: string;
          decided_at: number;
        }
      >(
        'SELECT outcome, reason, author, decided_at FROM answer_outcomes WHERE question_id = ? AND answered_at = ?',
      )
      .get(q.id, q.answered_at!);
    if (!o) return { state: 'to_carry_out' };
    const revisions = this.db
      .prepare<[number], { uid: string }>(
        `SELECT r.uid FROM answer_outcome_revisions a JOIN revisions r ON r.id = a.revision_id
          WHERE a.question_id = ? ORDER BY r.id`,
      )
      .all(q.id)
      .map((r) => r.uid);
    return {
      state: o.outcome,
      ...(o.outcome === 'carried_out' ? { revisions } : {}),
      ...(o.reason ? { reason: o.reason } : {}),
      by: o.author,
      at: o.decided_at,
    };
  }

  /** The outcome of a question by its row id (the views). */
  outcomeOfId(id: number): AnswerOutcome | undefined {
    const q = this.db
      .prepare<[number], QuestionRow>(
        'SELECT id, uid, wiki_id, kind, state, answer, answered_at, became_point FROM questions WHERE id = ?',
      )
      .get(id);
    return q ? this.outcome(q) : undefined;
  }

  /**
   * An agent records that an answer is carried out (with the applied revisions, of this wiki, made after the answer,
   * that did it) or that there is nothing to change (with the reason). Refused for a question not answered, or whose
   * answer is already recorded: the owner sets it back first.
   */
  mark(
    wikiId: number,
    uid: string,
    o: {
      outcome: 'carried_out' | 'nothing_to_change';
      revisions: readonly string[];
      reason?: string;
      author: string;
    },
  ): AnswerOutcome {
    const q = this.question(wikiId, uid);
    if (q.state !== 'answered')
      throw new WikiError('INVALID', `Question ${uid} is not answered yet: there is nothing to carry out.`);
    if (!this.carries(q))
      throw new WikiError(
        'INVALID',
        `Question ${uid} needs no carrying out: ${q.kind === 'revert_overlap' ? 'a revert’s overlap is settled by its own choice' : 'the bridge answered it itself'}.`,
      );
    const now = this.outcome(q)!;
    if (now.state !== 'to_carry_out')
      throw new WikiError(
        'INVALID',
        `The answer to ${uid} is already recorded as ${now.state === 'carried_out' ? 'carried out' : 'nothing to change'}; only the owner sets it back to carry out.`,
      );
    const reason = o.reason?.trim() ?? '';
    let ids: number[] = [];
    if (o.outcome === 'carried_out') {
      if (!o.revisions.length)
        throw new WikiError(
          'INVALID',
          'carried_out takes the applied revisions (r_…) that carried the answer out; with none to make, say nothing_to_change and why.',
        );
      ids = o.revisions.map((r) => this.revision(wikiId, r, q));
    } else if (!reason)
      throw new WikiError(
        'INVALID',
        'nothing_to_change takes a reason: why the wiki already says what the answer says.',
      );
    this.db.transaction(() => this.record(q, o.outcome, ids, reason || null, o.author))();
    return this.outcome(q)!;
  }

  /** Records an outcome (the pass, and mark): the revisions replace any recorded for an earlier answer. */
  record(
    q: { id: number; wiki_id: number; answered_at: number | null },
    outcome: 'carried_out' | 'nothing_to_change',
    revisions: readonly number[],
    reason: string | null,
    author: string,
  ): void {
    this.db.prepare('DELETE FROM answer_outcome_revisions WHERE question_id = ?').run(q.id);
    this.db
      .prepare(
        `INSERT OR REPLACE INTO answer_outcomes (question_id, wiki_id, answered_at, outcome, reason, author, decided_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(q.id, q.wiki_id, q.answered_at, outcome, reason, author, this.store.now());
    const put = this.db.prepare(
      'INSERT OR IGNORE INTO answer_outcome_revisions (question_id, revision_id) VALUES (?, ?)',
    );
    for (const r of revisions) put.run(q.id, r);
  }

  private revision(wikiId: number, uid: string, q: QuestionRow): number {
    const r = this.db
      .prepare<[string], { id: number; wiki_id: number; state: string; applied_at: number | null }>(
        'SELECT id, wiki_id, state, applied_at FROM revisions WHERE uid = ?',
      )
      .get(uid);
    if (!r || r.wiki_id !== wikiId) throw new WikiError('NOT_FOUND', `No revision ${uid} in this wiki.`);
    if (r.state !== 'applied' && r.state !== 'verified')
      throw new WikiError(
        'INVALID',
        `Revision ${uid} is ${r.state === 'draft' ? 'a draft' : r.state}: name an applied revision.`,
      );
    if (
      this.db
        .prepare<[number], { n: number }>(
          "SELECT 1 AS n FROM revisions WHERE reverts = ? AND state IN ('applied', 'verified')",
        )
        .get(r.id)
    )
      throw new WikiError('INVALID', `Revision ${uid} has been reverted: it carries nothing out.`);
    if (r.applied_at !== null && r.applied_at < q.answered_at!)
      throw new WikiError(
        'INVALID',
        `Revision ${uid} was applied before ${q.uid} was answered: name the revisions that carried the answer out.`,
      );
    return r.id;
  }

  /** The owner sets an answer back to carry out: what was recorded about it is forgotten. */
  setBack(wikiId: number, uid: string): AnswerOutcome {
    const q = this.question(wikiId, uid);
    const now = this.outcome(q);
    if (!now || now.state === 'to_carry_out')
      throw new WikiError(
        'INVALID',
        `The answer to ${uid} is not recorded as carried out: there is nothing to set back.`,
      );
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM answer_outcome_revisions WHERE question_id = ?').run(q.id);
      this.db.prepare('DELETE FROM answer_outcomes WHERE question_id = ?').run(q.id);
    })();
    return this.outcome(q)!;
  }

  /**
   * The once-only pass: each answer still to carry out, with the later revisions that already cite it. A revision cites
   * an answer when it was applied after the answer (and is not the answer itself, nor reverted), touches the question's
   * items (one of them, or a fact, document or block of an entity among them, or the point it asks about), and names
   * the question's uid in its summary, in a fact's note it wrote, or in a point's text or settlement it wrote.
   */
  cited(
    wikiId: number,
  ): { question: { id: number; wiki_id: number; answered_at: number }; revisions: number[] }[] {
    const qs = this.db
      .prepare<
        [number],
        { id: number; uid: string; wiki_id: number; answered_at: number; point_id: number | null }
      >(
        `SELECT q.id, q.uid, q.wiki_id, q.answered_at, q.point_id FROM questions q WHERE q.wiki_id = ? AND ${TO_CARRY_OUT}
          ORDER BY q.answered_at, q.id`,
      )
      .all(wikiId);
    const scopeQ = this.db.prepare<[number, number, number, number], { e: number }>(
      `SELECT item_id AS e FROM question_items WHERE question_id = ? AND item_kind = 'entity'
       UNION SELECT f.subject_id FROM question_items i JOIN facts f ON f.id = i.item_id
         WHERE i.question_id = ? AND i.item_kind = 'fact'
       UNION SELECT d.entity_id FROM question_items i JOIN blocks b ON b.id = i.item_id JOIN documents d ON d.id = b.document_id
         WHERE i.question_id = ? AND i.item_kind = 'block'
       UNION SELECT p.entity_id FROM questions q JOIN points p ON p.id = q.point_id WHERE q.id = ?`,
    );
    const citing = this.db.prepare<[number, number, string, string, string, string, string], { id: number }>(
      `SELECT r.id FROM revisions r
        WHERE r.wiki_id = ? AND r.state IN ('applied', 'verified') AND r.applied_at >= ?
          AND NOT EXISTS (SELECT 1 FROM revisions x WHERE x.reverts = r.id AND x.state IN ('applied', 'verified'))
          AND NOT (instr(r.ops, '"answer_question"') > 0 AND instr(r.ops, ?) > 0)
          AND (instr(r.summary, ?) > 0
            OR EXISTS (SELECT 1 FROM changes c WHERE c.revision_id = r.id AND c.item_kind = 'fact' AND instr(c.after, ?) > 0)
            OR EXISTS (SELECT 1 FROM points p WHERE (p.created_rev = r.id OR p.settled_rev = r.id)
                         AND (instr(p.text, ?) > 0 OR instr(COALESCE(p.settlement, ''), ?) > 0)))
        ORDER BY r.id`,
    );
    const changed = this.db.prepare<[number], { item_kind: string; item_id: number; e: number | null }>(
      `SELECT c.item_kind, c.item_id,
              CASE c.item_kind
                WHEN 'entity' THEN c.item_id
                WHEN 'fact' THEN (SELECT subject_id FROM facts WHERE id = c.item_id)
                WHEN 'document' THEN (SELECT entity_id FROM documents WHERE id = c.item_id)
                WHEN 'block' THEN (SELECT d.entity_id FROM blocks b JOIN documents d ON d.id = b.document_id WHERE b.id = c.item_id)
              END AS e
         FROM changes c WHERE c.revision_id = ?`,
    );
    const items = this.db.prepare<[number], { item_kind: string; item_id: number }>(
      'SELECT item_kind, item_id FROM question_items WHERE question_id = ?',
    );
    const settles = this.db.prepare<[number, number], { n: number }>(
      'SELECT 1 AS n FROM points WHERE id = ? AND settled_rev = ?',
    );
    const out: { question: { id: number; wiki_id: number; answered_at: number }; revisions: number[] }[] = [];
    for (const q of qs) {
      const scope = new Set(scopeQ.all(q.id, q.id, q.id, q.id).map((r) => r.e));
      const own = new Set(items.all(q.id).map((i) => `${i.item_kind}:${i.item_id}`));
      const quoted = `"${q.uid}"`;
      const revisions = citing
        .all(q.wiki_id, q.answered_at, quoted, q.uid, q.uid, q.uid, q.uid)
        .map((r) => r.id)
        .filter(
          (r) =>
            (q.point_id !== null && settles.get(q.point_id, r) !== undefined) ||
            changed
              .all(r)
              .some((c) => own.has(`${c.item_kind}:${c.item_id}`) || (c.e !== null && scope.has(c.e))),
        );
      if (revisions.length) out.push({ question: q, revisions });
    }
    return out;
  }
}
