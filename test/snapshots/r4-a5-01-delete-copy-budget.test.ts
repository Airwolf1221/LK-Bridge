/**
 * R4 A5-01 (ADR 0081, D3): the copy kept before an agent's delete must wait for the budget as every step does, never fail
 * the delete on it.
 *
 * - A budget refusal of one of the copy's reads (or a restart's, its subclass) passed into `DELETE_COPY_FAILED`, which
 *   failed the agent's (or a Revert's) delete job. Now it passes through unchanged: the step parks and the job waits
 *   (`waiting_budget`), then the delete goes ahead with its copy.
 * - The copy's snapshot reads slept through a refusal inside the step, holding the page's locks. Now they read with
 *   `wait: false` (and the step's signal): a refusal becomes the step's budget wait.
 * - A delete refused before anything was deleted no longer lists the page under `removed`.
 */
import type { Client } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { BudgetExhaustedError } from '../../src/jobs/errors.js';
import type { JobView } from '../../src/jobs/types.js';
import { BudgetWaitError } from '../../src/lk/errors.js';
import { copyOf } from '../../src/snapshots/delete-copy.js';
import { PROJECT } from '../tools/helpers.js';
import { S, snapshotsWorld, type SnapshotsWorld } from './world.js';

vi.setConfig({ testTimeout: 120_000 });

let w: SnapshotsWorld;
let agent: Client;
beforeAll(async () => {
  w = await snapshotsWorld({
    seed: (world) => {
      for (const id of ['a501del1', 'a501del2', 'a501del3'])
        world.repo.seed({ id, name: `Delete ${id}`, parentId: S.locations, tags: ['test'] });
    },
  });
  agent = await w.stack.connect(w.stack.newToken('r4-a5-01-agent', 'write').token);
});
afterAll(async () => w?.close());

const rt = () => w.stack.runtime;
const fromCopier = () => /src\/snapshots\/(delete-copy|capture|service)\.ts/.test(new Error().stack ?? '');
/** The statuses a job goes through, as the engine reports them. */
function statusesOf(): { seen: Map<string, string[]>; off: () => void } {
  const seen = new Map<string, string[]>();
  const off = rt().engine.events.on('job', (e: { job: JobView }) => {
    seen.set(e.job.id, [...(seen.get(e.job.id) ?? []), e.job.status]);
  });
  return { seen, off };
}
async function settled(jobId: string): Promise<JobView> {
  let j = await rt().engine.wait(PROJECT, jobId, 25_000);
  for (let i = 0; i < 10 && !['succeeded', 'failed', 'cancelled'].includes(j.status); i++)
    j = await rt().engine.wait(PROJECT, jobId, 25_000);
  return j;
}
const jobOf = (r: { body: Record<string, unknown> }) =>
  String(r.body.jobId ?? (r.body.error as { jobId?: unknown } | undefined)?.jobId);

describe('a budget refusal inside the delete’s copy', () => {
  it('of one of its own reads: the job waits for the budget, then deletes with its copy', async () => {
    const client = rt().projects.anyClient(PROJECT)! as unknown as {
      call: (req: unknown) => Promise<unknown>;
    };
    const real = client.call.bind(client);
    let refused = 0;
    const spy = vi.spyOn(client, 'call').mockImplementation((req: unknown) => {
      if (refused === 0 && (req as { operationId?: string }).operationId === 'getResource' && fromCopier()) {
        refused++;
        return Promise.reject(
          new BudgetWaitError({ tier: 'key-min', retryAtMs: Date.now() + 1500, opId: 'getResource' }),
        );
      }
      return real(req);
    });
    const { seen, off } = statusesOf();
    try {
      const r = await w.stack.call(agent, 'delete_resource', {
        project: 'test',
        page: 'a501del1',
        confirm: true,
      });
      const jobId = jobOf(r);
      const job = await settled(jobId);
      expect(refused).toBe(1);
      expect(job.status, `${r.text}\n${JSON.stringify(job.lastError)}`).toBe('succeeded');
      expect(seen.get(jobId), 'parked for the budget').toContain('waiting_budget');
      expect(w.repo.live('a501del1')).toBeFalsy();
      expect(copyOf(w.stack.db, jobId, 1), 'deleted with its copy').not.toBeNull();
    } finally {
      off();
      spy.mockRestore();
    }
  });

  it('of the snapshot’s reads: no sleep inside the step, the job waits for the budget instead', async () => {
    const engine = rt().engine;
    const real = engine.internalRead.bind(engine);
    let refused = 0;
    const spy = vi.spyOn(engine, 'internalRead').mockImplementation((projectId, op, params, o) => {
      // The page's first read of the copy's snapshot (src/snapshots/capture.ts), through the snapshot reader.
      if (
        refused === 0 &&
        op === 'getResource' &&
        /src\/snapshots\/capture\.ts/.test(new Error().stack ?? '')
      ) {
        refused++;
        const retryAtMs = Date.now() + 1500;
        return Promise.reject(
          new BudgetExhaustedError(
            op,
            'key-min',
            retryAtMs,
            new BudgetWaitError({ tier: 'key-min', retryAtMs, opId: op }),
          ),
        );
      }
      return real(projectId, op, params, o);
    });
    const { seen, off } = statusesOf();
    try {
      const r = await w.stack.call(agent, 'delete_resource', {
        project: 'test',
        page: 'a501del2',
        confirm: true,
      });
      const jobId = jobOf(r);
      const job = await settled(jobId);
      expect(refused).toBe(1);
      expect(job.status, `${r.text}\n${JSON.stringify(job.lastError)}`).toBe('succeeded');
      expect(seen.get(jobId), 'parked for the budget, not asleep in the step').toContain('waiting_budget');
      expect(copyOf(w.stack.db, jobId, 1)).not.toBeNull();
    } finally {
      off();
      spy.mockRestore();
    }
  });
});

describe('a delete refused before anything was deleted', () => {
  it('lists nothing as removed', async () => {
    const spy = vi
      .spyOn(rt().snapshots, 'captureNodes')
      .mockRejectedValueOnce(new Error('the store refused the copy'));
    try {
      const r = await w.stack.call(agent, 'delete_resource', {
        project: 'test',
        page: 'a501del3',
        confirm: true,
      });
      expect(r.isError, r.text).toBe(true);
      const err = (r.body.error ?? {}) as Record<string, unknown>;
      expect(err.code, r.text).toBe('DELETE_COPY_FAILED');
      expect(err, r.text).not.toHaveProperty('removed');
      expect(err.page, r.text).toMatchObject({ id: 'a501del3' });
      expect(w.repo.live('a501del3')).toBeTruthy();
    } finally {
      spy.mockRestore();
    }
  });
});
