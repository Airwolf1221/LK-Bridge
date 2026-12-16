/* eslint-disable @typescript-eslint/no-unsafe-assignment -- tool JSON */
/**
 * W4f (ADR 0135, the owner's decision of 15 December 2026): agents may resolve and edit feedback entries, but only on
 * the owner's instruction, giving the owner's own words (`ownerWords`). Without them the change is refused, saying why;
 * with them it is applied and recorded (who, when, the words, before and after), shown on the entry, and the owner can
 * undo it. Reproduced and retested keep working as before. A `duplicate` names the entry it duplicates. Migration 0021
 * carries every entry, note and item of the log forward on the imported fixture world.
 */
import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { runMigrations } from '../../src/db/migrate.js';
import { openDatabase } from '../../src/db/open.js';
import type { McpToolProvider } from '../../src/mcp/server.js';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { WIKI_GUIDE, wikiWriteTools } from '../../src/mcp/tools/wiki-write.js';
import { WIKI_APPLICATION_ID, wikiMigrationsDir } from '../../src/wiki/db.js';
import { Feedback, type FeedbackReport } from '../../src/wiki/feedback.js';
import { runImport } from '../../src/wiki/import/importer.js';
import { BridgeReader } from '../../src/wiki/import/source.js';
import { WikiService } from '../../src/wiki/service.js';
import { buildFixture } from './import/fixture.js';
import { importTypedWiki, WIKI } from './helpers.js';

const AGENT = { author: 'mcp:Claude desktop/writer' };
const OWNER = { author: 'owner' };
const WORDS = 'Yes, FB-001 is fixed now, mark it so.';

const deps = {
  selector: { select: () => ({ ok: true, project: { id: 'p1', name: WIKI, isDefault: true } }) },
  projects: { anyClient: () => undefined, agentDefault: () => ({ id: 'p1', name: WIKI }) },
} as unknown as ToolDeps;
const CTX = {
  principal: { principalId: 'grant_1', profile: 'writer', label: 'Claude desktop' },
  toolsVersion: { version: { id: 'f00dcafe', tools: 40, build: '1.0.2+abc1234' }, listed: null },
} as never;

async function call(svc: WikiService, args: Record<string, unknown>) {
  const tool = new Map<string, McpToolProvider>(
    wikiWriteTools(deps, () => svc, { mode: 'primary', sweepCap: () => 50 }).map((x) => [x.name, x]),
  ).get('wiki_feedback')!;
  const r = await tool.handler(tool.inputSchema.parse(args), CTX);
  const text = (r.content[0] as { text: string }).text;
  return { body: JSON.parse(text.split('\n')[0]!), text, isError: r.isError === true };
}

const report: FeedbackReport = {
  did: { tool: 'wiki_edit', args: { document: 'd_x' } },
  happened: 'The first paragraph of an empty document was refused.',
  expected: 'An empty document takes its first paragraph at its start.',
  canon: { effect: 'prevented' },
  confidence: 'certain',
};

function world() {
  const w = importTypedWiki();
  const log = new Feedback(w, WIKI);
  log.report(
    { title: 'Empty documents refuse a first paragraph', kind: 'defect', severity: 'blocks work', report },
    AGENT,
  );
  log.report(
    {
      title: 'A ship type is needed',
      kind: 'schema request',
      severity: 'friction',
      report: {
        ...report,
        did: { tool: 'wiki_create' },
        happened: 'Ships are made as equipment.',
        expected: 'A vessel type.',
      },
      differentFrom: ['FB-001'],
    },
    AGENT,
  );
  return { w, log };
}

describe('the owner’s statuses, only with the owner’s words', () => {
  it('refuses fixed, not a defect, won’t fix and duplicate without ownerWords, saying why, and changes nothing', async () => {
    const { w, log } = world();
    for (const status of ['fixed', 'not a defect', 'won’t fix', 'duplicate']) {
      const r = await call(w, { action: 'status', entry: 'FB-001', status, fixedIn: 'r_x', of: 'FB-002' });
      expect(r.isError, status).toBe(true);
      expect(r.text).toMatch(/OWNER_WORDS_REQUIRED/);
      expect(r.text).toMatch(/only when the owner asks for it in this conversation, giving ownerWords/);
      expect(r.text).toMatch(/Never on your own judgement, not even after you fixed something yourself/);
    }
    expect(log.read('FB-001')).toMatchObject({ status: 'observed', changes: [] });
  });

  it('applies one with them, records who, when, the words, before and after, and the owner undoes it', async () => {
    const { w, log } = world();
    const r = await call(w, {
      action: 'status',
      entry: 'FB-001',
      status: 'fixed',
      fixedIn: '1.0.3',
      ownerWords: WORDS,
    });
    expect(r.isError, r.text).toBe(false);
    const e = log.read('FB-001');
    expect(e).toMatchObject({ status: 'fixed', fixedIn: '1.0.3' });
    expect(e.changes).toEqual([
      expect.objectContaining({
        kind: 'status',
        author: 'mcp:Claude desktop/writer',
        ownerWords: WORDS,
        before: { status: 'observed', fixedIn: null, duplicateOf: null },
        after: { status: 'fixed', fixedIn: '1.0.3', duplicateOf: null },
        at: expect.any(Number),
      }),
    ]);
    expect(e.notes.at(-1)).toMatchObject({ statusFrom: 'observed', statusTo: 'fixed' });
    // Reproduced and retested work as before: a retest follows the fix, without ownerWords.
    await call(w, { action: 'status', entry: 'FB-001', status: 'retested', text: 'Works in 1.0.3.' });
    expect(log.read('FB-001').status).toBe('retested');
    // The owner's undo is refused while the entry changed again since; undo the later change first.
    expect(() => log.undo('FB-001', e.changes[0]!.id, OWNER)).toThrow(
      /status, fixedIn changed again since|status changed again since/,
    );
    log.note(
      'FB-001',
      { text: 'Back to fixed for the undo.', status: 'fixed', fixedIn: '1.0.3' },
      OWNER,
      'owner',
    );
    const u = log.undo('FB-001', e.changes[0]!.id, OWNER);
    expect(u.undone).toBe(e.changes[0]!.id);
    const after = log.read('FB-001');
    expect(after).toMatchObject({ status: 'observed' });
    expect(after.fixedIn).toBeUndefined();
    expect(after.changes.map((c) => [c.kind, c.undoneBy !== undefined])).toEqual([
      ['status', true],
      ['undo', false],
    ]);
    expect(() => log.undo('FB-001', e.changes[0]!.id, OWNER)).toThrow(/already undone/);
  });

  it('a duplicate names the entry it duplicates', async () => {
    const { w, log } = world();
    const r = await call(w, {
      action: 'status',
      entry: 'FB-002',
      status: 'duplicate',
      ownerWords: 'FB-002 is the same as FB-001, mark it a duplicate.',
    });
    expect(r.text).toMatch(/duplicate needs of/);
    await call(w, {
      action: 'status',
      entry: 'FB-002',
      status: 'duplicate',
      of: 'FB-001',
      ownerWords: 'FB-002 is the same as FB-001, mark it a duplicate.',
    });
    expect(log.read('FB-002')).toMatchObject({ status: 'duplicate', duplicateOf: 'FB-001' });
    expect(log.list({ status: 'open' }).entries.map((x) => x.entry)).toEqual(['FB-001']);
  });
});

describe('edit, only with the owner’s words', () => {
  it('refuses without ownerWords; changes title, kind, severity and items with them; notes stay append-only', async () => {
    const { w, log } = world();
    const refused = await call(w, { action: 'edit', entry: 'FB-001', title: 'Better words' });
    expect(refused.text).toMatch(/OWNER_WORDS_REQUIRED.*Editing an entry is the owner’s to decide/);
    const rev = w.edit(WIKI, AGENT, [{ op: 'create_entity', type: 'place', name: 'Arka' }]).revision;
    const ok = await call(w, {
      action: 'edit',
      entry: 'FB-001',
      title: 'An empty document refuses its first paragraph',
      severity: 'friction',
      kind: 'ergonomics',
      items: [rev],
      ownerWords: 'Retitle FB-001, it is friction, not a blocker.',
    });
    expect(ok.isError, ok.text).toBe(false);
    const e = log.read('FB-001');
    expect(e).toMatchObject({
      title: 'An empty document refuses its first paragraph',
      severity: 'friction',
      kind: 'ergonomics',
    });
    expect(e.items.map((i) => i.uid)).toEqual([rev]);
    expect(e.changes[0]).toMatchObject({
      kind: 'edit',
      before: {
        title: 'Empty documents refuse a first paragraph',
        kind: 'defect',
        severity: 'blocks work',
        items: [],
      },
    });
    log.undo('FB-001', e.changes[0]!.id, OWNER);
    expect(log.read('FB-001')).toMatchObject({
      title: 'Empty documents refuse a first paragraph',
      kind: 'defect',
    });
  });

  it('the feedback topic says: never on your own judgement, only when the owner asks in this conversation', () => {
    expect(WIKI_GUIDE.feedback).toMatch(
      /never on your own judgement, not even after you fixed something yourself/i,
    );
    expect(WIKI_GUIDE.feedback).toMatch(/ownerWords/);
    expect(WIKI_GUIDE.feedback!.length).toBeLessThan(1600);
  });
});

describe('migration 0021 carries the log forward', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wiki-0021-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('rebuilds the log’s tables for duplicate on the imported fixture world, every entry, note and item kept', async () => {
    // The wiki at schema 0020, exactly: its migrations up to 0020 only.
    const old = join(dir, 'migrations');
    cpSync(wikiMigrationsDir(), old, { recursive: true });
    for (const f of readdirSync(old)) if (f >= '0021') rmSync(join(old, f));
    const db = openDatabase(join(dir, 'wiki.db'), { allowWiki: true });
    db.pragma(`application_id = ${WIKI_APPLICATION_ID}`);
    runMigrations(db, `${old}/`);
    // W4g.2 (ADR 0137): the side columns of 0023, which today's code writes as it imports.
    db.exec('ALTER TABLE facts ADD COLUMN side_text TEXT; ALTER TABLE facts ADD COLUMN side_entity INTEGER;');
    const svc = new WikiService(db);
    const f = buildFixture();
    await runImport(svc, new BridgeReader(f.db), f.world, { wiki: 'arkona', guard: false });
    const ins = db.prepare(
      `INSERT INTO feedback (wiki_id, number, title, kind, severity, status, tool, report, fixed_in, author, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const wikiId = svc.wiki('arkona').id;
    const rev = db.prepare<[], { uid: string }>('SELECT uid FROM revisions ORDER BY id LIMIT 1').get()!.uid;
    ins.run(
      wikiId,
      1,
      'One',
      'defect',
      'blocks work',
      'fixed',
      'wiki_edit',
      JSON.stringify(report),
      '1.0.2',
      'mcp:a/b',
      1,
      2,
    );
    ins.run(
      wikiId,
      2,
      'Two',
      'schema request',
      'friction',
      "won't fix",
      null,
      JSON.stringify(report),
      null,
      'mcp:a/b',
      3,
      4,
    );
    db.prepare('INSERT INTO feedback_items (feedback_id, uid) VALUES (1, ?)').run(rev);
    db.prepare(
      "INSERT INTO feedback_notes (feedback_id, text, status_from, status_to, author, created_at) VALUES (1, 'Fixed.', 'observed', 'fixed', 'owner', 5)",
    ).run();
    const snap = () => ({
      feedback: db
        .prepare(
          'SELECT id, wiki_id, number, title, kind, severity, status, tool, report, fixed_in, author, created_at, updated_at FROM feedback ORDER BY id',
        )
        .all(),
      items: db.prepare('SELECT * FROM feedback_items ORDER BY 1, 2').all(),
      notes: db.prepare('SELECT * FROM feedback_notes ORDER BY id').all(),
    });
    const was = snap();

    const r = runMigrations(db, wikiMigrationsDir());
    // 0021 first (later migrations have tests of their own).
    expect(r.applied[0]).toMatch(/^0021/);
    expect(snap()).toEqual(was);
    expect(db.pragma('foreign_key_check')).toEqual([]);
    expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
    // The log reads as before, and takes the new status.
    const log = new Feedback(svc, 'arkona');
    expect(log.read('FB-001')).toMatchObject({ status: 'fixed', fixedIn: '1.0.2', changes: [] });
    expect(log.read('FB-002').status).toBe('won’t fix');
    log.note('FB-002', { text: 'Same as one.', status: 'duplicate', of: 'FB-001' }, OWNER, 'owner');
    expect(log.read('FB-002')).toMatchObject({ status: 'duplicate', duplicateOf: 'FB-001' });
    // Types are carried forward untouched: a type change works on the imported world straight after.
    svc.edit('arkona', AGENT, [
      {
        op: 'add_field',
        type: 'place',
        field: { key: 'tide', label: 'Tide', value: 'text', about: 'Its tide.' },
      },
    ]);
    expect(svc.store.typeDef(wikiId, 'place')!.fields.some((x) => x.key === 'tide')).toBe(true);
    db.close();
  });
});
