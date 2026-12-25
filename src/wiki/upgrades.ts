/**
 * W4d.1 (ADR 0128): the upgrades, run once each at start. An upgrade is a change to stored data that needs the
 * calendar or the store's writers, so it cannot be plain SQL in a migration. Each runs in a transaction, at most once
 * per wiki file, and is recorded in `wiki_upgrades` (migration 0018) by name with what it did, in counts. Nothing here
 * needs a re-import: each carries the live data forward.
 */
import { WIKI_DASHES } from './dash-repair.js';
import { SideEffects } from './side-effects.js';
import { ENRICHMENT_INFERRED } from './enrichment-inference.js';
import { ENRICHMENT_CITATIONS_MARKED } from './enrichment-citations.js';
import {
  ENRICHMENT_CHECKS_REDERIVED,
  ENRICHMENT_CHECKS_REAL_CHANGES,
  ENRICHMENT_RUN_CHECKS_CLOSED,
} from './enrichment-rederive.js';
import { SIDE_EFFECTS_SLIMMED } from './side-effects-slim.js';
import { checkNameParts } from './checks/name-parts.js';
import { eventFolds } from './event-facts.js';
import { hasWikiTable, rulingStands, type FactRow } from './store.js';
import { DateProblem, rangeOf, type DateSpec } from './dates.js';
import { recalculateContests } from './contests.js';
import { missingMaps } from './maps/findings.js';
import { Findings, type Found, type FindingRow } from './checks/findings.js';
import { SameEvents } from './checks/same-event.js';
import { Answers, TO_CARRY_OUT } from './answers.js';
import { recheckFindings, resolveDuplicateFindings } from './checks/recheck.js';
import { checkBirthsAndDeaths, checkProse, mentionSyntaxFound } from './checks/live.js';
import { declarationsOf } from './checks/retired.js';
import { checkCanonDocuments, wasSourceExclusion } from './checks/canon.js';
import { mentionMarksRepair } from './mention-marks.js';
import {
  overlapFindings,
  participantRepeatFindings,
  singleFieldFacts,
  undatedOverlapText,
} from './checks/overlaps.js';
import { NAME_FIELDS, namesOneAtATime } from './names-one-at-a-time.js';
import { yearDate } from './written-dates.js';
import { anchorTextIn, withoutAnchorText } from './content.js';
import { timelineView, type LaneSpec } from './timeline.js';
import { AFTER_FIELD, defaultInverse, MAP, PRE_FOUNDING_ROLES, VESSEL } from './types.js';
import { PRONOUNS_FIELD } from './pronouns.js';
import { convertTextOutfits } from './outfits.js';
import { SEED_CHECKLISTS } from './checklists.js';
import type { WikiService } from './service.js';
import { CATEGORY_ABOUT, CATEGORY_FIELD, SEED_CATEGORIES } from './categories.js';
import { rmSync, statSync } from 'node:fs';
import { IMAGE_ARTISTS_FROM_TITLES } from './images/artists-pass.js';
import { KUMIKAN_768_DAY_YEAR } from './kumikan-year.js';
import { restingOnRuling } from './revisions.js';

/** What an upgrade may count or list (a list: what it could not do, line by line). */
export type UpgradeCounts = Record<string, number | readonly string[]>;

/**
 * What an upgrade may read beyond the wiki. W5a (ADR 0133) gave it the bridge's database for the one pass carrying
 * LegendKeeper-era records over; W7a.3 (ADR 0145) retired that pass, and the database with it.
 */
export interface UpgradeContext {
  /** W4f (ADR 0135): where W3a's trial wiki lived (its file, with -wal and -shm), for the pass that deletes it. */
  readonly trialPath?: string;
}

export interface Upgrade {
  readonly name: string;
  /** What it does, in a sentence (logged beside its counts). */
  readonly words: string;
  run(svc: WikiService, ctx: UpgradeContext): UpgradeCounts;
}

export interface UpgradeReport {
  readonly name: string;
  readonly words: string;
  readonly counts: UpgradeCounts;
  /**
   * PERF-4 (issue #279, part 4): how long the pass took, in whole milliseconds (its work, inside its transaction). Also
   * in its stored report (`ms`, beside the counts) and its start-up log line.
   */
  readonly ms: number;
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
          if (JSON.stringify(yearDate(cal, cal.toEngine(lo))) === JSON.stringify(d)) {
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
 * with their aliases and pieces. It ran on the owner's wiki. W7a.3 (ADR 0145, decision 4) retired it with the
 * importer's read-only view of that database: where it has not run it records itself, carrying nothing, and the start's
 * log says so.
 */
export const LK_OUTFITS: Upgrade = {
  name: 'w5a-lk-outfits',
  words:
    'the LegendKeeper-era outfit records were not carried over: this pass was retired in W7a.3 (ADR 0145), and it is recorded as done',
  run: () => ({ carried: 0 }),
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

/** W4g (ADR 0136): the reason an open prose finding the owner's naming rule no longer finds is resolved with. */
export const NO_LONGER_FOUND_REASON = 'no longer found';

/**
 * W4g (ADR 0136, part 0; FB-049 and the owner's decision 1 of 16 December 2026): every open prose finding checked
 * again now that a later name may refer back (only a sentence saying what someone was called is checked for a name)
 * and each claim is judged against its own clause's date. Those no longer found are resolved with the reason “no longer
 * found”, never dismissed (the same words found again raise it again).
 */
export const PROSE_NAMING_RULE: Upgrade = {
  name: 'w4g-prose-naming-rule',
  words:
    'open prose findings checked again: a later name may refer back, and each claim takes its own clause’s date',
  run(svc) {
    const rows = svc.db
      .prepare<[], FindingRow>("SELECT * FROM findings WHERE state = 'open' AND kind = 'prose' ORDER BY id")
      .all();
    const r = recheckFindings(svc.store, rows, NO_LONGER_FOUND_REASON);
    const name = r.resolved.filter((f) => f.key.includes(':name:')).length;
    return {
      checked: r.checked,
      resolved: r.resolved.length,
      name,
      valueClaims: r.resolved.length - name,
      stillOpen: r.checked - r.resolved.length,
    };
  },
};

/** W4g (ADR 0136): the reason the retired identity-copy findings are resolved with. */
export const CHECK_RETIRED_REASON = 'check retired';

/**
 * W4g (ADR 0136, the owner's decision 2 of 16 December 2026; FB-003): the identity-copy check is retired. It is no
 * longer run, and its open findings are resolved with the reason “check retired” (never dismissed; the rows stay, so
 * Review and the findings' history still read them).
 */
export const IDENTITY_COPY_RETIRED: Upgrade = {
  name: 'w4g-identity-copy-retired',
  words: 'the identity-copy check retired: its open findings resolved (“check retired”)',
  run(svc) {
    const rows = svc.db
      .prepare<[], FindingRow>(
        "SELECT * FROM findings WHERE state = 'open' AND kind = 'identity_copy' ORDER BY id",
      )
      .all();
    const resolved = new Findings(svc.store).resolveNotFound(rows, new Set(), CHECK_RETIRED_REASON);
    return { open: rows.length, resolved: resolved.length };
  },
};

/** Every upgrade, in the order they run. Later parts add theirs. */
/**
 * W4g (ADR 0136, FB-047): the blocks whose stored text holds mention syntax as plain text (`[[`, from an escaped
 * `\[\[` an edit left when it wrote a mention inside another mention's words), each given a finding of kind `mention`
 * to repair. The text is not changed: which words were meant to be the mention is for the agent repairing it.
 */
export const ESCAPED_MENTIONS: Upgrade = {
  name: 'w4g-escaped-mentions',
  words: 'blocks holding escaped mention syntax found, each given a finding to repair',
  run(svc) {
    const wikis = svc.db.prepare<[], { id: number }>('SELECT id FROM wikis ORDER BY id').all();
    const blocks = svc.db.prepare<[number], { id: number }>(
      `SELECT b.id FROM blocks b JOIN documents d ON d.id = b.document_id
        WHERE d.wiki_id = ? AND b.deleted = 0 AND instr(b.text, '[[') > 0 ORDER BY b.id`,
    );
    let found = 0;
    let raised = 0;
    for (const w of wikis) {
      const m = mentionSyntaxFound(
        svc.store,
        blocks.all(w.id).map((b) => b.id),
      );
      found += m.found.length;
      raised += new Findings(svc.store).reconcile(w.id, null, { kinds: [], items: new Set() }, m.found).raised
        .length;
    }
    return { blocks: found, raised };
  },
};

/**
 * W4g (ADR 0136, FB-048): the overlaps already stored in one-at-a-time fields (two values at once, or one value twice),
 * each given a finding of kind `overlap`, as the live check now raises at apply. Nothing is changed: which value holds
 * when is for the agent or the owner.
 */
export const STORED_OVERLAPS: Upgrade = {
  name: 'w4g-stored-overlaps',
  words: 'overlaps already stored in one-at-a-time fields found, each given a finding (duplicates named so)',
  run(svc) {
    const wikis = svc.db.prepare<[], { id: number }>('SELECT id FROM wikis ORDER BY id').all();
    let facts = 0;
    let found = 0;
    let duplicates = 0;
    let raised = 0;
    for (const w of wikis) {
      const ids = singleFieldFacts(svc.store, w.id);
      facts += ids.length;
      const o = overlapFindings(svc.store, w.id, ids);
      found += o.found.length;
      duplicates += o.found.filter((f) => f.details?.duplicate === true).length;
      raised += new Findings(svc.store).reconcile(w.id, null, { kinds: [], items: new Set() }, o.found).raised
        .length;
    }
    return { facts, overlaps: found, duplicates, raised };
  },
};

/**
 * W4g.2 (ADR 0138, the owner's decision 6 of 16 December 2026): time to the second. Each wiki whose calendar counts no
 * seconds gets a new calendar version with 60 seconds a minute (nothing else in it changes), and every position is
 * recalculated in seconds, as a calendar change always recalculates them (one housekeeping revision, by `calendar`).
 * Dates are kept as written; none is moved. Logs the positions recalculated and the time it took.
 */
export const CALENDAR_SECONDS: Upgrade = {
  name: 'w4g2-calendar-seconds',
  words: 'the calendar given 60 seconds a minute, and every position recalculated in seconds',
  run(svc) {
    const wikis = svc.db
      .prepare<[], { id: number; slug: string; calendar_version: number | null }>(
        'SELECT id, slug, calendar_version FROM wikis ORDER BY id',
      )
      .all();
    let changed = 0;
    let had = 0;
    let recalculated = 0;
    let questions = 0;
    const began = Date.now();
    for (const w of wikis) {
      if (w.calendar_version === null) continue;
      const cal = svc.store.calendar(w.id);
      if (cal.perMinute > 1) {
        had++;
        continue;
      }
      const r = svc.setCalendar(
        w.slug,
        { ...cal.definition, ageStarts: cal.ageStarts, secondsInMinute: 60 },
        'time to the second: a minute has 60 seconds (W4g.2)',
      );
      changed++;
      recalculated += r.recalculated;
      questions += r.questions.length;
    }
    return { wikis: changed, had, recalculated, questions, ms: Date.now() - began };
  },
};

/**
 * W4g.2 (ADR 0138, 2h): the open overlap findings whose two facts are both undated say, in their text, to put the two
 * in order (or give each its period), rather than only that both hold. Only the text changes; each keeps its state.
 */
export const UNDATED_OVERLAPS: Upgrade = {
  name: 'w4g2-undated-overlaps',
  words:
    'open overlap findings between two undated facts reworded: put them in order, or give each its period',
  run(svc) {
    const rows = svc.db
      .prepare<[], { id: number; text: string; details: string }>(
        "SELECT id, text, details FROM findings WHERE kind = 'overlap' AND state = 'open' ORDER BY id",
      )
      .all();
    const set = svc.db.prepare<[string, number]>('UPDATE findings SET text = ? WHERE id = ?');
    let undated = 0;
    let rewritten = 0;
    for (const r of rows) {
      const d = JSON.parse(r.details) as { facts?: string[]; duplicate?: boolean; property?: string };
      if (d.duplicate || d.facts?.length !== 2) continue;
      const pair = d.facts.map((u) => {
        try {
          return svc.store.fact(u);
        } catch {
          return null;
        }
      });
      const [f, g] = pair;
      if (!f || !g || f.start_date || f.end_date || g.start_date || g.end_date) continue;
      undated++;
      const text = undatedOverlapText(
        svc.store.entity(f.subject_id).display_name,
        f.property.replace(/_/g, ' '),
        f.property,
        [f, g],
        svc.store,
      );
      if (text === r.text) continue;
      set.run(text, r.id);
      rewritten++;
    }
    return { open: rows.length, undated, rewritten };
  },
};

/**
 * W4g (ADR 0138, the owner's decision 3 of 16 December 2026): a character's race (`species`) and soul are lifelong: an
 * undated fact of either holds across the whole life. Made so as a type change (one revision by the import, on Review
 * with Revert) where the character type has the field and it is not lifelong yet; no fact changes.
 */
export const LIFELONG_FIELDS: Upgrade = {
  name: 'w4g-lifelong-fields',
  words: 'the character fields species and soul made lifelong (an undated fact holds across the life)',
  run(svc) {
    const wikis = svc.db
      .prepare<[], { id: number; slug: string }>('SELECT id, slug FROM wikis ORDER BY id')
      .all();
    let made = 0;
    let had = 0;
    for (const w of wikis) {
      const def = svc.store.typeDef(w.id, 'character');
      if (!def) continue;
      const ops = [];
      for (const key of ['species', 'soul']) {
        const f = def.fields.find((x) => x.key === key);
        if (!f) continue;
        if (f.lifelong) had++;
        else ops.push({ op: 'change_field' as const, type: 'character', field: key, lifelong: true });
      }
      if (!ops.length) continue;
      svc.edit(
        w.slug,
        {
          author: IMPORTER,
          tool: 'import',
          summary:
            'Lifelong fields (W4g, ADR 0138; the owner’s decision 3): species and soul hold across the life',
        },
        ops,
      );
      made += ops.length;
    }
    return { wikis: wikis.length, made, had };
  },
};

/**
 * W4g.2 (ADR 0138, FB-051): anchor text stored in prose taken out. Before FB-051 an anchor written inside a line (at a
 * heading's end, in a sentence) was stored as words; now it is refused. Each block whose words hold one is rewritten
 * without it, in one housekeeping revision per wiki (revertible); nothing else in the block changes.
 */
export const ANCHOR_TEXT_REMOVED: Upgrade = {
  name: 'w4g2-anchor-text-removed',
  words: 'block anchors stored as words in prose taken out (one housekeeping revision)',
  run(svc) {
    const wikis = svc.db
      .prepare<[], { id: number; slug: string }>('SELECT id, slug FROM wikis ORDER BY id')
      .all();
    let blocks = 0;
    let revisions = 0;
    for (const w of wikis) {
      const rows = svc.db
        .prepare<[number], { id: number; uid: string }>(
          `SELECT b.id, b.uid FROM blocks b JOIN documents d ON d.id = b.document_id
            WHERE d.wiki_id = ? AND b.deleted = 0 AND d.deleted = 0 AND b.text LIKE '%<!--%' ORDER BY b.id`,
        )
        .all(w.id);
      const ops = [];
      for (const r of rows) {
        const content = svc.store.blockState(svc.store.block(r.id)).content;
        if (anchorTextIn(content) === null) continue;
        ops.push({ op: 'edit_block' as const, block: r.uid, content: withoutAnchorText(content) });
      }
      if (!ops.length) continue;
      svc.edit(
        w.slug,
        {
          author: IMPORTER,
          tool: 'import',
          summary: `Anchor text taken out of prose (W4g.2, ADR 0138, FB-051): ${ops.length} block${ops.length === 1 ? '' : 's'}`,
        },
        ops,
      );
      blocks += ops.length;
      revisions++;
    }
    return { wikis: wikis.length, blocks, revisions };
  },
};

/**
 * W4g.2 (ADR 0138, FB-055): an image's name is a catalogue title, never dated. Revision r_s9kpzq1dr21bt7qa gave
 * thirteen of Yue Bailu's images titles “from 5A 931”, ending the old ones. Each image with a dated name fact is
 * retitled with its current title, undated: one name fact, the old titles kept as aliases. One revision per wiki, by the
 * import, revertible.
 */
export const IMAGE_TITLES_UNDATED: Upgrade = {
  name: 'w4g2-image-titles-undated',
  words: 'image entities’ name facts made undated catalogue titles (old titles kept as aliases)',
  run(svc) {
    const wikis = svc.db
      .prepare<[], { id: number; slug: string }>('SELECT id, slug FROM wikis ORDER BY id')
      .all();
    let images = 0;
    let revisions = 0;
    let aliasField = 0;
    for (const w of wikis) {
      const def = svc.store.typeDef(w.id, 'image');
      if (!def) continue;
      // The old titles are kept as aliases: the image type has them, as every other type does.
      if (!def.fields.some((f) => f.key === 'alias')) {
        svc.edit(
          w.slug,
          {
            author: IMPORTER,
            tool: 'import',
            summary: 'Images have aliases (W4g.2, ADR 0138, FB-055): old titles',
          },
          [
            {
              op: 'add_field',
              type: 'image',
              field: {
                key: 'alias',
                label: 'Also known as',
                value: 'text',
                about:
                  'Another title the image is found by: an old catalogue title, kept when it was retitled.',
              },
            },
          ],
        );
        aliasField++;
      }
      const rows = svc.db
        .prepare<[number], { uid: string; display_name: string }>(
          `SELECT DISTINCT e.uid, e.display_name FROM entities e JOIN facts f ON f.subject_id = e.id
            WHERE e.wiki_id = ? AND e.type_key = 'image' AND e.deleted = 0 AND f.property = 'name' AND f.deleted = 0
              AND (f.start_date IS NOT NULL OR f.end_date IS NOT NULL OR
                   (SELECT COUNT(*) FROM facts g WHERE g.subject_id = e.id AND g.property = 'name' AND g.deleted = 0) > 1)
            ORDER BY e.id`,
        )
        .all(w.id);
      if (!rows.length) continue;
      svc.edit(
        w.slug,
        {
          author: IMPORTER,
          tool: 'import',
          summary: `Image titles undated (W4g.2, ADR 0138, FB-055): ${rows.length} image${rows.length === 1 ? '' : 's'}`,
        },
        rows.map((r) => ({ op: 'rename_entity' as const, entity: r.uid, name: r.display_name })),
      );
      images += rows.length;
      revisions++;
    }
    return { wikis: wikis.length, aliasField, images, revisions };
  },
};

/**
 * W5b.2 (ADR 0141): the likely duplicate events already stored, each pair given a `same_event` finding, as the live
 * check now raises at apply when an event gains or changes a date, name or participant. Nothing is merged: whether two
 * are one event is for the agent (wiki_merge, or “different events: …”) or the owner. Logs the events examined, the
 * pairs found (by why: similar names, the same date and a participant; and how many are a span's likely start or end)
 * and the findings raised. W5b.3 (ADR 0144): raised as the live check now raises them: the participant-only matches as
 * occasions, one finding each (a file that has not had this pass yet has no participant-only pairs to regroup).
 */
export const STORED_SAME_EVENTS: Upgrade = {
  name: 'w5b2-same-event-pairs',
  words: 'likely duplicate events already stored found, each pair given a same_event finding (none merged)',
  run(svc) {
    const wikis = svc.db.prepare<[], { id: number }>('SELECT id FROM wikis ORDER BY id').all();
    let events = 0;
    let pairs = 0;
    let names = 0;
    let participant = 0;
    let edges = 0;
    let raised = 0;
    for (const w of wikis) {
      const s = new SameEvents(svc.store, w.id);
      const found = s.allPairs();
      events += s.dated();
      for (const f of found) {
        pairs++;
        if (f.details?.why === 'names') names++;
        else participant++;
        if (f.details?.edge) edges++;
      }
      const all = s.allFindings();
      raised += new Findings(svc.store).reconcile(w.id, null, { kinds: [], items: new Set() }, [
        ...all.pairs,
        ...all.occasions,
      ]).raised.length;
    }
    return { wikis: wikis.length, events, pairs, names, participant, edges, raised };
  },
};

/**
 * W5c.1 (ADR 0142): the `map` type defined (approved), so a map is an entity whose name is a fact, found by search. The
 * maps themselves arrived with the once-only map import, which ran on the owner's wiki and went with the importer in
 * W7a.3 (ADR 0145); new ones are drawn in the map editor.
 */
export const MAP_TYPE_DEFINED: Upgrade = {
  name: 'w5c1-map-type',
  words: 'the map type defined',
  run(svc) {
    const wikis = svc.db.prepare<[], { id: number }>('SELECT id FROM wikis ORDER BY id').all();
    let defined = 0;
    for (const w of wikis) {
      if (svc.store.typeDef(w.id, 'map')) continue;
      svc.store.defineType(w.id, 'map', MAP, true);
      defined++;
    }
    return { wikis: wikis.length, defined };
  },
};

export const MISSING_MAPS: Upgrade = {
  name: 'fb107-missing-maps',
  words: 'map entities without a map checked',
  run(svc) {
    let raised = 0;
    for (const { id } of svc.db.prepare<[], { id: number }>('SELECT id FROM wikis').all()) {
      const r = missingMaps(svc.store, id);
      raised += new Findings(svc.store).reconcile(
        id,
        null,
        { kinds: ['map'], items: new Set(r.examined) },
        r.found,
      ).raised.length;
    }
    return { raised };
  },
};

/** W5b.3 (ADR 0144): the reason a participant-only pair finding is closed with, regrouped into its occasion. */
export const REGROUPED_REASON = (occasion: string) => `regrouped into ${occasion}`;

/**
 * W5b.3 (ADR 0144): the stored participant-only pairs (the same date, and a participant in common) regrouped into
 * occasions, one finding each: every open pair finding of that kind is closed by the system as “regrouped into fi_…”
 * (resolved, never dismissed), and each occasion is raised. Pairs already found different (or dismissed) stay so: they
 * join no occasion. Nothing in the wiki changes. Logs the pair findings closed, the occasions found and raised, and
 * their sizes (“events: occasions”).
 */
export const SAME_EVENT_OCCASIONS: Upgrade = {
  name: 'w5b3-same-event-occasions',
  words:
    'likely duplicate events of one day regrouped: one same_event finding per occasion, not one per pair',
  run(svc) {
    const wikis = svc.db.prepare<[], { id: number }>('SELECT id FROM wikis ORDER BY id').all();
    let closed = 0;
    let unmatched = 0;
    let occasions = 0;
    let raised = 0;
    let largest = 0;
    const bySize = new Map<number, number>();
    const findings = new Findings(svc.store);
    for (const w of wikis) {
      const s = new SameEvents(svc.store, w.id);
      const all = s.allFindings();
      const rec = findings.reconcile(w.id, null, { kinds: [], items: new Set() }, all.occasions);
      raised += rec.raised.length;
      const uidOf = new Map([...rec.raised, ...rec.again].map((r) => [r.key, r.uid]));
      const holding = new Map<string, string>();
      for (const o of all.occasions) {
        const n = (o.details?.events as string[]).length;
        occasions++;
        largest = Math.max(largest, n);
        bySize.set(n, (bySize.get(n) ?? 0) + 1);
        const u = uidOf.get(o.key);
        if (u) for (const e of o.details?.events as string[]) holding.set(e, u);
      }
      const pairs = svc.db
        .prepare<[number], FindingRow>(
          `SELECT * FROM findings WHERE wiki_id = ? AND kind = 'same_event' AND state = 'open'
              AND json_extract(details, '$.why') = 'date and participant'
              AND json_extract(details, '$.occasion') IS NULL ORDER BY id`,
        )
        .all(w.id);
      for (const p of pairs) {
        const [a, b] = (JSON.parse(p.details) as { events: [string, string] }).events;
        const into = holding.get(a);
        if (into && holding.get(b) === into) {
          findings.resolveNotFound([p], new Set(), REGROUPED_REASON(into));
          closed++;
        } else {
          findings.resolveNotFound([p], new Set(), NO_LONGER_FOUND_REASON);
          unmatched++;
        }
      }
    }
    return {
      wikis: wikis.length,
      closed,
      unmatched,
      occasions,
      raised,
      largest,
      sizes: [...bySize.entries()].sort((x, y) => x[0] - y[0]).map(([n, k]) => `${n} events: ${k}`),
    };
  },
};

/**
 * W5b.3 (ADR 0144): the first name of the answers' pass. On Arkona's first start after the deploy it blocked the start
 * (a query per answer and revision, unindexed), and the owner recorded it by hand as skipped so the bridge could start;
 * it is no longer in {@link UPGRADES}, and its record stays as the owner left it. {@link ANSWERS_CARRIED_OUT} runs in its
 * place, under a new name, so it runs once on a wiki whatever that record says.
 */
export const ANSWERS_CARRIED_OUT_FIRST = 'w5b3-answers-carried-out';

/** W5b.3 (ADR 0144, amendment 1): who the pass records an answer carried out by. */
export const ANSWERS_PASS_AUTHOR = 'bridge (w5b3-answers-carried-out-2)';

/**
 * W5b.3 (ADR 0144): the answers a later revision already carried out, recorded so: an answered question whose present
 * answer a later revision cites (applied after it, touching its items, naming its uid in the summary, a fact's note or
 * a point's text) is marked carried out, with those revisions. Nothing in the wiki changes; the owner can set any back.
 * Logs the answers marked carried out, the revisions recorded, those still to do, and its time in milliseconds.
 *
 * Amendment 1 (the W5b.3 fix): renamed from {@link ANSWERS_CARRIED_OUT_FIRST}, and `Answers.cited` reads the history in
 * one pass (migration 0028 indexes what it reads), so on Arkona it takes well under a second instead of blocking the
 * start. A wiki where the first name already ran finds nothing more to mark: its answers are recorded.
 */
export const ANSWERS_CARRIED_OUT: Upgrade = {
  name: 'w5b3-answers-carried-out-2',
  words:
    'answers a later revision already cites marked carried out, with those revisions (the rest stay to carry out)',
  run(svc) {
    const t0 = performance.now();
    const wikis = svc.db.prepare<[], { id: number }>('SELECT id FROM wikis ORDER BY id').all();
    const answers = new Answers(svc.store);
    let carriedOut = 0;
    let revisions = 0;
    for (const w of wikis)
      for (const c of answers.cited(w.id)) {
        answers.record(c.question, 'carried_out', c.revisions, null, ANSWERS_PASS_AUTHOR);
        carriedOut++;
        revisions += c.revisions.length;
      }
    const toDo = svc.db
      .prepare<[], { n: number }>(`SELECT COUNT(*) AS n FROM questions q WHERE ${TO_CARRY_OUT}`)
      .get()!.n;
    return { wikis: wikis.length, carriedOut, revisions, toDo, ms: Math.round(performance.now() - t0) };
  },
};

/** W4h (ADR 0147): the reason the findings the W4h checks no longer raise are resolved with. */
export const W4H_CHECKS_REASON =
  'no longer found (W4h, ADR 0147): “born X” is judged at birth, a participant by its own dates, a word by every field it names, a name by the longest written';

/**
 * W4h.1 (ADR 0147; FB-059, FB-061, FB-067, FB-071): every open prose and lifespan finding checked again under the W4h
 * reading: “born X” judged at birth and a subordinate clause's date kept to it; a participant's own start and end; a
 * vocabulary word compared with every field it names; the longest name written, and an entity's own page preferring it.
 * Those no longer found are resolved, never dismissed.
 */
export const W4H_CHECKS_RECHECK: Upgrade = {
  name: 'w4h-checks-recheck',
  words:
    'open prose and lifespan findings checked again under W4h (born X at birth, a participant’s own dates, every field a word names, the longest name)',
  run(svc) {
    const t0 = performance.now();
    const rows = svc.db
      .prepare<[], FindingRow>(
        "SELECT * FROM findings WHERE state = 'open' AND kind IN ('prose', 'lifespan') ORDER BY id",
      )
      .all();
    const r = recheckFindings(svc.store, rows, W4H_CHECKS_REASON);
    const prose = r.resolved.filter((f) => f.kind === 'prose').length;
    return {
      checked: r.checked,
      resolved: r.resolved.length,
      prose,
      lifespan: r.resolved.length - prose,
      stillOpen: r.checked - r.resolved.length,
      ms: Math.round(performance.now() - t0),
    };
  },
};

/** W4h (ADR 0147): who the mention-marks repair is by. */
export const MARKS_REPAIR_AUTHOR = 'bridge (w4h-mention-marks-repaired)';

/**
 * W4h.2 (ADR 0147, FB-064): the bold (or italic, or any mark) that names-with-blocks revisions took off the words they
 * linked, put back exactly where the block still reads as that revision left it: one housekeeping revision per wiki, by
 * the bridge, on Review and revertible. Blocks changed since (or changed by the revision in more than its links) are
 * listed, not touched.
 */
export const MENTION_MARKS_REPAIRED: Upgrade = {
  name: 'w4h-mention-marks-repaired',
  words:
    'marks that names-with-blocks revisions took off linked words put back (one housekeeping revision; blocks changed since listed)',
  run(svc) {
    const t0 = performance.now();
    const wikis = svc.db
      .prepare<[], { id: number; slug: string }>('SELECT id, slug FROM wikis ORDER BY id')
      .all();
    let revisions = 0;
    let blocks = 0;
    let mentions = 0;
    let made = 0;
    const notExact: string[] = [];
    for (const w of wikis) {
      const r = mentionMarksRepair(svc, w.id);
      revisions += r.revisions;
      notExact.push(...r.notExact);
      if (!r.repairs.length) continue;
      svc.edit(
        w.slug,
        {
          author: MARKS_REPAIR_AUTHOR,
          housekeeping: true,
          summary: `Marks put back on names linked in place (W4h, ADR 0147, FB-064): ${r.repairs.length} block${r.repairs.length === 1 ? '' : 's'}, as before ${[...new Set(r.repairs.flatMap((x) => x.revisions))].join(', ')}`,
        },
        r.repairs.map((x) => ({ op: 'edit_block' as const, block: x.block, content: x.content })),
      );
      made++;
      blocks += r.repairs.length;
      mentions += r.repairs.reduce((n, x) => n + x.mentions, 0);
    }
    return {
      wikis: wikis.length,
      revisions,
      blocks,
      mentions,
      repairRevisions: made,
      notExact,
      ms: Math.round(performance.now() - t0),
    };
  },
};

/**
 * W4h.2 (ADR 0147, FB-062): a question still open whose asking revision was reverted before W4h (when a revert left
 * questions alone) is withdrawn now, by that revert: recorded as one of the revert's side effects, so reverting the revert
 * opens it again, as for a revert made after W4h. A revision counts as reverted while a revert of it stands (one not
 * itself reverted). Answered questions are left alone.
 */
/**
 * The revert of a revision that stands (applied, and not itself reverted by a revert that stands), or null; shared by
 * the passes that carry a revert's later effects back to reverts made before them.
 */
function standingReverts(svc: WikiService): (id: number) => { id: number; applied_at: number | null } | null {
  const revertsOf = svc.db.prepare<[number, number], { id: number; applied_at: number | null }>(
    `SELECT r.id, r.applied_at FROM revisions r
      WHERE r.state IN ('applied', 'verified')
        AND (r.reverts = ? OR r.id IN (SELECT revision_id FROM revert_targets WHERE target_id = ?))
      ORDER BY r.id`,
  );
  const standing = new Map<number, { id: number; applied_at: number | null } | null>();
  const standingRevert = (id: number, depth = 0): { id: number; applied_at: number | null } | null => {
    if (standing.has(id)) return standing.get(id)!;
    let out: { id: number; applied_at: number | null } | null = null;
    if (depth < 50) for (const r of revertsOf.all(id, id)) if (!standingRevert(r.id, depth + 1)) out = r;
    standing.set(id, out);
    return out;
  };
  return (id) => standingRevert(id);
}

export const QUESTIONS_WITHDRAWN: Upgrade = {
  name: 'w4h-questions-withdrawn',
  words: 'open questions whose asking revision had been reverted withdrawn by that revert',
  run(svc) {
    const t0 = performance.now();
    const db = svc.db;
    const standingRevert = standingReverts(svc);
    const asked = db
      .prepare<[], { id: number; uid: string; created_rev: number }>(
        `SELECT q.id, q.uid, q.created_rev FROM questions q
          WHERE q.kind = 'open' AND q.state = 'open' AND q.created_rev IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM question_withdrawals qw WHERE qw.question_id = q.id)
          ORDER BY q.id`,
      )
      .all();
    const withdrawn: string[] = [];
    for (const q of asked) {
      const by = standingRevert(q.created_rev);
      if (!by) continue;
      const when = by.applied_at ?? Date.now();
      const doStmt = {
        sql: 'INSERT INTO question_withdrawals (question_id, revision_id, withdrawn_at) VALUES (?, ?, ?)',
        params: [q.id, by.id, when],
      };
      const undoStmt = { sql: 'DELETE FROM question_withdrawals WHERE question_id = ?', params: [q.id] };
      new SideEffects(svc.store, by.id).apply(doStmt, undoStmt);
      withdrawn.push(q.uid);
    }
    return {
      checked: asked.length,
      withdrawn: withdrawn.length,
      questions: withdrawn,
      ms: Math.round(performance.now() - t0),
    };
  },
};

/**
 * W4i (ADR 0150, the owner's decision of 17 December 2026): a name, a given name and a surname are each one at a time.
 * Where an earlier value has no end and the next has a known start, the earlier is ended the day before an exact start,
 * or "before" any other (src/wiki/names-one-at-a-time.ts), each with a note citing the rule: one revision per wiki by
 * the bridge, on Review and revertible as a whole. What it cannot end from a start (an unknown or "by" start, the same
 * day, dates set deliberately, a duplicate) is raised as an overlap finding for the sweeps. Logs, by field, the subjects
 * examined, the ends set (exact, and "before"), the findings raised and why, and its time in milliseconds.
 */
export const NAMES_ONE_AT_A_TIME: Upgrade = {
  name: 'w4i-names-one-at-a-time',
  words:
    'names, given names and surnames one at a time: earlier values ended where the next began (one revision), overlaps left raised as findings',
  run(svc) {
    const t0 = performance.now();
    const c = namesOneAtATime(svc);
    const out: Record<string, number | readonly string[]> = { wikis: c.wikis, revisions: c.revisions };
    for (const f of NAME_FIELDS) {
      const reasons = c.findings[f];
      out[`${f}.subjects`] = c.subjects[f];
      out[`${f}.endedDayBefore`] = c.endedDayBefore[f];
      out[`${f}.endedBefore`] = c.endedBefore[f];
      out[`${f}.findingsRaised`] = Object.values(reasons).reduce((n, x) => n + x, 0);
      // Why each was left (an unknown or "by" start, the same day, dates set deliberately…), only the reasons found.
      for (const [why, n] of Object.entries(reasons)) if (n) out[`${f}.findings.${why}`] = n;
    }
    out.ms = Math.round(performance.now() - t0);
    return out;
  },
};

/**
 * W7a.4 (ADR 0145, decision 5): the four checks ported from the old engines, run once over the wiki as it stands, since
 * the live checks see prose and facts only when a revision changes them: the retired descriptions (only the blocks that
 * hold a declared term are read, and only those findings kept), births and deaths (every life with either), and the
 * dates and design history of every entity's documents. Nothing is changed; each is a finding for an agent or the
 * owner. Logs what each found and the findings raised.
 */
export const CANON_CHECKS: Upgrade = {
  name: 'w7a4-canon-checks',
  words:
    'the checks carried over from the old engines run once over the wiki: retired descriptions, births and deaths, dates the calendar cannot read, and design history',
  run(svc) {
    const db = svc.db;
    const wikis = db.prepare<[], { id: number }>('SELECT id FROM wikis ORDER BY id').all();
    let retired = 0;
    let lives = 0;
    let documents = 0;
    let raised = 0;
    for (const w of wikis) {
      const found: Found[] = [];
      const declarations = declarationsOf(svc.store, w.id);
      if (declarations.length) {
        const words = [
          ...new Set(declarations.flatMap((d) => d.terms.map((t) => t.norm.split(' ')[0]!)).filter(Boolean)),
        ];
        const holding = db.prepare<[number, string], { id: number }>(
          `SELECT b.id FROM blocks b JOIN documents d ON d.id = b.document_id
            WHERE d.wiki_id = ? AND d.kind <> 'narrative' AND b.deleted = 0 AND d.deleted = 0 AND b.text LIKE ? ORDER BY b.id`,
        );
        const blocks = [...new Set(words.flatMap((word) => holding.all(w.id, `%${word}%`).map((b) => b.id)))];
        const hits = checkProse(svc.store, w.id, blocks, { declarations }).found.filter((f) =>
          f.key.includes(':retired:'),
        );
        retired += hits.length;
        found.push(...hits);
      }
      const ids = db
        .prepare<[number, number], { id: number }>(
          `SELECT DISTINCT f.subject_id AS id FROM facts f JOIN entities e ON e.id = f.subject_id
            WHERE e.wiki_id = ? AND f.property IN ('born', 'died') AND f.deleted = 0
           UNION SELECT DISTINCT f.value_entity FROM facts f JOIN entities e ON e.id = f.subject_id
            WHERE e.wiki_id = ? AND f.property = 'participant' AND f.role IN ('born', 'died') AND f.deleted = 0
              AND f.value_entity IS NOT NULL`,
        )
        .all(w.id, w.id)
        .map((r) => r.id);
      lives += ids.length;
      found.push(...checkBirthsAndDeaths(svc.store, w.id, new Set(ids)).found);
      const owners = db
        .prepare<[number], { id: number }>(
          "SELECT DISTINCT entity_id AS id FROM documents WHERE wiki_id = ? AND kind IN ('entity', 'description') AND deleted = 0 AND entity_id IS NOT NULL",
        )
        .all(w.id)
        .map((r) => r.id);
      const canon = checkCanonDocuments(svc.store, w.id, owners).found;
      documents += canon.length;
      found.push(...canon);
      raised += new Findings(svc.store).reconcile(w.id, null, { kinds: [], items: new Set() }, found).raised
        .length;
    }
    return { retired, lives, documents, raised };
  },
};

/**
 * R2.1 (ADR 0152, part 3; the owner's decision of 18 December 2026): every entity starts in automatic document order (a
 * Core document first, then A–Z). An entity's order is manual when one of its documents has a position; none should
 * (only wiki-level documents have used positions), but any that do are cleared, one `order_documents automatic` per
 * entity, in one revision per wiki by the bridge, on Review and revertible. Logs the entities and documents examined,
 * the entities returned to automatic order and the revisions made. Every entity's tabs re-sort whether or not this finds
 * anything: the order is worked out when read.
 */
export const AUTOMATIC_DOCUMENT_ORDER: Upgrade = {
  name: 'r2-automatic-document-order',
  words:
    'every entity’s documents in automatic order (a Core document first, then A–Z); any stored positions cleared',
  run(svc) {
    let entities = 0;
    let documents = 0;
    let cleared = 0;
    const revisions: string[] = [];
    for (const w of svc.db
      .prepare<[], { id: number; slug: string }>('SELECT id, slug FROM wikis ORDER BY id')
      .all()) {
      const c = svc.db
        .prepare<[number], { e: number; d: number }>(
          `SELECT COUNT(DISTINCT entity_id) AS e, COUNT(*) AS d FROM documents
            WHERE wiki_id = ? AND entity_id IS NOT NULL AND deleted = 0`,
        )
        .get(w.id)!;
      entities += c.e;
      documents += c.d;
      const placed = svc.db
        .prepare<[number], { uid: string }>(
          `SELECT DISTINCT e.uid FROM documents d JOIN entities e ON e.id = d.entity_id
            WHERE d.wiki_id = ? AND d.entity_id IS NOT NULL AND d.deleted = 0 AND d.position IS NOT NULL AND e.deleted = 0
            ORDER BY e.uid`,
        )
        .all(w.id)
        .map((r) => r.uid);
      if (!placed.length) continue;
      const r = svc.edit(
        w.slug,
        {
          author: 'bridge (r2-automatic-document-order)',
          summary: `Automatic document order (R2.1, ADR 0152; the owner’s decision of 18 December 2026): ${placed.length} entit${placed.length === 1 ? 'y' : 'ies'} returned to a Core document first, then A–Z`,
        },
        placed.map((entity) => ({ op: 'order_documents' as const, entity, automatic: true as const })),
      );
      cleared += placed.length;
      revisions.push(r.revision);
    }
    return { entities, documents, cleared, revisions };
  },
};

/** W7a.5 (ADR 0145): the reason the dates findings the calendar now reads are resolved with. */
export const DATES_RECHECK_REASON =
  'no longer found (W7a.5, ADR 0145): the calendar reads a month written with a comma (“Surion, 4A 565”) and a day written “17th of Surion, 5A 931”';

/**
 * W7a.5 (ADR 0145): every open dates finding (W7a.4's gap 3) checked again under the W7a.5 reading. The calendar now
 * reads a month written with a comma and a day written “17th of Surion” (after its weekday or not), so the findings
 * that named only such dates are resolved, never dismissed; one still found takes the new wording, which says where an
 * Age ends and what the date is in the next, or that it is after the wiki's present. Nothing new is raised. Logs how
 * many closed.
 */
export const DATES_RECHECKED: Upgrade = {
  name: 'w7a5-dates-recheck',
  words:
    'open dates findings checked again: a month written with a comma and a day written “17th of Surion” are read, and a date past an Age’s end says where it ends',
  run(svc) {
    const t0 = performance.now();
    const db = svc.db;
    const findings = new Findings(svc.store);
    let checked = 0;
    let closed = 0;
    let reworded = 0;
    for (const w of db.prepare<[], { id: number }>('SELECT id FROM wikis ORDER BY id').all()) {
      const rows = db
        .prepare<[number], FindingRow>(
          "SELECT * FROM findings WHERE wiki_id = ? AND state = 'open' AND kind = 'prose' AND key LIKE 'prose:%:dates' ORDER BY id",
        )
        .all(w.id);
      if (!rows.length) continue;
      checked += rows.length;
      const keys = new Set(rows.map((r) => r.key));
      const entities = new Set(rows.flatMap((r) => (r.entity_id === null ? [] : [r.entity_id])));
      const found = checkCanonDocuments(svc.store, w.id, entities).found.filter((f) => keys.has(f.key));
      const before = new Map(rows.map((r) => [r.key, r.text]));
      findings.reconcile(w.id, null, { kinds: [], items: new Set() }, found);
      reworded += found.filter((f) => before.get(f.key) !== f.text).length;
      closed += findings.resolveNotFound(rows, new Set(found.map((f) => f.key)), DATES_RECHECK_REASON).length;
    }
    return { checked, closed, reworded, stillOpen: checked - closed, ms: Math.round(performance.now() - t0) };
  },
};

/** R1.2 (ADR 0151): who seeded the event categories. */
export const CATEGORIES_SEED_AUTHOR = 'bridge (r1-event-categories)';

/**
 * R1.2 (ADR 0151, amendment 1; the owner's decision of 18 December 2026): the event categories seeded once, as one
 * revision per wiki by the bridge saying it seeded them: the event type gains its `category` field (a vocabulary, one
 * value at a time) holding Historical, Political, Military, Personal, Religious & Divine, Magical and Relationships,
 * each with its colour. On Review with Revert; from then on the list is the owner's, on the Types page. A wiki without
 * an event type, or whose event type already has a category field, is left as it is. No event is given a category:
 * agents set them from what each event is. Logs the wikis seeded and left, and the time taken.
 */
export const EVENT_CATEGORIES: Upgrade = {
  name: 'r1-event-categories',
  words:
    'the event categories seeded: the event type’s category field, with seven categories and their colours',
  run(svc) {
    const t0 = performance.now();
    const wikis = svc.db
      .prepare<[], { id: number; slug: string }>('SELECT id, slug FROM wikis ORDER BY id')
      .all();
    let seeded = 0;
    let noEventType = 0;
    let had = 0;
    const revisions: string[] = [];
    for (const w of wikis) {
      const def = svc.store.typeDef(w.id, 'event');
      if (!def) {
        noEventType++;
        continue;
      }
      if (def.fields.some((f) => f.key === CATEGORY_FIELD)) {
        had++;
        continue;
      }
      const r = svc.edit(
        w.slug,
        {
          author: CATEGORIES_SEED_AUTHOR,
          summary: `Event categories seeded by the bridge (R1.2, ADR 0151; the owner’s decision of 18 December 2026): ${SEED_CATEGORIES.map((c) => c.name).join(', ')}. The list is the owner’s to change on the Types page.`,
        },
        [
          {
            op: 'add_field',
            type: 'event',
            field: {
              key: CATEGORY_FIELD,
              label: 'Category',
              value: 'vocabulary',
              values: SEED_CATEGORIES.map((c) => c.name),
              colours: Object.fromEntries(SEED_CATEGORIES.map((c) => [c.name, c.colour])),
              single: true,
              about: CATEGORY_ABOUT,
            },
          },
        ],
      );
      revisions.push(r.revision);
      seeded++;
    }
    return {
      wikis: wikis.length,
      seeded,
      had,
      noEventType,
      revisions,
      ms: Math.round(performance.now() - t0),
    };
  },
};

/** E1 (ADR 0146): who seeded the checklists, as the revision's author. */
export const CHECKLISTS_AUTHOR = 'bridge (e1-checklists-seeded)';

/**
 * E1 (ADR 0146): each type's enrichment checklist seeded from the owner's enrichment prompt (src/wiki/checklists.ts),
 * one revision per wiki by the bridge, on Review with Revert. A type that already has a checklist keeps it; a type the
 * wiki lacks is skipped (listed). Logs the types seeded, kept and absent, and the revisions.
 */
export const CHECKLISTS_SEEDED: Upgrade = {
  name: 'e1-checklists-seeded',
  words:
    'each type’s enrichment checklist seeded from the owner’s enrichment prompt (one revision, revertible)',
  run(svc) {
    const t0 = performance.now();
    const wikis = svc.db
      .prepare<[], { id: number; slug: string }>('SELECT id, slug FROM wikis ORDER BY id')
      .all();
    let seeded = 0;
    let kept = 0;
    const absent = new Set<string>();
    const revisions: string[] = [];
    for (const w of wikis) {
      const ops: { op: 'change_type'; type: string; checklist: string }[] = [];
      for (const [type, checklist] of Object.entries(SEED_CHECKLISTS)) {
        const def = svc.store.typeDef(w.id, type);
        if (!def) absent.add(type);
        else if (def.checklist) kept++;
        else ops.push({ op: 'change_type', type, checklist });
      }
      if (!ops.length) continue;
      const r = svc.edit(
        w.slug,
        {
          author: CHECKLISTS_AUTHOR,
          summary: `Enrichment checklists seeded from the owner’s enrichment prompt (E1, ADR 0146): ${ops.map((o) => o.type).join(', ')}`,
        },
        ops,
      );
      seeded += ops.length;
      revisions.push(r.revision);
    }
    return {
      wikis: wikis.length,
      seeded,
      kept,
      absent: [...absent],
      revisions,
      ms: Math.round(performance.now() - t0),
    };
  },
};

export const EVENT_AFTER: Upgrade = {
  name: 'f1-event-after',
  words: 'added the after field to event types that lacked it',
  run(svc) {
    const revisions: string[] = [];
    for (const w of svc.db.prepare<[], { id: number; slug: string }>('SELECT id,slug FROM wikis').all()) {
      const def = svc.store.typeDef(w.id, 'event');
      if (!def || def.fields.some((f) => f.key === 'after')) continue;
      const { entityTypes: types, ...field } = AFTER_FIELD;
      revisions.push(
        svc.edit(
          w.slug,
          { author: 'bridge (f1-event-after)', summary: 'Add before-and-after links to events (ADR 0153)' },
          [{ op: 'add_field', type: 'event', field: { ...field, types } }],
        ).revision,
      );
    }
    return { seeded: revisions.length, revisions };
  },
};

export const SAVED_FACT_ROWS: Upgrade = {
  name: 'f1-saved-fact-rows',
  words: 'counted saved timelines with fact rows',
  run(svc) {
    let withFactRows = 0;
    const rows = svc.db
      .prepare<[], { slug: string; lanes: string; legacy_rows: number }>(
        `SELECT w.slug,t.lanes,t.legacy_rows FROM timelines t JOIN wikis w ON w.id=t.wiki_id WHERE t.deleted=0`,
      )
      .all();
    for (const r of rows) {
      const lanes = (JSON.parse(r.lanes) as LaneSpec[]).filter((l) => l.kind === 'entity');
      if (!lanes.length) continue;
      // An explicitly saved row counts even while it has no dated marks.
      if (
        lanes.some((l) =>
          Object.entries(l.rows ?? {}).some(([k, on]) => on && k !== 'events' && k !== 'life'),
        )
      ) {
        withFactRows++;
        continue;
      }
      // Only older timelines can also hold implicit rows from their type defaults.
      if (!r.legacy_rows) continue;
      const view = timelineView(svc, r.slug, {
        lanes,
        saved: { lanes, legacy: true },
        asOf: { text: '', spec: { kind: 'unknown' }, present: false, presentText: null },
      });
      if (view.lanes.some((l) => l.rows.some((row) => row.key !== 'events' && row.key !== 'life')))
        withFactRows++;
    }
    return { saved: rows.length, withFactRows };
  },
};

function repairEventFacts(pass: 'roles' | 'dates', words: string): Upgrade {
  return {
    name: 'f1-event-' + pass,
    words,
    run(svc) {
      const revisions: string[] = [];
      let combined = 0;
      for (const w of svc.db.prepare<[], { id: number }>('SELECT id FROM wikis').all()) {
        const filter =
          pass === 'roles'
            ? "f.property IN ('participant','place')"
            : "f.property='date' AND f.contest_id IN (SELECT id FROM contests WHERE state='open')";
        const rows = svc.db
          .prepare<[number], FactRow>(
            `SELECT f.* FROM facts f JOIN entities e ON e.id=f.subject_id
           WHERE e.type_key='event' AND e.deleted=0 AND f.deleted=0 AND f.wiki_id=?
             AND ${filter} ORDER BY f.id`,
          )
          .all(w.id);
        const folds = eventFolds(rows, pass);
        if (!folds.length) continue;
        revisions.push(svc.revisions.repair(w.id, this.name, words, { folds }));
        combined += folds.length;
      }
      return { combined, revisions };
    },
  };
}
export const EVENT_ROLES = repairEventFacts('roles', 'combined duplicate event participants and places');
export const EVENT_DATES = repairEventFacts('dates', 'combined compatible contested event dates');

export const PAGE_TITLES: Upgrade = {
  name: 'f1-page-titles',
  words: 'retracted imported page titles kept as names',
  run(svc) {
    const revisions: string[] = [],
      first: string[] = [];
    let retracted = 0;
    for (const w of svc.db.prepare<[], { id: number }>('SELECT id FROM wikis').all()) {
      const rows = svc.db
        .prepare<[number, string, string], { uid: string; value_text: string }>(
          `
            SELECT f.uid, f.value_text FROM facts f
            JOIN entities e ON e.id=f.subject_id
            JOIN revisions c ON c.id=f.created_rev JOIN revisions u ON u.id=f.updated_rev
            WHERE f.wiki_id=? AND c.author=? AND u.author=? AND e.deleted=0 AND f.deleted=0
              AND f.property IN ('name','alias') AND (f.role IS NULL OR f.role='alias')
              AND f.status='established' AND f.contest_id IS NULL AND instr(f.value_text,' - ')>1
              -- The importer wrote its own unknown bounds on aliases and former names.
              AND (f.start_date IS NULL OR (json_extract(f.start_date,'$.kind')='unknown'
                   AND json_extract(f.start_date,'$.after') IS NULL))
              AND (f.end_date IS NULL OR (json_extract(f.end_date,'$.kind')='unknown'
                   AND json_extract(f.end_date,'$.after') IS NULL))
              AND NOT EXISTS (SELECT 1 FROM facts successor WHERE successor.subject_id=f.subject_id
                  AND successor.deleted=0 AND successor.role='after:'||f.uid)
              AND EXISTS (
                SELECT 1 FROM facts n WHERE n.subject_id=f.subject_id AND n.deleted=0 AND n.property='name'
                  AND n.id<>f.id AND n.value_text=substr(f.value_text,1,instr(f.value_text,' - ')-1)
                  AND (substr(f.value_text,length(n.value_text)+4) IN ('Reference','Index','Character Core')
                    OR EXISTS (SELECT 1 FROM documents d WHERE d.entity_id=e.id AND d.deleted=0
                      AND substr(f.value_text,length(n.value_text)+4) IN
                        (d.name, d.name||' Reference', d.name||' Index', d.name||' Core'))))
            ORDER BY f.id`,
        )
        .all(w.id, IMPORTER, IMPORTER);
      if (!rows.length) continue;
      revisions.push(svc.revisions.repair(w.id, this.name, this.words, { titles: rows.map((f) => f.uid) }));
      retracted += rows.length;
      first.push(...rows.slice(0, 20 - first.length).map((f) => f.value_text));
    }
    return { retracted, first, revisions };
  },
};

export const NAME_PARTS: Upgrade = {
  name: 'f1-name-parts',
  words: 'checked dated names against their given names and surnames',
  run(svc) {
    let raised = 0;
    const revisions: string[] = [];
    const known = svc.db.prepare<[number, string]>(
      "SELECT 1 FROM findings WHERE wiki_id=? AND key=? AND state IN ('open','dismissed')",
    );
    for (const w of svc.db.prepare<[], { id: number }>('SELECT id FROM wikis').all()) {
      const names = checkNameParts(svc.store, w.id)?.found.filter((f) => !known.get(w.id, f.key)) ?? [];
      if (!names.length) continue;
      revisions.push(svc.revisions.repair(w.id, this.name, this.words, { names }));
      raised += names.length;
    }
    return { raised, revisions };
  },
};
export const RECHECK_NAME_PARTS: Upgrade = {
  name: 'r32-recheck-name-parts',
  words: 'rechecked open name findings and closed stale ones',
  run(svc) {
    let checked = 0,
      closed = 0;
    const revisions: string[] = [];
    const open = svc.db.prepare<[number], { id: number; key: string }>(
      "SELECT id,key FROM findings WHERE wiki_id=? AND kind='name' AND state='open' ORDER BY id",
    );
    for (const w of svc.db.prepare<[], { id: number }>('SELECT id FROM wikis ORDER BY id').all()) {
      const rows = open.all(w.id);
      if (!rows.length) continue;
      checked += rows.length;
      const current = new Set(checkNameParts(svc.store, w.id)?.found.map((f) => f.key));
      const staleFindings = rows.filter((f) => !current.has(f.key)).map((f) => f.id);
      if (!staleFindings.length) continue;
      revisions.push(
        svc.revisions.repair(
          w.id,
          this.name,
          `Rechecked ${rows.length} open name findings and closed ${staleFindings.length} that no longer apply (FB-097).`,
          { staleFindings },
        ),
      );
      closed += staleFindings.length;
    }
    return { checked, closed, revisions };
  },
};

export const NAMING_CULTURE: Upgrade = {
  name: 'r32-naming-culture',
  words: 'seeded the naming culture field on character lives',
  run(svc) {
    let had = 0,
      skipped = 0;
    const revisions: string[] = [];
    for (const w of svc.db
      .prepare<[], { id: number; slug: string }>('SELECT id,slug FROM wikis ORDER BY id')
      .all()) {
      const def = svc.store.typeDef(w.id, 'character');
      if (!def?.incarnations || !svc.store.typeDef(w.id, 'incarnation')) {
        skipped++;
        continue;
      }
      if (def.fields.some((f) => f.key === 'naming_culture')) {
        had++;
        continue;
      }
      const types =
        def.fields.find((f) => f.key === 'culture')?.entityTypes ??
        (svc.store.typeDef(w.id, 'culture') ? ['culture'] : undefined);
      const r = svc.edit(
        w.slug,
        {
          author: 'bridge (' + this.name + ')',
          summary:
            'Added naming culture to character lives (FB-096). Existing cultural belonging is unchanged.',
        },
        [
          {
            op: 'add_field',
            type: 'character',
            field: {
              key: 'naming_culture',
              label: 'Naming culture',
              level: 'life',
              value: 'entity',
              ...(types ? { types } : {}),
              single: true,
              about:
                'The culture whose naming customs this life follows. Record belonging separately in culture.',
            },
          },
        ],
      );
      revisions.push(r.revision);
    }
    return { seeded: revisions.length, had, skipped, revisions };
  },
};

/** ADR 0155. Close only open findings. The repair journal checks the closing
 * revision on Revert, so later decisions about a finding take precedence. */
function recheckPass(
  name: string,
  words: string,
  stale: (svc: WikiService, wiki: number) => { checked: number; ids: number[] },
): Upgrade {
  return {
    name,
    words,
    run(svc) {
      let checked = 0,
        closed = 0;
      const revisions: string[] = [];
      for (const w of svc.db.prepare<[], { id: number }>('SELECT id FROM wikis ORDER BY id').all()) {
        const result = stale(svc, w.id);
        checked += result.checked;
        if (!result.ids.length) continue;
        revisions.push(
          svc.revisions.repair(
            w.id,
            name,
            `Checked ${result.checked} and closed ${result.ids.length} stale findings (${name}).`,
            { staleFindings: result.ids },
          ),
        );
        closed += result.ids.length;
      }
      return { checked, closed, revisions };
    },
  };
}

export const DELETED_BLOCK_FINDINGS = recheckPass(
  'fb-098-deleted-blocks',
  'closed findings whose cited blocks were all deleted',
  (svc, wiki) => {
    const rows = svc.db
      .prepare<[number], FindingRow>(
        `SELECT * FROM findings WHERE wiki_id=? AND state='open'
   AND (item_kind='block' OR json_type(details,'$.blocks')='array' OR json_type(details,'$.block')='text')`,
      )
      .all(wiki);
    const block = svc.db.prepare<[string], { deleted: number }>('SELECT deleted FROM blocks WHERE uid=?');
    const ids: number[] = [];
    for (const row of rows) {
      const d = JSON.parse(row.details) as { blocks?: string[]; block?: string; blocksTotal?: number };
      const refs = new Set(d.blocks ?? []);
      if (d.block) refs.add(d.block);
      if (row.item_kind === 'block' && row.item_id !== null) refs.add(svc.store.uidOf('block', row.item_id));
      // A truncated list alone cannot prove there are no remaining passages.
      if (!refs.size || ![...refs].every((uid) => block.get(uid)?.deleted === 1)) continue;
      if (
        (d.blocksTotal ?? 0) > refs.size &&
        (row.entity_id === null ||
          checkCanonDocuments(svc.store, wiki, [row.entity_id]).found.some((f) => f.key === row.key))
      )
        continue;
      ids.push(row.id);
    }
    return { checked: rows.length, ids };
  },
);

export const DESIGN_HISTORY_FINDINGS = recheckPass(
  'fb-102-design-history',
  'rechecked open design-history findings and closed stale ones',
  (svc, wiki) => {
    const rows = svc.db
      .prepare<[number], FindingRow>(
        `SELECT * FROM findings WHERE wiki_id=? AND state='open'
    AND kind='prose' AND json_extract(details,'$.check')='design-history'`,
      )
      .all(wiki);
    const entities = new Set(rows.flatMap((r) => (r.entity_id === null ? [] : [r.entity_id])));
    const found = new Set(checkCanonDocuments(svc.store, wiki, entities).found.map((f) => f.key));
    return { checked: rows.length, ids: rows.filter((r) => !found.has(r.key)).map((r) => r.id) };
  },
);

export const SOURCE_BOUNDARY_FINDINGS = recheckPass(
  'fb-102-source-boundaries',
  'rechecked open design-history findings whose evidence only names excluded source topics',
  (svc, wiki) => {
    const rows = svc.db
      .prepare<[number], FindingRow>(
        `SELECT * FROM findings WHERE wiki_id=? AND state='open' AND kind='prose'
         AND entity_id IS NOT NULL AND item_kind IS NULL AND key LIKE 'prose:%:design-history'
         AND json_extract(details,'$.check')='design-history'`,
      )
      .all(wiki)
      .filter((row) => {
        const { found, total } = JSON.parse(row.details) as {
          found?: Parameters<typeof wasSourceExclusion>[0][];
          total?: number;
        };
        return (
          Array.isArray(found) &&
          found.length > 0 &&
          found.length === total &&
          found.every(wasSourceExclusion)
        );
      });
    const entities = new Set(rows.map((row) => row.entity_id!));
    const found = new Set(checkCanonDocuments(svc.store, wiki, entities).found.map((f) => f.key));
    return { checked: rows.length, ids: rows.filter((r) => !found.has(r.key)).map((r) => r.id) };
  },
);

// Untouched participant facts would otherwise keep findings raised by the former rule.
export const PRE_FOUNDING_FINDINGS: Upgrade = {
  name: 'fb-123-124-pre-founding-findings',
  words: 'rechecked open before-founding findings for prospective participation',
  run(svc) {
    const rows = svc.db
      .prepare<string[], FindingRow>(
        `SELECT fi.* FROM findings fi
         JOIN facts p ON fi.item_kind = 'fact' AND p.id = fi.item_id
         JOIN entities e ON e.id = p.value_entity
        WHERE fi.kind = 'lifespan' AND fi.state = 'open' AND fi.key = 'lifespan:' || p.uid || ':before'
          AND p.deleted = 0 AND p.property = 'participant' AND p.role IN (${PRE_FOUNDING_ROLES.map(() => '?').join(', ')})
          AND e.type_key IN ('institution', 'polity')`,
      )
      .all(...PRE_FOUNDING_ROLES);
    const { checked, resolved } = recheckFindings(
      svc.store,
      rows,
      'Explicit conception and planning stages may precede founding (FB-123 and FB-124).',
    );
    return { checked, resolved: resolved.length, stillOpen: checked - resolved.length };
  },
};

/**
 * FB-135 (the owner's decisions of 22 December 2026): each entity field given its reverse label, the one its facts are
 * listed under on the page they point at (the reader's “Holders and members” tab): `office` Holders, `member_of`
 * Members, `allegiance` Sworn to it (a polity's: Sworn polities), and the rest in the same plain style
 * ({@link DEFAULT_INVERSES}). A type change (one revision per wiki, signed `bridge (fb-135-inverse-labels)`, on Review
 * with Revert); a field that has one already, or whose key has no usual reverse, is left alone. A life-level field's
 * copy on `incarnation` follows its person type's change. No fact changes. Signed by the bridge so that it is
 * mechanical: a label asks nothing new of a type's pages, so none is made due for enrichment by it (and
 * `latestTypeEdit` leaves labels out of what it compares, for the owner's later changes). Logs the fields named (the
 * changes made: a mirrored copy is not counted again), those that had one, and those left without.
 */
export const INVERSE_LABELS: Upgrade = {
  name: 'fb-135-inverse-labels',
  words: 'entity fields given the label their facts are listed under on the page they point at',
  run(svc) {
    const wikis = svc.db
      .prepare<[], { id: number; slug: string }>('SELECT id, slug FROM wikis ORDER BY id')
      .all();
    let named = 0;
    let had = 0;
    let unnamed = 0;
    for (const w of wikis) {
      const types = svc.store.typeKeys(w.id);
      // A life-level field changed on its person type is changed on `incarnation` with it.
      const mirrored = new Set(
        types.flatMap((t) => {
          const d = t === 'incarnation' ? null : svc.store.typeDef(w.id, t);
          return d?.incarnations ? d.fields.filter((f) => f.level === 'incarnation').map((f) => f.key) : [];
        }),
      );
      const ops: { op: 'change_field'; type: string; field: string; inverse: string }[] = [];
      for (const type of types) {
        const def = svc.store.typeDef(w.id, type);
        if (!def) continue;
        for (const f of def.fields) {
          if (f.value !== 'entity') continue;
          if (f.inverse) {
            had++;
            continue;
          }
          const inverse = defaultInverse(type, def, f);
          if (!inverse) {
            unnamed++;
            continue;
          }
          // Counted on its person type, whose change it follows; `named` counts the changes made.
          if (type === 'incarnation' && mirrored.has(f.key)) continue;
          named++;
          ops.push({ op: 'change_field', type, field: f.key, inverse });
        }
      }
      if (!ops.length) continue;
      svc.edit(
        w.slug,
        {
          author: 'bridge (fb-135-inverse-labels)',
          summary:
            'Reverse labels (FB-135; the owner’s decisions of 22 December 2026): each entity field names how its facts are listed on the page they point at',
        },
        ops,
      );
    }
    return { wikis: wikis.length, named, had, unnamed };
  },
};

/**
 * FB-152 (issue #310): a person already in an event twice (the same record, or the person and one of the person's
 * lives), each given a finding of kind `overlap`, as the live check now raises when an event's participants change.
 * Nothing is changed: no canon, no revision, no page made due for enrichment. Joined roles need a reader's eye, so the
 * finding hands each to an agent. Logs the events with a repeat and the findings raised.
 */
export const PARTICIPANT_REPEATS: Upgrade = {
  name: 'fb152-participant-repeats',
  words:
    'people already in an event twice (as the person and as a life, or one record twice) each given a finding',
  run(svc) {
    let events = 0;
    let found = 0;
    let raised = 0;
    for (const w of svc.db.prepare<[], { id: number }>('SELECT id FROM wikis ORDER BY id').all()) {
      const ids = svc.db
        .prepare<[number], { id: number }>(
          `SELECT f.id FROM facts f JOIN entities e ON e.id = f.subject_id
            WHERE f.wiki_id = ? AND f.property = 'participant' AND f.deleted = 0
              AND e.type_key = 'event' AND e.deleted = 0 ORDER BY f.id`,
        )
        .all(w.id)
        .map((r) => r.id);
      const o = participantRepeatFindings(svc.store, ids);
      events += new Set(o.found.map((f) => f.entity)).size;
      found += o.found.length;
      raised += new Findings(svc.store).reconcile(w.id, null, { kinds: [], items: new Set() }, o.found).raised
        .length;
    }
    return { events, repeats: found, raised };
  },
};

/**
 * WRITE-5 (issue #303, part 3): a date that moved from one event to another (a merge of events, or its revert) left
 * what counts from the event it left counting from the old date, because only the event it arrived at was
 * recalculated. Every fact anchored to an event is recalculated once through the ordinary `recompute`, passes repeated
 * while an anchored event's own date moves. Positions only: no stored date changes, no revision, no page made due for
 * enrichment, no finding or question raised (a date that cannot be placed is counted and left as it is). Logs the
 * facts examined, those that moved and those that could not be placed.
 */
export const ANCHORED_DATES_RECALCULATED: Upgrade = {
  name: 'write5-anchored-dates-recalculated',
  words:
    'every date anchored to an event recalculated (positions only), after the fix to merged events’ dates',
  run(svc) {
    let examined = 0;
    const moved = new Set<number>();
    const unplaced = new Set<number>();
    for (const w of svc.db.prepare<[], { id: number }>('SELECT id FROM wikis ORDER BY id').all()) {
      const anchored = svc.db.prepare<[number], { id: number }>(
        `SELECT DISTINCT f.id FROM facts f JOIN refs r ON r.from_kind = 'fact' AND r.from_id = f.id AND r.rel = 'anchor'
          WHERE f.wiki_id = ? AND f.deleted = 0 ORDER BY f.id`,
      );
      const ids = anchored.all(w.id).map((r) => r.id);
      examined += ids.length;
      for (let pass = 0; pass < 50; pass++) {
        let changed = 0;
        for (const id of ids) {
          if (unplaced.has(id)) continue;
          try {
            if (svc.store.recompute(w.id, svc.store.fact(id))) {
              changed++;
              moved.add(id);
            }
          } catch (e) {
            if (!(e instanceof DateProblem)) throw e;
            unplaced.add(id);
          }
        }
        if (changed === 0) break;
      }
    }
    return { examined, moved: moved.size, unplaced: unplaced.size };
  },
};

/**
 * WRITE-4b (issue #423; ADR 0169, amended on the owner's decision of 25 December 2026): since migration 0056, reverting
 * the revision that made a ruling withdraws it. A ruling made by an answer (`answer_question`, from an agent or the
 * owner's Questions page) whose revision was reverted before then is still standing, though its question reopened. Each
 * such ruling is withdrawn now, in one revision per wiki by the bridge, on Review and revertible as a whole: a
 * withdrawal row per ruling, naming this revision, written as a side effect (reverting it puts every ruling back). A
 * revision counts as reverted while a revert of it stands. Nothing else changes: questions, answers, facts, prose and
 * scopes stay; what rests on a ruling stays, and the revision's words list it. A ruling recorded with `wiki_ruling`
 * whose revision was reverted before 0056 is left standing (the owner's decision covers answers only) and counted, for
 * the owner to decide. Runs before the server listens; the rulings are few, so it is one revision.
 */
export const REVERTED_ANSWERS_RULINGS: Upgrade = {
  name: 'write4b-reverted-answers-rulings-withdrawn',
  words: 'rulings whose answers were reverted before WRITE-4 withdrawn (one revision, revertible)',
  run(svc) {
    const t0 = performance.now();
    const db = svc.db;
    const none = { checked: 0, withdrawn: 0, rulings: [], revisions: [], rulingsLeft: 0, left: [] };
    if (!hasWikiTable(db, 'ruling_withdrawals')) return { ...none, ms: 0 };
    const standingRevert = standingReverts(svc);
    const candidates = db.prepare<
      [number],
      { id: number; uid: string; summary: string; created_rev: number; answer: number }
    >(
      `SELECT r.id, r.uid, r.summary, r.created_rev,
              EXISTS (SELECT 1 FROM json_each(v.ops) j WHERE json_extract(j.value, '$.op') = 'answer_question') AS answer
         FROM rulings r JOIN revisions v ON v.id = r.created_rev
        WHERE r.wiki_id = ? AND v.state IN ('applied', 'verified') AND ${rulingStands(db)}
        ORDER BY r.id`,
    );
    let checked = 0;
    const withdrawn: string[] = [];
    const left: string[] = [];
    const revisions: string[] = [];
    for (const w of db.prepare<[], { id: number }>('SELECT id FROM wikis ORDER BY id').all()) {
      const rows = candidates.all(w.id);
      checked += rows.length;
      const these = rows.filter((r) => standingRevert(r.created_rev));
      for (const r of these) if (!r.answer) left.push(r.uid);
      const toWithdraw = these.filter((r) => r.answer);
      if (!toWithdraw.length) continue;
      const words = toWithdraw.map((r) => {
        const resting = restingOnRuling(db, r.id, r.uid);
        return `${r.uid} (“${r.summary}”)${resting.length ? `, on which ${resting.join(', ')} still ${resting.length === 1 ? 'rests' : 'rest'}` : ''}`;
      });
      revisions.push(
        svc.revisions.repair(
          w.id,
          this.name,
          `Withdrew ${toWithdraw.length === 1 ? 'the ruling' : `${toWithdraw.length} rulings`} whose answer${toWithdraw.length === 1 ? ' was' : 's were'} reverted before reverting an answer withdrew its ruling (ADR 0169): ${words.join('; ')}. ${toWithdraw.length === 1 ? 'It is' : 'They are'} kept, and can't be cited again; what rests on ${toWithdraw.length === 1 ? 'it stays' : 'them stays'}. Revert this to put ${toWithdraw.length === 1 ? 'it' : 'them'} back.`,
          { rulings: toWithdraw.map((r) => r.id) },
        ),
      );
      withdrawn.push(...toWithdraw.map((r) => r.uid));
    }
    return {
      checked,
      withdrawn: withdrawn.length,
      rulings: withdrawn,
      revisions,
      rulingsLeft: left.length,
      left,
      ms: Math.round(performance.now() - t0),
    };
  },
};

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
  PROSE_NAMING_RULE,
  IDENTITY_COPY_RETIRED,
  ESCAPED_MENTIONS,
  STORED_OVERLAPS,
  LIFELONG_FIELDS,
  UNDATED_OVERLAPS,
  ANCHOR_TEXT_REMOVED,
  IMAGE_TITLES_UNDATED,
  CALENDAR_SECONDS,
  STORED_SAME_EVENTS,
  MAP_TYPE_DEFINED,
  SAME_EVENT_OCCASIONS,
  ANSWERS_CARRIED_OUT,
  W4H_CHECKS_RECHECK,
  MENTION_MARKS_REPAIRED,
  QUESTIONS_WITHDRAWN,
  NAMES_ONE_AT_A_TIME,
  CANON_CHECKS,
  AUTOMATIC_DOCUMENT_ORDER,
  DATES_RECHECKED,
  EVENT_CATEGORIES,
  CHECKLISTS_SEEDED,
  EVENT_AFTER,
  SAVED_FACT_ROWS,
  EVENT_ROLES,
  EVENT_DATES,
  PAGE_TITLES,
  NAME_PARTS,
  RECHECK_NAME_PARTS,
  NAMING_CULTURE,
  DELETED_BLOCK_FINDINGS,
  DESIGN_HISTORY_FINDINGS,
  WIKI_DASHES,
  MISSING_MAPS,
  ENRICHMENT_INFERRED,
  ENRICHMENT_CHECKS_REDERIVED,
  ENRICHMENT_CHECKS_REAL_CHANGES,
  SIDE_EFFECTS_SLIMMED,
  PRE_FOUNDING_FINDINGS,
  SOURCE_BOUNDARY_FINDINGS,
  ENRICHMENT_RUN_CHECKS_CLOSED,
  INVERSE_LABELS,
  IMAGE_ARTISTS_FROM_TITLES,
  // CAL-1 (ADR 0163): Highsun and Redfall given thirty days.
  KUMIKAN_768_DAY_YEAR,
  // TOOL-5: the revisions past enrichment records cite are enrichment.
  ENRICHMENT_CITATIONS_MARKED,
  // FB-152: people already in an event twice, as findings.
  PARTICIPANT_REPEATS,
  // WRITE-5: dates anchored to an event recalculated, after the fix to a merged event's dates.
  ANCHORED_DATES_RECALCULATED,
  // WRITE-4b: rulings of answers reverted before WRITE-4 withdrawn.
  REVERTED_ANSWERS_RULINGS,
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
    const { counts, ms } = svc.db.transaction(() => {
      const began = performance.now();
      const c = u.run(svc, ctx);
      const took = Math.round(performance.now() - began);
      record.run(u.name, svc.store.now(), JSON.stringify({ ...c, ms: took }));
      return { counts: c, ms: took };
    })();
    out.push({ name: u.name, words: u.words, counts, ms });
  }
  return out;
}
