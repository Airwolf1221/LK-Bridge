/**
 * v3 F14 (ADR 0084, Part B): the audits' `chronology_prose` category. A pure function of its context: the chronology
 * prose service (src/chronology/prose.ts) computes the findings from the full-text index and the active migration map,
 * free, and hands them in; this converts them, as `checks/consistency.ts` does. Each finding is keyed on its page, its
 * document (or sidebar field) and block, the normalised mention and its occurrence index (D5), so a re-run never
 * duplicates, a fixed mention goes "gone" at the next run, and an acknowledgement sticks by the store's own rules.
 */
import type { AuditContext } from '../context.js';
import type { FindingDraft } from '../types.js';

export function chronologyProseCheck(ctx: AuditContext): FindingDraft[] {
  return (ctx.chronologyProse ?? []).map((i) => ({
    code: i.code,
    key: i.key,
    pageId: i.pageId,
    documentId: i.unit.documentId,
    blockId: i.unit.blockId,
    message: i.message,
    evidence: i.evidence,
    fix:
      (i.code === 'chronology_prose_kcy' || i.code === 'chronology_prose_old_date') && i.to !== null
        ? {
            kind: 'chronology_prose',
            args: {
              pageId: i.pageId,
              documentId: i.unit.documentId,
              blockId: i.unit.blockId,
              field: i.unit.field,
              from: i.text,
              to: i.to,
              occurrence: i.occurrence,
            },
            summary: `Replace “${i.text}” with “${i.to}” (every open fixable mention of the page in one job)`,
          }
        : null,
  }));
}
