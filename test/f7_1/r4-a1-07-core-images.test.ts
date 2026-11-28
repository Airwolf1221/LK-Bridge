/* eslint-disable @typescript-eslint/no-unsafe-assignment -- an asymmetric matcher (expect.stringMatching) in an object literal */
/**
 * R4 A1-07 (ADR 0072 D3: an image is "never dropped"): whether an image is already on the Art page was decided from
 * the read made when the upgrade was planned, and inside the job the Core's filler removed every block that still
 * showed the planned file, without reading the Art page again. The owner removing the image from the Art page after
 * planning left it on neither page. Now the job reads the Art page's images inside the job, just before the Core's
 * write, and keeps on the Core any planned removal whose file the Art page no longer holds, saying so in its result.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OwnersWorld } from '../packs/owners-world.js';
import { approve } from '../packs/world.js';
import { biography, coreWorld, F, URL_SHIRA } from './world.js';

let w: OwnersWorld;
beforeAll(async () => {
  w = await coreWorld({ toolModes: 'propose' });
});
afterAll(async () => {
  await w?.close();
});

type Block = { id?: string; kind: string; url?: string; content?: { text?: string }[] };
const mainDoc = (id: string) => w.repo.liveDocs(w.repo.res.get(id)!).find((d) => d.name === 'Main')!;
const blocksOf = (id: string) => (w.repo.blocks.get(mainDoc(id).id)!.blocks ?? []) as Block[];
/** An edit in the app: the document's blocks replaced, its version moved on. */
const setBlocks = (id: string, blocks: unknown[]) => {
  const cur = w.repo.blocks.get(mainDoc(id).id)!;
  w.repo.blocks.set(mainDoc(id).id, { version: (Number(cur.version) || 2) + 1, blocks });
};
const para = (id: string, text: string) => ({ id, kind: 'paragraph', content: [{ text }] });
const heading = (id: string, level: number, text: string) => ({
  id,
  kind: 'heading',
  level,
  content: [{ text }],
});
const images = (id: string) => blocksOf(id).filter((b) => b.kind === 'image');
/** A second image on both pages (the one the Art page keeps): it leaves the Core as planned. */
const ROBE = 'https://assets.legendkeeper.com/1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f.webp';
const upgrade = () =>
  w.call('arkona_create_character', {
    name: 'ignored',
    target: 'Kamigawa Shirahime',
    pages: [biography()],
    project: 'test',
  });

describe('R4 A1-07: the Core upgrade keeps an image the Art page no longer holds', () => {
  it('the Art page is not reworded (so not written): its image removed after planning stays on the Core', async () => {
    // Two images on the Core, both on an Art page whose wording the upgrade does not change: the job does not write it.
    setBlocks(F.shira, [
      heading('sh1', 2, 'Purpose'),
      para('sh2', 'The Compact Character Reference for Kamigawa Shirahime.'),
      heading('sh3', 2, 'Visual Disposition'),
      { id: 'sh4', kind: 'image', url: URL_SHIRA, alt: 'Primary Reference - Portrait' },
      { id: 'sh4r', kind: 'image', url: ROBE, alt: 'Outfit Reference - Moon Court Robe' },
      para('sh5', 'Silver hair, the moon court’s white.'),
      heading('sh6', 2, 'Source Boundaries'),
      para('sh7', 'Identity only.'),
    ]);
    setBlocks(F.shiraArt, [
      heading('sa1', 2, 'Purpose'),
      para('sa2', 'Her approved visual references.'),
      heading('sa3', 2, 'Reference Images'),
      heading('sa4', 3, 'Primary Reference - Portrait'),
      { id: 'sa5', kind: 'image', url: URL_SHIRA, alt: 'Primary Reference - Portrait' },
      para('sa6', 'Silver hair.'),
      heading('sa4r', 3, 'Outfit Reference - Moon Court Robe'),
      { id: 'sa5r', kind: 'image', url: ROBE, alt: 'Outfit Reference - Moon Court Robe' },
      heading('sa7', 2, 'Source Boundaries'),
      para('sa8', 'Visual references only.'),
    ]);
    const p = await upgrade();
    expect(p.body.status, p.text).toBe('proposal_captured');
    // Planned: both leave the Core, the Art page holding them.
    expect((p.body.notes as string[]).join(' ')).toMatch(
      /Images: 2 the Art page already holds removed from the Core/,
    );
    // The owner removes the portrait from the Art page before approving.
    setBlocks(
      F.shiraArt,
      blocksOf(F.shiraArt).filter((b) => !['sa4', 'sa5', 'sa6'].includes(b.id ?? '')),
    );
    const done = await approve(w, String(p.body.proposalId));
    expect(done.job?.status, JSON.stringify(done.job?.lastError)).toBe('succeeded');
    // Never dropped: the Core keeps its portrait (the upgrade's other changes made), and the job says so; the robe,
    // still on the Art page, left the Core as planned.
    expect(w.repo.live(F.shira)!.name).toBe('[BSRC] Kamigawa Shirahime - Character Core');
    expect(images(F.shira).map((b) => b.url)).toEqual([URL_SHIRA]);
    expect(images(F.shiraArt).map((b) => b.url)).toEqual([ROBE]);
    const kept = (done.job?.result as { kept?: { url: string; reason: string }[] }).kept;
    expect(kept).toEqual([
      expect.objectContaining({
        url: URL_SHIRA,
        reason: expect.stringMatching(/Kamigawa Shirahime - Character Art no longer holds it/),
      }),
    ]);
  });
});

describe('R4 A1-07: the same when the job writes the Art page first (its wording changes)', () => {
  let x: OwnersWorld;
  beforeAll(async () => {
    x = await coreWorld({ toolModes: 'propose' });
  });
  afterAll(async () => {
    await x?.close();
  });

  it('the Art page’s own write does not bring the image back; the Core keeps it and the job says so', async () => {
    const doc = (id: string) => x.repo.liveDocs(x.repo.res.get(id)!).find((d) => d.name === 'Main')!;
    const blocks = (id: string) => (x.repo.blocks.get(doc(id).id)!.blocks ?? []) as Block[];
    const p = await x.call('arkona_create_character', {
      name: 'ignored',
      target: 'Kamigawa Shirahime',
      pages: [biography()],
      project: 'test',
    });
    expect(p.body.status, p.text).toBe('proposal_captured');
    // The owner removes the portrait from the Art page (the fixture's, whose "her character reference" is reworded).
    const cur = x.repo.blocks.get(doc(F.shiraArt).id)!;
    x.repo.blocks.set(doc(F.shiraArt).id, {
      version: (Number(cur.version) || 2) + 1,
      blocks: blocks(F.shiraArt).filter((b) => !['sa4', 'sa5', 'sa6'].includes(b.id ?? '')),
    });
    const done = await approve(x, String(p.body.proposalId));
    expect(done.job?.status, JSON.stringify(done.job?.lastError)).toBe('succeeded');
    const art = blocks(F.shiraArt);
    expect(art.map((b) => (b.content ?? []).map((r) => r.text ?? '').join(''))).toContain(
      'Her approved visual references; her Character Core owns her identity.',
    );
    expect(art.filter((b) => b.kind === 'image')).toEqual([]);
    expect(
      blocks(F.shira)
        .filter((b) => b.kind === 'image')
        .map((b) => b.url),
    ).toEqual([URL_SHIRA]);
    expect((done.job?.result as { kept?: { url: string }[] }).kept?.map((k) => k.url)).toEqual([URL_SHIRA]);
  });
});
