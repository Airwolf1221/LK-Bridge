/**
 * TOOL-6: the same question isn't asked twice. A new open question with the same words (ignoring case, spacing and
 * punctuation) about the same pages as an open question is refused, naming that question. One the owner has already
 * answered is refused with the answer, unless the new question says what has changed since in its context (a context
 * that is not the earlier question's).
 */
import { NOT_WITHDRAWN } from './question-state.js';
import type { WikiStore } from './store.js';
import { WikiError } from './store.js';

/**
 * SQL: the pages a question (`@q`) is about, as the `question_entities` view gives them (written out, because the
 * migrations before 0040 that open questions have no view): its pages, the pages of its facts, documents and passages,
 * and its point's page and the subjects of the point's facts. Ordered by id, each once.
 */
export const QUESTION_PAGES = `SELECT e FROM (
     SELECT item_id AS e FROM question_items WHERE question_id = @q AND item_kind = 'entity'
     UNION SELECT f.subject_id FROM question_items i JOIN facts f ON f.id = i.item_id
       WHERE i.question_id = @q AND i.item_kind = 'fact'
     UNION SELECT d.entity_id FROM question_items i JOIN documents d ON d.id = i.item_id
       WHERE i.question_id = @q AND i.item_kind = 'document'
     UNION SELECT d.entity_id FROM question_items i JOIN blocks b ON b.id = i.item_id
       JOIN documents d ON d.id = b.document_id WHERE i.question_id = @q AND i.item_kind = 'block'
     UNION SELECT p.entity_id FROM questions q JOIN points p ON p.id = q.point_id WHERE q.id = @q
     UNION SELECT f.subject_id FROM questions q JOIN facts f ON f.point_id = q.point_id
       WHERE q.id = @q AND f.deleted = 0)
   ORDER BY e`;

/** A question's words for comparison: lower case, punctuation and symbols gone, spacing collapsed. */
export function questionWords(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\p{S}]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

/** Throws when the just-opened question `id` repeats an open or answered one (the revision then fails as a whole). */
export function refuseRepeat(db: WikiStore['db'], wikiId: number, id: number): void {
  const asked = db
    .prepare<[number], { text: string; details: string }>('SELECT text, details FROM questions WHERE id = ?')
    .get(id);
  if (!asked) return;
  const words = questionWords(asked.text);
  const pagesOf = db.prepare<{ q: number }, { e: number }>(QUESTION_PAGES);
  const pages = JSON.stringify(pagesOf.all({ q: id }).map((r) => r.e));
  const contextOf = (details: string) => {
    const d = JSON.parse(details) as { context?: unknown };
    return typeof d.context === 'string' ? questionWords(d.context) : '';
  };
  const candidates = db
    .prepare<
      [number, number],
      { id: number; uid: string; text: string; state: string; answer: string | null; details: string }
    >(
      `SELECT q.id, q.uid, q.text, q.state, q.answer, q.details FROM questions q
        WHERE q.wiki_id = ? AND q.id <> ? AND q.kind = 'open' AND q.became_point IS NULL AND ${NOT_WITHDRAWN}
        ORDER BY q.state = 'open' DESC, q.id DESC`,
    )
    .all(wikiId, id);
  for (const q of candidates) {
    if (questionWords(q.text) !== words) continue;
    if (JSON.stringify(pagesOf.all({ q: q.id }).map((r) => r.e)) !== pages) continue;
    if (q.state === 'open')
      throw new WikiError(
        'CONFLICT',
        `The same question about the same pages is already open: ${q.uid}. Wait for the owner's answer there.`,
        { question: q.uid, state: 'open' },
      );
    const context = contextOf(asked.details);
    if (!context || context === contextOf(q.details))
      throw new WikiError(
        'CONFLICT',
        `The owner has already answered this question (${q.uid}): “${q.answer ?? ''}”. To ask again, say in context what has changed since.`,
        { question: q.uid, state: q.state, answer: q.answer },
      );
  }
}
