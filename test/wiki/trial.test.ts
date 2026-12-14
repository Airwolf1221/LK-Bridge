/**
 * W3a (ADR 0113): the trial wiki. A copy of the live wiki in a file of its own, with the same uids and the same image
 * files (shared by fingerprint); the shadow sync never touches it; it can be thrown away and cloned again, and the
 * running bridge reopens it when its file is replaced. Fixtures only.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runImport } from '../../src/wiki/import/importer.js';
import { BridgeReader } from '../../src/wiki/import/source.js';
import { createWikiRuntime } from '../../src/wiki/runtime.js';
import { WikiService } from '../../src/wiki/service.js';
import { cloneWiki, TrialWiki } from '../../src/wiki/trial.js';
import { buildFixture, entryOf, PROJECT, type Built } from './import/fixture.js';

let dir: string;
let f: Built;
let live: WikiService;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'w3a-trial-'));
  f = buildFixture();
  live = WikiService.open(join(dir, 'wiki.db'));
  await runImport(live, new BridgeReader(f.db), f.world, { wiki: 'arkona' });
});

afterEach(() => {
  live.close();
  rmSync(dir, { recursive: true, force: true });
});

const count = (svc: WikiService, sql: string) => (svc.db.prepare(sql).get() as { n: number }).n;

describe('the trial wiki', () => {
  it('is the live wiki’s double: the same uids, the same image files, under its own slug', async () => {
    const trial = new TrialWiki(join(dir, 'wiki-trial.db'));
    const r = await trial.clone(live, 'arkona');
    expect(r).toMatchObject({ from: 'arkona', to: 'arkona-trial' });
    expect(r.entities).toBeGreaterThan(0);
    const t = trial.wiki()!;
    expect(() => t.wiki('arkona')).toThrow();
    expect(t.wiki('arkona-trial').name).toMatch(/\(trial\)$/);
    const ashar = live.entity('arkona', 'Kingdom of Ashar');
    expect(t.entity('arkona-trial', ashar.uid).uid).toBe(ashar.uid);
    const files = (svc: WikiService) =>
      (svc.db.prepare('SELECT sha256 FROM image_files ORDER BY sha256').all() as { sha256: string }[]).map(
        (x) => x.sha256,
      );
    expect(files(t)).toEqual(files(live));
    trial.close();
  });

  it('is never touched by the shadow sync, which re-imports the live wiki only', async () => {
    const rt = createWikiRuntime({
      shadowSync: true,
      bridgeDbPath: ':memory:',
      bridgeDb: f.db,
      source: () => f.world,
      projectName: () => 'arkona',
      trialDbPath: join(dir, 'wiki-trial.db'),
    });
    rt.attach(live);
    await rt.trial!.clone(live, 'arkona');
    const t = rt.trial!.wiki()!;
    const doc = t.entity('arkona-trial', 'Mehrana al-Khalid').documents.find((d) => d.name === 'Biography')!;
    const block = t.document(doc.uid).blocks[0]!;
    t.edit('arkona-trial', { author: 'mcp:test/writer' }, [
      {
        op: 'edit_block',
        block: block.uid,
        content: { type: 'paragraph', content: [{ type: 'text', text: 'A trial sentence.' }] },
      },
    ]);
    const trialRevisions = count(t, 'SELECT COUNT(*) AS n FROM revisions');

    // A change snapshot of that page: the sync re-imports it into the live wiki.
    const bio = { ...f.specs.get('bio')! };
    bio.docs = [
      {
        id: 'd-bio',
        name: 'Main',
        blocks: [{ id: 'b1', kind: 'paragraph', content: [{ text: 'Changed in LK.' }] }],
      },
    ];
    f.world.addSnapshot('change', Date.UTC(2026, 11, 13, 3), [entryOf(f.world, bio)]);
    rt.sync!.afterChange(PROJECT, ['bio']);
    await rt.sync!.idle();
    expect(rt.sync!.recent()[0]!.entities.updated).toBe(1);
    expect(live.document(doc.uid).blocks[0]!.text).toBe('Changed in LK.');

    expect(count(rt.trial!.wiki()!, 'SELECT COUNT(*) AS n FROM revisions')).toBe(trialRevisions);
    expect(rt.trial!.wiki()!.document(doc.uid).blocks[0]!.text).toBe('A trial sentence.');
    await rt.close();
  });

  it('is thrown away and cloned again; the bridge reopens the new file', async () => {
    const path = join(dir, 'wiki-trial.db');
    const running = new TrialWiki(path);
    await running.clone(live, 'arkona');
    const first = running.wiki()!;
    const e = first.edit('arkona-trial', { author: 'test' }, [
      { op: 'create_entity', ref: '$x', type: 'polity', name: 'Trial Realm' },
    ]);
    expect(e.refs.$x).toBeDefined();
    // Another process (npm run wiki:clone) replaces the file: the running bridge's next call sees the new trial.
    await cloneWiki(live.db, path, 'arkona');
    const second = running.wiki()!;
    expect(second).not.toBe(first);
    expect(() => second.entity('arkona-trial', 'Trial Realm')).toThrow();
    expect(running.discard()).toBe(true);
    expect(running.wiki()).toBeNull();
    expect(running.discard()).toBe(false);
  });

  it('refuses a clone without a file, onto its own slug, or of a wiki that is not there', async () => {
    await expect(cloneWiki(live.db, ':memory:', 'arkona')).rejects.toThrow(/needs a file/);
    await expect(cloneWiki(live.db, join(dir, 't.db'), 'arkona', 'arkona')).rejects.toThrow(
      /slug of its own/,
    );
    await expect(cloneWiki(live.db, join(dir, 't.db'), 'nowhere')).rejects.toThrow(/no wiki “nowhere”/);
  });
});
