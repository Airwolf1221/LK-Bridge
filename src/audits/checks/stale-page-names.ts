/**
 * I1.4 (ADR 0103, part 6): `stale_page_name`: page text citing another page by a title it no longer has (Dar
 * al-Khuld citing "Azar-Shahr - Founding Polity & Succession Reform"). A pure function of its context: the
 * inconsistencies service finds them from the rename history, the tree and the full-text index (free) and hands them in;
 * this converts them. Each finding is keyed on its page, its block or field, the old title and which of its matches it is,
 * so a re-run never duplicates and a corrected citation goes "gone" at the next run. Its Fix puts the current title in
 * its place (`page_name`: one job per page).
 */
import type { AuditContext } from '../context.js';
import type { FindingDraft } from '../types.js';

export function stalePageNameCheck(ctx: AuditContext): FindingDraft[] {
  return (ctx.stalePageNames ?? []).map((i) => ({
    code: i.code,
    key: i.key,
    pageId: i.pageId,
    documentId: i.documentId,
    blockId: i.blockId,
    message: i.message,
    evidence: i.evidence,
    fix: {
      kind: 'page_name',
      args: {
        pageId: i.pageId,
        documentId: i.documentId,
        blockId: i.blockId,
        field: i.field,
        from: i.from,
        to: i.to,
        occurrence: i.occurrence,
      },
      summary: `Replace “${i.from}” with “${i.to}” (every stale title citation of the page in one job)`,
    },
  }));
}
