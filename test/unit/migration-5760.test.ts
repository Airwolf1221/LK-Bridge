/**
 * I1.3 (ADR 0102): migration 5760 on a database as I1.2 / C1.1 left it. A clean-up proposal that failed with
 * INVALID_CONTENT goes back to open, with the reason; one that failed otherwise stays failed. A decision or report the
 * owner dismissed reads as "Not a conflict" (intentional). Nothing else is lost.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { defaultMigrationsDir, runMigrations } from '../../src/db/migrate.js';
import { openDatabase } from '../../src/db/open.js';

it('reopens INVALID_CONTENT proposals with the reason; Dismissed becomes Not a conflict', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lkb-5760-'));
  const before = join(dir, 'before');
  const db = openDatabase(join(dir, 'bridge.db'));
  try {
    const all = defaultMigrationsDir();
    mkdirSync(before);
    for (const f of readdirSync(all))
      if (f.endsWith('.sql') && f < '5760') copyFileSync(join(all, f), join(before, f));
    runMigrations(db, before);
    db.prepare("INSERT INTO projects (id, name, created_at, updated_at) VALUES ('p1', 'p', 0, 0)").run();
    const proposal = db.prepare(
      `INSERT INTO cleanup_proposals (id, project_id, page_id, page_name, document_id, edits, accounting, removed_text,
         text_hash, state, error, job_id, principal_id, principal_label, run, created_at)
       VALUES (?, 'p1', 'ayul0001', 'Ayullid Caliphate - Polity', 'doc1', '{}', '{}', 'x', ?, 'failed', ?, 'job_1',
         'agent', 'Agent', 'r1', 0)`,
    );
    proposal.run(
      'cp_bad',
      'h1',
      'LegendKeeper answered 400 INVALID_CONTENT: Invalid content for block ap0000001.',
    );
    proposal.run('cp_412', 'h2', 'The page changed since it was read (412).');
    db.prepare(
      `INSERT INTO inconsistency_decisions (project_id, item_key, source, decision, decided_at, decided_by)
       VALUES ('p1', 'ir:ir_1', 'agent', 'dismissed', 0, 'owner')`,
    ).run();
    db.prepare(
      `INSERT INTO inconsistency_reports (id, project_id, subject, subject_key, aspect, conflict, reasoning,
         authority_page_id, passages, dedupe_key, state, principal_id, principal_label, run, created_at)
       VALUES ('ir_1', 'p1', 'Mehrana', 'page:m', 'eyes', 'grey or amber', 'r', 'pa', '[]', 'k', 'dismissed', 'a', 'A',
         'r', 0)`,
    ).run();
    const r = runMigrations(db);
    expect(r.applied).toEqual(['5760_answers_and_corrections.sql']);
    const row = (id: string) =>
      db.prepare('SELECT state, error, job_id, refused FROM cleanup_proposals WHERE id = ?').get(id) as {
        state: string;
        error: string;
        job_id: string | null;
        refused: string;
      };
    expect(row('cp_bad')).toMatchObject({ state: 'open', job_id: null, refused: '[]' });
    expect(row('cp_bad').error).toMatch(
      /^Reopened: LegendKeeper refused the earlier write \(.*INVALID_CONTENT/u,
    );
    expect(row('cp_bad').error).toMatch(/Accept again, or Edit and apply\.$/u);
    expect(row('cp_412')).toMatchObject({ state: 'failed', job_id: 'job_1' });
    expect(
      (
        db.prepare("SELECT decision FROM inconsistency_decisions WHERE item_key = 'ir:ir_1'").get() as {
          decision: string;
        }
      ).decision,
    ).toBe('intentional');
    expect(
      db.prepare("SELECT state, linked_item FROM inconsistency_reports WHERE id = 'ir_1'").get() as {
        state: string;
        linked_item: string | null;
      },
    ).toEqual({ state: 'intentional', linked_item: null });
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
