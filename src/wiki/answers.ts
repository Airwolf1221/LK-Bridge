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
import { hash } from 'node:crypto';
import { replaceDashes } from './dashes.js';
import { REVERTED_BY_SQL, byParent, pageReverts } from './reverted.js';
import { QUESTION_PAGES } from './question-repeats.js';
import { NOT_WITHDRAWN } from './question-state.js';
import type { WikiStore } from './store.js';
import { WikiError } from './store.js';

/** The bridge's own answer to a date question once the calendar can place the date again (src/wiki/store.ts). */
export const DATES_PLACED_AGAIN = 'The dates can be placed again.';

export type AnswerState = 'to_carry_out' | 'carried_out' | 'nothing_to_change';

/** What is recorded about an answer, as the tools and the Questions page show it. */
export interface AnswerOutcome {
  readonly state: AnswerState;
  readonly decisionVersion?: string;
  readonly warning?: string;
  readonly reverted?: readonly { revision: string; reverts: { revision: string; questions: string[] }[] }[];
  /** carried_out: the revisions that did it. */
  readonly revisions?: readonly string[];
  /** nothing_to_change: why (canon already said so). carried_out: why an edit elsewhere carried it out (TOOL-6). */
  readonly reason?: string;
  /** TOOL-6: carried out by revisions that touch nothing the question lists, accepted with the agent's reason. */
  readonly elsewhere?: true;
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
  WHERE o.question_id = q.id AND o.answered_at = q.answered_at AND o.answered_rev IS q.answered_rev)`;

interface QuestionRow {
  id: number;
  point_id: number | null;
  uid: string;
  wiki_id: number;
  kind: string;
  state: string;
  answer: string | null;
  answered_at: number | null;
  became_point: number | null;
  answered_rev: number | null;
  version: string;
  answer_seq: number | null;
}

type AnswerFields = Pick<QuestionRow, 'id' | 'state' | 'answered_at' | 'kind' | 'answer' | 'answered_rev'>;
const QUESTION = `SELECT q.*,COALESCE(r.uid,'legacy:'||q.id||':'||q.answered_at) AS version,
   r.application_seq AS answer_seq FROM questions q LEFT JOIN revisions r ON r.id=q.answered_rev`;

/** A revision's changes, each with the entity it belongs to (an entity, a fact's subject, a document's or block's page). */
interface Changed {
  item_kind: string;
  item_id: number;
  e: number | null;
}
const CHANGED = `SELECT c.item_kind, c.item_id,
       CASE c.item_kind
         WHEN 'entity' THEN c.item_id
         WHEN 'fact' THEN (SELECT subject_id FROM facts WHERE id = c.item_id)
         WHEN 'document' THEN (SELECT entity_id FROM documents WHERE id = c.item_id)
         WHEN 'block' THEN (SELECT d.entity_id FROM blocks b JOIN documents d ON d.id = b.document_id WHERE b.id = c.item_id)
       END AS e
  FROM changes c WHERE c.revision_id = ?`;

/** Whether changes touch one of a question's items (`kind:id`) or an entity among the pages it reaches. */
function touches(cs: readonly Changed[], items: ReadonlySet<string>, pages: ReadonlySet<number>): boolean {
  return cs.some((c) => items.has(`${c.item_kind}:${c.item_id}`) || (c.e !== null && pages.has(c.e)));
}

/**
 * TOOL-6: what a question is about, for an agent's mark (undefined: it lists nothing, so any later edit may carry it
 * out). Generous on purpose (the brief's sample of answers carried out on pages the question doesn't list found no
 * wrong one): a revision is related when it changed a listed page, one of its lives or its person, or a fact, document,
 * passage or point listed or belonging to one of them (redirects followed both ways, so a merge or fold counts); wrote
 * a fact whose value is one of those pages, or on a record that depicts or takes part with one; wrote prose or a fact
 * that mentions one; made, narrowed or settled a point on one; or names the question's uid in its summary, a fact it
 * wrote or a point it made or settled. The once-only pass ({@link Answers.cited}) keeps its narrower test.
 */
function relation(db: WikiStore['db'], questionId: number, pointId: number | null) {
  const items = new Set(
    db
      .prepare<[number], { item_kind: string; item_id: number }>(
        'SELECT item_kind, item_id FROM question_items WHERE question_id = ?',
      )
      .all(questionId)
      .map((i) => `${i.item_kind}:${i.item_id}`),
  );
  if (!items.size && pointId === null) return undefined;
  const listed = db
    .prepare<{ q: number }, { id: number; name: string }>(
      `SELECT e.id, e.display_name AS name FROM (${QUESTION_PAGES}) p JOIN entities e ON e.id = p.e
        ORDER BY e.display_name`,
    )
    .all({ q: questionId });
  // The pages it reaches: the listed ones, their lives and persons, and the pages merged into or out of them.
  const pages = new Set(listed.map((e) => e.id));
  const near = db.prepare<[string, string, string, string], { id: number }>(
    `SELECT person_id AS id FROM entities WHERE id IN (SELECT value FROM json_each(?)) AND person_id IS NOT NULL
     UNION SELECT id FROM entities WHERE person_id IN (SELECT value FROM json_each(?))
     UNION SELECT redirect_id FROM entities WHERE id IN (SELECT value FROM json_each(?)) AND redirect_id IS NOT NULL
     UNION SELECT id FROM entities WHERE redirect_id IN (SELECT value FROM json_each(?))`,
  );
  for (let round = 0, next = [...pages]; next.length && round < 8; round++) {
    const json = JSON.stringify(next);
    next = near
      .all(json, json, json, json)
      .map((r) => r.id)
      .filter((id) => !pages.has(id));
    for (const id of next) pages.add(id);
  }
  const reach = JSON.stringify([...pages]);
  const changed = db.prepare<[number], Changed>(CHANGED);
  const valued = db.prepare<[string, string], { n: number }>(
    `SELECT 1 AS n FROM facts WHERE id IN (SELECT value FROM json_each(?))
        AND value_entity IN (SELECT value FROM json_each(?)) LIMIT 1`,
  );
  const joined = db.prepare<[string, string], { n: number }>(
    `SELECT 1 AS n FROM facts WHERE subject_id IN (SELECT value FROM json_each(?)) AND deleted = 0
        AND property IN ('depicts', 'participant') AND value_entity IN (SELECT value FROM json_each(?)) LIMIT 1`,
  );
  const mentions = db.prepare<[string, string, string], { n: number }>(
    `SELECT 1 AS n FROM refs WHERE to_kind = 'entity' AND to_id IN (SELECT value FROM json_each(?))
        AND ((from_kind = 'block' AND from_id IN (SELECT value FROM json_each(?)))
          OR (from_kind = 'fact' AND from_id IN (SELECT value FROM json_each(?)))) LIMIT 1`,
  );
  const pointed = db.prepare<[number, number, number, string, number], { n: number }>(
    `SELECT 1 AS n FROM points WHERE (created_rev = ? OR settled_rev = ? OR narrowed_rev = ?)
        AND (entity_id IN (SELECT value FROM json_each(?)) OR id = ?) LIMIT 1`,
  );
  const uid = db
    .prepare<[number], { uid: string }>('SELECT uid FROM questions WHERE id = ?')
    .get(questionId)!.uid;
  const names = db.prepare<[number, string, number, string, number, number, string, string], { n: number }>(
    `SELECT 1 AS n FROM revisions WHERE id = ? AND instr(COALESCE(summary, ''), ?) > 0
     UNION ALL SELECT 1 FROM changes WHERE revision_id = ? AND item_kind = 'fact' AND instr(COALESCE(after, ''), ?) > 0
     UNION ALL SELECT 1 FROM points WHERE (created_rev = ? OR settled_rev = ?)
        AND (instr(text, ?) > 0 OR instr(COALESCE(settlement, ''), ?) > 0) LIMIT 1`,
  );
  const ofKind = (cs: readonly Changed[], kind: string) =>
    JSON.stringify(cs.filter((c) => c.item_kind === kind).map((c) => c.item_id));
  return {
    /** The pages and point the question lists, as the refusal names them. */
    named: (): string[] => {
      const point =
        pointId === null
          ? []
          : db
              .prepare<[number], { uid: string; text: string }>('SELECT uid, text FROM points WHERE id = ?')
              .all(pointId)
              .map((p) => `the point ${p.uid} “${p.text}”`);
      const pagesNamed = listed.map((e) => e.name);
      return [...pagesNamed, ...point].length ? [...pagesNamed, ...point] : [...items];
    },
    related: (revision: number): boolean => {
      const cs = changed.all(revision);
      const facts = ofKind(cs, 'fact');
      const touched = JSON.stringify([...new Set(cs.flatMap((c) => (c.e === null ? [] : [c.e])))]);
      return (
        touches(cs, items, pages) ||
        valued.get(facts, reach) !== undefined ||
        joined.get(touched, reach) !== undefined ||
        mentions.get(reach, ofKind(cs, 'block'), facts) !== undefined ||
        pointed.get(revision, revision, revision, reach, pointId ?? -1) !== undefined ||
        names.get(revision, uid, revision, uid, revision, revision, uid, uid) !== undefined
      );
    },
  };
}

// Legacy answers may have no attributable revision. Only then use the
// timestamp, still excluding an operation answering this very question.
function subsequent(
  q: { answered_at: number | null; answer_seq: number | null },
  seq: number,
  at: number,
  own: boolean,
) {
  return !own && (q.answer_seq === null ? at > q.answered_at! : seq > q.answer_seq);
}

export class Answers {
  constructor(private readonly store: WikiStore) {}

  private get db() {
    return this.store.db;
  }

  private question(wikiId: number, uid: string): QuestionRow {
    const q = this.db
      .prepare<[string, number], QuestionRow>(`${QUESTION} WHERE q.uid=? AND q.wiki_id=?`)
      .get(uid, wikiId);
    if (!q || q.became_point !== null) throw new WikiError('NOT_FOUND', `No question ${uid} in this wiki.`);
    return q;
  }

  /** Whether a question's answer is one to carry out (answered by the owner, not a revert's overlap or the bridge). */
  private carries(q: AnswerFields): boolean {
    return (
      q.state === 'answered' &&
      q.answered_at !== null &&
      q.kind !== 'revert_overlap' &&
      (q.answer ?? '') !== DATES_PLACED_AGAIN
    );
  }

  /** What is recorded about a question's present answer (undefined: not an answer to carry out). */
  outcome(q: AnswerFields): AnswerOutcome | undefined {
    return this.forPage([q]).outcome(q);
  }

  forPage(rows: readonly AnswerFields[]) {
    const eligible = rows.filter((q) => this.carries(q));
    if (!eligible.length) return { history: (): AnswerReset[] => [], outcome: () => undefined };
    const ids = JSON.stringify(eligible.map((q) => q.id));
    const decisions = byParent(
      this.db
        .prepare<
          [string],
          {
            parent: number;
            outcome: 'carried_out' | 'nothing_to_change';
            reason: string | null;
            author: string;
            decided_at: number;
            decision_version: string | null;
          }
        >(
          `
 SELECT a.question_id parent,a.outcome,a.reason,a.author,a.decided_at,a.decision_version FROM answer_outcomes a
 JOIN questions q ON q.id=a.question_id AND a.answered_at=q.answered_at AND a.answered_rev IS q.answered_rev
 WHERE a.question_id IN (SELECT value FROM json_each(?))`,
        )
        .all(ids),
    );
    const citations = this.db
      .prepare<[string], { parent: number; id: number; uid: string }>(
        `
 SELECT a.question_id parent,r.id,r.uid FROM answer_outcome_revisions a JOIN revisions r ON r.id=a.revision_id
 WHERE a.question_id IN (SELECT value FROM json_each(?)) ORDER BY r.application_seq`,
      )
      .all(ids);
    const evidenceBy = byParent(citations);
    const undone = pageReverts(
      this.db,
      citations.map((x) => x.id),
    );
    const overlaps = byParent(
      this.db
        .prepare<[string], { parent: number; uid: string; target: string }>(
          `
 SELECT created_rev parent,uid,json_extract(details,'$.reverting') target FROM questions
 WHERE kind='revert_overlap' AND created_rev IN (SELECT value FROM json_each(?)) ORDER BY id`,
        )
        .all(JSON.stringify([...undone.values()].flat().map((x) => x.id))),
    );
    const resets = byParent(
      this.db
        .prepare<[string], { parent: number; at: number; reason: string; previous: string }>(
          `
 SELECT a.question_id parent,a.reset_at at,a.reason,a.previous FROM answer_resets a
 JOIN questions q ON q.id=a.question_id AND a.answered_at=q.answered_at AND a.answered_rev IS q.answered_rev
 WHERE a.question_id IN (SELECT value FROM json_each(?)) ORDER BY a.id DESC`,
        )
        .all(ids),
    );
    return {
      history: (id: number): AnswerReset[] =>
        (resets.get(id) ?? []).map((row) => ({
          ...row,
          previous: JSON.parse(row.previous) as AnswerOutcome,
        })),
      outcome: (q: AnswerFields): AnswerOutcome | undefined => {
        if (!this.carries(q)) return undefined;
        const o = decisions.get(q.id)?.[0];
        if (!o) return { state: 'to_carry_out' };
        const evidence = evidenceBy.get(q.id) ?? [];
        const reverted = evidence.flatMap((e) => {
          const reverts = (undone.get(e.id) ?? []).map((r) => ({
            revision: r.uid,
            questions: (overlaps.get(r.id) ?? []).filter((x) => x.target === e.uid).map((x) => x.uid),
          }));
          return reverts.length ? [{ revision: e.uid, reverts }] : [];
        });
        const warnings = [];
        if (reverted.length)
          warnings.push(
            `${reverted.length} of ${evidence.length} cited revision${evidence.length === 1 ? '' : 's'} later reverted`,
          );
        if (evidence.some((e) => e.id === q.answered_rev))
          warnings.push('The answer itself was cited as evidence');
        return {
          state: o.outcome,
          // A missing stored version must still bind the form to the decision the owner saw.
          // Both the table and the transactional reset read through this projection.
          decisionVersion:
            o.decision_version ||
            'legacy:' +
              hash('sha256', JSON.stringify([q.id, q.answered_at, q.answered_rev, q.answer, o, evidence])),
          ...(o.outcome === 'carried_out' ? { revisions: evidence.map((e) => e.uid) } : {}),
          ...(o.outcome === 'carried_out' && o.reason ? { elsewhere: true as const } : {}),
          ...(warnings.length ? { warning: warnings.join(' · '), reverted } : {}),
          ...(o.reason ? { reason: o.reason } : {}),
          by: o.author,
          at: o.decided_at,
        };
      },
    };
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
      answerVersion: string;
      outcome: 'carried_out' | 'nothing_to_change';
      revisions: readonly string[];
      reason?: string;
      author: string;
    },
  ): AnswerOutcome {
    return this.db
      .transaction(() => {
        const q = this.question(wikiId, uid);
        if (q.state !== 'answered')
          throw new WikiError(
            'INVALID',
            `Question ${uid} is not answered yet: there is nothing to carry out.`,
          );
        if (!this.carries(q))
          throw new WikiError(
            'INVALID',
            `Question ${uid} needs no carrying out: ${q.kind === 'revert_overlap' ? 'a revert’s overlap is settled by its own choice' : 'the bridge answered it itself'}.`,
          );
        if (!o.answerVersion)
          throw new WikiError('INVALID', 'Supply answerVersion from the latest question list.');
        if (q.version !== o.answerVersion)
          throw new WikiError(
            'CONFLICT',
            `The answer to ${uid} changed. Read the current answer before marking it.`,
            {
              question: q.uid,
              answer: q.answer,
              answeredAt: q.answered_at,
              answerVersion: q.version,
              carryOut: this.outcome(q),
            },
          );
        const now = this.outcome(q)!;
        if (now.state !== 'to_carry_out')
          throw new WikiError(
            'INVALID',
            `The answer to ${uid} is already recorded as ${now.state === 'carried_out' ? 'carried out' : 'nothing to change'}; only the owner sets it back to carry out.`,
          );
        const reason = replaceDashes(o.reason?.trim() ?? '').out;
        let ids: number[] = [];
        if (o.outcome === 'carried_out') {
          if (!o.revisions.length)
            throw new WikiError(
              'INVALID',
              'carried_out takes the applied revisions (r_…) that carried the answer out; with none to make, say nothing_to_change and why.',
            );
          ids = o.revisions.map((r) => this.revision(wikiId, r, q));
          // TOOL-6: at least one cited revision has to do with what the question asks about, or the agent says why
          // an edit elsewhere carried it out (shown to the owner as such).
          const about = relation(this.db, q.id, q.point_id);
          if (!about || ids.some((id) => about.related(id))) {
            this.record(q, o.outcome, ids, null, o.author);
            return this.outcome(q)!;
          }
          if (!reason) {
            const named = about.named();
            throw new WikiError(
              'INVALID',
              `${o.revisions.length === 1 ? `Revision ${o.revisions[0]} has` : `None of ${o.revisions.join(', ')} has`} nothing to do with what ${uid} asks about (${named.join('; ')}): it changed none of those pages, their lives, facts, documents, passages or points, and names none of them or the question. Cite the revision that carried the answer out, or send the same call again with a reason saying why this edit elsewhere carries it out; the owner will see it marked as citing an edit elsewhere.`,
              { question: uid, about: named, revisions: o.revisions },
            );
          }
        } else if (!reason)
          throw new WikiError(
            'INVALID',
            'nothing_to_change takes a reason: why the wiki already says what the answer says.',
          );
        this.record(q, o.outcome, ids, reason || null, o.author);
        return this.outcome(q)!;
      })
      .immediate();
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
        `INSERT OR REPLACE INTO answer_outcomes (question_id, wiki_id, answered_at, outcome, reason, author, decided_at,answered_rev,decision_version)
         VALUES (?, ?, ?, ?, ?, ?, ?, (SELECT answered_rev FROM questions WHERE id=?),lower(hex(randomblob(16))))`,
      )
      .run(q.id, q.wiki_id, q.answered_at, outcome, reason, author, this.store.now(), q.id);
    const put = this.db.prepare(
      'INSERT OR IGNORE INTO answer_outcome_revisions (question_id, revision_id) VALUES (?, ?)',
    );
    for (const r of revisions) put.run(q.id, r);
  }

  private revision(wikiId: number, uid: string, q: QuestionRow): number {
    const r = this.db
      .prepare<
        [string],
        {
          id: number;
          wiki_id: number;
          state: string;
          applied_at: number;
          application_seq: number;
          ops: string;
        }
      >('SELECT id, wiki_id, state, applied_at,application_seq,ops FROM revisions WHERE uid = ?')
      .get(uid);
    if (!r || r.wiki_id !== wikiId) throw new WikiError('NOT_FOUND', `No revision ${uid} in this wiki.`);
    if (r.state !== 'applied' && r.state !== 'verified')
      throw new WikiError(
        'INVALID',
        `Revision ${uid} is ${r.state === 'draft' ? 'a draft' : r.state}: name an applied revision.`,
      );
    if (this.db.prepare(REVERTED_BY_SQL).get(r.id, r.id))
      throw new WikiError('INVALID', `Revision ${uid} has been reverted: it carries nothing out.`);
    const own =
      r.id === q.answered_rev ||
      (r.ops.includes('"answer_question"') && r.ops.includes(JSON.stringify(q.uid)));
    if (!subsequent(q, r.application_seq, r.applied_at, own))
      throw new WikiError(
        'INVALID',
        `Revision ${uid} ${own ? 'is the answer itself' : 'was applied before the answer could be established'}. Cite the subsequent edit or give a reason for nothing_to_change if canon already agrees.`,
      );
    return r.id;
  }

  setBack(wikiId: number, uid: string, reason: string, decisionVersion: string): AnswerOutcome {
    if (!reason.trim() || reason.length > 1000)
      throw new WikiError('INVALID', 'Give a reason of up to 1,000 characters.');
    return this.db
      .transaction(() => {
        const q = this.question(wikiId, uid);
        const now = this.outcome(q);
        if (!now || now.state === 'to_carry_out')
          throw new WikiError('CONFLICT', 'The decision has changed: there is nothing to set back.');
        if (!decisionVersion || now.decisionVersion !== decisionVersion)
          throw new WikiError(
            'CONFLICT',
            'The decision has changed. Check the current answer and evidence before setting it back.',
          );
        this.db
          .prepare(
            'INSERT INTO answer_resets(question_id,answered_at,reset_at,reason,previous,answered_rev) VALUES (?,?,?,?,?,?)',
          )
          .run(q.id, q.answered_at, this.store.now(), reason.trim(), JSON.stringify(now), q.answered_rev);
        this.db.prepare('DELETE FROM answer_outcome_revisions WHERE question_id = ?').run(q.id);
        this.db.prepare('DELETE FROM answer_outcomes WHERE question_id = ?').run(q.id);
        return this.outcome(q)!;
      })
      .immediate();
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
   * answers are read once, by uid. Scan each candidate revision once for the uids it names. Only actual
   * citations need the indexed revert check and a comparison with the question's items.
   */
  cited(wikiId: number): CitedAnswer[] {
    const qs = this.db
      .prepare<[number], CitedQuestion>(
        `SELECT q.id, q.uid, q.wiki_id, q.answered_at, q.point_id,r.application_seq AS answer_seq FROM questions q LEFT JOIN revisions r ON r.id=q.answered_rev WHERE q.wiki_id = ? AND ${TO_CARRY_OUT}
          ORDER BY q.answered_at, q.id`,
      )
      .all(wikiId);
    if (!qs.length) return [];
    // A legacy answer without a sequence needs the time fallback in subsequent().
    const since = Math.min(...qs.map((q) => q.answer_seq ?? 0));
    const byUid = new Map(qs.map((q) => [q.uid, q]));
    const scan = uidScanner([...byUid.keys()]);
    // Check the indexed union only for actual citations. A reverted
    // revert is still a recorded revert of its targets (ADR 0144).
    const reverted = this.db.prepare(REVERTED_BY_SQL);
    const walked = new Map<
      number,
      { seq: number; appliedAt: number; answers: boolean; names: Set<string> }
    >();
    const heads = scan.heads;
    const anyHead = (col: string) => `(${heads.map(() => `instr(${col}, ?) > 0`).join(' OR ')})`;
    for (const r of this.db
      .prepare<
        unknown[],
        { id: number; applied_at: number; application_seq: number; summary: string | null; answers: number }
      >(
        `SELECT id, applied_at,application_seq, CASE WHEN ${anyHead('summary')} THEN summary END AS summary,
                instr(ops, '"answer_question"') > 0 AS answers
           FROM revisions WHERE wiki_id = ? AND state IN ('applied', 'verified') AND application_seq > ?
          ORDER BY application_seq`,
      )
      .all(...heads, wikiId, since)) {
      const names = new Set<string>();
      if (r.summary !== null) scan.into(r.summary, names);
      walked.set(r.id, { seq: r.application_seq, appliedAt: r.applied_at, answers: r.answers === 1, names });
    }
    // The facts' changes those revisions wrote, and the points they created or settled, that name a uid at all.
    for (const c of this.db
      .prepare<unknown[], { r: number; after: string }>(
        `SELECT c.revision_id AS r, c.after FROM revisions r JOIN changes c ON c.revision_id = r.id
          WHERE r.wiki_id = ? AND r.state IN ('applied', 'verified') AND r.application_seq > ?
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
    const changed = this.db.prepare<[number], Changed>(CHANGED);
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
    const changes = new Map<number, Changed[]>();
    const reach = new Map<number, { scope: Set<number>; own: Set<string> }>();
    const found = new Map<number, number[]>();
    for (const [id, w] of walked) {
      if (!w.names.size || reverted.get(id, id)) continue;
      // An answer's own revision (it answers, and names the question quoted in its ops) cites none it answers.
      const own = w.answers ? scan.quoted(opsOf.get(id)!.ops) : null;
      for (const uid of w.names) {
        const q = byUid.get(uid)!;
        if (!subsequent(q, w.seq, w.appliedAt, own?.has(uid) ?? false)) continue;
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
        if ((q.point_id !== null && settles.get(q.point_id, id) !== undefined) || touches(cs, mine, scope)) {
          const list = found.get(q.id);
          if (list) list.push(id);
          else found.set(q.id, [id]);
        }
      }
    }
    // As the first version gave them: the questions oldest answer first, each one's revisions in order.
    return qs.flatMap((q) => {
      const revisions = found.get(q.id);
      return revisions ? [{ question: q, revisions }] : [];
    });
  }
}

interface CitedQuestion {
  answer_seq: number | null;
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
