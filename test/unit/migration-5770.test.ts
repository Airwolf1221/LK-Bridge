/**
 * I1.4 (ADR 0103): migration 5770 on a database as I1.3 left it.
 *
 * - Retired descriptions (parts 1 and 9): every replacement becomes the explanation; it is the replacement term too
 *   only where it is a short name-like phrase. The live case, the Mehrana & Halime Source Boundaries' replacement
 *   ("Mehrana's Second-life birth as … younger sister of Leyla–527 life"), is an explanation only; an over-long value
 *   (more than the old dashboard's 300 characters) is kept whole as the explanation.
 * - "Fixed" (part 2): a report with several losing passages that one Fix closed before I1.3 (ir_46d971d5's shape) is
 *   open again; a report closed by its correction rows, one with a single losing passage and one under the owner's
 *   "Something else" stay as they are.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { defaultMigrationsDir, runMigrations } from '../../src/db/migrate.js';
import { openDatabase } from '../../src/db/open.js';

/**
 * The rule migration 5770 applies (it was `isDropIn` in src/inconsistencies/limits.ts, which W7a.4 removed with the
 * engine): a short name-like phrase, at most four words, no sentence punctuation, at most 80 characters.
 */
const isDropIn = (v: string): boolean => {
  const t = v.trim();
  return (
    t !== '' &&
    t.length <= 80 &&
    t.split(/\s+/u).filter((w) => w !== '').length <= 4 &&
    !/[.,;:!?…()]/u.test(t) &&
    !/\n/u.test(t)
  );
};

const MEHRANA_HALIME =
  "Mehrana's Second-life birth as the younger sister of Leyla, in the 527 life; the earlier source boundary between Mehrana and Halime is withdrawn.";
const LONG = `${'The Qishen line replaced the old naming throughout the Steppe sources, '.repeat(6)}and nothing else.`;

it('splits replacements into a drop-in and an explanation, and reopens reports one Fix closed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lkb-5770-'));
  const before = join(dir, 'before');
  const db = openDatabase(join(dir, 'bridge.db'));
  try {
    const all = defaultMigrationsDir();
    mkdirSync(before);
    for (const f of readdirSync(all))
      if (f.endsWith('.sql') && f < '5770') copyFileSync(join(all, f), join(before, f));
    runMigrations(db, before);
    db.prepare("INSERT INTO projects (id, name, created_at, updated_at) VALUES ('p1', 'p', 0, 0)").run();
    const decl = db.prepare(
      `INSERT INTO retired_descriptions (id, project_id, subject, authority_page_ids, terms, replacement, created_at,
         created_by, updated_at, updated_by) VALUES (?, 'p1', 'Mehrana', '["pa"]', '["x"]', ?, 0, 'o', 0, 'o')`,
    );
    decl.run('rd_name', 'Mehrana al-Azraq');
    decl.run('rd_word', 'Qishen');
    decl.run('rd_live', MEHRANA_HALIME);
    decl.run('rd_long', LONG);
    decl.run('rd_none', '');
    decl.run('rd_five', 'one two three four five');
    const report = db.prepare(
      `INSERT INTO inconsistency_reports (id, project_id, subject, subject_key, aspect, conflict, reasoning,
         authority_page_id, passages, dedupe_key, state, principal_id, principal_label, run, created_at, answer)
       VALUES (?, 'p1', 'Azar', 'page:az', 'title', 'c', 'r', 'pa', ?, ?, 'fixed', 'a', 'A', 'r', 0, ?)`,
    );
    const stale = (n: number) =>
      JSON.stringify([
        { passageId: 'pauth', role: 'authority', text: 'a' },
        ...Array.from({ length: n }, (_, k) => ({ passageId: `ps${k}`, role: 'stale', text: `s${k}` })),
      ]);
    report.run('ir_46d971d5', stale(5), 'k1', null); // one Fix closed it before I1.3
    report.run('ir_single', stale(1), 'k2', null); // one losing passage: truly fixed
    report.run('ir_rows', stale(3), 'k3', null); // closed by its rows (I1.3)
    report.run('ir_other', stale(2), 'k4', JSON.stringify({ kind: 'other', side: [], note: 'x', at: 'now' }));
    const decision = db.prepare(
      `INSERT INTO inconsistency_decisions (project_id, item_key, source, decision, note, decided_at, decided_by)
       VALUES ('p1', ?, 'agent', 'fixed', ?, 0, 'owner')`,
    );
    for (const id of ['ir_46d971d5', 'ir_single', 'ir_rows', 'ir_other'])
      decision.run(`ir:${id}`, '“a” → “b”');
    const row = db.prepare(
      `INSERT INTO inconsistency_corrections (project_id, item_key, passage_id, page_id, page_name, text, state,
         created_at, updated_at) VALUES ('p1', 'ir:ir_rows', ?, 'pg', 'P', 't', 'corrected', 0, 0)`,
    );
    for (const k of [0, 1, 2]) row.run(`ps${k}`);

    const r = runMigrations(db);
    expect(r.applied).toEqual([
      '5770_sweep_lessons.sql',
      '5780_database_upkeep.sql', // OPS2 (ADR 0112) after it
      '5790_process_start_times.sql', // OPS3 (ADR 0115)
      '5800_lk_archive.sql', // OPS4 (ADR 0137)
      '5890_feedback_drive_export.sql', // OPS5 (ADR 0148)
      '5900_offsite_image_deletions.sql', // FB-140 part 2 (ADR 0162)
      '5910_wiki_installation.sql', // BACKUP-1 (issue #321)
      '5920_propose_becomes_read.sql', // DASH-4 (issue #326)
    ]);
    const d = (id: string) =>
      db
        .prepare('SELECT replacement_term AS term, explanation FROM retired_descriptions WHERE id = ?')
        .get(id) as { term: string; explanation: string };
    expect(d('rd_name')).toEqual({ term: 'Mehrana al-Azraq', explanation: 'Mehrana al-Azraq' });
    expect(d('rd_word')).toEqual({ term: 'Qishen', explanation: 'Qishen' });
    expect(d('rd_live')).toEqual({ term: '', explanation: MEHRANA_HALIME });
    expect(d('rd_long')).toEqual({ term: '', explanation: LONG.trim() });
    expect(LONG.length).toBeGreaterThan(300);
    expect(d('rd_none')).toEqual({ term: '', explanation: '' });
    expect(d('rd_five')).toEqual({ term: '', explanation: 'one two three four five' });
    // The migration's rule is the bridge's own.
    const values: Record<string, string> = {
      rd_name: 'Mehrana al-Azraq',
      rd_word: 'Qishen',
      rd_live: MEHRANA_HALIME,
      rd_long: LONG,
      rd_five: 'one two three four five',
    };
    for (const [id, v] of Object.entries(values)) expect(isDropIn(v), id).toBe(d(id).term !== '');

    const state = (id: string) =>
      (db.prepare('SELECT state FROM inconsistency_reports WHERE id = ?').get(id) as { state: string }).state;
    const decided = (id: string) =>
      db.prepare("SELECT decision FROM inconsistency_decisions WHERE item_key = 'ir:' || ?").get(id) as
        { decision: string } | undefined;
    expect(state('ir_46d971d5')).toBe('open');
    expect(decided('ir_46d971d5')).toBeUndefined();
    for (const id of ['ir_single', 'ir_rows', 'ir_other']) {
      expect(state(id), id).toBe('fixed');
      expect(decided(id)?.decision, id).toBe('fixed');
    }
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
