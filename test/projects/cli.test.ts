/**
 * `npm run projects` (v2 A1): lists the registered projects and sets the sandbox flag, which only the server's shell
 * can change (the dashboard shows it read-only). Every change is audited.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { runMigrations } from '../../src/db/migrate.js';
import { openDatabase } from '../../src/db/open.js';
import { runProjectsCommand } from '../../src/projects/cli.js';
import { ProjectStore } from '../../src/projects/index.js';

const dir = mkdtempSync(join(tmpdir(), 'lkb-projects-cli-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function run(dbPath: string, ...argv: string[]): { code: number; out: string } {
  const lines: string[] = [];
  const code = runProjectsCommand(argv, dbPath, (s) => lines.push(s));
  return { code, out: lines.join('\n') };
}

describe('npm run projects', () => {
  const dbPath = join(dir, 'bridge.db');

  it('says so when no project is registered yet', () => {
    const db = openDatabase(dbPath);
    runMigrations(db);
    db.close();
    expect(run(dbPath, 'list')).toEqual({
      code: 0,
      out: expect.stringMatching(/No project is registered yet/) as string,
    });
  });

  it('lists projects and marks one as a sandbox, audited; refuses an unknown name and bad usage', () => {
    const db = openDatabase(dbPath);
    const store = new ProjectStore(db, () => 1_000);
    store.insert({ id: 'lkp_test', name: 'test', displayName: 'Test world', verifiedAt: 1_000 });
    store.insert({ id: 'lkp_arkona', name: 'arkona', displayName: 'Arkona', verifiedAt: 1_000 });
    db.close();

    expect(run(dbPath, 'list').out).toMatch(
      /test {2}id lkp_test {2}"Test world" {2}default no {2}sandbox no/,
    );
    const on = run(dbPath, 'sandbox', 'Test', 'on');
    expect(on.code).toBe(0);
    expect(on.out).toMatch(/is now a sandbox/);
    expect(run(dbPath, 'sandbox', 'test', 'on').out).toMatch(/already a sandbox. Nothing changed/);
    expect(run(dbPath, 'list').out).toMatch(/test .*sandbox yes/);
    expect(run(dbPath, 'list').out).toMatch(/arkona .*sandbox no/);
    expect(run(dbPath, 'sandbox', 'nope', 'on')).toMatchObject({ code: 1 });
    expect(run(dbPath, 'sandbox', 'test')).toMatchObject({ code: 2 });
    expect(run(dbPath, 'frobnicate')).toMatchObject({ code: 2 });
    expect(run(dbPath, 'sandbox', 'test', 'off').out).toMatch(/no longer a sandbox/);

    const check = openDatabase(dbPath);
    const audit = check
      .prepare("SELECT actor, action, target FROM audit_log WHERE action = 'project.set_sandbox' ORDER BY id")
      .all();
    expect(audit).toEqual([
      { actor: 'owner', action: 'project.set_sandbox', target: 'test' },
      { actor: 'owner', action: 'project.set_sandbox', target: 'test' },
    ]);
    check.close();
  });

  // LEFT-2 (#349): renamed and rewritten. The settings it used (the AI REPOSITORY root, the tree's names and sweep)
  // were removed because nothing read them; fileSourceEnabled is one of the two left, and a removed one is refused.
  it('v2 A2: shows and sets a project setting (validated, audited); "-" clears it; a removed one is refused', () => {
    expect(run(dbPath, 'settings', 'test')).toEqual({
      code: 0,
      out: expect.stringMatching(
        /visibleToAgents {2}false \(default\)[\s\S]*fileSourceEnabled {2}true \(default\)/,
      ) as string,
    });
    expect(run(dbPath, 'settings', 'test').out).not.toMatch(/aiRepositoryRootId|treePropertiesName/);
    expect(run(dbPath, 'set', 'test', 'fileSourceEnabled', 'off')).toEqual({
      code: 0,
      out: 'fileSourceEnabled of "test" is now false.',
    });
    expect(run(dbPath, 'set', 'test', 'fileSourceEnabled', 'no').out).toMatch(/already false/);
    // Refused: a value that is not on or off, an unknown key, and every removed setting, in words.
    expect(run(dbPath, 'set', 'test', 'fileSourceEnabled', 'maybe')).toMatchObject({
      code: 2,
      out: expect.stringMatching(/is on or off/) as string,
    });
    expect(run(dbPath, 'set', 'test', 'rootId', 'x')).toMatchObject({
      code: 2,
      out: expect.stringMatching(/Unknown setting "rootId"/) as string,
    });
    for (const key of ['aiRepositoryRootId', 'treeSweepEnabled', 'templateIds', 'imageStagingMaxDays'])
      expect(run(dbPath, 'set', 'test', key, 'h0gczxh7'), key).toEqual({
        code: 2,
        out: expect.stringMatching(
          new RegExp(
            `^"${key}" was removed: nothing read it .* does nothing\\. Settings: visibleToAgents, fileSourceEnabled\\.`,
          ),
        ) as string,
      });
    expect(run(dbPath, 'set', 'nope', 'fileSourceEnabled', 'on')).toMatchObject({ code: 1 });

    const db = openDatabase(dbPath);
    const p = new ProjectStore(db).byName('test')!;
    expect(p.settings).toEqual({ fileSourceEnabled: false });
    // The arkona project is untouched.
    expect(new ProjectStore(db).byName('arkona')!.settings).toEqual({});
    const audit = db
      .prepare(
        `SELECT target, "before", "after" FROM audit_log WHERE action = 'project.set_setting' ORDER BY id`,
      )
      .all() as { target: string; before: string; after: string }[];
    expect(audit).toHaveLength(1);
    expect(audit[0]!.target).toBe('test');
    expect(JSON.parse(audit[0]!.after)).toEqual({
      key: 'fileSourceEnabled',
      value: false,
      via: 'projects-cli',
    });
    // A value stored for a removed setting is listed as removed, and kept.
    new ProjectStore(db).setSetting(p.id, 'treeSweepEnabled', false);
    db.close();
    expect(run(dbPath, 'settings', 'test').out).toMatch(
      /treeSweepEnabled {2}false {2}\(removed: kept as stored, does nothing\)/,
    );

    expect(run(dbPath, 'set', 'test', 'fileSourceEnabled', '-')).toMatchObject({ code: 0 });
    const db2 = openDatabase(dbPath);
    expect(new ProjectStore(db2).byName('test')!.settings).toEqual({ treeSweepEnabled: false });
    db2.close();
  });
});

describe('P1 (ADR 0095): a sandbox project is kept in the background', () => {
  const dbPath = join(dir, 'p1.db');

  it('says so when marking it, lists who can see it, and records and forgets the "Visible to agents" time', () => {
    const db = openDatabase(dbPath);
    runMigrations(db);
    const store = new ProjectStore(db, () => 5_000);
    store.insert({ id: 'lkp_test', name: 'test', displayName: 'Test world', verifiedAt: 1_000 });
    store.insert({ id: 'lkp_arkona', name: 'arkona', displayName: 'Arkona', verifiedAt: 1_000 });
    db.close();

    // Only a sandbox project can be made visible to agents; an ordinary one already is.
    const refused = run(dbPath, 'set', 'test', 'visibleToAgents', 'on');
    expect(refused).toMatchObject({ code: 2, out: expect.stringMatching(/for a sandbox project/) as string });

    const marked = run(dbPath, 'sandbox', 'test', 'on');
    expect(marked.out).toMatch(
      /kept in the background: agents cannot see it, and no scheduled work runs for it/,
    );
    expect(run(dbPath, 'list').out).toMatch(/test .*sandbox yes {2}agents cannot see it {2}last used never/);
    expect(run(dbPath, 'list').out).not.toMatch(/arkona .*agents/);

    expect(run(dbPath, 'set', 'test', 'visibleToAgents', 'on')).toMatchObject({ code: 0 });
    expect(run(dbPath, 'list').out).toMatch(/test .*agents visible since \d{4}-\d{2}-\d{2}/);
    const on = openDatabase(dbPath);
    expect(new ProjectStore(on).byName('test')).toMatchObject({ settings: { visibleToAgents: true } });
    expect(new ProjectStore(on).byName('test')!.agentVisibleSince).not.toBeNull();
    on.close();

    // Off, or cleared: the time is forgotten.
    expect(run(dbPath, 'set', 'test', 'visibleToAgents', 'off')).toMatchObject({ code: 0 });
    const off = openDatabase(dbPath);
    expect(new ProjectStore(off).byName('test')!.agentVisibleSince).toBeNull();
    off.close();
    run(dbPath, 'set', 'test', 'visibleToAgents', 'on');
    run(dbPath, 'set', 'test', 'visibleToAgents', '-');
    const cleared = openDatabase(dbPath);
    expect(new ProjectStore(cleared).byName('test')!.agentVisibleSince).toBeNull();
    cleared.close();

    // No longer a sandbox: agents see it again, and the switch is forgotten.
    run(dbPath, 'set', 'test', 'visibleToAgents', 'on');
    expect(run(dbPath, 'sandbox', 'test', 'off').out).toMatch(/agents see it again/);
    const after = openDatabase(dbPath);
    const row = new ProjectStore(after).byName('test')!;
    expect(row.agentVisibleSince).toBeNull();
    expect(row.settings.visibleToAgents).toBeUndefined();
    after.close();
  });
});

it('P-14 preserves retired values across an unrelated project edit', () => {
  const db = openDatabase(join(dir, 'retired.db'));
  runMigrations(db);
  const store = new ProjectStore(db);
  store.insert({ id: 'lkp_test', name: 'test', displayName: 'Test', verifiedAt: 1000 });
  const retired = { treeSweepEnabled: true, assetRefreshEnabled: false, imageStagingMaxDays: 12 };
  for (const [k, v] of Object.entries(retired)) store.setSetting('lkp_test', k, v);
  store.setSetting('lkp_test', 'visibleToAgents', false);
  expect(store.byName('test')!.settings).toEqual({ ...retired, visibleToAgents: false });
  db.close();
});
