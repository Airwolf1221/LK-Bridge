import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { DRAFT_STALE_MS } from '../../src/wiki/holders.js';
import { loadMigrations, runMigrations } from '../../src/db/migrate.js';
import { wikiMigrationsDir } from '../../src/wiki/db.js';
import { reviewList } from '../../src/wiki/review.js';
import { frozenDb } from './frozen/worlds.js';
import { freshWiki, WIKI } from './helpers.js';
import { OWNER, toolsOf } from './w5a-tools.js';

it('0049 migrates and rolls back without assigning identities to old revisions', () => {
  const db = frozenDb('fixture');
  const dir = mkdtempSync(join(tmpdir(), 'fb120-migrations-'));
  try {
    const migrations = loadMigrations(wikiMigrationsDir());
    for (const m of migrations.filter((m) => m.version < '0049'))
      copyFileSync(join(wikiMigrationsDir(), m.file), join(dir, m.file));
    runMigrations(db, dir);
    const migration = migrations.find((m) => m.version === '0049')!;
    const history = () =>
      db.prepare('SELECT id,author,state,application_seq FROM revisions ORDER BY id').all();
    const before = history();
    expect(before.length).toBeGreaterThan(0);
    expect(() =>
      db.transaction(() => {
        db.exec(migration.sql);
        throw new Error('fixture rollback');
      })(),
    ).toThrow('fixture rollback');
    expect(
      db.prepare("SELECT 1 FROM pragma_table_info('revisions') WHERE name='creator_principal'").get(),
    ).toBeUndefined();
    db.exec(migration.sql);
    expect(history()).toEqual(before);
    expect(
      db
        .prepare('SELECT DISTINCT creator_principal,applying_principal,mixed_authorship FROM revisions')
        .all(),
    ).toEqual([{ creator_principal: null, applying_principal: null, mixed_authorship: 0 }]);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('takes identity from the tool context through draft, preview, apply and revert', async () => {
  const svc = freshWiki();
  const { refs } = svc.edit(WIKI, OWNER, [{ op: 'create_entity', type: 'place', name: 'Bay', ref: '$bay' }]);
  const tools = toolsOf(svc);
  const invoke = async (toolName: string, args: Record<string, unknown>, family: string, tokenId: string) => {
    const tool = tools.get(toolName)!;
    const result = await tool.handler(tool.inputSchema.parse(args), {
      caller: { kind: 'oauth', clientId: 'fixture-client', principalId: family, tokenId, scopes: ['write'] },
    } as never);
    expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
    const text = (result.content[0] as { text: string }).text;
    expect(text).not.toContain(tokenId);
    return JSON.parse(text.split('\n')[0]!) as { revision: string };
  };
  const open = await invoke(
    'wiki_revision',
    { action: 'open', principalId: 'untrusted-input' },
    'first-family',
    'first-token',
  );
  const args = { revision: open.revision };
  const read = () => svc.revisionOf(WIKI, open.revision);
  expect(read()).toMatchObject({ creator_principal: 'first-family', applying_principal: null });
  const operation = { op: 'create_document', entity: refs.$bay, name: 'Notes' };
  await invoke(
    'wiki_revision',
    { ...args, action: 'add', operations: [operation] },
    'first-family',
    'refreshed-token',
  );
  await invoke('wiki_revision', { ...args, action: 'preview' }, 'other-family', 'other-token');
  expect(read()).toMatchObject({ mixed_authorship: 0, applying_principal: null, state: 'draft' });
  // TOOL-9 (brief #342, ADR 0170): another connection may carry a draft on only once it is stale, by saying so (it
  // used to change and apply anyone's draft freely). The creator stays the creator; the contribution is still recorded.
  const replace = {
    ...args,
    action: 'replace',
    index: 1,
    operations: [{ ...operation, name: 'More notes' }],
  };
  const refused = await tools
    .get('wiki_revision')!
    .handler(tools.get('wiki_revision')!.inputSchema.parse(replace), {
      caller: {
        kind: 'oauth',
        clientId: 'other-client',
        principalId: 'other-family',
        tokenId: 'o',
        scopes: ['write'],
      },
    } as never);
  expect((refused.content[0] as { text: string }).text).toContain('ANOTHER_CONNECTION');
  let t = svc.store.now() + DRAFT_STALE_MS;
  vi.spyOn(svc.store, 'now').mockImplementation(() => (t += 1000));
  await invoke('wiki_revision', { ...replace, takeOver: true }, 'other-family', 'other-token');
  await invoke('wiki_revision', { ...args, action: 'apply' }, 'other-family', 'applying-token');
  expect(read()).toMatchObject({
    creator_principal: 'first-family',
    applying_principal: 'other-family',
    mixed_authorship: 1,
  });
  const revert = await invoke('wiki_revert', args, 'other-family', 'other-token');
  expect(svc.revisionOf(WIKI, revert.revision)).toMatchObject({
    creator_principal: 'other-family',
    applying_principal: 'other-family',
    mixed_authorship: 0,
  });
  await invoke('wiki_revision', { ...args, action: 'show' }, 'first-family', 'refreshed-token');
  expect(read()).toMatchObject({
    creator_principal: 'first-family',
    applying_principal: 'other-family',
    mixed_authorship: 1,
  });
  const redo = await invoke('wiki_revert', { revision: revert.revision }, 'first-family', 'refreshed-token');
  expect(svc.revisionOf(WIKI, redo.revision)).toMatchObject({
    creator_principal: 'first-family',
    applying_principal: 'first-family',
  });
  const listed = reviewList(svc, WIKI, { state: 'all' }).items;
  expect(listed.slice(0, 3).map((r) => r.revision)).toEqual([redo.revision, revert.revision, open.revision]);
  expect(JSON.stringify(listed)).not.toMatch(/first-family|refreshed-token|other-token/);
  expect(() =>
    svc.db.prepare('UPDATE revisions SET creator_principal=? WHERE uid=?').run('replacement', open.revision),
  ).toThrow(/original creator/);
});
