/* eslint-disable @typescript-eslint/no-unsafe-member-access -- parsed JSON tool results */
/**
 * v3 F13 (ADR 0083, C1): `arkona_create_owner`'s batch form against the mock LegendKeeper (the owners world, never
 * fetched): five owners in ONE call at scope `write`, two of them in a nation index the batch makes once, as ONE job
 * that reads back, then Revert; the refusals of every entry together with nothing written; `homeKey` ordering and a
 * cycle refused; the cap setting.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { O, ownerText, ownersWorld, PROJECT, type OwnersWorld } from '../packs/owners-world.js';

vi.setConfig({ testTimeout: 180_000 });

let w: OwnersWorld;
beforeAll(async () => {
  w = await ownersWorld({ toolModes: 'seed' });
});
afterAll(async () => w?.close());

const rt = () => w.stack.runtime;
const owner = (over: Record<string, unknown>) => ({
  type: 'Institution',
  descriptor: 'Institution Reference',
  status: 'authoritative',
  referenceType: 'Institution Reference',
  scope: 'An institution',
  temporalScope: '4A 100 - 4A 300',
  markdown: ownerText('An institution of the batch.'),
  ...over,
});

const five = () => [
  owner({
    key: 'court',
    name: 'Tarim High Court',
    nation: 'Sultanate of Tarim',
    promoteNation: true,
    home: 'Sultanate of Tarim',
  }),
  owner({
    key: 'treasury',
    name: 'Tarim Treasury',
    nation: 'Sultanate of Tarim',
    promoteNation: true,
    home: 'Sultanate of Tarim',
    relatedKeys: ['court'],
  }),
  owner({
    key: 'guild',
    name: 'Salahad Glassmakers Guild',
    home: 'Salahad Institutions',
    dependencyKeys: ['court'],
  }),
  owner({ key: 'scribes', name: 'Salahad Scribes Hall', home: 'Salahad Institutions' }),
  owner({ key: 'draft', name: 'Salahad Bead Exchange', home: 'Salahad Institutions', status: 'working' }),
];

describe('the batch form at scope write (C1)', () => {
  it('a dry run plans all five, the nation index once, and writes nothing', async () => {
    const before = w.seen.length;
    const r = await w.call('arkona_create_owner', { owners: five(), dryRun: true, project: 'test' });
    expect(r.isError, r.text).toBe(false);
    expect(w.seen.slice(before).filter((l) => !l.startsWith('GET'))).toEqual([]);
    const names = (r.body.pages as { name: string }[]).map((p) => p.name);
    expect(names.filter((n) => n === '[INDEX] Sultanate of Tarim')).toHaveLength(1);
    expect(names).toEqual(
      expect.arrayContaining([
        '[BSRC] Tarim High Court - Institution Reference',
        '[BSRC] Tarim Treasury - Institution Reference',
        '[BSRC] Salahad Glassmakers Guild - Institution Reference',
        '[BSRC] Salahad Scribes Hall - Institution Reference',
        '[BWRK] Salahad Bead Exchange - Institution Reference',
      ]),
    );
    const batch = r.body.batch as { key: string; home: string | null; name: string }[];
    expect(batch.map((b) => b.key)).toEqual(['court', 'treasury', 'guild', 'scribes', 'draft']);
    expect(batch.find((b) => b.key === 'treasury')!.home).toBe('[INDEX] Sultanate of Tarim');
  });

  it('ONE job makes every page, placed and read back; Revert covers the whole job', async () => {
    const r = await w.call('arkona_create_owner', { owners: five(), project: 'test' });
    expect(r.isError, r.text).toBe(false);
    const job = await rt().engine.wait(PROJECT, String(r.body.jobId), 60_000);
    expect(job.status, JSON.stringify(job.lastError)).toBe('succeeded');
    const owners = r.body.owners as { key: string; home: string; name: string }[];
    expect(owners).toHaveLength(5);
    const nation = w.repo.children(O.salahadPolities).filter((x) => x.name === '[INDEX] Sultanate of Tarim');
    expect(nation).toHaveLength(1);
    const inNation = w.repo.children(nation[0]!.id).map((x) => x.name);
    expect(inNation).toEqual(
      expect.arrayContaining([
        '[BSRC] Tarim High Court - Institution Reference',
        '[BSRC] Tarim Treasury - Institution Reference',
      ]),
    );
    const inst = w.repo.children(O.salahadInstitutions).map((x) => x.name);
    const ours = inst.filter((n) => n.includes('Glassmakers') || n.includes('Scribes'));
    expect(ours).toEqual([...ours].sort());
    // Revert: the whole job (every page it made deleted again, the Reference moved back).
    const rv = await rt().reverts.revert('owner', PROJECT, job.id);
    expect(rv.status, JSON.stringify(rv)).toBe('submitted');
    if (rv.status !== 'submitted') return;
    const done = await rt().engine.wait(PROJECT, rv.revertJobId, 60_000);
    expect(done.status, JSON.stringify(done.lastError)).toBe('succeeded');
    expect(w.repo.children(O.salahadPolities).map((x) => x.name)).not.toContain('[INDEX] Sultanate of Tarim');
    expect(w.repo.children(O.salahadPolities).map((x) => x.id)).toContain(O.tarim);
  });
});

const mainDoc = (id: string) => w.repo.liveDocs(w.repo.live(id)!).find((d) => d.name === 'Main')!.id;
const pageNamed = (name: string) =>
  [...w.repo.res.values()].find((r) => r.deletedAt === null && r.name === name);

/** A routing section on an index (as the owner keeps one): its pages, one line each. */
function routing(index: string): void {
  w.repo.blocks.set(mainDoc(index), {
    version: Date.now(),
    blocks: [
      { id: `${index}h1`, kind: 'heading', level: 2, content: [{ text: 'Purpose' }] },
      { id: `${index}p1`, kind: 'paragraph', content: [{ text: 'Routes to the pages of this index.' }] },
      { id: `${index}h2`, kind: 'heading', level: 2, content: [{ text: 'How to Use This Index' }] },
      { id: `${index}p2`, kind: 'paragraph', content: [{ text: 'One line per page.' }] },
      { id: `${index}h3`, kind: 'heading', level: 2, content: [{ text: 'Index Boundaries' }] },
      { id: `${index}p3`, kind: 'paragraph', content: [{ text: 'Routing only.' }] },
    ],
  });
}

describe('links, routing and shared indexes (C1)', () => {
  it('links by key name the batch’s own pages; two owners in one index get ONE routing write', async () => {
    routing(O.salahadInstitutions);
    const before = w.seen.length;
    const r = await w.call('arkona_create_owner', {
      owners: [
        owner({ key: 'a', name: 'Salahad Lamplighters', home: 'Salahad Institutions', relatedKeys: ['b'] }),
        owner({ key: 'b', name: 'Salahad Ropewalk', home: 'Salahad Institutions', dependencyKeys: ['a'] }),
      ],
      project: 'test',
    });
    expect(r.isError, r.text).toBe(false);
    const job = await rt().engine.wait(PROJECT, String(r.body.jobId), 60_000);
    expect(job.status, JSON.stringify(job.lastError)).toBe('succeeded');
    const a = pageNamed('[BSRC] Salahad Lamplighters - Institution Reference')!;
    const b = pageNamed('[BSRC] Salahad Ropewalk - Institution Reference')!;
    expect(w.sidebars.items(a.id, 'Related Sources').map((x) => x.resourceId)).toEqual([b.id]);
    expect(w.sidebars.items(b.id, 'Dependencies').map((x) => x.resourceId)).toEqual([a.id]);
    const doc = mainDoc(O.salahadInstitutions);
    const writes = w.seen.slice(before).filter((l) => !l.startsWith('GET') && l.includes(doc));
    expect(writes, writes.join('\n')).toHaveLength(1);
    const text = JSON.stringify(w.repo.blocks.get(doc)!.blocks);
    expect(text).toContain(a.id);
    expect(text).toContain(b.id);
  });

  it('a subindex two entries name is made once; homeKey files a third in it', async () => {
    const sub = {
      nation: 'Al-Tibr',
      createSubindex: 'Al-Tibr Institutions',
      home: 'Al-Tibr Institutions',
    };
    const r = await w.call('arkona_create_owner', {
      owners: [
        owner({
          key: 'army',
          name: 'Al-Tibr Assay Office',
          ...sub,
        }),
        owner({
          key: 'fleet',
          name: 'Al-Tibr Mint',
          ...sub,
        }),
        owner({
          key: 'guard',
          name: 'Al-Tibr Customs House',
          homeKey: 'army',
        }),
      ],
      dryRun: true,
      project: 'test',
    });
    expect(r.isError, r.text).toBe(false);
    const pages = r.body.pages as { name: string; parent: string }[];
    expect(pages.filter((p) => p.name.endsWith('Al-Tibr Institutions'))).toHaveLength(1);
    const batch = r.body.batch as { key: string; home: string | null; shares?: string[] }[];
    expect(batch.find((x) => x.key === 'fleet')!.shares![0]).toMatch(/Al-Tibr Institutions/);
    expect(batch.find((x) => x.key === 'guard')!.home).toMatch(/Al-Tibr Institutions$/);
  });
});

describe('validation first (C1)', () => {
  it('every entry’s refusals come back together, each naming its entry; nothing is written', async () => {
    const before = w.seen.length;
    const r = await w.call('arkona_create_owner', {
      owners: [
        owner({ key: 'ok', name: 'Salahad Weavers', home: 'Salahad Institutions' }),
        owner({ key: 'nohome', name: 'Salahad Dyers', home: 'Nowhere At All' }),
        owner({ key: 'noscope', name: 'Salahad Potters', home: 'Salahad Institutions', scope: undefined }),
      ],
      project: 'test',
    });
    expect(r.isError).toBe(true);
    const refusals = (r.body.error ?? r.body).refusals as { code: string; key: string; message: string }[];
    expect(refusals.map((x) => [x.key, x.code])).toEqual(
      expect.arrayContaining([
        ['nohome', 'HOME_NOT_FOUND'],
        ['noscope', 'OWNER_FACTS_INCOMPLETE'],
      ]),
    );
    expect(refusals.every((x) => x.message.startsWith('owners['))).toBe(true);
    expect(w.seen.slice(before).filter((l) => !l.startsWith('GET'))).toEqual([]);
    expect(pageNamed('[BSRC] Salahad Weavers - Institution Reference')).toBeUndefined();
  });

  it('keys: a duplicate, an unknown homeKey and a cycle are refused before any read', async () => {
    const before = w.seen.length;
    const dup = await w.call('arkona_create_owner', {
      owners: [
        owner({ key: 'x', name: 'A', home: 'Salahad Institutions' }),
        owner({ key: 'x', name: 'B', home: 'Salahad Institutions' }),
      ],
      project: 'test',
    });
    expect(dup.text).toMatch(/DUPLICATE_KEY/);
    const unknown = await w.call('arkona_create_owner', {
      owners: [owner({ key: 'x', name: 'A', homeKey: 'nope' })],
      project: 'test',
    });
    expect(unknown.text).toMatch(/UNKNOWN_KEY/);
    const cycle = await w.call('arkona_create_owner', {
      owners: [
        owner({ key: 'x', name: 'A', homeKey: 'y' }),
        owner({ key: 'y', name: 'B', homeKey: 'z' }),
        owner({ key: 'z', name: 'C', homeKey: 'x' }),
      ],
      project: 'test',
    });
    expect(cycle.isError).toBe(true);
    expect(cycle.text).toMatch(/HOME_KEY_CYCLE/);
    // The governance is read (the pack's basis) but no page.
    expect(w.seen.slice(before).filter((l) => !l.startsWith('GET'))).toEqual([]);
  });

  it('the cap is a setting (PACK_CREATE_OWNER_BATCH_MAX, default 25), refused before any read', async () => {
    const before = w.seen.length;
    const r = await w.call('arkona_create_owner', {
      owners: Array.from({ length: 26 }, (_, n) =>
        owner({ name: `Capped ${n}`, home: 'Salahad Institutions' }),
      ),
      project: 'test',
    });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/BATCH_TOO_LARGE/);
    expect(r.text).toMatch(/PACK_CREATE_OWNER_BATCH_MAX/);
    expect(w.seen.length).toBe(before);
  });

  it('the single form and the batch form are not mixed', async () => {
    const r = await w.call('arkona_create_owner', {
      type: 'Institution',
      owners: [owner({ name: 'Mixed', home: 'Salahad Institutions' })],
      project: 'test',
    });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/OR the single form/);
  });
});
