/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/unbound-method -- parsed JSON tool results; the test world's `call` */
/**
 * R4 A1-06 (ADR 0070 D2 and G9, ADR 0077 A4): the loose pieces an art job moves are read live again inside the job, in
 * BOTH forms. A groups call put its moves in `art.outfits[]` and the in-job check (`pack.art_layout`) was built only
 * from the single form's `art.outfit`, so a piece the owner moved while the job waited was pulled back out of the
 * owner's folder. And the planner's live read (`refreshFolder`) kept a piece the owner moved into a folder the asset
 * tree had never seen in its old place, so a plan was made from the cache.
 *
 * At scope write (direct jobs), a held archive entry makes the job wait (`waiting_staging`) while the owner moves the
 * loose piece: the job stops with ART_LAYOUT_CHANGED before any write, and the piece stays where the owner put it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MockRequest, MockResponse } from '../contract/mock-lk.js';
import { ownersWorld, PROJECT, TPL, type OwnersWorld } from '../packs/owners-world.js';
import { SidebarModel } from '../resources/world.js';
import { drain, until, uploadZip } from '../f7c/helpers.js';
import { tinyImage, zip } from '../f7c/zip.js';
import { ART_KEYS, img, stage } from './world.js';

let w: OwnersWorld;
beforeAll(async () => {
  w = await ownersWorld({ toolModes: 'seed' }); // scope write: the art calls run as direct jobs (F12)
  w.sidebars.page(TPL.art, [
    SidebarModel.kv(
      'kvtart0',
      'PROPERTIES',
      ART_KEYS.map((k) => [k, ''] as [string, string]),
    ),
    SidebarModel.links('dptart0', 'Dependencies', []),
    SidebarModel.links('rltart0', 'Related Sources', []),
    { id: 'tgtart0', kind: 'unsupported' as const, title: 'TAGS' },
  ]);
});
afterAll(async () => {
  await w?.close();
});

const CH = 'Nadira al-Khalid';
const call = (args: Record<string, unknown>) =>
  w.call('arkona_add_character_art', { character: CH, project: 'test', ...args });
const job = (id: string) => w.stack.runtime.engine.queries.getJob(PROJECT, id)!;
const done = (id: string) => ['succeeded', 'failed', 'cancelled'].includes(job(id).status);
const pieceOf = (outfit: string, label = 'Outfit Reference - Front') =>
  w.assets.byName(`${CH} - ${outfit} - ${label}`)[0]!;
const folderNamed = (name: string) => w.assets.byName(name).find((a) => a.type === 'FOLDER');

/** An archive entry the bridge holds (no room to stage it), so the job that places it waits (`waiting_staging`). */
async function heldEntry(name: string): Promise<{ archiveId: string; release: () => void }> {
  const images = w.stack.runtime.images;
  const settings = images.settings.images as { stagedMaxBytes: number };
  const cap = settings.stagedMaxBytes;
  settings.stagedMaxBytes = images.stagingRoom().used;
  const r = await uploadZip(w, w.call, zip([{ name, data: await tinyImage('png') }]), { character: CH });
  expect(r.isError, r.text).toBe(false);
  return {
    archiveId: String(r.body.archive_id),
    release: () => {
      settings.stagedMaxBytes = cap;
      images.archives.kick();
    },
  };
}

describe('R4 A1-06: a moved loose piece stops the art job (ART_LAYOUT_CHANGED), in both forms', () => {
  it(
    'setup: an Art page, one loose Silk Robe piece and one loose Sun Veil piece',
    { timeout: 60_000 },
    async () => {
      const ids = await Promise.all([1, 2, 3].map(() => stage(w)));
      const p = await call({
        groups: [
          { images: [img(ids[0]!, 'Primary Reference - Portrait')] },
          { outfit: 'Silk Robe', images: [img(ids[1]!, 'Outfit Reference - Front')] },
          { outfit: 'Sun Veil', images: [img(ids[2]!, 'Outfit Reference - Front')] },
        ],
      });
      expect(p.isError, p.text).toBe(false);
      const id = String(p.body.jobId);
      await until(() => done(id), 30_000);
      expect(job(id).status, JSON.stringify(job(id).lastError)).toBe('succeeded');
      await drain(w);
      const wardrobe = folderNamed('Wardrobe')!;
      expect(pieceOf('Silk Robe').folderId).toBe(wardrobe.id);
      expect(pieceOf('Sun Veil').folderId).toBe(wardrobe.id);
    },
  );

  for (const form of ['groups', 'single'] as const) {
    it(
      `${form}: the owner moves the loose piece while the job waits; the job stops before any write`,
      { timeout: 60_000 },
      async () => {
        const outfit = form === 'groups' ? 'Silk Robe' : 'Sun Veil';
        const loose = pieceOf(outfit);
        const charFolder = w.assets.assets.get(loose.folderId!)!.folderId!; // Wardrobe's parent: the character's folder
        const entry = `${form}-back.png`;
        const held = await heldEntry(entry);
        const image = {
          archive: { id: held.archiveId, entry },
          label: 'Outfit Reference - Back',
          interpretation: 'What the back establishes.',
        };
        // The call waits for its job (at most 25 s): meanwhile the job waits for the held entry, and the owner moves the
        // loose piece into the character's own folder.
        const answer =
          form === 'groups'
            ? call({ groups: [{ outfit, images: [image] }] })
            : call({ outfit, images: [image] });
        let id = '';
        await until(() => {
          const j = w.stack.runtime.engine.queries
            .listJobs(PROJECT, { status: 'queued', limit: 10 })
            .find((x) => x.waitReason?.held === 'waiting_staging');
          id = j?.id ?? '';
          return j !== undefined;
        }, 15_000);
        // Planned with the loose piece moved into a new Wardrobe / <Outfit> folder.
        const moves = job(id).steps.filter((s) => s.opId === 'updateAsset');
        expect(moves.map((s) => s.params?.path?.assetId)).toEqual([loose.id]);
        w.assets.outsideMove(loose.id, charFolder);
        const assetsMade = w.lkUploads.filter((u) => (u as { op: string }).op === 'createImageAsset').length;
        held.release();
        const p = await answer;
        await until(() => done(id), 30_000);
        expect(job(id).status).toBe('failed');
        expect((job(id).lastError as { code?: string } | null)?.code).toBe('ART_LAYOUT_CHANGED');
        expect(JSON.stringify(job(id).lastError)).toContain(`${CH} - ${outfit} - Outfit Reference - Front`);
        // Nothing written: the piece is where the owner put it, and no outfit folder was made.
        expect(w.assets.assets.get(loose.id)!.folderId).toBe(charFolder);
        expect(folderNamed(outfit)).toBeUndefined();
        expect(w.lkUploads.filter((u) => (u as { op: string }).op === 'createImageAsset').length).toBe(
          assetsMade,
        );
        expect(w.assets.byName(`${CH} - ${outfit} - Outfit Reference - Back`)).toEqual([]);
        expect(p.text).toContain('ART_LAYOUT_CHANGED');
      },
    );
  }
});

describe('R4 A1-06: the live read follows a piece the owner moved into a folder the asset tree has never seen', () => {
  it('setup: one loose Moon Sash piece and one loose Rain Cloak piece', { timeout: 60_000 }, async () => {
    const ids = await Promise.all([1, 2].map(() => stage(w)));
    const p = await call({
      groups: [
        { outfit: 'Moon Sash', images: [img(ids[0]!, 'Outfit Reference - Front')] },
        { outfit: 'Rain Cloak', images: [img(ids[1]!, 'Outfit Reference - Front')] },
      ],
    });
    expect(p.isError, p.text).toBe(false);
    const id = String(p.body.jobId);
    await until(() => done(id), 30_000);
    expect(job(id).status, JSON.stringify(job(id).lastError)).toBe('succeeded');
  });

  for (const form of ['groups', 'single'] as const) {
    it(
      `${form}: the plan sees the piece where it is now (no move), and the job leaves it there`,
      { timeout: 60_000 },
      async () => {
        const outfit = form === 'groups' ? 'Moon Sash' : 'Rain Cloak';
        const loose = pieceOf(outfit);
        const wardrobe = loose.folderId!;
        // Made in the app and never listed by the bridge: the asset tree does not know this folder.
        const elsewhere = w.assets.folder(`Owner Archive (${form})`, null);
        expect(w.stack.runtime.assets.queries.folder(PROJECT, elsewhere).data).toBeFalsy();
        w.assets.outsideMove(loose.id, elsewhere);
        const id = await stage(w);
        const args =
          form === 'groups'
            ? { groups: [{ outfit, images: [img(id, 'Outfit Reference - Back')] }] }
            : { outfit, images: [img(id, 'Outfit Reference - Back')] };
        const dry = await call({ ...args, dryRun: true });
        expect(dry.isError, dry.text).toBe(false);
        // The piece is no longer loose in Wardrobe: the new piece is the outfit's only one, and nothing is moved.
        if (form === 'groups')
          expect(dry.body.groups[0]).toMatchObject({ existingPieces: 0, total: 1, moves: [] });
        else expect(dry.body.placement).toMatchObject({ existingPieces: 0, total: 1, moves: [] });
        // The asset tree followed the live read: the folder's chain was read, the piece is in it.
        expect(w.stack.runtime.assets.queries.folder(PROJECT, elsewhere).data?.name).toBe(
          `Owner Archive (${form})`,
        );
        expect(w.stack.runtime.assets.queries.asset(PROJECT, loose.id).data?.folderId).toBe(elsewhere);
        // For real: the job succeeds, the new piece goes loose in Wardrobe, the owner's piece stays where it is.
        const p = await call(args);
        expect(p.isError, p.text).toBe(false);
        const jobId = String(p.body.jobId);
        await until(() => done(jobId), 30_000);
        expect(job(jobId).status, JSON.stringify(job(jobId).lastError)).toBe('succeeded');
        expect(w.assets.assets.get(loose.id)!.folderId).toBe(elsewhere);
        expect(pieceOf(outfit, 'Outfit Reference - Back').folderId).toBe(wardrobe);
        expect(folderNamed(outfit)).toBeUndefined();
      },
    );
  }
});

describe('R4 A1-06: refreshFolder never leaves a moved item in its old place', () => {
  const service = () => w.stack.runtime.assets;
  const wardrobeId = () => folderNamed('Wardrobe')!.id;
  /** An image the tree holds loose in Wardrobe. */
  const known = async (name: string) => {
    const id = w.assets.image(name, wardrobeId());
    expect((await service().refreshFolder(PROJECT, wardrobeId(), { depth: 1 })).ok).toBe(true);
    expect(service().queries.asset(PROJECT, id).data?.folderId).toBe(wardrobeId());
    return id;
  };

  it('moved two folders deep into folders the tree has never seen: their chain is read, the item put where it is', async () => {
    const id = await known('R4 probe one');
    const top = w.assets.folder('Owner Store', null);
    const keep = w.assets.folder('Keep', top);
    w.assets.outsideMove(id, keep);
    const r = await service().refreshFolder(PROJECT, wardrobeId(), { depth: 1 });
    // The listing, the item's getAsset, then its two folders' getAsset.
    expect(r).toEqual({ ok: true, requests: 4 });
    expect(service().queries.asset(PROJECT, id).data?.folderId).toBe(keep);
    expect(service().queries.folder(PROJECT, keep).data?.path.names).toEqual(['Owner Store', 'Keep']);
  });

  it('its folder cannot be read: the read fails, the item is dropped from its old place, a later listing finds it', async () => {
    const id = await known('R4 probe two');
    const vault = w.assets.folder('Owner Vault', null);
    w.assets.outsideMove(id, vault);
    const route = new RegExp(`/assets/${vault}$`);
    w.overrides.set(route, (req: MockRequest): MockResponse | undefined =>
      req.method === 'GET'
        ? {
            status: 400,
            body: { code: 'VALIDATION_FAILED', message: 'refused for the test', requestId: 'r-a106' },
          }
        : undefined,
    );
    try {
      const r = await service().refreshFolder(PROJECT, wardrobeId(), { depth: 1 });
      expect(r.ok).toBe(false);
      expect(service().queries.asset(PROJECT, id).data).toBeNull();
    } finally {
      w.overrides.delete(route);
    }
    expect((await service().refreshFolder(PROJECT, null, { depth: 64 })).ok).toBe(true);
    expect(service().queries.asset(PROJECT, id).data?.folderId).toBe(vault);
  });
});
