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
import { NOT_WITHDRAWN } from './question-state.js';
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

export interface AnswerReset {
  at: number;
  reason: string;
  previous: AnswerOutcome;
}

/** SQL: an answered question whose answer is the owner's to carry out (alias `q`). */
export const CARRIES_OUT = `q.state = 'answered' AND ${NOT_WITHDRAWN} AND q.became_point IS NULL AND q.kind <> 'revert_overlap'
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

  history(id: number, answeredAt: number): AnswerReset[] {
    return this.db
      .prepare<[number, number], { at: number; reason: string; previous: string }>(
        'SELECT reset_at AS at, reason, previous FROM answer_resets WHERE question_id=? AND answered_at=? ORDER BY id DESC',
      )
      .all(id, answeredAt)
      .map((row) => ({ ...row, previous: JSON.parse(row.previous) as AnswerOutcome }));
  }

  setBack(wikiId: number, uid: string, reason: string): AnswerOutcome {
    if (!reason.trim() || reason.length > 1000)
      throw new WikiError('INVALID', 'Give a reason of up to 1,000 characters.');
    return this.db.transaction(() => {
      const q = this.question(wikiId, uid);
      const now = this.outcome(q);
      if (!now || now.state === 'to_carry_out')
        throw new WikiError(
          'INVALID',
          `The answer to ${uid} is not recorded as carried out: there is nothing to set back.`,
        );
      this.db
        .prepare(
          'INSERT INTO answer_resets(question_id,answered_at,reset_at,reason,previous) VALUES (?,?,?,?,?)',
        )
        .run(q.id, q.answered_at, this.store.now(), reason.trim(), JSON.stringify(now));
      this.db.prepare('DELETE FROM answer_outcome_revisions WHERE question_id = ?').run(q.id);
      this.db.prepare('DELETE FROM answer_outcomes WHERE question_id = ?').run(q.id);
      return this.outcome(q)!;
    })();
  }

  /**
   * The once-only pass: each answer still to carry out, with the later revisions that already cite it. A revision cites
   * an answer when it was applied after the answer (and is not the answer itself, nor reverted), touches the question's
   * items (one of them, or a fact, document or block of an entity among them, or the point it asks about), and names
   * the question's uid in its summary, in a fact's note it wrote, or in a point's text or settlement it wrote.
   *
   * W5b.3 fix (ADR 0144, amendment 1): in one pass, not a query per answer (the first version asked, for each answer,
   * every later revision whether it was reverted and which points it made, with no index behind either: about
   * answers × revisions × (revisions + points), which held the first start on Arkona for over six minutes). The
   * answers are read once, by uid; the reverted revisions once; the revisions applied since the earliest answer are
   * walked once, each scanned for the uids it names (its summary, its facts' changes, the points it created or
   * settled); only a pair (question, revision) found so is checked against the question's items. The result is the
   * first version's, exactly (test/wiki/w5b3-answers-cited.test.ts compares them on generated worlds).
   */
  cited(wikiId: number): CitedAnswer[] {
    const qs = this.db
      .prepare<[number], CitedQuestion>(
        `SELECT q.id, q.uid, q.wiki_id, q.answered_at, q.point_id FROM questions q WHERE q.wiki_id = ? AND ${TO_CARRY_OUT}
          ORDER BY q.answered_at, q.id`,
      )
      .all(wikiId);
    if (!qs.length) return [];
    const byUid = new Map(qs.map((q) => [q.uid, q]));
    const scan = uidScanner([...byUid.keys()]);
    const since = Math.min(...qs.map((q) => q.answered_at));
    // The revisions to walk: applied in this wiki since the earliest answer, not reverted. Whether each is an
    // answer's own revision is decided here, once (its ops read only when it names an answer too).
    const reverted = new Set(
      this.db
        .prepare<[], { id: number }>(
          "SELECT DISTINCT reverts AS id FROM revisions WHERE reverts IS NOT NULL AND state IN ('applied', 'verified')",
        )
        .all()
        .map((r) => r.id),
    );
    const walked = new Map<number, { appliedAt: number; answers: boolean; names: Set<string> }>();
    const heads = scan.heads;
    const anyHead = (col: string) => `(${heads.map(() => `instr(${col}, ?) > 0`).join(' OR ')})`;
    for (const r of this.db
      .prepare<unknown[], { id: number; applied_at: number; summary: string | null; answers: number }>(
        `SELECT id, applied_at, CASE WHEN ${anyHead('summary')} THEN summary END AS summary,
                instr(ops, '"answer_question"') > 0 AS answers
           FROM revisions WHERE wiki_id = ? AND state IN ('applied', 'verified') AND applied_at >= ?
          ORDER BY id`,
      )
      .all(...heads, wikiId, since)) {
      if (reverted.has(r.id)) continue;
      const names = new Set<string>();
      if (r.summary !== null) scan.into(r.summary, names);
      walked.set(r.id, { appliedAt: r.applied_at, answers: r.answers === 1, names });
    }
    // The facts' changes those revisions wrote, and the points they created or settled, that name a uid at all.
    for (const c of this.db
      .prepare<unknown[], { r: number; after: string }>(
        `SELECT c.revision_id AS r, c.after FROM revisions r JOIN changes c ON c.revision_id = r.id
          WHERE r.wiki_id = ? AND r.state IN ('applied', 'verified') AND r.applied_at >= ?
            AND c.item_kind = 'fact' AND c.after IS NOT NULL AND ${anyHead('c.after')}`,
      )
      .all(wikiId, since, ...heads)) {
      const w = walked.get(c.r);
      if (w) scan.into(c.after, w.names);
    }
    for (const p of this.db
      .prepare<
        unknown[],
        { created_rev: number | null; settled_rev: number | null; text: string; settlement: string }
      >(
        `SELECT created_rev, settled_rev, text, COALESCE(settlement, '') AS settlement FROM points
          WHERE (created_rev IS NOT NULL OR settled_rev IS NOT NULL)
            AND (${anyHead('text')} OR ${anyHead("COALESCE(settlement, '')")})`,
      )
      .all(...heads, ...heads)) {
      const names = new Set<string>();
      scan.into(p.text, names);
      scan.into(p.settlement, names);
      if (!names.size) continue;
      for (const id of new Set([p.created_rev, p.settled_rev])) {
        const w = id === null ? undefined : walked.get(id);
        if (w) for (const n of names) w.names.add(n);
      }
    }
    // Each (question, revision) pair found, checked against the question's items.
    const opsOf = this.db.prepare<[number], { ops: string }>('SELECT ops FROM revisions WHERE id = ?');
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
    const scopeQ = this.db.prepare<[number, number, number, number], { e: number }>(
      `SELECT item_id AS e FROM question_items WHERE question_id = ? AND item_kind = 'entity'
       UNION SELECT f.subject_id FROM question_items i JOIN facts f ON f.id = i.item_id
         WHERE i.question_id = ? AND i.item_kind = 'fact'
       UNION SELECT d.entity_id FROM question_items i JOIN blocks b ON b.id = i.item_id JOIN documents d ON d.id = b.document_id
         WHERE i.question_id = ? AND i.item_kind = 'block'
       UNION SELECT p.entity_id FROM questions q JOIN points p ON p.id = q.point_id WHERE q.id = ?`,
    );
    const items = this.db.prepare<[number], { item_kind: string; item_id: number }>(
      'SELECT item_kind, item_id FROM question_items WHERE question_id = ?',
    );
    const settles = this.db.prepare<[number, number], { n: number }>(
      'SELECT 1 AS n FROM points WHERE id = ? AND settled_rev = ?',
    );
    const changes = new Map<number, { item_kind: string; item_id: number; e: number | null }[]>();
    const reach = new Map<number, { scope: Set<number>; own: Set<string> }>();
    const found = new Map<number, number[]>();
    for (const [id, w] of walked) {
      if (!w.names.size) continue;
      // An answer's own revision (it answers, and names the question quoted in its ops) cites none it answers.
      const own = w.answers ? scan.quoted(opsOf.get(id)!.ops) : null;
      for (const uid of w.names) {
        const q = byUid.get(uid)!;
        if (w.appliedAt < q.answered_at || own?.has(uid)) continue;
        let r = reach.get(q.id);
        if (!r) {
          r = {
            scope: new Set(scopeQ.all(q.id, q.id, q.id, q.id).map((x) => x.e)),
            own: new Set(items.all(q.id).map((i) => `${i.item_kind}:${i.item_id}`)),
          };
          reach.set(q.id, r);
        }
        let cs = changes.get(id);
        if (!cs) changes.set(id, (cs = changed.all(id)));
        const { scope, own: mine } = r;
        if (
          (q.point_id !== null && settles.get(q.point_id, id) !== undefined) ||
          cs.some((c) => mine.has(`${c.item_kind}:${c.item_id}`) || (c.e !== null && scope.has(c.e)))
        ) {
          const list = found.get(q.id);
          if (list) list.push(id);
          else found.set(q.id, [id]);
        }
      }
    }
    // As the first version gave them: the questions oldest answer first, each one's revisions in order.
    return qs.flatMap((q) => {
      const revisions = found.get(q.id);
      return revisions ? [{ question: q, revisions: revisions.sort((a, b) => a - b) }] : [];
    });
  }
}

interface CitedQuestion {
  id: number;
  uid: string;
  wiki_id: number;
  answered_at: number;
  point_id: number | null;
}

/** An answer still to carry out, with the later revisions that already cite it (the pass records them). */
export interface CitedAnswer {
  readonly question: CitedQuestion;
  readonly revisions: number[];
}

/**
 * Finds which of a set of uids a text names, as SQLite's `instr` would (a uid anywhere in it, even inside a longer
 * word): at each place a uid's head (`q_`) occurs, the text's next characters at each uid length present.
 */
export function uidScanner(uids: readonly string[]) {
  const known = new Set(uids);
  const lengths = [...new Set(uids.map((u) => u.length))].sort((a, b) => a - b);
  const heads = [...new Set(uids.map((u) => u.slice(0, Math.min(2, u.length))))].sort();
  const into = (text: string, out: Set<string>, open = '', close = ''): void => {
    for (const h of heads) {
      const needle = open + h;
      for (let i = text.indexOf(needle); i >= 0; i = text.indexOf(needle, i + 1)) {
        const at = i + open.length;
        for (const n of lengths) {
          const c = text.slice(at, at + n);
          if (c.length === n && known.has(c) && (!close || text.startsWith(close, at + n))) out.add(c);
        }
      }
    }
  };
  return {
    heads,
    /** Adds to `out` every uid the text names. */
    into: (text: string, out: Set<string>) => into(text, out),
    /** The uids the text names in double quotes (`"q_…"`, as a revision's ops name them). */
    quoted: (text: string): Set<string> => {
      const out = new Set<string>();
      into(text, out, '"', '"');
      return out;
    },
  };
}
