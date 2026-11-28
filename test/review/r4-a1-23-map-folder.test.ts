/**
 * R4 A1-23 (ADR 0081, D3): `delete_map_feature` on a folder deletes its features first, then the folder. Revert made
 * them again in step order: the features first, under a folder that did not exist yet, which LegendKeeper refuses. Now
 * deletions are undone in reverse step order, parents first.
 */
import type { Client } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { jobTargets, type JobRecord } from '../../src/review/targets.js';
import type { MockRequest, MockResponse } from '../contract/mock-lk.js';
import { PROJECT } from '../tools/helpers.js';
import { S, snapshotsWorld, type SnapshotsWorld } from '../snapshots/world.js';

vi.setConfig({ testTimeout: 120_000 });

type Obj = Record<string, unknown>;

describe('the order of a cascade’s deletions', () => {
  it('a folder deleted after its features is made again before them', () => {
    const folder = { id: 'fold0001', type: 'folder', name: 'Shrines', rank: 'a0' };
    const pin = { id: 'pinn0001', type: 'pin', name: 'Torii', parentId: 'fold0001', pos: [1, 1], rank: 'a0' };
    const p = (id: string) => ({ path: { resourceId: 'r1', documentId: 'd1', featureId: id } });
    const step = (stepNo: number, opId: string, params: Obj) => ({
      stepNo,
      opId,
      opKind: 'write',
      status: 'succeeded',
      maybeSent: false,
      params,
      options: {},
      result: {},
    });
    const rec = {
      job: {
        id: 'j1',
        projectId: 'p',
        principalId: 'pat_agent',
        approvedBy: null,
        origin: { kind: 'mcp', tool: 'delete_map_feature' },
      },
      chronology: null,
      steps: [
        step(1, 'bridge.expect', { body: { checks: [] } }),
        step(2, 'deleteFeature', p('pinn0001')),
        step(3, 'deleteFeature', p('fold0001')),
      ],
      journal: [
        { id: 1, stepNo: 2, opId: 'deleteFeature', preImage: pin },
        { id: 2, stepNo: 3, opId: 'deleteFeature', preImage: { ...folder, with: { removedWithIt: [pin] } } },
      ],
    } as unknown as JobRecord;
    const order = jobTargets(rec).map((t) => (t.kind === 'entity' ? t.undo.path.featureId : t.kind));
    expect(order).toEqual(['fold0001', 'pinn0001']);
  });
});

let w: SnapshotsWorld;
let agent: Client;

/** As LegendKeeper: a feature put in a folder the map does not hold is refused. */
function orphansRefused(req: MockRequest): MockResponse | undefined {
  const m = /\/docs\/([^/]+)\/features$/.exec(req.path.replace(/\/$/, ''));
  if (!m || req.method !== 'POST') return undefined;
  const parent = (req.body as Obj | undefined)?.parentId;
  if (typeof parent !== 'string') return undefined;
  if ((w.features.get(m[1]!) ?? []).some((f) => f.id === parent)) return undefined;
  return {
    status: 400,
    body: { code: 'VALIDATION_ERROR', message: 'parentId is not a folder of this map', requestId: 'r4' },
  };
}

beforeAll(async () => {
  w = await snapshotsWorld();
  // Before the world's own map model, which would take the feature.
  const routes = [...w.overrides];
  w.overrides.clear();
  w.overrides.set(/\/docs\/[^/]+\/features$/, orphansRefused);
  for (const [re, fn] of routes) w.overrides.set(re, fn);
  agent = await w.stack.connect(w.stack.newToken('r4-a1-23-agent', 'write').token);
});
afterAll(async () => w?.close());

it('Revert of a map folder’s delete makes the folder again first, then the features in it', async () => {
  const before = structuredClone(w.features.get(w.d.map)!);
  const r = await w.stack.call(agent, 'delete_map_feature', {
    project: 'test',
    page: S.atlas,
    document: w.d.map,
    feature: 'fold0001',
    confirm: true,
    cascade: true,
  });
  expect(r.isError, r.text).toBe(false);
  const jobId = String(r.body.jobId);
  expect((await w.stack.runtime.engine.wait(PROJECT, jobId, 25_000)).status).toBe('succeeded');
  expect(w.features.get(w.d.map)!.map((f) => String(f.id))).toEqual(['reg00001']);
  const rv = await w.stack.runtime.reverts.revert('owner', PROJECT, jobId);
  expect(rv.status, JSON.stringify(rv)).toBe('submitted');
  if (rv.status !== 'submitted') return;
  const done = await w.stack.runtime.engine.wait(PROJECT, rv.revertJobId, 25_000);
  expect(done.status, JSON.stringify(done.lastError)).toBe('succeeded');
  const back = new Map(w.features.get(w.d.map)!.map((f): [string, Obj] => [String(f.id), f]));
  for (const f of before)
    expect(
      back.get(f.id as string)?.parentId,
      `${String(f.id)}: ${JSON.stringify([...back.values()])}`,
    ).toEqual(f.parentId);
});
