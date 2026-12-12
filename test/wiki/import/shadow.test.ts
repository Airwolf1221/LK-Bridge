/**
 * W2a (ADR 0105): the shadow period. The comparison report (an altered page found, with the right first difference),
 * and the sync the snapshot hooks drive: a change snapshot re-imports only its pages; a full snapshot is checked for
 * drift without writing; nothing happens before the owner's first import. No live system: fixtures only.
 */
import { describe, expect, it } from 'vitest';
import { runImport } from '../../../src/wiki/import/importer.js';
import { firstDifference, shadowCompare, summariseShadow } from '../../../src/wiki/import/shadow.js';
import { BridgeReader } from '../../../src/wiki/import/source.js';
import { ShadowSync } from '../../../src/wiki/import/sync.js';
import { WikiService } from '../../../src/wiki/service.js';
import { buildFixture, entryOf, PROJECT, type Built } from './fixture.js';

const WIKI = 'arkona';

async function imported(): Promise<{ f: Built; svc: WikiService }> {
  const f = buildFixture();
  const svc = WikiService.open(':memory:');
  await runImport(svc, new BridgeReader(f.db), f.world, { wiki: WIKI });
  return { f, svc };
}

const para = (id: string, text: string) => ({ id, kind: 'paragraph', content: [{ text }] });

describe('the shadow comparison', () => {
  it('matches every imported page exactly after an import', async () => {
    const { f, svc } = await imported();
    const s = await shadowCompare(svc, f.world, PROJECT, WIKI);
    expect(s.pages.compared).toBeGreaterThan(5);
    expect(s.pages.differing).toBe(0);
    expect(s.differing).toEqual([]);
    expect(s.mentions.unresolved).toBe(1);
    expect(s.unclassified).toHaveLength(1);
    expect(s.notImported.length).toBeGreaterThan(0);
  });

  it('finds a page altered in LegendKeeper since, with its first difference', async () => {
    const { f, svc } = await imported();
    const ashar = { ...f.specs.get('ashar')! };
    ashar.docs = [{ id: 'd-ashar', name: 'Main', blocks: [para('k1', 'A river kingdom of salt and reed.')] }];
    f.world.addSnapshot('change', Date.UTC(2026, 11, 12, 2), [entryOf(f.world, ashar)]);
    const s = await shadowCompare(svc, f.world, PROJECT, WIKI);
    expect(s.pages.differing).toBe(1);
    expect(s.differing).toEqual([
      {
        page: '[BSRC] Kingdom of Ashar - Polity Reference',
        document: 'Main',
        difference: { at: 15, legendKeeper: 'er kingdom of salt and reed.', wiki: 'er kingdom.' },
      },
    ]);
    expect(summariseShadow(s)).toContain('first difference at character 15');
  });

  it('firstDifference shows a little context before the point', () => {
    expect(firstDifference('abcdefghijklmnopXYZ', 'abcdefghijklmnopQRS')).toEqual({
      at: 16,
      legendKeeper: 'ghijklmnopXYZ',
      wiki: 'ghijklmnopQRS',
    });
    expect(firstDifference('same', 'same')).toBeNull();
  });
});

describe('the shadow sync', () => {
  const syncOf = (f: Built, svc: WikiService | null) =>
    new ShadowSync({
      wiki: () => svc,
      bridge: () => new BridgeReader(f.db),
      source: () => f.world,
      slugOf: () => WIKI,
    });

  it('does nothing before the owner’s first import', async () => {
    const f = buildFixture();
    const svc = WikiService.open(':memory:');
    const sync = syncOf(f, svc);
    sync.afterChange(PROJECT, ['bio']);
    sync.afterFull(PROJECT);
    await sync.idle();
    expect(sync.recent()).toEqual([]);
    expect(() => svc.wiki(WIKI)).toThrow();
  });

  it('after a change snapshot, re-imports only the pages it took (changes arriving together in one run)', async () => {
    const { f, svc } = await imported();
    const bio = { ...f.specs.get('bio')! };
    bio.docs = [{ id: 'd-bio', name: 'Main', blocks: [para('b1', 'Mehrana was born in Ashar at dawn.')] }];
    const ashar = { ...f.specs.get('ashar')! };
    ashar.docs = [
      { id: 'd-ashar', name: 'Main', blocks: [para('k1', 'Changed, but not taken by this change.')] },
    ];
    f.world.addSnapshot('change', Date.UTC(2026, 11, 12, 3), [
      entryOf(f.world, bio),
      entryOf(f.world, ashar),
    ]);
    const sync = syncOf(f, svc);
    sync.afterChange(PROJECT, ['bio']);
    sync.afterChange(PROJECT, ['bio']);
    await sync.idle();
    expect(sync.recent()).toHaveLength(1);
    const r = sync.recent()[0]!;
    expect(r.kind).toBe('change');
    expect(r.failures).toEqual([]);
    expect(r.entities.updated).toBe(1);
    const doc = svc.entity(WIKI, 'Mehrana al-Khalid').documents.find((d) => d.name === 'Biography')!;
    expect(svc.document(doc.uid).blocks[0]!.text).toBe('Mehrana was born in Ashar at dawn.');
    const polity = svc.entity(WIKI, 'Kingdom of Ashar').documents[0]!;
    expect(svc.document(polity.uid).blocks[0]!.text).toBe('A river kingdom.');
  });

  it('after a full snapshot, checks the wiki for drift and writes nothing', async () => {
    const { f, svc } = await imported();
    const ashar = { ...f.specs.get('ashar')! };
    ashar.docs = [{ id: 'd-ashar', name: 'Main', blocks: [para('k1', 'Drifted.')] }];
    f.world.addSnapshot(
      'full',
      Date.UTC(2026, 11, 13),
      [...f.specs.values()].map((s) => entryOf(f.world, s.id === 'ashar' ? ashar : s)),
    );
    const revisions = svc.db.prepare('SELECT COUNT(*) AS n FROM revisions').get();
    const sync = syncOf(f, svc);
    sync.afterFull(PROJECT);
    await sync.idle();
    const r = sync.recent()[0]!;
    expect(r.kind).toBe('check');
    expect(r.drift.map((d) => d.subject)).toEqual(['Kingdom of Ashar']);
    expect(svc.db.prepare('SELECT COUNT(*) AS n FROM revisions').get()).toEqual(revisions);
  });
});
