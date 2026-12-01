import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { defaultMigrationsDir, runMigrations } from '../../src/db/migrate.js';
import { openDatabase } from '../../src/db/open.js';
import { treeSettingsFrom, TreeStore } from '../../src/tree/index.js';

it('widens the tree kind constraint and retains stored names, links, roles and version triggers', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mig5500-'));
  const db = openDatabase(':memory:');
  try {
    const migrations = defaultMigrationsDir();
    for (const file of readdirSync(migrations)) {
      if (file.endsWith('.sql') && file.slice(0, 4) < '5500') cpSync(join(migrations, file), join(dir, file));
    }
    runMigrations(db, dir);

    db.exec("INSERT INTO projects (id, name, created_at, updated_at) VALUES ('p', 'test', 1, 1)");
    const tree = new TreeStore(db, () => 1);
    const settings = treeSettingsFrom({ aiRepositoryRootId: 'root' });
    tree.ensureRoot('p', 'root');
    const ctx = { projectId: 'p', rootId: 'root', settings, by: 'build' as const };
    const save = (id: string, name: string, parentId: string | null) =>
      tree.applyObservation(
        ctx,
        { id, name, parentId, rank: null, tags: [], aliases: [], documents: [], isHidden: false },
        1,
      );
    save('root', 'AI REPOSITORY', null);
    save('stories', '[NAV] Narratives', 'root');
    save('map', 'Story Map', 'stories');
    db.exec(
      "INSERT INTO tree_node_links (project_id, node_id, link, target, created_at) VALUES ('p', 'map', 'related', 'stories', 1)",
    );
    const tables = ['tree_nodes', 'tree_names', 'tree_node_links', 'tree_versions'];
    const dump = () => tables.map((table) => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());
    const before = dump();
    expect(before.map((rows) => rows.length)).toEqual([3, 6, 1, 1]);

    const file = '5500_narrative_kind.sql';
    cpSync(join(migrations, file), join(dir, file));
    expect(runMigrations(db, dir).applied).toEqual([file]);
    expect(dump()).toEqual(before);
    expect(db.pragma('foreign_key_check')).toEqual([]);

    const version = db.prepare("SELECT version FROM tree_versions WHERE project_id = 'p'");
    expect(version.get()).toEqual({ version: 3 });
    db.exec("UPDATE tree_nodes SET kind = 'narrative' WHERE project_id = 'p' AND id = 'map'");
    expect(version.get()).toEqual({ version: 4 });
    db.exec("DELETE FROM tree_nodes WHERE project_id = 'p' AND id = 'map'");
    expect(version.get()).toEqual({ version: 5 });
    expect(db.prepare("SELECT * FROM tree_node_links WHERE node_id = 'map'").all()).toEqual([]);
    expect(db.prepare("SELECT * FROM tree_names WHERE node_id = 'map'").all()).toEqual([]);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
