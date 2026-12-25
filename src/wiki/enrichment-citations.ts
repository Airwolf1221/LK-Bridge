/**
 * TOOL-5 (brief #338, ADR 0160 amendment of 24 December 2026): the revisions that past enrichment records cite are
 * enrichment, as `record` now marks them. Once, at start-up, the citations already stored are marked too, on the
 * same checks `record` makes; the start-up rebuild of the due state that follows puts the checks they raised right.
 */
import { citationTouchesPage, markEnrichment } from './enrichment.js';
import type { Upgrade } from './upgrades.js';

export const ENRICHMENT_CITATIONS_MARKED: Upgrade = {
  name: 'enrichment-citations-marked',
  words:
    'marked the revisions past enrichment records cite as enrichment, so they raise no checks (TOOL-5); the rebuild after it logs openChecks',
  run(svc) {
    const { db } = svc;
    const counts = {
      records: 0,
      cited: 0,
      alreadyMarked: 0,
      marked: 0,
      refused: 0,
      openChecksBefore: db
        .prepare<[], { n: number }>('SELECT coalesce(sum(check_count),0) n FROM enrichment_due')
        .get()!.n,
    };
    // Inferred records (from before tracking began) have no handout and cite nothing of their own: skipped.
    const records = db
      .prepare<
        [],
        { entity: number; revisions: string; seq: number; principal: string | null; wiki: number }
      >(
        `SELECT a.entity_id entity,a.revisions,h.application_seq seq,h.principal_id principal,e.wiki_id wiki
         FROM enrichments a JOIN enrichment_handed h ON h.token=a.handout_token JOIN entities e ON e.id=a.entity_id
         WHERE a.inferred=0 AND a.revisions<>'[]' ORDER BY a.id`,
      )
      .all();
    const revision = db.prepare<
      [number, string],
      {
        id: number;
        seq: number | null;
        creator: string | null;
        mixed: number;
        marked: number;
      }
    >(
      `SELECT r.id,r.application_seq seq,r.creator_principal creator,r.mixed_authorship mixed,
         (EXISTS (SELECT 1 FROM enrichment_runs WHERE id=r.workstream_id)
           OR EXISTS (SELECT 1 FROM enrichment_fixes WHERE id=r.id)) marked
       FROM revisions r WHERE r.wiki_id=? AND r.uid=?`,
    );
    const mark = new Set<number>();
    for (const a of records) {
      counts.records++;
      for (const uid of JSON.parse(a.revisions) as string[]) {
        counts.cited++;
        const r = revision.get(a.wiki, uid);
        if (r?.marked || (r && mark.has(r.id))) {
          counts.alreadyMarked++;
          continue;
        }
        // The checks record makes: the holder's own, unmixed, applied after handout, and touching the page.
        if (
          !r ||
          !a.principal ||
          r.creator !== a.principal ||
          r.mixed ||
          r.seq === null ||
          r.seq <= a.seq ||
          !citationTouchesPage(svc, a.entity, r.id, r.seq)
        ) {
          counts.refused++;
          continue;
        }
        mark.add(r.id);
      }
    }
    counts.marked = markEnrichment(svc, [...mark]);
    return counts;
  },
};
