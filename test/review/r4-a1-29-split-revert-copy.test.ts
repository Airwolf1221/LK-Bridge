/**
 * R4 A1-29 (ADR 0081, D3: "before … an agent's job (or a Revert's)" deletes, a copy is kept): a split's Revert deletes
 * the pages the split made as the system principal with the split's own tool (`arkona_split_owner`, an owner-confirmed
 * `revert:` origin: src/packs/split/service.ts), an origin that was neither an agent's nor a Revert's, so no copy was
 * kept. It is a Revert's now.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { SYSTEM_PRINCIPAL } from '../../src/jobs/types.js';
import { copiesFor, copyOf } from '../../src/snapshots/delete-copy.js';
import { PROJECT } from '../tools/helpers.js';
import { S, snapshotsWorld, type SnapshotsWorld } from '../snapshots/world.js';

let w: SnapshotsWorld;
beforeAll(async () => {
  w = await snapshotsWorld({
    seed: (world) => {
      world.repo.seed({ id: 'a29split', name: 'Made by a split', parentId: S.locations, tags: ['test'] });
    },
  });
});
afterAll(async () => w?.close());

/** The origin of a split's Revert's deletion job (src/packs/split/service.ts, `afterRevert`). */
const splitRevert = {
  kind: 'ui' as const,
  client: 'dashboard',
  tool: 'arkona_split_owner',
  detail: 'revert:jsplit01',
  principal: SYSTEM_PRINCIPAL,
  ownerConfirmed: true as const,
};

it('a split’s Revert keeps a copy of each page it deletes', async () => {
  expect(copiesFor({ principalId: SYSTEM_PRINCIPAL.principalId, origin: splitRevert })).toBe(true);
  // The bridge's own work keeps none (as before).
  const ownWork = { kind: 'maintenance', tool: 'arkona_split_owner' };
  expect(copiesFor({ principalId: SYSTEM_PRINCIPAL.principalId, origin: ownWork })).toBe(false);
  const r = await w.stack.runtime.engine.submit({
    kind: 'batch_ops',
    project: PROJECT,
    steps: [{ op: 'deleteResource', params: { path: { resourceId: 'a29split' } } }],
    onError: 'stop',
    priority: 'P1',
    origin: splitRevert,
    internal: true,
  });
  const jobId = (r as { jobId: string }).jobId;
  const job = await w.stack.runtime.engine.wait(PROJECT, jobId, 25_000);
  expect(job.status, JSON.stringify(job.lastError)).toBe('succeeded');
  expect(w.repo.live('a29split')).toBeFalsy();
  const copy = copyOf(w.stack.db, jobId, 1);
  expect(copy, 'a copy kept before the delete').not.toBeNull();
  expect(copy!.pages.map((p) => p.id)).toEqual(['a29split']);
});
