/**
 * W4d.1 (ADR 0128): the upgrades, run once each at start. An upgrade is a change to stored data that needs the
 * calendar or the store's writers, so it cannot be plain SQL in a migration. Each runs in a transaction, at most once
 * per wiki file, and is recorded in `wiki_upgrades` (migration 0018) by name with what it did, in counts. Nothing here
 * needs a re-import: each carries the live data forward.
 */
import { DateProblem, rangeOf, type DateSpec } from './dates.js';
import { recalculateContests } from './contests.js';
import type { FindingRow } from './checks/findings.js';
import { recheckFindings, resolveDuplicateFindings } from './checks/recheck.js';
import { yearDate } from './import/dates.js';
import { VESSEL } from './import/mapping.js';
import { PRONOUNS_FIELD } from './pronouns.js';
import { carryLkOutfits, convertTextOutfits, type LkOutfitSource } from './outfits.js';
import type { WikiService } from './service.js';
import { rmSync, statSync } from 'node:fs';

/** What an upgrade may count or list (a list: what it could not do, line by line). */
export type UpgradeCounts = Record<string, number | readonly string[]>;

/**
 * W5a (ADR 0133): what an upgrade may read beyond the wiki: the bridge's database (read only), for one carrying
 * LegendKeeper-era records over. An upgrade that needs it waits, unrecorded, for a start that has it.
 */
export interface UpgradeContext {
  readonly bridge?: LkOutfitSource;
  /** W4f (ADR 0135): where W3a's trial wiki lived (its file, with -wal and -shm), for the pass that deletes it. */
  readonly trialPath?: string;
}

export interface Upgrade {
  readonly name: string;
  /** What it does, in a sentence (logged beside its counts). */
  readonly words: string;
  /** W5a: it needs the bridge's database (it waits for a start that has it). */
  readonly needs?: 'bridge';
  run(svc: WikiService, ctx: UpgradeContext): UpgradeCounts;
}

export interface UpgradeReport {
  readonly name: string;
  readonly words: string;
  readonly counts: UpgradeCounts;
}

/** The import's own author (src/wiki/revisions.ts, UNCHECKED_AUTHOR). */
const IMPORTER = 'importer';

/**
 * W4d.1 (ADR 0128, item 1): the import stored each LegendKeeper timeline event with an end (“4A 107 – 113”) as a
 * bounded date, which says it happened at SOME moment between them, so a war read “possibly” in its own middle. It
 * lasted: a span. Converted: the `date` facts of the import's timeline events (`import_keys` `event:…`) whose value is
 * still the import's (last written by an import revision) and bounded. Left alone: bounded dates from anywhere else
 * (an agent's or the owner's, a chronology table row's, a life date's), and a year-only event the import clipped to its
 * Age (“4A 1” where the Fourth Age begins partway through the year: one moment within the Age's part of that year). The
 * positions do not change (a span covers the same moments); one revision by the import makes the change, revertible.
 */
export const SPANS_FROM_TIMELINE_RANGES: Upgrade = {
  name: 'w4d1-spans-from-timeline-ranges',
  words: 'the import’s LegendKeeper timeline ranges became spans (lasting from–to), not bounded dates',
  run(svc) {
    const counts = { wikis: 0, examined: 0, converted: 0, ageYears: 0, notImports: 0, unreadable: 0 };
    for (const w of svc.db.prepare<[], { id: number; slug: string }>('SELECT id, slug FROM wikis').all()) {
      const rows = svc.db
        .prepare<[number], { uid: string; value_date: string; author: string | null }>(
          `SELECT f.uid, f.value_date, r.author FROM import_keys k
             JOIN entities e ON e.uid = k.item_uid AND e.deleted = 0
             JOIN facts f ON f.subject_id = e.id AND f.property = 'date' AND f.deleted = 0 AND f.value_kind = 'date'
             LEFT JOIN revisions r ON r.id = f.updated_rev
            WHERE k.wiki_id = ? AND k.item_kind = 'entity' AND k.key LIKE 'subject:event:%'
              AND json_extract(f.value_date, '$.kind') = 'bounded'
            ORDER BY f.id`,
        )
        .all(w.id);
      if (!rows.length) continue;
      counts.wikis++;
      const cal = svc.store.calendar(w.id);
      const ops: unknown[] = [];
      for (const r of rows) {
        counts.examined++;
        if (r.author !== IMPORTER) {
          counts.notImports++;
          continue;
        }
        const d = JSON.parse(r.value_date) as Extract<DateSpec, { kind: 'bounded' }>;
        try {
          const lo = rangeOf(cal, d.from, () => null).lo;
          if (JSON.stringify(yearDate(cal, lo)) === JSON.stringify(d)) {
            counts.ageYears++;
            continue;
          }
        } catch (e) {
          if (!(e instanceof DateProblem)) throw e;
          counts.unreadable++;
          continue;
        }
        ops.push({ op: 'set_fact', fact: r.uid, value: { date: { kind: 'span', from: d.from, to: d.to } } });
      }
      if (!ops.length) continue;
      svc.edit(
        w.slug,
        {
          author: IMPORTER,
          tool: 'import',
          summary: `LegendKeeper timeline ranges are spans, lasting from–to (W4d.1, ADR 0128): ${ops.length} event date${ops.length === 1 ? '' : 's'}`,
        },
        ops,
      );
      counts.converted += ops.length;
    }
    return counts;
  },
};

/**
 * W4d.1 (ADR 0128, item 2; BR-019): every open contest recalculated once: those whose standing facts no longer compete
 * (a competing claim retracted before contests followed their facts) are settled.
 */
export const CONTESTS_RECALCULATED: Upgrade = {
  name: 'w4d1-contests-recalculated',
  words: 'open contests recalculated: those whose facts no longer compete were settled',
  run(svc) {
    const r = recalculateContests(svc.db);
    return { checked: r.checked, settled: r.settled.length };
  },
};

export const FOLLOW_FACTS_REASON =
  'Checked again once findings followed the facts they cite (W4d.1, ADR 0128): it no longer holds.';

/**
 * W4d.1 (ADR 0128, item 3; BR-020, BR-026): the open lifespan and deduction findings examined again by their checks
 * (those raised from a fact since retracted or changed no longer hold), and the prose findings citing a fact since
 * retracted; then duplicate open prose findings (the same claim on the same block) resolved but for the oldest.
 */
export const FINDINGS_FOLLOW_FACTS: Upgrade = {
  name: 'w4d1-findings-follow-facts',
  words: 'open findings checked again against the facts they cite, and duplicates resolved',
  run(svc) {
    const rows = svc.db
      .prepare<[], FindingRow>(
        "SELECT * FROM findings WHERE state = 'open' AND kind IN ('lifespan', 'deduction', 'prose') ORDER BY id",
      )
      .all();
    const retracted = svc.db.prepare<[string], { deleted: number }>(
      'SELECT deleted FROM facts WHERE uid = ?',
    );
    const citesRetracted = (r: FindingRow) =>
      [...r.details.matchAll(/"(f_[0-9a-hjkmnp-tv-z]{16})"/g)].some(
        (m) => retracted.get(m[1]!)?.deleted === 1,
      );
    const chosen = rows.filter((r) => r.kind !== 'prose' || citesRetracted(r));
    const r = recheckFindings(svc.store, chosen, FOLLOW_FACTS_REASON);
    const d = resolveDuplicateFindings(svc.store);
    return {
      checked: r.checked,
      resolved: r.resolved.length,
      lifespanResolved: r.resolved.filter((x) => x.kind === 'lifespan').length,
      duplicatesResolved: d.resolved,
    };
  },
};

export const OWNERS_RULE_REASON =
  'Checked again under the owner’s rule for the prose check (W4d.2, ADR 0129): the claim is not a clear one, so it no longer holds.';

/**
 * W4d.2 (ADR 0129, item 8): the open prose findings (race, culture, life state, a name at a date) checked again under
 * the owner's rule of 15 December 2026; those it no longer finds are resolved, never dismissed.
 */
export const PROSE_OWNERS_RULE: Upgrade = {
  name: 'w4d2-prose-owners-rule',
  words: 'open prose findings checked again under the owner’s rule (clear claims only)',
  run(svc) {
    const rows = svc.db
      .prepare<[], FindingRow>("SELECT * FROM findings WHERE state = 'open' AND kind = 'prose' ORDER BY id")
      .all();
    const r = recheckFindings(svc.store, rows, OWNERS_RULE_REASON);
    const kindOf = (f: FindingRow) =>
      (JSON.parse(f.details) as { property?: string }).property ??
      (f.key.includes(':name:') ? 'name' : 'other');
    const by = (k: string) => r.resolved.filter((f) => kindOf(f) === k).length;
    return {
      checked: r.checked,
      resolved: r.resolved.length,
      race: by('species'),
      culture: by('culture'),
      lifeState: by('life_state'),
      name: by('name'),
    };
  },
};

export const NAMES_RULE_REASON =
  'Not a name under the recogniser of W4d.2 (ADR 0129): a rank, a document’s label, a culture’s adjective, an Age, part of a longer term, or two names side by side.';

/**
 * W4d.2 (ADR 0129, item 9): the open “not linked to an entity” findings checked again with the recogniser as it is now.
 * One for a false name (“Lieutenant”, “Age Collapse”, “Alvina Su”) resolves; a real name stays open.
 */
export const NAMES_RECHECKED: Upgrade = {
  name: 'w4d2-unlinked-names-rechecked',
  words: 'open “not linked to an entity” findings checked again with the W4d.2 recogniser',
  run(svc) {
    const rows = svc.db
      .prepare<[], FindingRow>(
        "SELECT * FROM findings WHERE state = 'open' AND kind = 'unlinked_name' ORDER BY id",
      )
      .all();
    const r = recheckFindings(svc.store, rows, NAMES_RULE_REASON);
    return { checked: r.checked, resolved: r.resolved.length };
  },
};

/**
 * W4d.3 (ADR 0130, item 11): the `vessel` type, defined in each wiki that does not have it, the way types are defined
 * (a version of the type, approved: the owner decided it on 15 December 2026). No entity is retyped: that is the
 * enrichment's to do, by the `retype` operation, revertible.
 */
export const VESSEL_TYPE: Upgrade = {
  name: 'w4d3-vessel-type',
  words: 'the vessel type defined',
  run(svc) {
    const wikis = svc.db.prepare<[], { id: number }>('SELECT id FROM wikis ORDER BY id').all();
    let defined = 0;
    for (const w of wikis) {
      if (svc.store.typeDef(w.id, 'vessel')) continue;
      svc.store.defineType(w.id, 'vessel', VESSEL, true);
      defined++;
    }
    return { wikis: wikis.length, defined };
  },
};

export const FEEDBACK_RULE_REASON =
  'Checked again under the W5a prose rule (ADR 0133; FB-002, FB-005): a sentence about a name being taken or looked back on, a summary of several dates, or another form of a culture (“Ancient Menkheti”) is not a clear claim.';

/**
 * W5a (ADR 0133, FB-002 and FB-005): the open prose findings checked again now that a sentence about a name being taken,
 * a summary of several dates and a qualified culture (“ancient Draconic”) are not clear claims. Those it no longer finds
 * are resolved, never dismissed.
 */
export const PROSE_FEEDBACK_RULE: Upgrade = {
  name: 'w5a-prose-feedback-rule',
  words:
    'open prose findings checked again under the W5a rule (names taken, summaries, older forms of a culture)',
  run(svc) {
    const rows = svc.db
      .prepare<[], FindingRow>("SELECT * FROM findings WHERE state = 'open' AND kind = 'prose' ORDER BY id")
      .all();
    const r = recheckFindings(svc.store, rows, FEEDBACK_RULE_REASON);
    const name = r.resolved.filter((f) => f.key.includes(':name:')).length;
    return { checked: r.checked, resolved: r.resolved.length, name, valueClaims: r.resolved.length - name };
  },
};

/**
 * W5a (ADR 0133, part 1): the outfit and image types defined (approved), and each image's text outfit made an outfit
 * entity worn by the person it depicts (src/wiki/outfits.ts).
 */
export const OUTFITS: Upgrade = {
  name: 'w5a-outfits',
  words: 'outfits are entities: the types defined and the images’ text outfits made outfit entities',
  run: (svc) => convertTextOutfits(svc),
};

/**
 * W5a (ADR 0133, part 1): the LegendKeeper-era outfit records (v3 F7, ADR 0070) carried over from the bridge's database,
 * with their aliases and pieces; what cannot be matched is listed (src/wiki/outfits.ts).
 */
export const LK_OUTFITS: Upgrade = {
  name: 'w5a-lk-outfits',
  words:
    'the LegendKeeper-era outfit records carried over as outfit entities, their pieces’ images given the outfit',
  needs: 'bridge',
  run: (svc, ctx) => carryLkOutfits(svc, ctx.bridge!),
};

/**
 * W4f (ADR 0135): W3a's trial wiki deleted. In primary it is a stale copy nobody writes to, and nothing clones it again
 * (the clone code is gone). Its file and its `-wal` and `-shm` go, once, at the first start of the release (after the
 * deploy's pre-deploy backup, which never held it), and the log line gives what was deleted and its size. A bridge
 * whose wiki is in memory has no trial: the pass is recorded with nothing deleted.
 */
export const TRIAL_DELETED: Upgrade = {
  name: 'w4f-trial-wiki-deleted',
  words: 'the trial wiki’s file deleted (W3a’s copy for trying changes; the wiki is primary)',
  run(_svc, ctx) {
    let files = 0;
    let bytes = 0;
    const deleted: string[] = [];
    const path = ctx.trialPath;
    if (path && path !== ':memory:')
      for (const p of [path, `${path}-wal`, `${path}-shm`]) {
        let size: number;
        try {
          size = statSync(p).size;
        } catch {
          continue;
        }
        rmSync(p, { force: true });
        files++;
        bytes += size;
        deleted.push(`${p} (${size} bytes)`);
      }
    return { files, bytes, megabytes: Math.round((bytes / 1024 / 1024) * 10) / 10, deleted };
  },
};

/**
 * W4f (ADR 0135): pronouns, a dated fact of each life (src/wiki/pronouns.ts). The character type of a wiki made before
 * W4f is given the field, as a type change (one revision by the import, on Review with Revert); a wiki that has it
 * (made since, from the starting types) is left alone. No fact is written: agents record pronouns where the prose
 * consistently uses them; code never infers them.
 */
export const PRONOUNS: Upgrade = {
  name: 'w4f-pronouns-field',
  words: 'the character type given pronouns, a dated fact of each life',
  run(svc) {
    const wikis = svc.db
      .prepare<[], { id: number; slug: string }>('SELECT id, slug FROM wikis ORDER BY id')
      .all();
    let added = 0;
    let had = 0;
    for (const w of wikis) {
      const def = svc.store.typeDef(w.id, 'character');
      if (!def?.incarnations) continue;
      if (def.fields.some((f) => f.key === 'pronouns')) {
        had++;
        continue;
      }
      svc.edit(
        w.slug,
        {
          author: IMPORTER,
          tool: 'import',
          summary: 'Pronouns, a dated fact of each life (W4f, ADR 0135): the character field pronouns',
        },
        [{ op: 'add_field', type: 'character', field: PRONOUNS_FIELD }],
      );
      added++;
    }
    return { wikis: wikis.length, added, had };
  },
};

/** Every upgrade, in the order they run. Later parts add theirs. */
export const UPGRADES: Upgrade[] = [
  SPANS_FROM_TIMELINE_RANGES,
  CONTESTS_RECALCULATED,
  FINDINGS_FOLLOW_FACTS,
  PROSE_OWNERS_RULE,
  NAMES_RECHECKED,
  VESSEL_TYPE,
  PROSE_FEEDBACK_RULE,
  OUTFITS,
  LK_OUTFITS,
  TRIAL_DELETED,
  PRONOUNS,
];

/** Runs each upgrade the file has not had yet, in order, each in its own transaction; returns those run now. */
export function runUpgrades(
  svc: WikiService,
  list: readonly Upgrade[] = UPGRADES,
  ctx: UpgradeContext = {},
): UpgradeReport[] {
  const done = svc.db.prepare<[string], { name: string }>('SELECT name FROM wiki_upgrades WHERE name = ?');
  const record = svc.db.prepare('INSERT INTO wiki_upgrades (name, applied_at, report) VALUES (?, ?, ?)');
  const out: UpgradeReport[] = [];
  for (const u of list) {
    if (done.get(u.name)) continue;
    if (u.needs === 'bridge' && !ctx.bridge) continue;
    const counts = svc.db.transaction(() => {
      const c = u.run(svc, ctx);
      record.run(u.name, svc.store.now(), JSON.stringify(c));
      return c;
    })();
    out.push({ name: u.name, words: u.words, counts });
  }
  return out;
}
