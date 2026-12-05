/**
 * I1 (ADR 0094, Part 1): the audits' `retired_descriptions` category. A pure function of its context: the
 * inconsistencies service reads the owner's retired descriptions against the full-text index (every sentence governed
 * by the subject, arkona_consistency's attribution), free, and hands the findings in; this converts them, as
 * `checks/consistency.ts` does. Each finding is keyed on its declaration, its passage (page, place and sentence) and its
 * term, so a re-run never duplicates and an edited sentence goes "gone" at the next run. Report only: the fix, and
 * "Intentional", are the owner's, on the Inconsistencies page.
 */
import type { AuditContext } from '../context.js';
import type { FindingDraft } from '../types.js';

export function retiredDescriptionCheck(ctx: AuditContext): FindingDraft[] {
  return (ctx.retiredDescriptions ?? []).map((i) => ({
    code: i.code,
    key: i.key,
    pageId: i.pageId,
    documentId: i.documentId,
    blockId: i.blockId,
    message: i.message,
    evidence: i.evidence,
  }));
}
