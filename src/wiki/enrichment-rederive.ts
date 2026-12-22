/** ADR 0160, amendment of 21 December 2026 (#231). The 0047 conversion froze
 * every old connected reason as a check, untested: a legacy candidate passes
 * the derivation on its frozen citation alone (enrichment-changes.ts), so a
 * check survives even when every contributing revision is an enrichment
 * run's fact, link or participation addition, which the #231 rules say
 * creates no check. This once-only pass re-derives each open, unreserved
 * check from its contributing revisions under the current rules, using the
 * derivation's own journal classification (meaningful): a check is kept
 * only if at least one contributing revision would create it now. The rest
 * are closed as superseded by the #231 rules - never as consistent - in one
 * revertible revision per wiki: each closing is a resolved check hold whose
 * baseline covers exactly the revisions examined, recorded by the revision
 * journal, so a Revert restores the checks and a later genuine resolution
 * of the pair is untouched. Reserved checks (a live, unexpired hold) and
 * already resolved checks are left alone. */
import { meaningful, MentionChecker } from './enrichment-changes.js';
import type { Check } from './enrichment-types.js';
import type { SupersededCheck } from './revisions.js';
import type { Upgrade } from './upgrades.js';

/** Where a check's deciding revision came from. The first four are the
 * sources that can keep a check under the current rules; enrichmentFacts
 * never can, and carries the closed population so the split sums. */
type Source = 'owner' | 'ordinary' | 'answers' | 'enrichmentProse' | 'enrichmentFacts';
const SOURCES: readonly Source[] = ['owner', 'ordinary', 'answers', 'enrichmentProse', 'enrichmentFacts'];
const SOURCE_KEY: Record<Source, string> = {
  owner: 'Owner',
  ordinary: 'Ordinary',
  answers: 'Answers',
  enrichmentProse: 'EnrichmentProse',
  enrichmentFacts: 'EnrichmentFacts',
};

interface Contributing {
  id: number;
  uid: string;
  author: string;
  seq: number;
  enrichment: number;
  answer: number;
}

export const ENRICHMENT_CHECKS_REDERIVED: Upgrade = {
  name: 'enrichment-checks-231',
  words:
    're-derived the converted enrichment checks under the #231 rules and closed those no revision would now create, as superseded',
  run(svc) {
    const counts: Record<string, number | string[]> = {
      checked: 0,
      kept: 0,
      closed: 0,
      reserved: 0,
      unexamined: 0,
    };
    for (const s of SOURCES)
      for (const fate of ['checked', 'kept', 'closed'] as const) counts[fate + SOURCE_KEY[s]] = 0;
    const bump = (key: string) => (counts[key] = (counts[key] as number) + 1);
    const revisions: string[] = [];
    const now = svc.store.now();
    for (const w of svc.db
      .prepare<[], { id: number; slug: string }>('SELECT id,slug FROM wikis ORDER BY id')
      .all()) {
      const stored = svc.db
        .prepare<[number], { entity_id: number; checks: string }>(
          'SELECT entity_id,checks FROM enrichment_due WHERE wiki_id=? AND check_count>0 ORDER BY entity_id',
        )
        .all(w.id);
      if (!stored.length) continue;
      const held = svc.db.prepare<[number, number, number], { one: number }>(
        `SELECT 1 one FROM enrichment_check_holds
         WHERE entity_id=? AND neighbour=? AND resolved_at IS NULL AND expires>?`,
      );
      const open: { entity: number; check: Check }[] = [];
      for (const row of stored)
        for (const check of JSON.parse(row.checks) as Check[]) {
          if (held.get(row.entity_id, check.neighbour, now)) {
            bump('reserved');
            continue;
          }
          open.push({ entity: row.entity_id, check });
        }
      if (!open.length) continue;
      // One journal reading for every contributing revision in this wiki.
      const uids = [...new Set(open.flatMap((o) => o.check.revisions))];
      const byUid = new Map(
        svc.db
          .prepare<[string], Contributing>(
            `SELECT r.id,r.uid,r.author,r.application_seq seq,
               (EXISTS (SELECT 1 FROM enrichment_runs WHERE id=r.workstream_id)
                 OR EXISTS (SELECT 1 FROM enrichment_fixes WHERE id=r.id)) enrichment,
               EXISTS (SELECT 1 FROM answer_outcome_revisions WHERE revision_id=r.id) answer
             FROM revisions r WHERE r.uid IN (SELECT value FROM json_each(?))`,
          )
          .all(JSON.stringify(uids))
          .map((r) => [r.uid, r]),
      );
      const { connected, prose } = meaningful(
        svc,
        [...byUid.values()].map((r) => r.id),
      );
      const closings: SupersededCheck[] = [];
      for (const { entity, check } of open) {
        const contributing = check.revisions
          .map((uid) => byUid.get(uid))
          .filter((r): r is Contributing => r !== undefined)
          .sort((a, b) => a.seq - b.seq);
        if (!contributing.length) {
          // Nothing left to examine (its revisions are gone): leave it alone
          // rather than close a check this pass cannot account for.
          bump('unexamined');
          continue;
        }
        const key = (r: Contributing) => r.id + ':' + check.neighbour;
        const qualifies = (r: Contributing) => (r.enrichment ? prose.has(key(r)) : connected.has(key(r)));
        const source = (r: Contributing): Source =>
          r.answer
            ? 'answers'
            : r.enrichment
              ? prose.has(key(r))
                ? 'enrichmentProse'
                : 'enrichmentFacts'
              : r.author === 'owner'
                ? 'owner'
                : 'ordinary';
        // A kept check is attributed to the source of its latest qualifying
        // revision (the change a checker would compare last); a closed one
        // to the source of its latest contributing revision.
        const keeping = contributing.filter(qualifies).at(-1);
        const decider = keeping ?? contributing.at(-1)!;
        const from = SOURCE_KEY[source(decider)];
        bump('checked');
        bump('checked' + from);
        if (keeping) {
          bump('kept');
          bump('kept' + from);
          continue;
        }
        bump('closed');
        bump('closed' + from);
        closings.push({
          token: svc.store.uid('en'),
          entity,
          neighbour: check.neighbour,
          seq: contributing.at(-1)!.seq,
        });
      }
      if (closings.length)
        revisions.push(
          svc.revisions.repair(
            w.id,
            ENRICHMENT_CHECKS_REDERIVED.name,
            `Re-derived the converted enrichment checks under the #231 rules and closed ${closings.length} ` +
              `that no contributing revision would now create, as superseded by the #231 rules.`,
            { supersededChecks: closings },
          ),
        );
    }
    counts.revisions = revisions;
    return counts;
  },
};

/** ADR 0160, amendment of 21 December 2026 (real changes). The owner narrowed
 * checks again after #232: a check survives only for a real change to a
 * passage about the checked page. The owner's own edits keep the #231 rule
 * (any meaningful neighbour change); an ordinary chat or an answer carried
 * out keeps that rule for facts, links and participations, but a prose
 * change of theirs counts only when the block's words changed (link-only,
 * dash-only and design-history revisions change no words); an enrichment
 * run needs a word change and the changed block, before or after,
 * mentioning the checked page or one of its names. This once-only pass, after {@link ENRICHMENT_CHECKS_REDERIVED},
 * re-derives each open, unreserved check under those rules and closes the
 * rest as superseded by the 21 December rules, in one revertible revision
 * per wiki, exactly as the #231 pass did. It also carries the #232 review's
 * guard: a pair that already has a resolved check hold at or after its
 * latest contributing revision is skipped and counted as already resolved,
 * never also recorded as superseded. (The #231 pass has no such guard; it
 * trusts the stored rows, as its review recorded.) */
export const ENRICHMENT_CHECKS_REAL_CHANGES: Upgrade = {
  name: 'enrichment-checks-real-changes',
  words:
    're-derived the open enrichment checks under the 21 December rules (real changes to passages about the entity) and closed those no revision would now create, as superseded',
  run(svc) {
    const counts: Record<string, number | string[]> = {
      checked: 0,
      kept: 0,
      closed: 0,
      reserved: 0,
      unexamined: 0,
      alreadyResolved: 0,
    };
    for (const s of SOURCES)
      for (const fate of ['checked', 'kept', 'closed'] as const) counts[fate + SOURCE_KEY[s]] = 0;
    const bump = (key: string) => (counts[key] = (counts[key] as number) + 1);
    const revisions: string[] = [];
    const now = svc.store.now();
    const checker = new MentionChecker(svc);
    for (const w of svc.db
      .prepare<[], { id: number; slug: string }>('SELECT id,slug FROM wikis ORDER BY id')
      .all()) {
      const stored = svc.db
        .prepare<[number], { entity_id: number; checks: string }>(
          'SELECT entity_id,checks FROM enrichment_due WHERE wiki_id=? AND check_count>0 ORDER BY entity_id',
        )
        .all(w.id);
      if (!stored.length) continue;
      const held = svc.db.prepare<[number, number, number], { one: number }>(
        `SELECT 1 one FROM enrichment_check_holds
         WHERE entity_id=? AND neighbour=? AND resolved_at IS NULL AND expires>?`,
      );
      const resolved = svc.db.prepare<[number, number], { seq: number }>(
        `SELECT max(application_seq) seq FROM enrichment_check_holds
         WHERE entity_id=? AND neighbour=? AND resolved_at IS NOT NULL`,
      );
      const open: { entity: number; check: Check }[] = [];
      for (const row of stored)
        for (const check of JSON.parse(row.checks) as Check[]) {
          if (held.get(row.entity_id, check.neighbour, now)) {
            bump('reserved');
            continue;
          }
          open.push({ entity: row.entity_id, check });
        }
      if (!open.length) continue;
      const uids = [...new Set(open.flatMap((o) => o.check.revisions))];
      const byUid = new Map(
        svc.db
          .prepare<[string], Contributing>(
            `SELECT r.id,r.uid,r.author,r.application_seq seq,
               (EXISTS (SELECT 1 FROM enrichment_runs WHERE id=r.workstream_id)
                 OR EXISTS (SELECT 1 FROM enrichment_fixes WHERE id=r.id)) enrichment,
               EXISTS (SELECT 1 FROM answer_outcome_revisions WHERE revision_id=r.id) answer
             FROM revisions r WHERE r.uid IN (SELECT value FROM json_each(?))`,
          )
          .all(JSON.stringify(uids))
          .map((r) => [r.uid, r]),
      );
      const { connected, words, ordinaryChecks, mentions } = meaningful(
        svc,
        [...byUid.values()].map((r) => r.id),
      );
      const closings: SupersededCheck[] = [];
      for (const { entity, check } of open) {
        const contributing = check.revisions
          .map((uid) => byUid.get(uid))
          .filter((r): r is Contributing => r !== undefined)
          .sort((a, b) => a.seq - b.seq);
        if (!contributing.length) {
          bump('unexamined');
          continue;
        }
        // The guard: a resolution that landed just before a restart, whose
        // stored row had not yet been rebuilt away, is never also superseded.
        const settled = resolved.get(entity, check.neighbour);
        if (settled && settled.seq >= contributing.at(-1)!.seq) {
          bump('alreadyResolved');
          continue;
        }
        const key = (r: Contributing) => r.id + ':' + check.neighbour;
        const qualifies = (r: Contributing) => {
          if (r.answer) return ordinaryChecks.has(key(r));
          if (r.author === 'owner') return connected.has(key(r));
          if (r.enrichment) {
            const heldWords = mentions.get(key(r));
            return words.has(key(r)) && !!heldWords && checker.mentions(heldWords, entity);
          }
          return ordinaryChecks.has(key(r));
        };
        const source = (r: Contributing): Source =>
          r.answer
            ? 'answers'
            : r.author === 'owner'
              ? 'owner'
              : r.enrichment
                ? qualifies(r)
                  ? 'enrichmentProse'
                  : 'enrichmentFacts'
                : 'ordinary';
        const keeping = contributing.filter(qualifies).at(-1);
        const decider = keeping ?? contributing.at(-1)!;
        const from = SOURCE_KEY[source(decider)];
        bump('checked');
        bump('checked' + from);
        if (keeping) {
          bump('kept');
          bump('kept' + from);
          continue;
        }
        bump('closed');
        bump('closed' + from);
        closings.push({
          token: svc.store.uid('en'),
          entity,
          neighbour: check.neighbour,
          seq: contributing.at(-1)!.seq,
        });
      }
      if (closings.length)
        revisions.push(
          svc.revisions.repair(
            w.id,
            ENRICHMENT_CHECKS_REAL_CHANGES.name,
            `Re-derived the open enrichment checks under the 21 December rules and closed ${closings.length} ` +
              `that no contributing revision would now create, as superseded by the 21 December rules.`,
            { supersededChecks: closings },
          ),
        );
    }
    counts.revisions = revisions;
    return counts;
  },
};

/** ADR 0160, amendment of 22 December 2026 (FB-132). The owner abolished
 * checks from enrichment runs: an enrichment run (or a cited check fix, which
 * the derivation counts as one) raises no connected check at all, because
 * the 21 December test (the changed block mentions the checked page) was true
 * by construction for every worded enrichment edit. A page's own enrichment
 * and the checks raised by the owner's edits, ordinary chats and answers
 * carried out cover real changes. This once-only pass, after
 * {@link ENRICHMENT_CHECKS_REAL_CHANGES}, closes every open, unreserved check
 * whose contributing revisions are all enrichment runs, as superseded by the
 * 22 December rule, in one revertible revision per wiki, exactly as the
 * earlier passes did. A revision counts by the derivation's own precedence:
 * an answer carried out, or the owner's own edit, is that source even inside
 * an enrichment run. A check with any other contributing revision is kept
 * as stored: this pass does not re-test the other sources. It carries the
 * #233 guard (a pair resolved at or after its latest contributing revision is
 * counted as already resolved, never also superseded) and logs the same five
 * sources: a closed check's enrichment revision is `enrichmentProse` when it
 * changed the words of a block of the neighbour, and `enrichmentFacts`
 * otherwise (facts, links and participations). */
export const ENRICHMENT_RUN_CHECKS_CLOSED: Upgrade = {
  name: 'enrichment-run-checks-closed',
  words:
    'closed the open enrichment checks raised only by enrichment runs, as superseded by the 22 December rule (enrichment runs raise no connected checks)',
  run(svc) {
    const counts: Record<string, number | string[]> = {
      checked: 0,
      kept: 0,
      closed: 0,
      reserved: 0,
      unexamined: 0,
      alreadyResolved: 0,
    };
    for (const s of SOURCES)
      for (const fate of ['checked', 'kept', 'closed'] as const) counts[fate + SOURCE_KEY[s]] = 0;
    const bump = (key: string) => (counts[key] = (counts[key] as number) + 1);
    const revisions: string[] = [];
    const now = svc.store.now();
    for (const w of svc.db
      .prepare<[], { id: number; slug: string }>('SELECT id,slug FROM wikis ORDER BY id')
      .all()) {
      const stored = svc.db
        .prepare<[number], { entity_id: number; checks: string }>(
          'SELECT entity_id,checks FROM enrichment_due WHERE wiki_id=? AND check_count>0 ORDER BY entity_id',
        )
        .all(w.id);
      if (!stored.length) continue;
      const held = svc.db.prepare<[number, number, number], { one: number }>(
        `SELECT 1 one FROM enrichment_check_holds
         WHERE entity_id=? AND neighbour=? AND resolved_at IS NULL AND expires>?`,
      );
      const resolved = svc.db.prepare<[number, number], { seq: number }>(
        `SELECT max(application_seq) seq FROM enrichment_check_holds
         WHERE entity_id=? AND neighbour=? AND resolved_at IS NOT NULL`,
      );
      const open: { entity: number; check: Check }[] = [];
      for (const row of stored)
        for (const check of JSON.parse(row.checks) as Check[]) {
          if (held.get(row.entity_id, check.neighbour, now)) {
            bump('reserved');
            continue;
          }
          open.push({ entity: row.entity_id, check });
        }
      if (!open.length) continue;
      const uids = [...new Set(open.flatMap((o) => o.check.revisions))];
      const byUid = new Map(
        svc.db
          .prepare<[string], Contributing>(
            `SELECT r.id,r.uid,r.author,r.application_seq seq,
               (EXISTS (SELECT 1 FROM enrichment_runs WHERE id=r.workstream_id)
                 OR EXISTS (SELECT 1 FROM enrichment_fixes WHERE id=r.id)) enrichment,
               EXISTS (SELECT 1 FROM answer_outcome_revisions WHERE revision_id=r.id) answer
             FROM revisions r WHERE r.uid IN (SELECT value FROM json_each(?))`,
          )
          .all(JSON.stringify(uids))
          .map((r) => [r.uid, r]),
      );
      // Only the enrichment runs' revisions need reading, to split prose from facts.
      const { words } = meaningful(
        svc,
        [...byUid.values()].filter((r) => r.enrichment).map((r) => r.id),
      );
      const closings: SupersededCheck[] = [];
      for (const { entity, check } of open) {
        const contributing = check.revisions
          .map((uid) => byUid.get(uid))
          .filter((r): r is Contributing => r !== undefined)
          .sort((a, b) => a.seq - b.seq);
        if (!contributing.length) {
          bump('unexamined');
          continue;
        }
        const settled = resolved.get(entity, check.neighbour);
        if (settled && settled.seq >= contributing.at(-1)!.seq) {
          bump('alreadyResolved');
          continue;
        }
        // The derivation's precedence: an answer, then the owner, then a run.
        const isRun = (r: Contributing) => !!r.enrichment && !r.answer && r.author !== 'owner';
        const source = (r: Contributing): Source =>
          r.answer
            ? 'answers'
            : r.author === 'owner'
              ? 'owner'
              : r.enrichment
                ? words.has(r.id + ':' + check.neighbour)
                  ? 'enrichmentProse'
                  : 'enrichmentFacts'
                : 'ordinary';
        // A kept check is attributed to its latest revision from another
        // source; a closed one to its latest contributing revision (a run's).
        const keeping = contributing.filter((r) => !isRun(r)).at(-1);
        const decider = keeping ?? contributing.at(-1)!;
        const from = SOURCE_KEY[source(decider)];
        bump('checked');
        bump('checked' + from);
        if (keeping) {
          bump('kept');
          bump('kept' + from);
          continue;
        }
        bump('closed');
        bump('closed' + from);
        closings.push({
          token: svc.store.uid('en'),
          entity,
          neighbour: check.neighbour,
          seq: contributing.at(-1)!.seq,
        });
      }
      if (closings.length)
        revisions.push(
          svc.revisions.repair(
            w.id,
            ENRICHMENT_RUN_CHECKS_CLOSED.name,
            `Closed ${closings.length} open enrichment checks raised only by enrichment runs, ` +
              `as superseded by the 22 December rule: enrichment runs raise no connected checks.`,
            { supersededChecks: closings },
          ),
        );
    }
    counts.revisions = revisions;
    return counts;
  },
};
