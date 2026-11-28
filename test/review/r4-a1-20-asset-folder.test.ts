/**
 * R4 A1-20 (ADR 0081, D3): an agent deletes an asset folder (`lk_api_write` `deleteAsset`). LegendKeeper deletes
 * everything inside it at any depth; the bridge kept each child image's bytes first, under the child's own id. Revert
 * makes the folder again in its old place under its old name (with the folders that were inside it), uploads every child
 * whose bytes were kept back into its folder, and lists a child with no kept bytes as not back. Before the fix, Revert
 * planned the folder as "uploaded again" and its follow-up asked for the folder's own id, which has no kept bytes: neither
 * the folder nor its images came back.
 */
import sharp from 'sharp';
import type { Client } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { PROJECT } from '../tools/helpers.js';
import { S, snapshotsWorld, type SnapshotsWorld } from '../snapshots/world.js';

vi.setConfig({ testTimeout: 120_000 });

let w: SnapshotsWorld;
let agent: Client;
let heraldry: string;
let banner: string;

beforeAll(async () => {
  w = await snapshotsWorld();
  const t = w.stack.newToken('r4-a1-20-agent', 'write');
  w.stack.runtime.policy.commands.setShowLowLevelTools('owner', t.profileId, true);
  agent = await w.stack.connect(t.token);
  // Inside “Characters” (S.folderA: Weeping Sea, Crest), a folder of its own with one image.
  heraldry = w.assets.folder('Heraldry', S.folderA, 'fldrh001');
  const png = await sharp({
    create: { width: 8, height: 4, channels: 3, background: { r: 9, g: 9, b: 200 } },
  })
    .webp()
    .toBuffer();
  banner = w.addImage('Banner', heraldry, png, 'imgban01');
  await w.stack.runtime.snapshots.full(PROJECT, 'manual');
});
afterAll(async () => w?.close());

const rt = () => w.stack.runtime;

it('Revert of an asset folder’s delete makes the folder again with its images; a child with no kept bytes is not back', async () => {
  const sea = w.assets.assets.get(S.imgSea)!;
  // The Banner's file cannot be fetched now: the owner allows this one folder delete without all its bytes.
  w.served.delete(banner);
  rt().images.store.grantOverride(PROJECT, S.folderA, 'owner', 600_000);
  const del = await w.stack.call(agent, 'lk_api_write', {
    project: 'test',
    operationId: 'deleteAsset',
    params: { path: { assetId: S.folderA } },
  });
  expect(del.isError, del.text).toBe(false);
  const jobId = String(del.body.jobId ?? (del.body.job as { id?: unknown } | undefined)?.id);
  expect(w.assets.assets.get(S.folderA)).toBeUndefined();
  expect(w.assets.assets.get(S.imgSea)).toBeUndefined();

  const preview = await rt().reverts.preview(PROJECT, jobId);
  const target = preview.targets.find((t) => t.kind === 'entity')!;
  expect(target, JSON.stringify(preview.targets)).toMatchObject({ state: 'ready', deletion: true });
  expect(target.detail).toMatch(/Characters/);
  expect(target.detail).toMatch(/Banner/);

  const r = await rt().reverts.revert('owner', PROJECT, jobId);
  expect(r.status, JSON.stringify(r)).toBe('submitted');
  if (r.status !== 'submitted') return;
  expect((await rt().engine.wait(PROJECT, r.revertJobId, 25_000)).status).toBe('succeeded');
  let note: { followUpsDone?: Record<string, unknown>[] } = {};
  for (let i = 0; i < 1200 && !note.followUpsDone; i++) {
    const row = w.stack.db
      .prepare('SELECT targets FROM job_reverts WHERE revert_job_id = ?')
      .get(r.revertJobId) as { targets: string };
    note = JSON.parse(row.targets) as typeof note;
    if (!note.followUpsDone) await new Promise((res) => setTimeout(res, 25));
  }
  const done = note.followUpsDone?.[0] ?? {};

  // The folder, in its old place (the library's root) under its old name, with the folder that was inside it.
  const folders = w.assets.byName('Characters', null).filter((a) => a.type === 'FOLDER');
  expect(folders, JSON.stringify(done)).toHaveLength(1);
  const folder = folders[0]!;
  expect(folder.id).not.toBe(S.folderA);
  const inner = w.assets.byName('Heraldry', folder.id).filter((a) => a.type === 'FOLDER');
  expect(inner, JSON.stringify(done)).toHaveLength(1);
  // Its images uploaded again into it from their kept bytes; the page that showed one is relinked.
  for (const name of ['Weeping Sea', 'Crest'])
    expect(w.assets.byName(name, folder.id), `${name}: ${JSON.stringify(done)}`).toHaveLength(1);
  const seaAgain = w.assets.byName(sea.name, folder.id)[0]!;
  expect(JSON.stringify(w.repo.blocks.get(w.d.main)!.blocks)).toContain(w.url(seaAgain.id));
  // The image whose bytes were not kept is not back, and the outcome says so.
  expect(w.assets.byName('Banner')).toHaveLength(0);
  expect(done.notBack, JSON.stringify(done)).toEqual(['Banner']);
});
