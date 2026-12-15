/**
 * W4d.1 (ADR 0128, item 2; BR-019): a contest is recalculated from its facts. A contest records competing claims about
 * one subject and property (design 2D): it stays open only while at least two of its facts still stand (not retracted)
 * and compete, holding different values over some common time. Once that is no longer so, because a claim was
 * retracted, changed to agree, or moved to another time, the contest is settled and the survivor is judged as written.
 *
 * Settling here never reopens: a contest the owner settled stays settled. A revision that settles one records it as a
 * side effect, so reverting that revision opens it again.
 */
import type { Db } from '../db/open.js';

interface Member {
  readonly value_kind: string;
  readonly value_text: string | null;
  readonly value_entity: number | null;
  readonly value_number: number | null;
  readonly value_date: string | null;
  readonly start_lo: number;
  readonly end_hi: number;
}

const valueKey = (f: Member) =>
  `${f.value_kind}|${f.value_text ?? ''}|${f.value_entity ?? ''}|${f.value_number ?? ''}|${f.value_date ?? ''}`;

/** Whether a contest's standing facts still compete: two of them, with different values, over some common time. */
export function stillCompeting(db: Db, contestId: number): boolean {
  const live = db
    .prepare<[number], Member>(
      'SELECT value_kind, value_text, value_entity, value_number, value_date, start_lo, end_hi FROM facts WHERE contest_id = ? AND deleted = 0',
    )
    .all(contestId);
  for (let i = 0; i < live.length; i++)
    for (let j = i + 1; j < live.length; j++) {
      const a = live[i]!;
      const b = live[j]!;
      if (valueKey(a) === valueKey(b)) continue;
      if (a.start_lo < b.end_hi && b.start_lo < a.end_hi) return true;
    }
  return false;
}

/** The open contests, of one wiki or of every wiki in the file. */
export function openContests(db: Db, wikiId?: number): { id: number; uid: string }[] {
  return wikiId === undefined
    ? db.prepare<[], { id: number; uid: string }>("SELECT id, uid FROM contests WHERE state = 'open'").all()
    : db
        .prepare<[number], { id: number; uid: string }>(
          "SELECT id, uid FROM contests WHERE state = 'open' AND wiki_id = ?",
        )
        .all(wikiId);
}

/**
 * The one-off pass at start (item 2): every open contest recalculated; those whose facts no longer compete are settled.
 * Idempotent: once current it settles nothing.
 */
export function recalculateContests(db: Db): { checked: number; settled: string[] } {
  const open = openContests(db);
  const settled: string[] = [];
  db.transaction(() => {
    const settle = db.prepare("UPDATE contests SET state = 'settled' WHERE id = ?");
    for (const c of open)
      if (!stillCompeting(db, c.id)) {
        settle.run(c.id);
        settled.push(c.uid);
      }
  })();
  return { checked: open.length, settled };
}
