/**
 * R4 B16 (ADR 0081's deferred item): Revert resets the bridge's own lifecycle record alongside the page.
 *
 * An agent at scope `write` archives Old Harbour directly (v3 F12): the page becomes `[BARC]` under `[INDEX] Archived`
 * and the lifecycle record says "archived, complete". The owner reverts the job on the Review page: the page is back,
 * and the record is marked reverted by the revert's own job (it stays, the history is never pruned). The tools pass it
 * over: `latest` no longer gives it as the page's last archiving, and `unarchive_page` refuses the page, which is not
 * archived. The dashboard's record says so. A store-level case: an incomplete record of a reverted job no longer asks for
 * a resume.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PROJECT } from '../tools/helpers.js';
import { L, lifecycleWorld, type LifecycleWorld } from './world.js';
import { adminGet } from '../packs/split-helpers.js';

let w: LifecycleWorld;
beforeAll(async () => {
  w = await lifecycleWorld();
}, 180_000);
afterAll(async () => w?.close());

const rt = () => w.stack.runtime;
const store = () => rt().lifecycle.store;

describe('Revert resets the lifecycle record (R4 B16)', () => {
  it('an archive reverted: the page back, its record marked reverted and passed over by the tools', async () => {
    const agent = await w.stack.connect(w.stack.newToken('b16-agent', 'write').token);
    const r = await w.stack.call(agent, 'archive_page', { project: 'test', page: L.harbour });
    expect(r.body.status, r.text).toBe('written');
    const jobId = String(r.body.jobId ?? (r.body.job as { id?: string } | undefined)?.id);
    await rt().engine.wait(PROJECT, jobId, 30_000);
    expect(w.repo.live(L.harbour)!.name).toMatch(/^\[BARC\]/);
    const rec = store().latest(PROJECT, L.harbour, ['archive', 'unarchive']);
    expect(rec).toMatchObject({ action: 'archive', state: 'complete', revertedAt: null });

    // The row the archiving added (it is kept, as Revert keeps a made row that changed since) needs the owner's
    // confirmation of the partial revert; everything else goes back.
    await rt().reverts.preview(PROJECT, jobId);
    const rv = await rt().reverts.revert('owner', PROJECT, jobId, { confirmPartial: true });
    expect(rv.status, JSON.stringify(rv)).toBe('submitted');
    if (rv.status !== 'submitted') return;
    const back = await rt().engine.wait(PROJECT, rv.revertJobId, 30_000);
    expect(back?.status, JSON.stringify(back?.lastError)).toBe('succeeded');
    expect(w.repo.live(L.harbour)!.name).toMatch(/^\[BSRC\] Old Harbour/);
    // Revert's follow-ups finish in the background: the record is marked once the revert has settled.
    for (let i = 0; i < 100 && store().record(PROJECT, rec!.id)!.revertedAt === null; i++)
      await new Promise((res) => setTimeout(res, 20));

    const after = store().record(PROJECT, rec!.id)!;
    expect(after).toMatchObject({ action: 'archive', state: 'complete', revertedBy: rv.revertJobId });
    expect(after.revertedAt).toEqual(expect.any(Number));
    // Passed over: not the page's last archiving any more.
    expect(store().latest(PROJECT, L.harbour, ['archive', 'unarchive'])).toBeNull();
    const un = await w.stack.call(agent, 'unarchive_page', {
      project: 'test',
      page: L.harbour,
      dryRun: true,
    });
    expect(un.text).toMatch(/NOT_ARCHIVED/);
    // The dashboard's record says it was reverted.
    const list = await adminGet(w as never, `/api/admin/lifecycle/records?project=test`);
    expect(list.status).toBe(200);
    const rows = (
      list.json as { records: { id: number; revertedAt: number | null; revertedBy: string | null }[] }
    ).records;
    const row = rows.find((x) => x.id === rec!.id);
    expect(row).toMatchObject({ revertedBy: rv.revertJobId });
  });

  it('an incomplete record of a reverted job asks for no resume', () => {
    const page = 'b16page1';
    const begun = store().begin(PROJECT, {
      pageId: page,
      pageName: '[BSRC] B16 Page',
      action: 'archive',
      date: '2026-11-28',
      previousState: 'authoritative',
      previousParentId: 'locs0001',
      previousRank: null,
      previousName: '[BSRC] B16 Page',
      previousPrefix: '[BSRC]',
      previousFacts: {
        status: 'Authoritative',
        continuityType: 'CANON',
        scope: null,
        temporalScope: null,
        lastMajorRevision: null,
      },
      tagsRemoved: [],
      tagsAdded: [],
      target: { name: '[BARC] B16 Page', parentId: 'arch0001', facts: {}, tagsRemove: [], tagsAdd: [] },
      principalId: 'agent',
      approver: null,
      jobId: 'jb16stop1',
      proposalId: null,
    });
    expect(store().incomplete(PROJECT, page)?.id).toBe(begun.id);
    expect(store().markReverted(PROJECT, 'jb16stop1', 'jb16back1')).toBe(1);
    expect(store().incomplete(PROJECT, page)).toBeNull();
    // Marked once: a second revert of the same job marks nothing more.
    expect(store().markReverted(PROJECT, 'jb16stop1', 'jb16back2')).toBe(0);
    expect(store().record(PROJECT, begun.id)).toMatchObject({ revertedBy: 'jb16back1' });
  });
});
