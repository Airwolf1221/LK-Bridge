import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultMigrationsDir, runMigrations } from '../../src/db/migrate.js';
import { openDatabase, type Db } from '../../src/db/open.js';

/**
 * Migration 5300 rebuilds `agent_profiles` (a new kind in its CHECK, a `deleted_at` column, a partial unique index on
 * the label). Grants and personal access tokens reference it (`profile_id`, a foreign key), consent codes and history
 * hold its ids and labels. This starts from a database at the migration before it, with every kind of row that
 * points at a profile, runs 5300, and checks nothing was lost, changed or left dangling.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** The migrations before 5300 only, in a directory of their own. */
function migrationsBefore5300(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mig5300-'));
  dirs.push(dir);
  for (const f of readdirSync(defaultMigrationsDir())) {
    if (f.endsWith('.sql') && f.slice(0, 4) < '5300') cpSync(join(defaultMigrationsDir(), f), join(dir, f));
  }
  return dir;
}

type Row = Record<string, unknown>;

/** Every row of every table but `agent_profiles` and the migration log, as JSON, for a before-and-after comparison. */
function dump(db: Db): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const tables = db
    .prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
         AND name NOT IN ('agent_profiles', 'schema_migrations') ORDER BY name`,
    )
    .all() as { name: string }[];
  for (const { name } of tables) {
    out[name] = (db.prepare(`SELECT * FROM "${name}"`).all() as Row[]).map((r) => JSON.stringify(r)).sort();
  }
  return out;
}

const NOW = 1_800_000_000;

function seed(db: Db): void {
  const profile = db.prepare(
    `INSERT INTO agent_profiles (id, label, kind, scope, created_at, updated_at, show_low_level_tools)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  profile.run('prof_claude', 'Claude', 'claude', 'read', 1000, 1100, 0);
  profile.run('prof_chatgpt', 'ChatGPT', 'chatgpt', 'propose', 1001, 1101, 1);
  profile.run('prof_cc', 'claude-code', 'claude-code', 'write', 1002, 1102, 0);
  profile.run('prof_other', 'Other Agent', 'other', 'read', 1003, 1103, 1);
  profile.run('prof_unused', 'Unused', 'other', 'read', 1004, 1104, 0);

  const client = db.prepare(
    `INSERT INTO auth_clients (client_id, kind, redirect_uris, grant_types, response_types,
       token_endpoint_auth_method, metadata, created_at, updated_at) VALUES (?, 'dcr', ?, ?, ?, 'none', '{}', ?, ?)`,
  );
  for (const id of ['c_claude', 'c_chatgpt'])
    client.run(
      id,
      '["https://claude.ai/api/mcp/auth_callback"]',
      '["authorization_code"]',
      '["code"]',
      NOW,
      NOW,
    );

  const family = db.prepare(
    `INSERT INTO auth_token_families (family_id, client_id, scope, resource, created_at, expires_at, revoked_at,
       revoked_reason, profile_id) VALUES (?, ?, 'mcp', 'https://lk.example.test/mcp', ?, ?, ?, ?, ?)`,
  );
  family.run('grant_active', 'c_claude', NOW, NOW + 86_400, null, null, 'prof_claude');
  family.run('grant_revoked', 'c_chatgpt', NOW, NOW + 86_400, NOW + 5, 'revoked_by_owner', 'prof_chatgpt');
  family.run('grant_noprofile', 'c_claude', NOW, NOW + 86_400, null, null, null);

  const pat = db.prepare(
    `INSERT INTO auth_pats (id, name, token_hash, token_hint, scope, created_at, expires_at, revoked_at, profile_id)
     VALUES (?, ?, ?, '1234', 'mcp', ?, ?, ?, ?)`,
  );
  pat.run('pat_active', 'Laptop', 'hash_a', NOW, NOW + 86_400, null, 'prof_cc');
  pat.run('pat_revoked', 'Old laptop', 'hash_b', NOW, null, NOW + 9, 'prof_cc');
  pat.run('pat_other', 'CI', 'hash_c', NOW, null, null, 'prof_other');

  const code = db.prepare(
    `INSERT INTO auth_codes (code_hash, client_id, redirect_uri, redirect_uri_provided, code_challenge, scope,
       resource, created_at, expires_at, used_at, profile_id) VALUES (?, 'c_claude', ?, 1, 'x', 'mcp', 'r', ?, ?, ?, ?)`,
  );
  code.run('code_pending', 'https://claude.ai/api/mcp/auth_callback', NOW, NOW + 60, null, 'prof_chatgpt');
  code.run('code_used', 'https://claude.ai/api/mcp/auth_callback', NOW, NOW + 60, NOW + 1, 'prof_claude');

  // History: a project, a journal row and a direct write by a profile (labels as text), a tombstone, an audit row.
  db.prepare(`INSERT INTO projects (id, name, created_at, updated_at) VALUES ('proj_x', 'x', ?, ?)`).run(
    NOW,
    NOW,
  );
  db.prepare(
    `INSERT INTO write_journal (project_id, at, op_id, principal_id, profile, risk, target_kind, bytes)
     VALUES ('proj_x', ?, 'updateResource', 'pat_active', 'claude-code', 'safe', 'resource', 10)`,
  ).run(NOW);
  db.prepare(
    `INSERT INTO direct_writes (job_id, project_id, principal_id, profile, created_at)
     VALUES ('job_1', 'proj_x', 'pat_active', 'claude-code', ?)`,
  ).run(NOW);
  db.prepare(
    `INSERT INTO removed_connections (id, type, label, profile_id, profile_label, created_at, removed_at, removed_by)
     VALUES ('pat_gone', 'pat', 'Gone', 'prof_cc', 'claude-code', ?, ?, 'owner')`,
  ).run(NOW, NOW + 100);
  db.prepare(
    `INSERT INTO audit_log (at, actor, action, target) VALUES (?, 'owner', 'profile.create', 'prof_cc')`,
  ).run(NOW);
}

describe('migration 5300 (agent_profiles rebuilt)', () => {
  it('keeps every profile, grant, token, consent code and history row, and every profile_id', () => {
    const db = openDatabase(':memory:');
    const migrations = migrationsBefore5300();
    runMigrations(db, migrations);
    seed(db);
    expect(db.pragma('foreign_key_check')).toEqual([]);

    const profilesBefore = db.prepare('SELECT * FROM agent_profiles ORDER BY id').all() as Row[];
    expect(profilesBefore).toHaveLength(5);
    const before = dump(db);
    // The seed is really there (so an empty comparison cannot pass).
    expect(before.auth_pats).toHaveLength(3);
    expect(before.auth_token_families).toHaveLength(3);
    expect(before.auth_codes).toHaveLength(2);
    expect(before.write_journal).toHaveLength(1);

    const file = '5300_gemini_kind_and_profile_delete.sql';
    cpSync(join(defaultMigrationsDir(), file), join(migrations, file));
    const result = runMigrations(db, migrations);
    expect(result.applied).toEqual(['5300_gemini_kind_and_profile_delete.sql']);

    // Every other table is byte-for-byte what it was: nothing cascaded, nothing nulled.
    expect(dump(db)).toEqual(before);

    // Every profile survives with every column, now live (`deleted_at` null).
    const profilesAfter = db.prepare('SELECT * FROM agent_profiles ORDER BY id').all() as Row[];
    expect(profilesAfter).toEqual(profilesBefore.map((p) => ({ ...p, deleted_at: null })));

    // Every profile_id still points at a profile, in each table that holds one.
    for (const [table, key] of [
      ['auth_token_families', 'family_id'],
      ['auth_pats', 'id'],
    ] as const) {
      const rows = db
        .prepare(
          `SELECT ${key} AS id, profile_id, (SELECT label FROM agent_profiles p WHERE p.id = t.profile_id) AS label FROM ${table} t`,
        )
        .all() as { id: string; profile_id: string | null; label: string | null }[];
      for (const r of rows) expect(r.profile_id === null || r.label !== null, `${table} ${r.id}`).toBe(true);
    }
    const pendingCode = db
      .prepare(`SELECT profile_id FROM auth_codes WHERE code_hash = 'code_pending'`)
      .get() as Row;
    expect(pendingCode.profile_id).toBe('prof_chatgpt');
    expect(db.prepare(`SELECT profile_id FROM auth_pats WHERE id = 'pat_revoked'`).get()).toEqual({
      profile_id: 'prof_cc',
    });

    // The foreign keys are intact and enforced, and the check is clean.
    expect(db.pragma('foreign_key_check')).toEqual([]);
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(() => db.prepare(`DELETE FROM agent_profiles WHERE id = 'prof_cc'`).run()).toThrow(/FOREIGN KEY/);
    expect(() =>
      db
        .prepare(
          `INSERT INTO auth_pats (id, name, token_hash, token_hint, scope, created_at, profile_id)
           VALUES ('pat_bad', 'x', 'hash_x', '0000', 'mcp', 1, 'prof_nope')`,
        )
        .run(),
    ).toThrow(/FOREIGN KEY/);

    // The schema is what 5300 promises: Gemini allowed, the others still, a made-up kind refused; the label unique among
    // live profiles only; no temporary table left behind.
    const add = db.prepare(
      `INSERT INTO agent_profiles (id, label, kind, scope, created_at, updated_at) VALUES (?, ?, ?, 'read', 1, 1)`,
    );
    add.run('prof_gemini', 'gemini', 'gemini');
    for (const kind of ['claude', 'chatgpt', 'claude-code', 'other'])
      add.run(`prof_k_${kind}`, `kind ${kind}`, kind);
    expect(() => add.run('prof_bad', 'bad kind', 'bard')).toThrow(/CHECK/);
    expect(() => add.run('prof_dup', 'CLAUDE', 'claude')).toThrow(/UNIQUE/); // a live label, any case
    db.prepare(`UPDATE agent_profiles SET deleted_at = 5 WHERE id = 'prof_unused'`).run();
    add.run('prof_unused_again', 'unused', 'other'); // a deleted profile's label is free
    expect(
      db.prepare(`SELECT name FROM sqlite_master WHERE name LIKE 'agent_profiles%' ORDER BY name`).all(),
    ).toEqual([{ name: 'agent_profiles' }, { name: 'agent_profiles_live_label' }]);
    expect(db.pragma('foreign_key_check')).toEqual([]);

    // Run again: nothing to apply, the checksum matches.
    expect(runMigrations(db, migrations).applied).toEqual([]);
  });

  it('rolls back whole, losing nothing, if a profile_id would be left dangling', () => {
    const db = openDatabase(':memory:');
    runMigrations(db, migrationsBefore5300());
    seed(db);
    // A dangling reference that foreign keys would normally prevent (switched off here to plant it).
    db.pragma('foreign_keys = OFF');
    db.prepare(`UPDATE auth_pats SET profile_id = 'prof_missing' WHERE id = 'pat_other'`).run();
    db.pragma('foreign_keys = ON');
    const profiles = db.prepare('SELECT * FROM agent_profiles ORDER BY id').all();
    const before = dump(db);
    expect(() => runMigrations(db)).toThrow(
      /5300_gemini_kind_and_profile_delete\.sql failed and was rolled back/,
    );
    // The old table, every row and every other table are exactly as they were.
    expect(db.prepare('SELECT * FROM agent_profiles ORDER BY id').all()).toEqual(profiles);
    expect(dump(db)).toEqual(before);
    expect(
      db.prepare(`SELECT 1 FROM sqlite_master WHERE name = 'agent_profiles_copy'`).get(),
    ).toBeUndefined();
    expect(db.prepare(`SELECT 1 FROM schema_migrations WHERE version = '5300'`).get()).toBeUndefined();
  });
});
