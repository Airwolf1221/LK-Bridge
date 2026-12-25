/**
 * FB-149 (part 2, issue #286, ADR 0168): migration 0055 indexes fact notes and roles (`facts_extra_fts`) and open
 * unresolved points (`points_fts`), fills both from what is stored, and keeps them in step on insert, update and delete.
 * Deleted facts, settled points and withdrawn points stay out. Fixture world only.
 */
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { runMigrations } from '../../src/db/migrate.js';
import { wikiMigrationsDir } from '../../src/wiki/db.js';
import { WikiService } from '../../src/wiki/service.js';
import { frozenDb } from './frozen/worlds.js';
import { WIKI } from './helpers.js';
import { OWNER } from './w5a-tools.js';

it('0055 fills the note, role and point indexes from stored rows, and its triggers keep them in step', () => {
  const db = frozenDb('fixture');
  const dir = mkdtempSync(join(tmpdir(), 'm0055-'));
  try {
    for (const file of readdirSync(wikiMigrationsDir()).filter((f) => f < '0055'))
      copyFileSync(join(wikiMigrationsDir(), file), join(dir, file));
    runMigrations(db, dir);
    const svc = new WikiService(db, { now: () => 1900000000000 });
    // Stored before 0055: a note, a role, a deleted fact's note, and open, settled and withdrawn points.
    const r = svc.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$b', type: 'event', name: 'Siege of Corvel' },
      { op: 'create_entity', ref: '$m', type: 'character', name: 'Ilsabet' },
      { op: 'create_entity', ref: '$gone', type: 'character', name: 'Ilsabet the Elder' },
      {
        op: 'set_fact',
        ref: '$p',
        subject: '$b',
        property: 'participant',
        value: { entity: '$m' },
        role: 'Brannoch’s envoy',
        note: 'Brannoch sent her.',
      },
      {
        op: 'set_fact',
        ref: '$q',
        subject: '$b',
        property: 'participant',
        value: { entity: '$gone' },
        note: 'Brannoch again.',
      },
      { op: 'record_point', ref: '$open', entity: '$b', text: 'Where Brannoch stood is unknown.' },
      { op: 'record_point', ref: '$settled', entity: '$b', text: 'Did Brannoch live?' },
    ]).refs as Record<string, string>;
    svc.edit(WIKI, OWNER, [
      { op: 'retract_fact', fact: r.$q! },
      { op: 'settle_point', point: r.$settled!, settlement: 'He did.' },
    ]);
    const factId = (uid: string) => svc.store.fact(uid).id;
    const pointId = (uid: string) =>
      (db.prepare('SELECT id FROM points WHERE uid = ?').get(uid) as { id: number }).id;

    for (const file of readdirSync(wikiMigrationsDir()).filter((f) => f >= '0055'))
      copyFileSync(join(wikiMigrationsDir(), file), join(dir, file));
    runMigrations(db, dir);

    const facts = (q: string) =>
      (
        db
          .prepare('SELECT rowid AS id FROM facts_extra_fts WHERE facts_extra_fts MATCH ? ORDER BY rowid')
          .all(q) as {
          id: number;
        }[]
      ).map((x) => x.id);
    const points = (q: string) =>
      (
        db.prepare('SELECT rowid AS id FROM points_fts WHERE points_fts MATCH ? ORDER BY rowid').all(q) as {
          id: number;
        }[]
      ).map((x) => x.id);
    // Filled: the live fact by its note and by its role; the retracted one and the settled point left out.
    expect(facts('note : Brannoch')).toEqual([factId(r.$p!)]);
    expect(facts('role : envoy')).toEqual([factId(r.$p!)]);
    expect(points('Brannoch')).toEqual([pointId(r.$open!)]);
    // Every live fact with a note or role went in (the fixture's own notes too), and every open point.
    const n = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
    expect(n('SELECT COUNT(*) AS n FROM facts_extra_fts_docsize')).toBe(
      n('SELECT COUNT(*) AS n FROM facts WHERE deleted = 0 AND (note IS NOT NULL OR role IS NOT NULL)'),
    );
    expect(n('SELECT COUNT(*) AS n FROM facts_extra_fts_docsize')).toBeGreaterThan(2);
    expect(n('SELECT COUNT(*) AS n FROM points_fts_docsize')).toBe(
      n("SELECT COUNT(*) AS n FROM points WHERE state = 'open'"),
    );
    db.prepare("INSERT INTO facts_extra_fts (facts_extra_fts) VALUES ('integrity-check')").run();
    db.prepare("INSERT INTO points_fts (points_fts) VALUES ('integrity-check')").run();

    // Insert: a new fact with a role, a new point.
    const s = svc.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$h', type: 'character', name: 'Odwen' },
      {
        op: 'set_fact',
        ref: '$n',
        subject: r.$b!,
        property: 'participant',
        value: { entity: '$h' },
        role: 'herald',
      },
      { op: 'record_point', ref: '$new', entity: r.$m!, text: 'Whom the herald served.' },
    ]).refs as Record<string, string>;
    expect(facts('role : herald')).toEqual([factId(s.$n!)]);
    expect(points('herald')).toEqual([pointId(s.$new!)]);
    // Update: a note changed, a role changed, a point's words changed, a point settled and opened again.
    svc.edit(WIKI, OWNER, [
      { op: 'set_fact', fact: r.$p!, note: 'Sent by the council.' },
      { op: 'set_fact', fact: s.$n!, role: 'crier' },
    ]);
    expect(facts('note : Brannoch')).toEqual([]);
    expect(facts('note : council')).toEqual([factId(r.$p!)]);
    expect(facts('role : herald')).toEqual([]);
    expect(facts('role : crier')).toEqual([factId(s.$n!)]);
    db.prepare('UPDATE points SET text = ? WHERE id = ?').run('Whom the crier served.', pointId(s.$new!));
    expect(points('herald')).toEqual([]);
    expect(points('crier')).toEqual([pointId(s.$new!)]);
    const settled = svc.edit(WIKI, OWNER, [
      { op: 'settle_point', point: s.$new!, settlement: 'The council.' },
    ]);
    expect(points('crier')).toEqual([]);
    svc.revert(WIKI, settled.revision, OWNER);
    expect(points('crier')).toEqual([pointId(s.$new!)]);
    // Retracted (deleted), the fact leaves the index.
    svc.edit(WIKI, OWNER, [{ op: 'retract_fact', fact: s.$n! }]);
    expect(facts('role : crier')).toEqual([]);
    // Delete: rows removed outright leave both indexes.
    db.pragma('foreign_keys = OFF');
    db.prepare('DELETE FROM facts WHERE id = ?').run(factId(r.$p!));
    db.prepare('DELETE FROM points WHERE id = ?').run(pointId(s.$new!));
    db.pragma('foreign_keys = ON');
    expect(facts('note : council')).toEqual([]);
    expect(points('crier')).toEqual([]);
    db.prepare("INSERT INTO facts_extra_fts (facts_extra_fts) VALUES ('integrity-check')").run();
    db.prepare("INSERT INTO points_fts (points_fts) VALUES ('integrity-check')").run();
    svc.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
