/**
 * W5b.3 fix (ADR 0144, amendment 1): `Answers.cited` in one pass gives exactly what the first version gave. The first
 * version (W5b.3 as deployed: a query per answer, and per later revision a scan for its revert and its points) is kept
 * here, verbatim, as the reference, and both run on generated worlds small enough for it: answers cited in a
 * revision's summary, a fact's note, a point's text or settlement; citing revisions reverted; answers cited only by the
 * revision that gave them, or before they were given; revisions naming a question but touching none of its items;
 * answers reverted and given again, and answers already recorded. Fixtures only.
 */
import { describe, expect, it } from 'vitest';
import type { Db } from '../../src/db/open.js';
import { Answers, TO_CARRY_OUT, uidScanner } from '../../src/wiki/answers.js';
import type { WikiService } from '../../src/wiki/service.js';
import { freshWiki, WIKI } from './helpers.js';
import { uniform } from './perf/world.js';

const AGENT = { author: 'mcp:Claude desktop/writer' };

/** The first version of `Answers.cited`, as W5b.3 deployed it (src/wiki/answers.ts at #188), for reference. */
function citedFirst(
  db: Db,
  wikiId: number,
): { question: { id: number; wiki_id: number; answered_at: number }; revisions: number[] }[] {
  const qs = db
    .prepare<
      [number],
      { id: number; uid: string; wiki_id: number; answered_at: number; point_id: number | null }
    >(
      `SELECT q.id, q.uid, q.wiki_id, q.answered_at, q.point_id FROM questions q WHERE q.wiki_id = ? AND ${TO_CARRY_OUT}
        ORDER BY q.answered_at, q.id`,
    )
    .all(wikiId);
  const scopeQ = db.prepare<[number, number, number, number], { e: number }>(
    `SELECT item_id AS e FROM question_items WHERE question_id = ? AND item_kind = 'entity'
     UNION SELECT f.subject_id FROM question_items i JOIN facts f ON f.id = i.item_id
       WHERE i.question_id = ? AND i.item_kind = 'fact'
     UNION SELECT d.entity_id FROM question_items i JOIN blocks b ON b.id = i.item_id JOIN documents d ON d.id = b.document_id
       WHERE i.question_id = ? AND i.item_kind = 'block'
     UNION SELECT p.entity_id FROM questions q JOIN points p ON p.id = q.point_id WHERE q.id = ?`,
  );
  const citing = db.prepare<[number, number, string, string, string, string, string], { id: number }>(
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
  const changed = db.prepare<[number], { item_kind: string; item_id: number; e: number | null }>(
    `SELECT c.item_kind, c.item_id,
            CASE c.item_kind
              WHEN 'entity' THEN c.item_id
              WHEN 'fact' THEN (SELECT subject_id FROM facts WHERE id = c.item_id)
              WHEN 'document' THEN (SELECT entity_id FROM documents WHERE id = c.item_id)
              WHEN 'block' THEN (SELECT d.entity_id FROM blocks b JOIN documents d ON d.id = b.document_id WHERE b.id = c.item_id)
            END AS e
       FROM changes c WHERE c.revision_id = ?`,
  );
  const items = db.prepare<[number], { item_kind: string; item_id: number }>(
    'SELECT item_kind, item_id FROM question_items WHERE question_id = ?',
  );
  const settles = db.prepare<[number, number], { n: number }>(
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

const wikiIdOf = (svc: WikiService) => svc.wiki(WIKI).id;
const both = (svc: WikiService) => ({
  now: new Answers(svc.store)
    .cited(wikiIdOf(svc))
    .map(({ question: { answer_seq: _seq, ...question }, revisions }) => ({ question, revisions })),
  first: citedFirst(svc.db, wikiIdOf(svc)),
});

/** One generated world: characters, questions about them (some about a point, a fact or a block), and a history. */
function generated(seed: number) {
  const svc = freshWiki(seed);
  const rnd = uniform(seed * 7_919);
  const int = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1));
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
  const chance = (p: number) => rnd() < p;
  const people = Array.from(
    { length: 6 },
    (_, i) =>
      svc.edit(WIKI, AGENT, [{ op: 'create_entity', ref: '$c', type: 'character', name: `Person ${i}` }]).refs
        .$c!,
  );
  let names = 0;
  const rename = (who: string, note?: string) => ({
    op: 'set_fact',
    subject: who,
    property: 'name',
    value: { text: `Person ${who.slice(2, 6)} ${++names}` },
    ...(note ? { note } : {}),
  });
  type Q = { uid: string; who: string; point?: string; answer?: string | undefined };
  const qs: Q[] = [];
  for (let i = 0; i < 10; i++) {
    const who = pick(people);
    const kind = i % 4;
    if (kind === 1) {
      const r = svc.edit(WIKI, AGENT, [
        { op: 'record_point', ref: '$p', entity: who, text: `Unsettled ${i}.` },
        { op: 'open_question', ref: '$q', text: `Which is it (${i})?`, point: '$p' },
      ]).refs;
      qs.push({ uid: r.$q!, who, point: r.$p! });
    } else if (kind === 2) {
      const fact = svc.db
        .prepare<[string], { uid: string }>(
          `SELECT f.uid FROM facts f JOIN entities e ON e.id = f.subject_id WHERE e.uid = ? AND f.deleted = 0
            ORDER BY f.id LIMIT 1`,
        )
        .get(who)!.uid;
      qs.push({
        uid: svc.edit(WIKI, AGENT, [
          { op: 'open_question', ref: '$q', text: `Is it so (${i})?`, items: [fact] },
        ]).refs.$q!,
        who,
      });
    } else if (kind === 3) {
      const r = svc.edit(WIKI, AGENT, [
        { op: 'create_document', ref: '$d', entity: who, name: `Notes ${i}` },
        {
          op: 'insert_block',
          ref: '$b',
          document: '$d',
          content: { type: 'paragraph', content: [{ type: 'text', text: 'A line.' }] },
        },
      ]).refs;
      const block = r.$b!;
      qs.push({
        uid: svc.edit(WIKI, AGENT, [
          { op: 'open_question', ref: '$q', text: `Is the line right (${i})?`, items: [block] },
        ]).refs.$q!,
        who,
      });
    } else
      qs.push({
        uid: svc.edit(WIKI, AGENT, [
          { op: 'open_question', ref: '$q', text: `Who were they (${i})?`, items: [who] },
        ]).refs.$q!,
        who,
      });
  }
  const citing: string[] = [];
  const open = (q: Q) =>
    svc.db
      .prepare<[string], { point_state: string | null }>(
        'SELECT p.state AS point_state FROM questions q LEFT JOIN points p ON p.id = q.point_id WHERE q.uid = ?',
      )
      .get(q.uid)!;
  const stateOf = (q: Q) =>
    svc.db.prepare<[string], { state: string }>('SELECT state FROM questions WHERE uid = ?').get(q.uid)!
      .state;
  for (let step = 0; step < 60; step++) {
    const q = pick(qs);
    const r = rnd();
    if (r < 0.2 && stateOf(q) === 'open') {
      const settles = q.point !== undefined && open(q).point_state === 'open' && chance(0.5);
      q.answer = svc.answerQuestion(WIKI, q.uid, {
        answer: `So it is (${step}).`,
        ...(settles ? { settles: true } : {}),
        ...(chance(0.2) ? { ruling: { summary: `Ruled (${step})` } } : {}),
      }).revision;
    } else if (r < 0.75) {
      // A citation, of an answer given or not yet, by a revision on the question's own person or another's.
      const who = chance(0.75) ? q.who : pick(people);
      const how = int(0, 4);
      const ops: Record<string, unknown>[] =
        how === 0
          ? [rename(who)]
          : how === 1
            ? [rename(who, `As answered (${q.uid}).`)]
            : how === 2
              ? [rename(who), { op: 'record_point', entity: who, text: `Raised again in ${q.uid}.` }]
              : how === 3 && q.point && open(q).point_state === 'open'
                ? [{ op: 'settle_point', point: q.point, settlement: `The owner answered ${q.uid}.` }]
                : [rename(who, 'no citation')];
      const summary = how === 0 ? `Carried out ${q.uid}` : chance(0.1) ? `Also ${q.uid}x` : 'An edit';
      citing.push(svc.edit(WIKI, { ...AGENT, summary }, ops).revision);
    } else if (r < 0.85 && citing.length) {
      // A citation reverted (once only, and never a revert itself).
      const c = citing.splice(int(0, citing.length - 1), 1)[0]!;
      try {
        svc.revert(WIKI, c, { author: 'owner' });
      } catch {
        // Refused (a later revision changed the same record): left as it is.
      }
    } else if (r < 0.9 && q.answer && stateOf(q) === 'answered') {
      // The answer reverted: the question opens again, and a new answer is a new one to carry out.
      try {
        svc.revert(WIKI, q.answer, { author: 'owner' });
        q.answer = undefined;
      } catch {
        // Refused: left as it is.
      }
    } else if (r < 0.95 && stateOf(q) === 'answered') {
      try {
        svc.markAnswer(WIKI, q.uid, {
          answerVersion: svc.questions(WIKI, { state: 'answered', uid: q.uid }).questions[0]!.answerVersion!,
          outcome: 'nothing_to_change',
          reason: 'Canon said so.',
          author: AGENT.author,
        });
      } catch {
        // Already recorded.
      }
    } else svc.edit(WIKI, AGENT, [rename(pick(people))]);
  }
  return svc;
}

describe('the answers cited, in one pass', () => {
  it('gives exactly what the first version gave, on generated worlds', () => {
    let pairs = 0;
    let answers = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const svc = generated(seed);
      const { now, first } = both(svc);
      expect(now, `seed ${seed}`).toEqual(first);
      answers += now.length;
      pairs += now.reduce((n, c) => n + c.revisions.length, 0);
      svc.close();
    }
    // The worlds exercised it: answers cited, some more than once.
    expect(answers).toBeGreaterThan(20);
    expect(pairs).toBeGreaterThan(answers);
  });

  it('each case, by itself: what cites an answer and what does not', () => {
    const svc = freshWiki(41);
    const made = svc.edit(WIKI, AGENT, [
      { op: 'create_entity', ref: '$a', type: 'character', name: 'Ama' },
      { op: 'create_entity', ref: '$b', type: 'character', name: 'Bede' },
      { op: 'record_point', ref: '$p3', entity: '$a', text: 'Born in spring or autumn?' },
      { op: 'record_point', ref: '$p5', entity: '$b', text: 'Eldest or youngest?' },
      { op: 'open_question', ref: '$q1', text: 'Summary?', items: ['$a'] },
      { op: 'open_question', ref: '$q2', text: 'Note?', items: ['$a'] },
      { op: 'open_question', ref: '$q3', text: 'Settlement?', point: '$p3' },
      { op: 'open_question', ref: '$q4', text: 'Reverted?', items: ['$b'] },
      { op: 'open_question', ref: '$q5', text: 'Only its own?', point: '$p5' },
      { op: 'open_question', ref: '$q6', text: 'Before?', items: ['$b'] },
      { op: 'open_question', ref: '$q7', text: 'Elsewhere?', items: ['$b'] },
    ]).refs as Record<string, string>;
    const name = (who: string, text: string, note?: string) => ({
      op: 'set_fact',
      subject: who,
      property: 'name',
      value: { text },
      ...(note ? { note } : {}),
    });
    // q6 is cited before it is answered.
    svc.edit(WIKI, { ...AGENT, summary: `Ahead of ${made.$q6}` }, [name(made.$b!, 'Bede the Early')]);
    for (const q of ['$q1', '$q2', '$q3', '$q4', '$q6', '$q7'])
      svc.answerQuestion(WIKI, made[q]!, { answer: 'Yes.' });
    // q5's answer settles its point: its own revision names it (“Answered q_…”) and settles it, and cites nothing.
    svc.answerQuestion(WIKI, made.$q5!, { answer: 'The eldest.', settles: true });
    const r1 = svc.edit(WIKI, { ...AGENT, summary: `Carried out ${made.$q1}` }, [
      name(made.$a!, 'Ama of the Spring'),
    ]);
    const r2 = svc.edit(WIKI, AGENT, [name(made.$a!, 'Ama Spring', `As answered (${made.$q2}).`)]);
    const r3 = svc.edit(WIKI, AGENT, [
      { op: 'settle_point', point: made.$p3!, settlement: `Spring, as ${made.$q3} answered.` },
    ]);
    const r4 = svc.edit(WIKI, { ...AGENT, summary: `Carried out ${made.$q4}` }, [
      name(made.$b!, 'Bede the Elder'),
    ]);
    svc.revert(WIKI, r4.revision, { author: 'owner' });
    // q7 is named by a revision on Ama only: not one of its items.
    svc.edit(WIKI, { ...AGENT, summary: `See ${made.$q7}` }, [name(made.$a!, 'Ama')]);
    const { now, first } = both(svc);
    expect(now).toEqual(first);
    const rev = (uid: string) =>
      svc.db.prepare<[string], { id: number }>('SELECT id FROM revisions WHERE uid = ?').get(uid)!.id;
    expect(now.map((c) => [svc.store.uidOf('question', c.question.id), c.revisions])).toEqual([
      [made.$q1, [rev(r1.revision)]],
      [made.$q2, [rev(r2.revision)]],
      [made.$q3, [rev(r3.revision)]],
    ]);
    // Every other answer is still to carry out once the pass would record these.
    const toDo = svc.db
      .prepare<[], { n: number }>(`SELECT COUNT(*) AS n FROM questions q WHERE ${TO_CARRY_OUT}`)
      .get()!.n;
    expect(toDo).toBe(7);
    svc.close();
  });

  it('finds a uid as instr does: anywhere in the text, quoted only where asked', () => {
    const s = uidScanner(['q_aaaa', 'q_aaaab', 'q_zz']);
    const found = (t: string) => {
      const out = new Set<string>();
      s.into(t, out);
      return [...out].sort();
    };
    expect(found('see q_aaaab, and xq_zz.')).toEqual(['q_aaaa', 'q_aaaab', 'q_zz']);
    expect(found('q_aaa and q_z')).toEqual([]);
    expect([...s.quoted('{"question":"q_aaaa","x":"q_zz!"}')]).toEqual(['q_aaaa']);
  });
});
