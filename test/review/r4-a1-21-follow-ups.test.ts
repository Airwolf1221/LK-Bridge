/**
 * R4 A1-21 (ADR 0081, D3): a Revert's follow-ups (a page made again from its copy, a document restored, an asset uploaded
 * again) run after the revert job. Their outcome is on the Review card; an item whose follow-ups did not all succeed is
 * "reverted, incomplete" with what is not back (and stays in the unreviewed queue), and its follow-ups can be run again
 * (never refused as already reverted); follow-ups a stop left unfinished run again at start; and planning checks that a
 * delete's copy still exists (DELETE_COPY_RETENTION_DAYS prunes it).
 */
import sharp from 'sharp';
import type { Client } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PROJECT } from '../tools/helpers.js';
import { S, snapshotsWorld, type SnapshotsWorld } from '../snapshots/world.js';
import { startAdminStack } from '../admin/helpers.js';

vi.setConfig({ testTimeout: 120_000 });

let w: SnapshotsWorld;
let agent: Client;
const img = { torch: '', lantern: '' };

beforeAll(async () => {
  w = await snapshotsWorld({
    seed: (world) => {
      world.repo.seed({ id: 'pruned01', name: 'Pruned Copy', parentId: S.locations, tags: ['test'] });
    },
  });
  const t = w.stack.newToken('r4-a1-21-agent', 'write');
  w.stack.runtime.policy.commands.setShowLowLevelTools('owner', t.profileId, true);
  agent = await w.stack.connect(t.token);
  const webp = (r: number) =>
    sharp({ create: { width: 8, height: 4, channels: 3, background: { r, g: 90, b: 30 } } })
      .webp()
      .toBuffer();
  img.torch = w.addImage('Torch', S.folderB, await webp(200), 'imgtorch');
  img.lantern = w.addImage('Lantern', S.folderB, await webp(120), 'imglantn');
  await w.stack.runtime.snapshots.full(PROJECT, 'manual');
});
afterAll(async () => w?.close());

const rt = () => w.stack.runtime;
const call = (tool: string, args: Record<string, unknown>) =>
  w.stack.call(agent, tool, { project: 'test', ...args });
const jobOf = (r: { body: Record<string, unknown> }): string =>
  typeof r.body.jobId === 'string' ? r.body.jobId : String((r.body.job as { id?: unknown } | undefined)?.id);
const item = (jobId: string) =>
  rt()
    .review.list(PROJECT, { state: 'all', limit: 500 })
    .find((i) => i.jobId === jobId)!;
const note = (revertJobId: string) => {
  const row = w.stack.db
    .prepare('SELECT targets FROM job_reverts WHERE revert_job_id = ?')
    .get(revertJobId) as { targets: string };
  return JSON.parse(row.targets) as Record<string, unknown>;
};
async function until(what: string, ok: () => boolean): Promise<void> {
  for (let i = 0; i < 1600 && !ok(); i++) await new Promise((res) => setTimeout(res, 25));
  expect(ok(), what).toBe(true);
}
/** An agent's direct delete of an image, then the owner's Revert (its job succeeded). */
async function deleteThenRevert(assetId: string): Promise<{ jobId: string; revertJobId: string }> {
  const del = await call('lk_api_write', { operationId: 'deleteAsset', params: { path: { assetId } } });
  expect(del.isError, del.text).toBe(false);
  const jobId = jobOf(del);
  const r = await rt().reverts.revert('owner', PROJECT, jobId);
  expect(r.status, JSON.stringify(r)).toBe('submitted');
  if (r.status !== 'submitted') throw new Error('not submitted');
  expect((await rt().engine.wait(PROJECT, r.revertJobId, 25_000)).status).toBe('succeeded');
  return { jobId, revertJobId: r.revertJobId };
}
/** The next createImageAsset is refused by LegendKeeper (the upload again fails). */
const refuseNextUpload = () =>
  w.stack.mock.inject((c) => c.method === 'POST' && /\/assets\/images\/?$/.test(c.path), {
    kind: 'status',
    status: 400,
    code: 'VALIDATION_ERROR',
  });

describe('a follow-up that fails is seen, and can be run again', () => {
  it('the card says reverted, incomplete, with what is not back; Run again brings it back', async () => {
    refuseNextUpload();
    const { jobId, revertJobId } = await deleteThenRevert(img.torch);
    await until('the follow-ups ended', () => item(jobId).revert?.followUps?.state === 'incomplete');
    const it1 = item(jobId);
    expect(it1.revert).toMatchObject({ state: 'succeeded' });
    expect(it1.revert!.followUps!.notBack).toEqual(['Torch']);
    expect(it1.revert!.followUps!.problems.length).toBeGreaterThan(0);
    // Not marked reviewed: it stays in the queue until everything is back.
    expect(it1.reviewed).toBeNull();
    expect(w.assets.byName('Torch', S.folderB)).toHaveLength(0);

    // A second Revert is refused (the job was reverted), and says how to bring back the rest.
    const again = await rt().reverts.revert('owner', PROJECT, jobId);
    expect(again).toMatchObject({ status: 'refused', code: 'ALREADY_REVERTED' });
    expect(again.status === 'refused' ? again.message : '').toMatch(/not all back/);

    // The follow-ups run again (no ALREADY_REVERTED): the image is back, the item reverted.
    const out = rt().reverts.followUpsAgain('owner', PROJECT, jobId);
    expect(out, JSON.stringify(out)).toMatchObject({ status: 'running', followUps: 1 });
    await until('the follow-ups ran again', () => item(jobId).revert?.followUps?.state === 'done');
    expect(w.assets.byName('Torch', S.folderB)).toHaveLength(1);
    expect(item(jobId).reviewed).toMatchObject({ via: 'revert' });
    expect(note(revertJobId).followUpsDone).toHaveLength(1);
    // Nothing left to run.
    expect(rt().reverts.followUpsAgain('owner', PROJECT, jobId)).toMatchObject({
      status: 'refused',
      code: 'NOTHING_TO_RUN',
    });
  });
});

describe('planning checks that the copy still exists', () => {
  it('a delete whose copy was pruned is not planned “made again from the copy”', async () => {
    const del = await call('delete_resource', { page: 'pruned01', confirm: true });
    expect(del.isError, del.text).toBe(false);
    const jobId = jobOf(del);
    expect((await rt().engine.wait(PROJECT, jobId, 25_000)).status).toBe('succeeded');
    // DELETE_COPY_RETENTION_DAYS later the pruner forgets the copy's record (its snapshot then goes as any other).
    w.stack.db.prepare('DELETE FROM delete_copies WHERE job_id = ?').run(jobId);
    const preview = await rt().reverts.preview(PROJECT, jobId);
    const t = preview.targets.find((x) => x.kind === 'entity')!;
    expect(t.detail, JSON.stringify(t)).not.toMatch(/from the copy kept before the delete/);
    expect(t.state).toBe('not_revertible');
    expect(t.detail).toMatch(/copy kept before the delete is gone/);
  });
});

describe('follow-ups left unfinished by a stop run again at start', () => {
  it('a revert that succeeded before its follow-ups were recorded brings them back after a restart', async () => {
    refuseNextUpload();
    const { jobId, revertJobId } = await deleteThenRevert(img.lantern);
    await until('the follow-ups ended', () => item(jobId).revert?.followUps?.state === 'incomplete');
    // As if the bridge had stopped while they ran: nothing of their outcome recorded.
    const n = note(revertJobId);
    delete n.followUpsDone;
    w.stack.db
      .prepare('UPDATE job_reverts SET targets = ? WHERE revert_job_id = ?')
      .run(JSON.stringify(n), revertJobId);
    expect(item(jobId).revert?.followUps?.state).toBe('running');
    await w.stack.restart();
    await until('the follow-ups ran at start', () => item(jobId).revert?.followUps?.state === 'done');
    expect(w.assets.byName('Lantern', S.folderB)).toHaveLength(1);
  });
});

describe('the route', () => {
  it('POST /jobs/:id/revert/follow-ups needs confirm, and names a job it cannot find', async () => {
    const s = await startAdminStack();
    try {
      expect((await s.post(`/api/admin/jobs/job_unknown/revert/follow-ups`, {})).status).toBe(400);
      const none = await s.post(`/api/admin/jobs/job_unknown/revert/follow-ups`, { confirm: true });
      expect(none.status).toBe(404);
      expect(none.text).toContain('JOB_NOT_FOUND');
    } finally {
      await s.close();
    }
  });
});
