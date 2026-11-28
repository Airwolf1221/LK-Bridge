/**
 * R4 A1-07 (ADR 0072 D3: an image is "never dropped"), the split's path (R3-66): a split that upgrades its Compact
 * Character Reference to the Core removes the Core's image blocks its character's existing Art page holds. Whether the
 * Art page holds one was decided when the split was planned; the owner removing it from the Art page before approving
 * left it on neither page. Now the Art page's images are read inside the job just before the Core's write, and the
 * Core keeps an image the Art page no longer holds, the job's result saying so.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SidebarModel } from '../../resources/world.js';
import { OWNER_KEYS } from '../../packs/owners-world.js';
import { C, S, splitWorld, type SplitWorld } from '../../packs/split-world.js';
import { approveSplit } from '../../packs/split-helpers.js';
import { heading, para, propose, setBody } from './helpers.js';

vi.setConfig({ testTimeout: 300_000, hookTimeout: 300_000 });

const INDEX = 'thinidx7';
const CHRON = 'thinchr7';
const ART = 'thinart7';
const PORTRAIT = 'https://assets.legendkeeper.com/7f3e2d1c-0b9a-4c8d-9e7f-6a5b4c3d2e1f.webp';
const LAMP = 'https://assets.legendkeeper.com/2b4d6f8a-1c3e-4a5b-8d7f-9e0a1b2c3d4e.webp';

type Block = { id?: string; kind: string; url?: string };
const blocksOf = (w: SplitWorld, id: string) => (w.repo.blocks.get(w.mainOf(id))?.blocks ?? []) as Block[];

/**
 * Thin Lamp's set under his index: his Compact Reference (his portrait and his lamp in its Identity), his Chronicle and
 * his Art page (both images).
 */
async function thinWithArt(): Promise<SplitWorld> {
  const w = await splitWorld({
    seed: (world) => {
      const r = world.repo;
      r.seed({ id: INDEX, name: '[INDEX] Thin Lamp', parentId: C.qishen });
      r.res.get(S.thin)!.parentId = INDEX;
      r.seed({
        id: CHRON,
        name: '[BSRC] Thin Lamp - Chronicle',
        parentId: INDEX,
        referenceType: 'Character Biography',
        tags: ['CANON', 'Character', 'Biography'],
      });
      r.seed({
        id: ART,
        name: '[BSRC] Thin Lamp - Character Art',
        parentId: INDEX,
        referenceType: 'Character Art',
        tags: ['CANON', 'Character', 'Character Art'],
      });
    },
  });
  const sidebar = (id: string, referenceType: string, scope: string) =>
    w.sidebars.page(id, [
      SidebarModel.kv(
        `kv${id}`.slice(0, 8),
        'PROPERTIES',
        OWNER_KEYS.map((k) => [
          k,
          (
            {
              Status: 'Authoritative',
              'Continuity Type': 'CANON',
              Continuity: 'Main',
              Inheritance: 'None',
              Subject: 'Thin Lamp',
              'Reference Type': referenceType,
              Scope: scope,
              'Temporal Scope': '5A 880 - 5A 931',
              'Last Major Revision': '2026-11-01',
              Supersedes: 'None',
            } as Record<string, string>
          )[k] ?? '',
        ]),
      ),
      SidebarModel.links(`dp${id}`.slice(0, 8), 'Dependencies', []),
      SidebarModel.links(`rl${id}`.slice(0, 8), 'Related Sources', []),
      { id: `tg${id}`.slice(0, 8), kind: 'unsupported' as const, title: 'TAGS' },
    ]);
  sidebar(CHRON, 'Character Biography', 'Thin Lamp: his life');
  sidebar(ART, 'Character Art', 'Thin Lamp: his approved visual references');
  setBody(w, S.thin, [
    heading('th1', 2, 'Purpose'),
    para('th2', 'The reference for Thin Lamp, a lamplighter of Menkhet.'),
    heading('th3', 2, 'Identity'),
    para('th4', 'A Qishen lamplighter.'),
    { id: 'th4i', kind: 'image', url: PORTRAIT, alt: 'Primary Reference - Portrait' },
    { id: 'th4j', kind: 'image', url: LAMP, alt: 'Detail Reference - Lamp' },
    heading('th5', 2, 'Source Boundaries'),
    para('th6', 'Identity only.'),
    heading('th7', 2, 'Unresolved Material'),
    para('th8', 'None yet.'),
  ]);
  setBody(w, CHRON, [
    heading('tc1', 2, 'Purpose'),
    para('tc2', 'The chronicle of Thin Lamp’s life.'),
    heading('tc3', 2, 'Unresolved Material'),
    para('tc4', 'Who taught him the knack.'),
  ]);
  setBody(w, ART, [
    heading('ta1', 2, 'Purpose'),
    para('ta2', 'Thin Lamp’s approved visual references.'),
    heading('ta3', 2, 'Reference Images'),
    heading('ta4', 3, 'Primary Reference - Portrait'),
    { id: 'ta5', kind: 'image', url: PORTRAIT, alt: 'Primary Reference - Portrait' },
    para('ta6', 'His grey coat.'),
    heading('tb4', 3, 'Detail Reference - Lamp'),
    { id: 'tb5', kind: 'image', url: LAMP, alt: 'Detail Reference - Lamp' },
    para('tb6', 'His brass lamp.'),
    heading('ta7', 2, 'Source Boundaries'),
    para('ta8', 'Visual references only.'),
  ]);
  setBody(w, INDEX, [heading('ti1', 2, 'How to Use This Index'), para('ti2', 'The pages of Thin Lamp.')]);
  w.assets.image('Thin Lamp - Primary Reference - Portrait', null, { url: PORTRAIT });
  w.assets.image('Thin Lamp - Detail Reference - Lamp', null, { url: LAMP });
  await w.snapshot();
  return w;
}

describe('R4 A1-07: the split’s Core upgrade keeps an image the Art page no longer holds', () => {
  let w: SplitWorld;
  beforeAll(async () => {
    w = await thinWithArt();
  });
  afterAll(() => w?.close());

  it('each image planned to leave the Core: the one the Art page still holds leaves, the one it lost is kept', async () => {
    const p = await propose(w, {
      source: S.thin,
      destinations: [{ key: 'chron', kind: 'existing', page: CHRON, under: 'Unresolved Material' }],
      map: [
        { section: 'Purpose', to: 'stays' },
        { section: 'Identity', to: 'stays' },
        { section: 'Source Boundaries', to: 'stays' },
        { section: 'Unresolved Material', to: 'chron', summary: 'His open questions are on his Chronicle.' },
      ],
    });
    // The owner removes the lamp from the Art page before approving.
    setBody(
      w,
      ART,
      blocksOf(w, ART).filter((b) => !['tb4', 'tb5', 'tb6'].includes(b.id ?? '')),
    );
    const done = await approveSplit(w, p.proposalId);
    expect(done.job.status, JSON.stringify(done.job.lastError)).toBe('succeeded');
    expect(w.repo.live(S.thin)!.name).toBe('[BSRC] Thin Lamp - Character Core');
    // The portrait, still on the Art page, left the Core; the lamp is never dropped: it stays on the Core, and the job
    // says so.
    expect(
      blocksOf(w, S.thin)
        .filter((b) => b.kind === 'image')
        .map((b) => b.url),
    ).toEqual([LAMP]);
    expect(
      blocksOf(w, ART)
        .filter((b) => b.kind === 'image')
        .map((b) => b.url),
    ).toEqual([PORTRAIT]);
    const kept = (done.job.result as { kept?: { url: string; reason: string }[] }).kept;
    expect(kept?.map((k) => k.url)).toEqual([LAMP]);
    expect(kept?.[0]?.reason).toMatch(/Thin Lamp - Character Art no longer holds it/);
  });
});
