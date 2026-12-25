import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { defaultMigrationsDir, runMigrations } from '../../src/db/migrate.js';
import { openDatabase } from '../../src/db/open.js';

it.each(['undated_events', 'narrative_kind'])('upgrades a database that used 5500 for %s', (name) => {
  const dir = mkdtempSync(join(tmpdir(), 'undated-upgrade-'));
  const db = openDatabase(':memory:');
  try {
    const source = defaultMigrationsDir();
    for (const file of readdirSync(source))
      if (file.endsWith('.sql') && file.slice(0, 4) < '5499') cpSync(join(source, file), join(dir, file));
    const undated = name === 'undated_events';
    const oldFile = '5500_' + name + '.sql';
    cpSync(join(source, undated ? '5510_undated_events.sql' : oldFile), join(dir, oldFile));
    runMigrations(db, dir);
    if (undated) {
      db.exec("INSERT INTO projects (id, name, created_at, updated_at) VALUES ('p','test',1,1)");
      db.exec("INSERT INTO undated_decisions VALUES ('p','key','unresolved',NULL,NULL,'keep','editor')");
      db.exec("INSERT INTO undated_reports VALUES ('p','key','editor','date unknown','keep')");
    }
    const { applied } = runMigrations(db);
    expect(applied).toEqual([
      '5499_undated_migration_number.sql',
      undated ? '5500_narrative_kind.sql' : '5510_undated_events.sql',
      '5520_skills_operations.sql',
      '5530_skills_pending_job.sql',
      // v3 F15 (ADR 0090): the split journal.
      '5540_chronology_splits.sql',
      '5600_skill_trees.sql', // T1 (ADR 0091)
      '5610_skill_tree_centre.sql', // T1.1: a centre anchor in the layout
      '5620_skill_tree_suggestions.sql', // T2 (ADR 0092): agents' suggestions
      '5700_inconsistencies.sql', // I1 (ADR 0094): retired descriptions, agents' reports, the owner's decisions
      '5710_sandbox_background.sql', // P1 (ADR 0095): the test world as a background sandbox
      '5720_inconsistency_digests.sql', // I1.1 (ADR 0096): the stored subject digests
      '5730_inconsistencies_decide_and_cleanup.sql', // I1.2 (ADR 0097): decided sides, legacy dates, clean-up
      '5740_retire_system.sql', // R1 (ADR 0098): the System's tables archived and dropped
      '5750_edits_on_formatted_text.sql', // C1.1 (ADR 0099): clean-up exclusions, negated-mention links, re-planned items
      '5760_answers_and_corrections.sql', // I1.3 (ADR 0102): answers, Not now, per-passage corrections, refused blocks
      '5770_sweep_lessons.sql', // I1.4 (ADR 0103): drop-in terms and explanations, reports reopened, structured proposals
      '5780_database_upkeep.sql', // OPS2 (ADR 0112): pruned payloads and retag pages, the upkeep results
      '5790_process_start_times.sql', // OPS3 (ADR 0115): each off-site run's process start time
      '5800_lk_archive.sql', // OPS4 (ADR 0137): the record of LegendKeeper's archived history
      '5890_feedback_drive_export.sql', // OPS5 (ADR 0148): the feedback log's export on Google Drive
      '5900_offsite_image_deletions.sql', // FB-140 part 2 (ADR 0162): images deleted for good, removed from Drive
      '5910_wiki_installation.sql', // BACKUP-1 (issue #321): the record that this installation has a wiki
      '5920_propose_becomes_read.sql', // DASH-4 (issue #326): a stored propose becomes read
    ]);
    if (undated) {
      expect(db.prepare('SELECT * FROM undated_decisions').get()).toMatchObject({
        key: 'key',
        decision: 'unresolved',
        note: 'keep',
      });
      expect(db.prepare('SELECT * FROM undated_reports').get()).toMatchObject({
        key: 'key',
        actor: 'editor',
        quote: 'date unknown',
      });
    }
    expect(runMigrations(db).applied).toEqual([]);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
